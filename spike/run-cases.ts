import { chromium } from 'playwright';
import fs from 'node:fs';
import { startServer, openPage, renderXml, CHROME } from './render.ts';
import { buildComplexXml } from './complex-case.ts';
fs.writeFileSync('spike/out/complex.xml', buildComplexXml());
const cases: [string, string][] = [['sample', 'vendor/opx/sample.xml'], ['big', 'vendor/opx/_tmp_big.xml'], ['complex', 'spike/out/complex.xml']];
const srv = await startServer();
const b = await chromium.launch({ executablePath: CHROME });
for (const [n, f] of cases) {
  const pg = await openPage(b, srv.port);
  const r = await renderXml(pg, fs.readFileSync(f, 'utf8'));
  console.log(n, r.ok, r.ms + 'ms', r.errors, r.png?.length, r.svg?.length);
  if (r.svg) fs.writeFileSync(`spike/out/${n}.svg`, r.svg);
  await pg.context().close();
  if (r.png) fs.writeFileSync(`spike/out/${n}.png`, r.png);
}
await b.close(); srv.close();
