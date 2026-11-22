interface P { key: string; g: 0 | 1 | 2; name?: string; dead?: boolean; cond?: string[]; pat?: boolean; adopted?: boolean; age?: string }
interface F { m?: string; f?: string; kids: string[]; consang?: boolean; twins?: [string, string, 1 | 2][] }
const COLORS: Record<string, string> = {};
const CODES = ['0', '9', '1', '6'];
export function buildComplexXml(): string {
  const people: P[] = [
    { key: 'A', g: 0, name: 'Alain', dead: true, cond: ['Colon cancer'] }, { key: 'B', g: 1, name: 'Berthe', dead: true },
    { key: 'C', g: 0, cond: ['Colon cancer'] }, { key: 'D', g: 1 }, { key: 'E', g: 0, name: 'Eric', dead: true },
    { key: 'Cw', g: 1 }, { key: 'Dh', g: 0 },
    { key: 'G', g: 0 }, { key: 'H', g: 1, cond: ['Breast cancer'] },
    { key: 'J', g: 1 }, { key: 'K', g: 0, cond: ['Colon cancer'] },
    { key: 'L', g: 1, cond: ['Breast cancer'] }, { key: 'N', g: 1 }, { key: 'M', g: 0 }, { key: 'O', g: 1 }, { key: 'AD', g: 0, adopted: true },
    { key: 'P1', g: 1 }, { key: 'R', g: 1 }, { key: 'Q', g: 1 }, { key: 'S', g: 0, cond: ['Colon cancer'] }, { key: 'T', g: 1 },
    { key: 'AA', g: 0 },
    { key: 'W', g: 0 }, { key: 'X', g: 1, name: 'Xavière', pat: true, cond: ['Breast cancer'], age: '34 yrs' }, { key: 'Y', g: 0 },
    { key: 'Z', g: 1, age: '6 yrs' }, { key: 'Xp', g: 0 },
    { key: 'PA1', g: 0 }, { key: 'PA2', g: 1 },
  ];
  const fams: F[] = [
    { m: 'A', f: 'B', kids: ['C', 'D', 'E'] },
    { m: 'C', f: 'Cw', kids: ['G', 'H'] },
    { m: 'Dh', f: 'D', kids: ['J', 'K'] },
    { m: 'K', f: 'H', consang: true, kids: ['L', 'N', 'M', 'O', 'AD'], twins: [['L', 'N', 2], ['M', 'O', 1]] },
    { m: 'E', f: 'P1', kids: ['Q'] },
    { m: 'E', f: 'R', kids: ['S', 'T'] },
    { f: 'T', kids: ['AA'] },
    { m: 'W', f: 'L', kids: ['X', 'Y'] },
    { m: 'Xp', f: 'X', kids: ['Z'] },
  ];
  // ids: proband 0
  const order = ['X', ...people.map(p => p.key).filter(k => k !== 'X')];
  const id = (k: string) => order.indexOf(k);
  const byKey = new Map(people.map(p => [p.key, p]));
  const sibs = new Map<string, Map<string, number>>();
  for (const f of fams) for (const a of f.kids) for (const b of f.kids) if (a !== b) {
    const t = f.twins?.find(([x, y]) => (x === a && y === b) || (x === b && y === a))?.[2] ?? 0;
    if (!sibs.has(a)) sibs.set(a, new Map()); sibs.get(a)!.set(b, t);
  }
  let col = 0;
  const colourOf = (c: string) => (COLORS[c] ??= CODES[col++ % CODES.length]);
  // placeholders PA1/PA2 not used as parents: drop them from output
  const used = new Set(fams.flatMap(f => [f.m, f.f, ...f.kids].filter(Boolean) as string[]));
  const out = order.filter(k => used.has(k));
  const idx = (k: string) => out.indexOf(k);
  const indi = out.map(k => {
    const p = byKey.get(k)!;
    const s = sibs.get(k);
    return `<indi id="${idx(k)}" pat="${p.pat ? 1 : 0}" MRN=""><marked_by value="0"/><first_name value="${p.name ?? ''}"/><last_name value=""/><gender value="${p.g}"/><status value="${p.dead ? 1 : 0}"/><comments value=""/><cause value=""/><age value="${p.age ?? ''}"/><weight display="imperial" value=""/><height display="imperial" value=""/><carrier value="0"/><adoption value="${p.adopted ? 1 : 0}"/><adoption_from value="0"/><smoker value="3"/><obese value="0"/><age_at_death value=""/><medications value=""/><allergies value=""/><fertilization value="0"/><fetus value="0"/><multiple value="0">0</multiple><attrib_data/>`
      + (s ? `<siblings>${[...s].map(([o, t]) => `<sibling id="${idx(o)}" type="${t}"/>`).join('')}</siblings>` : '')
      + (p.cond ? `<conditions>${p.cond.map(c => `<condition code="${c}" title="${c}" shortenTitle="${c}" type="" onset="" atdiag="" note="" color="${colourOf(c)}" visible="1" ontology="All" status="affected"><note value=""/></condition>`).join('')}</conditions>` : '')
      + `<gail_properties/></indi>`;
  }).join('');
  const fam = fams.map((f, i) => `<fam id="f${i}" ex="0" consanguinity="${f.consang ? 1 : 0}" link="0">${f.m ? `<male id="${idx(f.m)}"/>` : ''}${f.f ? `<female id="${idx(f.f)}"/>` : ''}<children>${f.kids.map(k => `<child id="${idx(k)}"/>`).join('')}</children></fam>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><tree created="11/22/2026 12:00:00" opened="11/22/2026 12:00:00" condition_mask="null" purpose="10000" guid="00000000-0000-4000-8000-000000000001"><metainformation/><notes/><orders/><settings><risk_assessment value="0"/><risk_analysis value="0"/><risk_analysis_for_family value="0"/></settings>${indi}${fam}</tree>`;
}
