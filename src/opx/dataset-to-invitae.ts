import type { Individual } from '../types.js';

/**
 * Converts the historical JSON `dataset` format into OPX (Invitae) XML.
 * Only data is mapped here: every layout decision is delegated to OPX.
 */

export class DatasetConversionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'DatasetConversionError';
    }
}

export interface OpxCondition {
    name: string;
    atdiag?: string;
    color: string;
}

export interface OpxTest {
    gene: string;
    classification: string;
}

export interface OpxPerson {
    id: number;
    key: string;
    name: string;
    comments: string;
    gender: 0 | 1 | 2;
    sexAtBirth?: 'AMAB' | 'AFAB' | 'UAAB';
    pat: boolean;
    status: '0' | '1' | '3' | '5' | '7';
    fetus: boolean;
    age: string;
    ageAtDeath: string;
    carrier: boolean;
    adoption: 0 | 1;
    adoptionFrom: 0 | 1;
    ashkenazi: boolean;
    artRole?: 'Gamete donor (D)' | 'Surrogate (S)';
    conditions: OpxCondition[];
    tests: OpxTest[];
    siblings: Map<number, 0 | 1 | 2>;
}

export interface OpxFam {
    id: string;
    mother?: number;
    father?: number;
    kids: number[];
    consanguinity: boolean;
    relationDegree?: string;
    ex: boolean;
}

export interface OpxModel {
    people: OpxPerson[];
    fams: OpxFam[];
    conditions: { name: string; color: string }[];
    warnings: string[];
}

export interface ModelOptions {
    allowDisconnected?: boolean;
}

// OPX colour indices, in the order OPX's own instructions assign them.
const COLOR_CODES = ['0', '9', '1', '6', '8', '7', '5', '4', '3', '2'];

// Accepted for backward compatibility but with no OPX equivalent: reported as a warning, never an error.
const NOT_RENDERED = [
    'birth_order',
    'generation',
    'consultand',
    'anticipation',
    'infertility',
    'no_children_by_choice',
    'ectopic',
    'gene_copy_number',
    'relationship_type',
    'terminated_age',
] as const;

const GENE_TEST = /^(.+)_gene_test$/;

const GENDER_GLYPH: Record<string, 0 | 1 | 2> = {
    M: 0,
    TM: 0,
    F: 1,
    TF: 1,
    U: 2,
    NB: 2,
    GNC: 2,
};
const SEX_GLYPH: Record<Individual['sex'], 0 | 1 | 2> = { M: 0, F: 1, U: 2 };
const SAAB: Record<Individual['sex'], 'AMAB' | 'AFAB' | 'UAAB'> = {
    M: 'AMAB',
    F: 'AFAB',
    U: 'UAAB',
};

function yearsLabel(n: number): string {
    return `${Math.max(0, Math.round(n))} yrs`;
}

function classify(result: string): string {
    return result === 'P' ? 'P' : result === 'N' ? 'NEG' : '';
}

function conditionLines(ind: Individual): string {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const c of ind.conditions ?? []) {
        if (seen.has(c.name)) continue;
        seen.add(c.name);
        lines.push(typeof c.age === 'number' ? `${c.name}: ${c.age}` : c.name);
    }
    return lines.join('\n');
}

