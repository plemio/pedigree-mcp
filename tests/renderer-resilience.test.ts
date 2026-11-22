import { describe, it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { OpxRenderer, configFromEnv } from '../src/opx/renderer.js';
import { PedigreeError } from '../src/opx/errors.js';
import { fixture } from './helpers.js';

const tick = (ms: number) => new Promise(r => setTimeout(r, ms));
const req = (xml: string) => ({
    xml,
    format: 'svg' as const,
    dpi: 150 as const,
    legend: true,
    maxDimension: 2000,
});
const simple = fixture('simple');
const big = fixture('big');

describe('browser crash recovery', () => {
    it('relaunches after the browser is killed, with queued requests recovering', async () => {
        const marker = `--pedigree-test-${randomUUID()}`;
        const r = new OpxRenderer(
            {
                ...configFromEnv(),
                maxPages: 1,
                launchArgs: ['--disable-gpu', marker],
            },
            { ensure: async () => undefined },
        );
        try {
            await r.render(req(simple));
            const jobs = [1, 2, 3, 4].map(() => r.render(req(big)));
            await tick(150);
            execSync(`pkill -9 -f -- '[-]${marker.slice(1)}' || true`);
            const results = await Promise.allSettled(jobs);
            expect(results.every(x => x.status === 'fulfilled')).toBe(true);
            expect(r.stats().launches).toBeGreaterThanOrEqual(2);
            expect(
                (await r.render(req(simple))).individualCount,
            ).toBeGreaterThan(0);
        } finally {
            await r.close();
        }
    }, 120_000);
});

describe('deadline covers queue and cancellation', () => {
    it('times out a request stuck in the queue with a busy error (not a render timeout)', async () => {
        const r = new OpxRenderer(
            { ...configFromEnv(), maxPages: 1, renderTimeoutMs: 120_000 },
            { ensure: async () => undefined },
        );
        try {
            await r.render(req(simple)); // generous warm-up: cold start is not what is under test
            // The slow job keeps its own (long) deadline and holds the only page for well over the queue timeout.
            const slow = r.render({
                ...req(big),
                format: 'png',
                dpi: 600,
                maxDimension: 8000,
            });
            await tick(30);
            r.config.renderTimeoutMs = 150; // only the queued request gets this short budget
            const err = (await r
                .render(req(simple))
                .catch((e: unknown) => e)) as PedigreeError;
            expect(err).toBeInstanceOf(PedigreeError);
            expect(err.code).toBe('busy');
            expect(err.message).toMatch(/waited[\s\S]*queue/);
            expect(r.stats().queued).toBe(0);
            await slow;
            r.config.renderTimeoutMs = 120_000;
            expect(
                (await r.render(req(simple))).individualCount,
            ).toBeGreaterThan(0);
        } finally {
            await r.close();
        }
    }, 120_000);

    it('drops a queued request when the client aborts, without ever rendering it', async () => {
        const r = new OpxRenderer(
            { ...configFromEnv(), maxPages: 1 },
            { ensure: async () => undefined },
        );
        try {
            await r.render(req(simple));
            const first = r.render(req(big));
            await tick(30);
            const ctl = new AbortController();
            const queued = r.render(req(simple), { signal: ctl.signal });
            await tick(30);
            expect(r.stats().queued).toBe(1);
            ctl.abort();
            await expect(queued).rejects.toMatchObject({ code: 'cancelled' });
            expect(r.stats().queued).toBe(0);
            await first;
            expect(
                (await r.render(req(simple))).individualCount,
            ).toBeGreaterThan(0);
        } finally {
            await r.close();
        }
    }, 60_000);

    it('stops an in-flight render on abort and recycles the page', async () => {
        const r = new OpxRenderer(configFromEnv(), {
            ensure: async () => undefined,
        });
        try {
            await r.render(req(simple));
            const ctl = new AbortController();
            const job = r.render(req(big), { signal: ctl.signal });
            await tick(5);
            ctl.abort();
            await expect(job).rejects.toMatchObject({ code: 'cancelled' });
            expect(
                (await r.render(req(simple))).individualCount,
            ).toBeGreaterThan(0);
        } finally {
            await r.close();
        }
    }, 60_000);

    it('rejects immediately when the signal is already aborted', async () => {
        const r = new OpxRenderer(configFromEnv(), {
            ensure: async () => undefined,
        });
        const ctl = new AbortController();
        ctl.abort();
        await expect(
            r.render(req(simple), { signal: ctl.signal }),
        ).rejects.toMatchObject({
            code: 'cancelled',
        });
        expect(r.stats().launches).toBe(0);
        await r.close();
    });
});

describe('install-in-progress is not reported as a render timeout', () => {
    it('says the renderer is starting up and to retry', async () => {
        const r = new OpxRenderer(
            { ...configFromEnv(), renderTimeoutMs: 100 },
            { ensure: () => new Promise<void>(() => undefined) },
        );
        try {
            const err = (await r
                .render(req(simple))
                .catch((e: unknown) => e)) as PedigreeError;
            expect(err.code).toBe('installing');
            expect(err.message).toMatch(
                /starting up[\s\S]*Retry in about a minute/,
            );
            expect(err.message).not.toMatch(/too large/);
        } finally {
            await r.close();
        }
    });
});
