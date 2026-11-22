import { spawn } from 'node:child_process';
import {
    closeSync,
    existsSync,
    linkSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    utimesSync,
    writeSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** What a renderer needs from an installer. */
export interface BrowserEnsurer {
    ensure(): Promise<void>;
}

export interface InstallerDeps {
    isInstalled(): boolean;
    /** Must stop the installer (kill its child process) when the signal aborts. */
    runInstall(signal: AbortSignal): Promise<void>;
    lockPath: string;
    timeoutMs: number;
    pollMs: number;
    /** A lock whose mtime is older than this belongs to a dead process (live holders refresh it). */
    staleMs: number;
    heartbeatMs: number;
    skip: boolean;
    log(message: string): void;
}

const sleep = (ms: number): Promise<void> =>
    new Promise(r => setTimeout(r, ms));

interface HeldLock {
    owner: string;
    release(): void;
}

/**
 * Makes sure the pinned chromium-headless-shell exists, installing it on first need.
 *
 * Single-flight in this process (one shared promise) and across processes (a lock file in the
 * shared ms-playwright cache: the V3 and V4 daemons run under the same HOME). The in-flight
 * promise is process-local on purpose: it only describes THIS process's own wait.
 * A failure is not memoised, so the next render retries instead of crash-looping.
 *
 * Lock protocol: the file is created with O_EXCL and holds a unique owner id; the holder refreshes
 * its mtime (heartbeat) and removes it only if it still contains its own id; it is also removed on
 * process exit/SIGTERM. A stale lock is broken by atomically renaming it away (only one contender
 * wins the rename), then re-checking that what was moved really was stale.
 */
export class BrowserInstaller implements BrowserEnsurer {
    private inflight?: Promise<void>;

    constructor(readonly deps: InstallerDeps) {}

    ensure(): Promise<void> {
        if (this.deps.skip || this.deps.isInstalled()) return Promise.resolve();
        this.inflight ??= this.install().finally(() => {
            this.inflight = undefined;
        });
        return this.inflight;
    }

    private async install(): Promise<void> {
        const { deps } = this;
        const deadline = Date.now() + deps.timeoutMs;
        const lock = await this.acquireLock(deadline);
        const abort = new AbortController();
        const onExit = (): void => {
            abort.abort();
            lock.release();
        };
        process.once('exit', onExit);
        try {
            if (deps.isInstalled()) return;
            deps.log(
                'pedigree-mcp: installing chromium-headless-shell (first use)...',
            );
            let timer: NodeJS.Timeout | undefined;
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () => {
                        abort.abort();
                        reject(
                            new Error(
                                `Chromium install timed out after ${Math.round(deps.timeoutMs / 1000)}s`,
                            ),
                        );
                    },
                    Math.max(1, deadline - Date.now()),
                );
            });
            try {
                await Promise.race([deps.runInstall(abort.signal), timeout]);
            } finally {
                clearTimeout(timer);
            }
            if (!deps.isInstalled())
                throw new Error(
                    'installer finished but chromium-headless-shell is still missing',
                );
            deps.log('pedigree-mcp: chromium-headless-shell installed');
        } finally {
            process.removeListener('exit', onExit);
            lock.release();
        }
    }

    private tryCreate(): HeldLock | undefined {
        const { lockPath, heartbeatMs } = this.deps;
        const owner = `${process.pid}:${randomUUID()}`;
        try {
            const fd = openSync(lockPath, 'wx');
            writeSync(fd, owner);
            closeSync(fd);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'EEXIST')
                return undefined;
            throw e;
        }
        const beat = setInterval(() => {
            try {
                const now = new Date();
                utimesSync(lockPath, now, now);
            } catch {
                /* lock gone */
            }
        }, heartbeatMs);
        beat.unref();
        let released = false;
        return {
            owner,
            release: () => {
                if (released) return;
                released = true;
                clearInterval(beat);
                try {
                    if (readFileSync(lockPath, 'utf8') === owner)
                        unlinkSync(lockPath);
                } catch {
                    /* already gone */
                }
            },
        };
    }

    private breakIfStale(): void {
        const { lockPath, staleMs } = this.deps;
        let age: number;
        try {
            age = Date.now() - statSync(lockPath).mtimeMs;
        } catch {
            return;
        }
        if (age <= staleMs) return;
        const tomb = `${lockPath}.stale-${randomUUID()}`;
        try {
            renameSync(lockPath, tomb);
        } catch {
            return; // another contender won the rename
        }
        try {
            if (Date.now() - statSync(tomb).mtimeMs <= staleMs) {
                // We moved a lock that was re-created meanwhile: put it back if the path is still free.
                // Residual window (inherent to files without flock): a third contender may take the path between the
                // rename and this link; the displaced holder then loses its lock, and the worst case is one redundant,
                // idempotent `playwright install`, never a corrupt state (the marker file is written last by Playwright).
                try {
                    linkSync(tomb, lockPath);
                } catch {
                    /* someone else took the path: that holder will fail its own owner check, not ours */
                }
            }
        } finally {
            try {
                unlinkSync(tomb);
            } catch {
                /* ignore */
            }
        }
    }

    private async acquireLock(deadline: number): Promise<HeldLock> {
        const { lockPath, pollMs } = this.deps;
        mkdirSync(dirname(lockPath), { recursive: true });
        for (;;) {
            const held = this.tryCreate();
            if (held) return held;
            this.breakIfStale();
            if (this.deps.isInstalled())
                return { owner: '', release: () => undefined };
            if (Date.now() > deadline)
                throw new Error(
                    'Chromium install timed out waiting for another process holding the install lock',
                );
            await sleep(pollMs);
        }
    }
}

