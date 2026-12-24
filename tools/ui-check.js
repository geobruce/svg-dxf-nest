#!/usr/bin/env node
/* UI layout check: headless Chrome through the DevTools protocol.
 * For many window sizes, steps 1-4, the settings menu open and closed, with an example loaded and nesting running:
 *   (a) no horizontal page scroll
 *   (b) no visible text whose box is wider than what it is in (unless it scrolls on purpose or shows an ellipsis)
 *   (c) no two visible text blocks / controls / headings whose boxes intersect (toasts, menus, dialogs, the tour,
 *       the drawing and its overlays are left out)
 * Usage: node tools/ui-check.js [--root dir] [--height px] [--port 5504] [--widths 320,360] [--shots dir] [--shot-widths 889,1024] [--quick] [--jobs] (--jobs: with three jobs and an L-shaped sheet)
 * Needs Chrome (CHROME env var or the usual Windows / Linux / Mac paths). Serves the app itself on a local port.
 * Exit code 1 when anything is found. */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const PORT = +arg('port', 5504), SHOTS = arg('shots', ''), QUICK = process.argv.includes('--quick'), JOBS = process.argv.includes('--jobs');
const SHOT_W = (arg('shot-widths', '889,1024')).split(',').map(Number);
const ROOT = path.resolve(arg('root', path.join(__dirname, '..')));
const SIZES = [[320, 740], [360, 740], [390, 844], [480, 800], [600, 800], [768, 1024], [889, 800], [1024, 768], [1100, 800], [1280, 800], [1440, 900], [1920, 1080], [844, 390]];
const only = arg('widths', ''); if (arg('height', '')) for (const z of SIZES) z[1] = +arg('height'); const sizes = only ? SIZES.filter((s) => only.split(',').map(Number).includes(s[0])) : SIZES;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.dxf': 'text/plain', '.zip': 'application/zip' };
const sl = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer((q, r) => {
  let f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0])); if (f.endsWith(path.sep) || q.url.split('?')[0] === '/') f = path.join(ROOT, 'index.html');
  if (!f.startsWith(ROOT)) { r.writeHead(403); return r.end(); }
  fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
});

