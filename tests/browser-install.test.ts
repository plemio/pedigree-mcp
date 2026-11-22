import { describe, it, expect, afterEach } from 'vitest';
import {
    mkdtempSync,
    rmSync,
    writeFileSync,
    existsSync,
    utimesSync,
    statSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    BrowserInstaller,
    createBrowserInstaller,
    type InstallerDeps,
} from '../src/opx/browser-install.js';
import { OpxRenderer, configFromEnv } from '../src/opx/renderer.js';
import { PedigreeError } from '../src/opx/errors.js';
import { fixture } from './helpers.js';

const dirs: string[] = [];
const scratch = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'pedigree-install-'));
    dirs.push(d);
    return d;
};
afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tick = (ms: number) => new Promise(r => setTimeout(r, ms));

function deps(
    over: Partial<InstallerDeps> = {},
): InstallerDeps & { calls: number; logs: string[] } {
    const state = { calls: 0, logs: [] as string[], installed: false };
    const d: InstallerDeps = {
        isInstalled: () => state.installed,
        runInstall: async () => {
            state.calls++;
            await tick(30);
            state.installed = true;
        },
        lockPath: join(scratch(), 'install.lock'),
        timeoutMs: 5000,
        pollMs: 10,
        staleMs: 60_000,
        heartbeatMs: 1000,
        skip: false,
        log: m => state.logs.push(m),
        ...over,
    };
    Object.defineProperty(d, 'calls', { get: () => state.calls });
    return Object.assign(d, { logs: state.logs }) as InstallerDeps & {
        calls: number;
        logs: string[];
    };
}

describe('BrowserInstaller', () => {
    it('runs the installer once for concurrent callers when the browser is missing', async () => {
        const d = deps();
        const inst = new BrowserInstaller(d);
        await Promise.all([1, 2, 3, 4, 5].map(() => inst.ensure()));
        expect(d.calls).toBe(1);
        await inst.ensure();
        expect(d.calls).toBe(1);
    });

    it('does not invoke the installer when the browser is present', async () => {
        const d = deps({ isInstalled: () => true });
        await new BrowserInstaller(d).ensure();
        expect(d.calls).toBe(0);
    });

    it('does nothing when skipped (PEDIGREE_SKIP_BROWSER_INSTALL)', async () => {
        const d = deps({ skip: true });
        await new BrowserInstaller(d).ensure();
        expect(d.calls).toBe(0);
    });

    it('fails with guidance and retries on the next call', async () => {
        let attempts = 0;
        const d = deps({
            runInstall: async () => {
                attempts++;
                if (attempts === 1) throw new Error('network down');
            },
            isInstalled: () => attempts >= 2,
        });
        const inst = new BrowserInstaller(d);
        await expect(inst.ensure()).rejects.toThrow(/network down/);
        await expect(inst.ensure()).resolves.toBeUndefined();
        expect(attempts).toBe(2);
    });

    it('is single-flight across processes sharing the lock file', async () => {
        const lockPath = join(scratch(), 'shared.lock');
        let installed = false;
        let calls = 0;
        const shared: Partial<InstallerDeps> = {
            lockPath,
            isInstalled: () => installed,
            runInstall: async () => {
                calls++;
                await tick(80);
                installed = true;
            },
        };
        const a = new BrowserInstaller(deps(shared));
        const b = new BrowserInstaller(deps(shared));
        await Promise.all([a.ensure(), b.ensure()]);
        expect(calls).toBe(1);
        expect(existsSync(lockPath)).toBe(false);
    });

    it('breaks a stale lock left by a dead process', async () => {
        const lockPath = join(scratch(), 'stale.lock');
        writeFileSync(lockPath, '999999');
        const old = new Date(Date.now() - 3_600_000);
        utimesSync(lockPath, old, old);
        const d = deps({ lockPath, timeoutMs: 1000 });
        await new BrowserInstaller(d).ensure();
        expect(d.calls).toBe(1);
    });

    it('times out the install and releases the lock', async () => {
        const lockPath = join(scratch(), 'slow.lock');
        const d = deps({
            lockPath,
            timeoutMs: 50,
            runInstall: () => new Promise<void>(() => undefined),
        });
        await expect(new BrowserInstaller(d).ensure()).rejects.toThrow(
            /timed out/i,
        );
        expect(existsSync(lockPath)).toBe(false);
    });

    it('logs only through the log function (never stdout)', async () => {
        const d = deps();
        const written: string[] = [];
        const orig = process.stdout.write.bind(process.stdout);
        process.stdout.write = ((c: string | Uint8Array) => {
            written.push(String(c));
            return true;
        }) as typeof process.stdout.write;
        try {
            await new BrowserInstaller(d).ensure();
        } finally {
            process.stdout.write = orig;
        }
        expect(written.join('')).not.toMatch(/install/i);
        expect(d.logs.join(' ')).toMatch(/install/i);
    });
});

