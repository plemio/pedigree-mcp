import { describe, it, expect, afterAll } from 'vitest';
import { request } from 'node:http';
import { startStaticServer } from '../src/opx/static-server.js';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../vendor/opx', import.meta.url));
const get = (port: number, path: string): Promise<number> =>
    new Promise((resolve, reject) => {
        const r = request(
            { host: '127.0.0.1', port, path, method: 'GET' },
            res => {
                res.resume();
                resolve(res.statusCode ?? 0);
            },
        );
        r.on('error', reject);
        r.end();
    });

describe('static server', () => {
    const started = startStaticServer(root);
    afterAll(async () => (await started).close());

    it('answers 400 to a malformed percent-encoding and keeps serving', async () => {
        const { port } = await started;
        expect(await get(port, '/%E0%A4%A')).toBe(400);
        expect(await get(port, '/index.html')).toBe(200);
    });

    it('does not serve files outside the root', async () => {
        const { port } = await started;
        expect(await get(port, '/..%2F..%2Fpackage.json')).toBe(404);
        expect(await get(port, '/nope.js')).toBe(404);
    });
});
