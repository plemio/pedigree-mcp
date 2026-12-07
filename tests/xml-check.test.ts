import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { checkOpxXml, MAX_XML_BYTES } from '../src/opx/xml-check.js';
import { fixture } from './helpers.js';
import { getDocumentation } from '../src/tools/get-documentation.js';

interface P {
    id: number | string;
    gender?: string | null;
    status?: string;
    pat?: number;
    age?: string;
    siblings?: Array<[number | string, string]>;
    conditions?: Array<{ title: string; color?: string; hex?: string }>;
    adoption?: string;
    adoptionFrom?: string;
}
const indi = (p: P): string =>
    `<indi id="${p.id}" pat="${p.pat ?? 0}" MRN=""><marked_by value="0"/><first_name value="n${p.id}"/><last_name value=""/>` +
    (p.gender === null ? '' : `<gender value="${p.gender ?? '0'}"/>`) +
    `<status value="${p.status ?? '0'}"/><comments value=""/><cause value=""/><age value="${p.age ?? ''}"/>` +
    `<carrier value="0"/><adoption value="${p.adoption ?? '0'}"/><adoption_from value="${p.adoptionFrom ?? '0'}"/>` +
    `<age_at_death value=""/><fetus value="0"/>` +
    (p.siblings
        ? `<siblings>${p.siblings.map(([id, t]) => `<sibling id="${id}" type="${t}"/>`).join('')}</siblings>`
        : '') +
    (p.conditions
        ? `<conditions>${p.conditions
              .map(
                  c =>
                      `<condition code="${c.title}" title="${c.title}" color="${c.color ?? ''}"${c.hex ? ` color_hex="${c.hex}"` : ''} status="affected"/>`,
              )
              .join('')}</conditions>`
        : '') +
    `</indi>`;
const fam = (
    male: string | number | null,
    female: string | number | null,
    kids: Array<string | number>,
    extra = '',
): string =>
    `<fam id="f" ex="0" consanguinity="0" link="0"${extra}>` +
    (male === null ? '' : `<male id="${male}"/>`) +
    (female === null ? '' : `<female id="${female}"/>`) +
    `<children>${kids.map(k => `<child id="${k}"/>`).join('')}</children></fam>`;
const tree = (body: string): string =>
    `<?xml version="1.0"?><tree>${body}</tree>`;

const base = (): P[] => [
    { id: 0, gender: '1', pat: 1 },
    { id: 1, gender: '0' },
    { id: 2, gender: '1' },
];
const ok = (...fams: string[]) =>
    tree(base().map(indi).join('') + fams.join(''));
const issues = (xml: string): string[] => checkOpxXml(xml).map(i => i.message);
const joined = (xml: string): string => issues(xml).join('\n');

describe('checkOpxXml: accepts valid documents', () => {
    it('accepts every fixture (gallery, complex, big, sample)', () => {
        const names = readdirSync(new URL('./fixtures', import.meta.url))
            .filter(f => f.endsWith('.xml'))
            .map(f => f.replace(/\.xml$/, ''));
        expect(names.length).toBeGreaterThan(20);
        for (const n of names) expect(issues(fixture(n)), n).toEqual([]);
    });

    it('accepts a minimal valid family', () => {
        expect(issues(ok(fam(1, 2, [0])))).toEqual([]);
    });

    it('accepts a <fam> with no parent, which OPX handles with a hidden virtual parent (its own sample.xml has one)', () => {
        expect(issues(ok(fam(1, 2, [0]), fam(null, null, [1])))).toEqual([]);
    });

    it('accepts same-sex couples and a markdown fence around the XML (OPX tolerates both)', () => {
        const two = tree(
            [
                indi({ id: 0, gender: '1', pat: 1 }),
                indi({ id: 1, gender: '1' }),
                indi({ id: 2, gender: '1' }),
                fam(1, 0, [2]),
            ].join(''),
        );
        expect(issues(two)).toEqual([]);
        expect(issues('```xml\n' + ok(fam(1, 2, [0])) + '\n```')).toEqual([]);
    });
});

