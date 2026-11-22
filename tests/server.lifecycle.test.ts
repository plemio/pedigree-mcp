import { describe, it, expect } from 'vitest';
import {
    spawn,
    execSync,
    type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { connect, createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { fixture } from './helpers.js';

const ENTRY = ['--import', 'tsx', 'src/index.ts'];
const freePort = (): Promise<number> =>
    new Promise(res => {
        const s = createServer().listen(0, '127.0.0.1', () => {
            const p = (s.address() as { port: number }).port;
            s.close(() => res(p));
        });
    });

async function start(env: Record<string, string> = {}) {
    const port = await freePort();
    const proc = spawn('node', ENTRY, {
        env: {
            ...process.env,
            MCP_TRANSPORT: 'http',
            MCP_PORT: String(port),
            ...env,
        },
    });
    let stderr = '';
    proc.stderr.on('data', d => (stderr += String(d)));
    await new Promise<void>((res, rej) => {
        const t = setTimeout(
            () => rej(new Error('no start: ' + stderr)),
            15000,
        );
        const iv = setInterval(() => {
            if (stderr.includes('(stateless)'))
                (clearInterval(iv), clearTimeout(t), res());
        }, 50);
    });
    return { proc, port, stderr: () => stderr };
}

const exited = (proc: ChildProcessWithoutNullStreams): Promise<number | null> =>
    new Promise(res => proc.once('exit', code => res(code)));

const callBody = (xml: string, format: 'png' | 'svg' = 'svg') =>
    JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'generate_pedigree', arguments: { xml, format } },
    });
const post = (port: number, body: string) =>
    fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
        },
        body,
    });

describe('HTTP daemon lifecycle', () => {
    it('prints the engine readiness line on stderr in HTTP mode too', async () => {
        const s = await start();
        try {
            expect(s.stderr()).toContain('Pedigree MCP server started');
        } finally {
            s.proc.kill('SIGTERM');
            await exited(s.proc);
        }
    });

    it('rejects an oversized body with 413 and keeps serving', async () => {
        const s = await start();
        try {
            const r = await post(
                s.port,
                JSON.stringify({ pad: 'x'.repeat(3 * 1024 * 1024) }),
            );
            expect(r.status).toBe(413);
            const ok = await post(
                s.port,
                JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            );
            expect(ok.status).toBe(200);
        } finally {
            s.proc.kill('SIGTERM');
            await exited(s.proc);
        }
    }, 30000);

    it('answers 408 to a body that never completes', async () => {
        const s = await start({ PEDIGREE_BODY_TIMEOUT_MS: '400' });
        try {
            const status = await new Promise<string>((resolve, reject) => {
                const sock = connect(s.port, '127.0.0.1', () =>
                    sock.write(
                        'POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{"jsonrpc"',
                    ),
                );
                let buf = '';
                sock.on('data', d => {
                    buf += String(d);
                    if (buf.includes('\r\n')) resolve(buf.split('\r\n')[0]);
                });
                sock.on('error', reject);
                setTimeout(() => reject(new Error('no response')), 8000);
            });
            expect(status).toContain('408');
        } finally {
            s.proc.kill('SIGTERM');
            await exited(s.proc);
        }
    }, 30000);

    it("on SIGTERM drains a warm in-flight render and exits within PM2's default kill_timeout (1.6 s), leaving no Chromium behind", async () => {
        const marker = `--pedigree-test-${randomUUID()}`;
        const s = await start({
            PEDIGREE_CHROMIUM_ARGS: `--disable-gpu ${marker}`,
        });
        const done = exited(s.proc);
        try {
            expect(
                (await post(s.port, callBody(fixture('complex'), 'png')))
                    .status,
            ).toBe(200); // warm up
            const inflight = post(s.port, callBody(fixture('complex'), 'png'));
            await new Promise(r => setTimeout(r, 40));
            const t0 = Date.now();
            s.proc.kill('SIGTERM');
            const res = await inflight;
            expect(res.status).toBe(200);
            expect(await res.text()).toContain('"image"');
            expect(await done).toBe(0);
            expect(Date.now() - t0).toBeLessThan(1600);
        } finally {
            s.proc.kill('SIGKILL');
        }
        await new Promise(r => setTimeout(r, 500));
        const left = execSync(
            `ps -eo pid,args | grep -- '[-]${marker.slice(1)}' || true`,
        )
            .toString()
            .trim();
        expect(left).toBe('');
        const refused = await post(s.port, '{}').then(
            () => false,
            () => true,
        );
        expect(refused).toBe(true);
    }, 60000);
});
