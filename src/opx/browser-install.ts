import { spawn } from 'node:child_process';
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    statSync,
    unlinkSync,
    writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** What a renderer needs from an installer. */
export interface BrowserEnsurer {
    ensure(): Promise<void>;
}

export interface InstallerDeps {
    isInstalled(): boolean;
    runInstall(): Promise<void>;
    lockPath: string;
    timeoutMs: number;
    pollMs: number;
    skip: boolean;
    log(message: string): void;
}

const sleep = (ms: number): Promise<void> =>
    new Promise(r => setTimeout(r, ms));

/**
 * Makes sure the pinned chromium-headless-shell exists, installing it on first need.
 *
 * Single-flight in this process (one shared promise) and across processes (a lock file in the
 * shared ms-playwright cache: the V3 and V4 daemons run under the same HOME). The in-flight
 * promise is process-local on purpose: it only describes THIS process's own wait.
 * A failure is not memoised, so the next render retries instead of crash-looping.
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
        const release = await this.acquireLock(deadline);
        try {
            if (deps.isInstalled()) return;
            deps.log(
                'pedigree-mcp: installing chromium-headless-shell (first use)...',
            );
            let timer: NodeJS.Timeout | undefined;
            const timeout = new Promise<never>((_, reject) => {
                timer = setTimeout(
                    () =>
                        reject(
                            new Error(
                                `Chromium install timed out after ${Math.round(deps.timeoutMs / 1000)}s`,
                            ),
                        ),
                    Math.max(1, deadline - Date.now()),
                );
            });
            try {
                await Promise.race([deps.runInstall(), timeout]);
            } finally {
                clearTimeout(timer);
            }
            if (!deps.isInstalled())
                throw new Error(
                    'installer finished but chromium-headless-shell is still missing',
                );
            deps.log('pedigree-mcp: chromium-headless-shell installed');
        } finally {
            release();
        }
    }

    private async acquireLock(deadline: number): Promise<() => void> {
        const { lockPath, pollMs, timeoutMs } = this.deps;
        mkdirSync(dirname(lockPath), { recursive: true });
        for (;;) {
            try {
                const fd = openSync(lockPath, 'wx');
                writeSync(fd, String(process.pid));
                closeSync(fd);
                return () => {
                    try {
                        unlinkSync(lockPath);
                    } catch {
                        /* already gone */
                    }
                };
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
            }
            try {
                const age = Date.now() - statSync(lockPath).mtimeMs;
                if (age > timeoutMs + 60_000) {
                    unlinkSync(lockPath);
                    continue;
                }
            } catch {
                continue;
            }
            if (this.deps.isInstalled()) return () => undefined;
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
        runInstall: () =>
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
        skip:
            env.PEDIGREE_SKIP_BROWSER_INSTALL === '1' ||
            !!env.PEDIGREE_CHROMIUM_PATH,
        log,
    };
    const installer = new BrowserInstaller(deps);
    return { deps, ensure: () => installer.ensure() };
}