describe('checkOpxXml: structure', () => {
    it('reports XML that is not well-formed with line and column', () => {
        const r = checkOpxXml('<tree>\n<indi id="0"');
        expect(r[0].code).toBe('invalid_xml');
        expect(r[0].message).toMatch(/line \d+/i);
    });

    it('rejects a bare & with the line and how to escape it', () => {
        const xml = ok(fam(1, 2, [0])).replace('n1', 'Tom & Jerry');
        const m = joined(xml);
        expect(m).toMatch(/line 1[\s\S]*&amp;/i);
        expect(checkOpxXml(xml)[0].code).toBe('invalid_xml');
        expect(
            issues(
                ok(fam(1, 2, [0])).replace('n1', 'Tom &amp; Jerry &#233; &lt;'),
            ),
        ).toEqual([]);
    });

    it('rejects unquoted attribute values and unknown entities with guidance', () => {
        expect(joined(ok(fam(1, 2, [0])).replace('id="1"', 'id=1'))).toMatch(
            /quote/i,
        );
        expect(joined(ok(fam(1, 2, [0])).replace('n2', 'a&nbsp;b'))).toMatch(
            /&nbsp;[\s\S]*&amp;/,
        );
    });

    it('requires a <tree> root', () => {
        expect(joined('<root><indi id="0"/></root>')).toMatch(/<tree>/);
    });

    it('rejects XML-invalid control characters and names the line', () => {
        const xml = ok(fam(1, 2, [0])).replace('n0', 'n\u0007x');
        const r = checkOpxXml(xml);
        expect(r[0].message).toMatch(/control character[\s\S]*line 1/i);
    });

    it('enforces the size limit', () => {
        const r = checkOpxXml('<tree>' + ' '.repeat(MAX_XML_BYTES) + '</tree>');
        expect(r[0].message).toMatch(/too large/i);
    });

    it('reports an empty pedigree', () => {
        expect(joined('<tree></tree>')).toMatch(/no <indi>/);
    });
});

describe('checkOpxXml: connectivity (same rule as OPX: one connected graph)', () => {
    it('reports every group not connected to the proband, with ids, the rule and the fix', () => {
        const xml = tree(
            [
                ...base().map(indi),
                indi({ id: 7, gender: '0' }),
                indi({ id: 8, gender: '1' }),
                indi({ id: 9, gender: '0' }),
                indi({ id: 10, gender: '1' }),
                fam(1, 2, [0]),
                fam(7, 8, [9]),
                `<fam id="x" ex="0" consanguinity="0" link="0"><male id="9"/></fam>`,
            ].join(''),
        );
        const m = joined(xml);
        expect(m).toMatch(/not connected[\s\S]*"7", "8", "9"[\s\S]*"10"/);
        expect(m).toMatch(/Connectivity Rule/);
        expect(m).toMatch(/placeholder[\s\S]*separate pedigree/i);
        expect(m).not.toMatch(/"0"[^\n]*not connected/);
    });

    it('a <fam> without parents still connects its children', () => {
        const xml = tree(
            [
                ...base().map(indi),
                indi({ id: 3, gender: '1' }),
                fam(1, 2, [0]),
                fam(null, null, [0, 3]),
            ].join(''),
        );
        // person 0 is a child of two families here; only connectivity is asserted
        expect(joined(xml)).not.toMatch(/not connected/);
    });

    it('a lone <indi> is connected only when it is the sole person', () => {
        expect(issues(tree(indi({ id: 0, pat: 1 })))).toEqual([]);
        expect(joined(tree(indi({ id: 0, pat: 1 }) + indi({ id: 1 })))).toMatch(
            /not connected[\s\S]*"1"/,
        );
    });

    it('is not reported twice and is skipped when there is no proband (the proband error covers it)', () => {
        const none = tree(indi({ id: 0 }) + indi({ id: 1 }));
        expect(joined(none)).not.toMatch(/not connected/);
    });
});