// runs in the page: returns a list of {kind, what}
const PAGE_CHECK = `(() => {
  const out = [];
  const vis = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; for (let e = el; e && e !== document.documentElement; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0 || e.hidden) return false; } return true; };
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || el.value || el.placeholder || '').trim().replace(/\\s+/g, ' ').slice(0, 28) + '"';
  const de = document.documentElement;
  if (de.scrollWidth > innerWidth + 1) out.push({ kind: 'a', what: 'page scrolls sideways: ' + de.scrollWidth + ' > ' + innerWidth });
  const IGN = '#toast, .settings-menu, .tour-back, .gm-back, .screen-foot, .se-panel, .restart-ov, main, .drop-overlay, #tumbleOverlay, .pc-tip';
  const ignored = (el) => !!el.closest(IGN);
  const clipRect = (el, r) => { let L = r.left, T = r.top, R = r.right, B = r.bottom; for (let p = el; p; p = p.parentElement) { const cs = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) { const q = p.getBoundingClientRect(); L = Math.max(L, q.left); T = Math.max(T, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom); } } return R - L > 1 && B - T > 1 ? { left: L, top: T, right: R, bottom: B } : null; };
  const occluded = (el, r) => { const x = (r.left + r.right) / 2, y = (r.top + r.bottom) / 2; if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false; const t = document.elementFromPoint(x, y); return !!t && !el.contains(t) && !t.contains(el) && ignored(t) && !ignored(el); };
  const items = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n; (n = walker.nextNode());) {
    const el = n.parentElement; if (!n.nodeValue.trim() || ['SCRIPT', 'STYLE', 'OPTION', 'TITLE'].includes(el.tagName) || el.closest('svg') || !vis(el)) continue;
    const rg = document.createRange(); rg.selectNodeContents(n); const r = rg.getBoundingClientRect(); if (r.width < 1) continue;
    // (b) text wider than its own box
    const cs = getComputedStyle(el);
    if (!ignored(el) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && cs.display !== 'inline' && !/(auto|scroll)/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis' && !seen.has(el)) { seen.add(el); out.push({ kind: 'b', what: 'text wider than its box (' + el.scrollWidth + ' > ' + el.clientWidth + '): ' + name(el) }); }
    // content taller than its box (a flex child that was squeezed: Firefox does it with buttons and selects)
    if (!ignored(el) && !seen.has('v' + (el.id || '') + el.className) && el.scrollHeight > el.clientHeight + 2 && el.clientHeight > 0 && cs.display !== 'inline' && cs.overflowY === 'visible' && cs.display !== 'table-cell' && !el.closest('select, svg')) { seen.add('v' + (el.id || '') + el.className); out.push({ kind: 'b', what: 'content taller than its box (' + el.scrollHeight + ' > ' + el.clientHeight + '): ' + name(el) }); }
    // text spilling out of the button / box it sits in
    const box = el.closest('button, .drop-zone, .chip, th, td, .sn, label.check, select');
    if (box && !ignored(box)) { const b = box.getBoundingClientRect(); const bs = getComputedStyle(box); if (!/(auto|scroll)/.test(bs.overflowX) && bs.textOverflow !== 'ellipsis' && (r.right > b.right + 1.5 || r.left < b.left - 1.5) && !seen.has(n)) { seen.add(n); out.push({ kind: 'b', what: 'text spills out of its box: ' + name(box) }); } }
    if (!ignored(el)) items.push({ el: el.closest('button, a, label, h1, h2, h3, h4, th, td, summary') || el, r, text: true });
  }
  for (const el of document.querySelectorAll('input, select, textarea, button')) { if (el.type === 'hidden' || el.type === 'checkbox' || el.type === 'radio' && false || !vis(el) || ignored(el)) continue; items.push({ el, r: el.getBoundingClientRect(), text: false }); }
  // dedupe by element + rect; clip to scrollers; drop what is under an overlay
  const live = [];
  for (const it of items) { const c = clipRect(it.el, it.r); if (!c) continue; const rr = { left: Math.max(it.r.left, c.left), top: Math.max(it.r.top, c.top), right: Math.min(it.r.right, c.right), bottom: Math.min(it.r.bottom, c.bottom) }; if (rr.right - rr.left < 1 || rr.bottom - rr.top < 1) continue; if (occluded(it.el, rr)) continue; live.push({ el: it.el, r: rr }); }
  const hit = new Set();
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const a = live[i], b = live[j]; if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 2 && h > 2) { const k = name(a.el) + ' X ' + name(b.el); if (!hit.has(k)) { hit.add(k); out.push({ kind: 'c', what: 'overlap ' + Math.round(w) + 'x' + Math.round(h) + ': ' + name(a.el) + '  <>  ' + name(b.el) }); } }
  }
  return out;
})()`;

