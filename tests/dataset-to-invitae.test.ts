import { describe, it, expect } from 'vitest';
import {
    buildOpxModel,
    datasetToInvitae,
    DatasetConversionError,
} from '../src/opx/dataset-to-invitae.js';
import type { Individual } from '../src/types.js';
import { COMPLEX, SIMPLE } from './fixtures.js';

const NOW = new Date('2026-06-01T00:00:00Z');
const person = (m: ReturnType<typeof buildOpxModel>, key: string) => {
    const p = m.people.find(x => x.key === key);
    if (!p) throw new Error(`no ${key}`);
    return p;
};
const idOf = (m: ReturnType<typeof buildOpxModel>, key: string) =>
    person(m, key).id;

describe('dataset-to-invitae: people', () => {
    it('puts the proband at id 0 and maps sex to OPX gender codes', () => {
        const m = buildOpxModel(SIMPLE, NOW);
        expect(person(m, 'Kid').id).toBe(0);
        expect(person(m, 'Kid').pat).toBe(true);
        expect(person(m, 'Dad').gender).toBe(0);
        expect(person(m, 'Mum').gender).toBe(1);
        const u = buildOpxModel(
            [{ name: 'U', sex: 'U', top_level: true, proband: true }],
            NOW,
        );
        expect(u.people[0].gender).toBe(2);
    });

    it('maps age, deceased and year of birth', () => {
        const m = buildOpxModel(
            [
                { name: 'A', sex: 'F', top_level: true, age: 40 },
                { name: 'B', sex: 'M', top_level: true, status: 1, age: 70 },
                { name: 'C', sex: 'M', top_level: true, yob: 1990 },
                {
                    name: 'D',
                    sex: 'M',
                    top_level: true,
                    status: 1,
                    yob: 1900,
                    yod: 1960,
                },
            ]
                .map(p => p as Individual)
                .concat([]),
            NOW,
            { allowDisconnected: true },
        );
        expect(person(m, 'A').age).toBe('40 yrs');
        expect(person(m, 'B').status).toBe('1');
        expect(person(m, 'B').ageAtDeath).toBe('70');
        expect(person(m, 'C').age).toBe('36 yrs');
        expect(person(m, 'D').ageAtDeath).toBe('60');
    });

    it('assigns one colour per condition in order of appearance and reuses it', () => {
        const m = buildOpxModel(COMPLEX, NOW);
        const colours = m.conditions;
        expect(colours.map(c => c.name)).toEqual([
            'Colon cancer',
            'Breast cancer',
        ]);
        expect(colours.map(c => c.color)).toEqual(['0', '9']);
        const x = person(m, 'X');
        expect(x.conditions).toEqual([
            { name: 'Breast cancer', atdiag: '33 yrs', color: '9' },
        ]);
        expect(person(m, 'H').conditions[0].color).toBe('9');
    });

    it('maps adoption, carrier, pregnancy and loss', () => {
        const m = buildOpxModel(
            [
                { name: 'P', sex: 'F', top_level: true },
                { name: 'F', sex: 'M', top_level: true },
                {
                    name: 'In',
                    sex: 'M',
                    mother: 'P',
                    father: 'F',
                    noparents: true,
                },
                {
                    name: 'Out',
                    sex: 'F',
                    mother: 'P',
                    father: 'F',
                    adoption_type: 'out',
                },
                {
                    name: 'Car',
                    sex: 'F',
                    mother: 'P',
                    father: 'F',
                    carrier: true,
                },
                {
                    name: 'Fet',
                    sex: 'U',
                    mother: 'P',
                    father: 'F',
                    pregnant: true,
                },
                {
                    name: 'Mis',
                    sex: 'U',
                    mother: 'P',
                    father: 'F',
                    terminated: true,
                    pregnancy_outcome: 'miscarriage',
                },
                {
                    name: 'Still',
                    sex: 'U',
                    mother: 'P',
                    father: 'F',
                    terminated: true,
                    pregnancy_outcome: 'stillbirth',
                },
            ],
            NOW,
        );
        expect(person(m, 'In').adoption).toBe(1);
        expect(person(m, 'Out').adoptionFrom).toBe(1);
        expect(person(m, 'Car').carrier).toBe(true);
        expect(person(m, 'Fet').fetus).toBe(true);
        expect(person(m, 'Mis').status).toBe('5');
        expect(person(m, 'Still').status).toBe('7');
    });

    it('maps gene tests to condition tests', () => {
        const m = buildOpxModel(
            [
                {
                    name: 'A',
                    sex: 'F',
                    top_level: true,
                    brca1_gene_test: { type: 'T', result: 'P' },
                    brca2_gene_test: { type: 'T', result: 'N' },
                    palb2_gene_test: { type: '-', result: '-' },
                    htt_gene_test: { type: 'T', result: 'P' },
                },
            ],
            NOW,
        );
        expect(person(m, 'A').tests).toEqual([
            { gene: 'BRCA1', classification: 'P' },
            { gene: 'BRCA2', classification: 'NEG' },
            { gene: 'HTT', classification: 'P' },
        ]);
    });
});

