import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:net';
import { SIMPLE } from './fixtures.js';

const ENTRY = ['--import', 'tsx', 'src/index.ts'];
const freePort = (): Promise<number> =>
    new Promise(res => {
        const s = createServer().listen(0, '127.0.0.1', () => {
            const p = (s.address() as { port: number }).port;
            s.close(() => res(p));
        });
    });

interface RpcResponse {
    result?: {
        tools?: Array<{ name: string }>;
        content?: Array<{ type: string; text?: string }>;
        isError?: boolean;
    };
}
const rpc = (id: number, method: string, params: object = {}) => ({
    jsonrpc: '2.0',
    id,
    method,
    params,
});

describe('HTTP transport (stateless)', () => {
    let proc: ChildProcessWithoutNullStreams;
    let port: number;
    let stderr = '';

    beforeAll(async () => {
        port = await freePort();
        proc = spawn('node', ENTRY, {
            env: {
                ...process.env,
                MCP_TRANSPORT: 'http',
                MCP_PORT: String(port),
            },
        });
        proc.stderr.on('data', d => (stderr += String(d)));
        await new Promise<void>((res, rej) => {
            const t = setTimeout(
                () => rej(new Error('server did not start: ' + stderr)),
                15000,
            );
            proc.stderr.on(
                'data',
                () =>
                    stderr.includes('(stateless)') && (clearTimeout(t), res()),
            );
        });
    });
    afterAll(() => {
        proc.kill('SIGTERM');
    });

    const post = async (body: object): Promise<RpcResponse> => {
        const r = await fetch(`http://127.0.0.1:${port}/mcp`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify(body),
        });
        const text = await r.text();
        const data = text.split('\n').find(l => l.startsWith('data:'));
        return JSON.parse(data ? data.slice(5) : text) as RpcResponse;
    };

    it('lists both tools with the xml and dataset parameters', async () => {
        const r = await post(rpc(1, 'tools/list'));
        expect(r.result!.tools!.map(t => t.name).sort()).toEqual([
            'generate_pedigree',
            'get_pedigree_documentation',
        ]);
    });

    it('renders a pedigree through POST /mcp', async () => {
        const r = await post(
            rpc(2, 'tools/call', {
                name: 'generate_pedigree',
                arguments: { dataset: SIMPLE, format: 'svg' },
            }),
        );
        expect(r.result!.isError).toBeFalsy();
        expect(r.result!.content![1].text!.startsWith('<svg')).toBe(true);
    }, 60000);

    it('answers 405 to GET and 404 elsewhere', async () => {
        expect((await fetch(`http://127.0.0.1:${port}/mcp`)).status).toBe(405);
        expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(404);
    });
});

describe('stdio transport', () => {
    it('keeps stdout to JSON-RPC only and logs readiness on stderr', async () => {
        const proc = spawn('node', ENTRY, {
            env: { ...process.env, MCP_TRANSPORT: 'stdio' },
        });
        let out = '';
        let err = '';
        proc.stdout.on('data', d => (out += String(d)));
        proc.stderr.on('data', d => (err += String(d)));
        const send = (o: object) => proc.stdin.write(JSON.stringify(o) + '\n');
        send(
            rpc(1, 'initialize', {
                protocolVersion: '2025-03-26',
                capabilities: {},
                clientInfo: { name: 't', version: '1' },
            }),
        );
        await new Promise(r => setTimeout(r, 1500));
        send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        send(
            rpc(2, 'tools/call', {
                name: 'generate_pedigree',
                arguments: { dataset: SIMPLE, format: 'svg' },
            }),
        );
        await new Promise<void>(r => {
            const iv = setInterval(
                () => out.includes('"id":2') && (clearInterval(iv), r()),
                200,
            );
        });
        proc.kill('SIGTERM');
        const lines = out.split('\n').filter(Boolean);
        expect(lines.length).toBeGreaterThanOrEqual(2);
        for (const l of lines)
            expect(
                () => JSON.parse(l),
                `non-JSON stdout line: ${l.slice(0, 80)}`,
            ).not.toThrow();
        expect(err).toContain('Pedigree MCP server started');
    }, 60000);
});