describe('BrowserInstaller hardening', () => {
    it('aborts the installer child on timeout via the AbortSignal', async () => {
        let aborted = false;
        const d = deps({
            timeoutMs: 80,
            runInstall: signal =>
                new Promise<void>(() => {
                    signal.addEventListener('abort', () => (aborted = true));
                }),
        });
        await expect(new BrowserInstaller(d).ensure()).rejects.toThrow(
            /timed out/i,
        );
        expect(aborted).toBe(true);
    });

    it('keeps the lock fresh with a heartbeat while installing', async () => {
        const lockPath = join(scratch(), 'hb.lock');
        let during = 0;
        const d = deps({
            lockPath,
            heartbeatMs: 20,
            staleMs: 200,
            runInstall: async () => {
                utimesSync(
                    lockPath,
                    new Date(Date.now() - 150),
                    new Date(Date.now() - 150),
                );
                await tick(120);
                during = Date.now() - statSync(lockPath).mtimeMs;
            },
            isInstalled: () => during > 0,
        });
        await new BrowserInstaller(d).ensure();
        expect(during).toBeLessThan(100);
    });

    it('lets exactly one of several processes break a stale lock and install', async () => {
        const lockPath = join(scratch(), 'race.lock');
        writeFileSync(lockPath, 'dead-owner');
        const old = new Date(Date.now() - 3_600_000);
        utimesSync(lockPath, old, old);
        let installed = false;
        let calls = 0;
        const shared: Partial<InstallerDeps> = {
            lockPath,
            isInstalled: () => installed,
            runInstall: async () => {
                calls++;
                await tick(60);
                installed = true;
            },
        };
        await Promise.all(
            [1, 2, 3, 4, 5, 6].map(() =>
                new BrowserInstaller(deps(shared)).ensure(),
            ),
        );
        expect(calls).toBe(1);
        expect(existsSync(lockPath)).toBe(false);
    });

    it('does not remove a lock it no longer owns', async () => {
        const lockPath = join(scratch(), 'own.lock');
        const d = deps({
            lockPath,
            runInstall: async () => {
                writeFileSync(lockPath, 'someone-else');
                installedFlag.v = true;
            },
            isInstalled: () => installedFlag.v,
        });
        const installedFlag = { v: false };
        await new BrowserInstaller(d).ensure();
        expect(existsSync(lockPath)).toBe(true);
    });

    it('releases the lock and kills the installer when the process is terminated', async () => {
        const lockPath = join(scratch(), 'term.lock');
        const script = `
          import { BrowserInstaller } from './src/opx/browser-install.ts';
          const i = new BrowserInstaller({
            isInstalled: () => false,
            runInstall: () => new Promise(() => {}),
            lockPath: ${JSON.stringify(lockPath)}, timeoutMs: 60000, pollMs: 10, staleMs: 60000, heartbeatMs: 1000, skip: false, log: () => {},
          });
          i.ensure().catch(() => {});
          setTimeout(() => console.log('locked'), 200);
          process.on('SIGTERM', () => process.exit(0));
        `;
        const child = spawn(
            'node',
            ['--import', 'tsx', '--input-type=module', '-e', script],
            { stdio: ['ignore', 'pipe', 'inherit'] },
        );
        await new Promise<void>(res =>
            child.stdout.on('data', d => String(d).includes('locked') && res()),
        );
        expect(existsSync(lockPath)).toBe(true);
        const gone = new Promise(res => child.once('exit', res));
        child.kill('SIGTERM');
        await gone;
        expect(existsSync(lockPath)).toBe(false);
    }, 30_000);
});