function buildPerson(
    ind: Individual,
    id: number,
    palette: Map<string, string>,
    now: Date,
): OpxPerson {
    const identity = typeof ind.gender === 'string' ? ind.gender : undefined;
    const gender = identity
        ? (GENDER_GLYPH[identity] ?? SEX_GLYPH[ind.sex])
        : SEX_GLYPH[ind.sex];
    const saab = ind.sex_assigned_at_birth ?? ind.sex;

    let status: OpxPerson['status'] = '0';
    if (ind.terminated) {
        status =
            ind.pregnancy_outcome === 'stillbirth'
                ? '7'
                : ind.pregnancy_outcome === 'induced_termination'
                  ? '3'
                  : '5';
    } else if (ind.status === 1) {
        status = '1';
    }

    let age = '';
    let ageAtDeath = '';
    if (status === '1') {
        if (typeof ind.age === 'number')
            ageAtDeath = String(Math.round(ind.age));
        else if (typeof ind.yob === 'number' && typeof ind.yod === 'number')
            ageAtDeath = String(ind.yod - ind.yob);
    } else if (status === '0') {
        if (typeof ind.age === 'number') age = yearsLabel(ind.age);
        else if (typeof ind.yob === 'number')
            age = yearsLabel(now.getUTCFullYear() - ind.yob);
    }

    const conditions: OpxCondition[] = [];
    for (const c of ind.conditions ?? []) {
        if (!palette.has(c.name))
            palette.set(c.name, COLOR_CODES[palette.size % COLOR_CODES.length]);
        if (conditions.some(x => x.name === c.name)) continue;
        conditions.push({
            name: c.name,
            ...(typeof c.age === 'number' && { atdiag: yearsLabel(c.age) }),
            color: palette.get(c.name)!,
        });
    }

    const tests: OpxTest[] = [];
    for (const [key, value] of Object.entries(ind)) {
        const match = GENE_TEST.exec(key);
        if (
            !match ||
            typeof value !== 'object' ||
            value === null ||
            Array.isArray(value)
        )
            continue;
        const result = (value as { result?: string }).result ?? '-';
        const classification = classify(result);
        if (!classification) continue;
        tests.push({ gene: match[1].toUpperCase(), classification });
    }

    return {
        id,
        key: ind.name,
        name: ind.display_name ?? ind.name,
        comments: conditionLines(ind),
        gender,
        ...(identity && identity !== ind.sex && { sexAtBirth: SAAB[saab] }),
        pat: false,
        status,
        fetus: ind.pregnant === true,
        age,
        ageAtDeath,
        carrier: ind.carrier === true || ind.obligate_carrier === true,
        adoption:
            ind.noparents === true ||
            ind.adoption_type === 'in' ||
            ind.adoption_type === 'foster'
                ? 1
                : 0,
        adoptionFrom: ind.adoption_type === 'out' ? 1 : 0,
        ashkenazi: ind.ashkenazi === 1,
        ...(ind.art_type && {
            artRole:
                ind.art_type === 'surrogate'
                    ? ('Surrogate (S)' as const)
                    : ('Gamete donor (D)' as const),
        }),
        conditions,
        tests,
        siblings: new Map(),
    };
}

function checkReferences(dataset: Individual[]): Map<string, Individual> {
    const byName = new Map<string, Individual>();
    for (const ind of dataset) {
        if (byName.has(ind.name))
            throw new DatasetConversionError(
                `Duplicate individual name "${ind.name}". Every individual needs a unique "name"; use display_name for the label.`,
            );
        byName.set(ind.name, ind);
    }
    const valid = [...byName.keys()].join(', ');
    for (const ind of dataset) {
        for (const ref of ind.partners ?? []) {
            if (ref === ind.name)
                throw new DatasetConversionError(
                    `"${ind.name}" cannot be their own partner.`,
                );
            if (!byName.has(ref))
                throw new DatasetConversionError(
                    `"${ind.name}" lists the unknown partner "${ref}". Add an individual named "${ref}" or fix the reference. Valid names: ${valid}.`,
                );
        }
        for (const ref of [ind.mother, ind.father]) {
            if (ref === undefined) continue;
            if (ref === ind.name)
                throw new DatasetConversionError(
                    `"${ind.name}" cannot be their own parent.`,
                );
            if (!byName.has(ref))
                throw new DatasetConversionError(
                    `"${ind.name}" references the unknown parent "${ref}". Add an individual named "${ref}" or fix the reference. Valid names: ${valid}.`,
                );
        }
    }
    return byName;
}

function ancestorsOf(
    start: string,
    byName: Map<string, Individual>,
): Set<string> {
    const seen = new Set<string>();
    const stack = [start];
    while (stack.length) {
        const current = byName.get(stack.pop()!);
        for (const parent of [current?.mother, current?.father]) {
            if (parent && !seen.has(parent)) {
                seen.add(parent);
                stack.push(parent);
            }
        }
    }
    return seen;
}

