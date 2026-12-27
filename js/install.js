/* The page as an app: registers sw.js (works without internet), the Install button in the settings menu, and a look for a
 * newer version every half hour, when the connection comes back and when the app is opened again. A newer version is only
 * announced: reloading would throw away parts and layouts that are not exported yet. The version number is always shown.
 * On this computer (localhost) the offline copy and the Install button are off, so that a changed file is always seen at once; ?app=1 turns
 * them on for a test. A newer version is announced there too. */
(function () {
  'use strict';
  const T = (k, v) => (window.I18n ? I18n.t(k, v) : k), $ = (id) => document.getElementById(id);
  const local = /^(localhost|127\.|\[::1\])/.test(location.host), on = 'serviceWorker' in navigator && window.isSecureContext && (!local || /[?&]app=1/.test(location.search));
  const mine = window.AppVersion, number = $('appVersion');
  const showNumber = () => { number.textContent = T('app.version', { v: mine.number }) + ' · ' + new Date(mine.date).toLocaleString(window.I18n ? I18n.lang : undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); };
  showNumber();
  if (window.I18n && I18n.onChange) I18n.onChange(showNumber);
  const gear = $('btnSettings'), btn = $('btnInstall'), up = $('btnUpdate'), hint = $('installHint');
  const alone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let offer = null, newer = '', last = 0;
  function paint() {
    btn.hidden = !offer; up.hidden = !newer;
    hint.textContent = !on ? '' : ios && !alone() ? T('app.ios') : T('app.ready');
    if (newer) up.textContent = '⟳ ' + T('app.reload', { v: newer });
    gear.classList.toggle('has-update', !!newer);
    gear.title = newer ? T('app.new', { v: newer }) : T('menu.settings');
  }
  window.addEventListener('beforeinstallprompt', (e) => { if (!on) return; e.preventDefault(); offer = e; paint(); });
  window.addEventListener('appinstalled', () => { offer = null; paint(); });
  btn.addEventListener('click', async () => { const o = offer; offer = null; if (o) { o.prompt(); await o.userChoice.catch(() => {}); } paint(); });
  up.addEventListener('click', () => { const A = window.NestApp; if (!(A && A.items().length) || window.confirm(T('app.lose'))) refresh(); });
  // the browser may still keep older copies of the files: fetch them anew first, so that no mix of two versions is loaded
  async function refresh() {
    up.disabled = true;
    const urls = [location.href.split('#')[0]].concat([...document.querySelectorAll('script[src], link[rel="stylesheet"]')].map((e) => e.src || e.href)).filter((u) => u.startsWith(location.origin));
    await Promise.race([Promise.allSettled(urls.map((u) => fetch(u, { cache: 'reload' }))), new Promise((r) => setTimeout(r, 8000))]);
    location.reload();
  }
  const later = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  async function look(force) {
    if (newer || !navigator.onLine || (!force && Date.now() - last < 60e3)) return;
    last = Date.now();
    try {
      const r = await fetch('package.json', { cache: 'no-store' }), v = r.ok ? String((await r.json()).version) : '';
      if (/^\d+\.\d+\.\d+$/.test(v) && later(v, mine.number)) { newer = v; paint(); if (window.NestApp && NestApp.toast) NestApp.toast(T('app.new', { v })); }
    } catch (e) { /* no connection: next time */ }
  }
  if (on) navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('No offline copy:', e.message));
  look(true);
  setInterval(look, 30 * 60e3);
  window.addEventListener('online', () => look(true));
  gear.addEventListener('click', () => look());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) look(); });
  if (window.I18n && I18n.onChange) I18n.onChange(paint);
  paint();
})();
