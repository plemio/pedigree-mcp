import { describe, it, expect, afterAll } from 'vitest';
import { generatePedigree } from '../src/tools/generate-pedigree.js';
import { getDocumentation } from '../src/tools/get-documentation.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { GenerateSchema } from '../src/tools/schema.js';
import { OpxRenderer, configFromEnv } from '../src/opx/renderer.js';
import { fixture } from './helpers.js';

const renderer = new OpxRenderer(configFromEnv());
afterAll(() => renderer.close());
const texts = (r: { content: Array<{ type: string; text?: string }> }) =>
    r.content.filter(c => c.type === 'text').map(c => c.text!);

describe('generate_pedigree', () => {
    it('XML -> PNG: summary + image, and the XML is not echoed back', async () => {
        const r = await generatePedigree({ xml: fixture('simple') }, renderer);
        expect(r.isError).toBeUndefined();
        expect(r.content.map(c => c.type)).toEqual(['text', 'image']);
        expect(texts(r)[0]).toMatch(/Individuals: 6/);
        const img = r.content[1] as { data: string; mimeType: string };
        expect(img.mimeType).toBe('image/png');
        expect(
            Buffer.from(img.data, 'base64').subarray(0, 4).toString('hex'),
        ).toBe('89504e47');
    });

    it('XML -> SVG: summary + <svg text', async () => {
        const r = await generatePedigree(
            { xml: fixture('simple'), format: 'svg' },
            renderer,
        );
        expect(r.content.map(c => c.type)).toEqual(['text', 'text']);
        expect(texts(r)[1].startsWith('<svg')).toBe(true);
    });

    it('returns pre-import problems as one actionable tool error naming the ids', async () => {
        const xml = fixture('simple').replace(
            '<child id="5"/>',
            '<child id="42"/>',
        );
        const r = await generatePedigree({ xml }, renderer);
        expect(r.isError).toBe(true);
        expect(texts(r)[0]).toMatch(
            /problems?[\s\S]*"42"[\s\S]*LLMInstructions/,
        );
    });

    it('returns OPX import errors as tool errors', async () => {
        const xml = fixture('simple').replace(
            /<fam id="f1"[\s\S]*?<\/fam>/,
            '',
        );
        const r = await generatePedigree({ xml }, renderer);
        expect(r.isError).toBe(true);
        expect(texts(r)[0]).toMatch(/not connected to the proband/);
    });

    it('returns malformed XML as a tool error with line and column', async () => {
        const r = await generatePedigree(
            { xml: '<tree>\n<indi id="0"' },
            renderer,
        );
        expect(r.isError).toBe(true);
        expect(texts(r)[0]).toMatch(/not well-formed/);
    });

    it('honours max_dimension for PNG', async () => {
        const r = await generatePedigree(
            { xml: fixture('sample'), max_dimension: 900 },
            renderer,
        );
        const [, w, h] = /Dimensions: (\d+)x(\d+)px/.exec(texts(r)[0])!;
        expect(Math.max(+w, +h)).toBeLessThanOrEqual(900);
    });
});

describe('tool surface', () => {
    it('requires xml and no longer has JSON dataset or deprecated parameters', () => {
        expect(Object.keys(GenerateSchema).sort()).toEqual([
            'dpi',
            'format',
            'legend',
            'max_dimension',
            'xml',
        ]);
        expect(GenerateSchema.xml.isOptional()).toBe(false);
    });

    it('publishes no numeric enum, which Gemini rejects as an invalid TYPE_STRING enum', () => {
        const published = JSON.stringify(zodToJsonSchema(z.object(GenerateSchema)));
        expect(published).not.toMatch(/"enum":\s*\[\s*\d/);
        expect(published).not.toMatch(/"const":\s*\d/);
    });

    it('still accepts only the three supported resolutions', () => {
        for (const ok of [150, 300, 600]) expect(GenerateSchema.dpi.safeParse(ok).success).toBe(true);
        for (const bad of [72, 200, 1200, 150.5]) expect(GenerateSchema.dpi.safeParse(bad).success).toBe(false);
    });
});

describe('get_pedigree_documentation', () => {
    const doc = getDocumentation();

    it('starts with how to call generate_pedigree', () => {
        expect(doc.startsWith('# Pedigree generator')).toBe(true);
        expect(doc).toMatch(/generate_pedigree[\s\S]*`xml` \(required\)/);
    });

    it('carries the vendored OPX rules', () => {
        expect(doc).toMatch(/Connectivity Rule/);
        expect(doc).toMatch(/Embedded XML Schema/);
        expect(doc).toMatch(/Pre-Delivery Validation Checklist/);
    });

    it('documents pregnancy outcomes, markers and the diagnosis label as the vendored OPX importer reads them', () => {
        expect(doc).toMatch(/status value="3"[\s\S]*(terminat|abort)/i);
        expect(doc).toMatch(/status value="5"[\s\S]*miscarriage/i);
        expect(doc).toMatch(/status value="7"[\s\S]*stillbirth/i);
        expect(doc).toMatch(/fetus value="1"[\s\S]*pregnancy/i);
        expect(doc).toMatch(/gender value="-2"/);
        expect(doc).toMatch(/childless|infertil/i);
        expect(doc).toMatch(/dx 45y/);
    });

    it('drops the chat-only parts (role preamble, Output Format / Paste XML dialog)', () => {
        expect(doc).not.toMatch(/Paste XML/);
        expect(doc).not.toMatch(/## Output Format/);
        expect(doc).not.toMatch(/## Role and Objective/);
        expect(doc).not.toMatch(/Do not ask the user for a reference XML file/);
    });
});
