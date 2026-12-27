/* Where "Report a problem" sends its reports: a mailbox of your own (server/report-mailbox). Empty: no Send button, the window offers GitHub only.
 * On this computer (127.0.0.1, localhost) it looks for tools/mailbox-local.js instead, so trying it never sends anything out. */
(function (root) {
  'use strict';
  const URL_ONLINE = '', LOCAL = 'http://127.0.0.1:5512/report', MAX = 25 * 1024 * 1024;

  // the address of the mailbox, '' when there is none
  async function find() {
    if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return URL_ONLINE;
    const c = new AbortController(), t = setTimeout(() => c.abort(), 600);
    try { await fetch(LOCAL, { method: 'GET', signal: c.signal }); return LOCAL; } catch (e) { return ''; } finally { clearTimeout(t); }
  }
  // resolves to the number of the report; the error has a code: too-big, too-many, full or failed
  async function send(url, blob) {
    const fail = (code) => Object.assign(new Error('report: ' + code), { code });
    if (blob.size > MAX) throw fail('too-big');
    const c = new AbortController(), t = setTimeout(() => c.abort(), 180000);
    try {
      const r = await fetch(url, { method: 'POST', body: blob, headers: { 'Content-Type': 'application/zip' }, credentials: 'omit', referrerPolicy: 'no-referrer', signal: c.signal });
      const j = await r.json().catch(() => ({}));
      if (r.status !== 201 || !j.id) throw fail(['too-big', 'too-many', 'full'].includes(j.error) ? j.error : 'failed');
      return String(j.id);
    } catch (e) { throw e.code && typeof e.code === 'string' ? e : fail('failed'); } finally { clearTimeout(t); }
  }
  root.ReportMailbox = { find, send, MAX };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ReportMailbox;
})(typeof self !== 'undefined' ? self : globalThis);
