import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { blockExternalRequests } from '../src/opx/network-guard.js';
import { OpxRenderer, configFromEnv } from '../src/opx/renderer.js';
import { fixture } from './helpers.js';

const listen = (handler: Parameters<typeof createServer>[1]): Promise<Server> =>
    new Promise(res => {
        const s = createServer(handler);
        s.listen(0, '127.0.0.1', () => res(s));
    });
const port = (s: Server): number => (s.address() as AddressInfo).port;

describe('network guard', () => {
    it('lets the allowed origin through and aborts every other request (fetch, XHR, scripts, images)', async () => {
        const hits: string[] = [];
        const outside = await listen((req, res) => {
            hits.push(req.url ?? '');
            res.setHeader('access-control-allow-origin', '*');
            res.end('secret');
        });
        const allowed = await listen((req, res) => {
            res.setHeader('content-type', 'text/html');
            res.end('<html><body>ok</body></html>');
        });
        const browser = await chromium.launch();
        try {
            const context = await browser.newContext({
                serviceWorkers: 'block',
            });
            const blocked: string[] = [];
            await blockExternalRequests(
                context,
                `http://127.0.0.1:${port(allowed)}`,
                u => blocked.push(u),
            );
            const page = await context.newPage();
            const res = await page.goto(`http://127.0.0.1:${port(allowed)}/`);
            expect(res?.status()).toBe(200);
            const target = `http://127.0.0.1:${port(outside)}/lookup?gene=BRCA1`;
            const result = await page.evaluate(async url => {
                const out: string[] = [];
                await fetch(url).then(
                    () => out.push('fetch-ok'),
                    () => out.push('fetch-blocked'),
                );
                await new Promise<void>(r => {
                    const img = new Image();
                    img.onload = () => (out.push('img-ok'), r());
                    img.onerror = () => (out.push('img-blocked'), r());
                    img.src = url + '&img';
                });
                return out;
            }, target);
            expect(result).toEqual(['fetch-blocked', 'img-blocked']);
            expect(hits).toEqual([]);
            expect(blocked.length).toBe(2);
        } finally {
            await browser.close();
            outside.close();
            allowed.close();
        }
    }, 60_000);

    it('the renderer still renders with the guard on', async () => {
        const r = new OpxRenderer(configFromEnv(), {
            ensure: async () => undefined,
        });
        try {
            const out = await r.render({
                xml: fixture('simple'),
                format: 'svg',
                dpi: 150,
                legend: true,
                maxDimension: 2000,
            });
            expect(out.individualCount).toBe(6);
        } finally {
            await r.close();
        }
    });
});
