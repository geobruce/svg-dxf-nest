/* The report mailbox (server/report-mailbox/worker.mjs) on this computer only, to try "Report a problem": node tools/mailbox-local.js [port] [folder]
 * Reports are saved in debug/reports (not in git). The app finds it by itself when it runs on 127.0.0.1 or localhost. */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), { Readable } = require('stream');
const port = +process.argv[2] || 5512, dir = path.resolve(process.argv[3] || path.join(__dirname, '../debug/reports'));

const list = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.zip')).map((f) => ({ key: f, size: fs.statSync(path.join(dir, f)).size })) : []);
const REPORTS = {
  async list({ limit }) { return { objects: list().slice(0, limit) }; },
  async put(key, body) {
    const data = Buffer.from(await new Response(body).arrayBuffer());
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, path.basename(key)), data);
    console.log('report ' + path.basename(key) + ' (' + (data.length / 1024).toFixed(0) + ' KB) in ' + dir);
  },
};
import('../server/report-mailbox/worker.mjs').then(({ default: worker }) => {
  const env = { REPORTS, ALLOWED_ORIGINS: [5500, 5504, 5510, 5511].flatMap((p) => ['http://127.0.0.1:' + p, 'http://localhost:' + p]).join(',') };
  http.createServer(async (q, a) => {
    try {
      const body = q.method === 'POST' ? Readable.toWeb(q) : undefined;
      const r = await worker.fetch(new Request('http://127.0.0.1:' + port + q.url, { method: q.method, headers: q.headers, body, duplex: 'half' }), env, { waitUntil() {} });
      a.writeHead(r.status, Object.fromEntries(r.headers)); a.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { console.error(e); a.writeHead(500); a.end(); }
  }).listen(port, '127.0.0.1', () => console.log('mailbox on http://127.0.0.1:' + port + '/report, reports in ' + dir));
});
