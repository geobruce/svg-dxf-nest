/* Which two parts fill each other's empty space best (cfg.partners, used by js/sheet-fill.js and js/tight-fill.js).
 *
 * Every pair of part types is laid together with a long side of one along a long side of the other, at every corner of the
 * no-fit polygon. What counts is the space saved: the empty part of the two convex hulls minus the empty part of the hull
 * around both. Parallel sides and parts that fill a hollow both score. A side of the common hull can lie on a sheet edge.
 *
 *   Partners.table(core, data, opts) -> {n, gain: Float64Array(n * n) in mm2 (never below 0), pose: Map(a * n + b -> {angle, flip}),
 *     fits, done}   pose: how b lies when a lies as drawn. opts: {edges (long sides per part, 4), ms (outer stop),
 *     cache (Map kept by the caller), key(t) (what a part type is called in it): every pair is then worked out only once}
 *   Partners.angles(table, data, orientations, max) -> {type: [deg]} angles that lay a part against its best partners
 */
(function (root) {
  'use strict';
  const GA = root.GA || (typeof require === 'function' ? require('./ga.js') : null);
  const SC = 1000;
  const FLUSH = 0.3; // two parts without hollows save nothing at best, along a full parallel side: that counts as this share of the smaller part
  const norm = (a) => ((Math.round(a * 100) / 100) % 360 + 360) % 360;
  function hullArea(pts) {
    const h = GA.hull(pts);
    let s = 0;
    for (let i = 0, j = h.length - 1; i < h.length; j = i++) s += h[j][0] * h[i][1] - h[i][0] * h[j][1];
    return Math.abs(s) / 2;
  }
  function sides(ring, most) {
    const e = ring.map((p, i) => { const q = ring[(i + 1) % ring.length], x = q.X - p.X, y = q.Y - p.Y; return { l: Math.hypot(x, y), d: Math.atan2(y, x) * 180 / Math.PI }; });
    const top = Math.max(...e.map((x) => x.l)), out = [];
    for (const x of e.sort((a, b) => b.l - a.l)) {
      if (out.length >= most || x.l < 0.15 * top) break;
      if (!out.some((o) => Math.abs(((o.d - x.d + 540) % 360) - 180) < 0.5)) out.push(x);
    }
    return out;
  }
  function table(core, data, opts) {
    const o = opts || {}, n = data.types.length, most = o.edges || 4, end = Date.now() + (o.ms || 60000);
    const counts = data.counts || data.types.map(() => 1), T = { n, gain: new Float64Array(n * n), pose: new Map(), fits: 0, done: true };
    const shape = (t, a, f) => core.prepAt(t, a, f);
    const S = [false, true].map((f) => data.types.map((t, i) => (f && !(t.orient && t.orient.flip) ? null : sides(shape(i, 0, f).rings[0], most))));
    const pts = data.types.map((t, i) => GA.hull(shape(i, 0, false).rings[0].map((p) => [p.X, p.Y])));
    const empty = pts.map((h) => hullArea(h)), solid = data.types.map((t) => t.area * SC * SC);
    for (let a = 0; a < n; a++) for (let b = a; b < n; b++) {
      if (a === b && counts[a] < 2) continue;
      if (Date.now() > end) { T.done = false; return T; }
      const known = o.cache && o.cache.get(o.key(a) + '|' + o.key(b));
      const A = shape(a, 0, false);
      const flush = (o.flush === undefined ? FLUSH : o.flush) * Math.min(solid[a], solid[b]);
      let best = known ? known.g : -Infinity, pose = known ? known.pose : null;
      if (!known) for (const flip of [false, true]) {
        if (!S[+flip][b]) continue;
        const list = new Set();
        for (const e of S[0][a]) for (const f of S[+flip][b]) list.add(norm(e.d - f.d + 180));
        for (const angle of list) {
          const B = shape(b, angle, flip), H = GA.hull(B.rings[0].map((p) => [p.X, p.Y]));
          T.fits++;
          for (const ring of core.nfp(A, B)) for (const v of ring) {
            const g = empty[a] + empty[b] - hullArea(pts[a].concat(H.map((p) => [p[0] + v.X, p[1] + v.Y])));
            if (g > best) { best = g; pose = { angle, flip }; }
          }
        }
      }
      if (o.cache && !known) o.cache.set(o.key(a) + '|' + o.key(b), { g: best, pose });
      if (!pose || !(best > -flush)) continue;
      T.gain[a * n + b] = T.gain[b * n + a] = (best + flush) / (SC * SC);
      T.pose.set(a * n + b, pose);
      // the same pair seen from b: turn both back (a mirrored pair is mirrored as a whole)
      T.pose.set(b * n + a, pose.flip ? { angle: pose.angle, flip: true } : { angle: norm(-pose.angle), flip: false });
    }
    return T;
  }
  function angles(T, data, orientations, max) {
    const out = {}, n = T.n;
    for (let b = 0; b < n; b++) {
      if (!GA.freeTurn(data.types[b].orient)) continue;
      const mates = [];
      for (let a = 0; a < n; a++) if (T.gain[a * n + b] > 0.05 * Math.min(data.types[a].area, data.types[b].area)) mates.push(a);
      mates.sort((x, y) => T.gain[y * n + b] - T.gain[x * n + b] || x - y);
      const list = [], have = orientations(b).map((q) => q.angle);
      for (const a of mates.slice(0, 4)) {
        const p = T.pose.get(a * n + b);
        for (const q of orientations(a)) {
          if (list.length >= (max || 8)) break;
          const x = norm(q.flip ? q.angle - p.angle : q.angle + p.angle);
          if (![...have, ...list].some((y) => Math.abs(((x - y + 540) % 360) - 180) < 0.05)) list.push(x);
        }
      }
      if (list.length) out[b] = list;
    }
    return out;
  }
  const Partners = { table, angles };
  root.Partners = Partners;
  if (typeof module !== 'undefined' && module.exports) module.exports = Partners;
})(typeof self !== 'undefined' ? self : globalThis);
