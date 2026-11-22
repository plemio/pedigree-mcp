import { describe, it, expect, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import {
    OpxRenderer,
    configFromEnv,
    type RenderOutput,
    type PersonBox,
} from '../src/opx/renderer.js';
import { datasetToInvitae } from '../src/opx/dataset-to-invitae.js';
import { PedigreeError } from '../src/opx/errors.js';
import { COMPLEX, SIMPLE } from './fixtures.js';

const fixture = (name: string): string =>
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
// OPX turns unnamed status 6/7 <indi> into childless markers, not drawn persons.
const count = (xml: string): number =>
    (xml.match(/<indi\b[\s\S]*?<\/indi>/g) ?? []).filter(
        b => !/<status value="[67]"/.test(b),
    ).length;
const NOW = new Date('2026-06-01T00:00:00Z');

const renderer = new OpxRenderer(configFromEnv());
afterAll(() => renderer.close());

const svgReq = (xml: string) => ({
    xml,
    format: 'svg' as const,
    dpi: 150 as const,
    legend: true,
    maxDimension: 4000,
});
const pngReq = (xml: string, maxDimension = 2048) => ({
    xml,
    format: 'png' as const,
    dpi: 150 as const,
    legend: true,
    maxDimension,
});

function overlaps(a: PersonBox, b: PersonBox): boolean {
    const eps = 1;
    return (
        a.x + eps < b.x + b.width &&
        b.x + eps < a.x + a.width &&
        a.y + eps < b.y + b.height &&
        b.y + eps < a.y + a.height
    );
}
function assertNoOverlap(boxes: PersonBox[]): void {
    for (let i = 0; i < boxes.length; i++)
        for (let j = i + 1; j < boxes.length; j++)
            expect(
                overlaps(boxes[i], boxes[j]),
                `persons ${boxes[i].id} and ${boxes[j].id} overlap`,
            ).toBe(false);
}
function assertSvg(out: RenderOutput): void {
    expect(out.svg).toBeDefined();
    expect(out.svg!.startsWith('<svg')).toBe(true);
    expect(out.svg!.trimEnd().endsWith('</svg>')).toBe(true);
    expect(out.width).toBeGreaterThan(0);
}

const CORPUS: Array<[string, () => string]> = [
    ['simple dataset', () => datasetToInvitae(SIMPLE, NOW)],
    [
        'complex dataset (twins, consanguinity, adoption, serial marriage)',
        () => datasetToInvitae(COMPLEX, NOW),
    ],
    ['OPX sample.xml', () => fixture('sample.xml')],
    ['big.xml (160+ people)', () => fixture('big.xml')],
];

describe('OpxRenderer corpus', () => {
    for (const [label, xml] of CORPUS) {
        it(`${label}: valid SVG, every person drawn, no overlap, within budget`, async () => {
            const input = xml();
            const t0 = Date.now();
            const out = await renderer.render(svgReq(input));
            expect(Date.now() - t0).toBeLessThan(30_000);
            assertSvg(out);
            expect(out.individualCount).toBe(count(input));
            assertNoOverlap(out.personBoxes);
        });
    }

    it('renders PNG with the PNG signature and dimensions within max_dimension', async () => {
        const out = await renderer.render(
            pngReq(datasetToInvitae(COMPLEX, NOW), 1200),
        );
        expect(out.png!.subarray(0, 8).toString('hex')).toBe(
            '89504e470d0a1a0a',
        );
        expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(1200);
        expect(out.generationCount).toBeGreaterThanOrEqual(4);
    });

    it('scales SVG width/height to max_dimension but keeps the viewBox', async () => {
        const out = await renderer.render({
            ...svgReq(fixture('sample.xml')),
            maxDimension: 800,
        });
        expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(800);
        expect(out.svg).toMatch(/viewBox="/);
    });

    it('draws a visible label for every individual and condition diagnosis ages', async () => {
        const out = await renderer.render(
            svgReq(datasetToInvitae(COMPLEX, NOW)),
        );
        const texts = [
            ...out.svg!.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g),
        ].map(m => m[1]);
        for (const ind of COMPLEX) {
            const label = ind.display_name ?? ind.name;
            expect(texts, `label of ${ind.name}`).toContain(label);
        }
        for (const ind of COMPLEX)
            for (const c of ind.conditions ?? [])
                expect(texts).toContain(c.age ? `${c.name}: ${c.age}` : c.name);
    });

    it('draws a childless partner via the partners field without inventing anyone', async () => {
        const ds = [
            { name: 'F', sex: 'M', top_level: true },
            { name: 'M', sex: 'F', top_level: true },
            {
                name: 'B',
                sex: 'M',
                mother: 'M',
                father: 'F',
                proband: true,
                partners: ['W'],
            },
            { name: 'W', sex: 'F', display_name: 'Wife', top_level: true },
        ] as const;
        const out = await renderer.render(
            svgReq(datasetToInvitae([...ds] as never, NOW)),
        );
        expect(out.individualCount).toBe(4);
        assertNoOverlap(out.personBoxes);
    });

    it('draws the legend only when asked', async () => {
        const xml = datasetToInvitae(SIMPLE, NOW);
        const withLegend = await renderer.render(svgReq(xml));
        const without = await renderer.render({
            ...svgReq(xml),
            legend: false,
        });
        expect(withLegend.svg).toContain('Disorders');
        expect(without.svg).not.toContain('Disorders');
    });

    it('does not leak state between renders: the same input renders byte-identically after other renders', async () => {
        const xml = datasetToInvitae(COMPLEX, NOW);
        const first = await renderer.render(svgReq(xml));
        await renderer.render(svgReq(fixture('big.xml')));
        await renderer.render(svgReq(fixture('sample.xml')));
        const again = await renderer.render(svgReq(xml));
        expect(again.svg).toBe(first.svg);
    });
});

describe('OpxRenderer errors', () => {
    it('maps malformed XML to invalid_xml and keeps working afterwards', async () => {
        await expect(
            renderer.render(svgReq('<tree><indi')),
        ).rejects.toMatchObject({ code: 'invalid_xml' });
        const ok = await renderer.render(svgReq(datasetToInvitae(SIMPLE, NOW)));
        expect(ok.individualCount).toBe(SIMPLE.length);
    });

    it('maps a disconnected pedigree to disconnected', async () => {
        const xml = datasetToInvitae(
            [...SIMPLE, { name: 'Stranger', sex: 'M', top_level: true }],
            NOW,
            { allowDisconnected: true },
        );
        await expect(renderer.render(svgReq(xml))).rejects.toMatchObject({
            code: 'disconnected',
        });
    });

    it('times out slow renders with an actionable message and recycles the page', async () => {
        const slow = new OpxRenderer({
            ...configFromEnv(),
            renderTimeoutMs: 1,
        });
        try {
            const err = await slow
                .render(svgReq(fixture('big.xml')))
                .catch((e: unknown) => e);
            expect(err).toBeInstanceOf(PedigreeError);
            expect((err as PedigreeError).code).toBe('timeout');
            slow.config.renderTimeoutMs = 60_000;
            const ok = await slow.render(svgReq(datasetToInvitae(SIMPLE, NOW)));
            expect(ok.individualCount).toBe(SIMPLE.length);
        } finally {
            await slow.close();
        }
    });
});

describe('OpxRenderer lifecycle', () => {
    it('starts Chromium lazily and stops it after the idle delay, then restarts on demand', async () => {
        const r = new OpxRenderer({ ...configFromEnv(), idleMs: 400 });
        try {
            expect(r.stats()).toMatchObject({
                browserRunning: false,
                launches: 0,
            });
            await r.render(svgReq(datasetToInvitae(SIMPLE, NOW)));
            expect(r.stats()).toMatchObject({
                browserRunning: true,
                launches: 1,
            });
            await new Promise(res => setTimeout(res, 1500));
            expect(r.stats()).toMatchObject({
                browserRunning: false,
                pages: 0,
            });
            await r.render(svgReq(datasetToInvitae(SIMPLE, NOW)));
            expect(r.stats()).toMatchObject({
                browserRunning: true,
                launches: 2,
            });
        } finally {
            await r.close();
        }
    });

    it('uses a single page for sequential renders', async () => {
        const r = new OpxRenderer(configFromEnv());
        try {
            for (let i = 0; i < 3; i++)
                await r.render(svgReq(datasetToInvitae(SIMPLE, NOW)));
            expect(r.stats().peakPages).toBe(1);
        } finally {
            await r.close();
        }
    });

    it('opens a second page only for concurrent renders and queues beyond the max', async () => {
        const r = new OpxRenderer({ ...configFromEnv(), maxPages: 2 });
        try {
            const xml = datasetToInvitae(COMPLEX, NOW);
            const jobs = [1, 2, 3, 4].map(() => r.render(svgReq(xml)));
            await new Promise(res => setTimeout(res, 50));
            expect(r.stats().queued).toBeGreaterThan(0);
            const outs = await Promise.all(jobs);
            expect(outs.every(o => o.individualCount === COMPLEX.length)).toBe(
                true,
            );
            expect(r.stats().peakPages).toBe(2);
            expect(r.stats().queued).toBe(0);
        } finally {
            await r.close();
        }
    });

    it('respects maxPages=1 by serialising concurrent renders', async () => {
        const r = new OpxRenderer({ ...configFromEnv(), maxPages: 1 });
        try {
            const xml = datasetToInvitae(SIMPLE, NOW);
            await Promise.all([r.render(svgReq(xml)), r.render(svgReq(xml))]);
            expect(r.stats().peakPages).toBe(1);
        } finally {
            await r.close();
        }
    });

    it('close() shuts Chromium down cleanly', async () => {
        const r = new OpxRenderer(configFromEnv());
        await r.render(svgReq(datasetToInvitae(SIMPLE, NOW)));
        await r.close();
        expect(r.stats().browserRunning).toBe(false);
    });
});