describe('checkOpxXml: low-severity rules', () => {
    it('rejects a duplicate <child> in one <fam>', () => {
        expect(joined(ok(fam(1, 2, [0, 0])))).toMatch(/"0" twice/i);
    });

    it('rejects the same id as both <male> and <female>', () => {
        expect(joined(ok(fam(1, 1, [0])))).toMatch(
            /"1"[\s\S]*both <male> and <female>/i,
        );
    });

    it('rejects an age with two units (the doc: one number and one unit)', () => {
        expect(
            joined(tree(indi({ id: 0, pat: 1, age: '40 yrs 5 mo' }))),
        ).toMatch(/age[\s\S]*"40 yrs 5 mo"/);
        expect(
            joined(tree(indi({ id: 0, pat: 1, age: 'about 40 yrs' }))),
        ).toMatch(/age/);
        expect(issues(tree(indi({ id: 0, pat: 1, age: ' 40 yrs ' })))).toEqual(
            [],
        );
    });

    it('finds <tree> after comments, processing instructions and a DOCTYPE, even if a comment mentions <tree>', () => {
        const body = ok(fam(1, 2, [0])).replace('<?xml version="1.0"?>', '');
        const wrapped = `<?xml version="1.0"?><!-- exported from <tree> v2 --><?app note?>${body}`;
        expect(issues(wrapped)).toEqual([]);
        expect(issues('```xml\n<!-- <tree> -->\n' + body + '\n```')).toEqual(
            [],
        );
    });
});