function assertNoCycles(byName: Map<string, Individual>): void {
    for (const name of byName.keys()) {
        if (ancestorsOf(name, byName).has(name))
            throw new DatasetConversionError(
                `Ancestry cycle: "${name}" is their own ancestor. Check the mother/father references around "${name}".`,
            );
    }
}

function components(model: OpxModel): Map<number, number[]> {
    const parent = new Map<number, number>(model.people.map(p => [p.id, p.id]));
    const find = (x: number): number => {
        let r = x;
        while (parent.get(r) !== r) r = parent.get(r)!;
        parent.set(x, r);
        return r;
    };
    for (const f of model.fams) {
        const members = [f.mother, f.father, ...f.kids].filter(
            (x): x is number => x !== undefined,
        );
        for (const m of members.slice(1)) parent.set(find(m), find(members[0]));
    }
    const groups = new Map<number, number[]>();
    for (const p of model.people)
        groups.set(find(p.id), [...(groups.get(find(p.id)) ?? []), p.id]);
    return groups;
}

function assertConnected(model: OpxModel): void {
    const groups = components(model);
    const mainRoot = [...groups.entries()].find(([, ids]) =>
        ids.includes(0),
    )![0];
    const lost = [...groups.entries()]
        .filter(([root]) => root !== mainRoot)
        .flatMap(([, ids]) =>
            ids.map(id => model.people.find(p => p.id === id)!.key),
        );
    if (!lost.length) return;
    throw new DatasetConversionError(
        `Individuals not connected to the proband's family: ${lost.join(', ')}. A pedigree is one connected family and nothing is inferred about kinship, so link each of them explicitly: through mother/father (as a child or parent of someone already in the family), or through partners (e.g. "partners":["name"]) for a spouse without children. If they belong to a separate family, generate a separate pedigree for it.`,
    );
}

