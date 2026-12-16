/* Nesting placement engine (runs inside web workers, also loadable in Node for tests).
 *
 * Approach (in the spirit of SVGnest / Deepnest, MIT, by Jack Qiao):
 *  - parts are inflated by half the part spacing, sheets deflated by (edge margin - spacing/2)
 *  - no-fit polygons (NFP) are computed as Minkowski regions with Clipper and cached
 *    (convex/convex pairs use a fast convex-hull shortcut)
 *  - every part is put on the vertex of the feasible region (inner-fit polygon minus the union
 *    of NFPs of already placed parts) that minimises a "gravity" or "bounding box" score
 *  - the order and rotations of parts come from a genetic algorithm that runs on the UI thread
 *
 * Holes of placed parts are real holes in their NFP, so small parts can be nested inside the
 * cut-outs of bigger parts ("part in part").
 */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);

  const SCALE = 1000;   // 1 unit = 1 micron
  const EPS = 4;        // tolerance (microns) so exact fits survive integer rounding

  function toPath(pts) { return pts.map((p) => ({ X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) })); }
  function pathArea(p) { return CL.Clipper.Area(p); }
  function translatePath(p, dx, dy) { const o = new Array(p.length); for (let i = 0; i < p.length; i++) o[i] = { X: p[i].X + dx, Y: p[i].Y + dy }; return o; }
  function pathsBBox(paths) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of paths) for (const q of p) {
      if (q.X < minX) minX = q.X; if (q.Y < minY) minY = q.Y;
      if (q.X > maxX) maxX = q.X; if (q.Y > maxY) maxY = q.Y;
    }
    return { minX, minY, maxX, maxY };
  }
  function orient(paths) { // first path = outer positive, rest holes negative (expects outer first)
    return paths.map((p, i) => {
      const pos = CL.Clipper.Orientation(p);
      return (i === 0) === pos ? p : p.slice().reverse();
    });
  }
  function clip(subj, clipPaths, type, fill) {
    const c = new CL.Clipper();
    c.AddPaths(subj, CL.PolyType.ptSubject, true);
    if (clipPaths && clipPaths.length) c.AddPaths(clipPaths, CL.PolyType.ptClip, true);
    const out = new CL.Paths();
    const f = fill === undefined ? CL.PolyFillType.pftNonZero : fill;
    c.Execute(type, out, f, f);
    return out;
  }
  function offsetPaths(paths, delta) {
    if (!delta) return paths;
    const co = new CL.ClipperOffset(2, 0.25 * SCALE / 10);
    co.AddPaths(paths, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon);
    const out = new CL.PolyTree();
    co.Execute(out, delta);
    return CL.Clipper.PolyTreeToPaths(out);
  }
  // drop numerical needles (mean thickness under ~1 micron) that Clipper leaves after differences
  function thick(p) {
    if (p.length < 3) return false;
    let per = 0;
    for (let i = 0, n = p.length, j = n - 1; i < n; j = i++) per += Math.hypot(p[i].X - p[j].X, p[i].Y - p[j].Y);
    return per > 0 && (2 * Math.abs(pathArea(p))) / per >= 1;
  }
  function solidArea(paths) { let a = 0; for (const p of paths) a += pathArea(p); return a; }

  // Group a set of oriented Paths into "outer with holes" polygons
  function polyTreeOf(paths) {
    const c = new CL.Clipper();
    c.AddPaths(paths, CL.PolyType.ptSubject, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctUnion, tree, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    const out = [];
    const walk = (node) => {
      for (const ch of node.Childs()) {
        if (!ch.IsHole()) {
          const rings = [ch.Contour()];
          for (const h of ch.Childs()) { rings.push(h.Contour()); walk(h); }
          out.push(orient(rings));
        }
      }
    };
    walk(tree);
    return out;
  }

  function create(data) {
    const cfg = Object.assign({ spacing: 0, margin: 0, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity' }, data.cfg || {});
    const types = data.types;     // [{rings:[[ [x,y] ]], area}]
    const sheets = data.sheets;   // [{rings, area}]
    const prepCache = new Map();
    const nfpCache = new Map();
    const ifpCache = new Map();
    const sheetPrepCache = new Map();
    const stats = { nfp: 0, nfpHits: 0 };
    const angles = [];
    const nRot = Math.max(1, cfg.rotations | 0);
    for (let i = 0; i < nRot; i++) angles.push((360 / nRot) * i);

    function simplifyRings(rings) {
      let changed = false;
      const out = rings.map((r) => { const s = Geo.simplifyRing(r, cfg.tolerance); if (s.length !== r.length) changed = true; return s; });
      return { rings: out, changed };
    }

    // Prepared (offset + rotated) part polygon in integer coords
    function prep(t, r) {
      const key = t * 64 + r;
      let p = prepCache.get(key);
      if (p) return p;
      const type = types[t];
      let base = type._base;
      if (!base) {
        const s = simplifyRings(type.rings);
        const paths = orient(s.rings.map(toPath));
        let delta = (cfg.spacing / 2 + (s.changed ? cfg.tolerance : 0)) * SCALE;
        let off = delta ? offsetPaths(paths, delta) : paths;
        let polys = polyTreeOf(off);
        // keep the biggest outer (offsetting never splits an outer, but be defensive)
        polys.sort((a, b) => pathArea(b[0]) - pathArea(a[0]));
        let rings = polys[0] || paths;
        if (!cfg.partInPart || !cfg.trueShape) rings = [rings[0]];
        base = type._base = rings;
      }
      const ang = angles[r] * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang);
      let rings = base.map((ring) => ring.map((q) => ({ X: Math.round(q.X * c - q.Y * s), Y: Math.round(q.X * s + q.Y * c) })));
      if (!cfg.trueShape) {
        const b = pathsBBox(rings);
        rings = [[{ X: b.minX, Y: b.minY }, { X: b.maxX, Y: b.minY }, { X: b.maxX, Y: b.maxY }, { X: b.minX, Y: b.maxY }]];
        rings = orient(rings);
      }
      const bb = pathsBBox(rings);
      p = { t, r, angle: angles[r], rings, bb, area: solidArea(rings), convex: rings.length === 1 && Geo.isConvex(rings[0].map((q) => [q.X, q.Y])) };
      prepCache.set(key, p);
      return p;
    }

    function prepSheet(si) {
      let s = sheetPrepCache.get(si);
      if (s) return s;
      const sh = sheets[si];
      const simp = simplifyRings(sh.rings);
      const paths = orient(simp.rings.map(toPath));
      const delta = (cfg.spacing / 2 - cfg.margin - (simp.changed ? cfg.tolerance : 0)) * SCALE;
      const off = delta ? offsetPaths(paths, delta) : paths;
      const polys = polyTreeOf(off);
      const rings = [].concat(...polys);
      const bb = pathsBBox(rings.length ? rings : paths);
      const isRect = polys.length === 1 && polys[0].length === 1 && polys[0][0].length === 4 &&
        Math.abs(pathArea(polys[0][0]) - (bb.maxX - bb.minX) * (bb.maxY - bb.minY)) < 1;
      s = { polys, rings, bb, isRect, area: sh.area * SCALE * SCALE, w: (sh.bbW || 1) * SCALE, h: (sh.bbH || 1) * SCALE };
      sheetPrepCache.set(si, s);
      return s;
    }

    // Half-plane erosion: translations t with convex ring B + t inside convex ring R
    function erodeConvex(R, B) {
      const pos = CL.Clipper.Orientation(R);
      let poly = null;
      const bb = pathsBBox([R]);
      const pad = (bb.maxX - bb.minX + bb.maxY - bb.minY) * 4 + 1e6;
      poly = [[bb.minX - pad, bb.minY - pad], [bb.maxX + pad, bb.minY - pad], [bb.maxX + pad, bb.maxY + pad], [bb.minX - pad, bb.maxY + pad]];
      const n = R.length;
      for (let i = 0; i < n && poly.length; i++) {
        const p = pos ? R[i] : R[(n - i) % n], q = pos ? R[(i + 1) % n] : R[(2 * n - i - 1) % n];
        const ex = q.X - p.X, ey = q.Y - p.Y;
        let best = Infinity, bx = 0, by = 0;
        for (const b of B) { const c = ex * b.Y - ey * b.X; if (c < best) { best = c; bx = b.X; by = b.Y; } }
        const ox = p.X - bx, oy = p.Y - by; // line through o, direction e; keep left side
        const side = (v) => ex * (v[1] - oy) - ey * (v[0] - ox);
        const out = [];
        for (let k = 0; k < poly.length; k++) {
          const a = poly[k], c = poly[(k + 1) % poly.length];
          const sa = side(a), sc = side(c);
          if (sa >= 0) out.push(a);
          if ((sa >= 0) !== (sc >= 0)) { const t = sa / (sa - sc); out.push([a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t]); }
        }
        poly = out;
      }
      if (poly.length < 3) return [];
      const path = poly.map((v) => ({ X: Math.round(v[0]), Y: Math.round(v[1]) }));
      if (!CL.Clipper.Orientation(path)) path.reverse();
      return Math.abs(pathArea(path)) > 0 ? [path] : [[...path]];
    }

    // translations t with ring B + t inside the region bounded by ring R (any shapes)
    function innerFit(R, B, Rconvex, Bconvex) {
      const rb = pathsBBox([R]), bb = pathsBBox([B]);
      if (rb.maxX - rb.minX < bb.maxX - bb.minX || rb.maxY - rb.minY < bb.maxY - bb.minY) return [];
      if (Rconvex && Bconvex) return erodeConvex(R, B);
      const band = new CL.Paths();
      const c = new CL.Clipper();
      c.AddPaths(CL.Clipper.Minkowski(B, R, false, true), CL.PolyType.ptSubject, true);
      c.Execute(CL.ClipType.ctUnion, band, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      const b0 = B[0];
      let Rp = R; if (!CL.Clipper.Orientation(Rp)) Rp = Rp.slice().reverse();
      return clip([translatePath(Rp, -b0.X, -b0.Y)], band, CL.ClipType.ctDifference);
    }

    function ringConvex(r) { if (r._cvx === undefined) r._cvx = Geo.isConvex(r.map((q) => [q.X, q.Y])); return r._cvx; }

    // Region of translations of B (in A's frame) where B overlaps A:
    // filled outline NFP minus "B sits in a hole of A" minus "A sits in a hole of B"
    function nfp(A, B) {
      const key = A.t + ':' + A.r + ':' + B.t + ':' + B.r;
      let res = nfpCache.get(key);
      if (res) { stats.nfpHits++; return res; }
      stats.nfp++;
      const Ao = A.rings[0], Bo = B.rings[0];
      if (ringConvex(Ao) && ringConvex(Bo)) {
        const pts = [];
        for (const a of Ao) for (const b of Bo) pts.push([a.X - b.X, a.Y - b.Y]);
        let hull = Geo.convexHull(pts).map((q) => ({ X: q[0], Y: q[1] }));
        if (!CL.Clipper.Orientation(hull)) hull.reverse();
        res = [hull];
      } else {
        const c = new CL.Clipper();
        c.AddPaths(CL.Clipper.Minkowski(Bo, Ao, false, true), CL.PolyType.ptSubject, true);
        const b0 = Bo[0], a0 = Ao[0];
        c.AddPath(translatePath(Ao, -b0.X, -b0.Y), CL.PolyType.ptSubject, true);
        c.AddPath(Bo.map((q) => ({ X: a0.X - q.X, Y: a0.Y - q.Y })), CL.PolyType.ptSubject, true);
        res = new CL.Paths();
        c.Execute(CL.ClipType.ctUnion, res, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      }
      const free = [];
      for (let i = 1; i < A.rings.length; i++) {
        for (const p of innerFit(A.rings[i], Bo, ringConvex(A.rings[i]), ringConvex(Bo))) free.push(p);
      }
      for (let i = 1; i < B.rings.length; i++) {
        for (const p of innerFit(B.rings[i], Ao, ringConvex(B.rings[i]), ringConvex(Ao))) free.push(p.map((q) => ({ X: -q.X, Y: -q.Y })));
      }
      if (free.length) res = clip(res, free.map((p) => (CL.Clipper.Orientation(p) ? p : p.slice().reverse())), CL.ClipType.ctDifference);
      // shrink a hair so exact (touching) fits are not lost to rounding
      res = offsetPaths(res, -EPS);
      res = res.filter((p) => p.length > 2);
      res.bb = pathsBBox(res);
      nfpCache.set(key, res);
      return res;
    }

    // Region of translations of B where B fits inside the sheet
    function ifp(si, B) {
      const key = si + ':' + B.t + ':' + B.r;
      let res = ifpCache.get(key);
      if (res) return res;
      const S = prepSheet(si);
      if (!S.rings.length) res = [];
      else if (S.isRect) {
        const x0 = S.bb.minX - B.bb.minX - EPS, x1 = S.bb.maxX - B.bb.maxX + EPS;
        const y0 = S.bb.minY - B.bb.minY - EPS, y1 = S.bb.maxY - B.bb.maxY + EPS;
        res = (x1 <= x0 || y1 <= y0) ? [] : [[{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }]];
      } else {
        const b0 = B.rings[0][0];
        const c = new CL.Clipper();
        for (const rs of S.rings) for (const rb of B.rings) c.AddPaths(CL.Clipper.Minkowski(rb, rs, false, true), CL.PolyType.ptSubject, true);
        for (const rs of S.rings) {
          if (!CL.Clipper.Orientation(rs)) { // sheet hole fully swallowed by B
            const h0 = rs[0];
            c.AddPaths(B.rings.map((r) => r.map((q) => ({ X: h0.X - q.X, Y: h0.Y - q.Y }))), CL.PolyType.ptSubject, true);
          }
        }
        const band = new CL.Paths();
        c.Execute(CL.ClipType.ctUnion, band, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
        const solid = S.rings.map((r) => translatePath(r, -b0.X, -b0.Y));
        res = clip(solid, band, CL.ClipType.ctDifference).filter(thick);
      }
      res.bb = pathsBBox(res);
      ifpCache.set(key, res);
      return res;
    }

    function bbOverlap(a, b) { return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY; }

    function score(S, bb, B, x, y) {
      const minX = Math.min(bb.minX, B.bb.minX + x), minY = Math.min(bb.minY, B.bb.minY + y);
      const maxX = Math.max(bb.maxX, B.bb.maxX + x), maxY = Math.max(bb.maxY, B.bb.maxY + y);
      const w = maxX - minX, h = maxY - minY;
      const sw = S.bb.maxX - S.bb.minX || 1, sh = S.bb.maxY - S.bb.minY || 1;
      if (cfg.placement === 'box') return (w * h) / (sw * sh) + (x / sw) * 1e-3 + (y / sh) * 1e-4;
      if (cfg.placement === 'gravity-y') return (h * 2) / sh + w / sw + (y / sh) * 1e-3;
      return (w * 2) / sw + h / sh + (x / sw) * 1e-3 + (y / sh) * 1e-5;
    }

    /* Try to put part instance (type t, preferred rotation r) on sheet state ss.
     * Returns placement or null. */
    function placeOne(ss, t, r, rotFallback, forceAll) {
      const tries = [r];
      const all = cfg.allRotations || forceAll;
      if (rotFallback || all) for (let k = 1; k < nRot; k++) tries.push((r + k) % nRot);
      let best = null;
      for (const rr of tries) {
        const B = prep(t, rr);
        if (B.area > ss.free + EPS) return best;
        const inner = ifp(ss.si, B);
        if (!inner.length) continue; // does not fit the sheet at this rotation
        let feasible = inner;
        if (ss.placed.length) {
          const key = t * 64 + rr;
          let cache = ss.unions.get(key);
          if (!cache) { cache = { n: 0, paths: [] }; ss.unions.set(key, cache); }
          if (cache.n < ss.placed.length) {
            const add = [];
            for (let i = cache.n; i < ss.placed.length; i++) {
              const P = ss.placed[i];
              const n = nfp(P.prep, B);
              const nb = { minX: n.bb.minX + P.x, minY: n.bb.minY + P.y, maxX: n.bb.maxX + P.x, maxY: n.bb.maxY + P.y };
              if (!bbOverlap(nb, inner.bb)) continue;
              for (const p of n) add.push(translatePath(p, P.x, P.y));
            }
            if (add.length) cache.paths = cache.paths.length ? clip(cache.paths, add, CL.ClipType.ctUnion) : clip(add, null, CL.ClipType.ctUnion);
            cache.n = ss.placed.length;
          }
          if (cache.paths.length) feasible = clip(inner, cache.paths, CL.ClipType.ctDifference);
        }
        if (ss.limit !== undefined) { // compaction: the part must end before ss.limit along the gravity axis
          const big = 1e12;
          const box = ss.axisY
            ? [{ X: -big, Y: -big }, { X: big, Y: -big }, { X: big, Y: ss.limit - B.bb.maxY }, { X: -big, Y: ss.limit - B.bb.maxY }]
            : [{ X: -big, Y: -big }, { X: ss.limit - B.bb.maxX, Y: -big }, { X: ss.limit - B.bb.maxX, Y: big }, { X: -big, Y: big }];
          if ((ss.axisY ? box[2].Y : box[1].X) <= -big) { if (!all) break; continue; }
          feasible = clip(feasible, [box], CL.ClipType.ctIntersection);
        }
        let cand = null;
        for (const p of feasible) {
          if (!thick(p)) continue;
          for (const q of p) {
            const s = score(ss.S, ss.bb, B, q.X, q.Y);
            if (!cand || s < cand.s) cand = { s, x: q.X, y: q.Y, B };
          }
        }
        if (cand) {
          if (!best || cand.s < best.s - 1e-9) best = cand;
          if (!all) break; // preferred rotation worked: keep it (fallbacks only when the sheet is too small)
        } else if (!all) break; // fits the sheet but blocked by other parts: no rotation fallback
      }
      return best;
    }

    function newSheet(si) {
      const S = prepSheet(si);
      return { si, S, placed: [], unions: new Map(), free: solidArea(S.rings), bb: { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity } };
    }
    function addPlaced(ss, id, t, B, x, y) {
      ss.placed.push({ id, t, r: B.r, x, y, prep: B });
      ss.free -= B.area;
      const b = ss.bb;
      b.minX = Math.min(b.minX, B.bb.minX + x); b.minY = Math.min(b.minY, B.bb.minY + y);
      b.maxX = Math.max(b.maxX, B.bb.maxX + x); b.maxY = Math.max(b.maxY, B.bb.maxY + y);
    }
    function rebuild(si, placed) { // fresh sheet state holding the given placements
      const ss = newSheet(si);
      for (const p of placed) addPlaced(ss, p.id, p.t, p.prep, p.x, p.y);
      return ss;
    }

    /* Evaluate one individual. order: [{id, t, r}] ; returns layout + fitness */
    function evaluate(order, sheetQueue, onPartial) {
      let remaining = order.slice();
      const states = [];
      let lastPartial = 0;
      for (const si of sheetQueue) {
        if (!remaining.length) break;
        const ss = newSheet(si);
        const left = [];
        for (let k = 0; k < remaining.length; k++) {
          const it = remaining[k];
          const pl = placeOne(ss, it.t, it.r, true);
          if (!pl) { left.push(it); continue; }
          addPlaced(ss, it.id, it.t, pl.B, pl.x, pl.y);
          if (onPartial) {
            const now = Date.now();
            if (now - lastPartial > 120) { lastPartial = now; onPartial({ sheets: states.concat([ss]).map(sheetResult), partial: true }); }
          }
        }
        remaining = left;
        if (ss.placed.length) states.push(ss);
      }
      return finish(states, remaining, sheetQueue);
    }

    // fitness: sheet area used + compactness on each sheet + heavy penalty for unplaced parts
    function finish(states, remaining, sheetQueue) {
      const result = { sheets: states.map(sheetResult), unplaced: remaining.map((it) => it.id), unplacedItems: remaining.map((it) => ({ id: it.id, t: it.t, r: it.r })) };
      let maxSheetArea = 0;
      for (const si of sheetQueue) maxSheetArea = Math.max(maxSheetArea, prepSheet(si).area);
      let fit = 0;
      for (const ss of states) {
        const S = ss.S;
        const sw = S.bb.maxX - S.bb.minX || 1, sh = S.bb.maxY - S.bb.minY || 1;
        const w = (ss.bb.maxX - S.bb.minX) / sw, h = (ss.bb.maxY - S.bb.minY) / sh;
        const compact = cfg.placement === 'box' ? w * h : cfg.placement === 'gravity-y' ? h * 0.8 + w * 0.2 : w * 0.8 + h * 0.2;
        fit += S.area * (1 + 0.5 * compact);
      }
      fit += remaining.length * 3 * (maxSheetArea || 1);
      result.fitness = fit / (SCALE * SCALE);
      return result;
    }

    /* Ruin-and-recreate compaction (local search on positions, after the GA found a good order).
     * 1. move parts off the last sheet into gaps on earlier sheets (and place leftovers anywhere)
     * 2. repeatedly cut the used length of the last sheet: remove the parts beyond a shorter limit
     *    plus a few random neighbours, and re-insert them (every rotation, exact NFP positions).
     *    Accept when everything fits, otherwise shrink the step. */
    function compact(layout, sheetQueue, budgetMs, onImprove) {
      const t0 = Date.now();
      const axisY = cfg.placement === 'gravity-y';
      const states = layout.sheets.map((s) => rebuild(s.si, s.placements.map((p) => ({ id: p.id, t: p.t, prep: prep(p.t, p.r), x: p.xi, y: p.yi }))));
      let remaining = (layout.unplacedItems || []).slice();
      const used = new Map();
      for (const si of sheetQueue) used.set(si, (used.get(si) || 0) + 1);
      for (const ss of states) used.set(ss.si, used.get(ss.si) - 1);
      // leftovers: try every open sheet, then fresh sheets still available
      if (remaining.length) {
        const left = [];
        for (const it of remaining) {
          let done = false;
          for (const ss of states) {
            const pl = placeOne(ss, it.t, it.r, true, true);
            if (pl) { addPlaced(ss, it.id, it.t, pl.B, pl.x, pl.y); done = true; break; }
          }
          if (!done) left.push(it);
        }
        remaining = left;
      }
      // 1. empty the last sheet into earlier ones
      if (states.length > 1) {
        let last = states[states.length - 1];
        const moving = last.placed.slice().sort((a, b) => b.prep.area - a.prep.area);
        let changed = false;
        for (const p of moving) {
          if (Date.now() - t0 > budgetMs * 0.4) break;
          for (let k = 0; k < states.length - 1; k++) {
            const pl = placeOne(states[k], p.t, p.r, true, true);
            if (pl) {
              addPlaced(states[k], p.id, p.t, pl.B, pl.x, pl.y);
              last.placed = last.placed.filter((q) => q !== p);
              changed = true;
              break;
            }
          }
        }
        if (changed) {
          if (!last.placed.length) states.pop(); else states[states.length - 1] = rebuild(last.si, last.placed);
          if (onImprove) onImprove(finish(states, remaining, sheetQueue));
        }
      }
      // 2. squeeze the last sheet
      const ext = (p) => (axisY ? p.y + p.prep.bb.maxY : p.x + p.prep.bb.maxX);
      let li = states.length - 1;
      if (li < 0) return finish(states, remaining, sheetQueue);
      let cur = states[li];
      const S = cur.S;
      const span = axisY ? S.bb.maxY - S.bb.minY : S.bb.maxX - S.bb.minX;
      let L = Math.max(...cur.placed.map(ext));
      let step = Math.max(0.5 * SCALE, 0.04 * (L - (axisY ? S.bb.minY : S.bb.minX)));
      let fails = 0, attempts = 0;
      while (Date.now() - t0 < budgetMs && step >= 0.2 * SCALE && cur.placed.length > 1) {
        attempts++;
        const target = L - step;
        const byExt = cur.placed.slice().sort((a, b) => ext(b) - ext(a));
        const out = new Set(byExt.filter((p) => ext(p) > target));
        // ruin: a few extra random parts near the frontier to make room
        const extra = 1 + Math.floor(Math.random() * 3);
        const pool = byExt.filter((p) => !out.has(p) && ext(p) > target - span * 0.35);
        for (let k = 0; k < extra && pool.length; k++) out.add(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
        if (out.size >= cur.placed.length) { step /= 2; continue; }
        const trial = rebuild(cur.si, cur.placed.filter((p) => !out.has(p)));
        trial.limit = target; trial.axisY = axisY;
        const order = [...out].sort((a, b) => b.prep.area - a.prep.area);
        for (let k = 0; k + 1 < order.length; k++) if (Math.random() < 0.25) { const tmp = order[k]; order[k] = order[k + 1]; order[k + 1] = tmp; }
        let ok = true;
        for (const p of order) {
          const pl = placeOne(trial, p.t, p.r, true, true);
          if (!pl) { ok = false; break; }
          addPlaced(trial, p.id, p.t, pl.B, pl.x, pl.y);
          if (Date.now() - t0 > budgetMs * 1.5) { ok = false; break; }
        }
        if (ok) {
          delete trial.limit;
          cur = rebuild(trial.si, trial.placed); // fresh unions without the limit
          states[li] = cur;
          L = Math.max(...cur.placed.map(ext));
          fails = 0;
          if (onImprove) onImprove(finish(states, remaining, sheetQueue));
        } else if (++fails >= 12) { step /= 2; fails = 0; }
      }
      const res = finish(states, remaining, sheetQueue);
      res.compacted = true;
      res.attempts = attempts;
      return res;
    }

    function sheetResult(ss) {
      return {
        si: ss.si,
        bb: Object.assign({}, ss.bb),
        bbMM: { minX: ss.bb.minX / SCALE, minY: ss.bb.minY / SCALE, maxX: ss.bb.maxX / SCALE, maxY: ss.bb.maxY / SCALE },
        placements: ss.placed.map((p) => ({ id: p.id, t: p.t, angle: angles[p.r], r: p.r, x: p.x / SCALE, y: p.y / SCALE, xi: p.x, yi: p.y })),
      };
    }

    return { evaluate, compact, prep, nfp, ifp, prepSheet, stats, angles, cfg };
  }

  const NestCore = { create, SCALE };
  root.NestCore = NestCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = NestCore;
})(typeof self !== 'undefined' ? self : globalThis);
