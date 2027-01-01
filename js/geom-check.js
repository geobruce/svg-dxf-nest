/* Import diagnostics and repair.
 *
 *   GeomCheck.analyze(raw, opts) -> {issues, stats}
 *   GeomCheck.repair(raw, which, opts) -> newRaw
 *
 * raw is what parseDXF / parseSVG return ({contours, format, report, insunits, unitMM, unitSource, ...}).
 * A plain {contours} works too (no unit / skipped-entity checks then).
 *
 * Each issue: {id, kind, severity: 'error'|'warning'|'info', message, count, where: [{x, y, w, h}],
 *              fix: null | {label, kind, params}, data}
 *   where: boxes in mm, in the same coordinates as raw.contours (y down). Points and lines give
 *          zero-size boxes, so pad them on screen.
 * repair: `which` is 'all', an issue id, a fix kind, a {kind, params} object, or an array of these.
 *   'all' applies the fix of every error and warning except unit scaling.
 *   Returns a shallow copy of raw with new contours, plus unitScale (product of scale fixes so far)
 *   and repairs: [{kind, changed}] (appended to the earlier ones). Feed newRaw.contours to
 *   Shapes.buildParts again, and call analyze(newRaw) to refresh the list.
 *
 * Everything below works in mm. Clipper (global ClipperLib, or lib/clipper.js in Node) is only needed
 * for the overlap check and for the untangle / union fixes. */