describe('checkOpxXml: silent mis-draw rules', () => {
    it('duplicate <indi> ids (the last silently wins)', () => {
        const xml = tree(
            [
                indi({ id: 0, gender: '1', pat: 1 }),
                indi({ id: 0, gender: '0' }),
            ].join(''),
        );
        expect(joined(xml)).toMatch(/duplicate[\s\S]*"0"/i);
    });

    it('fam members and children pointing to missing ids (silently dropped)', () => {
        const m = joined(ok(fam(1, 9, [0])));
        expect(m).toMatch(/female[\s\S]*"9"[\s\S]*no <indi>/i);
        const c = joined(ok(fam(1, 2, [0, 7])));
        expect(c).toMatch(/child[\s\S]*"7"/i);
    });

    it('more than one <male> or <female> in a fam', () => {
        const xml = ok(
            `<fam id="f" ex="0" consanguinity="0" link="0"><male id="1"/><male id="2"/><female id="2"/><children><child id="0"/></children></fam>`,
        );
        expect(joined(xml)).toMatch(/more than one <male>/i);
    });

    it('a person who is a child of two fams', () => {
        expect(joined(ok(fam(1, 2, [0]), fam(1, 2, [0])))).toMatch(
            /id="0"[\s\S]*of more than one <fam>/i,
        );
    });

    it('a parent-child cycle', () => {
        const xml = tree(
            [
                indi({ id: 0, gender: '1', pat: 1 }),
                indi({ id: 1, gender: '1' }),
                fam(null, 0, [1]),
                fam(null, 1, [0]),
            ].join(''),
        );
        expect(joined(xml)).toMatch(/cycle/i);
    });

    it('invalid or missing <gender> (OPX silently reads unknown sex)', () => {
        expect(joined(tree(indi({ id: 0, gender: '5', pat: 1 })))).toMatch(
            /gender[\s\S]*"5"[\s\S]*0, 1, 2/,
        );
        expect(joined(tree(indi({ id: 0, gender: null, pat: 1 })))).toMatch(
            /no <gender>/i,
        );
    });

    it('invalid <status> values', () => {
        expect(joined(tree(indi({ id: 0, status: '2', pat: 1 })))).toMatch(
            /status[\s\S]*"2"[\s\S]*0, 1, 3, 5, 6, 7/,
        );
    });

    it('requires exactly one proband (OPX would otherwise mark the first person)', () => {
        const none = tree(indi({ id: 0 }));
        expect(joined(none)).toMatch(/none[\s\S]*pat="1"/i);
        const two = tree(indi({ id: 0, pat: 1 }) + indi({ id: 1, pat: 1 }));
        expect(joined(two)).toMatch(/exactly one[\s\S]*"0", "1"/i);
    });

    it('unparseable <age> (silently not drawn)', () => {
        expect(joined(tree(indi({ id: 0, pat: 1, age: 'forty' })))).toMatch(
            /age[\s\S]*"forty"[\s\S]*N yrs/,
        );
        for (const a of [
            '40 yrs',
            '17 mo',
            '2 wk',
            '03/15/1990',
            '1990-03-15',
            '',
        ])
            expect(issues(tree(indi({ id: 0, pat: 1, age: a }))), a).toEqual(
                [],
            );
    });

    it('contradictory adoption flags', () => {
        expect(
            joined(
                tree(indi({ id: 0, pat: 1, adoption: '1', adoptionFrom: '1' })),
            ),
        ).toMatch(/adoption/i);
    });

    it('twin links: unknown id, different fams, mismatched types, mixed-sex MZ', () => {
        const twinFam = (types: [string, string], genders: [string, string]) =>
            tree(
                [
                    indi({
                        id: 0,
                        gender: genders[0],
                        pat: 1,
                        siblings: [[3, types[0]]],
                    }),
                    indi({ id: 1, gender: '0' }),
                    indi({ id: 2, gender: '1' }),
                    indi({
                        id: 3,
                        gender: genders[1],
                        siblings: [[0, types[1]]],
                    }),
                    fam(1, 2, [0, 3]),
                ].join(''),
            );
        expect(issues(twinFam(['1', '1'], ['1', '1']))).toEqual([]);
        expect(joined(twinFam(['1', '2'], ['1', '1']))).toMatch(
            /"0"[\s\S]*"3"[\s\S]*type 1[\s\S]*type 2/,
        );
        expect(joined(twinFam(['2', '2'], ['1', '0']))).toMatch(
            /"0"[\s\S]*"3"[\s\S]*monozygotic[\s\S]*same sex/i,
        );
        const ghost = tree(
            [indi({ id: 0, pat: 1, siblings: [[9, '1']] })].join(''),
        );
        expect(joined(ghost)).toMatch(/sibling[\s\S]*"9"/i);
        const apart = tree(
            [
                indi({ id: 0, gender: '1', pat: 1, siblings: [[3, '1']] }),
                indi({ id: 1, gender: '0' }),
                indi({ id: 2, gender: '1' }),
                indi({ id: 3, gender: '1', siblings: [[0, '1']] }),
                indi({ id: 4, gender: '0' }),
                fam(1, 2, [0]),
                fam(4, 2, [3]),
            ].join(''),
        );
        expect(joined(apart)).toMatch(
            /twins[\s\S]*"0"[\s\S]*"3"[\s\S]*same <fam>/i,
        );
    });

    it('fam attribute values ex / consanguinity', () => {
        const xml = ok(
            `<fam id="f" ex="2" consanguinity="yes" link="0"><male id="1"/><female id="2"/><children><child id="0"/></children></fam>`,
        );
        expect(joined(xml)).toMatch(/ex[\s\S]*consanguinity/i);
    });

    it('every error cites the matching LLMInstructions rule', () => {
        const r = checkOpxXml(tree(indi({ id: 0, gender: '5', pat: 1 })));
        expect(r[0].rule).toMatch(/Gender|Field Encodings/);
        expect(r[0].message).toMatch(/LLMInstructions/);
    });
});