export function buildOpxModel(
    dataset: Individual[],
    now: Date = new Date(),
    options: ModelOptions = {},
): OpxModel {
    if (!Array.isArray(dataset) || dataset.length === 0)
        throw new DatasetConversionError(
            'dataset must be a non-empty array of individuals.',
        );

    const byName = checkReferences(dataset);
    assertNoCycles(byName);
    const warnings: string[] = [];

    const probands = dataset.filter(i => i.proband);
    if (probands.length > 1)
        warnings.push(
            `Several individuals are flagged proband (${probands.map(p => p.name).join(', ')}); only "${probands[0].name}" is marked.`,
        );
    const probandName = probands[0]?.name ?? dataset[0].name;
    const ordered = [
        dataset.find(i => i.name === probandName)!,
        ...dataset.filter(i => i.name !== probandName),
    ];

    const palette = new Map<string, string>();
    for (const ind of dataset)
        for (const c of ind.conditions ?? [])
            if (!palette.has(c.name))
                palette.set(
                    c.name,
                    COLOR_CODES[palette.size % COLOR_CODES.length],
                );
    const people = ordered.map((ind, i) => buildPerson(ind, i, palette, now));
    people[0].pat = true;
    const idByName = new Map(people.map(p => [p.key, p.id]));
    const personById = new Map(people.map(p => [p.id, p]));

    // Group children by (mother, father) pair: one fam per union.
    const unions = new Map<
        string,
        { mother?: string; father?: string; kids: Individual[] }
    >();
    for (const ind of ordered) {
        if (!ind.mother && !ind.father) continue;
        const key = `${ind.mother ?? ''}|${ind.father ?? ''}`;
        if (!unions.has(key))
            unions.set(key, {
                mother: ind.mother,
                father: ind.father,
                kids: [],
            });
        unions.get(key)!.kids.push(ind);
    }

    const unionKeys = new Set(
        [...unions.values()]
            .filter(u => u.mother && u.father)
            .map(u => [u.mother, u.father].sort().join('|')),
    );
    const childless: Array<{ mother: string; father: string }> = [];
    for (const ind of ordered)
        for (const partner of ind.partners ?? []) {
            const key = [ind.name, partner].sort().join('|');
            if (unionKeys.has(key)) continue;
            unionKeys.add(key);
            const [a, b] = [ind, byName.get(partner)!];
            const male =
                a.sex === 'M' || (a.sex === 'U' && b.sex !== 'M') ? a : b;
            const female = male === a ? b : a;
            childless.push({ father: male.name, mother: female.name });
        }

    const unsupported = new Map<string, string[]>();
    for (const ind of dataset)
        for (const field of NOT_RENDERED)
            if (ind[field] !== undefined && ind[field] !== false)
                unsupported.set(field, [
                    ...(unsupported.get(field) ?? []),
                    ind.name,
                ]);
    for (const [field, names] of unsupported)
        warnings.push(
            `"${field}" (${names.join(', ')}) is accepted but not drawn: OPX has no symbol for it.`,
        );

    const divorced = new Set(dataset.filter(i => i.divorced).map(i => i.name));
    const fams: OpxFam[] = [];
    for (const u of unions.values()) {
        let consanguinity = false;
        if (u.mother && u.father) {
            const a = ancestorsOf(u.mother, byName).add(u.mother);
            const b = ancestorsOf(u.father, byName).add(u.father);
            consanguinity = [...a].some(x => b.has(x));
        }
        const degree = [u.mother, u.father]
            .map(n => (n ? byName.get(n)?.consanguinity_degree : undefined))
            .find((d): d is string => typeof d === 'string' && d !== '');
        if (degree) consanguinity = true;
        const kids = u.kids.map(k => idByName.get(k.name)!);
        fams.push({
            id: `f${fams.length}`,
            ...(u.mother && { mother: idByName.get(u.mother)! }),
            ...(u.father && { father: idByName.get(u.father)! }),
            kids,
            consanguinity,
            ...(degree && { relationDegree: degree }),
            ex:
                (!!u.mother && divorced.has(u.mother)) ||
                (!!u.father && divorced.has(u.father)),
        });

        for (const a of u.kids)
            for (const b of u.kids) {
                if (a === b) continue;
                const twin = (field: 'mztwin' | 'dztwin') =>
                    a[field] !== undefined && a[field] === b[field];
                const type = twin('mztwin') ? 2 : twin('dztwin') ? 1 : 0;
                personById
                    .get(idByName.get(a.name)!)!
                    .siblings.set(idByName.get(b.name)!, type);
            }
    }

    for (const u of childless) {
        const consanguinity = [
            ...ancestorsOf(u.mother, byName).add(u.mother),
        ].some(x => ancestorsOf(u.father, byName).add(u.father).has(x));
        fams.push({
            id: `f${fams.length}`,
            mother: idByName.get(u.mother)!,
            father: idByName.get(u.father)!,
            kids: [],
            consanguinity,
            ex: divorced.has(u.mother) || divorced.has(u.father),
        });
    }

    for (const field of ['mztwin', 'dztwin'] as const) {
        const groups = new Map<string, Individual[]>();
        for (const ind of dataset) {
            const marker = ind[field];
            if (typeof marker === 'string')
                groups.set(marker, [...(groups.get(marker) ?? []), ind]);
        }
        for (const [marker, members] of groups) {
            const pairs = new Set(
                members.map(m => `${m.mother ?? ''}|${m.father ?? ''}`),
            );
            if (
                members.length < 2 ||
                pairs.size > 1 ||
                members.some(m => !m.mother && !m.father)
            )
                warnings.push(
                    `${field} "${marker}" (${members.map(m => m.name).join(', ')}) is ignored: twins must share the same mother and father.`,
                );
        }
    }

    const model: OpxModel = {
        people,
        fams,
        conditions: [...palette].map(([name, color]) => ({ name, color })),
        warnings,
    };
    if (!options.allowDisconnected) assertConnected(model);
    return model;
}

const esc = (s: string): string =>
    s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