describe('real installer', () => {
    it('detects the already-installed browser and the real install command is a no-op', async () => {
        const inst = createBrowserInstaller({});
        const t0 = Date.now();
        await inst.ensure();
        const d = inst.deps;
        expect(d.isInstalled()).toBe(true);
        await d.runInstall(new AbortController().signal);
        expect(Date.now() - t0).toBeLessThan(60_000);
    }, 90_000);
});

describe('OpxRenderer + installer', () => {
    const req = {
        xml: fixture('simple'),
        format: 'svg' as const,
        dpi: 150 as const,
        legend: true,
        maxDimension: 2000,
    };

    it('waits for an in-progress install, then renders', async () => {
        const d = deps({ isInstalled: () => true });
        let release!: () => void;
        const gate = new Promise<void>(r => (release = r));
        const installer = { ensure: () => gate };
        const r = new OpxRenderer(configFromEnv(), installer);
        try {
            const job = r.render(req);
            await tick(100);
            expect(r.stats().browserRunning).toBe(false);
            release();
            expect((await job).individualCount).toBe(6);
        } finally {
            await r.close();
        }
        expect(d.calls).toBe(0);
    });

    it('returns an actionable error when the install fails, and retries on the next render', async () => {
        let n = 0;
        const installer = {
            ensure: async () => {
                n++;
                if (n === 1) throw new Error('disk full');
            },
        };
        const r = new OpxRenderer(configFromEnv(), installer);
        try {
            const err = await r.render(req).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(PedigreeError);
            expect((err as PedigreeError).message).toMatch(
                /disk full[\s\S]*PEDIGREE_CHROMIUM_PATH/,
            );
            expect((await r.render(req)).individualCount).toBe(6);
            expect(n).toBe(2);
        } finally {
            await r.close();
        }
    });

    it('stops waiting after the render timeout', async () => {
        const installer = { ensure: () => new Promise<void>(() => undefined) };
        const r = new OpxRenderer(
            { ...configFromEnv(), renderTimeoutMs: 100 },
            installer,
        );
        try {
            await expect(r.render(req)).rejects.toMatchObject({
                code: 'installing',
            });
        } finally {
            await r.close();
        }
    });

    it('explains a failed Chromium launch with the self-install / PEDIGREE_CHROMIUM_PATH / manual command, not a missing script', async () => {
        const r = new OpxRenderer(
            { ...configFromEnv(), chromiumPath: '/nonexistent/chrome' },
            { ensure: async () => undefined },
        );
        try {
            const err = (await r
                .render(req)
                .catch((e: unknown) => e)) as PedigreeError;
            expect(err.message).toMatch(/Could not start Chromium/);
            expect(err.message).toMatch(/PEDIGREE_CHROMIUM_PATH/);
            expect(err.message).toMatch(
                /playwright-core\/cli\.js install chromium-headless-shell/,
            );
            expect(err.message).not.toMatch(/provision-mcp-browsers/);
        } finally {
            await r.close();
        }
    });

    it('skips the installer when PEDIGREE_CHROMIUM_PATH is set', async () => {
        let n = 0;
        const installer = {
            ensure: async () => {
                n++;
            },
        };
        const r = new OpxRenderer(
            { ...configFromEnv(), chromiumPath: '/nonexistent/chrome' },
            installer,
        );
        await r.render(req).catch(() => undefined);
        await r.close();
        expect(n).toBe(0);
    });
});
