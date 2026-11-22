import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve('vendor/opx');
const mime: Record<string,string> = {'.html':'text/html','.js':'text/javascript','.json':'application/json','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'};
const srv = http.createServer((q,r)=>{const p=path.join(root,decodeURIComponent((q.url||'/').split('?')[0]));if(!p.startsWith(root)||!fs.existsSync(p)||fs.statSync(p).isDirectory()){r.writeHead(404);r.end();return;}r.writeHead(200,{'content-type':mime[path.extname(p)]||'application/octet-stream'});fs.createReadStream(p).pipe(r);});
await new Promise<void>(r=>srv.listen(0,'127.0.0.1',r));
const port=(srv.address() as any).port;
const b = await chromium.launch({executablePath: process.env.HOME+'/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome'});
const pg = await b.newPage();
pg.on('console',m=>console.log('[console]',m.type(),m.text().slice(0,200)));
pg.on('pageerror',e=>console.log('[pageerror]',String(e).slice(0,300)));
pg.on('dialog',d=>{console.log('[dialog]',d.type(),d.message());d.dismiss();});
await pg.goto(`http://127.0.0.1:${port}/index.html`);
await pg.waitForFunction(()=>!!(window as any).editor,{timeout:20000});
console.log('editor ok');
const info = await pg.evaluate(()=>({
  keys: Object.keys((window as any).editor).slice(0,60),
  exportSel: typeof (window as any).editor.getExportSelector,
  radios: Array.from(document.querySelectorAll('input[name="export-type"]')).map((e:any)=>e.value),
  overlays: Array.from(document.querySelectorAll('body > *')).map((e:any)=>e.tagName+'#'+e.id+'.'+e.className).slice(0,30),
  canvas: !!document.querySelector('#canvas svg'),
}));
console.log(JSON.stringify(info,null,1));
await pg.screenshot({path:'spike/out/probe-initial.png'});
await b.close(); srv.close();