describe('dataset-to-invitae: families', () => {
    it('groups children by parent pair and lists siblings reciprocally (type 0)', () => {
        const m = buildOpxModel(SIMPLE, NOW);
        const fam = m.fams.find(f => f.kids.includes(idOf(m, 'Kid')))!;
        expect(fam.mother).toBe(idOf(m, 'Mum'));
        expect(fam.father).toBe(idOf(m, 'Dad'));
        expect(fam.kids.sort()).toEqual(
            [idOf(m, 'Kid'), idOf(m, 'Bro')].sort(),
        );
        expect(person(m, 'Kid').siblings.get(idOf(m, 'Bro'))).toBe(0);
        expect(person(m, 'Bro').siblings.get(idOf(m, 'Kid'))).toBe(0);
    });

    it('turns mztwin / dztwin markers into reciprocal sibling types 2 / 1', () => {
        const m = buildOpxModel(COMPLEX, NOW);
        const L = idOf(m, 'L'),
            N = idOf(m, 'N'),
            M = idOf(m, 'M'),
            O = idOf(m, 'O');
        expect(person(m, 'L').siblings.get(N)).toBe(2);
        expect(person(m, 'N').siblings.get(L)).toBe(2);
        expect(person(m, 'M').siblings.get(O)).toBe(1);
        expect(person(m, 'O').siblings.get(M)).toBe(1);
        expect(person(m, 'L').siblings.get(M)).toBe(0);
    });

    it('flags consanguinity when partners share an ancestor, and only then', () => {
        const m = buildOpxModel(COMPLEX, NOW);
        const consang = m.fams.filter(f => f.consanguinity);
        expect(consang).toHaveLength(1);
        expect(consang[0].mother).toBe(idOf(m, 'H'));
        expect(consang[0].father).toBe(idOf(m, 'K'));
        const plain = buildOpxModel(SIMPLE, NOW);
        expect(plain.fams.some(f => f.consanguinity)).toBe(false);
    });

    it('keeps a child with a single known parent attached to that parent', () => {
        const m = buildOpxModel(COMPLEX, NOW);
        const fam = m.fams.find(f => f.kids.includes(idOf(m, 'AA')))!;
        expect(fam.mother).toBe(idOf(m, 'T'));
        expect(fam.father).toBeUndefined();
    });

    it('builds one family per union for serial marriages', () => {
        const m = buildOpxModel(COMPLEX, NOW);
        const withE = m.fams.filter(f => f.father === idOf(m, 'E'));
        expect(withE).toHaveLength(2);
        expect(withE.map(f => f.mother).sort()).toEqual(
            [idOf(m, 'P1'), idOf(m, 'R')].sort(),
        );
    });

    it('marks the union as ended (ex=1) when a partner is divorced', () => {
        const m = buildOpxModel(
            [
                { name: 'M', sex: 'F', top_level: true, divorced: true },
                { name: 'F', sex: 'M', top_level: true },
                {
                    name: 'K',
                    sex: 'M',
                    mother: 'M',
                    father: 'F',
                    proband: true,
                },
            ],
            NOW,
        );
        expect(m.fams[0].ex).toBe(true);
    });
});

