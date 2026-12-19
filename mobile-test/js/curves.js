/* Exact curves of an outline, kept next to the flattened points so an export can write the drawing's
 * real arcs, circles, ellipses, Béziers and splines instead of the short line segments the nesting uses.
 *
 * A path is {start: [x, y], segs: [seg, ...], closed} in the same coordinates as the outline's points.
 * Every segment runs from the end of the previous one (or start) to its own end point p:
 *   {k: 'L', p}                         straight line
 *   {k: 'C', c1, c2, p}                 cubic Bézier (quadratics are stored as cubics)
 *   {k: 'E', c, u, v, t0, dt, p}        elliptical (or circular) arc: c + u cos t + v sin t, t from t0 to t0 + dt;
 *                                       u and v are conjugate half-diameters, so any affine map keeps the form
 *   {k: 'N', deg, knots, ctrl, w, p}    NURBS (DXF SPLINE): w = weights or null
 * A closed path ends with an implied straight line back to start (often zero long).
 * All operations are affine-safe: mirroring, rotating, scaling and moving a path is exact. */
(function (root) {
  'use strict';
  const TAU = 2 * Math.PI;
  const cp = (p) => [p[0], p[1]];
  const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const lin = (m, v) => [m[0] * v[0] + m[2] * v[1], m[1] * v[0] + m[3] * v[1]];
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

  function polyline(pts, closed) {
    return { start: cp(pts[0]), segs: pts.slice(1).map((p) => ({ k: 'L', p: cp(p) })), closed: !!closed };
  }
  function endOf(path) { return path.segs.length ? path.segs[path.segs.length - 1].p : path.start; }
  const arcPoint = (s, t) => [s.c[0] + s.u[0] * Math.cos(t) + s.v[0] * Math.sin(t), s.c[1] + s.u[1] * Math.cos(t) + s.v[1] * Math.sin(t)];

  function transform(path, m) {
    if (!path) return path;
    const T = (p) => apply(m, p);
    return {
      start: T(path.start), closed: path.closed,
      segs: path.segs.map((s) => {
        switch (s.k) {
          case 'L': return { k: 'L', p: T(s.p) };
          case 'C': return { k: 'C', c1: T(s.c1), c2: T(s.c2), p: T(s.p) };
          case 'E': return { k: 'E', c: T(s.c), u: lin(m, s.u), v: lin(m, s.v), t0: s.t0, dt: s.dt, p: T(s.p) };
          default: return { k: 'N', deg: s.deg, knots: s.knots, ctrl: s.ctrl.map(T), w: s.w, p: T(s.p) };
        }
      }),
    };
  }
  const translate = (path, dx, dy) => transform(path, [1, 0, 0, 1, dx, dy]);

  function reverse(path) {
    if (!path) return path;
    const starts = [];
    let prev = path.start;
    for (const s of path.segs) { starts.push(prev); prev = s.p; }
    const segs = [];
    for (let i = path.segs.length - 1; i >= 0; i--) {
      const s = path.segs[i], p = cp(starts[i]);
      if (s.k === 'L') segs.push({ k: 'L', p });
      else if (s.k === 'C') segs.push({ k: 'C', c1: s.c2, c2: s.c1, p });
      else if (s.k === 'E') segs.push({ k: 'E', c: s.c, u: s.u, v: s.v, t0: s.t0 + s.dt, dt: -s.dt, p });
      else {
        const a = s.knots[0], b = s.knots[s.knots.length - 1];
        segs.push({ k: 'N', deg: s.deg, knots: s.knots.map((k) => a + b - k).reverse(), ctrl: s.ctrl.slice().reverse(), w: s.w ? s.w.slice().reverse() : null, p });
      }
    }
    return { start: cp(prev), segs, closed: path.closed };
  }

  // b continues a (a straight line bridges a gap between them)
  function concat(a, b) {
    if (!a || !b) return null;
    const segs = a.segs.slice();
    if (d2(endOf(a), b.start) > 1e-18) segs.push({ k: 'L', p: cp(b.start) });
    return { start: a.start, segs: segs.concat(b.segs), closed: false };
  }
  const withClosed = (path, closed) => (path ? { start: path.start, segs: path.segs, closed: !!closed } : path);
  // true when the path is more than straight lines (worth keeping)
  const hasCurves = (path) => !!path && path.segs.some((s) => s.k !== 'L');

  // ---------- arcs ----------
  // principal axes of an arc: c + a cos(t - ts) + b sin(t - ts), |a| >= |b|, a ⟂ b
  function axes(s) {
    const u = s.u, v = s.v;
    const uu = u[0] * u[0] + u[1] * u[1], vv = v[0] * v[0] + v[1] * v[1], uv = u[0] * v[0] + u[1] * v[1];
    const ts = 0.5 * Math.atan2(2 * uv, uu - vv);
    const c = Math.cos(ts), sn = Math.sin(ts);
    return { a: [u[0] * c + v[0] * sn, u[1] * c + v[1] * sn], b: [-u[0] * sn + v[0] * c, -u[1] * sn + v[1] * c], ts };
  }
  function isCircular(s) {
    const uu = s.u[0] ** 2 + s.u[1] ** 2, vv = s.v[0] ** 2 + s.v[1] ** 2, uv = s.u[0] * s.v[0] + s.u[1] * s.v[1];
    const m = Math.max(uu, vv);
    return m > 0 && Math.abs(uu - vv) <= 1e-9 * m && Math.abs(uv) <= 1e-9 * m;
  }
  // signed sweep in the coordinate system's positive angle direction (CCW with y up, clockwise on screen with y down)
  const sweepOf = (s) => (cross(s.u, s.v) < 0 ? -s.dt : s.dt);
  const isFull = (s) => Math.abs(Math.abs(s.dt) - TAU) < 1e-9;
  // split an arc into n equal pieces
  function splitArc(s, n, from) {
    const out = [];
    for (let i = 1; i <= n; i++) {
      const t1 = s.t0 + (s.dt * i) / n;
      out.push({ k: 'E', c: s.c, u: s.u, v: s.v, t0: s.t0 + (s.dt * (i - 1)) / n, dt: s.dt / n, p: i === n ? s.p : arcPoint(s, t1) });
    }
    return out;
  }

  // ---------- NURBS ----------
  function nurbsEval(deg, knots, ctrl, w, u) {
    let k = deg;
    while (k < knots.length - deg - 2 && u >= knots[k + 1]) k++;
    const d = [];
    for (let j = 0; j <= deg; j++) {
      const c = ctrl[k - deg + j] || ctrl[ctrl.length - 1];
      const ww = w ? w[k - deg + j] || 1 : 1;
      d.push([c[0] * ww, c[1] * ww, ww]);
    }
    for (let r = 1; r <= deg; r++) {
      for (let j = deg; j >= r; j--) {
        const i = k - deg + j;
        const den = knots[i + deg - r + 1] - knots[i];
        const a = den ? (u - knots[i]) / den : 0;
        for (let q = 0; q < 3; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
      }
    }
    return [d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]];
  }
  function nurbsSample(s, step) {
    const lo = s.knots[s.deg], hi = s.knots[s.knots.length - 1 - s.deg];
    let len = 0;
    for (let i = 1; i < s.ctrl.length; i++) len += Math.sqrt(d2(s.ctrl[i], s.ctrl[i - 1]));
    const n = Math.min(20000, Math.max(s.ctrl.length * 16, Math.ceil(len / (step || 0.1))));
    const out = [];
    for (let i = 1; i <= n; i++) out.push(i === n ? s.p : nurbsEval(s.deg, s.knots, s.ctrl, s.w, lo + ((hi - lo) * i) / n));
    return out;
  }
  // Bézier pieces of a non-rational spline of degree 1..3 (knot insertion), or null
  function nurbsToBeziers(s) {
    const p = s.deg;
    if (p < 1 || p > 3 || (s.w && s.w.some((x) => Math.abs(x - s.w[0]) > 1e-12))) return null;
    let knots = s.knots.slice(), ctrl = s.ctrl.map(cp);
    const lo = knots[p], hi = knots[knots.length - 1 - p];
    if (!(hi > lo)) return null;
    const eq = (a, b) => Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
    const vals = [];
    for (const k of knots) if (k >= lo - 1e-12 && k <= hi + 1e-12 && !vals.some((x) => eq(x, k))) vals.push(k);
    vals.sort((a, b) => a - b);
    for (const x of vals) {
      for (let guard = 0; guard < p; guard++) {
        if (knots.filter((k) => eq(k, x)).length >= p) break;
        let k = 0;
        for (let i = 0; i < knots.length - 1; i++) if (knots[i] <= x + 1e-12) k = i;
        const Q = [];
        for (let i = 0; i <= ctrl.length; i++) {
          if (i <= k - p) Q.push(ctrl[i]);
          else if (i > k) Q.push(ctrl[i - 1]);
          else {
            const den = knots[i + p] - knots[i];
            const a = den ? (x - knots[i]) / den : 0;
            const P1 = ctrl[i] || ctrl[i - 1];
            Q.push([(1 - a) * ctrl[i - 1][0] + a * P1[0], (1 - a) * ctrl[i - 1][1] + a * P1[1]]);
          }
        }
        knots = knots.slice(0, k + 1).concat([x], knots.slice(k + 1));
        ctrl = Q;
      }
    }
    const segs = [];
    for (let j = 0; j + 1 < vals.length; j++) {
      let k = 0;
      for (let i = 0; i < knots.length; i++) if (knots[i] <= vals[j] + 1e-12) k = i;
      const P = ctrl.slice(k - p, k + 1);
      if (P.length !== p + 1) return null;
      if (p === 1) segs.push({ k: 'L', p: P[1] });
      else if (p === 2) segs.push({ k: 'C', c1: [P[0][0] + (2 / 3) * (P[1][0] - P[0][0]), P[0][1] + (2 / 3) * (P[1][1] - P[0][1])], c2: [P[2][0] + (2 / 3) * (P[1][0] - P[2][0]), P[2][1] + (2 / 3) * (P[1][1] - P[2][1])], p: P[2] });
      else segs.push({ k: 'C', c1: P[1], c2: P[2], p: P[3] });
    }
    if (segs.length) segs[segs.length - 1].p = s.p;
    return segs;
  }

  // ---------- SVG ----------
  // path data; f formats one coordinate (unit conversion and rounding)
  function svgD(path, f) {
    const P = (p) => f(p[0]) + ',' + f(p[1]);
    let d = 'M' + P(path.start);
    for (const s of path.segs) {
      if (s.k === 'L') d += 'L' + P(s.p);
      else if (s.k === 'C') d += 'C' + P(s.c1) + ' ' + P(s.c2) + ' ' + P(s.p);
      else if (s.k === 'E') {
        const ax = axes(s), rx = Math.hypot(ax.a[0], ax.a[1]), ry = Math.hypot(ax.b[0], ax.b[1]);
        if (!(rx > 1e-9 && ry > 1e-9)) { d += 'L' + P(s.p); continue; }
        const rot = Math.round(((Math.atan2(ax.a[1], ax.a[0]) * 180) / Math.PI) * 1e6) / 1e6;
        const sweep = sweepOf(s) > 0 ? 1 : 0;
        // pieces well under a half turn: a half circle's centre is ill-defined once its end points are rounded
        const n = Math.max(1, Math.ceil(Math.abs(s.dt) / (0.9 * Math.PI)));
        for (const q of splitArc(s, n)) d += 'A' + f(rx) + ',' + f(ry) + ' ' + rot + ' 0 ' + sweep + ' ' + P(q.p);
      } else {
        const bz = nurbsToBeziers(s);
        if (bz) for (const q of bz) d += q.k === 'L' ? 'L' + P(q.p) : 'C' + P(q.c1) + ' ' + P(q.c2) + ' ' + P(q.p);
        else for (const q of nurbsSample(s, 0.05)) d += 'L' + P(q); // rational or high-degree spline: fine polyline
      }
    }
    return d + (path.closed ? 'Z' : '');
  }

  // ---------- DXF ----------
  // Entities for a path given in DXF space (y up). Returns
  //   {type: 'LINE', a, b} | {type: 'CIRCLE', c, r} | {type: 'ARC', c, r, a0, a1 (degrees, ccw)}
  //   {type: 'ELLIPSE', c, major, ratio, s0, s1} | {type: 'LWPOLYLINE', verts: [[x, y, bulge]], closed}
  //   {type: 'SPLINE', deg, knots, ctrl, w, closed}
  function dxfEntities(path) {
    const out = [];
    const segs0 = path.segs;
    const ang = (c, p) => (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI;
    // a single full circle or ellipse
    if (segs0.length === 1 && segs0[0].k === 'E' && isFull(segs0[0]) && path.closed) {
      const s = segs0[0];
      if (isCircular(s)) out.push({ type: 'CIRCLE', c: s.c, r: Math.hypot(s.u[0], s.u[1]) });
      else out.push(ellipseEnt(s, true));
      return out;
    }
    const segs = [];
    for (const s of segs0) { if (s.k === 'E' && isCircular(s) && Math.abs(s.dt) > Math.PI * 1.5) segs.push(...splitArc(s, 2)); else segs.push(s); }
    const closing = path.closed && d2(endOf(path), path.start) > 1e-18;
    if (closing) segs.push({ k: 'L', p: cp(path.start) });
    const polyable = (s) => s.k === 'L' || (s.k === 'E' && isCircular(s));
    const bulge = (s) => (s.k === 'E' ? Math.tan(sweepOf(s) / 4) : 0);
    // only lines and cubic Béziers: one spline (lines as straight cubics), a single closed entity
    if (segs.some((s) => s.k === 'C') && segs.every((s) => s.k === 'C' || s.k === 'L')) {
      const ctrl = [cp(path.start)], knots = [0, 0, 0, 0];
      let prev = path.start;
      segs.forEach((s, i) => {
        if (s.k === 'C') ctrl.push(s.c1, s.c2, s.p);
        else ctrl.push([prev[0] + (s.p[0] - prev[0]) / 3, prev[1] + (s.p[1] - prev[1]) / 3], [prev[0] + (2 * (s.p[0] - prev[0])) / 3, prev[1] + (2 * (s.p[1] - prev[1])) / 3], s.p);
        knots.push(i + 1, i + 1, i + 1);
        prev = s.p;
      });
      knots.push(segs.length);
      out.push({ type: 'SPLINE', deg: 3, knots, ctrl, w: null, closed: path.closed });
      return out;
    }
    let i = 0, cur = path.start;
    while (i < segs.length) {
      const s = segs[i];
      if (polyable(s)) {
        const run = [];
        const from = cur;
        while (i < segs.length && polyable(segs[i])) { run.push(segs[i]); cur = segs[i].p; i++; }
        const whole = run.length === segs.length;
        if (run.length === 1 && !(whole && path.closed)) {
          const r = run[0];
          if (r.k === 'L') out.push({ type: 'LINE', a: from, b: r.p });
          else {
            const sw = sweepOf(r), a0 = ang(r.c, from), a1 = ang(r.c, r.p);
            out.push({ type: 'ARC', c: r.c, r: Math.hypot(r.u[0], r.u[1]), a0: sw > 0 ? a0 : a1, a1: sw > 0 ? a1 : a0 });
          }
        } else {
          const verts = [[from[0], from[1], 0]];
          for (const r of run) { verts[verts.length - 1][2] = bulge(r); verts.push([r.p[0], r.p[1], 0]); }
          const closed = whole && path.closed;
          if (closed && verts.length > 2) verts.pop(); // the last vertex is the first one again
          out.push({ type: 'LWPOLYLINE', verts, closed });
        }
        continue;
      }
      if (s.k === 'E') out.push(ellipseEnt(s, false));
      else if (s.k === 'N') out.push({ type: 'SPLINE', deg: s.deg, knots: s.knots, ctrl: s.ctrl, w: s.w, closed: false });
      else {
        const ctrl = [cp(cur)], knots = [0, 0, 0, 0];
        let n = 0;
        while (i < segs.length && segs[i].k === 'C') { ctrl.push(segs[i].c1, segs[i].c2, segs[i].p); n++; knots.push(n, n, n); cur = segs[i].p; i++; }
        knots.push(n);
        out.push({ type: 'SPLINE', deg: 3, knots, ctrl, w: null, closed: false });
        continue;
      }
      cur = s.p; i++;
    }
    return out;
  }
  function ellipseEnt(s, full) {
    const ax = axes(s);
    let a = ax.a, b = ax.b, s0 = s.t0 - ax.ts, ds = s.dt;
    if (cross(a, b) < 0) { s0 = -s0; ds = -ds; } // DXF's minor axis is the major one turned ccw
    if (ds < 0) { s0 += ds; ds = -ds; }
    s0 = ((s0 % TAU) + TAU) % TAU;
    const ra = Math.hypot(a[0], a[1]), rb = Math.hypot(b[0], b[1]);
    return { type: 'ELLIPSE', c: s.c, major: a, ratio: ra ? Math.min(1, rb / ra) : 1, s0: full ? 0 : s0, s1: full ? TAU : s0 + ds };
  }

  root.Curves = { polyline, transform, translate, reverse, concat, withClosed, hasCurves, endOf, arcPoint, axes, isCircular, nurbsEval, nurbsToBeziers, svgD, dxfEntities };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Curves;
})(typeof self !== 'undefined' ? self : globalThis);
