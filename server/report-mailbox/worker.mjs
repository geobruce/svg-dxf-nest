/* The mailbox of "Report a problem" (js/report-mailbox.js): a Cloudflare Worker that puts a report (.zip) in a private R2 bucket.
 * There is no way to read, list or delete reports here: only the owner of the bucket can, in the Cloudflare dashboard.
 * The file is passed on as it comes in and never opened (the free plan allows 10 ms of computing per request).
 * See README.md for the installation; test/report-mailbox.test.js and tools/mailbox-local.js run this same file. */
const MB = 1024 * 1024, LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // (32: no 0/O, 1/I)
const num = (v, d) => (Number(v) > 0 ? Number(v) : d);

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' };
    if (allowed) headers['Access-Control-Allow-Origin'] = origin;
    const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
    if (new URL(request.url).pathname !== '/report') return answer(404, { error: 'not-found' });
    if (!allowed) return answer(403, { error: 'origin' });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    if (request.method !== 'POST') return answer(405, { error: 'method' });
    if (request.headers.get('Content-Type') !== 'application/zip') return answer(415, { error: 'type' });
    const size = Number(request.headers.get('Content-Length'));
    if (!(size > 0) || !request.body) return answer(411, { error: 'length' });
    if (size > num(env.MAX_MB, 25) * MB) return answer(413, { error: 'too-big' });
    // the address is only used for this count; it is not stored
    if (env.LIMITER && !(await env.LIMITER.limit({ key: request.headers.get('CF-Connecting-IP') || 'unknown' })).success) return answer(429, { error: 'too-many' });
    try {
      // never more than the free storage: a flood of reports fills the mailbox, it does not cost money
      const max = Math.min(1000, num(env.MAX_REPORTS, 400)), have = await env.REPORTS.list({ prefix: 'reports/', limit: max });
      if (have.objects.length >= max || have.objects.reduce((s, o) => s + o.size, size) > num(env.MAX_TOTAL_MB, 8000) * MB) return answer(503, { error: 'full' });
      const day = new Date().toISOString().slice(0, 10), rnd = crypto.getRandomValues(new Uint8Array(6));
      const id = day.slice(2).replace(/-/g, '') + '-' + Array.from(rnd, (b) => LETTERS[b % 32]).join('');
      await env.REPORTS.put('reports/' + day + '/' + id + '.zip', request.body, { httpMetadata: { contentType: 'application/zip', contentDisposition: 'attachment; filename="report-' + id + '.zip"' } });
      if (env.NOTIFY_URL) ctx.waitUntil(fetch(env.NOTIFY_URL, { method: 'POST', body: 'SVG/DXF Nest: new report ' + id + ' (' + (size / MB).toFixed(1) + ' MB)' }).catch(() => {})); // (number and size only)
      return answer(201, { id });
    } catch (e) { console.error(e); return answer(500, { error: 'store' }); }
  },
};
