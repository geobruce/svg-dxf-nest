/* The page as an app: registers sw.js (works without internet), the Install button in the settings menu, and a look for a
 * newer version every half hour, when the connection comes back and when the app is opened again. A newer version is only
 * announced: reloading would throw away parts and layouts that are not exported yet.
 * On this computer (localhost) it is off, so that a changed file is always seen at once; ?app=1 turns it on for a test. */
(function () {
  'use strict';
  const T = (k, v) => (window.I18n ? I18n.t(k, v) : k), $ = (id) => document.getElementById(id);
  const local = /^(localhost|127\.|\[::1\])/.test(location.host), on = 'serviceWorker' in navigator && window.isSecureContext && (!local || /[?&]app=1/.test(location.search));
  if (!on) return;
  const group = $('installGroup'), btn = $('btnInstall'), up = $('btnUpdate'), hint = $('installHint');
  const alone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let offer = null, loaded = null, newer = false, last = 0;
  function paint() {
    btn.hidden = !offer; up.hidden = !newer;
    hint.textContent = ios && !alone() ? T('app.ios') : T('app.ready');
    group.hidden = !(offer || newer || alone() || ios);
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; paint(); });
  window.addEventListener('appinstalled', () => { offer = null; paint(); });
  btn.addEventListener('click', async () => { const o = offer; offer = null; if (o) { o.prompt(); await o.userChoice.catch(() => {}); } paint(); });
  up.addEventListener('click', () => { const A = window.NestApp; if (!(A && A.items().length) || window.confirm(T('app.lose'))) location.reload(); });
  // the server's mark of the start page: on GitHub Pages it changes with every new version of the site
  async function mark() {
    const r = await fetch('./', { method: 'HEAD', cache: 'no-store' });
    return r.ok ? r.headers.get('last-modified') || r.headers.get('etag') : null;
  }
  async function look(force) {
    if (newer || !navigator.onLine || (!force && Date.now() - last < 5 * 60e3)) return;
    last = Date.now();
    try {
      const m = await mark();
      if (!m) return;
      if (!loaded) loaded = m;
      else if (m !== loaded) { newer = true; paint(); if (window.NestApp && NestApp.toast) NestApp.toast(T('app.new')); }
    } catch (e) { /* no connection: next time */ }
  }
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('No offline copy:', e.message));
  look(true);
  setInterval(look, 30 * 60e3);
  window.addEventListener('online', () => look(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
  if (window.I18n && I18n.onChange) I18n.onChange(paint);
  paint();
})();
