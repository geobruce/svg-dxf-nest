/* Shapes that stay together: several loose shapes nested as ONE part, at the distance they were drawn (the letters of a word,
 * the pieces of an inlay).
 *
 * Such a part is an ordinary part with p.join = [{o, h}], one entry per shape: o = the place of its outline (-1 = p.outer, else an
 * index in p.extras), h = the places of its holes in p.extras (the first shape keeps its holes in p.holes). So the largest shape is
 * the outline of the part and the others travel along as closed lines; layers, exact curves, undo and both exports work as they are.
 * Only the outline the engine nests with is different: outline() ties the shapes together with bridges of BRIDGE mm along the
 * shortest way between them. Nothing of the bridges is ever drawn or cut; other parts just cannot lie across them. */
(function (root) {
  'use strict';
  const need = (name, file) => root[name] || (typeof require !== 'undefined' ? require(file) : null);
  const Geo = need('Geo', './geometry.js'), Curves = need('Curves', './curves.js');
  const BRIDGE = 0.4, K = 1e4;

  const is = (p) => !!(p && p.join && p.join.length > 1);
  // the shapes of a part: [{outer, holes}] (an ordinary part is one shape)
  const shapes = (p) => (is(p) ? p.join.map((s) => ({ outer: s.o < 0 ? p.outer : p.extras[s.o].pts, holes: s.o < 0 ? p.holes : s.h.map((i) => p.extras[i].pts) })) : [{ outer: p.outer, holes: p.holes || [] }]);
  // every ring, to fill with the even-odd rule
  const rings = (p) => (is(p) ? [].concat(...shapes(p).map((s) => [s.outer].concat(s.holes))) : [p.outer].concat(p.holes || []));
  // the outlines, and all their points in one list (for a box around the part)
  const outers = (p) => shapes(p).map((s) => s.outer);
  const points = (p) => (is(p) ? [].concat(...outers(p)) : p.outer);
  const covers = (p, x, y) => shapes(p).some((s) => Geo.pointInPolygon([x, y], s.outer) && !s.holes.some((h) => Geo.pointInPolygon([x, y], h)));
  // what each line of p.extras is: 'outline' or 'hole' of a shape; not in the map: work on a part (pocket, engraving, text)
  function roles(p) {
    const m = new Map();
    if (is(p)) for (const s of p.join) if (s.o >= 0) { m.set(s.o, 'outline'); for (const i of s.h) m.set(i, 'hole'); }
    return m;
  }

  const areaOf = (r) => Math.abs(Geo.area(r));
  const turn = (a) => { a = ((a || 0) % 360 + 360) % 360; const q = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] }[a]; return q || [Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)]; };

  /* One part of several: list = [{p: part, at: [x, y, angle]}], at = where it lies in the drawing (turned, then moved; left out =
   * p.origin). The result has its own origin (the corner of the box around it), like the parts of Shapes.buildParts. */
  function make(list) {
    const pcs = [];
    for (const { p, at } of list) {
      const [x, y, a] = at || [p.origin[0], p.origin[1], 0], [c, s] = turn(a), m = [c, s, -s, c, x, y], tf = (r) => r.map((q) => [c * q[0] - s * q[1] + x, s * q[0] + c * q[1] + y]);
      const cv = p.curves || {}, ly = p.layers || {}, role = roles(p), line = (pts, closed, curve, layer) => ({ pts: tf(pts), closed, curve: curve && Curves ? Curves.transform(curve, m) : null, layer: layer == null ? null : layer });
      const ex = (i) => line(p.extras[i].pts, p.extras[i].closed, (cv.extras || [])[i], (ly.extras || [])[i]);
      const work = p.extras.map((e, i) => (role.has(i) ? null : Object.assign(ex(i), e.info ? { info: true } : {}))).filter(Boolean);
      (is(p) ? p.join : [{ o: -1, h: [] }]).forEach((g, k) => pcs.push({
        outer: g.o < 0 ? line(p.outer, true, cv.outer, ly.outer) : ex(g.o),
        holes: g.o < 0 ? p.holes.map((h, i) => line(h, true, (cv.holes || [])[i], (ly.holes || [])[i])) : g.h.map(ex),
        work: k ? [] : work, texts: k ? [] : (p.texts || []).map((t) => { const q = tf([[t.x, t.y]])[0]; return Object.assign({}, t, { x: q[0], y: q[1], rot: (t.rot || 0) + (a || 0) }); }),
      }));
    }
    for (const q of pcs) { q.bb = Geo.bbox(q.outer.pts); q.area = Math.round(areaOf(q.outer.pts) * 100) / 100; }
    pcs.sort((q, r) => r.area - q.area || Math.round((q.bb.minX - r.bb.minX) * 100) || q.bb.minY - r.bb.minY); // (copies of a group in the same order)
    const x0 = Math.min(...pcs.map((q) => q.bb.minX)), y0 = Math.min(...pcs.map((q) => q.bb.minY)), x1 = Math.max(...pcs.map((q) => q.bb.maxX)), y1 = Math.max(...pcs.map((q) => q.bb.maxY));
    const sh = (r) => r.map((q) => [q[0] - x0, q[1] - y0]), first = pcs[0], extras = [], more = [], put = (l) => { extras.push(l); return extras.length - 1; };
    const join = pcs.map((q, i) => (i ? { o: put(q.outer), h: q.holes.map(put) } : { o: -1, h: [] }));
    for (const q of pcs) { extras.push(...q.work); more.push(...q.texts); }
    const out = { outer: sh(first.outer.pts), holes: first.holes.map((h) => sh(h.pts)), extras: extras.map((e) => Object.assign({ pts: sh(e.pts), closed: e.closed }, e.info ? { info: true } : {})), origin: [x0, y0], w: x1 - x0, h: y1 - y0 };
    if (join.length > 1) out.join = join;
    out.area = pcs.reduce((n, q) => n + areaOf(q.outer.pts) - q.holes.reduce((k, h) => k + areaOf(h.pts), 0), 0);
    const all = [first.outer].concat(first.holes, extras), shc = (l) => (l.curve ? Curves.translate(l.curve, -x0, -y0) : null);
    if (all.some((l) => l.curve)) out.curves = { outer: shc(first.outer), holes: first.holes.map(shc), extras: extras.map(shc) };
    if (all.some((l) => l.layer != null)) out.layers = { outer: first.outer.layer, holes: first.holes.map((l) => l.layer), extras: extras.map((l) => l.layer) };
    if (more.length) out.texts = more.map((t) => Object.assign(t, { x: t.x - x0, y: t.y - y0 }));
    return out;
  }

  // The shapes of a part as parts of their own, origin = where they lie in it. Work and texts go to the shape they lie on.
  function split(p) {
    if (!is(p)) return [];
    const role = roles(p), S = shapes(p), cv = p.curves || {}, ly = p.layers || {}, own = S.map(() => []), txt = S.map(() => []);
    const host = (pts) => { let best = 0, most = -1; S.forEach((s, i) => { const n = pts.reduce((k, q) => k + (Geo.pointInPolygon(q, s.outer) ? 1 : 0), 0); if (n > most) { most = n; best = i; } }); return best; };
    p.extras.forEach((e, i) => { if (!role.has(i)) own[host(e.pts)].push(i); });
    for (const t of p.texts || []) txt[host([[t.x, t.y]])].push(t);
    return p.join.map((g, k) => {
      const part = { outer: S[k].outer, holes: S[k].holes, extras: own[k].map((i) => p.extras[i]), origin: [0, 0] };
      part.curves = { outer: g.o < 0 ? cv.outer : (cv.extras || [])[g.o], holes: g.o < 0 ? cv.holes || [] : g.h.map((i) => (cv.extras || [])[i]), extras: own[k].map((i) => (cv.extras || [])[i]) };
      part.layers = { outer: g.o < 0 ? ly.outer : (ly.extras || [])[g.o], holes: g.o < 0 ? ly.holes || [] : g.h.map((i) => (ly.extras || [])[i]), extras: own[k].map((i) => (ly.extras || [])[i]) };
      if (txt[k].length) part.texts = txt[k];
      return make([{ p: part }]);
    });
  }

  // ---- the outline for nesting ----
  const at = (p, a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y, t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / l)) : 0; return [a[0] + t * x, a[1] + t * y]; };
  const thin = (r) => { const n = Math.ceil(r.length / 400); return n > 1 ? r.filter((_, i) => i % n === 0) : r; };
  // shortest way between two shapes: from the corners of one to the edges of the other and back
  function shortest(A, B, limit) {
    let best = { d: limit };
    for (const [P, Q, back] of [[A, B, false], [B, A, true]]) for (const r of P.rings) for (const p of thin(r)) {
      const bx = Math.max(Q.bb.minX - p[0], 0, p[0] - Q.bb.maxX), by = Math.max(Q.bb.minY - p[1], 0, p[1] - Q.bb.maxY);
      if (bx * bx + by * by >= best.d) continue;
      for (const s of Q.rings) for (let i = 0, j = s.length - 1; i < s.length; j = i++) {
        const q = at(p, s[j], s[i]), d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
        if (d < best.d) best = back ? { d, a: q, b: p } : { d, a: p, b: q };
      }
    }
    return best;
  }
  const gapOf = (A, B) => { const x = Math.max(B.bb.minX - A.bb.maxX, 0, A.bb.minX - B.bb.maxX), y = Math.max(B.bb.minY - A.bb.maxY, 0, A.bb.minY - B.bb.maxY); return x * x + y * y; };
  // the lines that make one whole of the shapes (each time the nearest one is added)
  function ties(list) {
    const out = [], best = list.map(() => ({ d: Infinity })), left = new Set(list.keys());
    let now = 0; left.delete(0);
    while (left.size) {
      for (const i of left) if (gapOf(list[now], list[i]) < best[i].d) { const s = shortest(list[now], list[i], best[i].d); if (s.a) best[i] = s; }
      let next = -1;
      for (const i of left) if (next < 0 || best[i].d < best[next].d) next = i;
      if (!best[next].a) break;
      out.push([best[next].a, best[next].b]); left.delete(next); now = next;
    }
    return out;
  }
  // work: closed or open lines that stick out over an edge and count for the spacing (see Shapes.cutOutline)
  // -> [outer, ...holes], one connected outline around all shapes
  function outline(p, work) {
    const C = need('ClipperLib', '../lib/clipper.js'), path = (r) => r.map((q) => ({ X: Math.round(q[0] * K), Y: Math.round(q[1] * K) })), back = (r) => r.map((q) => [q.X / K, q.Y / K]);
    const NZ = C.PolyFillType.pftNonZero, way = (r, up) => (C.Clipper.Orientation(r) === up ? r : r.slice().reverse());
    const solid = [];
    for (const s of shapes(p)) { // (one by one: a shape may lie in the hole of another)
      const c = new C.Clipper(), out = new C.Paths();
      c.AddPath(way(path(s.outer), true), C.PolyType.ptSubject, true);
      for (const h of s.holes) c.AddPath(way(path(h), true), C.PolyType.ptClip, true);
      c.Execute(C.ClipType.ctDifference, out, NZ, NZ);
      solid.push(...out);
    }
    const line = (pts, r) => { const o = new C.ClipperOffset(), out = new C.Paths(); o.AddPath(path(pts), C.JoinType.jtMiter, C.EndType.etOpenSquare); o.Execute(out, r * K); return out; };
    for (const e of work || []) solid.push(...(e.closed && e.pts.length > 2 ? [way(path(e.pts), true)] : line(e.pts, 0.01)));
    const union = (l) => { const c = new C.Clipper(), t = new C.PolyTree(); c.AddPaths(l, C.PolyType.ptSubject, true); c.Execute(C.ClipType.ctUnion, t, NZ, NZ); return C.JS.PolyTreeToExPolygons(t).filter((e) => Math.abs(C.Clipper.Area(e.outer)) > 1e-3 * K * K); };
    let now = union(solid);
    for (let round = 0; now.length > 1 && round < 4; round++) {
      const list = now.map((e) => { const r = [e.outer].concat(e.holes).map(back); return { rings: r, bb: Geo.bbox(r[0]) }; }), all = [];
      for (const e of now) all.push(way(e.outer, true), ...e.holes.map((h) => way(h, false)));
      for (const [a, b] of ties(list)) all.push(...line(Geo.dist2(a, b) > 1e-6 ? [a, b] : [[a[0] - 0.1, a[1]], [a[0] + 0.1, a[1]]], BRIDGE / 2 * (1 + round)));
      now = union(all);
    }
    now.sort((a, b) => Math.abs(C.Clipper.Area(b.outer)) - Math.abs(C.Clipper.Area(a.outer)));
    return [back(now[0].outer)].concat(now[0].holes.filter((h) => Math.abs(C.Clipper.Area(h)) > K * K).map(back));
  }

  /* The groups of a drawing: path = the groups a line lies in, outermost first (SVG groups, DXF blocks). A group around everything says
   * nothing, so those levels are left out; what counts is the outermost group after that. Sets c.grp and removes c.path. */
  function tagGroups(contours) {
    let from = 0;
    for (;;) { const g = contours.length ? (contours[0].path || [])[from] : null; if (g == null || contours.some((c) => (c.path || [])[from] !== g)) break; from++; }
    for (const c of contours) { const g = (c.path || [])[from]; if (g != null) c.grp = g; delete c.path; }
    return contours;
  }

  root.Joined = { is, shapes, rings, outers, points, covers, roles, make, split, outline, tagGroups, BRIDGE };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Joined;
})(typeof self !== 'undefined' ? self : globalThis);
