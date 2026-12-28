/* Service worker: makes the page an app that also opens without internet.
 * With a connection every file comes from the server (asked again each time, so the newest version is always used) and a copy
 * is kept; without one the copy is used. There is no version number to keep up to date. Which files belong to the app is read
 * from index.html and from the workers' importScripts, so a new script needs no change here. */
'use strict';
const CACHE = 'svg-dxf-nest';
const EXTRA = ['manual.html', 'css/manual.css', 'js/manual.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'js/nest-worker.js', 'js/sparrow-worker.js', 'js/fill-worker.js', 'lib/sparrow/sparrow_web.js', 'lib/sparrow/sparrow_web_bg.wasm', 'lib/clipper2/clipper2z.js', 'lib/clipper2/clipper2z.wasm'];
const keyOf = (url) => { const u = new URL(url); u.search = ''; u.hash = ''; if (u.pathname.endsWith('/index.html')) u.pathname = u.pathname.slice(0, -10); return u.href; };

async function keepAll() {
  const cache = await caches.open(CACHE), base = self.registration.scope, done = new Set();
  const keep = async (path, from) => {
    const url = keyOf(new URL(path, from || base).href);
    if (done.has(url) || !url.startsWith(base)) return;
    done.add(url);
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(url + ' ' + r.status);
    await cache.put(url, r.clone());
    if (url === base) await Promise.all([...(await r.text()).matchAll(/<(?:script[^>]*\ssrc|link[^>]*rel="stylesheet"[^>]*\shref)="([^":]+)"/g)].map((m) => keep(m[1])));
    else if (/-worker\.js$/.test(url)) await Promise.all([...(await r.text()).matchAll(/^\s*(?:try \{ )?importScripts\(([^)]*)\)/gm)].flatMap((m) => [...m[1].matchAll(/'([^']+)'/g)]).map((m) => keep(m[1], url)));
  };
  await Promise.all([keep('./')].concat(EXTRA.map((p) => keep(p))));
}
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(keepAll()); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const q = e.request;
  if (q.method !== 'GET' || !q.url.startsWith(self.registration.scope) || q.headers.has('range')) return;
  e.respondWith((async () => {
    try {
      const r = await fetch(q.mode === 'navigate' ? q.url : q, { cache: 'no-cache' });
      if (r.ok && r.type === 'basic') { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(keyOf(q.url), copy)).catch(() => {})); }
      return r;
    } catch (err) {
      const kept = await (await caches.open(CACHE)).match(keyOf(q.url));
      if (kept) return kept;
      throw err;
    }
  })());
});
