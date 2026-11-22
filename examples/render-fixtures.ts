#!/usr/bin/env tsx
/**
 * Renders the XML gallery fixtures (tests/fixtures/NN-*.xml and showcase.xml) to examples/output/*.png
 * through the same code path as the generate_pedigree tool.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { generatePedigree } from '../src/tools/generate-pedigree.js';
import { OpxRenderer, configFromEnv } from '../src/opx/renderer.js';

const fixtures = join(process.cwd(), 'tests', 'fixtures');
const out = join(process.cwd(), 'examples', 'output');
mkdirSync(out, { recursive: true });

const renderer = new OpxRenderer(configFromEnv());
let failed = 0;
for (const file of readdirSync(fixtures).sort()) {
    const match = /^(\d\d-.+|showcase)\.xml$/.exec(file);
    if (!match) continue;
    const name = match[1] === 'showcase' ? 'showcase-example' : match[1];
    const result = await generatePedigree(
        { xml: readFileSync(join(fixtures, file), 'utf8') },
        renderer,
    );
    const image = result.content.find(c => c.type === 'image');
    if (!image || image.type !== 'image') {
        failed++;
        console.error(
            `FAILED ${file}: ${result.content.map(c => (c.type === 'text' ? c.text : '')).join(' ')}`,
        );
        continue;
    }
    writeFileSync(join(out, `${name}.png`), Buffer.from(image.data, 'base64'));
    console.log(`rendered ${name}.png`);
}
await renderer.close();
process.exit(failed ? 1 : 0);
