/* Which cutter fits: the smallest inside radius, the narrowest slot and the sharp inside corners of the parts of a job, per
 * layer and kind of work (outline, hole, pocket, drill hole).
 *
 * CutterCheck.analyze([{part, qty}]) -> {rows, max, at}
 *   part: {name, outer, holes, extras, curves, layers} (js/shapes.js); lines of 'info' layers do not count, open lines neither
 *   rows: [{kind: 'outline' | 'hole' | 'pocket' | 'drill', layer, n (contours),
 *           radius (smallest rounded inside corner or round hole, mm, or null), radiusAt (part name),
 *           slot (narrowest place the cutter has to pass, mm, or null), slotAt, sharp (inside corners without a radius),
 *           max (largest cutter diameter: twice the radius, the slot; null: no limit), dia (drill: [[diameter, count]])}]
 *   max: largest cutter for all milled work (null: no limit), at: the row it comes from
 * CutterCheck.standard(d) -> the largest usual cutter size not over d (mm, or inch sizes with inch = true), or null
 *
 * Inside = as the cutter sees it: it runs outside an outline and inside a hole or pocket. A place of a pocket that lies outside
 * the part does not limit the cutter, it may run over the edge there. A slot is a place where two walls face each other and the
 * distance is smallest (moving along either wall makes it larger). A wedge that narrows to a point counts as a sharp corner. */
