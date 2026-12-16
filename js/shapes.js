/* Turn raw contours from an importer into nestable parts.
 *  - open chains whose end points meet are joined into closed contours (typical for DXF lines/arcs)
 *  - every closed contour that is not inside another closed contour becomes a part
 *  - everything inside a part's outline belongs to that part: direct children are holes,
 *    deeper geometry and open lines (engraving, text outlines, ...) travel along with it */
(function (root) {
  'use strict';
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);

  function joinOpen(contours, tol) {
    const closed = [], open = [];
    const t2 = tol * tol;
    for (const c of contours) {
      if (c.pts.length < 2) continue;
      if (c.closed) { if (c.pts.length >= 3) closed.push(c); continue; }
      if (c.pts.length > 2 && Geo.dist2(c.pts[0], c.pts[c.pts.length - 1]) <= t2) {
        closed.push({ pts: c.pts.slice(0, -1), closed: true });
      } else open.push(c.pts.slice());
    }
    // spatial hash of open-chain end points
    const cell = Math.max(tol * 4, 1e-6);
    const key = (p) => Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell);
    const grid = new Map();
    const add = (i, end) => {
      const p = end ? open[i][open[i].length - 1] : open[i][0];
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      const k = cx + ',' + cy;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([i, end]);
    };
    open.forEach((_, i) => { add(i, false); add(i, true); });
    const used = new Uint8Array(open.length);
    const find = (p, self) => {
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      let best = null, bd = t2;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const l = grid.get((cx + dx) + ',' + (cy + dy));
        if (!l) continue;
        for (const [i, end] of l) {
          if (used[i] || i === self) continue;
          const q = end ? open[i][open[i].length - 1] : open[i][0];
          const d = Geo.dist2(p, q);
          if (d <= bd) { bd = d; best = [i, end]; }
        }
      }
      return best;
    };
    const stillOpen = [];
    for (let i = 0; i < open.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let chain = open[i].slice();
      // grow forward then backward
      for (let dir = 0; dir < 2; dir++) {
        for (;;) {
          const tail = chain[chain.length - 1];
          if (chain.length > 2 && Geo.dist2(tail, chain[0]) <= t2) break;
          const f = find(tail, -1);
          if (!f) break;
          used[f[0]] = 1;
          const seg = f[1] ? open[f[0]].slice().reverse() : open[f[0]];
          for (let k = 1; k < seg.length; k++) chain.push(seg[k]);
        }
        chain.reverse();
      }
      if (chain.length > 3 && Geo.dist2(chain[0], chain[chain.length - 1]) <= t2) {
        chain.pop();
        closed.push({ pts: chain, closed: true });
      } else stillOpen.push({ pts: chain, closed: false });
    }
    return { closed, open: stillOpen };
  }

  function dedupeRing(pts) {
    const out = [];
    for (const p of pts) {
      if (!out.length || Geo.dist2(out[out.length - 1], p) > 1e-12) out.push(p);
    }
    while (out.length > 2 && Geo.dist2(out[0], out[out.length - 1]) < 1e-12) out.pop();
    return out;
  }

  function samplePoints(pts) {
    const n = pts.length;
    return [pts[0], pts[Math.floor(n / 3)], pts[Math.floor((2 * n) / 3)]];
  }

  function inside(inner, outer) {
    let votes = 0;
    for (const p of samplePoints(inner.pts)) if (Geo.pointInPolygon(p, outer.pts)) votes++;
    return votes >= 2;
  }

  function buildParts(contours, opts) {
    opts = opts || {};
    const tol = opts.joinTolerance || 0.05;
    const j = joinOpen(contours, tol);
    const closed = j.closed.map((c) => ({ pts: dedupeRing(c.pts) })).filter((c) => c.pts.length >= 3);
    for (const c of closed) { c.area = Math.abs(Geo.area(c.pts)); c.bb = Geo.bbox(c.pts); }
    const minArea = opts.minArea || 1e-4;
    const cs = closed.filter((c) => c.area > minArea).sort((a, b) => b.area - a.area);
    // containment tree
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      c.children = [];
      c.parent = null;
      for (let k = i - 1; k >= 0; k--) { // smallest container first (sorted by area desc)
        const o = cs[k];
        if (o.area <= c.area) continue;
        if (c.bb.minX < o.bb.minX || c.bb.maxX > o.bb.maxX || c.bb.minY < o.bb.minY || c.bb.maxY > o.bb.maxY) continue;
        if (inside(c, o)) { c.parent = o; o.children.push(c); break; }
      }
    }
    const tops = cs.filter((c) => !c.parent);
    const parts = tops.map((t) => ({ outer: t.pts, holes: [], extras: [], bb: Object.assign({}, t.bb) }));
    const partOf = (c) => { let p = c; while (p.parent) p = p.parent; return p; };
    const idx = new Map(tops.map((t, i) => [t, i]));
    for (const c of cs) {
      if (!c.parent) continue;
      const part = parts[idx.get(partOf(c))];
      if (c.parent.parent === null) part.holes.push(c.pts); // direct child of the outline: a hole
      else part.extras.push({ pts: c.pts, closed: true }); // geometry inside a hole etc. stays with the part
    }
    let dropped = 0;
    for (const o of j.open) {
      // open geometry belongs to the smallest part outline containing its first point
      let host = -1, ha = Infinity;
      for (let i = 0; i < tops.length; i++) {
        const t = tops[i];
        const p = o.pts[0];
        if (p[0] < t.bb.minX || p[0] > t.bb.maxX || p[1] < t.bb.minY || p[1] > t.bb.maxY) continue;
        if (t.area < ha && Geo.pointInPolygon(p, t.pts)) { host = i; ha = t.area; }
      }
      if (host >= 0) parts[host].extras.push(o); else dropped++;
    }
    // normalise each part to its own origin
    for (const p of parts) {
      const bx = p.bb.minX, by = p.bb.minY;
      const sh = (pts) => pts.map((q) => [q[0] - bx, q[1] - by]);
      p.outer = sh(p.outer);
      p.holes = p.holes.map(sh);
      p.extras = p.extras.map((e) => ({ pts: sh(e.pts), closed: e.closed }));
      p.origin = [bx, by];
      p.w = p.bb.maxX - p.bb.minX; p.h = p.bb.maxY - p.bb.minY;
      p.area = Math.abs(Geo.area(p.outer)) - p.holes.reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
      delete p.bb;
    }
    return { parts, droppedOpen: dropped };
  }

  function signature(p) {
    const r = (v) => Math.round(v * 20) / 20;
    let per = 0;
    for (let i = 0; i < p.outer.length; i++) per += Math.sqrt(Geo.dist2(p.outer[i], p.outer[(i + 1) % p.outer.length]));
    return [r(p.area), r(per), r(p.w), r(p.h), p.holes.length, p.extras.length, p.outer.length].join('|');
  }

  // Merge identical parts into one entry with a quantity
  function mergeIdentical(parts) {
    const map = new Map();
    const out = [];
    for (const p of parts) {
      const s = signature(p);
      if (map.has(s)) map.get(s).qty++;
      else { p.qty = 1; map.set(s, p); out.push(p); }
    }
    return out;
  }

  root.Shapes = { buildParts, joinOpen, mergeIdentical };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Shapes;
})(typeof self !== 'undefined' ? self : globalThis);
