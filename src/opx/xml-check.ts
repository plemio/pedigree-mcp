import { DOMParser } from '@xmldom/xmldom';

/**
 * Read-only pre-import checks of an OPX/Invitae document. It never changes the XML: OPX imports exactly what
 * the caller sent. It only covers rules the OPX importer either does not enforce (it silently drops, ignores or
 * mis-draws the data) or reports less clearly than we can. What OPX already reports well (e.g. "disconnected
 * component") is left to OPX and its error mapper.
 */

export const MAX_XML_BYTES = 1_500_000;
const MAX_ISSUES = 25;

export interface XmlIssue {
    code: 'invalid_xml' | 'invalid_input';
    message: string;
    /** The LLMInstructions.md section that states the rule. */
    rule: string;
}

const R = {
    header: 'Root and Header Structure',
    indi: 'Field Encodings and Value Rules for <indi>',
    fam: 'Family Element (<fam>) Structure',
    connectivity: 'Connectivity Rule',
    siblings: 'Field Encodings and Value Rules for <indi> > <siblings>',
    conditions:
        'Field Encodings and Value Rules for <indi> > <conditions> (color)',
    checklist: 'Pre-Delivery Validation Checklist',
} as const;

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;
const AGE = /^\s*\d+\s*(yrs?|mo|wk)\s*$/i;
const DATE =
    /^(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{4}|\d{4}[/\-.]\d{1,2}[/\-.]\d{1,2})$/;
const STATUSES = ['0', '1', '3', '5', '6', '7'];

/** Same tolerance as OPX's own sanitizer: a markdown fence or text around the document is ignored. */
function unwrap(xml: string): string {
    let s = xml
        .trim()
        .replace(/^```[a-zA-Z0-9_-]*\s*\r?\n?/, '')
        .replace(/\r?\n?```\s*$/, '')
        .trim();
    // Locate the document start ignoring comments (blanked, same length, so offsets and lines are unchanged).
    const visible = s.replace(/<!--[\s\S]*?-->/g, m =>
        m.replace(/[^\n]/g, ' '),
    );
    const start = visible.search(/<\?xml|<!DOCTYPE|<tree\b/i);
    if (start > 0) s = s.substring(start);
    const end = s.match(/<\/tree>/i);
    if (end?.index !== undefined)
        s = s.substring(0, end.index + '</tree>'.length);
    return s;
}

const lineOf = (text: string, index: number): number =>
    text.slice(0, index).split('\n').length;

const quote = (ids: string[]): string => ids.map(i => `"${i}"`).join(', ');

interface Node {
    tagName: string;
    getAttribute(name: string): string | null;
    hasAttribute(name: string): boolean;
    childNodes: ArrayLike<{ nodeType: number }>;
}

const childElements = (el: Node, name?: string): Node[] =>
    Array.from(el.childNodes as ArrayLike<Node & { nodeType: number }>).filter(
        n => n.nodeType === 1 && (name === undefined || n.tagName === name),
    );

const childValue = (el: Node, name: string): string | null => {
    const c = childElements(el, name)[0];
    return c ? c.getAttribute('value') : null;
};

const mId0 = (els: Node[]): string | undefined =>
    els[0]?.getAttribute('id') ?? undefined;

