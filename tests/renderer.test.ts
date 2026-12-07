import { describe, it, expect, afterAll } from 'vitest';
import { readdirSync } from 'node:fs';
import {
    OpxRenderer,
    configFromEnv,
    type RenderOutput,
    type PersonBox,
} from '../src/opx/renderer.js';
import { PedigreeError } from '../src/opx/errors.js';
import { fixture } from './helpers.js';

// OPX turns unnamed status 6/7 <indi> into childless markers, not drawn persons.
const count = (xml: string): number =>
    (xml.match(/<indi\b[\s\S]*?<\/indi>/g) ?? []).filter(
        b =>
            !(/<status value="[67]"/.test(b) && /<first_name value=""/.test(b)),
    ).length;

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
const tspans = (svg: string): string[] =>
    [...svg.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map(m => m[1]);

const ALL = readdirSync(new URL('./fixtures', import.meta.url))
    .filter(f => f.endsWith('.xml'))
    .map(f => f.replace(/\.xml$/, ''));

describe('OpxRenderer corpus (every XML fixture)', () => {
    for (const name of ALL) {
        it(`${name}: valid SVG, every person drawn, no overlap, within budget`, async () => {
            const input = fixture(name);
            const t0 = Date.now();
            const out = await renderer.render(svgReq(input));
            expect(Date.now() - t0).toBeLessThan(30_000);
            assertSvg(out);
            expect(out.individualCount).toBe(count(input));
            assertNoOverlap(out.personBoxes);
        });
    }
});

describe('OpxRenderer output', () => {
    it('renders PNG with the PNG signature and dimensions within max_dimension', async () => {
        const out = await renderer.render(pngReq(fixture('complex'), 1200));
        expect(out.png!.subarray(0, 8).toString('hex')).toBe(
            '89504e470d0a1a0a',
        );
        expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(1200);
        expect(out.generationCount).toBeGreaterThanOrEqual(4);
    });

    it('writes the stated degree of consanguinity on the couple line (OPX draws it late)', async () => {
        const out = await renderer.render(
            svgReq(fixture('21-complex-pedigree')),
        );
        expect(out.svg).toContain('1st cousins');
    });

    it('scales SVG width/height to max_dimension but keeps the viewBox', async () => {
        const out = await renderer.render({
            ...svgReq(fixture('sample')),
            maxDimension: 800,
        });
        expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(800);
        expect(out.svg).toMatch(/viewBox="/);
    });

    it('draws names, and the condition name with its diagnosis age ("dx 41y", OPX showDisordersInLabel) straight from the XML', async () => {
        const xml = fixture('complex');
        const out = await renderer.render(svgReq(xml));
        const texts = tspans(out.svg!);
        const names = [...xml.matchAll(/<first_name value="([^"]+)"/g)].map(
            m => m[1],
        );
        expect(names).toHaveLength(27);
        for (const n of names) expect(texts, `label ${n}`).toContain(n);
        const joined = texts.join(' ');
        const dx = [...xml.matchAll(/title="([^"]+)"[^>]*atdiag="(\d+) yrs"/g)];
        expect(dx.length).toBeGreaterThanOrEqual(4);
        for (const [, title, age] of dx)
            expect(joined, `${title} dx ${age}y`).toContain(
                `${title} dx ${age}y`,
            );
        // The doc says: never repeat condition text in <comments>; the fixtures follow it, so nothing is drawn twice.
        expect(xml).not.toMatch(/<comments value="[^"]*cancer/i);
        expect(texts.filter(t => /^Breast cancer(: \d+)?$/.test(t))).toEqual(
            [],
        );
    });

    it('draws the diagnosis age for any condition with atdiag, and onset is stored but not drawn by OPX', async () => {
        const base = fixture('simple');
        const cond = (attrs: string): string => {
            const start = base.indexOf('<indi id="0"');
            const end = base.indexOf('</indi>', start);
            return (
                base.slice(0, end) +
                `<conditions><condition code="Asthma" title="Asthma" shortenTitle="Asthma" type="" ${attrs} note="" color="0" visible="1" ontology="All" status="affected"><note value=""/></condition></conditions>` +
                base.slice(end)
            );
        };
        const withDx = await renderer.render(
            svgReq(cond('onset="" atdiag="45 yrs"')),
        );
        expect(tspans(withDx.svg!).join(' ')).toContain('Asthma dx 45y');
        const onlyOnset = await renderer.render(
            svgReq(cond('onset="12 yrs" atdiag=""')),
        );
        expect(tspans(onlyOnset.svg!).join(' ')).toContain('Asthma');
        expect(tspans(onlyOnset.svg!).join(' ')).not.toContain('Asthma dx');
    });

    it('draws the legend only when asked', async () => {
        const xml = fixture('simple');
        const withLegend = await renderer.render(svgReq(xml));
        const without = await renderer.render({
            ...svgReq(xml),
            legend: false,
        });
        expect(withLegend.svg).toContain('Disorders');
        expect(without.svg).not.toContain('Disorders');
    });

    it('draws symbols from <gender>, whichever of <male>/<female> a partner is listed in (OPX: the slot only picks the side)', async () => {
        const xml = fixture('simple');
        const swapped = xml.replace(
            '<male id="3"/><female id="4"/>',
            '<male id="4"/><female id="3"/>',
        );
        expect(swapped).not.toBe(xml);
        const a = await renderer.render(svgReq(xml));
        const b = await renderer.render(svgReq(swapped));
        const shapes = (svg: string) => ({
            rect: (svg.match(/<rect\b/g) ?? []).length,
            circle: (svg.match(/<circle\b/g) ?? []).length,
        });
        expect(shapes(b.svg!)).toEqual(shapes(a.svg!));
        expect(b.individualCount).toBe(a.individualCount);
    });

    it('OPX silently draws monozygotic twins of different sex as ordinary twins (why the checker rejects them)', async () => {
        const same = fixture('11-twins');
        const mixed = same.replace(
            /(<indi id="3"[\s\S]*?<gender value=")1/,
            '$10',
        );
        expect(mixed).not.toBe(same);
        const a = await renderer.render(svgReq(same));
        const b = await renderer.render(svgReq(mixed));
        const bars = (svg: string) => (svg.match(/<path\b/g) ?? []).length;
        expect(bars(b.svg!)).toBeLessThan(bars(a.svg!));
    });

    it('draws a childless couple (a <fam> without children) without inventing anyone', async () => {
        const out = await renderer.render(
            svgReq(fixture('15-pregnancy-duration')),
        );
        expect(out.individualCount).toBe(
            count(fixture('15-pregnancy-duration')),
        );
    });

    it('does not leak state between renders: the same input renders byte-identically after other renders', async () => {
        const xml = fixture('complex');
        const first = await renderer.render(svgReq(xml));
        await renderer.render(svgReq(fixture('big')));
        await renderer.render(svgReq(fixture('sample')));
        const again = await renderer.render(svgReq(xml));
        expect(again.svg).toBe(first.svg);
    });
});

describe('OpxRenderer errors', () => {
    it('maps malformed XML to invalid_xml and keeps working afterwards', async () => {
        await expect(
            renderer.render(svgReq('<tree><indi')),
        ).rejects.toMatchObject({
            code: 'invalid_xml',
        });
        const ok = await renderer.render(svgReq(fixture('simple')));
        expect(ok.individualCount).toBe(count(fixture('simple')));
    });

    it('maps a disconnected pedigree to disconnected', async () => {
        const xml = fixture('simple').replace(
            '</tree>',
            '<indi id="99" pat="0" MRN=""><marked_by value="0"/><first_name value="Stranger"/><last_name value=""/><gender value="0"/><status value="0"/><comments value=""/><cause value=""/><age value=""/><carrier value="0"/><adoption value="0"/><adoption_from value="0"/><fetus value="0"/></indi></tree>',
        );
        await expect(renderer.render(svgReq(xml))).rejects.toMatchObject({
            code: 'disconnected',
        });
    });

    it('times out slow renders with an actionable message and recycles the page', async () => {
        const slow = new OpxRenderer(
            { ...configFromEnv(), renderTimeoutMs: 1 },
            { ensure: async () => undefined },
        );
        try {
            const err = await slow
                .render(svgReq(fixture('big')))
                .catch((e: unknown) => e);
            expect(err).toBeInstanceOf(PedigreeError);
            expect(['timeout', 'installing', 'busy']).toContain(
                (err as PedigreeError).code,
            );
            slow.config.renderTimeoutMs = 60_000;
            const ok = await slow.render(svgReq(fixture('simple')));
            expect(ok.individualCount).toBe(count(fixture('simple')));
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
            await r.render(svgReq(fixture('simple')));
            expect(r.stats()).toMatchObject({
                browserRunning: true,
                launches: 1,
            });
            await new Promise(res => setTimeout(res, 1500));
            expect(r.stats()).toMatchObject({
                browserRunning: false,
                pages: 0,
            });
            await r.render(svgReq(fixture('simple')));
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
                await r.render(svgReq(fixture('simple')));
            expect(r.stats().peakPages).toBe(1);
        } finally {
            await r.close();
        }
    });

    it('opens a second page only for concurrent renders and queues beyond the max', async () => {
        const r = new OpxRenderer({ ...configFromEnv(), maxPages: 2 });
        try {
            const xml = fixture('complex');
            const jobs = [1, 2, 3, 4].map(() => r.render(svgReq(xml)));
            // Sample the queue while the jobs run: with 4 simultaneous renders and 2 pages it must be seen non-empty
            // (a fixed sleep would assume how fast Chromium starts).
            let maxQueued = 0;
            let settled = false;
            const all = Promise.allSettled(jobs).then(x => {
                settled = true;
                return x;
            });
            while (!settled) {
                maxQueued = Math.max(maxQueued, r.stats().queued);
                await new Promise(res => setTimeout(res, 5));
            }
            await all;
            expect(maxQueued).toBeGreaterThan(0);
            const outs = await Promise.all(jobs);
            expect(outs.every(o => o.individualCount === 27)).toBe(true);
            expect(r.stats().peakPages).toBe(2);
            expect(r.stats().queued).toBe(0);
        } finally {
            await r.close();
        }
    });

    it('respects maxPages=1 by serialising concurrent renders', async () => {
        const r = new OpxRenderer({ ...configFromEnv(), maxPages: 1 });
        try {
            const xml = fixture('simple');
            await Promise.all([r.render(svgReq(xml)), r.render(svgReq(xml))]);
            expect(r.stats().peakPages).toBe(1);
        } finally {
            await r.close();
        }
    });

    it('close() shuts Chromium down cleanly', async () => {
        const r = new OpxRenderer(configFromEnv());
        await r.render(svgReq(fixture('simple')));
        await r.close();
        expect(r.stats().browserRunning).toBe(false);
    });
});
