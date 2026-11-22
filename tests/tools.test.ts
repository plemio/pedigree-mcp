import { describe, it, expect, afterAll } from 'vitest';
import { generatePedigree } from '../src/tools/generate-pedigree.js';
import { getDocumentation } from '../src/tools/get-documentation.js';
import { OpxRenderer, configFromEnv } from '../src/opx/renderer.js';
import { SIMPLE } from './fixtures.js';
import { readFileSync } from 'node:fs';

const renderer = new OpxRenderer(configFromEnv());
afterAll(() => renderer.close());
const sample = readFileSync(
    new URL('./fixtures/sample.xml', import.meta.url),
    'utf8',
);
const texts = (r: { content: Array<{ type: string; text?: string }> }) =>
    r.content.filter(c => c.type === 'text').map(c => c.text!);

describe('generate_pedigree', () => {
    it('JSON -> PNG: summary + image + OPX echo', async () => {
        const r = await generatePedigree({ dataset: SIMPLE }, renderer);
        expect(r.isError).toBeUndefined();
        expect(r.content.map(c => c.type)).toEqual(['text', 'image', 'text']);
        expect(texts(r)[0]).toMatch(/Individuals: 6/);
        const img = r.content[1] as { data: string; mimeType: string };
        expect(img.mimeType).toBe('image/png');
        expect(
            Buffer.from(img.data, 'base64').subarray(0, 4).toString('hex'),
        ).toBe('89504e47');
        expect(texts(r)[1]).toMatch(/open-pedigree-xml/);
        expect(texts(r)[1]).toContain('<tree ');
    });

    it('JSON -> SVG: summary + <svg text + OPX echo', async () => {
        const r = await generatePedigree(
            { dataset: SIMPLE, format: 'svg' },
            renderer,
        );
        expect(r.content.map(c => c.type)).toEqual(['text', 'text', 'text']);
        expect(texts(r)[1].startsWith('<svg')).toBe(true);
    });

    it('XML input is not echoed back', async () => {
        const r = await generatePedigree(
            { xml: sample, format: 'svg' },
            renderer,
        );
        expect(r.content).toHaveLength(2);
        expect(texts(r)[1].startsWith('<svg')).toBe(true);
    });

    it('requires exactly one of dataset / xml', async () => {
        const none = await generatePedigree({}, renderer);
        expect(none.isError).toBe(true);
        expect(texts(none)[0]).toMatch(/exactly one/);
        const both = await generatePedigree(
            { dataset: SIMPLE, xml: sample },
            renderer,
        );
        expect(both.isError).toBe(true);
    });

    it('returns converter errors as tool errors with guidance', async () => {
        const r = await generatePedigree(
            { dataset: [{ name: 'A', sex: 'M', mother: 'Zed' }] },
            renderer,
        );
        expect(r.isError).toBe(true);
        expect(texts(r)[0]).toMatch(/Zed[\s\S]*Valid names/);
    });

    it('returns OPX import errors as tool errors', async () => {
        const r = await generatePedigree({ xml: '<tree><indi' }, renderer);
        expect(r.isError).toBe(true);
        expect(texts(r)[0]).toMatch(/not well-formed/);
    });

    it('warns about deprecated params and undrawn fields', async () => {
        const r = await generatePedigree(
            {
                dataset: [
                    { name: 'A', sex: 'F', proband: true, birth_order: 1 },
                ],
                format: 'svg',
                width: 800,
            },
            renderer,
        );
        expect(texts(r)[0]).toMatch(/Ignored deprecated parameters: width/);
        expect(texts(r)[0]).toMatch(/birth_order/);
    });

    it('honours max_dimension for PNG', async () => {
        const r = await generatePedigree(
            { xml: sample, max_dimension: 900 },
            renderer,
        );
        expect(texts(r)[0]).toMatch(/Dimensions: (\d+)x(\d+)px/);
        const [, w, h] = /Dimensions: (\d+)x(\d+)px/.exec(texts(r)[0])!;
        expect(Math.max(+w, +h)).toBeLessThanOrEqual(900);
    });
});

describe('get_pedigree_documentation', () => {
    it('contains the JSON section and the OPX LLM instructions', () => {
        const doc = getDocumentation();
        expect(doc).toMatch(/## JSON format/);
        expect(doc).toMatch(/Connectivity Rule/);
        expect(doc).toMatch(/mztwin/);
        expect(doc).toMatch(/partners/);
    });
});