(function (root) {
  'use strict';
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);
  const SHARP = 20 * Math.PI / 180, FACET = 35 * Math.PI / 180, WIDEST = 60; // mm: slots wider than this limit nobody
  const DRILL = /drill|bor(e|ing)(?![a-z])|boor|boren|boringen|per[cç]age|taladr|bohr/i;
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const bez = (a, b, c, d, t) => { const u = 1 - t, k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]; return [0, 1].map((i) => k[0] * a[i] + k[1] * b[i] + k[2] * c[i] + k[3] * d[i]); };

  /* A closed contour as points, counterclockwise (area > 0), with for every edge i (pts[i] -> pts[i + 1]) the circle it is on */
  function ringOf(pts, curve) {
    let out = [], arcs = [];
    const add = (p, arc) => { if (out.length && len(out[out.length - 1], p) < 0.005) return; if (out.length) arcs.push(arc); out.push(p); };
    if (curve && curve.segs && curve.segs.some((s) => s.k !== 'L') && !curve.segs.some((s) => s.k === 'N')) {
      let at = curve.start;
      add(at);
      for (const s of curve.segs) {
        const ru = s.k === 'E' ? Math.hypot(...s.u) : 0, rv = s.k === 'E' ? Math.hypot(...s.v) : 0;
        if (s.k === 'E') {
          const round = Math.abs(ru - rv) < 1e-3 * ru && Math.abs(s.u[0] * s.v[0] + s.u[1] * s.v[1]) < 1e-3 * ru * rv, arc = round ? { c: s.c, r: ru } : null;
          const n = Math.max(round ? 2 : 12, Math.ceil(Math.abs(s.dt) / (round ? 0.18 : 0.1)));
          for (let i = 1; i <= n; i++) { const t = s.t0 + s.dt * i / n; add([s.c[0] + s.u[0] * Math.cos(t) + s.v[0] * Math.sin(t), s.c[1] + s.u[1] * Math.cos(t) + s.v[1] * Math.sin(t)], arc); }
        } else if (s.k === 'C') for (let i = 1; i <= 24; i++) add(bez(at, s.c1, s.c2, s.p, i / 24), null);
        else add(s.p, null);
        at = s.p;
      }
    } else for (const p of pts) add(p, null);
    while (out.length > 1 && len(out[0], out[out.length - 1]) < 0.005) { out.pop(); if (arcs.length >= out.length + 1) arcs.pop(); }
    if (out.length < 3) return null;
    while (arcs.length < out.length) arcs.push(null);
    if (Geo.area(out) < 0) { // edge i of the reversed ring is edge n - 2 - i of the old one
      const n = out.length; out = out.slice().reverse(); const old = arcs; arcs = out.map((_, i) => old[(2 * n - 2 - i) % n]);
    }
    return { pts: out, arcs };
  }

  /* side: 1 = the cutter runs inside the ring, -1 = outside. on(p): does this place count? */
  function measure(ring, side, on) {
    const { pts, arcs } = ring, n = pts.length, turn = [], res = { radius: null, slot: null, sharp: 0, circle: null };
    const at = (i) => pts[((i % n) + n) % n], arcAt = (i) => arcs[((i % n) + n) % n];
    for (let i = 0; i < n; i++) {
      const a = at(i - 1), b = at(i), c = at(i + 1), ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      turn.push(side * Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)); // > 0: an inside corner for the cutter
    }
    const same = (p, q) => p && q && Math.abs(p.r - q.r) < 0.01 && len(p.c, q.c) < 0.02;
    const T = (i) => turn[((i % n) + n) % n], soft = (i) => T(i) > 0.004 && T(i) < FACET;
    const around = (i) => { // circle through a point and its neighbours
      const a = at(i - 1), b = at(i), c = at(i + 1), A = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
      return A > 1e-12 ? len(a, b) * len(b, c) * len(c, a) / (4 * A) : Infinity;
    };
    const small = (r) => { if (res.radius == null || r < res.radius) res.radius = r; };
    // a whole circle, drawn as arcs or as many short lines
    if (arcs.every((x) => same(x, arcs[0]))) res.circle = arcs[0].r;
    else if (n >= 8) {
      const m = pts.reduce((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n], [0, 0]), r = pts.map((p) => len(p, m)), lo = Math.min(...r), hi = Math.max(...r);
      if (hi - lo < Math.max(0.01, 0.004 * hi) && turn.every((t) => Math.abs(t) < 0.9)) res.circle = hi;
    }
    if (res.circle && side > 0) { if (on([pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n]) || pts.some(on)) res.radius = res.circle; else res.circle = null; return res; }
    for (let i = 0; i < n; i++) {
      const p = at(i), known = arcAt(i), before = arcAt(i - 1);
      if (known && same(known, before)) { if (T(i) > 0 && on(p)) small(known.r); continue; }
      if (T(i) <= 0.004) continue;
      if (!known && !before && soft(i) && ((soft(i - 1) && soft(i + 1)) || (soft(i + 1) && soft(i + 2)) || (soft(i - 1) && soft(i - 2)))) { if (soft(i - 1) && soft(i + 1) && on(p)) small(around(i)); continue; }
      if (T(i) > SHARP && on(p)) res.sharp++;
    }
    // slots
    let best = WIDEST;
    const E = pts.map((a, i) => { const b = at(i + 1), l = len(a, b); return { a, b, l, u: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], x0: Math.min(a[0], b[0]), x1: Math.max(a[0], b[0]), y0: Math.min(a[1], b[1]), y1: Math.max(a[1], b[1]) }; });
    const free = (e, d) => side * (e.u[0] * d[1] - e.u[1] * d[0]) > 0.5; // does d lead away from the wall, to where the cutter is?
    const cone = (i, d) => { const e = E[((i % n) + n) % n], f = E[((i - 1) % n + n) % n]; return T(i) < 0.02 && d[0] * e.u[0] + d[1] * e.u[1] < 0.02 && -(d[0] * f.u[0] + d[1] * f.u[1]) < 0.02 && (side * (e.u[0] * d[1] - e.u[1] * d[0]) > 0 || side * (f.u[0] * d[1] - f.u[1] * d[0]) > 0); };
    const clear = (p, q, i, j) => { // nothing in between
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        const e = E[k], d1 = (q[0] - p[0]) * (e.a[1] - p[1]) - (q[1] - p[1]) * (e.a[0] - p[0]), d2 = (q[0] - p[0]) * (e.b[1] - p[1]) - (q[1] - p[1]) * (e.b[0] - p[0]);
        if (d1 * d2 >= -1e-9) continue;
        const d3 = e.u[0] * (p[1] - e.a[1]) - e.u[1] * (p[0] - e.a[0]), d4 = e.u[0] * (q[1] - e.a[1]) - e.u[1] * (q[0] - e.a[0]);
        if (d3 * d4 < -1e-9) return false;
      }
      return true;
    };
    const take = (d, p, q, i, j) => { if (d > 0.01 && d < best - 1e-6 && on(p) && on(q) && clear(p, q, i, j)) { best = d; res.slot = d; } };
    const point = (i, f, j) => { // corner i against wall f
      const p = at(i), t = (p[0] - f.a[0]) * f.u[0] + (p[1] - f.a[1]) * f.u[1], k = Math.max(0, Math.min(f.l, t)), q = [f.a[0] + f.u[0] * k, f.a[1] + f.u[1] * k], d = len(p, q);
      if (!(d > 0.01 && d < best)) return;
      const w = [(q[0] - p[0]) / d, (q[1] - p[1]) / d], v = [-w[0], -w[1]];
      if (!cone(i, w) || !(t > 0 && t < f.l ? free(f, v) : cone(t <= 0 ? j : j + 1, v))) return;
      take(d, p, q, -1, -1);
    };
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const e = E[i], f = E[j];
      if (e.x0 - f.x1 > best || f.x0 - e.x1 > best || e.y0 - f.y1 > best || f.y0 - e.y1 > best) continue;
      if (same(arcs[i], arcs[j])) continue;
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const dot = e.u[0] * f.u[0] + e.u[1] * f.u[1];
      if (dot < -0.9986) { // two walls side by side
        const s = (p) => (p[0] - e.a[0]) * e.u[0] + (p[1] - e.a[1]) * e.u[1], t0 = Math.max(0, Math.min(s(f.a), s(f.b))), t1 = Math.min(e.l, Math.max(s(f.a), s(f.b)));
        if (t1 - t0 > 0.05) for (const z of [0.02, 0.25, 0.5, 0.75, 0.98]) {
          const t = t0 + z * (t1 - t0), p = [e.a[0] + e.u[0] * t, e.a[1] + e.u[1] * t], k = (p[0] - f.a[0]) * f.u[0] + (p[1] - f.a[1]) * f.u[1], q = [f.a[0] + f.u[0] * k, f.a[1] + f.u[1] * k], d = len(p, q);
          if (d > 0.01 && d < best && free(e, [(q[0] - p[0]) / d, (q[1] - p[1]) / d])) take(d, p, q, i, j);
        }
      }
      point(i, f, j); point(i + 1, f, j); point(j, e, i); point(j + 1, e, i);
    }
    return res;
  }

  const seen = new WeakMap(); // extras array of a part -> its measures
  function partWork(p) {
    const old = seen.get(p.extras);
    if (old && old.outer === p.outer && old.holes === p.holes) return old.list;
    const cv = p.curves || {}, ly = p.layers || {}, list = [], name = (l) => l || '';
    const add = (kind, layer, pts, curve, side, on) => { const r = ringOf(pts, curve); if (r) list.push(Object.assign({ kind, layer }, measure(r, side, on))); };
    const all = () => true, B = Geo.bbox(p.outer), slack = 0.02;
    const inPart = (q) => { // strictly inside the part: on the edge the cutter can run out
      if (q[0] < B.minX + slack || q[0] > B.maxX - slack || q[1] < B.minY + slack || q[1] > B.maxY - slack || !Geo.pointInPolygon(q, p.outer)) return false;
      for (let i = 0; i < p.outer.length; i++) if (Geo.segDist2(q, p.outer[i], p.outer[(i + 1) % p.outer.length]) < slack * slack) return false;
      return true;
    };
    add('outline', name(ly.outer), p.outer, cv.outer, -1, all);
    (p.holes || []).forEach((h, i) => add('hole', name((ly.holes || [])[i]), h, (cv.holes || [])[i], 1, all));
    const own = root.Joined ? root.Joined.roles(p) : new Map(); // (shapes that stay together: their lines are outlines and holes)
    p.extras.forEach((e, i) => {
      if (own.has(i)) { add(own.get(i), name((ly.extras || [])[i]), e.pts, (cv.extras || [])[i], own.get(i) === 'hole' ? 1 : -1, all); return; }
      if (e.info || !e.closed || e.pts.length < 3) return;
      add('pocket', name((ly.extras || [])[i]), e.pts, (cv.extras || [])[i], 1, inPart);
      const m = list[list.length - 1];
      if (m && m.circle && DRILL.test(m.layer)) m.kind = 'drill';
    });
    seen.set(p.extras, { outer: p.outer, holes: p.holes, list });
    return list;
  }

  const ORDER = ['outline', 'hole', 'pocket', 'drill'];
  function analyze(list) {
    const by = new Map();
    for (const { part, qty } of list) for (const m of partWork(part)) {
      const k = m.kind + '|' + m.layer;
      if (!by.has(k)) by.set(k, { kind: m.kind, layer: m.layer, n: 0, radius: null, radiusAt: '', slot: null, slotAt: '', sharp: 0, max: null, dia: new Map() });
      const r = by.get(k), q = qty == null ? 1 : qty;
      r.n += q; r.sharp += q * m.sharp;
      if (m.kind === 'drill') { const d = Math.round(m.circle * 200) / 100; r.dia.set(d, (r.dia.get(d) || 0) + q); continue; }
      if (m.radius != null && (r.radius == null || m.radius < r.radius - 1e-6)) { r.radius = m.radius; r.radiusAt = part.name || ''; }
      if (m.slot != null && (r.slot == null || m.slot < r.slot - 1e-6)) { r.slot = m.slot; r.slotAt = part.name || ''; }
    }
    const rows = [...by.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.layer < b.layer ? -1 : 1));
    let at = null;
    for (const r of rows) {
      r.dia = [...r.dia].sort((a, b) => a[0] - b[0]);
      for (const k of ['radius', 'slot']) if (r[k] != null) r[k] = Math.round(r[k] * 1000) / 1000;
      const m = Math.min(r.radius == null ? Infinity : 2 * r.radius, r.slot == null ? Infinity : r.slot);
      r.max = m < Infinity ? Math.round(m * 1000) / 1000 : null;
      if (r.max != null && (!at || r.max < at.max)) at = r;
    }
    return { rows, max: at ? at.max : null, at };
  }

  const MM = [0.5, 0.8, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20], INCH = [1 / 32, 1 / 16, 3 / 32, 1 / 8, 3 / 16, 1 / 4, 5 / 16, 3 / 8, 1 / 2, 5 / 8, 3 / 4].map((v) => v * 25.4);
  const standard = (d, inch) => { const l = (inch ? INCH : MM).filter((v) => v <= d + 0.02); return l.length ? l[l.length - 1] : null; };

  /* The same report for the window and for the printed page: {head, notes: [text], columns, rows: [[text]]}.
   * T: translate, fmt(mm) -> text with unit, spacing: distance between the parts, o: {inch, one (name of the only layer left out)} */
  function describe(res, T, fmt, spacing, inch) {
    const notes = [], std = res.max != null ? standard(res.max, inch) : null, milled = res.rows.filter((r) => r.kind !== 'drill'), sharp = milled.reduce((s, r) => s + r.sharp, 0);
    const head = res.max == null ? T('cut.free') : T('cut.max', { v: fmt(res.max) }) + (std != null && std < res.max - 0.02 ? ' ' + T('cut.std', { v: fmt(std) }) : '');
    if (spacing != null && (res.max == null || spacing < res.max - 0.02)) notes.push(T('cut.gap', { v: fmt(spacing) }));
    if (sharp) notes.push(T('cut.sharp', { n: sharp }));
    const name = (r) => T('cut.k.' + r.kind) + (r.layer ? ' · ' + r.layer : '');
    const rows = res.rows.map((r) => (r.kind === 'drill' ? { drill: true, cells: [name(r), r.dia.map(([d, n]) => `Ø ${fmt(d)} × ${n}`).join(', ')] }
      : { cells: [name(r), r.radius == null ? '–' : fmt(r.radius), r.slot == null ? '–' : fmt(r.slot), String(r.sharp || '–'), r.max == null ? T('cut.any') : fmt(r.max)], at: [null, r.radius == null ? '' : r.radiusAt, r.slot == null ? '' : r.slotAt, null, null] }));
    return { head, notes, columns: ['what', 'radius', 'slot', 'corners', 'cutter'].map((k) => T('cut.c.' + k)), rows };
  }

  root.CutterCheck = { analyze, standard, describe };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.CutterCheck;
})(typeof self !== 'undefined' ? self : globalThis);
