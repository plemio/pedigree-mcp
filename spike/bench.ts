import { chromium } from 'playwright';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { startServer, openPage, renderXml, CHROME } from './render.ts';
const xml = fs.readFileSync('spike/out/complex.xml', 'utf8');
const sample = fs.readFileSync('vendor/opx/sample.xml', 'utf8');
const srv = await startServer();
let t = Date.now();
const b = await chromium.launch({ executablePath: CHROME, args: ['--spike-marker=opxbench'] });
const tl = Date.now() - t; t = Date.now();
const pg = await openPage(b, srv.port);
console.log('launch ms', tl, 'page load ms', Date.now() - t);
const rss = () => {
  const rows = execSync('ps -eo pid,ppid,rss,args').toString().split('\n').map(l => l.trim().split(/\s+/));
  const root = rows.find(r => r.slice(3).join(' ').includes('--spike-marker=opxbench') && !r.slice(3).join(' ').includes('--type='));
  if (!root) return -1;
  const set = new Set([root[0]]); let grew = true;
  while (grew) { grew = false; for (const r of rows) if (set.has(r[1]) && !set.has(r[0])) { set.add(r[0]); grew = true; } }
  return rows.filter(r => set.has(r[0])).reduce((a, r) => a + Number(r[2] || 0), 0) / 1024;
};
console.log('RSS MB after load', rss().toFixed(0));
// warm renders, reload between
const times: number[] = [], reloads: number[] = [];
let p = pg;
for (let i = 0; i < 20; i++) {
  const x = i % 2 ? sample : xml;
  const r = await renderXml(p, x, { dpi: 150 });
  if (!r.ok) console.log('FAIL', i, r.errors);
  times.push(r.ms);
  const t1 = Date.now();
  await p.reload(); await p.waitForFunction(() => !!(window as any).editor?.getExportSelector);
  reloads.push(Date.now() - t1);
}
console.log('render ms', times.join(','), 'reload ms', reloads.join(','));
console.log('RSS MB after 20 (reload each)', rss().toFixed(0));
// after-reload render correctness: compare to first
const a = (await renderXml(p, xml)).svg!; const b2 = fs.readFileSync('spike/out/complex.svg', 'utf8');
console.log('SVG identical to first render after reloads:', a === b2, a.length, b2.length);
// no-reload sequence 20x
const nt: number[] = [];
for (let i = 0; i < 20; i++) nt.push((await renderXml(pg, i % 2 ? sample : xml)).ms);
console.log('no-reload renders ms', nt.join(','));
const stale = (await renderXml(pg, xml)).svg === b2;
console.log('no-reload SVG identical:', stale);
// 5 parallel pages
const pages = await Promise.all([0, 1, 2, 3, 4].map(() => openPage(b, srv.port)));
t = Date.now();
const rs = await Promise.all(pages.map(pp => renderXml(pp, xml)));
console.log('5 parallel total ms', Date.now() - t, rs.map(r => r.ok + ':' + r.ms).join(' '), 'identical:', rs.every(r => r.svg === b2));
console.log('RSS MB with 6 pages', rss().toFixed(0));
// error case: disconnected
const bad = xml.replace(/<fam id="f8"[\s\S]*?<\/fam>/, '');
const re = await renderXml(pg, bad);
console.log('disconnected ->', re.ok, JSON.stringify(re.errors));
const re2 = await renderXml(pg, '<tree><oops/>');
console.log('garbage ->', re2.ok, JSON.stringify(re2.errors));
const re3 = await renderXml(pg, xml);
console.log('recover after error ok:', re3.ok && re3.svg === b2);
await b.close(); srv.close();
