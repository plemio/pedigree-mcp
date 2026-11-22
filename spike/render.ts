import { chromium, type Browser, type Page } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('vendor/opx');
const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon' };

export function startServer(): Promise<{ port: number; close: () => void }> {
  const srv = http.createServer((q, r) => {
    const p = path.join(root, decodeURIComponent((q.url || '/').split('?')[0]));
    if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); r.end(); return; }
    r.writeHead(200, { 'content-type': mime[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(p).pipe(r);
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ port: (srv.address() as { port: number }).port, close: () => srv.close() })));
}

const INIT = `
  window.__name = (f) => f;
  window.__alerts = [];
  window.alert = (m) => { window.__alerts.push(String(m)); };
  window.confirm = () => true;
  window.prompt = () => null;
  window.onbeforeunload = null;
  window.addEventListener('beforeunload', (e) => e.stopImmediatePropagation(), true);
  try { localStorage.clear(); sessionStorage.clear(); } catch (e) {}
  window.__clip = null;
  try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__clip = t; return Promise.resolve(); } }, configurable: true }); } catch (e) {}
`;

export async function openPage(b: Browser, port: number): Promise<Page> {
  const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: 1600, height: 1200 } });
  const pg = await ctx.newPage();
  await pg.addInitScript(INIT);
  await pg.goto(`http://127.0.0.1:${port}/index.html`);
  await pg.waitForFunction(() => !!(window as any).editor && (window as any).editor.getExportSelector, null, { timeout: 30000 });
  return pg;
}

export interface RenderResult { ok: boolean; svg?: string; png?: Buffer; errors: string[]; ms: number }

export async function renderXml(pg: Page, xml: string, opts: { legend?: boolean; dpi?: number } = {}): Promise<RenderResult> {
  const t0 = Date.now();
  const res = await pg.evaluate(async ({ xml, legend, dpi }) => {
    const w = window as any;
    w.__alerts.length = 0; w.__clip = null;
    w.editor.getSaveLoadEngine().createGraphFromImportData(xml, 'invitae',
      { markEvaluated: false, externalIdMark: true, acceptUnknownPhenotypes: true }, true, true);
    if (w.__alerts.length) return { errors: w.__alerts.slice(), svg: null as string | null, png: null as string | null };
    const sel = w.editor.getExportSelector();
    sel.show();
    const setRadio = (name: string, value: string) => { const e = document.querySelector(`input[name="${name}"][value="${value}"]`) as HTMLInputElement; if (e) e.checked = true; };
    const setChk = (name: string, v: boolean) => { const e = document.querySelector(`input[type=checkbox][name="${name}"]`) as HTMLInputElement; if (e) e.checked = v; };
    setChk('svg-include-legend', legend); setChk('svg-black-white', false);
    setRadio('export-type', 'svg');
    sel._onExportStarted(true);
    const svg = w.__clip as string | null;
    // PNG: intercept saveAs
    let pngB64: string | null = null;
    setRadio('export-type', 'png');
    const dpiSel = document.querySelector('select[name="png-dpi"]') as HTMLSelectElement | null;
    if (dpiSel) dpiSel.value = String(dpi);
    const blob: Blob = await new Promise((resolve, reject) => {
      w.saveAs = (b: Blob) => resolve(b);
      setTimeout(() => reject(new Error('png timeout')), 30000);
      sel._onExportStarted(false);
    });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    pngB64 = btoa(s);
    return { errors: w.__alerts.slice(), svg, png: pngB64 };
  }, { xml, legend: opts.legend ?? true, dpi: opts.dpi ?? 150 });
  return { ok: !res.errors.length && !!res.svg, svg: res.svg ?? undefined, png: res.png ? Buffer.from(res.png, 'base64') : undefined, errors: res.errors, ms: Date.now() - t0 };
}

export const CHROME = process.env.HOME + '/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome';

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  const srv = await startServer();
  const t0 = Date.now();
  const b = await chromium.launch({ executablePath: CHROME });
  const pg = await openPage(b, srv.port);
  console.log('cold start ms', Date.now() - t0);
  for (const f of files) {
    const name = path.basename(f, '.xml');
    const r = await renderXml(pg, fs.readFileSync(f, 'utf8'));
    console.log(name, r.ok, r.ms + 'ms', r.errors);
    if (r.svg) fs.writeFileSync(`spike/out/${name}.svg`, r.svg);
    if (r.png) fs.writeFileSync(`spike/out/${name}.png`, r.png);
  }
  await b.close(); srv.close();
}