(async () => {
  await new Promise((r) => server.listen(PORT, '127.0.0.1', r));
  const cands = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const chromePath = cands.find((p) => fs.existsSync(p)); if (!chromePath) { console.error('Chrome not found (set CHROME)'); process.exit(2); }
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'uicheck-')); const dport = 9400 + Math.floor(Math.random() * 400);
  const chrome = spawn(chromePath, ['--headless=new', '--remote-debugging-port=' + dport, '--user-data-dir=' + prof, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  let t; for (let i = 0; i < 40; i++) { try { t = (await (await fetch('http://127.0.0.1:' + dport + '/json')).json()).find((x) => x.type === 'page'); if (t) break; } catch (e) { /* not up yet */ } await sl(250); }
  const ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const P = new Map(); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (P.has(m.id)) { P.get(m.id)(m); P.delete(m.id); } };
  const cmd = (method, params) => new Promise((r) => { P.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async (x) => { const r = await cmd('Runtime.evaluate', { expression: '(async()=>{' + x + '})()', awaitPromise: true, returnByValue: true }); return r.result.exceptionDetails ? 'ERR ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300) : r.result.result.value; };
  const shot = async (n) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); for (let i = 0; i < 4; i++) { const s = await cmd('Page.captureScreenshot', { format: 'png' }); if (s.result) { fs.writeFileSync(path.join(SHOTS, n + '.png'), Buffer.from(s.result.data, 'base64')); return; } await sl(700); } };
  const url = 'http://127.0.0.1:' + PORT + '/';
  await cmd('Page.navigate', { url }); await sl(1500); await ev("localStorage.setItem('svgdxfnest.tourSeen','1');return 1");
  let total = 0; const summary = [];
  for (const [w, h] of sizes) {
    const mobile = w <= 600 || h < 500;
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    await cmd('Page.navigate', { url: url + '?' + Date.now() }); await sl(2000);
    const found = new Map();
    const state = async (label) => {
      for (const menu of [false, true]) {
        await ev("var b=document.getElementById('btnSettings'),m=document.getElementById('settingsMenu');if(!b)return 1;if(" + menu + "&&m.hidden)b.click();if(!" + menu + "&&!m.hidden)b.click();return 1"); await sl(250);
        const res = await ev('return ' + PAGE_CHECK);
        const tag = w + 'x' + h + '-' + label + (menu ? '-menu' : '');
        if (typeof res === 'string') { found.set(tag + ' ERR', res); continue; }
        for (const v of res) found.set(tag + ' [' + v.kind + '] ' + v.what, 1);
        if (SHOT_W.includes(w)) await shot(tag);
      }
      await ev("var m=document.getElementById('settingsMenu');if(m&&!m.hidden)document.getElementById('btnSettings').click();return 1");
    };
    if (process.env.DBG) { console.log(await ev(process.env.DBG)); continue; }
    await state('1-empty');
    await ev("await window.NestApp.loadExample('gussets');return 1"); await sl(1200);
    if (JOBS) { await ev("const A=NestApp,r=SheetShapes.rings('L',{W:1000,H:900,leg:400,foot:400,corner:'tr'});A.addSheet({w:r.w,h:r.h,shape:{kind:'L',p:{W:1000,H:900,leg:400,foot:400,corner:'tr'},rings:r.rings}});A.newJob();await A.loadExample('brackets');A.newJob();A.openJob(1);A.activeJob.name='Stairs of the Janssen house, first floor';A.renderLists();return 1"); await sl(800); await state('1-jobs'); }
    await state('1-parts');
    await ev("document.getElementById('sn2').click();return 1"); await sl(600); await state('2-sheets');
    await ev("document.getElementById('sn3').click();return 1"); await sl(600); await state('3-nest-ready');
    if (!QUICK) {
      await ev("var b=document.getElementById('btnStart2');if(b)b.click();return 1"); await sl(QUICK ? 1000 : 4000);
      await state('3-nesting');
      await ev("document.getElementById('sn4').click();return 1"); await sl(700); await state('4-export');
      await ev("var s=document.getElementById('btnStop2');if(s&&!s.hidden)s.click();return 1"); await sl(500);
      await ev("var a=document.getElementById('modeToggle').querySelector('[data-mode=advanced]');a.click();document.getElementById('sn3').click();return 1"); await sl(500); await state('3-advanced');
    }
    console.log((found.size ? 'FAIL ' : 'ok   ') + w + 'x' + h + (found.size ? '  ' + found.size + ' finding(s)' : ''));
    for (const k of found.keys()) console.log('   ' + k);
    total += found.size;
  }
  console.log(total ? '\n' + total + ' finding(s)' : '\nclean');
  await cmd('Browser.close').catch(() => {}); chrome.kill(); server.close(); setTimeout(() => process.exit(total ? 1 : 0), 500);
})().catch((e) => { console.error(e); process.exit(2); });
