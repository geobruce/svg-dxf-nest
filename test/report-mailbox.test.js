/* The report mailbox (server/report-mailbox/worker.mjs), the sender (js/report-mailbox.js) and the packed zip. */
'use strict';
const Zip = require('../js/zip.js'), M = require('../js/report-mailbox.js');
let bad = 0; const ok = (c, n) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) bad++; };
const APP = 'https://app.example';
(async () => {
  const { default: worker } = await import('../server/report-mailbox/worker.mjs');
  const kept = new Map(), notes = [], wait = [];
  const env = { ALLOWED_ORIGINS: APP + ', https://other.example', REPORTS: {
    async list({ limit }) { return { objects: [...kept].map(([key, d]) => ({ key, size: d.length })).slice(0, limit) }; },
    async put(k, body) { kept.set(k, new Uint8Array(await new Response(body).arrayBuffer())); } } };
  const call = (o = {}, e = env) => worker.fetch(new Request('https://box.example' + (o.path || '/report'), { method: o.method || 'POST', headers: { Origin: APP, 'Content-Type': 'application/zip', 'Content-Length': String(o.size !== undefined ? o.size : (o.body || 'x').length), ...(o.headers || {}) }, ...(o.method && o.method !== 'POST' ? {} : { body: o.body || 'x' }) }), e, { waitUntil: (p) => wait.push(p) });
  const zip = await Zip.packed([{ name: 'report.json', data: JSON.stringify({ text: 'é '.repeat(5000) }) }, { name: 'a.bin', data: new Uint8Array([1, 2, 3]) }]);
  const back = await Zip.read(new Uint8Array(await zip.arrayBuffer()));
  ok(zip.size < 1000 && back.length === 2 && JSON.parse(new TextDecoder().decode(back[0].data)).text.length === 10000 && back[1].data.join() === '1,2,3', 'the packed zip is small and reads back');

  const body = new Uint8Array(await zip.arrayBuffer());
  let r = await call({ body }), j = await r.json();
  ok(r.status === 201 && /^\d{6}-[2-9A-HJ-NP-Z]{6}$/.test(j.id) && r.headers.get('Access-Control-Allow-Origin') === APP, 'a report is accepted: ' + j.id);
  ok(kept.size === 1 && [...kept.keys()][0].endsWith('/' + j.id + '.zip') && Buffer.compare(Buffer.from([...kept.values()][0]), Buffer.from(body)) === 0, 'it is stored unchanged');
  ok((await call({ headers: { Origin: 'https://evil.example' } })).status === 403 && (await call({ headers: { Origin: '' } })).status === 403, 'other websites are refused');
  ok((await call({ path: '/reports/' + j.id })).status === 404 && (await call({ method: 'GET' })).status === 405 && (await call({ method: 'DELETE' })).status === 405, 'reports cannot be read or deleted');
  ok((await call({ headers: { 'Content-Type': 'text/html' } })).status === 415, 'only a zip');
  ok((await call({ size: 26 * 1024 * 1024 })).status === 413 && (await call({ size: 0 })).status === 411, 'too big, or no size given');
  ok((await call({ method: 'OPTIONS' })).status === 204, 'the question a browser asks first');
  ok((await call({}, { ...env, LIMITER: { limit: async () => ({ success: false }) } })).status === 429, 'too many at once');
  ok((await call({}, { ...env, MAX_REPORTS: '1' })).status === 503 && (await call({ size: 1024 * 1024 }, { ...env, MAX_TOTAL_MB: '1' })).status === 503, 'a full mailbox, by number and by size');
  ok((await call({}, { ...env, REPORTS: { ...env.REPORTS, put: async () => { throw new Error('down (this error is part of the test)'); } } })).status === 500, 'storage that fails');
  ok(kept.size === 1, 'nothing refused was stored');
  const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => { notes.push(o.body); return new Response(''); };
  r = await call({ body }, { ...env, NOTIFY_URL: 'https://notify.example/x' }); await Promise.all(wait); j = await r.json();
  ok(notes.length === 1 && notes[0].includes(j.id), 'one notification, with the number only');

  // the sender
  const answer = (status, b) => { globalThis.fetch = async () => new Response(JSON.stringify(b), { status }); };
  const code = (p) => p.then((x) => x, (e) => e.code);
  answer(201, { id: 'N1' }); ok(await code(M.send('u', zip)) === 'N1', 'sent');
  answer(503, { error: 'full' }); ok(await code(M.send('u', zip)) === 'full', 'full is told');
  answer(502, 'x'); ok(await code(M.send('u', zip)) === 'failed', 'any other answer is a failure');
  globalThis.fetch = async () => { throw new TypeError('offline'); }; ok(await code(M.send('u', zip)) === 'failed', 'offline');
  ok(await code(M.send('u', { size: M.MAX + 1 })) === 'too-big', 'too big is not sent at all');
  globalThis.fetch = real;
  console.log(bad ? bad + ' FAILED' : 'report-mailbox: ok'); process.exit(bad ? 1 : 0);
})();
