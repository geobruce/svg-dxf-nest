/* Fast Minkowski sums of simple polygons for no-fit / inner-fit polygons.
 *
 * Clipper's Minkowski() unions one quad per (edge, edge) pair: n*m heavily overlapping quads,
 * which takes seconds for two 150-point curvy parts (puzzle pieces). Instead:
 *  - the second polygon is split into a few convex pieces (ear clipping + Hertel-Mehlhorn merge)
 *  - the sum of any simple polygon A with a convex K is the region of positive winding of their
 *    convolution cycle (A's edges shifted by K's support vertex, joined by arcs of K), which has
 *    only about n + m vertices
 *  - the sum with the whole polygon is the union over the pieces.
 * Integer Clipper coordinates in and out ({X, Y}); sums of integers stay exact. */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);

  const cross = (o, a, b) => (a.X - o.X) * (b.Y - o.Y) - (a.Y - o.Y) * (b.X - o.X);

  function clean(ring) {
    let r = CL.Clipper.CleanPolygon(ring, 1.5);
    if (r.length < 3) return null;
    if (!CL.Clipper.Orientation(r)) r = r.slice().reverse();
    return r;
  }

  // ---- convex decomposition ----
  function inTri(p, a, b, c) { // inclusive
    return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  }

  function triangulate(P) { // P: CCW ring; returns triangles as index triples, or null
    const n = P.length;
    const idx = []; for (let i = 0; i < n; i++) idx.push(i);
    const tris = [];
    let guard = 0;
    while (idx.length > 3 && guard++ < n * n) {
      let clipped = false;
      for (let k = 0; k < idx.length; k++) {
        const ia = idx[(k + idx.length - 1) % idx.length], ib = idx[k], ic = idx[(k + 1) % idx.length];
        const a = P[ia], b = P[ib], c = P[ic];
        const cr = cross(a, b, c);
        if (cr < 0) continue; // reflex
        if (cr === 0) { idx.splice(k, 1); clipped = true; break; } // collinear: drop the vertex
        let ear = true;
        for (const j of idx) {
          if (j === ia || j === ib || j === ic) continue;
          const q = P[j];
          if ((q.X === a.X && q.Y === a.Y) || (q.X === b.X && q.Y === b.Y) || (q.X === c.X && q.Y === c.Y)) continue;
          if (inTri(q, a, b, c)) { ear = false; break; }
        }
        if (!ear) continue;
        tris.push([ia, ib, ic]);
        idx.splice(k, 1);
        clipped = true;
        break;
      }
      if (!clipped) return null;
    }
    if (idx.length === 3 && cross(P[idx[0]], P[idx[1]], P[idx[2]]) > 0) tris.push(idx.slice());
    return tris;
  }

  // Hertel-Mehlhorn: drop diagonals whose removal keeps both sides convex
  function convexParts(P) {
    const tris = triangulate(P);
    if (!tris) return null;
    let pieces = tris.map((t) => t.slice());
    let changed = true;
    while (changed) {
      changed = false;
      const owner = new Map(); // "a,b" directed edge -> piece index
      pieces.forEach((pc, pi) => { for (let i = 0; i < pc.length; i++) owner.set(pc[i] + ',' + pc[(i + 1) % pc.length], pi); });
      const dead = new Set();
      for (let pi = 0; pi < pieces.length; pi++) {
        if (dead.has(pi)) continue;
        const pc = pieces[pi];
        for (let i = 0; i < pc.length; i++) {
          const a = pc[i], b = pc[(i + 1) % pc.length];
          const qi = owner.get(b + ',' + a);
          if (qi === undefined || qi === pi || dead.has(qi)) continue;
          const qc = pieces[qi];
          // merged ring: pc from b around to a, then qc from a around to b (shared edge removed)
          const ra = []; for (let k = 0; k < pc.length; k++) ra.push(pc[(i + 1 + k) % pc.length]); // b ... a
          const j = qc.indexOf(a);
          const rb = []; for (let k = 0; k < qc.length - 2; k++) rb.push(qc[(j + 1 + k) % qc.length]); // after a ... before b
          const merged = ra.concat(rb);
          // convex at a and b?
          const m = merged.length;
          const at = (v) => { const p = merged.indexOf(v); return cross(P[merged[(p + m - 1) % m]], P[v], P[merged[(p + 1) % m]]) >= 0; };
          if (!at(a) || !at(b)) continue;
          pieces[pi] = merged;
          dead.add(qi);
          changed = true;
          break;
        }
        if (changed) break;
      }
      if (changed) pieces = pieces.filter((_, k) => !dead.has(k));
    }
    return pieces.map((pc) => pc.map((i) => P[i]));
  }

  function reflexCount(P) {
    let r = 0;
    for (let i = 0, n = P.length; i < n; i++) if (cross(P[(i + n - 1) % n], P[i], P[(i + 1) % n]) < 0) r++;
    return r;
  }

  // ---- convolution of a simple CCW ring A with a convex CCW ring K ----
  function convolveConvex(A, K) {
    const n = A.length, m = K.length;
    const sup = new Int32Array(n); // support vertex of K for edge j of A (outward normal)
    for (let j = 0; j < n; j++) {
      const a = A[j], b = A[(j + 1) % n];
      const nx = b.Y - a.Y, ny = -(b.X - a.X);
      let best = -Infinity, bi = 0;
      for (let k = 0; k < m; k++) { const d = K[k].X * nx + K[k].Y * ny; if (d > best) { best = d; bi = k; } }
      sup[j] = bi;
    }
    const out = [];
    for (let j = 0; j < n; j++) {
      const a = A[j], b = A[(j + 1) % n], s = K[sup[j]];
      out.push({ X: a.X + s.X, Y: a.Y + s.Y }, { X: b.X + s.X, Y: b.Y + s.Y });
      // walk K at vertex b from sup[j] to sup[j+1]: forward on a left turn, backward on a right turn
      const c = A[(j + 2) % n], t = sup[(j + 1) % n];
      const turn = cross(a, b, c);
      let k = sup[j];
      if (k === t || turn === 0) continue;
      const step = turn > 0 ? 1 : m - 1;
      for (let g = 0; g < m && k !== t; g++) {
        k = (k + step) % m;
        out.push({ X: b.X + K[k].X, Y: b.Y + K[k].Y });
      }
    }
    return out;
  }

  function positive(paths) {
    const c = new CL.Clipper();
    c.AddPaths(paths, CL.PolyType.ptSubject, true);
    const out = new CL.Paths();
    c.Execute(CL.ClipType.ctUnion, out, CL.PolyFillType.pftPositive, CL.PolyFillType.pftPositive);
    return out;
  }

  /* A (+) B for simple rings, or (if A is a list of rings: outer CCW + holes CW) a polygon with
   * holes plus B. Returns Paths (outer positive, holes negative), or null if B can't be split. */
  function sum(A, B, piecesB) {
    const rings = Array.isArray(A[0]) ? A : [A];
    const parts = piecesB || convexParts(B);
    if (!parts) return null;
    const acc = [];
    for (const K of parts) {
      const cyc = rings.map((r) => convolveConvex(r, K));
      for (const p of positive(cyc)) acc.push(p);
    }
    if (parts.length === 1) return acc;
    const c = new CL.Clipper();
    c.AddPaths(acc, CL.PolyType.ptSubject, true);
    const out = new CL.Paths();
    c.Execute(CL.ClipType.ctUnion, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return out;
  }

  /* ---- full convolution (no convex split) ----
   * Wein / Guibas-Ramshaw-Stolfi: the Minkowski sum of two polygons is the set of points with
   * positive winding number w.r.t. their convolution cycles. The convolution pairs
   *  - every edge of A with the vertices of B whose turn sweeps over that edge's direction, and
   *  - every edge of B with the vertices of A whose turn sweeps over its direction,
   * each segment reversed when the vertex turns right. For wiggly shapes a direction is swept only a
   * few times, so this has a few (n + m) segments instead of one piece per concave vertex.
   * Ties (parallel edges) are broken by treating A's directions as rotated by +epsilon. */
  function inSweep(u, w, e, closedStart) { // e in the CCW sweep u -> w (< 180 deg); [u, w) or (u, w]
    const cu = u.X * e.Y - u.Y * e.X, cw = e.X * w.Y - e.Y * w.X;
    if (cu > 0 && cw > 0) return true;
    if (cu === 0 && u.X * e.X + u.Y * e.Y > 0) return closedStart;
    if (cw === 0 && e.X * w.X + e.Y * w.Y > 0) return !closedStart;
    return false;
  }

  let sweep;
  function loadEdges(edges) {
    if (sweep === undefined) {
      try {
        if (typeof require === 'function') require('./nearest.js');
        const bytes = Uint8Array.from(atob(globalThis.NestSweep), c => c.charCodeAt(0));
        sweep = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
      } catch (_) { sweep = null; }
    }
    const n = edges.length;
    if (!sweep || 20*n > sweep.memory.buffer.byteLength) return null;
    const data = new Float64Array(sweep.memory.buffer, 0, 2*n);
    for (let i=0; i<n; i++) { data[2*i] = edges[i].X; data[2*i+1] = edges[i].Y; }
    return new Int32Array(sweep.memory.buffer, 16*n, n);
  }
  // cycles of the convolution of ring A (any orientation, simple) with simple CCW ring B, or null
  function convolutionCycles(A, B, wasm) {
    const n = A.length, m = B.length;
    const ea = [], eb = [], ta = [], tb = [];
    for (let i = 0; i < n; i++) { const p = A[i], q = A[(i + 1) % n]; ea.push({ X: q.X - p.X, Y: q.Y - p.Y }); }
    for (let j = 0; j < m; j++) { const p = B[j], q = B[(j + 1) % m]; eb.push({ X: q.X - p.X, Y: q.Y - p.Y }); }
    const turn = (u, w) => u.X * w.Y - u.Y * w.X;
    for (let i = 0; i < n; i++) ta.push(turn(ea[(i + n - 1) % n], ea[i]));
    for (let j = 0; j < m; j++) tb.push(turn(eb[(j + m - 1) % m], eb[j]));
    const out = new Map(); // node i*m+j -> [to nodes]
    const deg = new Map();
    let count = 0;
    const add = (from, to) => {
      let l = out.get(from); if (!l) { l = []; out.set(from, l); } l.push(to);
      deg.set(from, (deg.get(from) || 0) + 1); deg.set(to, (deg.get(to) || 0) - 1);
      count++;
    };
    // A edge i with B vertex j
    const hitsA = wasm && n >= 32 && loadEdges(ea);
    for (let j = 0; j < m; j++) {
      const t = tb[j]; if (!t) continue;
      const u = eb[(j + m - 1) % m], w = eb[j];
      const end = hitsA ? (t > 0 ? sweep.sweep(n,u.X,u.Y,w.X,w.Y,1) : sweep.sweep(n,w.X,w.Y,u.X,u.Y,1)) : n;
      for (let k = 0; k < end; k++) {
        const i = hitsA ? hitsA[k] : k;
        if (!hitsA && !(t > 0 ? inSweep(u, w, ea[i], true) : inSweep(w, u, ea[i], true))) continue;
        const a = i * m + j, b = ((i + 1) % n) * m + j;
        if (t > 0) add(a, b); else add(b, a);
      }
    }
    // B edge j with A vertex i
    const hitsB = wasm && m >= 32 && loadEdges(eb);
    for (let i = 0; i < n; i++) {
      const t = ta[i]; if (!t) continue;
      const u = ea[(i + n - 1) % n], w = ea[i];
      const end = hitsB ? (t > 0 ? sweep.sweep(m,u.X,u.Y,w.X,w.Y,0) : sweep.sweep(m,w.X,w.Y,u.X,u.Y,0)) : m;
      for (let k = 0; k < end; k++) {
        const j = hitsB ? hitsB[k] : k;
        if (!hitsB && !(t > 0 ? inSweep(u, w, eb[j], false) : inSweep(w, u, eb[j], false))) continue;
        const a = i * m + j, b = i * m + (j + 1) % m;
        if (t > 0) add(a, b); else add(b, a);
      }
    }
    for (const d of deg.values()) if (d !== 0) return null; // not a union of cycles: give up
    // split into closed walks
    const cycles = [];
    const pt = (k) => { const i = (k / m) | 0, j = k - i * m; return { X: A[i].X + B[j].X, Y: A[i].Y + B[j].Y }; };
    for (const [start, list] of out) {
      while (list.length) {
        const cyc = [];
        let k = start;
        do {
          cyc.push(pt(k));
          const l = out.get(k);
          if (!l || !l.length) return null;
          k = l.pop();
        } while (k !== start);
        cycles.push(cyc);
      }
    }
    return cycles;
  }

  /* A (+) B by full convolution; A a ring or list of rings (outer CCW, holes CW), B a simple ring.
   * Returns Paths, or null if the convolution degenerates (caller falls back). */
  function sumConv(A, B, wasm = true, clip) {
    const rings = Array.isArray(A[0]) ? A : [A];
    const Bc = clean(B);
    if (!Bc) return null;
    const all = [];
    for (const r of rings) {
      const cyc = convolutionCycles(r, Bc, wasm);
      if (!cyc) return null;
      for (const c of cyc) if (c.length > 2) all.push(c);
    }
    return clip ? clip(all, [], CL.ClipType.ctUnion, CL.PolyFillType.pftPositive) : positive(all);
  }

  const Mink = { sum, sumConv, convexParts, convolveConvex, clean, reflexCount };
  root.Minkowski = Mink;
  if (typeof module !== 'undefined' && module.exports) module.exports = Mink;
})(typeof self !== 'undefined' ? self : globalThis);
