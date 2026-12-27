#!/usr/bin/env node
/* The page as an app, checked in headless Chrome: the service worker keeps every file, the page opens and nests with the server
 * switched off (nesting workers and sparrow included), a file changed on the server is seen on the next visit, a newer version
 * is announced, and Chrome finds nothing against installing it.
 * Usage: node tools/app-check.js   (Chrome: CHROME env var or the usual paths). Exit code 1 when something is wrong. */
'use strict';
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const ROOT = path.join(__dirname, '..'), PORT = 5533, sl = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
let version = '', extra = '', bad = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) bad++; };
const handler = (q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]), f = path.join(ROOT, u === '/' ? 'index.html' : u);
  if (!f.startsWith(ROOT)) { r.writeHead(403); return r.end(); }
  fs.readFile(f, (e, d) => {
    if (e) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'max-age=600' }); // (as GitHub Pages)
    r.end(q.method === 'HEAD' ? undefined : u === '/js/install.js' ? d + extra : u === '/package.json' && version ? JSON.stringify({ version }) : d);
  });
};
let server; const socks = new Set();
const up = () => new Promise((r) => { server = http.createServer(handler); server.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); }); server.listen(PORT, '127.0.0.1', r); });
const down = () => new Promise((r) => { server.close(r); for (const s of socks) s.destroy(); });
(async () => {
  if (!chrome) { console.log('no Chrome found'); process.exit(1); }
  await up();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-app-')), p = spawn(chrome, ['--headless=new', '--remote-debugging-port=9377', '--user-data-dir=' + dir, '--no-first-run', '--disable-extensions', 'about:blank'], { stdio: 'ignore' });
  let tab; for (let i = 0; i < 60 && !tab; i++) { await sl(250); try { tab = (await (await fetch('http://127.0.0.1:9377/json')).json()).find((t) => t.type === 'page'); } catch (e) { /* starting */ } }
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d.result || d.error); wait.delete(d.id); } };
  const send = (method, params) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (js) => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}})()`, awaitPromise: true, returnByValue: true }); if (!r.result || r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails || r).slice(0, 600)); return r.result.value; };
  const go = async (url) => { await send('Page.navigate', { url }); for (let i = 0; i < 80; i++) { await sl(150); try { if (await run('return document.readyState==="complete"&&!!window.NestApp')) return true; } catch (e) { /* loading */ } } return false; };
  const URL0 = `http://127.0.0.1:${PORT}/?app=1`;
  try {
    await send('Page.enable');
    ok(await go(URL0), 'the page opens');
    const c = await run('await navigator.serviceWorker.ready; const k=(await (await caches.open("svg-dxf-nest")).keys()).map(x=>x.url); return {n:k.length,missing:[...document.querySelectorAll("script[src],link[rel=stylesheet],link[rel=manifest]")].map(e=>e.src||e.href).filter(u=>!k.includes(u)),workers:["shove","sheet-fill","nest-core","nearest","partners"].filter(x=>!k.some(u=>u.endsWith("/js/"+x+".js")))}');
    ok(!c.missing.length && !c.workers.length, `kept for offline: ${c.n} files ${c.missing.concat(c.workers).join(' ')}`);
    const inst = await send('Page.getInstallabilityErrors'), man = await send('Page.getAppManifest');
    ok(!man.errors.length && inst.installabilityErrors.every((e) => e.errorId === 'in-incognito'), 'installable ' + JSON.stringify([man.errors, inst.installabilityErrors]));
    extra = '\nwindow.__v=2;'; await go(URL0);
    ok(await run('return window.__v') === 2, 'a changed file is seen on the next visit');
    await down();
    ok(await go(URL0), 'opens with the server off');
    const n = await run(`const sq=(w,h)=>'<rect x="0" y="0" width="'+w+'" height="'+h+'"/>'; NestApp.importText('a.svg','<svg xmlns="http://www.w3.org/2000/svg" width="300mm" height="300mm" viewBox="0 0 300 300">'+Array.from({length:12},(_,i)=>'<path d="M'+(i%4)*70+' '+Math.floor(i/4)*70+'l60 0l0 '+(20+i*3)+'l-40 10z"/>').join('')+'</svg>');
      NestApp.renderLists(); NestApp.setSheets([{w:220,h:200,qty:4}]); const seen=[]; const W=Worker; window.Worker=class extends W{constructor(u,...a){super(u,...a);if(/sparrow/.test(u))this.addEventListener('message',(e)=>seen.push(e.data.type+(e.data.message||'')))}};
      NestApp.start(); await new Promise(r=>setTimeout(r,9000)); NestApp.pause(); const b=NestApp.best; return {placed:b?b.layout.sheets.reduce((s,x)=>s+x.placements.length,0):0,left:b?b.layout.unplaced.length:-1,sparrow:[...new Set(seen)].slice(0,8)}`);
    ok(n.placed === 12 && n.left === 0, 'nests with the server off: ' + JSON.stringify(n));
    ok(n.sparrow.length && !n.sparrow.some((x) => /^failed/.test(x)), 'sparrow too');
    await up();
    await run('window.dispatchEvent(new Event("online"));await new Promise(r=>setTimeout(r,800))');
    ok(await run('return document.getElementById("btnUpdate").hidden'), 'the same version is not announced');
    version = '99.0.0';
    const v = await run('window.dispatchEvent(new Event("online"));await new Promise(r=>setTimeout(r,800));return {shown:!document.getElementById("btnUpdate").hidden,toast:document.getElementById("toast").textContent}');
    ok(v.shown, 'a newer version is announced: ' + v.toast);
  } catch (e) { ok(false, e.message); }
  ws.close(); p.kill(); await sl(500); await down();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* (Chrome still holds a file: the system clears it) */ }
  process.exit(bad ? 1 : 0);
})();
