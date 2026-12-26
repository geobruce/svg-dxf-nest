/* Cut lines for a nested sheet (all values in mm, per sheet, in the sheet's own coordinates).
 *   CutLines.placedGeometry(sheetLayout, lookup) -> [{t, rings:[outer, ...holes]}]
 *   CutLines.remnant(sheetRings, parts, opts)     -> {cut, cutSegments, remnant, used, area, steps} | null
 *   CutLines.skeleton(sheetRings, parts, opts)    -> [polyline, ...]
 *       opts: {grid, angle, maxPiece, gap, minLen, exclude, extraLines,
 *              thin: also cut across the narrowest necks of the waste, thinTarget (mm, default 150; maxPiece wins
 *              when set): aim for pieces no longer than this, thinMaxWidth (mm, default 30): ignore wider necks}
 *   CutLines.skeletonPieces(sheetRings, parts, lines, opts) -> [{rings, w, h}] the pieces the waste falls into
 * `parts` is the output of placedGeometry (each rings[0] is the outer contour; later rings are holes).
 * Only the outer contour blocks cuts, so a part's own holes are never cut through.
 */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);

  const SCALE = 1000; // 1 unit = 1 micron, same as nest-core
  const NZ = CL.PolyFillType.pftNonZero, EO = CL.PolyFillType.pftEvenOdd;
  const toPath = (pts) => pts.map((p) => ({ X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) }));
  const fromPath = (path) => path.map((q) => [q.X / SCALE, q.Y / SCALE]);

  // ---- placed geometry (flip: x -> -x in part coords, then rotate, then translate) ----
  function placedGeometry(sheetLayout, lookup) {
    const out = [];
    for (const pl of sheetLayout.placements) {
      const part = lookup.part(pl.t);
      const tf = (pts) => {
        const m = pl.flip ? pts.map((p) => [-p[0], p[1]]) : pts;
        return Geo.rotatePts(m, pl.angle || 0).map((p) => [p[0] + pl.x, p[1] + pl.y]);
      };
      out.push({ t: pl.t, rings: (root.Shapes && root.Shapes.cutOutline ? root.Shapes.cutOutline(part) : [part.outer].concat(part.holes || [])).map(tf) });
    }
    return out;
  }

  // ---- clipper helpers (integer micron paths) ----
  function boolOp(subj, clip, type, sf, cf) {
    const c = new CL.Clipper();
    c.AddPaths(subj, CL.PolyType.ptSubject, true);
    if (clip && clip.length) c.AddPaths(clip, CL.PolyType.ptClip, true);
    const out = new CL.Paths();
    c.Execute(type, out, sf === undefined ? NZ : sf, cf === undefined ? NZ : cf);
    return out;
  }
  const union = (paths) => boolOp(paths, null, CL.ClipType.ctUnion);
  function grow(paths, delta) { // round-join grow; arc chords dip inside by up to arcTol, so add it
    if (!paths.length) return paths;
    const arcTol = 5;
    const co = new CL.ClipperOffset(2, arcTol);
    co.AddPaths(paths, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
    const tree = new CL.PolyTree();
    co.Execute(tree, delta + arcTol);
    return union(CL.Clipper.PolyTreeToPaths(tree));
  }
  function extendLines(lines, d) { // lengthen both ends of integer polylines by d (so a thickened cut really crosses the boundary)
    const ext = (a, b) => { const l = Math.hypot(a.X - b.X, a.Y - b.Y) || 1; return { X: Math.round(a.X + (a.X - b.X) / l * d), Y: Math.round(a.Y + (a.Y - b.Y) / l * d) }; };
    return lines.map((p) => (p.length < 2 ? p : [ext(p[0], p[1])].concat(p.slice(1, -1), [ext(p[p.length - 1], p[p.length - 2])])));
  }
  function thickLines(lines, halfWidth) { // open paths -> thin polygons
    lines = extendLines(lines, 50); // clipped cut ends are rounded to the micron and may stop just short of the boundary
    const co = new CL.ClipperOffset(2, 2);
    co.AddPaths(lines, CL.JoinType.jtMiter, CL.EndType.etOpenButt);
    const tree = new CL.PolyTree();
    co.Execute(tree, halfWidth);
    return CL.Clipper.PolyTreeToPaths(tree);
  }
  function openClip(lines, clipPaths) { // open polylines intersected with a closed region
    if (!lines.length || !clipPaths.length) return [];
    const c = new CL.Clipper();
    c.AddPaths(lines, CL.PolyType.ptSubject, false);
    c.AddPaths(clipPaths, CL.PolyType.ptClip, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctIntersection, tree, NZ, NZ);
    return CL.Clipper.OpenPathsFromPolyTree(tree);
  }
  const pathLen = (p) => { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(p[i].X - p[i - 1].X, p[i].Y - p[i - 1].Y); return s; };
  function netArea(paths) { // outers positive, holes negative (orientation based)
    let s = 0;
    for (const p of paths) { const a = Math.abs(CL.Clipper.Area(p)); s += CL.Clipper.Orientation(p) ? a : -a; }
    return s / (SCALE * SCALE);
  }
  function bboxPaths(paths) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of paths) for (const q of p) { if (q.X < x0) x0 = q.X; if (q.X > x1) x1 = q.X; if (q.Y < y0) y0 = q.Y; if (q.Y > y1) y1 = q.Y; }
    return { x0, y0, x1, y1 };
  }
  const blockers = (parts) => union(parts.filter((p) => p.rings && p.rings[0]).map((p) => toPath(p.rings[0])));

  // ---- remnant ----
  function remnant(sheetRings, parts, opts) {
    opts = Object.assign({ axis: 'x', mode: 'straight', gap: 2, minStep: 20, maxSteps: 3, minArea: 0, kerf: 0, dir: 1 }, opts);
    if (!parts || !parts.length) return null;
    const dir = opts.dir < 0 ? -1 : 1;
    // work in (u, v): u along the gravity axis (remnant at high u), v across
    const fwd = opts.axis === 'y' ? (p) => [dir * p[1], p[0]] : (p) => [dir * p[0], p[1]];
    const inv = opts.axis === 'y' ? (q) => ({ X: q.Y, Y: dir * q.X }) : (q) => ({ X: dir * q.X, Y: q.Y });
    const back = (path) => fromPath(path.map(inv));
    const sheet = sheetRings.map((r) => toPath(r.map(fwd)));
    const sb = bboxPaths(sheet);
    const grown = grow(blockers(parts.map((p) => ({ rings: [p.rings[0].map(fwd)] }))), Math.round((opts.gap + (opts.kerf || 0) / 2) * SCALE));
    if (!grown.length) return null;

    const stepped = opts.mode === 'stepped';
    const NB = stepped ? 120 : 1;
    const dv = (sb.y1 - sb.y0) / NB;
    let runs = [];
    for (let i = 0; i < NB; i++) {
      const a = sb.y0 + i * dv, b = i === NB - 1 ? sb.y1 : sb.y0 + (i + 1) * dv;
      let c = sb.x0;
      const rect = [{ X: sb.x0 - 10, Y: Math.round(a) }, { X: sb.x1 + 10, Y: Math.round(a) }, { X: sb.x1 + 10, Y: Math.round(b) }, { X: sb.x0 - 10, Y: Math.round(b) }];
      const part = NB === 1 ? grown : boolOp(grown, [rect], CL.ClipType.ctIntersection);
      for (const p of part) for (const q of p) if (q.X > c) c = q.X;
      runs.push({ a: Math.round(a), b: Math.round(b), c: Math.min(c, sb.x1) });
    }
    const mergeRuns = () => { // combine neighbours with the same c
      const o = [];
      for (const r of runs) { const l = o[o.length - 1]; if (l && l.c === r.c) l.b = r.b; else o.push(Object.assign({}, r)); }
      runs = o;
    };
    mergeRuns();
    if (stepped) {
      const minStep = opts.minStep * SCALE;
      const mergeAt = (i) => { runs[i] = { a: runs[i].a, b: runs[i + 1].b, c: Math.max(runs[i].c, runs[i + 1].c) }; runs.splice(i + 1, 1); };
      for (;;) { // ignore small steps (merge towards the larger c, never cutting into parts)
        let k = -1, best = Infinity;
        for (let i = 0; i + 1 < runs.length; i++) { const d = Math.abs(runs[i].c - runs[i + 1].c); if (d < minStep && d < best) { best = d; k = i; } }
        if (k < 0) break;
        mergeAt(k);
      }
      while (runs.length > opts.maxSteps + 1) { // drop the step that costs the least remnant area
        let k = 0, best = Infinity;
        for (let i = 0; i + 1 < runs.length; i++) {
          const lo = runs[i].c < runs[i + 1].c ? runs[i] : runs[i + 1];
          const cost = Math.abs(runs[i].c - runs[i + 1].c) * (lo.b - lo.a);
          if (cost < best) { best = cost; k = i; }
        }
        mergeAt(k);
      }
    }
    const cut = [];
    const push = (x, y) => { const l = cut[cut.length - 1]; if (!l || l.X !== x || l.Y !== y) cut.push({ X: x, Y: y }); };
    for (const r of runs) { push(r.c, r.a); push(r.c, r.b); }
    const far = sb.x1 + 1000;
    const region = cut.concat([{ X: far, Y: runs[runs.length - 1].b }, { X: far, Y: runs[0].a }]);
    const rem = boolOp([region], sheet, CL.ClipType.ctIntersection, NZ, EO);
    const area = netArea(rem);
    if (area <= 1e-6 || area < opts.minArea) return null;
    const used = boolOp(sheet, [region], CL.ClipType.ctDifference, EO, NZ);
    // cut line clipped to the sheet
    const sheetPoly = boolOp(sheet, null, CL.ClipType.ctUnion, EO, EO);
    const segs = openClip([cut], sheetPoly).map(back);
    return {
      cut: back(cut),
      cutSegments: segs,
      remnant: rem.map(back),
      used: used.map(back),
      area,
      steps: runs.length - 1,
    };
  }

  // ---- skeleton ----
  // Extension point: opts.extraLines(ctx) may return more polylines (mm) that are clipped to the free
  // area like the grid. ctx = {free: [ring...] (mm), sheet, parts, gap}. A later "thinnest sections"
  // mode (medial axis / distance field of ctx.free) can plug in here.
  function gridLines(bb, spacing, angleDeg) { // integer-path lines, two families, anchored at bbox min corner
    const a = (angleDeg || 0) * Math.PI / 180, d = [Math.cos(a), Math.sin(a)], n = [-Math.sin(a), Math.cos(a)];
    const P0 = [bb.x0, bb.y0];
    const corners = [[bb.x0, bb.y0], [bb.x1, bb.y0], [bb.x1, bb.y1], [bb.x0, bb.y1]];
    const dot = (p, v) => (p[0] - P0[0]) * v[0] + (p[1] - P0[1]) * v[1];
    const fam = (dv, nv) => {
      const ts = corners.map((p) => dot(p, dv)), ss = corners.map((p) => dot(p, nv));
      const t0 = Math.min(...ts) - 1, t1 = Math.max(...ts) + 1, s0 = Math.min(...ss), s1 = Math.max(...ss);
      const out = [];
      for (let s = s0 + spacing; s < s1 - 1e-6; s += spacing) {
        const pt = (t) => ({ X: Math.round((P0[0] + dv[0] * t + nv[0] * s) * SCALE), Y: Math.round((P0[1] + dv[1] * t + nv[1] * s) * SCALE) });
        out.push([pt(t0), pt(t1)]);
      }
      return out;
    };
    return fam(d, n).concat(fam(n, d));
  }
  function groups(tree) { // PolyTree -> [[outer, ...holes]]
    const out = [];
    const walk = (node) => {
      for (const ch of node.Childs()) {
        if (ch.IsHole()) continue;
        const g = [ch.Contour()];
        for (const h of ch.Childs()) { g.push(h.Contour()); for (const isl of h.Childs()) walk({ Childs: () => [isl] }); }
        out.push(g);
      }
    };
    walk(tree);
    return out;
  }
  function regionGroups(subject, clip, sf, cf) {
    const c = new CL.Clipper();
    c.AddPaths(subject, CL.PolyType.ptSubject, true);
    if (clip && clip.length) c.AddPaths(clip, CL.PolyType.ptClip, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctDifference, tree, sf, cf);
    return groups(tree);
  }

  // ---- thinnest sections ----
  // Necks of the free area: for boundary samples p, the closest boundary point q on another obstacle (another ring,
  // or the same ring but far away along it) with pq leaving p inwards. Candidates are the narrowest samples per
  // stretch of boundary (and local minima); all of them are cut first, then cuts are removed again, longest first,
  // while the two pieces they separate together still fit within `target` (bounding box, mm).
  // free: integer region paths; fixed: integer open paths that already cut (the grid). Returns integer open paths.
  function thinCuts(free, fixed, o) {
    const maxW = o.maxW, target = o.target, minLen = o.minLen || 1;
    const rings = [];
    for (const path of free) {
      const pts = [];
      for (const q of path) { const x = q.X / SCALE, y = q.Y / SCALE, l = pts[pts.length - 1]; if (!l || l[0] !== x || l[1] !== y) pts.push([x, y]); }
      while (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
      if (pts.length < 3) continue;
      let a = 0;
      const cum = [0];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        a += p[0] * q[1] - q[0] * p[1];
        cum.push(cum[i] + Math.hypot(q[0] - p[0], q[1] - p[1]));
      }
      // inward normal = sg * left normal (outers and holes run in opposite directions)
      rings.push({ pts, cum, L: cum[pts.length], sg: CL.Clipper.Orientation(path) === a > 0 ? 1 : -1 });
    }
    if (!rings.length) return [];
    // boundary segments in a spatial grid (cell = maxW, so a disc of radius maxW touches at most 3 x 3 cells)
    let nSeg = 0;
    for (const r of rings) nSeg += r.pts.length;
    const SX0 = new Float64Array(nSeg), SY0 = new Float64Array(nSeg), SX1 = new Float64Array(nSeg), SY1 = new Float64Array(nSeg);
    const SR = new Int32Array(nSeg), SA = new Float64Array(nSeg);
    const cs = Math.max(1, maxW / 2), cells = new Map();
    const key = (ix, iy) => (ix + 1048576) * 2097152 + (iy + 1048576);
    let si = 0;
    rings.forEach((r, k) => {
      for (let i = 0; i < r.pts.length; i++, si++) {
        const p = r.pts[i], q = r.pts[(i + 1) % r.pts.length];
        SX0[si] = p[0]; SY0[si] = p[1]; SX1[si] = q[0]; SY1[si] = q[1]; SR[si] = k; SA[si] = r.cum[i];
        const ix0 = Math.floor(Math.min(p[0], q[0]) / cs), ix1 = Math.floor(Math.max(p[0], q[0]) / cs);
        const iy0 = Math.floor(Math.min(p[1], q[1]) / cs), iy1 = Math.floor(Math.max(p[1], q[1]) / cs);
        for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) {
          const kk = key(ix, iy);
          let c = cells.get(kk);
          if (!c) cells.set(kk, (c = []));
          c.push(si);
        }
      }
    });
    const stamp = new Int32Array(nSeg);
    let tick = 0;
    const near = (x0, y0, x1, y1, fn, again) => { // every segment in the cells covering a box, once (again: skip those of the last call too)
      if (!again) tick++;
      const ix0 = Math.floor(x0 / cs), ix1 = Math.floor(x1 / cs), iy0 = Math.floor(y0 / cs), iy1 = Math.floor(y1 / cs);
      for (let ix = ix0; ix <= ix1; ix++) for (let iy = iy0; iy <= iy1; iy++) {
        const c = cells.get(key(ix, iy));
        if (!c) continue;
        for (const s of c) { if (stamp[s] !== tick) { stamp[s] = tick; fn(s); } }
      }
    };

    // width at boundary samples
    let perim = 0;
    for (const r of rings) perim += r.L;
    const h = Math.max(maxW / 15, perim / 30000); // sample spacing (2 mm by default; coarser on huge layouts)
    const cands = [];
    rings.forEach((r, k) => {
      const n = Math.max(3, Math.ceil(r.L / h)), hk = r.L / n;
      const W = new Float64Array(n).fill(Infinity), P = new Array(n), Q = new Array(n);
      let seg = 0;
      for (let j = 0; j < n; j++) {
        const s = (j + 0.5) * hk;
        while (seg < r.pts.length - 1 && r.cum[seg + 1] < s) seg++;
        const a = r.pts[seg], b = r.pts[(seg + 1) % r.pts.length], sl = r.cum[seg + 1] - r.cum[seg];
        if (!(sl > 0)) continue;
        const tx = (b[0] - a[0]) / sl, ty = (b[1] - a[1]) / sl, u = s - r.cum[seg];
        const px = a[0] + tx * u, py = a[1] + ty * u, nx = -ty * r.sg, ny = tx * r.sg;
        let best = maxW, bx = 0, by = 0;
        const visit = (i) => {
          // quick reject on the segment's box
          const ox = Math.max(Math.min(SX0[i], SX1[i]) - px, px - Math.max(SX0[i], SX1[i]), 0), oy = Math.max(Math.min(SY0[i], SY1[i]) - py, py - Math.max(SY0[i], SY1[i]), 0);
          if (ox >= best || oy >= best) return;
          const dx = SX1[i] - SX0[i], dy = SY1[i] - SY0[i], l2 = dx * dx + dy * dy;
          let t = l2 > 0 ? ((px - SX0[i]) * dx + (py - SY0[i]) * dy) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const qx = SX0[i] + t * dx, qy = SY0[i] + t * dy, ex = qx - px, ey = qy - py;
          const d = Math.hypot(ex, ey);
          if (d >= best || d < 1e-6) return;
          if (ex * nx + ey * ny < 0.7 * d) return; // must leave p inwards (within ~45° of the normal)
          if (t > 1e-9 && t < 1 - 1e-9) { // and arrive at q from the free side
            const rs = rings[SR[i]].sg;
            if (-ex * (-dy) * rs - ey * dx * rs < 0) return;
          }
          if (SR[i] === k) { // same ring: only when it is far away along the boundary (not a corner of p's own side)
            let da = Math.abs(SA[i] + t * Math.sqrt(l2) - s);
            da = Math.min(da, r.L - da);
            if (da < 2 * d + 1) return;
          }
          best = d; bx = qx; by = qy;
        };
        // near first; the full radius only when nothing valid is that close
        const r1 = cs / 2;
        near(px - r1, py - r1, px + r1, py + r1, visit);
        if (best > r1) near(px - best, py - best, px + best, py + best, visit, true);
        if (best < maxW) { W[j] = best; P[j] = [px, py]; Q[j] = [bx, by]; }
      }
      const add = (j, isMin) => { if (W[j] >= minLen) cands.push({ p: P[j], q: Q[j], len: W[j], min: isMin }); };
      // the narrowest sample in every stretch of about target / 3 (keeps long thin strips cuttable) ...
      const nw = Math.max(1, Math.round(Math.max(10, target / 3) / hk));
      for (let s0 = 0; s0 < n; s0 += nw) {
        let bj = -1;
        for (let j = s0; j < Math.min(n, s0 + nw); j++) if (W[j] < Infinity && (bj < 0 || W[j] < W[bj])) bj = j;
        if (bj >= 0) add(bj, false);
      }
      // ... and every local minimum of the width (the necks)
      for (let j = 0; j < n; j++) {
        if (!(W[j] < Infinity)) continue;
        const m = Math.min(n >> 1, Math.ceil(Math.max(4, 2 * W[j]) / hk));
        let isMin = true;
        for (let i = 1; i <= m && isMin; i++) if (W[(j + i) % n] < W[j] - 1e-9 || W[(j - i + n) % n] < W[j] - 1e-9) isMin = false;
        if (isMin && (j === 0 || W[j - 1] !== W[j])) add(j, true); // first sample of a plateau
      }
    });
    if (!cands.length) return [];

    // keep candidates that stay inside the free area and do not cross or crowd each other (shortest first)
    const segDist = (ax, ay, bx, by, cx, cy, dx, dy) => {
      const cr = (ox, oy, px, py, qx, qy) => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
      const d1 = cr(cx, cy, dx, dy, ax, ay), d2 = cr(cx, cy, dx, dy, bx, by), d3 = cr(ax, ay, bx, by, cx, cy), d4 = cr(ax, ay, bx, by, dx, dy);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
      const ps = (px, py, sx, sy, ex, ey) => {
        const vx = ex - sx, vy = ey - sy, l = vx * vx + vy * vy;
        let t = l ? ((px - sx) * vx + (py - sy) * vy) / l : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        return Math.hypot(px - sx - t * vx, py - sy - t * vy);
      };
      return Math.min(ps(ax, ay, cx, cy, dx, dy), ps(bx, by, cx, cy, dx, dy), ps(cx, cy, ax, ay, bx, by), ps(dx, dy, ax, ay, bx, by));
    };
    cands.sort((a, b) => a.len - b.len || (b.min ? 1 : 0) - (a.min ? 1 : 0));
    const acc = [], accCells = new Map(), csA = Math.max(3, 1.5 * maxW); // cuts that cross or crowd each other have midpoints closer than this
    for (const c of cands) {
      const ux = (c.q[0] - c.p[0]) / c.len, uy = (c.q[1] - c.p[1]) / c.len, sh = Math.min(0.01, c.len / 10);
      const ax = c.p[0] + ux * sh, ay = c.p[1] + uy * sh, bx = c.q[0] - ux * sh, by = c.q[1] - uy * sh;
      const mx = (c.p[0] + c.q[0]) / 2, my = (c.p[1] + c.q[1]) / 2;
      let bad = false;
      const cix = Math.floor(mx / csA), ciy = Math.floor(my / csA);
      for (let ix = cix - 1; ix <= cix + 1 && !bad; ix++) for (let iy = ciy - 1; iy <= ciy + 1 && !bad; iy++) {
        for (const o2 of accCells.get(key(ix, iy)) || []) {
          if (Math.hypot(o2.mx - mx, o2.my - my) < Math.max(3, 0.75 * (o2.len + c.len)) ||
              segDist(c.p[0], c.p[1], c.q[0], c.q[1], o2.p[0], o2.p[1], o2.q[0], o2.q[1]) < 0.5) { bad = true; break; }
        }
      }
      if (bad) continue;
      near(Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by), (i) => {
        if (!bad && segDist(ax, ay, bx, by, SX0[i], SY0[i], SX1[i], SY1[i]) < 1e-4) bad = true;
      });
      if (bad) continue;
      Object.assign(c, { mx, my, ux, uy });
      acc.push(c);
      const kk = key(cix, ciy);
      if (!accCells.has(kk)) accCells.set(kk, []);
      accCells.get(kk).push(c);
    }
    if (!acc.length) return [];

    // cut everywhere, then remove cuts (longest first) while the pieces on both sides together stay within target
    const ip = (x, y) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) });
    const paths = acc.map((c) => [ip(c.p[0] - c.ux * 0.1, c.p[1] - c.uy * 0.1), ip(c.q[0] + c.ux * 0.1, c.q[1] + c.uy * 0.1)]);
    const pieces = regionGroups(free, thickLines(fixed.concat(paths), 15), NZ, NZ);
    const pbb = pieces.map((g) => bboxPaths([g[0]]));
    const locate = (x, y) => {
      const pt = { X: Math.round(x * SCALE), Y: Math.round(y * SCALE) };
      for (let i = 0; i < pieces.length; i++) {
        const b = pbb[i];
        if (pt.X < b.x0 || pt.X > b.x1 || pt.Y < b.y0 || pt.Y > b.y1) continue;
        const g = pieces[i];
        if (CL.Clipper.PointInPolygon(pt, g[0]) !== 1) continue;
        let inHole = false;
        for (let k = 1; k < g.length && !inHole; k++) if (CL.Clipper.PointInPolygon(pt, g[k]) !== 0) inHole = true;
        if (!inHole) return i;
      }
      return -1;
    };
    const side = (c, sgn) => {
      for (const f of [0.5, 0.3, 0.7]) {
        const x = c.p[0] + (c.q[0] - c.p[0]) * f, y = c.p[1] + (c.q[1] - c.p[1]) * f;
        for (const off of [0.1, 0.3]) { const i = locate(x - c.uy * off * sgn, y + c.ux * off * sgn); if (i >= 0) return i; }
      }
      return -1;
    };
    const par = pieces.map((_, i) => i), box = pbb.map((b) => Object.assign({}, b));
    const find = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const lim = target * SCALE;
    const order = acc.map((c, i) => i).sort((a, b) => acc[b].len - acc[a].len || (acc[a].min ? 1 : 0) - (acc[b].min ? 1 : 0));
    const keepCut = new Array(acc.length).fill(true), sides = [];
    for (const i of order) {
      const c = acc[i], a = side(c, 1), b = side(c, -1);
      sides[i] = [a, b];
      if (a < 0 || b < 0) continue;
      const ra = find(a), rb = find(b);
      if (ra === rb) { keepCut[i] = false; continue; }
      const A = box[ra], B = box[rb];
      const m = { x0: Math.min(A.x0, B.x0), y0: Math.min(A.y0, B.y0), x1: Math.max(A.x1, B.x1), y1: Math.max(A.y1, B.y1) };
      if (Math.max(m.x1 - m.x0, m.y1 - m.y0) <= lim) { par[rb] = ra; box[ra] = m; keepCut[i] = false; }
    }
    const out = [];
    acc.forEach((c, i) => {
      const s = sides[i];
      if (keepCut[i] && !(s[0] >= 0 && s[1] >= 0 && find(s[0]) === find(s[1]))) out.push(paths[i]);
    });
    return out;
  }

  // free area of a sheet for skeleton cuts (integer paths)
  function freeArea(sheetRings, parts, opts) {
    const sheet = sheetRings.map(toPath);
    const blk = grow(blockers(parts || []), Math.round(opts.gap * SCALE));
    const clipOut = blk.concat(opts.exclude ? union(opts.exclude.map(toPath)) : []);
    return { sheet, free: boolOp(sheet, clipOut, CL.ClipType.ctDifference, EO, NZ) };
  }

  // pieces the waste falls apart into when it is cut along `lines` (mm): [{rings, w, h}]
  function skeletonPieces(sheetRings, parts, lines, opts) {
    opts = Object.assign({ gap: 1, exclude: null }, opts);
    const { free } = freeArea(sheetRings, parts, opts);
    if (!free.length) return [];
    const gs = lines && lines.length ? regionGroups(free, thickLines(lines.map(toPath), 15), NZ, NZ) : groups(treeOf(free));
    return gs.map((g) => { const b = bboxPaths([g[0]]); return { rings: g.map(fromPath), w: (b.x1 - b.x0) / SCALE, h: (b.y1 - b.y0) / SCALE }; });
  }

  function skeleton(sheetRings, parts, opts) {
    opts = Object.assign({ grid: 0, angle: 0, maxPiece: 0, gap: 1, minLen: 1, exclude: null, extraLines: null, thin: false, thinTarget: 150, thinMaxWidth: 30 }, opts);
    const { sheet, free } = freeArea(sheetRings, parts, opts);
    if (!free.length) return [];
    const minLen = opts.minLen * SCALE;
    const keep = (paths) => paths.filter((p) => p.length >= 2 && pathLen(p) >= minLen);
    let result = [];
    const bb = bboxPaths(sheet);

    let lines = [];
    if (opts.grid > 0) lines = lines.concat(gridLines({ x0: bb.x0 / SCALE, y0: bb.y0 / SCALE, x1: bb.x1 / SCALE, y1: bb.y1 / SCALE }, opts.grid, opts.angle));
    if (typeof opts.extraLines === 'function') {
      const ex = opts.extraLines({ free: free.map(fromPath), sheet: sheetRings, parts, gap: opts.gap }) || [];
      lines = lines.concat(ex.map(toPath));
    }
    result = keep(openClip(lines, free));
    if (opts.thin) {
      const target = opts.maxPiece > 0 ? opts.maxPiece : opts.thinTarget > 0 ? opts.thinTarget : 150;
      const maxW = opts.thinMaxWidth > 0 ? opts.thinMaxWidth : 30;
      const tc = thinCuts(free, result, { maxW, target, minLen: opts.minLen });
      if (tc.length) result = result.concat(keep(openClip(tc, free)));
    }

    if (opts.maxPiece > 0) {
      const maxP = opts.maxPiece * SCALE, eps = 15;
      const cuts = [];
      // pieces = free area minus the cuts so far
      let pieces = result.length ? regionGroups(free, thickLines(result, eps), NZ, NZ) : groups(treeOf(free));
      const split = (grp, horizontal) => { // cut one piece into strips <= maxPiece along one direction
        const b = bboxPaths([grp[0]]);
        const size = horizontal ? b.y1 - b.y0 : b.x1 - b.x0;
        if (size <= maxP + 1) return [grp];
        const n = Math.ceil(size / maxP - 1e-9);
        const ls = [];
        for (let i = 1; i < n; i++) {
          const s = (horizontal ? b.y0 : b.x0) + (size * i) / n;
          ls.push(horizontal ? [{ X: b.x0 - 10, Y: Math.round(s) }, { X: b.x1 + 10, Y: Math.round(s) }]
            : [{ X: Math.round(s), Y: b.y0 - 10 }, { X: Math.round(s), Y: b.y1 + 10 }]);
        }
        const cl = keep(openClip(ls, grp));
        if (!cl.length) return [grp];
        for (const c of cl) cuts.push(c);
        return regionGroups(grp, thickLines(cl, eps), NZ, NZ);
      };
      let next = [];
      for (const g of pieces) for (const s of split(g, false)) next.push(s);
      for (const g of next) split(g, true);
      result = result.concat(cuts);
    }
    return result.map(fromPath);
  }
  function treeOf(paths) { // build a PolyTree for already-simple region paths
    const c = new CL.Clipper();
    c.AddPaths(paths, CL.PolyType.ptSubject, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctUnion, tree, NZ, NZ);
    return tree;
  }

  const api = { placedGeometry, remnant, skeleton, skeletonPieces };
  root.CutLines = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