export function checkOpxXml(xml: string): XmlIssue[] {
    const issues: XmlIssue[] = [];
    const add = (code: XmlIssue['code'], text: string, rule: string): void => {
        if (issues.length < MAX_ISSUES)
            issues.push({
                code,
                rule,
                message: `${text} (LLMInstructions.md, "${rule}")`,
            });
    };

    if (Buffer.byteLength(xml, 'utf8') > MAX_XML_BYTES) {
        add(
            'invalid_input',
            `The XML is too large (${Math.round(Buffer.byteLength(xml, 'utf8') / 1024)} KB, limit ${Math.round(MAX_XML_BYTES / 1024)} KB). Split the pedigree or remove unneeded detail.`,
            R.header,
        );
        return issues;
    }

    const text = unwrap(xml);
    const control = CONTROL.exec(text);
    if (control) {
        add(
            'invalid_xml',
            `The XML contains a control character (U+${control[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}) on line ${lineOf(text, control.index)}, which is not allowed in XML. Remove it from the text of that line.`,
            R.header,
        );
        return issues;
    }

    const amp =
        /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)([A-Za-z][A-Za-z0-9]*;)?/.exec(
            text,
        );
    if (amp) {
        const line = lineOf(text, amp.index);
        add(
            'invalid_xml',
            amp[1]
                ? `The entity &${amp[1]} (line ${line}) is not defined in XML: only &amp; &lt; &gt; &quot; &apos; and numeric references such as &#233; exist. Write the character itself or a numeric reference.`
                : `A bare "&" on line ${line} makes the XML invalid: write it as &amp; (and < as &lt;) inside names, comments and other attribute values.`,
            R.header,
        );
        return issues;
    }

    const parseErrors: string[] = [];
    let doc: ReturnType<DOMParser['parseFromString']> | undefined;
    try {
        doc = new DOMParser({
            // Warnings count too: xmldom only warns about things (unquoted values) that Chromium's parser rejects.
            onError: (_level, message) => {
                parseErrors.push(message);
            },
        }).parseFromString(text, 'text/xml');
    } catch (e) {
        parseErrors.push((e as Error).message);
    }
    if (parseErrors.length || !doc) {
        const first = parseErrors[0] ?? 'unparseable document';
        const at =
            /\[line:(\d+),col:(\d+)\]/.exec(first) ??
            (/unexpected end of input/i.test(first)
                ? ['', String(text.split('\n').length), 'end of document']
                : null);
        const hint = /missed quot/i.test(first)
            ? ' Attribute values must be quoted: id="3", never id=3.'
            : /attribute space is required/i.test(first)
              ? ' Attributes must be separated by a space.'
              : '';
        const reason = first
            .replace(/\[xmldom [a-z]+\]\s*/i, '')
            .replace(/@#\[.*$/s, '')
            .trim()
            .slice(0, 200);
        add(
            'invalid_xml',
            `The XML is not well-formed${at ? ` (line ${at[1]}, column ${at[2]}: ${reason})` : `: ${reason}`}. Provide one complete document: a <tree> root, all <indi> elements first, then the <fam> elements, every tag closed, attribute values quoted and special characters escaped (&amp; &lt; &gt; &quot;).${hint}`,
            R.header,
        );
        return issues;
    }

    const root = doc.documentElement as unknown as Node | null;
    if (!root || root.tagName !== 'tree') {
        add(
            'invalid_xml',
            `The root element is <${root?.tagName ?? 'none'}> but it must be <tree>.`,
            R.header,
        );
        return issues;
    }

    const indis = childElements(root, 'indi');
    const fams = childElements(root, 'fam');
    if (indis.length === 0) {
        add(
            'invalid_input',
            'The document has no <indi> element: add one <indi> per person, then the <fam> elements.',
            R.header,
        );
        return issues;
    }

    // ---- individuals
    const byId = new Map<string, Node>();
    const duplicates = new Set<string>();
    for (const i of indis) {
        const id = i.getAttribute('id');
        if (id === null || id === '') {
            add('invalid_input', 'An <indi> has no id attribute.', R.indi);
            continue;
        }
        if (byId.has(id)) duplicates.add(id);
        byId.set(id, i);
    }
    if (duplicates.size)
        add(
            'invalid_input',
            `Duplicate <indi> id ${quote([...duplicates])}: OPX would silently keep only the last one. Every <indi> needs a unique id.`,
            R.checklist,
        );

    const gender = new Map<string, string>();
    const probands: string[] = [];
    for (const [id, i] of byId) {
        const g = childValue(i, 'gender');
        if (g === null)
            add(
                'invalid_input',
                `<indi id="${id}"> has no <gender> element: OPX would silently draw an unknown-sex symbol. Use value 0 (male), 1 (female) or 2 (unknown).`,
                R.indi,
            );
        else {
            const st = childValue(i, 'status');
            const allowed = ['0', '1', '2'].concat(
                st === '3' || st === '5' ? ['-2'] : [],
            );
            if (!allowed.includes(g))
                add(
                    'invalid_input',
                    `<indi id="${id}"> has the invalid <gender value="${g}"/>: OPX would silently draw an unknown-sex symbol. Valid values are 0, 1, 2 (0 = male, 1 = female, 2 = unknown).`,
                    R.indi,
                );
            gender.set(id, g);
        }
        const status = childValue(i, 'status');
        if (status !== null && status !== '' && !STATUSES.includes(status))
            add(
                'invalid_input',
                `<indi id="${id}"> has the invalid <status value="${status}"/>: OPX would silently treat the person as alive. Valid values are ${STATUSES.join(', ')} (1 = deceased).`,
                R.indi,
            );
        const multiple = childElements(i, 'multiple')[0];
        if (
            i.getAttribute('pat') === '1' &&
            multiple?.getAttribute('value') !== '1'
        )
            probands.push(id);
        const age = childValue(i, 'age');
        if (age && !AGE.test(age) && !DATE.test(age.trim()))
            add(
                'invalid_input',
                `<indi id="${id}"> has the unreadable <age value="${age}"/>: OPX would silently not draw it. Write "N yrs", "N mo" (under 2 years) or "N wk" (under 2 months), or an exact date of birth MM/DD/YYYY.`,
                R.indi,
            );
        if (
            childValue(i, 'adoption') === '1' &&
            childValue(i, 'adoption_from') === '1'
        )
            add(
                'invalid_input',
                `<indi id="${id}"> is both adopted in (adoption=1) and placed for adoption (adoption_from=1): only one can apply.`,
                R.indi,
            );
    }
    if (probands.length === 0)
        add(
            'invalid_input',
            'No proband: none of the <indi> has pat="1". OPX would silently mark the first person as proband. Set pat="1" on the index patient (and pat="0" on everyone else).',
            R.indi,
        );
    else if (probands.length > 1)
        add(
            'invalid_input',
            `Exactly one <indi> must have pat="1" (the proband), found ${probands.length}: ${quote(probands)}. OPX would silently keep only the first.`,
            R.indi,
        );

    // ---- families
    const famMembers: string[][] = [];
    const parentsOf = new Map<string, string[]>();
    const famsOfChild = new Map<string, number[]>();
    const childFam = new Map<string, number>();
    fams.forEach((f, idx) => {
        const males = childElements(f, 'male');
        const females = childElements(f, 'female');
        const kids = childElements(
            childElements(f, 'children')[0] ??
                ({ childNodes: [] } as unknown as Node),
            'child',
        );
        const label = `<fam id="${f.getAttribute('id') ?? idx}">`;
        if (males.length > 1)
            add(
                'invalid_input',
                `${label} has more than one <male> (${quote(males.map(m => m.getAttribute('id') ?? ''))}): OPX would silently misplace the extra parent. A <fam> has at most one <male> and one <female>.`,
                R.fam,
            );
        if (females.length > 1)
            add(
                'invalid_input',
                `${label} has more than one <female> (${quote(females.map(m => m.getAttribute('id') ?? ''))}): OPX would silently misplace the extra parent. A <fam> has at most one <male> and one <female>.`,
                R.fam,
            );
        // A <fam> with neither parent is valid for OPX itself (it adds a hidden virtual parent, as in its own sample.xml);
        // if it leaves a group unreachable, OPX reports the disconnected component.
        for (const attr of ['ex', 'consanguinity']) {
            const v = f.getAttribute(attr);
            if (v !== null && v !== '0' && v !== '1')
                add(
                    'invalid_input',
                    `${label} has ${attr}="${v}": only 0 or 1 are valid (anything else is silently read as 0).`,
                    R.fam,
                );
        }
        const slot = (
            el: Node,
            role: 'male' | 'female',
        ): string | undefined => {
            const id = el.getAttribute('id') ?? '';
            if (!byId.has(id)) {
                add(
                    'invalid_input',
                    `${label} <${role} id="${id}"> refers to an id with no <indi>: OPX would silently ignore this parent. Add the <indi> or fix the id.`,
                    R.checklist,
                );
                return undefined;
            }
            return id;
        };
        const maleIds = males.map(m => slot(m, 'male'));
        const femaleIds = females.map(m => slot(m, 'female'));
        if (mId0(males) !== undefined && mId0(males) === mId0(females))
            add(
                'invalid_input',
                `${label} lists "${mId0(males)}" as both <male> and <female>: a person cannot be both parents of the same family.`,
                R.fam,
            );
        const mId = maleIds[0];
        const fId = femaleIds[0];
        // Gender vs <male>/<female> slot is NOT checked: OPX draws every symbol from <gender>; the slot only decides which side of the couple line a partner is on.
        const childIds = kids.map(k => k.getAttribute('id') ?? '');
        const twice = childIds.filter((c, n) => childIds.indexOf(c) !== n);
        if (twice.length)
            add(
                'invalid_input',
                `${label} lists the <child> ${quote([...new Set(twice)])} twice: OPX would draw a duplicate link. List each child once.`,
                R.fam,
            );
        const parents = [mId, fId].filter((x): x is string => !!x);
        const members = [...parents];
        for (const k of kids) {
            const cid = k.getAttribute('id') ?? '';
            if (!byId.has(cid)) {
                add(
                    'invalid_input',
                    `${label} <child id="${cid}"> refers to an id with no <indi>: OPX would silently drop this child. Add the <indi> or fix the id.`,
                    R.checklist,
                );
                continue;
            }
            members.push(cid);
            famsOfChild.set(cid, [...(famsOfChild.get(cid) ?? []), idx]);
            childFam.set(cid, idx);
            parentsOf.set(cid, [...(parentsOf.get(cid) ?? []), ...parents]);
        }
        famMembers.push(members);
    });
    for (const [cid, list] of famsOfChild)
        if (new Set(list).size > 1)
            add(
                'invalid_input',
                `<indi id="${cid}"> is a <child> of more than one <fam>. A person is the child of exactly one <fam> (their biological parents); they may be a parent in any number of <fam>s.`,
                R.fam,
            );

    // ---- couple kinship. OPX draws whatever it is given: "first cousins" written as two children of one <fam>
    // comes out as brother and sister. The drawn ancestry must not contradict what the couple is.
    const generations = (id: string): Map<string, number> => {
        const up = new Map<string, number>();
        let level = [id];
        for (let depth = 1; level.length; depth++) {
            const next: string[] = [];
            for (const child of level)
                for (const p of parentsOf.get(child) ?? [])
                    if (!up.has(p)) {
                        up.set(p, depth);
                        next.push(p);
                    }
            level = next;
        }
        return up;
    };
    fams.forEach((f, idx) => {
        const a = mId0(childElements(f, 'male'));
        const b = mId0(childElements(f, 'female'));
        if (a === undefined || b === undefined || a === b) return;
        const adoptedIn = (id: string): boolean => {
            const i = byId.get(id);
            return i !== undefined && childValue(i, 'adoption') === '1';
        };
        if (adoptedIn(a) || adoptedIn(b)) return;
        const label = `<fam id="${f.getAttribute('id') ?? idx}">`;
        const degree = (f.getAttribute('relation_degree') ?? '')
            .trim()
            .toLowerCase();
        const full = childFam.has(a) && childFam.get(a) === childFam.get(b);
        const half = (parentsOf.get(a) ?? []).some(p =>
            (parentsOf.get(b) ?? []).includes(p),
        );
        if (full || half) {
            const declared =
                f.getAttribute('consanguinity') === '1' &&
                degree === (full ? 'siblings' : 'half-siblings');
            if (!declared)
                add(
                    'invalid_input',
                    `${label}: the partners "${a}" and "${b}" are ${full ? 'children of the same <fam>' : 'children of the same parent'}, so they are drawn as ${full ? 'brother and sister' : 'half-siblings'}. First cousins are not siblings, their parents are. Only if the history says they are first cousins: when it names the relatives that link them, give each partner their own parental <fam> and make one parent of each a <child> of the shared grandparents' <fam> (tell the user any side you had to assume); when it does not, give them no shared parent and set consanguinity="1" relation_degree="1st cousins". Otherwise draw the relationship the history states, or consanguinity="0" if it states none. In every case remove the wrong parent-child links, delete placeholder people that are no longer needed and keep described relatives attached to the partner they belong to. A union that the history really describes as between siblings is covered in get_pedigree_documentation.`,
                    R.fam,
                );
            return;
        }
        const firstCousins =
            /\b(1st|first)[ -]+cousins?\b|\bcousine?s? germaine?s?\b/.test(
                degree.replace(/\s+/g, ' '),
            ) && !/removed|second|issu|enfant/.test(degree);
        if (!firstCousins) return;
        const ofA = generations(a);
        const ofB = generations(b);
        const shared = [...ofA.keys()].filter(p => ofB.has(p));
        const direct = ofA.has(b) || ofB.has(a);
        const nearest = shared.filter(
            p => ofA.get(p) === 2 && ofB.get(p) === 2,
        );
        const closer = shared.some(p => ofA.get(p) === 1 || ofB.get(p) === 1);
        if (direct || closer || (shared.length && !nearest.length))
            add(
                'invalid_input',
                `${label}: relation_degree says first cousins, but as drawn the partners "${a}" and "${b}" are not first cousins. First cousins share grandparents: exactly two generations above BOTH partners, with one parent of each being siblings. Fix the <child> links, or correct relation_degree if the history states another relationship.`,
                R.fam,
            );
    });

    // ---- cycles (a person being their own ancestor)
    const state = new Map<string, 1 | 2>();
    let cyclic: string | undefined;
    const visit = (id: string): void => {
        if (cyclic || state.get(id) === 2) return;
        if (state.get(id) === 1) {
            cyclic = id;
            return;
        }
        state.set(id, 1);
        for (const p of parentsOf.get(id) ?? []) visit(p);
        state.set(id, 2);
    };
    for (const id of byId.keys()) visit(id);
    if (cyclic)
        add(
            'invalid_input',
            `Ancestry cycle: <indi id="${cyclic}"> is their own ancestor. Check the <male>/<female>/<child> ids of the families around it.`,
            R.fam,
        );

    // ---- connectivity: OPX imports ONE connected graph (a <fam> without parents still joins its children)
    if (probands.length >= 1) {
        const root = new Map<string, string>(
            [...byId.keys()].map(id => [id, id]),
        );
        const find = (x: string): string => {
            let r = x;
            while (root.get(r) !== r) r = root.get(r)!;
            root.set(x, r);
            return r;
        };
        for (const members of famMembers)
            for (const m of members.slice(1))
                root.set(find(m), find(members[0]));
        const main = find(probands[0]);
        const groups = new Map<string, string[]>();
        for (const id of byId.keys())
            if (find(id) !== main)
                groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
        if (groups.size)
            add(
                'invalid_input',
                `${[...groups.values()].flat().length} <indi> not connected to the proband's family (OPX rejects a disconnected pedigree): ${[...groups.values()].map(g => quote(g)).join(' | ')} (each | separates a disconnected group). Every <indi> must be reachable from the proband through <fam> links (parent <-> child, both directions, and partners). Fix by linking each group to the family through a <fam> (a real parent/partner/child link), by adding anonymous placeholder parents or intermediate relatives with empty data as the instructions describe, or by drawing a separate pedigree for an unrelated family.`,
                R.connectivity,
            );
    }

    // ---- sibling / twin links
    const twinDeclared = new Map<string, string>();
    for (const [id, i] of byId) {
        for (const s of childElements(
            childElements(i, 'siblings')[0] ??
                ({ childNodes: [] } as unknown as Node),
            'sibling',
        )) {
            const sid = s.getAttribute('id') ?? '';
            const type = s.getAttribute('type') ?? '0';
            if (!byId.has(sid)) {
                add(
                    'invalid_input',
                    `<indi id="${id}"> lists the sibling "${sid}", which has no <indi>: OPX would silently ignore it. Fix or remove the <sibling>.`,
                    R.siblings,
                );
                continue;
            }
            if (!['0', '1', '2'].includes(type)) {
                add(
                    'invalid_input',
                    `<indi id="${id}"> <sibling id="${sid}"> has the invalid type "${type}": use 0 (sibling), 1 (twin) or 2 (identical twin).`,
                    R.siblings,
                );
                continue;
            }
            if (type !== '0') twinDeclared.set(`${id}>${sid}`, type);
        }
    }
    const seenPairs = new Set<string>();
    for (const [key, type] of twinDeclared) {
        const [a, b] = key.split('>');
        const pair = [a, b].sort().join('|');
        if (seenPairs.has(pair)) continue;
        seenPairs.add(pair);
        const back = twinDeclared.get(`${b}>${a}`);
        if (back === undefined)
            add(
                'invalid_input',
                `Twin link not reciprocal: <indi id="${a}"> lists "${b}" as a twin (type ${type}) but "${b}" does not list "${a}". Both twins must list each other with the same type.`,
                R.siblings,
            );
        else if (back !== type)
            add(
                'invalid_input',
                `Twin types disagree: "${a}" lists "${b}" with type ${type} but "${b}" lists "${a}" with type ${back}. Use the same type (1 = twins, 2 = identical twins) on both sides.`,
                R.siblings,
            );
        if (
            childFam.get(a) === undefined ||
            childFam.get(a) !== childFam.get(b)
        )
            add(
                'invalid_input',
                `Twins "${a}" and "${b}" are not children of the same <fam>: OPX would silently ignore the twin link. Twins are siblings of one pregnancy, so both must be a <child> of the same <fam>.`,
                R.siblings,
            );
        const ga = gender.get(a);
        const gb = gender.get(b);
        if (
            (type === '2' || back === '2') &&
            ga !== undefined &&
            gb !== undefined &&
            ga !== '2' &&
            gb !== '2' &&
            ga !== gb
        )
            add(
                'invalid_input',
                `"${a}" and "${b}" are marked monozygotic (type 2) but have different sexes: OPX would silently draw them as fraternal twins. Identical twins must be the same sex; use type 1 for fraternal twins.`,
                R.siblings,
            );
    }

    return issues;
}
