import { readFileSync } from 'node:fs';

export const fixture = (name: string): string =>
    readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), 'utf8');
