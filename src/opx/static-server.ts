import { createServer, type Server } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import type { AddressInfo } from 'node:net';

const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.css': 'text/css',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
};

export interface StaticServer {
    port: number;
    close(): Promise<void>;
}

/** Serves the vendored, unmodified OPX bundle on 127.0.0.1 only, on a random port. */
export function startStaticServer(root: string): Promise<StaticServer> {
    const base = normalize(root);
    const server: Server = createServer((req, res) => {
        let rel: string;
        try {
            rel = decodeURIComponent((req.url ?? '/').split('?')[0]);
        } catch {
            res.writeHead(400).end();
            return;
        }
        const file = normalize(join(base, rel === '/' ? 'index.html' : rel));
        let ok = false;
        try {
            ok =
                (file === base || file.startsWith(base + sep)) &&
                statSync(file).isFile();
        } catch {
            ok = false;
        }
        if (!ok) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, {
            'content-type': MIME[extname(file)] ?? 'application/octet-stream',
        });
        createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () =>
            resolve({
                port: (server.address() as AddressInfo).port,
                close: () => new Promise<void>(r => server.close(() => r())),
            }),
        );
    });
}
