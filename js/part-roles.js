/* What kind of part it is, for the order in which a sheet is filled (cfg.roleOrder), and pairs of parts joined for a while
 * (cfg.join). Both off; used by js/sheet-fill.js and js/tight-fill.js.
 *
 *   PartRoles.of(type, sheetArea) -> 'L' large irregular | 'W' wedge | 'C' cross, T, L (hollow, right angles) | 'J' jigsaw (hollow, other
 *     angles) | 'S' long thin strip | 'R' rectangle and everything else
 *   PartRoles.joins(core, data, mates, opts) -> [{members: [{t, angle, flip, x, y} microns], rings (mm), area, gain (share), t: -1}]
 *     the pairs that fill each other best; the joined outline includes the gap between the two
 */
(function (root) {
  'use strict';
  const need = (name, file) => root[name] || (typeof require === 'function' ? require(file) : null);
  const GA = need('GA', './ga.js'), CL = root.ClipperLib || (typeof require === 'function' ? require('../lib/clipper.js') : null);
  const SC = 1000;
  const polyArea = (h) => Math.abs(h.reduce((s, a, i) => { const b = h[(i + 1) % h.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;

  function shapeOf(type) {
    const r = type.rings[0], h = GA.hull(r);
    let box = Infinity, aspect = 1;
    h.forEach((a, k) => {
      const b = h[(k + 1) % h.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 1e-6) return;
      const ux = (b[0] - a[0]) / l, uy = (b[1] - a[1]) / l;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const q of h) { const x = q[0] * ux + q[1] * uy, y = q[1] * ux - q[0] * uy; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      if ((x1 - x0) * (y1 - y0) < box) { box = (x1 - x0) * (y1 - y0); aspect = Math.max(x1 - x0, y1 - y0) / Math.min(x1 - x0, y1 - y0); }
    });
    // share of the outline along the two directions of its longest side
    const e = r.map((a, i) => { const b = r[(i + 1) % r.length]; return { l: Math.hypot(b[0] - a[0], b[1] - a[1]), d: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI }; });
    const top = e.reduce((m, x) => (x.l > m.l ? x : m)), all = e.reduce((s, x) => s + x.l, 0);
    const square = e.reduce((s, x) => { const q = (((x.d - top.d) % 90) + 90) % 90; return s + (Math.min(q, 90 - q) < 2 ? x.l : 0); }, 0) / all;
    const solid = polyArea(r);
    return { area: type.area, hull: solid / polyArea(h), box: solid / box, aspect, square };
  }
  function of(type, sheetArea) {
    const s = shapeOf(type);
    if (s.box > 0.85) return s.aspect >= 4 ? 'S' : 'R';
    if (s.area >= 0.08 * sheetArea) return 'L';
    if (s.hull < 0.85) return s.square > 0.9 ? 'C' : 'J';
    if (s.hull > 0.93 && s.box < 0.75) return 'W';
    return s.hull < 0.93 ? 'J' : 'R';
  }

  const area = (p) => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += p[j].X * p[i].Y - p[i].X * p[j].Y; return s / 2; };
  const move = (rings, x, y) => rings.map((r) => r.map((p) => ({ X: p.X + x, Y: p.Y + y })));
  function offset(paths, d) {
    const co = new CL.ClipperOffset(2, 10), out = new CL.Paths();
    co.AddPaths(paths, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon);
    co.Execute(out, d);
    return out;
  }
  function joins(core, data, mates, opts) {
    const o = opts || {}, n = data.types.length, counts = data.counts || data.types.map(() => 1), list = [], out = [];
    const grow = (data.cfg.spacing / 2) * SC, solid = data.types.map((t) => t.area);
    for (let a = 0; a < n; a++) for (let b = a; b < n; b++) {
      if (a === b && counts[a] < 2) continue;
      if (!GA.freeTurn(data.types[a].orient) || !GA.freeTurn(data.types[b].orient)) continue;
      const g = mates.gain[a * n + b] / Math.min(solid[a], solid[b]);
      if (g > (o.least || 0.35) && mates.pose.get(a * n + b)) list.push({ a, b, g });
    }
    list.sort((x, y) => y.g - x.g || x.a - y.a || x.b - y.b);
    const uses = new Array(n).fill(0), end = Date.now() + (o.ms || 8000);
    for (const { a, b, g } of list) {
      if (out.length >= (o.most || 40) || Date.now() > end) break;
      if (uses[a] >= 4 || uses[b] >= 4) continue; // some choice for every part
      const pose = mates.pose.get(a * n + b), A = core.prepAt(a, 0, false), B = core.prepAt(b, pose.angle, pose.flip);
      const pa = A.rings[0].map((p) => [p.X, p.Y]);
      let best = null;
      for (const ring of core.nfp(A, B)) for (const v of ring) {
        const h = polyArea(GA.hull(pa.concat(B.rings[0].map((p) => [p.X + v.X, p.Y + v.Y]))));
        if (!best || h < best.h) best = { h, x: v.X, y: v.Y };
      }
      if (!best) continue;
      // the two grown outlines as one, a hair's breadth between them closed, and back to the outline the engine grows itself
      const c = new CL.Clipper(), u = new CL.Paths();
      c.AddPaths(offset([A.rings[0]], 30), CL.PolyType.ptSubject, true);
      c.AddPaths(offset(move([B.rings[0]], best.x, best.y), 30), CL.PolyType.ptSubject, true);
      c.Execute(CL.ClipType.ctUnion, u, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      const outer = u.filter((p) => area(p) > 0);
      if (outer.length !== 1) continue;
      const back = offset(outer, -(grow + 20)).filter((p) => area(p) > 0);
      if (back.length !== 1) continue;
      const cl = CL.Clipper.CleanPolygon(back[0], 3);
      if (cl.length < 3) continue;
      uses[a]++; uses[b]++;
      out.push({ members: [{ t: a, angle: 0, flip: false, x: 0, y: 0 }, { t: b, angle: pose.angle, flip: !!pose.flip, x: best.x, y: best.y }],
        rings: [cl.map((p) => [p.X / SC, p.Y / SC])], area: solid[a] + solid[b], gain: g, full: (solid[a] + solid[b]) * SC * SC / best.h });
    }
    return out;
  }
  // a joined pair at angle, flip, x, y: where its members lie
  function spread(join, at) {
    const a = at.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return join.members.map((m) => {
      const mx = at.flip ? -m.x : m.x;
      return { t: m.t, angle: (((at.angle + (at.flip ? -m.angle : m.angle)) % 360) + 360) % 360, flip: m.flip !== !!at.flip,
        x: Math.round(mx * c - m.y * s) + at.x, y: Math.round(mx * s + m.y * c) + at.y };
    });
  }
  const PartRoles = { of, shapeOf, joins, spread };
  root.PartRoles = PartRoles;
  if (typeof module !== 'undefined' && module.exports) module.exports = PartRoles;
})(typeof self !== 'undefined' ? self : globalThis);