describe('dataset-to-invitae: compatibility fields', () => {
    it('keeps a manual consanguinity_degree as relation_degree', () => {
        const xml = datasetToInvitae(
            [
                {
                    name: 'M',
                    sex: 'F',
                    top_level: true,
                    consanguinity_degree: '1st cousins',
                },
                { name: 'F', sex: 'M', top_level: true },
                {
                    name: 'K',
                    sex: 'M',
                    mother: 'M',
                    father: 'F',
                    proband: true,
                },
            ],
            NOW,
        );
        expect(xml).toContain('consanguinity="1"');
        expect(xml).toContain('relation_degree="1st cousins"');
    });

    it('warns about accepted-but-undrawn fields instead of failing', () => {
        const m = buildOpxModel(
            [
                {
                    name: 'A',
                    sex: 'F',
                    top_level: true,
                    birth_order: 2,
                    infertility: true,
                },
            ],
            NOW,
        );
        expect(m.warnings.join(' ')).toMatch(/birth_order[\s\S]*infertility/);
    });
});

describe('dataset-to-invitae: partners', () => {
    const base: Individual[] = [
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
        { name: 'W', sex: 'F', top_level: true },
    ];

    it('declares a childless union as a fam without children and connects the spouse', () => {
        const m = buildOpxModel(base, NOW);
        const fam = m.fams.find(f => f.kids.length === 0)!;
        expect(fam.father).toBe(idOf(m, 'B'));
        expect(fam.mother).toBe(idOf(m, 'W'));
        expect(m.people).toHaveLength(4);
    });

    it('is symmetric: declaring it on either partner gives the same single union', () => {
        const flipped = base.map(i =>
            i.name === 'B'
                ? { ...i, partners: undefined }
                : i.name === 'W'
                  ? { ...i, partners: ['B'] }
                  : i,
        ) as Individual[];
        const a = buildOpxModel(base, NOW).fams.filter(
            f => f.kids.length === 0,
        );
        const b = buildOpxModel(flipped, NOW).fams.filter(
            f => f.kids.length === 0,
        );
        expect(a).toHaveLength(1);
        expect(b).toHaveLength(1);
        const both = buildOpxModel(
            base.map(i =>
                i.name === 'W' ? { ...i, partners: ['B'] } : i,
            ) as Individual[],
            NOW,
        );
        expect(both.fams.filter(f => f.kids.length === 0)).toHaveLength(1);
    });

    it('does not duplicate a union that already has children', () => {
        const ds: Individual[] = [
            ...base,
            { name: 'K', sex: 'F', mother: 'W', father: 'B' },
        ];
        const m = buildOpxModel(ds, NOW);
        expect(
            m.fams.filter(
                f => f.father === idOf(m, 'B') && f.mother === idOf(m, 'W'),
            ),
        ).toHaveLength(1);
        expect(m.fams.some(f => f.kids.length === 0)).toBe(false);
    });

    it('rejects unknown and self partners with valid names listed', () => {
        expect(() =>
            buildOpxModel(
                [
                    {
                        name: 'A',
                        sex: 'M',
                        top_level: true,
                        partners: ['Nobody'],
                    },
                ],
                NOW,
            ),
        ).toThrow(/Nobody[\s\S]*Valid names: A/);
        expect(() =>
            buildOpxModel(
                [{ name: 'A', sex: 'M', top_level: true, partners: ['A'] }],
                NOW,
            ),
        ).toThrow(/own partner/);
    });

    it('writes the childless fam into the XML', () => {
        const xml = datasetToInvitae(base, NOW);
        expect(xml).toMatch(
            /<fam id="f\d+" ex="0" consanguinity="0" link="0"><male id="0"\/><female id="3"\/><children><\/children><\/fam>/,
        );
    });
});

