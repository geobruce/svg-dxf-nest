/* Geometry helpers shared by the UI thread and the nesting workers.
 * Points are [x, y] arrays in millimetres, y pointing down (SVG convention). */
(function (root) {
  'use strict';

  function area(pts) { // signed (shoelace); positive = clockwise on screen (y down)
    let a = 0;
    for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
      a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
    }
    return -a / 2;
  }

  function bbox(pts, b) {
    b = b || { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of pts) {
      if (p[0] < b.minX) b.minX = p[0];
      if (p[1] < b.minY) b.minY = p[1];
      if (p[0] > b.maxX) b.maxX = p[0];
      if (p[1] > b.maxY) b.maxY = p[1];
    }
    return b;
  }

  function bboxOf(rings) {
    let b;
    for (const r of rings) b = bbox(r, b);
    return b || { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }

  function pointInPolygon(p, pts) {
    const x = p[0], y = p[1];
    let inside = false;
    for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
      const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function dist2(a, b) { const dx = a[0] - b[0], dy = a[1] - b[1]; return dx * dx + dy * dy; }

  function segDist2(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const l = dx * dx + dy * dy;
    let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const x = a[0] + t * dx - p[0], y = a[1] + t * dy - p[1];
    return x * x + y * y;
  }

  // Ramer-Douglas-Peucker on a closed ring
  function simplifyRing(pts, tol) {
    if (pts.length < 5 || tol <= 0) return pts.slice();
    // split at the two farthest points so the ring is handled as two open chains
    let far = 0, best = -1;
    for (let i = 1; i < pts.length; i++) { const d = dist2(pts[0], pts[i]); if (d > best) { best = d; far = i; } }
    const a = rdp(pts.slice(0, far + 1), tol);
    const b = rdp(pts.slice(far).concat([pts[0]]), tol);
    const out = a.slice(0, -1).concat(b.slice(0, -1));
    return out.length >= 3 ? out : pts.slice();
  }

  function rdp(pts, tol) {
    const t2 = tol * tol;
    const keep = new Uint8Array(pts.length);
    keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [s, e] = stack.pop();
      let idx = -1, dmax = t2;
      for (let i = s + 1; i < e; i++) {
        const d = segDist2(pts[i], pts[s], pts[e]);
        if (d > dmax) { dmax = d; idx = i; }
      }
      if (idx >= 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
    }
    const out = [];
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i]);
    return out;
  }

  function convexHull(points) {
    const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (pts.length < 3) return pts;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [], upper = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
      lower.push(p);
    }
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
      upper.push(p);
    }
    upper.pop(); lower.pop();
    return lower.concat(upper);
  }

  function isConvex(pts) {
    let sign = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n], c = pts[(i + 2) % n];
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      if (cr !== 0) {
        const s = cr > 0 ? 1 : -1;
        if (sign && s !== sign) return false;
        sign = s;
      }
    }
    return true;
  }

  // 2x3 affine matrices [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f
  const M = {
    identity: () => [1, 0, 0, 1, 0, 0],
    mul: (m, n) => [
      m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]],
    translate: (x, y) => [1, 0, 0, 1, x, y || 0],
    scale: (x, y) => [x, 0, 0, y === undefined ? x : y, 0, 0],
    rotate: (deg) => { const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return [c, s, -s, c, 0, 0]; },
    apply: (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]],
    scaleFactor: (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1,
  };

  function rotatePts(pts, deg) {
    if (!deg) return pts.map((p) => [p[0], p[1]]);
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return pts.map((p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c]);
  }

  // Circle approximation step count for a given chord tolerance
  function arcSegments(r, sweepRad, tol) {
    if (r <= tol) return Math.max(2, Math.ceil(Math.abs(sweepRad) / (Math.PI / 2)));
    const step = 2 * Math.acos(1 - tol / r);
    return Math.min(1000, Math.max(2, Math.ceil(Math.abs(sweepRad) / step)));
  }

  root.Geo = { area, bbox, bboxOf, pointInPolygon, dist2, segDist2, simplifyRing, convexHull, isConvex, M, rotatePts, arcSegments };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Geo;
})(typeof self !== 'undefined' ? self : globalThis);
