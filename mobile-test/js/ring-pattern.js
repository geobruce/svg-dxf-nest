/* Ring pattern: for a sheet with n-fold rotational symmetry (regular polygon, disc, square ...) and
 * a group of congruent parts (same shape drawn at different angles), find ONE pose of one part such
 * that m copies of it, rotated by 360/m around the sheet centre, fit without overlap (pinwheel).
 *
 *   RingPattern.solve(job, { budgetMs: 2000, sheetIndex: 0 })
 *     job  = { types:[{rings}], sheets:[{rings}], instances:[{id,t}], cfg:{spacing,margin,allowMirror} }
 *     ret  = null | { place:[{id,t,angle,flip,x,y}], n, m, centre:[cx,cy], angles:[...], group:[types], ms }
 *
 * Pose convention (same as the engine): q in mm; if flip q.x = -q.x; rotate by angle (deg);
 * times 1000, plus (x, y) integer microns.  Angles are arbitrary (cfg.rotations is ignored).
 * Mirror: a type that is the MIRROR image of the canonical type of its group gets flip = true and
 * angle = phi + off (phi = wanted physical rotation of the canonical shape, off = rotation that maps
 * the mirrored canonical shape onto the type). Non-mirrored members get angle = phi - off.
 * Only parts of the single best group are placed; extra instances are left to the normal engine.
 */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
  const S = 1000;
  const D2R = Math.PI / 180;
  const XOR_TOL = 0.002;
  const SLACK = 0.005;     // mm, extra per side so rounding never eats the spacing
  const OVL = 100;         // um^2: intersections smaller than this count as touching

  const toInt = (pts) => pts.map((p) => ({ X: Math.round(p[0] * S), Y: Math.round(p[1] * S) }));
  const sarea = (r) => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  function ccw(r) { return sarea(r) < 0 ? r.slice().reverse() : r; }
  function centroid(r) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n], w = p[0] * q[1] - q[0] * p[1]; a += w; cx += (p[0] + q[0]) * w; cy += (p[1] + q[1]) * w; }
    return [cx / (3 * a), cy / (3 * a)];
  }
  function rotPts(r, deg, ox, oy) {
    const c = Math.cos(deg * D2R), s = Math.sin(deg * D2R);
    return r.map((p) => { const x = p[0] - (ox || 0), y = p[1] - (oy || 0); return [x * c - y * s, x * s + y * c]; });
  }
  const norm360 = (a) => { a %= 360; return a < 0 ? a + 360 : a; };
  const angDiff = (a) => { a = norm360(a); return a > 180 ? a - 360 : a; };

  function clipArea(a, b, type) { // |area| of a (op) b, a and b are Clipper paths (arrays of one polygon)
    const c = new CL.Clipper(), o = new CL.Paths();
    c.AddPaths(a, CL.PolyType.ptSubject, true); c.AddPaths(b, CL.PolyType.ptClip, true);
    c.Execute(type, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    let s = 0; for (const p of o) s += CL.Clipper.Area(p);
    return Math.abs(s);
  }
  function xorFrac(A, B) { // A, B int paths (both positively oriented); area(xor)/area
    const aa = Math.abs(CL.Clipper.Area(A)), ab = Math.abs(CL.Clipper.Area(B));
    const i = clipArea([A], [B], CL.ClipType.ctIntersection);
    return (aa + ab - 2 * i) / Math.max(aa, 1);
  }
  function offsetInt(path, deltaUm, arcTol) {
    const co = new CL.ClipperOffset(2, arcTol || 1), o = new CL.Paths();
    co.AddPath(path, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
    co.Execute(o, deltaUm);
    return o;
  }
  const signPath = (p) => (CL.Clipper.Area(p) < 0 ? p.slice().reverse() : p);

  // ---------- step 1: sheet symmetry ----------
  const N_LIST = [24, 16, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2];
  function sheetSymmetry(ring, c) {
    const A = toInt(ccw(ring));
    const area = Math.abs(CL.Clipper.Area(A));
    for (const n of N_LIST) {
      const B = toInt(rotPts(ccw(ring), 360 / n, c[0], c[1]).map((p) => [p[0] + c[0], p[1] + c[1]]));
      if (xorFrac(A, B) < XOR_TOL && (area > 0)) return n;
    }
    return 1;
  }

  // ---------- step 2: congruent groups ----------
  function edgeInfo(r) { // edges sorted by length desc: {len, ang (deg, directed)}
    const e = [];
    for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; e.push({ len: Math.hypot(q[0] - p[0], q[1] - p[1]), ang: Math.atan2(q[1] - p[1], q[0] - p[0]) / D2R }); }
    return e.sort((a, b) => b.len - a.len);
  }
  function farAng(r) { let b = -1, a = 0; for (const p of r) { const d = Math.hypot(p[0], p[1]); if (d > b + 1e-9) { b = d; a = Math.atan2(p[1], p[0]) / D2R; } } return a; }
  function principalAng(r) { // r centred; polygon second moments
    let ixx = 0, iyy = 0, ixy = 0;
    for (let i = 0, n = r.length; i < n; i++) {
      const p = r[i], q = r[(i + 1) % n], w = p[0] * q[1] - q[0] * p[1];
      ixx += w * (p[1] * p[1] + p[1] * q[1] + q[1] * q[1]);
      iyy += w * (p[0] * p[0] + p[0] * q[0] + q[0] * q[0]);
      ixy += w * (p[0] * q[1] + 2 * p[0] * p[1] + 2 * q[0] * q[1] + q[0] * p[1]);
    }
    return 0.5 * Math.atan2(2 * ixy, iyy - ixx) / D2R;
  }
  // offset (deg) with  T ~= Rot(off) * Cn   (Cn, T centred on their centroids), or null
  function matchOffset(Cn, T, TI) {
    const cand = [];
    const eC = edgeInfo(Cn), eT = edgeInfo(T), aC = eC[0].ang;
    for (let i = 0; i < Math.min(6, eT.length); i++) { cand.push(eT[i].ang - aC); cand.push(eT[i].ang - aC + 180); }
    cand.push(farAng(T) - farAng(Cn));
    const pd = principalAng(T) - principalAng(Cn);
    for (const k of [0, 90, 180, 270]) cand.push(pd + k);
    let best = null, bf = Infinity;
    const seen = [];
    for (const c0 of cand) {
      const c = norm360(c0);
      if (seen.some((s) => Math.abs(angDiff(s - c)) < 0.05)) continue;
      seen.push(c);
      const f = xorFrac(toInt(rotPts(Cn, c)), TI);
      if (f < bf) { bf = f; best = c; }
    }
    return bf < XOR_TOL ? best : null;
  }
  function buildGroups(job, allowMirror) {
    const info = job.types.map((ty) => {
      const ring = ccw(ty.rings[0]), cen = centroid(ring);
      const cr = ring.map((p) => [p[0] - cen[0], p[1] - cen[1]]);
      return { ring, cen, cr, ci: toInt(cr), area: Math.abs(sarea(ring)), holes: ty.rings.length - 1 };
    });
    const count = new Array(job.types.length).fill(0), inst = job.types.map(() => []);
    for (const i of job.instances) { count[i.t]++; inst[i.t].push(i); }
    const groups = [];
    for (let t = 0; t < job.types.length; t++) {
      if (!count[t]) continue;
      let placed = false;
      for (const g of groups) {
        const c = info[g.canon];
        if (Math.abs(info[t].area - c.area) / c.area > 0.01 || info[t].holes !== c.holes) continue;
        let off = matchOffset(c.cr, info[t].cr, info[t].ci), mirror = false;
        if (off === null && allowMirror) {
          const mr2 = ccw(c.cr.map((p) => [-p[0], p[1]])); // x -> -x
          off = matchOffset(mr2, info[t].cr, info[t].ci); mirror = off !== null;
        }
        if (off !== null) { g.members.push({ t, off, mirror }); g.count += count[t]; placed = true; break; }
      }
      if (!placed) groups.push({ canon: t, members: [{ t, off: 0, mirror: false }], count: count[t] });
    }
    return { groups, info, inst };
  }

  // ---------- step 3: ring search ----------
  function pip(x, y, poly) {
    let in_ = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) in_ = !in_;
    }
    return in_;
  }

  function makeSearch(shape, W, spacing, deadline) {
    // shape: centred ring (mm, CCW); W: inset sheet polygon in c-relative mm (CCW)
    const Wn = W.length;
    let convex = true;
    const edges = [];
    for (let i = 0; i < Wn; i++) {
      const p = W[i], q = W[(i + 1) % Wn], dx = q[0] - p[0], dy = q[1] - p[1], L = Math.hypot(dx, dy) || 1;
      const nx = dy / L, ny = -dx / L; // outward for CCW
      edges.push([nx, ny, nx * p[0] + ny * p[1]]);
      const r = W[(i + 2) % Wn];
      if (dx * (r[1] - q[1]) - dy * (r[0] - q[0]) < -1e-6) convex = false;
    }
    let R = 0; for (const p of W) R = Math.max(R, Math.hypot(p[0], p[1]));
    const growUm = Math.round((spacing / 2 + SLACK) * S);
    const shapeInt = toInt(shape);
    const grownInt = signPath(offsetInt(shapeInt, growUm, 4).reduce((b, p) => (!b || Math.abs(CL.Clipper.Area(p)) > Math.abs(CL.Clipper.Area(b)) ? p : b), null));
    const grown = grownInt.map((p) => [p.X / S, p.Y / S]);
    let rho = 0; for (const p of grown) rho = Math.max(rho, Math.hypot(p[0], p[1]));
    const dataCache = new Map();
    function data(th) {
      const key = th.toFixed(6);
      let d = dataCache.get(key);
      if (d) return d;
      const V = rotPts(shape, th);
      d = { th, V, G: rotPts(grown, th), h: null, rot: new Map() };
      if (convex) d.h = edges.map((e) => { let m = -Infinity; for (const p of V) { const v = e[0] * p[0] + e[1] * p[1]; if (v > m) m = v; } return m; });
      if (dataCache.size > 4000) dataCache.clear();
      dataCache.set(key, d);
      return d;
    }
    function contained(d, x, y) {
      if (convex) { for (let i = 0; i < edges.length; i++) { const e = edges[i]; if (e[0] * x + e[1] * y + d.h[i] > e[2]) return false; } return true; }
      for (const p of d.V) if (!pip(p[0] + x, p[1] + y, W)) return false;
      const V = d.V.map((p) => [p[0] + x, p[1] + y]);
      for (const w of W) if (pip(w[0], w[1], V)) return false;
      return true;
    }
    function rotG(d, m, j) {
      const k = m + ':' + j;
      let g = d.rot.get(k);
      if (!g) { g = rotPts(d.G, j * 360 / m); d.rot.set(k, g); }
      return g;
    }
    function overlaps(d, m, x, y) { // copies j and m-j ...
      const a = 360 / m;
      let c0 = null;
      for (let t = 1; t < m; t++) {
        const j = (t & 1) ? (t + 1) >> 1 : m - (t >> 1); // 1, m-1, 2, m-2 ...
        const jj = Math.min(Math.max(j, 1), m - 1);
        const cs = Math.cos(jj * a * D2R), sn = Math.sin(jj * a * D2R);
        const px = x * cs - y * sn, py = x * sn + y * cs;
        if (Math.hypot(px - x, py - y) > 2 * rho + 0.01) continue;
        if (!c0) c0 = d.G.map((p) => ({ X: Math.round((p[0] + x) * S), Y: Math.round((p[1] + y) * S) }));
        const gf = rotG(d, m, jj);
        // cheap rejection: a vertex of one grown outline inside the other
        let hit = false;
        for (let q = 0; q < gf.length && !hit; q += 2) if (pip(gf[q][0] + px - x, gf[q][1] + py - y, d.G)) hit = true;
        for (let q = 0; q < d.G.length && !hit; q += 2) if (pip(d.G[q][0] + x - px, d.G[q][1] + y - py, gf)) hit = true;
        if (hit) return true;
        const g = gf.map((p) => ({ X: Math.round((p[0] + px) * S), Y: Math.round((p[1] + py) * S) }));
        if (clipArea([c0], [g], CL.ClipType.ctIntersection) > OVL) return true;
      }
      return false;
    }
    const maxRad = (d, x, y) => { let m = 0; for (const p of d.V) m = Math.max(m, Math.hypot(p[0] + x, p[1] + y)); return m; };
    const pos = (r, ph) => [r * Math.cos(ph * D2R), r * Math.sin(ph * D2R)];
    const feasible = (d, m, r, ph) => { const p = pos(r, ph); return contained(d, p[0], p[1]) && !overlaps(d, m, p[0], p[1]); };

    // for (theta, phi): largest contained r, then a feasible r near it; returns {r} or null
    function topR(d, ph) {
      let i = -1;
      for (let k = 40; k >= 0; k--) { const p = pos(R * k / 40, ph); if (contained(d, p[0], p[1])) { i = k; break; } }
      if (i < 0) return -1;
      let lo = R * i / 40, hi = R * (i + 1) / 40;
      if (i < 40) { for (let k = 0; k < 12; k++) { const mid = (lo + hi) / 2, p = pos(mid, ph); if (contained(d, p[0], p[1])) lo = mid; else hi = mid; } } else lo = R;
      return lo;
    }
    function findFeasible(d, m, ph) {
      const rmax = topR(d, ph);
      if (rmax < 0) return null;
      for (const f of [1, 0.97, 0.9, 0.8, 0.6]) {
        const r = rmax * f;
        if (feasible(d, m, r, ph)) return { r, rmax };
      }
      return null;
    }
    function minimise(d, m, ph, rhi) { // smallest feasible r (assume monotone), returns r
      if (feasible(d, m, 0, ph)) return 0;
      let lo = 0, hi = rhi;
      for (let k = 0; k < 11; k++) { const mid = (lo + hi) / 2; if (feasible(d, m, mid, ph)) hi = mid; else lo = mid; }
      return hi;
    }
    // evaluate a (theta, phi) pose fully: {score, r}
    function evalPose(m, th, ph) {
      const d = data(th), f = findFeasible(d, m, ph);
      if (!f) return null;
      const r = minimise(d, m, ph, f.r), p = pos(r, ph);
      return { th, ph, r, score: maxRad(d, p[0], p[1]) };
    }
    function refine(m, c) {
      let best = c, a = 360 / m;
      for (const [dt, dp] of [[2, a / 24], [1, a / 48], [0.5, a / 96], [0.2, a / 200]]) {
        for (let it = 0; it < 4; it++) {
          let imp = false;
          for (const [x, y] of [[dt, 0], [-dt, 0], [0, dp], [0, -dp]]) {
            if (Date.now() > deadline) return best;
            const e = evalPose(m, best.th + x, best.ph + y);
            if (e && e.score < best.score - 1e-6) { best = e; imp = true; }
          }
          if (!imp) break;
        }
      }
      return best;
    }
    // candidate thetas
    function thetas(sheetEdgeAngs) {
      const th = [];
      for (let i = 0; i < 72; i++) th.push(i * 5);
      const eS = shapeEdgeAngs();
      for (const s of sheetEdgeAngs) for (const e of eS) { th.push(norm360(s - e)); th.push(norm360(s - e + 180)); }
      return th;
    }
    function shapeEdgeAngs() { return edgeInfo(shape).slice(0, 3).map((e) => e.ang); }
    function search(m, sheetEdgeAngs, wantTop) {
      const a = 360 / m, cands = [];
      const ths = thetas(sheetEdgeAngs);
      outer: for (const th of ths) {
        const d = data(th);
        for (let k = 0; k < 12; k++) {
          if (Date.now() > deadline) break outer;
          const ph = (k + 0.5) * a / 12, f = findFeasible(d, m, ph);
          if (f) cands.push({ th, ph, r: f.r, rmax: f.rmax });
        }
      }
      if (!cands.length) return [];
      cands.sort((x, y) => x.rmax - y.rmax);
      // keep a spread: smallest rmax first
      const top = [];
      for (const c of cands) {
        if (top.length >= 24 || Date.now() > deadline) break;
        const d = data(c.th), r = minimise(d, m, c.ph, c.r), p = pos(r, c.ph);
        top.push({ th: c.th, ph: c.ph, r, score: maxRad(d, p[0], p[1]) });
      }
      top.sort((x, y) => x.score - y.score);
      const out = [];
      for (const c of top.slice(0, wantTop)) out.push(refine(m, c));
      out.sort((x, y) => x.score - y.score);
      return out;
    }
    return { search, data, pos };
  }

  // ---------- solve ----------
  function solve(job, opts) {
    const t0 = Date.now();
    opts = opts || {};
    const deadline = t0 + (opts.budgetMs || 2000);
    const cfg = job.cfg || {};
    const spacing = cfg.spacing || 0, margin = cfg.margin || 0;
    const sh = job.sheets[opts.sheetIndex || 0];
    if (!sh || !sh.rings || sh.rings.length !== 1) return null;
    for (const k of ['keepouts', 'keepOuts', 'holes', 'cutouts']) if (sh[k] && sh[k].length) return null;
    const sring = ccw(sh.rings[0]);
    const c = centroid(sring);
    const n = sheetSymmetry(sring, c);
    if (n < 3) return null;
    const { groups, info, inst } = buildGroups(job, !!cfg.allowMirror);
    // inset sheet
    const sInt = toInt(sring);
    const ins = offsetInt(sInt, -Math.round((margin + SLACK) * S), 1);
    if (ins.length !== 1) return null;
    const Wint = signPath(ins[0]);
    const W = Wint.map((p) => [p.X / S - c[0], p.Y / S - c[1]]);
    // sheet edge angles (long edges only)
    const se = edgeInfo(W), sheetAngs = [];
    for (const e of se) {
      if (e.len < se[0].len * 0.2) break;
      if (!sheetAngs.some((a) => Math.abs(angDiff(a - e.ang)) < 0.5)) sheetAngs.push(e.ang);
    }
    const divs = []; for (let m = n; m >= 3; m--) if (n % m === 0) divs.push(m);
    let best = null;
    const order = groups.slice().sort((a, b) => b.count * info[b.canon].area - a.count * info[a.canon].area);
    let gi = 0;
    for (const g of order) {
      gi++;
      const left = deadline - Date.now();
      if (left <= 0) break;
      const gDeadline = Date.now() + left / (order.length - gi + 1);
      const ms = divs.filter((m) => m <= g.count);
      const shape = info[g.canon].cr;
      for (const m of ms) {
        if (best && m * info[g.canon].area <= best.m * best.area) break;
        if (Date.now() > gDeadline) break;
        const S_ = makeSearch(shape, W, spacing, gDeadline);
        const cands = S_.search(m, sheetAngs, 4);
        for (const cd of cands) {
          const res = build(job, g, info, inst, m, cd, c, n);
          if (res && verify(res, job, info, W, c, spacing, margin)) { best = { m, area: info[g.canon].area, res }; break; }
        }
        if (best && best.m === m && best.res) break;
      }
    }
    if (!best) return null;
    const r = best.res;
    r.ms = Date.now() - t0;
    return r;
  }

  // turn a canonical pose into placements
  function build(job, g, info, inst, m, cd, c, n) {
    const a = 360 / m;
    const pool = [];
    for (const mem of g.members) for (const i of inst[mem.t]) pool.push({ i, mem });
    if (pool.length < m) return null;
    // spread over member types round-robin so the result does not depend on instance order
    const byT = g.members.map((mem) => inst[mem.t].map((i) => ({ i, mem })));
    const pick = [];
    for (let k = 0; pick.length < m; k++) { let any = false; for (const l of byT) if (l[k]) { pick.push(l[k]); any = true; if (pick.length >= m) break; } if (!any) break; }
    if (pick.length < m) return null;
    const px = cd.r * Math.cos(cd.ph * D2R), py = cd.r * Math.sin(cd.ph * D2R);
    const place = [], used = [];
    for (let j = 0; j < m; j++) {
      const phi = cd.th + j * a, cs = Math.cos(j * a * D2R), sn = Math.sin(j * a * D2R);
      const cx = c[0] + px * cs - py * sn, cy = c[1] + px * sn + py * cs;
      const { i, mem } = pick[j];
      const flip = mem.mirror;
      const angle = norm360(flip ? phi + mem.off : phi - mem.off);
      const C = info[mem.t].cen, q = [flip ? -C[0] : C[0], C[1]];
      const rr = rotPts([q], angle)[0];
      place.push({ id: i.id, t: mem.t, angle, flip, x: Math.round((cx - rr[0]) * S), y: Math.round((cy - rr[1]) * S) });
      used.push(angle);
    }
    return { place, n, m, centre: [c[0], c[1]], angles: used, theta: cd.th, group: g.members.map((x) => x.t) };
  }

  // exact check with the real rings (guards against congruence tolerance)
  function placedPath(job, p) {
    const q = job.types[p.t].rings[0].map((pt) => [p.flip ? -pt[0] : pt[0], pt[1]]);
    const r = rotPts(q, p.angle);
    return r.map((pt) => ({ X: Math.round(pt[0] * S) + p.x, Y: Math.round(pt[1] * S) + p.y }));
  }
  function verify(res, job, info, W, c, spacing, margin) {
    const Wp = [signPath(W.map((p) => ({ X: Math.round((p[0] + c[0]) * S), Y: Math.round((p[1] + c[1]) * S) })))];
    const grown = [];
    for (const p of res.place) {
      const path = signPath(placedPath(job, p));
      if (clipArea([path], Wp, CL.ClipType.ctDifference) > OVL) return false;
      const g = offsetInt(path, Math.round(spacing / 2 * S), 1);
      grown.push(g);
    }
    for (let i = 0; i < grown.length; i++) for (let j = i + 1; j < grown.length; j++) if (clipArea(grown[i], grown[j], CL.ClipType.ctIntersection) > OVL) return false;
    return true;
  }

  const RingPattern = { solve, _internal: { sheetSymmetry, buildGroups, centroid } };
  root.RingPattern = RingPattern;
  if (typeof module !== 'undefined' && module.exports) module.exports = RingPattern;
})(typeof self !== 'undefined' ? self : globalThis);