describe('dataset-to-invitae: labels', () => {
    it('labels every individual with display_name, falling back to name', () => {
        const m = buildOpxModel(
            [
                {
                    name: 'C',
                    sex: 'M',
                    top_level: true,
                    proband: true,
                    partners: ['D'],
                },
                { name: 'D', sex: 'F', top_level: true, display_name: 'Dora' },
            ],
            NOW,
        );
        expect(person(m, 'C').name).toBe('C');
        expect(person(m, 'D').name).toBe('Dora');
    });

    it('writes condition diagnosis ages as on-canvas comment lines', () => {
        const m = buildOpxModel(
            [
                {
                    name: 'H',
                    sex: 'F',
                    top_level: true,
                    conditions: [
                        { name: 'Breast cancer', age: 41 },
                        { name: 'Colon cancer' },
                    ],
                },
            ],
            NOW,
        );
        expect(person(m, 'H').comments).toBe('Breast cancer: 41\nColon cancer');
        const xml = datasetToInvitae(
            [
                {
                    name: 'H',
                    sex: 'F',
                    top_level: true,
                    conditions: [{ name: 'Breast cancer', age: 41 }],
                },
            ],
            NOW,
        );
        expect(xml).toContain('<comments value="Breast cancer: 41"/>');
    });
});

describe('dataset-to-invitae: validation', () => {
    it('rejects unknown parent references and lists the valid names', () => {
        expect(() =>
            buildOpxModel(
                [
                    { name: 'A', sex: 'M', top_level: true },
                    { name: 'B', sex: 'F', mother: 'Nobody' },
                ],
                NOW,
            ),
        ).toThrow(/Nobody[\s\S]*A, B/);
    });

    it('rejects duplicate names', () => {
        expect(() =>
            buildOpxModel(
                [
                    { name: 'A', sex: 'M', top_level: true },
                    { name: 'A', sex: 'F', top_level: true },
                ],
                NOW,
            ),
        ).toThrow(DatasetConversionError);
    });

    it('rejects ancestry cycles', () => {
        expect(() =>
            buildOpxModel(
                [
                    { name: 'A', sex: 'F', mother: 'B' },
                    { name: 'B', sex: 'F', mother: 'A' },
                ],
                NOW,
            ),
        ).toThrow(/cycle/i);
    });

    it('rejects individuals that are not connected, naming them and telling how to link them', () => {
        const ds: Individual[] = [
            ...SIMPLE,
            { name: 'Stranger', sex: 'M', top_level: true },
        ];
        expect(() => buildOpxModel(ds, NOW)).toThrow(DatasetConversionError);
        expect(() => buildOpxModel(ds, NOW)).toThrow(
            /not connected[\s\S]*Stranger[\s\S]*mother\/father[\s\S]*partners/i,
        );
    });

    it('never fabricates kinship: no placeholder person is ever added', () => {
        const m = buildOpxModel(COMPLEX, NOW);
        expect(m.people).toHaveLength(COMPLEX.length);
    });

    it('accepts a lone individual', () => {
        const m = buildOpxModel(
            [{ name: 'Solo', sex: 'F', top_level: true, proband: true }],
            NOW,
        );
        expect(m.people).toHaveLength(1);
    });
});

describe('dataset-to-invitae: XML', () => {
    it('emits well-formed OPX with indi before fam and escaped text', () => {
        const xml = datasetToInvitae(
            [
                {
                    name: 'A',
                    sex: 'M',
                    top_level: true,
                    display_name: 'Tom & <Jerry>',
                    conditions: [{ name: 'Crohn "x"' }],
                },
                {
                    name: 'B',
                    sex: 'F',
                    mother: undefined,
                    father: 'A',
                    proband: true,
                },
            ],
            NOW,
        );
        expect(xml.startsWith('<?xml')).toBe(true);
        expect(xml).toContain('<first_name value="Tom &amp; &lt;Jerry&gt;"/>');
        expect(xml).toContain('title="Crohn &quot;x&quot;"');
        expect(xml.indexOf('<fam ')).toBeGreaterThan(
            xml.lastIndexOf('</indi>'),
        );
        expect(xml).toContain('<tree ');
        expect(xml.trim().endsWith('</tree>')).toBe(true);
    });

    it('is deterministic for a fixed clock', () => {
        expect(datasetToInvitae(COMPLEX, NOW)).toBe(
            datasetToInvitae(COMPLEX, NOW),
        );
    });

    it('writes twin siblings and consanguinity into the XML', () => {
        const xml = datasetToInvitae(COMPLEX, NOW);
        expect(xml).toMatch(/<sibling id="\d+" type="2"\/>/);
        expect(xml).toMatch(/<sibling id="\d+" type="1"\/>/);
        expect(xml).toMatch(/consanguinity="1"/);
    });
});
