/* Settle: the parts of a finished layout slide towards the side the layout is packed to, until each one touches something. The search only
 * looks at how full the sheets are, so a filled sheet can keep slack between its parts; pushed together, what stays free is one larger
 * piece at the far side. Two rows that touch hold each other: a second try first moves them apart, to the two edges across. Parts only move
 * straight on, never turn or change places; the engine checks every sheet before it is used. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, SC = 1000, LESS = 0.008; // (mm: contact is looked for at the spacing less this)
  const Locks = node ? require('./locks.js') : root.Locks;
  const Offcut = node ? require('./offcut.js') : root.Offcut;
  const toMM = (paths) => paths.map((p) => p.map((v) => [v.X / SC, v.Y / SC]));
  const boxOf = (rings) => Locks.box(rings);

  // how far `A` (rings) can go towards x- before it meets a ring of B, at most `most`; both turned so that the way is x-
  function room(A, a, B, b, most) {
    if (b.y1 <= a.y0 || b.y0 >= a.y1 || b.x0 >= a.x1 || b.x1 <= a.x0 - most) return most;
    const y0 = Math.max(a.y0, b.y0), y1 = Math.min(a.y1, b.y1);
    const sweep = (pts, rings, sign, lim) => { // sign 1: points of A against edges of B at their left; -1: points of B against edges of A at their right
      for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const p = r[j], q = r[i], lo = p[1] < q[1] ? p : q, hi = lo === p ? q : p, h = hi[1] - lo[1];
        if (h < 1e-9 || hi[1] <= y0 || lo[1] >= y1) continue;
        const u0 = Math.min(p[0], q[0]), u1 = Math.max(p[0], q[0]);
        if (sign > 0 ? u1 < a.x0 - lim || u0 > a.x1 + LESS : u0 > b.x1 + lim || u1 < b.x0 - LESS) continue; // (behind it, or too far away)
        for (const ring of pts) for (const v of ring) {
          if (v[1] < lo[1] || v[1] > hi[1]) continue; // (level corners meet too)
          const d = sign * (v[0] - (lo[0] + (hi[0] - lo[0]) * (v[1] - lo[1]) / h));
          if (d > -LESS && d < lim) lim = Math.max(0, d);
        }
      }
      return lim;
    };
    return sweep(B, A, -1, sweep(A, B, 1, most));
  }

  // a direction as x-: 'x-', 'x+', 'y-', 'y+' (its own inverse for x, a swap for y)
  const TURN = { 'x-': (q) => [q[0], q[1]], 'x+': (q) => [-q[0], q[1]], 'y-': (q) => [q[1], q[0]], 'y+': (q) => [-q[1], q[0]] };
  const BACK = { 'x-': (u) => [u, 0], 'x+': (u) => [-u, 0], 'y-': (u) => [0, u], 'y+': (u) => [0, -u] };
  const map = (rings, f) => rings.map((r) => r.map(f));

  // slides `parts` ({rings, wide, dx, dy}) that `who` picks as far as they go; returns the way made in all
  function slide(parts, zones, sb, m, dir, who) {
    const f = TURN[dir], c = [f([sb.x0, sb.y0]), f([sb.x1, sb.y1])], wall = Math.min(c[0][0], c[1][0]) + m, item = (q) => { const rings = q.rings && map(q.rings, f), wide = map(q.wide, f); return { q, rings, wide, a: rings && boxOf(rings), b: boxOf(wide), u: 0 }; };
    const L = parts.map(item), Z = zones.map(item);
    let all = 0;
    for (let pass = 0; pass < 12; pass++) {
      let sum = 0;
      L.sort((u, v) => u.a.x0 - v.a.x0 || u.a.y0 - v.a.y0);
      for (const l of L) {
        if (who && !who(l.q)) continue;
        let d = l.a.x0 - wall;
        for (const o of Z) if (d > 0.05) d = room(l.rings, l.a, o.wide, o.b, d);
        for (const o of L.slice().sort((u, v) => v.b.x1 - u.b.x1)) { // (the nearest ones on that side first: they leave the least to look at)
          if (d <= 0.05 || o.b.x1 <= l.a.x0 - d) break;
          if (o !== l) d = room(l.rings, l.a, o.wide, o.b, d);
        }
        d = Math.floor((d - 0.002) * SC) / SC;
        if (!(d > 0.05)) continue;
        for (const v of [].concat(...l.rings, ...l.wide)) v[0] -= d;
        for (const b of [l.a, l.b]) { b.x0 -= d; b.x1 -= d; }
        l.u -= d; sum += d;
      }
      all += sum;
      if (sum < 0.5) break;
    }
    for (const l of L) if (l.u) { const [dx, dy] = BACK[dir](l.u), q = l.q, by = (p) => [p[0] + dx, p[1] + dy]; q.dx += dx; q.dy += dy; q.rings = map(q.rings, by); q.wide = map(q.wide, by); }
    return all;
  }

  /* One sheet: the tries that move something, best first: [{placements (as the engine wants them, microns), moved (mm along the packing)}].
   * placement: cfg.placement. */
  function sheet(job, s) {
    const sh = job.sheets[s.si], cfg = job.cfg, sp = Math.max(0, +cfg.spacing || 0), m = Math.max(0, +cfg.margin || 0);
    if (!sh.rings || sh.rings.length !== 1 || sh.rings[0].length !== 4 || s.placements.length < 2) return [];
    const sb = boxOf(sh.rings);
    if ((sb.x1 - sb.x0) * (sb.y1 - sb.y0) > 1.0001 * (sh.area || 0)) return []; // (four corners, but no rectangle)
    const base = s.placements.map((p) => { const rings = Locks.place(job.types[p.t].rings, p); return { p, dx: 0, dy: 0, rings, wide: toMM(Locks.solid(rings, sp - LESS)) }; });
    const zones = (sh.keepouts || []).map((k) => ({ wide: toMM(Locks.solid([k], Math.max(sp, m, +cfg.keepoutGap || 0) + 0.01)) }));
    const up = cfg.placement === 'gravity-y', main = up ? 'y-' : 'x-', mid = up ? (sb.x0 + sb.x1) / 2 : (sb.y0 + sb.y1) / 2;
    const first = new Map(base.map((q) => { const b = boxOf(q.rings); return [q.p, (up ? b.x0 : b.y0) < mid]; }));
    const near = (q) => first.get(q.p), far = (q) => !first.get(q.p), side = up ? 'x' : 'y';
    const ways = cfg.placement === 'box' ? [[[main], ['y-']]] : [[[main]], [[side + '+', far], [main]], [[side + '+', far], [side + '-', near], [main]]];
    const offcut = (placements) => { const r = Offcut.measureOffcut(job, { sheets: [Object.assign({}, s, { placements })] }, { cell: 4 }); return r && r.area > 0 ? r.area : 0; };
    const was = offcut(s.placements), out = [];
    for (const way of ways) {
      const parts = base.map((q) => Object.assign({}, q)); let moved = 0;
      for (const [dir, who] of way) { const d = slide(parts, zones, sb, m, dir, who); if (dir === main || cfg.placement === 'box') moved += d; }
      if (moved < 1) continue;
      const placements = parts.map(({ p, dx, dy }) => Object.assign({}, p, { xi: p.xi + Math.round(dx * SC), yi: p.yi + Math.round(dy * SC) })), free = offcut(placements);
      if (free < was - 1) continue;
      out.push({ moved, free, placements: placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi, member: typeof p.gs === 'string' && p.gi > 0 })) });
    }
    return out.sort((a, b) => (Math.abs(b.free - a.free) > 0.01 * was + 1 ? b.free - a.free : b.moved - a.moved));
  }

  /* The whole layout: {layout, moved (mm), sheets (how many changed)} or null when nothing changes or it would be worse. ms: time for it. */
  function settle(job, core, layout, sheetQueue, ms) {
    const t0 = Date.now(), known = new Map(), key = (s) => s.si + ':' + s.placements.map((p) => [p.t, p.xi, p.yi, p.angle, p.flip ? 1 : 0].join()).join(';');
    let cur = layout, moved = 0, n = 0;
    layout.sheets.forEach((s, k) => {
      if (ms && Date.now() - t0 > ms) return;
      const id = key(s);
      if (!known.has(id)) known.set(id, sheet(job, s)); // (the same sheet several times: worked out once)
      for (const r of known.get(id)) {
        const next = core.adoptSheet(cur, k, r.placements.map((p, i) => Object.assign({}, p, { id: s.placements[i].id })), sheetQueue, { prev: cur, anyAngle: true });
        if (!next || next.sheets.length !== layout.sheets.length || next.fitness > cur.fitness + 1e-6) continue;
        cur = next; moved += r.moved; n++;
        break;
      }
    });
    if (!n) return null;
    if (layout.by) cur.by = layout.by;
    return { layout: cur, moved, sheets: n };
  }

  root.Settle = { settle, sheet, room };
  if (node) module.exports = root.Settle;
})(typeof self !== 'undefined' ? self : globalThis);
