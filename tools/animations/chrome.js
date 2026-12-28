/* Headless Chrome and a small local server, for the animation scripts.
 *   const c = await open({root, extra: {'/kitchen/': dir}, width, height}); await c.go('/index.html'); await c.run('return 1'); await c.close() */
'use strict';
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };
const sl = (ms) => new Promise((r) => setTimeout(r, ms));
async function open(o) {
  const chrome = [process.env.CHROME, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => p && fs.existsSync(p));
  if (!chrome) throw new Error('Chrome not found (set CHROME)');
  const server = http.createServer((q, r) => {
    const u = decodeURIComponent(q.url.split('?')[0]);
    let base = o.root, rel = u;
    for (const [k, d] of Object.entries(o.extra || {})) if (u.startsWith(k)) { base = d; rel = '/' + u.slice(k.length); }
    const f = path.join(base, rel);
    if (path.relative(base, f).startsWith('..')) { r.writeHead(403); return r.end(); }
    fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-anim-'));
  const p = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + dir, '--no-first-run', '--disable-extensions', '--mute-audio', 'about:blank'], { stdio: 'ignore' });
  let tab;
  for (let i = 0; i < 80 && !tab; i++) {
    await sl(250);
    try { const port = fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]; tab = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch (e) { /* starting */ }
  }
  if (!tab) { p.kill(); throw new Error('Chrome did not start'); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  let id = 0; const wait = new Map(); ws.onmessage = (m) => { const d = JSON.parse(m.data); if (wait.has(d.id)) { wait.get(d.id)(d.result || d.error); wait.delete(d.id); } };
  const send = (method, params) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (js) => {
    const r = await send('Runtime.evaluate', { expression: `(async()=>{${js}\n})()`, awaitPromise: true, returnByValue: true });
    if (!r.result || r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails || r).slice(0, 900));
    return r.result.value;
  };
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: o.width || 1600, height: o.height || 1000, deviceScaleFactor: 1, mobile: false });
  const go = async (url, ready) => {
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}${url}` });
    for (let i = 0; i < 120; i++) { await sl(150); try { if (await run(`return document.readyState==="complete"&&(${ready || 'true'})`)) return; } catch (e) { /* loading */ } }
    throw new Error('did not load: ' + url);
  };
  const mouse = (type, x, y, m) => send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }, m));
  const close = async () => { ws.close(); p.kill(); server.closeAllConnections(); server.close(); await sl(600); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* (still held: the system clears it) */ } };
  return { send, run, go, mouse, close };
}
module.exports = { open, sl };