describe('checkOpxXml: couple kinship (parents drawn as siblings)', () => {
    const people = (n: number): string =>
        Array.from({ length: n }, (_, id) =>
            indi({ id, gender: id % 2 ? '1' : '0', pat: id === 0 ? 1 : 0 }),
        ).join('');
    const couple = (
        male: number,
        female: number,
        kids: number[],
        degree?: string,
    ): string =>
        fam(
            male,
            female,
            kids,
            degree === undefined ? '' : ` relation_degree="${degree}"`,
        );

    // 4 + 3 are both children of 2 + 1: brother and sister
    const siblingCouple = (degree?: string): string =>
        tree(people(5) + couple(2, 1, [4, 3]) + couple(4, 3, [0], degree));

    it('refuses parents who are children of the same <fam>, even labelled first cousins', () => {
        for (const degree of [undefined, '1st cousins', 'cousins germains']) {
            const msg = joined(siblingCouple(degree));
            expect(msg).toMatch(/"4" and "3"[\s\S]*brother and sister/);
            expect(msg).toMatch(/first cousins/i);
        }
    });

    it('refuses parents who share one parent (half-siblings)', () => {
        const xml = tree(
            people(6) +
                couple(2, 1, [4]) +
                couple(2, 5, [3]) +
                couple(4, 3, [0]),
        );
        expect(joined(xml)).toMatch(/"4" and "3"[\s\S]*half-siblings/);
    });

    it('draws a sibling union only when declared on a consanguineous <fam>, with the matching degree', () => {
        const related = (xml: string): string =>
            xml.replace(
                /consanguinity="0"( link="0" relation_degree)/,
                'consanguinity="1"$1',
            );
        expect(issues(related(siblingCouple('Siblings')))).toEqual([]);
        expect(joined(siblingCouple('siblings'))).toMatch(/brother and sister/);
        expect(joined(related(siblingCouple('half-siblings')))).toMatch(
            /brother and sister/,
        );
    });

    it('does not hand out the sibling declaration in the error itself', () => {
        expect(joined(siblingCouple('1st cousins'))).not.toMatch(
            /relation_degree="(half-)?siblings"/,
        );
    });

    it('never tells to write "first cousins" unless the history says so', () => {
        expect(joined(siblingCouple())).toMatch(
            /Only if the history says they are first cousins[\s\S]*consanguinity="0" if it states none/,
        );
    });

    it('refuses "first cousins" when the drawn ancestors make another degree (uncle and niece)', () => {
        // 2+1 -> 4 and 6; 6+5 -> 3; 4+3 -> 0
        const xml = (degree: string) =>
            tree(
                people(7) +
                    couple(2, 1, [4, 6]) +
                    couple(6, 5, [3]) +
                    couple(4, 3, [0], degree),
            );
        for (const degree of [
            '1st cousins',
            'First cousin',
            'cousins germains',
        ])
            expect(joined(xml(degree))).toMatch(
                /"4" and "3"[\s\S]*not first cousins/,
            );
        expect(issues(xml('1st cousins once removed'))).toEqual([]);
        expect(issues(xml('uncle and niece'))).toEqual([]);
        for (const degree of [
            'issus de cousins germains',
            'enfants de cousins germains',
            'second cousins (their parents are first cousins)',
        ])
            expect(issues(xml(degree))).toEqual([]);
    });

    it('accepts a couple where one partner was adopted into the family (no biological link)', () => {
        const xml = siblingCouple().replace(
            /(<indi id="4"[\s\S]*?<adoption value=")0"/,
            '$11"',
        );
        expect(xml).toContain('<adoption value="1"/>');
        expect(issues(xml)).toEqual([]);
    });

    it('accepts real first cousins: their parents are siblings, they are not', () => {
        // 2+1 -> 4, 3 and 7; 4+5 -> 6; 8+3 -> 9; 6+9 -> 0
        const xml = tree(
            people(10) +
                couple(2, 1, [4, 3, 7]) +
                couple(4, 5, [6]) +
                couple(8, 3, [9]) +
                couple(6, 9, [0], '1st cousins'),
        );
        expect(issues(xml)).toEqual([]);
    });
});

describe('getDocumentation: consanguinity', () => {
    it('tells how to write first cousins without making them siblings', () => {
        const doc = getDocumentation();
        expect(doc).toMatch(/NEVER[^\n]*same <fam>/);
        expect(doc).toMatch(/First cousins[^\n]*their parents are siblings/);
        expect(doc).toMatch(/relation_degree="siblings"/);
    });
});