export interface InstallerHandle extends BrowserEnsurer {
    deps: InstallerDeps;
}

export function createBrowserInstaller(
    env: NodeJS.ProcessEnv = process.env,
    log: (m: string) => void = m => console.error(m),
): InstallerHandle {
    const require = createRequire(import.meta.url);
    const pkgDir = dirname(require.resolve('playwright-core/package.json'));
    const browsers = JSON.parse(
        readFileSync(join(pkgDir, 'browsers.json'), 'utf8'),
    ) as {
        browsers: Array<{ name: string; revision: string }>;
    };
    const revision =
        browsers.browsers.find(b => b.name === 'chromium-headless-shell')
            ?.revision ?? '';
    const cache =
        env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0'
            ? env.PLAYWRIGHT_BROWSERS_PATH
            : join(env.HOME || homedir(), '.cache', 'ms-playwright');
    const marker = join(
        cache,
        `chromium_headless_shell-${revision}`,
        'INSTALLATION_COMPLETE',
    );

    const deps: InstallerDeps = {
        isInstalled: () => existsSync(marker),
        runInstall: signal =>
            new Promise<void>((resolve, reject) => {
                // stdout is redirected to stderr: stdout is the MCP channel in stdio mode.
                const child = spawn(
                    process.execPath,
                    [
                        join(pkgDir, 'cli.js'),
                        'install',
                        'chromium-headless-shell',
                    ],
                    {
                        stdio: ['ignore', 2, 2],
                        env: { ...env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '' },
                    },
                );
                const kill = (): void => {
                    child.kill('SIGKILL');
                };
                if (signal.aborted) kill();
                else signal.addEventListener('abort', kill, { once: true });
                child.once('error', reject);
                child.once('exit', code =>
                    code === 0
                        ? resolve()
                        : reject(
                              new Error(
                                  `playwright install exited with code ${code}`,
                              ),
                          ),
                );
            }),
        lockPath: join(cache, '.pedigree-mcp-install.lock'),
        timeoutMs:
            Number.parseInt(
                env.PEDIGREE_BROWSER_INSTALL_TIMEOUT_MS ?? '',
                10,
            ) || 5 * 60_000,
        pollMs: 1000,
        staleMs: 60_000,
        heartbeatMs: 10_000,
        skip:
            env.PEDIGREE_SKIP_BROWSER_INSTALL === '1' ||
            !!env.PEDIGREE_CHROMIUM_PATH,
        log,
    };
    const installer = new BrowserInstaller(deps);
    return { deps, ensure: () => installer.ensure() };
}