(function (root) {
  'use strict';
  const hasReq = typeof require !== 'undefined';
  // resolved on first use, so the script tag order relative to geometry.js / shapes.js doesn't matter
  let Geo = root.Geo || (hasReq ? require('./geometry.js') : null);
  let Shapes = root.Shapes || (hasReq ? require('./shapes.js') : null);
  function deps() {
    Geo = Geo || root.Geo; Shapes = Shapes || root.Shapes;
    if (!Geo || !Shapes) throw new Error('GeomCheck needs geometry.js and shapes.js');
  }
  function getClipper() {
    if (root.ClipperLib) return root.ClipperLib;
    if (hasReq) { try { return require('../lib/clipper.js'); } catch (e) { /* not available */ } }
    return null;
  }

  const DEFAULTS = {
    joinTol: 0.05,        // gaps that buildParts closes by itself (keep equal to its joinTolerance)
    gapTol: 0.5,          // gaps up to this size are offered the "join" fix
    closeRatio: 0.1,      // an open outline is offered "close" when its gap is under this share of its size
    dupTol: 0.08,         // lines closer than this count as drawn on top of each other
    minOverlap: 0.1,      // shorter doubled stretches are ignored
    zeroTol: 0.001,       // segments shorter than this are zero-length
    spikeDeg: 0.5,        // a vertex that turns back by more than 180° - this is a spike
    noiseSize: 0.5,       // pieces smaller than this (largest side) are noise
    tinyDrawing: 2,       // whole drawing smaller than this: probably drawn in inches
    hugeDrawing: 5000,    // whole drawing larger than this: probably mm read as inches
    minOverlapArea: 0.01, // mm²; smaller overlaps between outlines are ignored
    maxWhere: 300,        // max boxes per issue
  };
  const FIX_ORDER = ['scale', 'remove-duplicates', 'trim-overlaps', 'clean', 'join', 'close', 'untangle', 'union', 'remove-small'];
  const JOINED_FIXES = new Set(['join', 'close', 'untangle', 'union', 'remove-small']);
  const SEV = { error: 0, warning: 1, info: 2 };
  const SC = 1000; // Clipper integer scale (1 µm)

  // ---------- small helpers ----------
  function fmt(v) {
    const a = Math.abs(v);
    const s = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : a >= 0.1 ? v.toFixed(2) : v.toFixed(3);
    return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  }
  function len(v) { return fmt(v) + ' mm'; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function roundUp(v, step) { return Math.ceil(v / step - 1e-9) * step; }
  function bb(pts) { return Geo.bbox(pts); }
  function boxOf(b) { return { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY }; }
  function boxPts(pts) { return boxOf(bb(pts)); }
  function extent(b) { return Math.max(b.maxX - b.minX, b.maxY - b.minY); }
  function diag(b) { return Math.hypot(b.maxX - b.minX, b.maxY - b.minY); }
  function chainLength(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += Math.sqrt(Geo.dist2(pts[i - 1], pts[i])); return s; }
  function opt(opts) { return Object.assign({}, DEFAULTS, opts || {}); }
  function insideSampled(inner, outer) { // same vote as Shapes.buildParts
    const n = inner.length;
    let votes = 0;
    for (const p of [inner[0], inner[Math.floor(n / 3)], inner[Math.floor((2 * n) / 3)]]) if (Geo.pointInPolygon(p, outer)) votes++;
    return votes >= 2;
  }

  // ---------- cleaning: zero-length segments and spikes ----------
  function cleanContour(c, o) {
    const z2 = o.zeroTol * o.zeroTol;
    const sinTol = Math.sin((o.spikeDeg * Math.PI) / 180);
    const res = { pts: null, closed: !!c.closed, zero: 0, spikes: 0, zeroAt: [], spikeAt: [], spikeLine: [], degenerate: false }; // spikeLine: [before, tip, after] per spike (for the check panel)
    const out = [];
    const isSpike = (a, b, q) => {
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = q[0] - b[0], vy = q[1] - b[1];
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (!lu || !lv) return false;
      return ux * vx + uy * vy < 0 && Math.abs(ux * vy - uy * vx) <= sinTol * lu * lv;
    };
    const pts = c.pts || [];
    const last = pts.length - 1;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (out.length && Geo.dist2(out[out.length - 1], p) <= z2) {
        // an explicit closing point on a closed contour is normal, not a problem
        if (!(c.closed && i === last && Geo.dist2(out[0], p) <= z2)) { res.zero++; res.zeroAt.push(p); }
        continue;
      }
      let merged = false;
      while (out.length >= 2 && isSpike(out[out.length - 2], out[out.length - 1], p)) {
        res.spikes++; res.spikeAt.push(out[out.length - 1]); res.spikeLine.push([out[out.length - 2], out[out.length - 1], p]); out.pop();
        if (Geo.dist2(out[out.length - 1], p) <= z2) { merged = true; break; }
      }
      if (!merged) out.push(p);
    }
    if (c.closed) {
      for (let guard = 0; out.length >= 3 && guard < pts.length + 3; guard++) {
        const n = out.length;
        if (Geo.dist2(out[0], out[n - 1]) <= z2) { out.pop(); continue; }
        if (isSpike(out[n - 2], out[n - 1], out[0])) { res.spikes++; res.spikeAt.push(out[n - 1]); res.spikeLine.push([out[n - 2], out[n - 1], out[0]]); out.pop(); continue; }
        if (isSpike(out[n - 1], out[0], out[1])) { res.spikes++; res.spikeAt.push(out[0]); res.spikeLine.push([out[n - 1], out[0], out[1]]); out.shift(); continue; }
        break;
      }
      res.degenerate = out.length < 3;
    } else res.degenerate = out.length < 2;
    res.pts = out;
    return res;
  }

  // ---------- segment arrays and a uniform grid ----------
  function segArrays(list) { // list: [{pts, closed}] or null entries (skipped)
    let n = 0;
    for (const c of list) if (c) n += c.closed ? c.pts.length : c.pts.length - 1;
    const S = new Float64Array(Math.max(1, n) * 4), cid = new Int32Array(n), sidx = new Int32Array(n);
    let k = 0;
    list.forEach((c, ci) => {
      if (!c) return;
      const p = c.pts, m = p.length, ns = c.closed ? m : m - 1;
      for (let i = 0; i < ns; i++) {
        const a = p[i], b = p[(i + 1) % m];
        S[k * 4] = a[0]; S[k * 4 + 1] = a[1]; S[k * 4 + 2] = b[0]; S[k * 4 + 3] = b[1];
        cid[k] = ci; sidx[k] = i; k++;
      }
    });
    return { S, cid, sidx, n };
  }

  function makeGrid(sa, minCell) {
    const { S, n } = sa;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, tot = 0;
    for (let i = 0; i < n; i++) {
      const x1 = S[i * 4], y1 = S[i * 4 + 1], x2 = S[i * 4 + 2], y2 = S[i * 4 + 3];
      if (x1 < minX) minX = x1; if (x2 < minX) minX = x2; if (y1 < minY) minY = y1; if (y2 < minY) minY = y2;
      if (x1 > maxX) maxX = x1; if (x2 > maxX) maxX = x2; if (y1 > maxY) maxY = y1; if (y2 > maxY) maxY = y2;
      tot += Math.hypot(x2 - x1, y2 - y1);
    }
    if (!n) { minX = minY = 0; maxX = maxY = 1; }
    const W = Math.max(maxX - minX, 1e-6), H = Math.max(maxY - minY, 1e-6);
    let cell = Math.max(minCell, Math.sqrt((W * H) / Math.max(1, n)) * 1.5, n ? (tot / n) * 1.5 : 1, Math.max(W, H) / 2048);
    const NX = Math.floor(W / cell) + 4;
    const map = new Map();
    const cx = (x) => Math.floor((x - minX) / cell), cy = (y) => Math.floor((y - minY) / cell);
    const key = (ix, iy) => (iy + 1) * NX + (ix + 1);
    const add = (k, i) => { const l = map.get(k); if (l) l.push(i); else map.set(k, [i]); };
    for (let i = 0; i < n; i++) {
      const x1 = S[i * 4], y1 = S[i * 4 + 1], x2 = S[i * 4 + 2], y2 = S[i * 4 + 3];
      const ix1 = cx(Math.min(x1, x2)), ix2 = cx(Math.max(x1, x2)), iy1 = cy(Math.min(y1, y2)), iy2 = cy(Math.max(y1, y2));
      if ((ix2 - ix1 + 1) * (iy2 - iy1 + 1) <= 9) {
        for (let ix = ix1; ix <= ix2; ix++) for (let iy = iy1; iy <= iy2; iy++) add(key(ix, iy), i);
      } else { // long diagonal: walk along it
        const L = Math.hypot(x2 - x1, y2 - y1), steps = Math.ceil(L / (cell * 0.5));
        const set = new Set();
        for (let s = 0; s <= steps; s++) {
          const t = s / steps, ix = cx(x1 + (x2 - x1) * t), iy = cy(y1 + (y2 - y1) * t);
          for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) set.add(key(ix + dx, iy + dy));
        }
        set.forEach((k) => add(k, i));
      }
    }
    return {
      cell, minX, minY, NX, map, cx, cy, key,
      near(x, y, fn) { // segments in the 3x3 cells around (x, y); radius up to one cell is covered
        const ix = cx(x), iy = cy(y);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const l = map.get(key(ix + dx, iy + dy));
          if (l) for (const i of l) fn(i);
        }
      },
    };
  }

  function segDist2(S, i, p) {
    return Geo.segDist2(p, [S[i * 4], S[i * 4 + 1]], [S[i * 4 + 2], S[i * 4 + 3]]);
  }

  // ---------- duplicates: contours lying on top of another contour ----------
  function findDuplicates(cl, o) {
    const list = cl.map((c) => (c.degenerate ? null : c));
    const sa = segArrays(list);
    const g = makeGrid(sa, o.dupTol * 4);
    const t2 = o.dupTol * o.dupTol;
    const remove = new Uint8Array(cl.length);
    const covered = (a, b) => { // every sample of contour a lies within dupTol of contour b
      const p = cl[a].pts, m = p.length, ns = cl[a].closed ? m : m - 1;
      const near = (q) => {
        let best = Infinity;
        g.near(q[0], q[1], (i) => { if (sa.cid[i] === b && best > t2) { const d = segDist2(sa.S, i, q); if (d < best) best = d; } });
        return best <= t2;
      };
      for (let i = 0; i < m; i++) if (!near(p[i])) return false;
      for (let i = 0; i < ns; i++) {
        const A = p[i], B = p[(i + 1) % m];
        const k = Math.max(1, Math.min(8, Math.ceil(Math.sqrt(Geo.dist2(A, B)) / g.cell)));
        for (let j = 1; j <= k; j++) {
          const t = j / (k + 1);
          if (!near([A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t])) return false;
        }
      }
      return true;
    };
    for (let a = 0; a < cl.length; a++) {
      if (!list[a] || remove[a]) continue;
      const p0 = cl[a].pts[0];
      const cands = new Set();
      g.near(p0[0], p0[1], (i) => { const b = sa.cid[i]; if (b !== a && !remove[b] && !cands.has(b) && segDist2(sa.S, i, p0) <= t2) cands.add(b); });
      for (const b of cands) {
        if (remove[b] || !covered(a, b)) continue;
        if (covered(b, a)) {
          const victim = cl[a].closed === cl[b].closed ? Math.max(a, b) : cl[a].closed ? b : a;
          remove[victim] = 1;
          if (victim === a) break;
        } else if (!cl[a].closed) { remove[a] = 1; break; }
      }
    }
    return remove;
  }

  // ---------- partial overlaps: open lines running along other lines ----------
  // returns Map contourIndex -> Map segIndex -> [[lo, hi]] (distances along the segment)
  function findOverlaps(cl, alive, o) {
    const res = new Map();
    const tol = o.dupTol, minOv = o.minOverlap;
    if (!cl.some((c, i) => alive[i] && !c.closed)) return res;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    cl.forEach((c, i) => { if (alive[i]) for (const p of c.pts) { if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0]; if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; } });
    const cx0 = (minX + maxX) / 2, cy0 = (minY + maxY) / 2;
    const aStep = 0.02, oStep = Math.max(2 * tol, 1e-3), HALF = Math.PI / 2;
    const line = (a, b) => {
      let dx = b[0] - a[0], dy = b[1] - a[1];
      if (dx < 0 || (dx === 0 && dy < 0)) { dx = -dx; dy = -dy; }
      const L = Math.hypot(dx, dy);
      return { th: Math.atan2(dy, dx), rho: (-dy / L) * (a[0] - cx0) + (dx / L) * (a[1] - cy0), L };
    };
    const buckets = new Map();
    const segs = [];
    cl.forEach((c, ci) => {
      if (!alive[ci]) return;
      const p = c.pts, m = p.length, ns = c.closed ? m : m - 1;
      for (let si = 0; si < ns; si++) {
        const a = p[si], b = p[(si + 1) % m];
        const l = line(a, b);
        if (!(l.L > minOv)) continue;
        const k = Math.floor(l.th / aStep) + ',' + Math.floor(l.rho / oStep);
        const id = segs.length;
        segs.push({ ci, si, a, b });
        if (buckets.has(k)) buckets.get(k).push(id); else buckets.set(k, [id]);
      }
    });
    for (let A = 0; A < cl.length; A++) {
      if (!alive[A] || cl[A].closed) continue;
      const p = cl[A].pts;
      for (let si = 0; si + 1 < p.length; si++) {
        const a = p[si], b = p[si + 1];
        const l = line(a, b);
        if (!(l.L > minOv)) continue;
        const ux = (b[0] - a[0]) / l.L, uy = (b[1] - a[1]) / l.L;
        const keys = [[l.th, l.rho]];
        if (Math.abs(l.th) > HALF - 2 * aStep) keys.push([l.th - Math.sign(l.th) * Math.PI, -l.rho]);
        const seen = new Set();
        for (const [th, rho] of keys) {
          const ai = Math.floor(th / aStep), oi = Math.floor(rho / oStep);
          for (let da = -1; da <= 1; da++) for (let dd = -1; dd <= 1; dd++) {
            const lst = buckets.get((ai + da) + ',' + (oi + dd));
            if (!lst) continue;
            for (const id of lst) {
              if (seen.has(id)) continue;
              seen.add(id);
              const s = segs[id];
              if (s.ci === A) continue;
              if (!cl[s.ci].closed && s.ci > A) continue; // of two open lines, the later one is trimmed
              const p0 = (s.a[0] - a[0]) * ux + (s.a[1] - a[1]) * uy, p1 = (s.b[0] - a[0]) * ux + (s.b[1] - a[1]) * uy;
              const d0 = (s.a[1] - a[1]) * ux - (s.a[0] - a[0]) * uy, d1 = (s.b[1] - a[1]) * ux - (s.b[0] - a[0]) * uy;
              const lo = Math.max(0, Math.min(p0, p1)), hi = Math.min(l.L, Math.max(p0, p1));
              if (hi - lo <= minOv || p1 === p0) continue;
              const dAt = (q) => d0 + ((d1 - d0) * (q - p0)) / (p1 - p0);
              if (Math.abs(dAt(lo)) > tol || Math.abs(dAt(hi)) > tol) continue;
              if (!res.has(A)) res.set(A, new Map());
              const mm = res.get(A);
              if (!mm.has(si)) mm.set(si, []);
              mm.get(si).push([lo, hi]);
            }
          }
        }
      }
    }
    return res;
  }

  function mergeIntervals(ivs) {
    ivs = ivs.slice().sort((x, y) => x[0] - y[0]);
    const out = [];
    for (const iv of ivs) {
      if (out.length && iv[0] <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], iv[1]);
      else out.push(iv.slice());
    }
    return out;
  }

  // cut the overlapped stretches out of an open polyline; returns the remaining pieces
  function trimOpen(pts, segMap, minPiece) {
    const pieces = [];
    let cur = null;
    for (let si = 0; si + 1 < pts.length; si++) {
      const a = pts[si], b = pts[si + 1], L = Math.sqrt(Geo.dist2(a, b));
      const at = (d) => (d <= 0 ? a : d >= L ? b : [a[0] + ((b[0] - a[0]) * d) / L, a[1] + ((b[1] - a[1]) * d) / L]);
      const cut = segMap.has(si) ? mergeIntervals(segMap.get(si)) : [];
      const keep = [];
      let pos = 0;
      for (const [lo, hi] of cut) { if (lo > pos) keep.push([pos, lo]); pos = Math.max(pos, hi); }
      if (pos < L) keep.push([pos, L]);
      for (const [k0, k1] of keep) {
        if (k1 - k0 < 1e-9) continue;
        if (cur && k0 <= 1e-9) cur.push(at(k1));
        else { if (cur) pieces.push(cur); cur = [at(k0), at(k1)]; }
        if (k1 < L - 1e-9) { pieces.push(cur); cur = null; }
      }
      if (!keep.length || keep[keep.length - 1][1] < L - 1e-9) { if (cur) pieces.push(cur); cur = null; }
    }
    if (cur) pieces.push(cur);
    return pieces.filter((pc) => chainLength(pc) >= minPiece);
  }

  // ---------- crossings between closed outlines ----------
  function segCross(S, i, j, strict) {
    const ax = S[i * 4], ay = S[i * 4 + 1], bx = S[i * 4 + 2], by = S[i * 4 + 3];
    const cx = S[j * 4], cy = S[j * 4 + 1], dx = S[j * 4 + 2], dy = S[j * 4 + 3];
    if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx) || Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return null;
    const rx = bx - ax, ry = by - ay, sx = dx - cx, sy = dy - cy;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) <= 1e-12 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return null; // parallel
    const qx = cx - ax, qy = cy - ay;
    const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
    const e = 1e-9;
    if (strict ? t <= e || t >= 1 - e || u <= e || u >= 1 - e : t < -e || t > 1 + e || u < -e || u > 1 + e) return null;
    return [ax + t * rx, ay + t * ry];
  }

  function findCrossings(rings) {
    const sa = segArrays(rings.map((r) => ({ pts: r, closed: true })));
    const g = makeGrid(sa, 1e-3);
    const self = new Map(), pairs = new Map();
    const lens = rings.map((r) => r.length);
    g.map.forEach((arr, key) => {
      if (arr.length < 2) return;
      const kx = (key % g.NX) - 1, ky = Math.floor(key / g.NX) - 1;
      for (let x = 0; x < arr.length; x++) {
        const i = arr[x], ri = sa.cid[i];
        for (let y = x + 1; y < arr.length; y++) {
          const j = arr[y], rj = sa.cid[j];
          const same = ri === rj;
          if (same) {
            const d = Math.abs(sa.sidx[i] - sa.sidx[j]);
            if (d <= 1 || d === lens[ri] - 1) continue;
          }
          const hit = segCross(sa.S, i, j, !same);
          if (!hit || g.cx(hit[0]) !== kx || g.cy(hit[1]) !== ky) continue;
          if (same) { if (!self.has(ri)) self.set(ri, []); self.get(ri).push(hit); }
          else {
            const k = Math.min(ri, rj) + '|' + Math.max(ri, rj);
            if (!pairs.has(k)) pairs.set(k, []);
            pairs.get(k).push(hit);
          }
        }
      }
    });
    return { self, pairs };
  }

  const toPath = (pts) => pts.map((p) => ({ X: Math.round(p[0] * SC), Y: Math.round(p[1] * SC) }));
  const fromPath = (path) => path.map((q) => [q.X / SC, q.Y / SC]);

  function interArea(CL, a, b) {
    const c = new CL.Clipper();
    c.AddPath(toPath(a), CL.PolyType.ptSubject, true);
    c.AddPath(toPath(b), CL.PolyType.ptClip, true);
    const sol = [];
    c.Execute(CL.ClipType.ctIntersection, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return sol.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / (SC * SC);
  }

  // classify crossing pairs: separate outlines that overlap (union them) vs an inner outline poking out
  const layerOf = new WeakMap(); // point array of a ring or chain -> its layer in the drawing
  const grpOf = new WeakMap(); // ... and the group it is in
  // a shape that crosses the edge of a part on another layer belongs to it (a pocket that runs out over the edge, see
  // Shapes.buildParts): not a mistake. Two holes in one part that cross stay one: so neither may lie in another shape,
  // apart from one outline around everything (the sheet)
  function runsOut(rings, a, b) {
    const x = layerOf.get(rings[a]), y = layerOf.get(rings[b]);
    if (x == null || y == null || x === y) return false;
    const big = Math.abs(Geo.area(rings[a])) >= Math.abs(Geo.area(rings[b])) ? a : b;
    const around = rings.filter((r, i) => i !== a && i !== b && insideSampled(rings[big], r));
    return !around.length || (around.length === 1 && rings.every((r) => r === around[0] || insideSampled(r, around[0])));
  }
  // a pocket on another layer that ends exactly at the edge (a groove up to the end of a track): rounding makes its corners cross the
  // edge, but what sticks out is thinner than 0.01 mm
  function endsAtEdge(CL, rings, a, b) {
    const x = layerOf.get(rings[a]), y = layerOf.get(rings[b]);
    if (x == null || y == null || x === y) return false;
    const big = Math.abs(Geo.area(rings[a])) >= Math.abs(Geo.area(rings[b])) ? a : b, c = new CL.Clipper(), out = [];
    c.AddPath(toPath(rings[big === a ? b : a]), CL.PolyType.ptSubject, true);
    c.AddPath(toPath(rings[big]), CL.PolyType.ptClip, true);
    c.Execute(CL.ClipType.ctDifference, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return out.every((p) => 2 * Math.abs(CL.Clipper.Area(p)) / CL.JS.PerimeterOfPath(p, true, 1) < 0.01 * SC);
  }
  function classifyPairs(rings, pairs, o, CL) {
    const overlap = [], holeCross = [];
    pairs.forEach((hits, k) => {
      const [a, b] = k.split('|').map(Number);
      if (CL && (interArea(CL, rings[a], rings[b]) < o.minOverlapArea || endsAtEdge(CL, rings, a, b))) return;
      const rec = { a, b, hits };
      if (insideSampled(rings[a], rings[b]) || insideSampled(rings[b], rings[a])) holeCross.push(rec); else if (!runsOut(rings, a, b)) overlap.push(rec);
    });
    return { overlap, holeCross };
  }

  function groupsOf(n, pairList) { // union-find
    const par = new Int32Array(n).map((_, i) => i);
    const f = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
    for (const r of pairList) par[f(r.a)] = f(r.b);
    const g = new Map();
    for (const r of pairList) for (const x of [r.a, r.b]) { const k = f(x); if (!g.has(k)) g.set(k, new Set()); g.get(k).add(x); }
    return [...g.values()].map((s) => [...s]);
  }

  // ---------- open chains ----------
  function openInfo(chains, rings, ringBB, o) {
    const g2 = o.gapTol * o.gapTol;
    const cell = Math.max(o.gapTol, 1e-6);
    const hash = new Map();
    const key = (x, y) => Math.floor(x / cell) + ',' + Math.floor(y / cell);
    chains.forEach((c, i) => {
      for (const e of [0, 1]) {
        const p = e ? c.pts[c.pts.length - 1] : c.pts[0];
        const k = key(p[0], p[1]);
        if (!hash.has(k)) hash.set(k, []);
        hash.get(k).push([i, e, p]);
      }
    });
    const info = chains.map((c) => {
      const b = bb(c.pts);
      return { pts: c.pts, b, ext: extent(b), diag: diag(b), selfGap: Math.sqrt(Geo.dist2(c.pts[0], c.pts[c.pts.length - 1])), partners: [], inside: false };
    });
    chains.forEach((c, i) => {
      for (const e of [0, 1]) {
        const p = e ? c.pts[c.pts.length - 1] : c.pts[0];
        const fx = Math.floor(p[0] / cell), fy = Math.floor(p[1] / cell);
        let best = null, bd = g2;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          const l = hash.get((fx + dx) + ',' + (fy + dy));
          if (!l) continue;
          for (const [j, f, q] of l) {
            if (j === i && (f === e || c.pts.length < 4)) continue;
            const d = Geo.dist2(p, q);
            if (d <= bd) { bd = d; best = [j, f, q]; }
          }
        }
        if (best) info[i].partners.push({ p, q: best[2], j: best[0], gap: Math.sqrt(bd) });
      }
      const p = c.pts[0];
      for (let r = 0; r < rings.length && !info[i].inside; r++) {
        const rb = ringBB[r];
        if (p[0] < rb.minX || p[0] > rb.maxX || p[1] < rb.minY || p[1] > rb.maxY) continue;
        if (Geo.pointInPolygon(p, rings[r])) info[i].inside = true;
      }
    });
    return info;
  }

  function closable(ci, maxGap, o) {
    return ci.pts.length >= 3 && !ci.partners.length && ci.selfGap > 0 && ci.selfGap <= maxGap && ci.selfGap <= o.closeRatio * ci.diag;
  }

  // ---------- the shared preparation used by analyze and repair ----------
  // curves: optional Map, filled with point array -> exact curve of that ring or open chain
  function joined(contours, tol, curves) {
    const J = Shapes.joinOpen(contours, tol);
    const rings = [];
    for (const c of J.closed) {
      const pts = Shapes.dedupeRing ? Shapes.dedupeRing(c.pts) : c.pts;
      if (pts.length >= 3) { rings.push(pts); layerOf.set(pts, c.layer); grpOf.set(pts, c.grp); if (curves && c.curve) curves.set(pts, c.curve); }
    }
    const open = J.open.filter((c) => c.pts.length >= 2);
    for (const c of open) { layerOf.set(c.pts, c.layer); grpOf.set(c.pts, c.grp); }
    if (curves) for (const c of open) if (c.curve) curves.set(c.pts, c.curve);
    return { rings, open };
  }
  // the exact curve of a contour moves with it (scale); a fix that changes its points drops it
  const scaleCurve = (c, f) => (c && root.Curves ? root.Curves.transform(c, [f, 0, 0, f, 0, 0]) : undefined);
  const noCurve = (c) => { const o = Object.assign({}, c); delete o.curve; return o; };

  // ---------- analyze ----------
  function analyze(raw, opts) {
    deps();
    const t0 = Date.now();
    const o = opt(opts);
    const contours = (raw && raw.contours) || [];
    const issues = [];
    const W = (list) => list.slice(0, o.maxWhere);
    const add = (iss) => { iss.where = W(iss.where || []); if (!('fix' in iss)) iss.fix = null; issues.push(iss); };
    const report = (raw && raw.report) || null;

    // whole-drawing size
    let all = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }, nSeg = 0, nClosed = 0;
    for (const c of contours) { Geo.bbox(c.pts, all); nSeg += c.closed ? c.pts.length : Math.max(0, c.pts.length - 1); if (c.closed) nClosed++; }
    if (!contours.length || !isFinite(all.minX)) all = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const size = extent(all);

    // units
    checkUnits(raw || {}, size, all, o, add);

    // skipped / approximated entities
    if (report) checkReport(raw, report, o, add);

    // clean (zero-length, spikes)
    const cl = contours.map((c) => cleanContour(c, o));
    const zeroWhere = [], spikeWhere = [];
    let nZero = 0, nSpike = 0;
    cl.forEach((r, i) => {
      if (r.spikes) { nSpike += r.spikes; r.spikeAt.forEach((p, k) => { const ln = r.spikeLine[k]; spikeWhere.push(ln ? Object.assign(boxPts(ln), { line: ln }) : { x: p[0], y: p[1], w: 0, h: 0 }); }); }
      if (r.degenerate && !r.spikes) { nZero++; zeroWhere.push(boxPts(contours[i].pts.length ? contours[i].pts : [[0, 0]])); } // a dot or zero-length line
      else if (r.zero) { nZero += r.zero; for (const p of r.zeroAt) zeroWhere.push({ x: p[0], y: p[1], w: 0, h: 0 }); }
    });
    if (nSpike) add({ id: 'spikes', kind: 'spike', severity: 'warning', count: nSpike, where: spikeWhere,
      message: `${plural(nSpike, 'spike')}: a line runs out and straight back on itself.`,
      fix: { label: 'Remove spikes', kind: 'clean', params: {} } });
    if (nZero) add({ id: 'zero-length', kind: 'zero-length', severity: 'info', count: nZero, where: zeroWhere,
      message: `${plural(nZero, 'zero-length line or dot', 'zero-length lines or dots')}. They are harmless but can be removed.`,
      fix: { label: 'Remove them', kind: 'clean', params: {} } });

    // duplicates
    const dup = findDuplicates(cl, o);
    let nDup = 0; const dupWhere = [];
    dup.forEach((v, i) => { if (v) { nDup++; dupWhere.push(Object.assign(boxPts(cl[i].pts), { line: cl[i].pts, closed: cl[i].closed })); } });
    if (nDup) add({ id: 'duplicates', kind: 'duplicate', severity: 'warning', count: nDup, where: dupWhere,
      message: `${plural(nDup, 'shape or line is', 'shapes or lines are')} drawn twice, on top of each other. ${nDup === 1 ? 'It' : 'They'} would be cut twice.`,
      fix: { label: 'Remove the copies', kind: 'remove-duplicates', params: {} } });

    const alive = cl.map((c, i) => !c.degenerate && !dup[i]);
    const ov = findOverlaps(cl, alive, o);
    if (ov.size) {
      let total = 0; const w = [];
      ov.forEach((segMap, ci) => segMap.forEach((ivs, si) => {
        const a = cl[ci].pts[si], b = cl[ci].pts[si + 1], L = Math.sqrt(Geo.dist2(a, b));
        for (const [lo, hi] of mergeIntervals(ivs)) {
          total += hi - lo;
          const p = [a[0] + ((b[0] - a[0]) * lo) / L, a[1] + ((b[1] - a[1]) * lo) / L], q = [a[0] + ((b[0] - a[0]) * hi) / L, a[1] + ((b[1] - a[1]) * hi) / L];
          w.push(Object.assign(boxPts([p, q]), { line: [p, q] }));
        }
      }));
      add({ id: 'overlap-lines', kind: 'duplicate', severity: 'warning', count: ov.size, where: w, data: { length: total },
        message: `${plural(ov.size, 'line runs', 'lines run')} partly along another line (${len(total)} in all). That stretch would be cut twice.`,
        fix: { label: 'Remove the doubled stretches', kind: 'trim-overlaps', params: {} } });
    }

    // what buildParts will see, once the above is cleaned
    const C1 = [];
    cl.forEach((c, i) => { if (alive[i]) C1.push({ pts: c.pts, closed: c.closed, layer: contours[i].layer }); });
    const J = joined(C1, o.joinTol);
    const rings = J.rings; // zero-area rings kept: a symmetric bow-tie has net area 0 but must be reported
    const ringBB = rings.map(bb);

    // noise
    const tinyWhere = [];
    ringBB.forEach((b) => { if (extent(b) < o.noiseSize) tinyWhere.push(boxOf(b)); });
    const chainInfo = openInfo(J.open, rings, ringBB, o);
    chainInfo.forEach((ci) => { if (ci.ext < o.noiseSize) tinyWhere.push(boxOf(ci.b)); });
    if (tinyWhere.length) add({ id: 'tiny', kind: 'noise', severity: 'warning', count: tinyWhere.length, where: tinyWhere,
      message: `${plural(tinyWhere.length, 'tiny piece')} smaller than ${len(o.noiseSize)} (stray bits or dust).`,
      fix: { label: `Remove pieces under ${len(o.noiseSize)}`, kind: 'remove-small', params: { size: o.noiseSize } } });

    // open outlines and gaps
    const gapW = [], gapSeen = new Set();
    let gapMax = 0, gapChains = 0, gapLost = false;
    const closeW = []; let closeMax = 0, closeN = 0, closeLost = false;
    const lostW = [], inPartW = [];
    chainInfo.forEach((ci, i) => {
      if (ci.partners.length) {
        gapChains++;
        if (!ci.inside) gapLost = true;
        for (const pr of ci.partners) {
          const k = [i, pr.j].sort().join('|') + '|' + [pr.p, pr.q].map((p) => p.join(',')).sort().join('|');
          if (gapSeen.has(k)) continue;
          gapSeen.add(k);
          gapMax = Math.max(gapMax, pr.gap);
          gapW.push(Object.assign(boxPts([pr.p, pr.q]), { line: [pr.p, pr.q], gap: true }));
        }
      } else if (closable(ci, Infinity, o)) {
        closeN++; closeMax = Math.max(closeMax, ci.selfGap);
        if (!ci.inside) closeLost = true;
        closeW.push(Object.assign(boxPts([ci.pts[0], ci.pts[ci.pts.length - 1]]), { line: [ci.pts[ci.pts.length - 1], ci.pts[0]], gap: true }));
      } else if (ci.ext >= o.noiseSize) {
        (ci.inside ? inPartW : lostW).push(boxOf(ci.b));
      }
    });
    if (gapW.length) {
      const tol = Math.min(Math.max(roundUp(gapMax * 1.05 + 1e-4, 0.01), o.joinTol), Math.max(o.gapTol, o.joinTol));
      add({ id: 'gaps', kind: 'gap', severity: gapLost ? 'error' : 'warning', count: gapW.length, where: gapW, data: { maxGap: gapMax, chains: gapChains },
        message: `${plural(gapW.length, 'small gap')} between line ends (up to ${len(gapMax)}) ${gapW.length === 1 ? 'keeps' : 'keep'} outlines from closing.` +
          (gapLost ? ' Those shapes will be missing until the gaps are closed.' : ' Holes with gaps are not cut as holes.'),
        fix: { label: `Join ends closer than ${len(tol)}`, kind: 'join', params: { tolerance: tol } } });
    }
    if (closeN) {
      const maxGap = roundUp(closeMax * 1.001 + 1e-6, 0.001);
      add({ id: 'open-closable', kind: 'open', severity: closeLost ? 'error' : 'warning', count: closeN, where: closeW, data: { maxGap: closeMax },
        message: `${plural(closeN, 'outline is', 'outlines are')} not closed (gap up to ${len(closeMax)}).` +
          (closeLost ? ' Open outlines can\'t be used as parts.' : ' Open holes are not cut as holes.'),
        fix: { label: 'Close with a straight line', kind: 'close', params: { maxGap } } });
    }
    if (lostW.length) add({ id: 'open-lost', kind: 'open', severity: 'warning', count: lostW.length, where: lostW,
      message: `${plural(lostW.length, 'open line lies', 'open lines lie')} outside every closed shape and will be ignored.` });
    if (inPartW.length) add({ id: 'open-in-part', kind: 'open', severity: 'info', count: inPartW.length, where: inPartW,
      message: `${plural(inPartW.length, 'open line')} inside parts will stay on the part as ${inPartW.length === 1 ? 'a line' : 'lines'} (e.g. for engraving), not as ${inPartW.length === 1 ? 'a hole' : 'holes'}.` });

    // self-intersections and overlapping outlines
    const CL = getClipper();
    const X = findCrossings(rings);
    if (X.self.size) {
      const w = [];
      X.self.forEach((hits) => w.push(boxPts(hits)));
      add({ id: 'self-intersect', kind: 'self-intersect', severity: 'warning', count: X.self.size, where: w,
        message: `${plural(X.self.size, 'outline crosses', 'outlines cross')} over ${X.self.size === 1 ? 'itself' : 'themselves'}. The part shape may come out wrong.`,
        fix: CL ? { label: 'Untangle (split at the crossings)', kind: 'untangle', params: {} } : null });
    }
    const cls = classifyPairs(rings, X.pairs, o, CL);
    if (cls.overlap.length) {
      const groups = groupsOf(rings.length, cls.overlap);
      const w = groups.map((g) => boxOf(Geo.bboxOf(g.map((r) => rings[r]))));
      const n = groups.reduce((s, g) => s + g.length, 0);
      add({ id: 'overlap-parts', kind: 'overlap', severity: 'warning', count: n, where: w,
        message: `${n} shapes overlap each other${groups.length > 1 ? ` in ${groups.length} places` : ''}. Overlapping parts can't both be cut.`,
        fix: CL ? { label: 'Merge overlapping shapes into one', kind: 'union', params: {} } : null });
    }
    if (cls.holeCross.length) {
      const w = cls.holeCross.map((r) => boxPts(r.hits));
      add({ id: 'hole-crosses', kind: 'overlap', severity: 'warning', count: cls.holeCross.length, where: w,
        message: `${plural(cls.holeCross.length, 'inner shape crosses', 'inner shapes cross')} the outline around ${cls.holeCross.length === 1 ? 'it' : 'them'}. Check the drawing.` });
    }

    // parts, and copies that merge would combine
    const built = Shapes.buildParts(C1, { joinTolerance: o.joinTol });
    const parts = built.parts;
    let partTypes = parts.length;
    if (!parts.length) {
      add({ id: 'no-parts', kind: 'no-parts', severity: 'error', count: 1, where: [],
        message: contours.length ? 'No closed shapes found. A part needs a closed outline.' : 'The file contains no usable lines or shapes.' });
    } else checkMerge(parts, add, (n) => { partTypes = n; });

    issues.sort((a, b) => SEV[a.severity] - SEV[b.severity]);
    return {
      issues,
      stats: {
        contours: contours.length, closed: nClosed, open: contours.length - nClosed, segments: nSeg,
        outlines: rings.length, openLines: J.open.length, parts: parts.length, partTypes,
        bbox: boxOf(all), size, ms: Date.now() - t0,
      },
    };
  }

  function checkMerge(parts, add, setTypes) {
    const groups = new Map();
    for (const p of parts) {
      const s = Shapes.signature(p);
      if (!groups.has(s)) groups.set(s, []);
      groups.get(s).push(p);
    }
    let copies = 0, types = 0, nearMax = 0, nNear = 0;
    const nearW = [];
    const w = [];
    groups.forEach((g) => {
      if (g.length < 2) return;
      types++; copies += g.length;
      // cluster exact copies (within 1 µm); everything outside the biggest cluster "differs slightly"
      const diff = (p, r) => Math.max(Math.abs(p.w - r.w), Math.abs(p.h - r.h), Math.abs(Math.sqrt(Math.abs(p.area)) - Math.sqrt(Math.abs(r.area))));
      const clusters = [];
      for (const p of g) {
        w.push({ x: p.origin[0], y: p.origin[1], w: p.w, h: p.h });
        const c = clusters.find((cl) => diff(p, cl[0]) <= 1e-3);
        if (c) c.push(p); else clusters.push([p]);
      }
      clusters.sort((a, b) => b.length - a.length);
      for (const cl of clusters.slice(1)) for (const p of cl) {
        nNear++; nearMax = Math.max(nearMax, diff(p, clusters[0][0]));
        nearW.push({ x: p.origin[0], y: p.origin[1], w: p.w, h: p.h });
      }
    });
    if (!types) return;
    setTypes(groups.size);
    let msg = `${copies} parts are copies of each other; "merge identical parts" lists them as ${plural(types, 'part type')} with quantities.`;
    if (nNear) msg += ` ${nNear} of them ${nNear === 1 ? 'differs' : 'differ'} slightly (up to ${len(nearMax)}) but will be treated as the same part.`;
    add({ id: 'merge', kind: 'merge', severity: 'info', count: copies, where: nNear ? nearW : w, message: msg, data: { types, nearlyIdentical: nNear, maxDifference: nearMax } });
  }

  // ---------- units ----------
  const INSUNITS_NAME = { 0: 'no units', 1: 'inches', 2: 'feet', 3: 'miles', 4: 'millimetres', 5: 'centimetres', 6: 'metres', 7: 'kilometres', 8: 'microinches', 9: 'mils', 10: 'yards', 11: 'ångströms', 12: 'nanometres', 13: 'microns', 14: 'decimetres' };

  function checkUnits(raw, size, all, o, add) {
    const where = size > 0 ? [boxOf(all)] : [];
    const unitMM = raw.unitMM || 1;
    const isDXF = raw.format === 'dxf' || raw.insunits !== undefined;
    const scaled = raw.unitScale && raw.unitScale !== 1;
    const scaleFix = (f, label) => ({ label, kind: 'scale', params: { factor: f } });
    if (size > 0 && size < o.tinyDrawing) {
      // file units larger than mm (inches, cm, ...): reading it as mm would only make it smaller, so no fix is offered
      const f = unitMM === 1 ? 25.4 : 1 / unitMM;
      add({ id: 'units', kind: 'units', severity: 'warning', count: 1, where, data: { size },
        message: `The whole drawing is only ${len(size)} across. ${unitMM === 1 ? 'It was probably drawn in inches.' : unitMM < 1 ? 'It was probably drawn in millimetres.' : 'Check the units of the drawing.'}`,
        fix: unitMM > 1 ? null : scaleFix(f, unitMM === 1 ? 'Scale ×25.4 (inches to mm)' : `Scale ×${fmt(f)} (treat as mm)`) });
      return;
    }
    if (size > o.hugeDrawing) {
      const f = unitMM === 1 ? 1 / 25.4 : 1 / unitMM;
      add({ id: 'units', kind: 'units', severity: 'warning', count: 1, where, data: { size },
        message: `The whole drawing is ${fmt(size / 1000)} m across. ${unitMM === 1 ? 'Check that it was drawn in mm.' : `The file says it is in ${INSUNITS_NAME[raw.insunits] || 'other units'}, but it was probably drawn in mm.`}`,
        fix: scaleFix(f, unitMM === 1 ? 'Scale ÷25.4' : `Scale ÷${fmt(unitMM)} (it is really mm)`) });
      return;
    }
    if (scaled || size <= 0) return;
    if (isDXF) {
      const iu = raw.insunits;
      if (iu == null || iu === 0) {
        add({ id: 'units', kind: 'units', severity: 'info', count: 1, where, data: { insunits: iu == null ? null : iu },
          message: `The file doesn't say which units it uses, so millimetres were assumed (drawing is ${len(size)} across). If it was drawn in inches, scale it up.`,
          fix: scaleFix(25.4, 'Scale ×25.4 (it is in inches)') });
      } else if (iu !== 4) {
        add({ id: 'units', kind: 'units', severity: 'info', count: 1, where, data: { insunits: iu },
          message: `The file says it is in ${INSUNITS_NAME[iu] || 'unit code ' + iu}${unitMM !== 1 ? `; it was converted to mm (×${fmt(unitMM)})` : ', which this app does not know; mm were assumed'}.`,
          fix: unitMM !== 1 ? scaleFix(1 / unitMM, iu === 1 ? 'Undo ×25.4 (it is really mm)' : `Undo ×${fmt(unitMM)} (it is really mm)`) : null });
      }
    } else if (raw.format === 'svg' && raw.unitSource === 'unitless') {
      add({ id: 'units', kind: 'units', severity: 'info', count: 1, where, data: { userUnitMM: raw.userUnitMM },
        message: `The SVG has no real-world size (no mm or inches on its width and height). 1 unit = ${fmt(raw.userUnitMM || 25.4 / 96)} mm was assumed; the drawing is ${len(size)} across.` });
    }
  }

  // ---------- skipped and approximated entities ----------
  const CATS = [
    ['skipped-text', 'text', ['TEXT', 'MTEXT', 'ATTRIB', 'DIMENSION', 'LEADER', 'MLEADER', 'MULTILEADER', 'ACAD_TABLE', 'TOLERANCE', 'ARCALIGNEDTEXT', 'RTEXT', 'text']],
    ['skipped-image', 'image', ['IMAGE', 'WIPEOUT', 'OLE2FRAME', 'OLEFRAME', 'PDFUNDERLAY', 'DWFUNDERLAY', 'DGNUNDERLAY', 'image', 'foreignObject']],
    ['skipped-hatch', 'hatch', ['HATCH', 'SOLID', 'TRACE', 'MPOLYGON']],
    ['skipped-3d', '3d', ['3DFACE', '3DSOLID', 'BODY', 'REGION', 'MESH', 'SURFACE', 'PLANESURFACE', 'EXTRUDEDSURFACE', 'LOFTEDSURFACE', 'REVOLVEDSURFACE', 'SWEPTSURFACE', 'NURBSURFACE', 'POLYFACE']],
    ['skipped-point', 'point', ['POINT']],
  ];

  function checkReport(raw, rep, o, add) {
    const sk = Object.assign({}, rep.skipped || {});
    const at = rep.skippedAt || [];
    const whereFor = (types) => at.filter((s) => types.includes(s.type)).map((s) => ({ x: s.x, y: s.y, w: 0, h: 0 }));
    const sum = (types) => types.reduce((s, t) => s + (sk[t] || 0), 0);
    for (const [id, cat, types] of CATS) {
      const n = sum(types);
      types.forEach((t) => delete sk[t]);
      if (!n) continue;
      const msg = {
        text: `${plural(n, 'text or dimension', 'texts and dimensions')} not imported. To cut or engrave text, convert it to outlines in your drawing program first.`,
        image: `${plural(n, 'image')} not imported (only lines and shapes are used).`,
        hatch: `${plural(n, 'hatch or fill', 'hatches and fills')} not imported. Outlines around them are kept.`,
        '3d': `${plural(n, '3D object')} not imported. Export a flat 2D drawing instead.`,
        point: `${plural(n, 'point')} not imported.`,
      }[cat];
      add({ id, kind: 'skipped', severity: cat === 'text' || cat === '3d' ? 'warning' : 'info', count: n, where: whereFor(types), message: msg });
    }
    const other = Object.keys(sk).filter((t) => sk[t]);
    if (other.length) {
      const n = other.reduce((s, t) => s + sk[t], 0);
      add({ id: 'skipped-other', kind: 'skipped', severity: raw.format === 'svg' ? 'info' : 'warning', count: n, where: whereFor(other), data: { types: other },
        message: `${plural(n, 'item')} of a kind this app can't read ${n === 1 ? 'was' : 'were'} skipped (${other.map((t) => `${t} ×${sk[t]}`).join(', ')}).` });
    }
    const nt = rep.notes || {};
    if (nt.missingBlocks) add({ id: 'blocks-missing', kind: 'skipped', severity: 'warning', count: nt.missingBlocks, where: [],
      message: `${plural(nt.missingBlocks, 'block reference points', 'block references point')} to a block that is missing from the file; ${nt.missingBlocks === 1 ? 'it was' : 'they were'} left out.` });
    if (nt.deepBlocks) add({ id: 'blocks-deep', kind: 'skipped', severity: 'warning', count: nt.deepBlocks, where: [],
      message: `${plural(nt.deepBlocks, 'block is', 'blocks are')} nested too deeply and ${nt.deepBlocks === 1 ? 'was' : 'were'} left out. Explode the blocks in your CAD program.` });
    if (nt.paperSpace) add({ id: 'paper-space', kind: 'skipped', severity: 'info', count: nt.paperSpace, where: [],
      message: `${plural(nt.paperSpace, 'item')} on a paper-space layout ${nt.paperSpace === 1 ? 'was' : 'were'} ignored. Only model space is imported.` });
    if (nt.flattened) add({ id: 'flattened-3d', kind: 'skipped', severity: 'warning', count: nt.flattened, where: [],
      message: `${plural(nt.flattened, 'item is', 'items are')} not flat (3D or tilted) and ${nt.flattened === 1 ? 'was' : 'were'} pressed flat. ${nt.flattened === 1 ? 'It' : 'They'} may look wrong.` });
    if (nt.hidden) add({ id: 'hidden', kind: 'skipped', severity: 'info', count: nt.hidden, where: [],
      message: `${plural(nt.hidden, 'hidden element')} ${nt.hidden === 1 ? 'was' : 'were'} skipped.` });
    if (nt.missingRefs) add({ id: 'missing-refs', kind: 'skipped', severity: 'warning', count: nt.missingRefs, where: [],
      message: `${plural(nt.missingRefs, 'copy (<use>) points', 'copies (<use>) point')} to something missing from the file; ${nt.missingRefs === 1 ? 'it was' : 'they were'} left out.` });
    if (nt.clipped) add({ id: 'clip-ignored', kind: 'skipped', severity: 'info', count: nt.clipped, where: [],
      message: `${plural(nt.clipped, 'element uses', 'elements use')} a clip path or mask. Those are ignored: the full shape is imported.` });
    const spl = (rep.approximated || {}).SPLINE || 0, fb = nt.splineFallback || 0;
    if (spl || fb) {
      const w = (raw.contours || []).filter((c) => c.src === 'SPLINE').slice(0, o.maxWhere).map((c) => boxPts(c.pts));
      add({ id: 'splines', kind: 'approximated', severity: fb ? 'warning' : 'info', count: spl + fb, where: w,
        message: (spl ? `${plural(spl, 'spline')} ${spl === 1 ? 'was' : 'were'} converted to fine straight segments.` : '') +
          (fb ? `${spl ? ' ' : ''}${plural(fb, 'spline')} could not be read exactly; ${fb === 1 ? 'its' : 'their'} control points were used, so the curve may be off.` : '') });
    }
  }

  // ---------- repair ----------
  function resolveFixes(raw, which, o) {
    const list = Array.isArray(which) ? which : [which];
    const fixes = new Map();
    let analysis = o.analysis || null;
    const getA = () => analysis || (analysis = analyze(raw, o));
    const defaults = { join: { tolerance: o.gapTol }, close: { maxGap: Infinity }, 'remove-small': { size: o.noiseSize } };
    const put = (f) => { if (f && f.kind && !fixes.has(f.kind)) fixes.set(f.kind, Object.assign({}, defaults[f.kind] || {}, f.params || {})); };
    for (const w of list) {
      if (!w) continue;
      if (typeof w === 'object') { put(w); continue; }
      if (w === 'all') { for (const iss of getA().issues) if (iss.fix && iss.severity !== 'info' && iss.fix.kind !== 'scale') put(iss.fix); continue; }
      const iss = getA().issues.find((i) => i.id === w) || getA().issues.find((i) => i.fix && i.fix.kind === w);
      if (iss && iss.fix) put(iss.fix);
      else if (FIX_ORDER.includes(w) && w !== 'scale') put({ kind: w });
    }
    return fixes;
  }

  function repair(raw, which, opts) {
    deps();
    const o = opt(opts);
    const fixes = resolveFixes(raw, which, o);
    const log = [];
    let C = ((raw && raw.contours) || []).slice();
    let unitScale = (raw && raw.unitScale) || 1;
    let texts = raw && raw.texts;

    if (fixes.has('scale')) {
      const f = fixes.get('scale').factor;
      if (f && isFinite(f) && f > 0) {
        C = C.map((c) => { const o = Object.assign({}, c, { pts: c.pts.map((p) => [p[0] * f, p[1] * f]) }); if (c.curve) o.curve = scaleCurve(c.curve, f); if (!o.curve) delete o.curve; return o; });
        if (texts) texts = texts.map((t) => Object.assign({}, t, { x: t.x * f, y: t.y * f, h: t.h * f }));
        unitScale *= f;
        log.push({ kind: 'scale', changed: C.length, factor: f });
      }
    }
    if (fixes.has('remove-duplicates') || fixes.has('trim-overlaps') || fixes.has('clean')) {
      let cl = C.map((c) => cleanContour(c, o));
      if (fixes.has('remove-duplicates')) {
        const rm = findDuplicates(cl, o);
        const n = rm.reduce((s, v) => s + v, 0);
        C = C.filter((_, i) => !rm[i]); cl = cl.filter((_, i) => !rm[i]);
        log.push({ kind: 'remove-duplicates', changed: n });
      }
      if (fixes.has('trim-overlaps')) {
        const ov = findOverlaps(cl, cl.map((c) => !c.degenerate), o);
        const C2 = [], cl2 = [];
        C.forEach((c, i) => {
          if (!ov.has(i)) { C2.push(c); cl2.push(cl[i]); return; }
          for (const pc of trimOpen(cl[i].pts, ov.get(i), Math.max(o.zeroTol, 1e-6))) {
            C2.push(Object.assign(noCurve(c), { pts: pc, closed: false }));
            cl2.push({ pts: pc, closed: false, degenerate: false });
          }
        });
        log.push({ kind: 'trim-overlaps', changed: ov.size });
        C = C2; cl = cl2;
      }
      if (fixes.has('clean')) {
        let n = 0;
        const C2 = [];
        C.forEach((c, i) => {
          const r = cl[i];
          if (r.zero || r.spikes || r.degenerate) n++;
          if (!r.degenerate) C2.push(Object.assign(r.spikes ? noCurve(c) : Object.assign({}, c), { pts: r.pts }));
        });
        C = C2;
        log.push({ kind: 'clean', changed: n });
      }
    }
    if ([...fixes.keys()].some((k) => JOINED_FIXES.has(k))) {
      const before = C.length;
      const tol = fixes.has('join') ? Math.max(o.joinTol, fixes.get('join').tolerance || o.gapTol) : o.joinTol;
      const cmap = new Map();
      const J = joined(C, tol, cmap);
      let rings = J.rings, open = J.open.map((c) => c.pts);
      if (fixes.has('join')) log.push({ kind: 'join', changed: before - (rings.length + open.length), tolerance: tol });
      if (fixes.has('close')) {
        const ringBB = rings.map(bb);
        const info = openInfo(open.map((pts) => ({ pts })), rings, ringBB, o);
        const maxGap = fixes.get('close').maxGap;
        const keep = [];
        let n = 0;
        info.forEach((ci, i) => { if (closable(ci, maxGap == null ? Infinity : maxGap + 1e-9, o)) { rings.push(open[i]); n++; } else keep.push(open[i]); });
        open = keep;
        log.push({ kind: 'close', changed: n });
      }
      const CLb = getClipper();
      if (fixes.has('untangle') && CLb) {
        const X = findCrossings(rings);
        const out = [];
        rings.forEach((r, i) => {
          if (!X.self.has(i)) { out.push(r); return; }
          const sol = CLb.Clipper.SimplifyPolygon(toPath(r), CLb.PolyFillType.pftNonZero);
          for (const p of sol) if (p.length >= 3) out.push(fromPath(p));
        });
        log.push({ kind: 'untangle', changed: X.self.size });
        rings = out;
      }
      if (fixes.has('union') && CLb) {
        const live = rings.filter((r) => Math.abs(Geo.area(r)) > 1e-4);
        const X = findCrossings(live);
        const cls = classifyPairs(live, X.pairs, o, CLb);
        const groups = groupsOf(live.length, cls.overlap);
        const used = new Set();
        const out = [];
        for (const g of groups) {
          const c = new CLb.Clipper();
          for (const r of g) {
            used.add(live[r]);
            const p = toPath(live[r]);
            if (!CLb.Clipper.Orientation(p)) p.reverse();
            c.AddPath(p, CLb.PolyType.ptSubject, true);
          }
          const sol = [];
          c.Execute(CLb.ClipType.ctUnion, sol, CLb.PolyFillType.pftNonZero, CLb.PolyFillType.pftNonZero);
          for (const p of sol) if (p.length >= 3) out.push(fromPath(p));
        }
        rings = rings.filter((r) => !used.has(r)).concat(out);
        log.push({ kind: 'union', changed: groups.length });
      }
      if (fixes.has('remove-small')) {
        const size = fixes.get('remove-small').size;
        const n0 = rings.length + open.length;
        rings = rings.filter((r) => extent(bb(r)) >= size);
        open = open.filter((p) => extent(bb(p)) >= size);
        log.push({ kind: 'remove-small', changed: n0 - rings.length - open.length, size });
      }
      // rings and chains the fixes left as they were keep their exact curves (a closed gap becomes a line)
      const withCurve = (pts, closed) => { const o = { pts, closed }; if (layerOf.get(pts) != null) o.layer = layerOf.get(pts); if (grpOf.get(pts) != null) o.grp = grpOf.get(pts); const cv = cmap.get(pts); if (cv && root.Curves) o.curve = root.Curves.withClosed(cv, closed); return o; };
      C = rings.map((pts) => withCurve(pts, true)).concat(open.map((pts) => withCurve(pts, false)));
    }
    const res = Object.assign({}, raw, { contours: C, unitScale, repairs: ((raw && raw.repairs) || []).concat(log) });
    if (texts) res.texts = texts;
    return res;
  }

  root.GeomCheck = { analyze, repair, defaults: DEFAULTS, cleanContour, FIX_ORDER };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.GeomCheck;
})(typeof self !== 'undefined' ? self : globalThis);