function personXml(p: OpxPerson): string {
    const notes: string[] = [];
    const note = (title: string, value: string) =>
        notes.push(
            `<note id="${notes.length + 1}" note_id="${notes.length + 1}" value="${esc(value)}" string_type="composite" string_title="${esc(title)}" string_value="${esc(value)}"/>`,
        );
    if (p.sexAtBirth) note('Sex assigned at birth', p.sexAtBirth);
    if (p.artRole) note('Assisted reproduction', p.artRole);
    if (p.ashkenazi) note('Ethnicity', 'Ashkenazi Jewish');

    const siblings = p.siblings.size
        ? `<siblings>${[...p.siblings].map(([id, type]) => `<sibling id="${id}" type="${type}"/>`).join('')}</siblings>`
        : '';
    const conditions = p.conditions.length
        ? `<conditions>${p.conditions
              .map(
                  c =>
                      `<condition code="${esc(c.name)}" title="${esc(c.name)}" shortenTitle="${esc(c.name)}" type="" onset="" atdiag="${c.atdiag ?? ''}" note="" color="${c.color}" visible="1" ontology="All" status="affected"><note value=""/></condition>`,
              )
              .join('')}</conditions>`
        : '';
    const tests = p.tests.length
        ? `<condition_tests>${p.tests.map(t => `<test name="${esc(t.gene)}" title="${esc(t.gene)}" value="" classification="${t.classification}"/>`).join('')}</condition_tests>`
        : '';

    return (
        `<indi id="${p.id}" pat="${p.pat ? 1 : 0}" MRN=""><marked_by value="0"/><first_name value="${esc(p.name)}"/><last_name value=""/>` +
        `<gender value="${p.gender}"/><status value="${p.status}"/><comments value="${esc(p.comments).replace(/\n/g, '&#10;')}"/><cause value=""/><age value="${p.age}"/>` +
        `<weight display="imperial" value=""/><height display="imperial" value=""/><carrier value="${p.carrier ? 1 : 0}"/>` +
        `<adoption value="${p.adoption}"/><adoption_from value="${p.adoptionFrom}"/><smoker value="3"/><obese value="0"/>` +
        `<age_at_death value="${p.ageAtDeath}"/><medications value=""/><allergies value=""/><fertilization value="0"/>` +
        `<fetus value="${p.fetus ? 1 : 0}"/><multiple value="0">0</multiple><attrib_data/>` +
        siblings +
        conditions +
        tests +
        (notes.length ? `<notes>${notes.join('')}</notes>` : '') +
        `<gail_properties/></indi>`
    );
}

function famXml(f: OpxFam): string {
    return (
        `<fam id="${f.id}" ex="${f.ex ? 1 : 0}" consanguinity="${f.consanguinity ? 1 : 0}" link="0"${f.relationDegree ? ` relation_degree="${esc(f.relationDegree)}"` : ''}>` +
        (f.father !== undefined ? `<male id="${f.father}"/>` : '') +
        (f.mother !== undefined ? `<female id="${f.mother}"/>` : '') +
        `<children>${f.kids.map(k => `<child id="${k}"/>`).join('')}</children></fam>`
    );
}

const pad = (n: number): string => String(n).padStart(2, '0');
const stamp = (d: Date): string =>
    `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;

export function modelToInvitae(
    model: OpxModel,
    now: Date = new Date(),
): string {
    const t = stamp(now);
    return (
        `<?xml version="1.0" encoding="UTF-8"?><tree created="${t}" opened="${t}" condition_mask="null" purpose="10000" guid="00000000-0000-4000-8000-000000000001">` +
        `<metainformation/><notes/><orders/><settings><risk_assessment value="0"/><risk_analysis value="0"/><risk_analysis_for_family value="0"/></settings>` +
        model.people.map(personXml).join('') +
        model.fams.map(famXml).join('') +
        `</tree>`
    );
}

export function datasetToInvitae(
    dataset: Individual[],
    now: Date = new Date(),
    options: ModelOptions = {},
): string {
    return modelToInvitae(buildOpxModel(dataset, now, options), now);
}
