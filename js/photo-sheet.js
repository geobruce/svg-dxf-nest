/* Sheet from a photo of a remnant: an odd steel offcut or a cow hide, photographed at an angle, becomes a
 * true-to-size outline to nest on. Everything runs in the browser; the photo never leaves it.
 *
 * PhotoSheet.open({name?, qty?, p?, edit?}, onDone)   onDone({kind:'photo', p, rings, w, h, qty, name}), or nothing on close
 * PhotoSheet.has(id)                                  is the picture of p.id still here (same session)?
 *
 * p is small plain JSON (ids, corners, outline and measured pairs in photo pixels, choices, the outline in mm);
 * the picture itself stays in a module-level Map. Without the picture, editing works from the stored outline.
 *
 * The first half is pure maths, exported for node (test/photo-sheet.test.js). */
(function (root) {
  'use strict';
  const isNode = typeof module !== 'undefined' && module.exports;
  const Geo = root.Geo || (isNode ? require('./geometry.js') : null);
  const clipper = () => root.ClipperLib || (isNode ? require('../lib/clipper.js') : null);

  // ---------- perspective ----------
  function solveLinear(A, b) { // Gaussian elimination with partial pivoting; null if singular
    const n = b.length, M = A.map((r, i) => r.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      const t = M[c]; M[c] = M[p]; M[p] = t;
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((r, i) => r[n] / r[i]);
  }
  const mul3 = (a, b) => {
    const o = new Array(9);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    return o;
  };
  function normaliser(pts) { // moves 4 points to their centre, mean distance 1.4 (keeps the equations well conditioned)
    let cx = 0, cy = 0, d = 0;
    for (const p of pts) { cx += p[0] / pts.length; cy += p[1] / pts.length; }
    for (const p of pts) d += Math.hypot(p[0] - cx, p[1] - cy) / pts.length;
    const k = d > 0 ? Math.SQRT2 / d : 1;
    return { T: [k, 0, -k * cx, 0, k, -k * cy, 0, 0, 1], inv: [1 / k, 0, cx, 0, 1 / k, cy, 0, 0, 1] };
  }
  /* 3x3 matrix (row order, 9 numbers) that maps the 4 points src onto dst; null if they are degenerate */
  function homography(src, dst) {
    const ns = normaliser(src), nd = normaliser(dst), A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = applyH(ns.T, src[i]), [u, v] = applyH(nd.T, dst[i]);
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solveLinear(A, b);
    return h ? mul3(nd.inv, mul3(h.concat([1]), ns.T)) : null;
  }
  function invert(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
    if (!det || !isFinite(det)) return null;
    return [A / det, (c * h - b * i) / det, (b * f - c * e) / det,
      B / det, (a * i - c * g) / det, (c * d - a * f) / det,
      C / det, (b * g - a * h) / det, (a * e - b * d) / det];
  }
  function applyH(H, p) {
    const w = H[6] * p[0] + H[7] * p[1] + H[8];
    return [(H[0] * p[0] + H[1] * p[1] + H[2]) / w, (H[3] * p[0] + H[4] * p[1] + H[5]) / w];
  }

  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  // corners in order around a convex quadrilateral that does not cross itself
  function quadOk(c) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = c[i], b = c[(i + 1) % 4], d = c[(i + 2) % 4];
      const cr = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
      if (Math.abs(cr) < 1e-6 * len(a, b) * len(b, d) + 1e-9) return false;
      if (sign && Math.sign(cr) !== sign) return false;
      sign = Math.sign(cr);
    }
    return true;
  }
  // clockwise on screen, starting at the corner nearest the top left: top left, top right, bottom right, bottom left
  function orderCorners(c) {
    if (!quadOk(c)) return null;
    let q = c.slice();
    const cr = (q[1][0] - q[0][0]) * (q[2][1] - q[1][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[1][0]);
    if (cr < 0) q.reverse();
    let k = 0;
    for (let i = 1; i < 4; i++) if (q[i][0] + q[i][1] < q[k][0] + q[k][1]) k = i;
    return q.slice(k).concat(q.slice(0, k));
  }

  /* Width / height of the real rectangle seen as the quad [tl, tr, br, bl] in an imgW x imgH photo (principal point
   * in the centre, square pixels; Zhang and He, "whiteboard scanning"). Seen almost straight on, the ratio of the
   * mean side lengths is used. If the view is tilted about one axis only, the focal length cannot be found from
   * the picture and that of an ordinary phone camera is assumed. */
  function estimateAspect(c, imgW, imgH) {
    const sides = (len(c[0], c[1]) + len(c[3], c[2])) / (len(c[0], c[3]) + len(c[1], c[2]));
    const u = imgW / 2, v = imgH / 2;
    const m = [c[0], c[1], c[3], c[2]].map((p) => [p[0] - u, p[1] - v, 1]); // tl, tr, bl, br
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const x14 = cross(m[0], m[3]);
    const k2 = dot(x14, m[2]) / dot(cross(m[1], m[3]), m[2]);
    const k3 = dot(x14, m[1]) / dot(cross(m[2], m[3]), m[1]);
    if (!isFinite(k2) || !isFinite(k3)) return sides;
    const n2 = [0, 1, 2].map((i) => k2 * m[1][i] - m[0][i]), n3 = [0, 1, 2].map((i) => k3 * m[2][i] - m[0][i]);
    if (Math.abs(n2[2]) < 0.01 && Math.abs(n3[2]) < 0.01) return sides;
    const diag = Math.hypot(imgW, imgH);
    let f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
    const plausible = Math.abs(n2[2]) > 0.015 && Math.abs(n3[2]) > 0.015 && f2 > (0.4 * diag) ** 2 && f2 < (2.5 * diag) ** 2;
    if (!plausible) f2 = (0.65 * diag) ** 2;
    const q = (n) => (n[0] * n[0] + n[1] * n[1]) / f2 + n[2] * n[2];
    const r = Math.sqrt(q(n2) / q(n3));
    return isFinite(r) && r > 0 ? r : sides;
  }

  /* Image -> plane of the rectangle. size {w, h} in mm (which of the two is "across" follows from the picture,
   * turn swaps it), or null when unknown: then the plane is in picture-like units with the estimated proportions.
   * -> {H, w, h, known} or null */
  function rectify(corners, size, imgW, imgH, turn) {
    const c = orderCorners(corners);
    if (!c) return null;
    const ratio = estimateAspect(c, imgW, imgH);
    let w, h;
    const known = !!(size && size.w > 0 && size.h > 0);
    if (known) {
      const long = Math.max(size.w, size.h), short = Math.min(size.w, size.h);
      const across = (ratio >= 1) !== !!turn;
      w = across ? long : short; h = across ? short : long;
    } else {
      w = (len(c[0], c[1]) + len(c[3], c[2])) / 2; h = w / ratio;
    }
    const H = homography(c, [[0, 0], [w, 0], [w, h], [0, h]]);
    return H ? { H, w, h, known } : null;
  }

  // ---------- finding the outline by colour ----------
  const LIN = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const v = i / 255; LIN[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function toLab(img) {
    const n = img.width * img.height, d = img.data;
    const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    for (let i = 0; i < n; i++) {
      const r = LIN[d[i * 4]], g = LIN[d[i * 4 + 1]], b = LIN[d[i * 4 + 2]];
      const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
      const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
      const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
      // lightness counts a bit less than colour: shadows and uneven light change mostly that
      L[i] = (116 * y - 16) * 0.75; A[i] = 500 * (x - y); B[i] = 200 * (y - z);
    }
    return [L, A, B];
  }
  function blur(src, w, h) { // 3 x 3 box, two passes of one dimension
    const t = new Float32Array(src.length), o = new Float32Array(src.length);
    for (let y = 0; y < h; y++) for (let x = 0, r = y * w; x < w; x++) t[r + x] = (src[r + (x ? x - 1 : 0)] + src[r + x] + src[r + (x < w - 1 ? x + 1 : x)]) / 3;
    for (let y = 0; y < h; y++) {
      const a = (y ? y - 1 : 0) * w, b = y * w, c = (y < h - 1 ? y + 1 : y) * w;
      for (let x = 0; x < w; x++) o[b + x] = (t[a + x] + t[b + x] + t[c + x]) / 3;
    }
    return o;
  }
  // square erosion (grow = false) or dilation, done as two one-dimensional passes
  function morph(mask, w, h, r, grow) {
    const pass = (src, horizontal) => {
      const out = new Uint8Array(src.length), outer = horizontal ? h : w, inner = horizontal ? w : h;
      const step = horizontal ? 1 : w, sum = new Int32Array(inner + 1);
      for (let o = 0; o < outer; o++) {
        const base = horizontal ? o * w : o;
        for (let i = 0; i < inner; i++) sum[i + 1] = sum[i] + src[base + i * step];
        for (let i = 0; i < inner; i++) {
          const a = Math.max(0, i - r), b = Math.min(inner, i + r + 1), n = sum[b] - sum[a];
          out[base + i * step] = (grow ? n > 0 : n === b - a) ? 1 : 0;
        }
      }
      return out;
    };
    return pass(pass(mask, true), false);
  }
  // the 4-connected piece that holds `start`, or the largest one when start is not set
  function component(mask, w, h, start) {
    const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
    let best = null, bestN = 0;
    const fill = (s) => {
      let head = 0, tail = 0;
      queue[tail++] = s; seen[s] = 1;
      while (head < tail) {
        const p = queue[head++], x = p % w;
        for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
          if (q >= 0 && q < mask.length && mask[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
        }
      }
      if (tail > bestN) { bestN = tail; best = queue.slice(0, tail); }
    };
    if (start >= 0 && mask[start]) fill(start);
    else for (let i = 0; i < mask.length; i++) if (mask[i] && !seen[i]) fill(i);
    const out = new Uint8Array(mask.length);
    if (best) for (const p of best) out[p] = 1;
    return out;
  }
  function fillHoles(mask, w, h) { // everything the background cannot reach from the border belongs to the region
    const outside = new Uint8Array(mask.length), stack = [];
    const push = (p) => { if (!mask[p] && !outside[p]) { outside[p] = 1; stack.push(p); } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (stack.length) {
      const p = stack.pop(), x = p % w;
      if (x) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (p >= w) push(p - w);
      if (p + w < mask.length) push(p + w);
    }
    for (let i = 0; i < mask.length; i++) mask[i] = outside[i] ? 0 : 1;
  }
  function removePinches(mask, w, h) { // two pixels that only touch at a corner would give a self-touching outline
    for (let again = true, n = 0; again && n < 20; n++) {
      again = false;
      for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
        const p = y * w + x, a = mask[p], b = mask[p + 1], c = mask[p + w], d = mask[p + w + 1];
        if (a && d && !b && !c) { mask[p + 1] = 1; again = true; } else if (!a && !d && b && c) { mask[p] = 1; again = true; }
      }
    }
  }
  function boundary(mask, w, h) { // the edge of the (single, pinch free) region along pixel borders, corners only
    const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
    let s = 0;
    while (s < mask.length && !mask[s]) s++;
    if (s === mask.length) return [];
    const x0 = s % w, y0 = (s / w) | 0, DIR = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    // pixels right (inside) and left (outside) ahead of a corner, per direction
    const AHEAD = [[[0, 0], [0, -1]], [[-1, 0], [0, 0]], [[-1, -1], [-1, 0]], [[0, -1], [-1, -1]]];
    const out = [[x0, y0]];
    let x = x0, y = y0, d = 0;
    for (let n = 0; n < 4 * mask.length; n++) {
      x += DIR[d][0]; y += DIR[d][1];
      if (x === x0 && y === y0) break;
      const [r, l] = AHEAD[d];
      const inside = at(x + r[0], y + r[1]), left = at(x + l[0], y + l[1]);
      const nd = left ? (d + 3) % 4 : inside ? d : (d + 1) % 4;
      if (nd !== d) out.push([x, y]);
      d = nd;
    }
    return out;
  }

  /* The region of similar colour around (seedX, seedY) in an ImageData-like {width, height, data}. A pixel joins
   * when it looks like the seed, or differs very little from its neighbour (uneven light) without drifting too
   * far. extra: more seeds [[x, y]] for material of several colours. -> {polygon, pixels} or null */
  function trace(img, seedX, seedY, tolerance, extra) {
    const w = img.width, h = img.height, n = w * h;
    let lab = img._lab;
    if (!lab) { lab = toLab(img).map((c) => blur(blur(c, w, h), w, h)); img._lab = lab; }
    const [L, A, B] = lab, data = img.data;
    const seeds = [];
    for (const [sx, sy] of [[seedX, seedY]].concat(extra || [])) {
      const x = Math.round(sx), y = Math.round(sy);
      let l = 0, a = 0, b = 0, k = 0;
      for (let j = y - 4; j <= y + 4; j++) for (let i = x - 4; i <= x + 4; i++) {
        if (i < 0 || j < 0 || i >= w || j >= h || data[(j * w + i) * 4 + 3] < 128) continue;
        const p = j * w + i; l += L[p]; a += A[p]; b += B[p]; k++;
      }
      if (k && x >= 0 && y >= 0 && x < w && y < h) seeds.push({ p: y * w + x, l: l / k, a: a / k, b: b / k });
    }
    if (!seeds.length) return null;
    // uneven light may take the region further from the seed, but only where the picture has no edge (measured
    // over 6 pixels, so noise cannot open a way through one)
    const tol2 = tolerance * tolerance, far2 = tol2 * 3, edge2 = Math.max(3, tolerance * 0.3) ** 2;
    const flat = (p) => {
      const x = p % w, y = (p / w) | 0;
      const l = y * w + Math.max(0, x - 3), r = y * w + Math.min(w - 1, x + 3), t = Math.max(0, y - 3) * w + x, b = Math.min(h - 1, y + 3) * w + x;
      return (L[r] - L[l]) ** 2 + (A[r] - A[l]) ** 2 + (B[r] - B[l]) ** 2 <= edge2
        && (L[b] - L[t]) ** 2 + (A[b] - A[t]) ** 2 + (B[b] - B[t]) ** 2 <= edge2;
    };
    const dist = (p) => {
      let m = Infinity;
      for (const s of seeds) { const d = (L[p] - s.l) ** 2 + (A[p] - s.a) ** 2 + (B[p] - s.b) ** 2; if (d < m) m = d; }
      return m;
    };
    const mask = new Uint8Array(n), queue = new Int32Array(n);
    let head = 0, tail = 0;
    for (const s of seeds) if (!mask[s.p]) { mask[s.p] = 1; queue[tail++] = s.p; }
    while (head < tail) {
      const p = queue[head++], x = p % w;
      for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q < 0 || q >= n || mask[q] || data[q * 4 + 3] < 128) continue;
        const d = dist(q);
        if (d > tol2 && (d > far2 || !flat(q))) continue;
        mask[q] = 1; queue[tail++] = q;
      }
    }
    // open (cuts thin leaks), keep the seed's pieces, give back the corners the opening rounded off, close
    const r = 2;
    let opened = morph(morph(mask, w, h, r, false), w, h, r, true);
    if (!opened.some((v) => v)) opened = mask;
    let core;
    if (seeds.length === 1) core = component(opened, w, h, seeds[0].p);
    else {
      core = new Uint8Array(n);
      for (const s of seeds) if (opened[s.p] && !core[s.p]) component(opened, w, h, s.p).forEach((v, i) => { if (v) core[i] = 1; });
      if (!core.some((v) => v)) core = component(opened, w, h, -1);
    }
    const near = morph(core, w, h, r, true);
    for (let i = 0; i < n; i++) near[i] &= mask[i];
    // closing on a padded copy, so a region that touches the edge of the picture is not eaten
    const pad = 4, W = w + 2 * pad, H = h + 2 * pad, big = new Uint8Array(W * H);
    for (let y = 0; y < h; y++) big.set(near.subarray(y * w, (y + 1) * w), (y + pad) * W + pad);
    const closed = morph(morph(big, W, H, 3, true), W, H, 3, false);
    fillHoles(closed, W, H);
    const one = component(closed, W, H, -1);
    fillHoles(one, W, H);
    removePinches(one, W, H);
    let pixels = 0;
    for (const v of one) pixels += v;
    if (pixels < 30) return null;
    const polygon = boundary(one, W, H).map((p) => [Math.min(w, Math.max(0, p[0] - pad)), Math.min(h, Math.max(0, p[1] - pad))]);
    return polygon.length >= 3 ? { polygon, pixels } : null;
  }

  // ---------- polygons ----------
  function selfIntersects(poly) {
    const n = poly.length;
    const o = (a, b, c) => { const v = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); return Math.abs(v) < 1e-9 ? 0 : Math.sign(v); };
    const on = (a, b, c) => Math.min(a[0], b[0]) - 1e-9 <= c[0] && c[0] <= Math.max(a[0], b[0]) + 1e-9 && Math.min(a[1], b[1]) - 1e-9 <= c[1] && c[1] <= Math.max(a[1], b[1]) + 1e-9;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      for (let j = i + 1; j < n; j++) {
        const c = poly[j], d = poly[(j + 1) % n];
        if (j === i + 1 || (i === 0 && j === n - 1)) { // neighbours share one point and must not fold back over each other
          const [p, s, q] = j === i + 1 ? [a, b, d] : [c, a, b];
          if (o(p, s, q) === 0 && (p[0] - s[0]) * (q[0] - s[0]) + (p[1] - s[1]) * (q[1] - s[1]) > 0) return true;
          continue;
        }
        const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
        if (d1 * d2 < 0 && d3 * d4 < 0) return true;
        if ((!d1 && on(a, b, c)) || (!d2 && on(a, b, d)) || (!d3 && on(c, d, a)) || (!d4 && on(c, d, b))) return true;
      }
    }
    return false;
  }
  // Douglas-Peucker on the closed ring, at most `max` points and never crossing itself
  function simplify(poly, tol, max) {
    max = max || 200;
    let t = tol, r = Geo.simplifyRing(poly, t);
    for (let i = 0; i < 60 && r.length > max; i++) { t = t > 0 ? t * 1.3 : 0.5; r = Geo.simplifyRing(poly, t); }
    for (let i = 0; i < 12 && selfIntersects(r); i++) { t /= 2; r = Geo.simplifyRing(poly, i < 11 ? t : 0); }
    return r;
  }
  // the outline moved inwards by d; the largest piece; null when nothing is left
  function inset(poly, d) {
    if (!(d > 0)) return poly.map((p) => p.slice());
    const C = clipper(), S = 1000;
    const co = new C.ClipperOffset(2, 0.25 * S), sol = new C.Paths();
    co.AddPath(poly.map((p) => ({ X: Math.round(p[0] * S), Y: Math.round(p[1] * S) })), C.JoinType.jtMiter, C.EndType.etClosedPolygon);
    co.Execute(sol, -d * S);
    let best = null, a = 0;
    for (const path of sol) { const k = Math.abs(C.Clipper.Area(path)); if (k > a) { a = k; best = path; } }
    if (!best || best.length < 3) return null;
    const out = best.map((p) => [p.X / S, p.Y / S]);
    return out.length > 200 ? simplify(out, 0.1, 200) : out;
  }

  // ---------- scale ----------
  /* pairs: [{dx, dy, d}] = a distance in the plane and its real length in mm. One pair scales both directions
   * alike; two in different directions give x and y separately. -> {sx, sy, error?: 'parallel'|'inconsistent'} */
  function solveScale(pairs) {
    const ok = pairs.filter((p) => p.d > 0 && Math.hypot(p.dx, p.dy) > 1e-9);
    if (!ok.length) return null;
    const uniform = (error) => {
      let s = 0;
      for (const p of ok) s += p.d / Math.hypot(p.dx, p.dy) / ok.length;
      return error ? { sx: s, sy: s, error } : { sx: s, sy: s };
    };
    if (ok.length < 2) return uniform();
    const [a, b] = ok;
    const a1 = a.dx * a.dx, b1 = a.dy * a.dy, a2 = b.dx * b.dx, b2 = b.dy * b.dy;
    const det = a1 * b2 - b1 * a2;
    if (Math.abs(det) / ((a1 + b1) * (a2 + b2)) < 0.3) return uniform('parallel');
    const X = (a.d * a.d * b2 - b1 * b.d * b.d) / det, Y = (a1 * b.d * b.d - a.d * a.d * a2) / det;
    const q = Math.sqrt(X / Y);
    if (!(X > 0 && Y > 0) || q > 2 || q < 0.5) return uniform('inconsistent');
    return { sx: Math.sqrt(X), sy: Math.sqrt(Y) };
  }

  /* The sheet: scaled to mm, moved inwards, bounding box at 0,0, y down, clockwise, no repeated last point */
  function finish(poly, o) {
    o = o || {};
    const sx = o.sx || 1, sy = o.sy || sx;
    let pts = poly.map((p) => [p[0] * sx, p[1] * sy]);
    pts = inset(pts, o.inset || 0);
    if (!pts) return null;
    const b = Geo.bbox(pts), round = (v) => Math.round(v * 100) / 100;
    pts = pts.map((p) => [round(p[0] - b.minX), round(p[1] - b.minY)]);
    pts = pts.filter((p, i) => { const q = pts[(i + pts.length - 1) % pts.length]; return p[0] !== q[0] || p[1] !== q[1]; });
    if (pts.length < 3) return null;
    if (Geo.area(pts) < 0) pts.reverse();
    return { rings: [pts], w: round(b.maxX - b.minX), h: round(b.maxY - b.minY), area: Math.abs(Geo.area(pts)) };
  }

  // ---------- texts ----------
  const STRINGS = {
    en: {
      'pho.title': 'Sheet from a photo', 'pho.editTitle': 'Edit photo sheet', 'pho.close': 'Close',
      'pho.step1': 'Photo', 'pho.step2': 'Straighten', 'pho.step3': 'Outline', 'pho.step4': 'Size',
      'pho.back': 'Back', 'pho.next': 'Next', 'pho.add': 'Add sheet', 'pho.save': 'Save',
      'pho.fit': 'Fit', 'pho.zoomIn': 'Zoom in', 'pho.zoomOut': 'Zoom out',
      'pho.choose': 'Choose or take a photo', 'pho.drop': 'or drop a picture here', 'pho.other': 'Choose another photo',
      'pho.tips': 'For the best result', 'pho.tip1': 'Stand as straight above the piece as you can.', 'pho.tip2': 'Get the whole piece in view.',
      'pho.tip3': 'Use a background with another colour.', 'pho.tip4': 'No straight corners (a hide)? Lay an A4 sheet of paper flat on it.',
      'pho.private': 'The photo stays on this device.', 'pho.loading': 'Reading the photo…',
      'pho.err.read': 'This file cannot be read as a picture. Use a JPG or PNG.', 'pho.err.heic': 'This is a HEIC photo, which this browser cannot read. Save or send it as JPG and try again.',
      'pho.st.lead': 'Drag the four corners onto something that is a rectangle in reality and lies flat on the sheet.',
      'pho.ref': 'What is the rectangle?', 'pho.ref.sheet': 'The sheet itself', 'pho.ref.a4': 'A4 paper (297 × 210 mm)', 'pho.ref.letter': 'Letter paper (11 × 8.5 in)', 'pho.ref.other': 'Another rectangle (tile, board)',
      'pho.ref.skip': 'Photo taken straight from above: skip', 'pho.unknown': 'I don\'t know the size', 'pho.width': 'Width ({u})', 'pho.height': 'Height ({u})', 'pho.turn': 'Swap width and height',
      'pho.preview': 'Straightened', 'pho.err.cross': 'The four corners cross or lie on one line. Drag them so they go round the rectangle.', 'pho.err.size': 'Fill in the width and the height, or tick "I don\'t know the size".',
      'pho.find': 'Find the outline', 'pho.points': 'Tap points', 'pho.tol': 'Colour difference allowed', 'pho.more': 'Add a colour',
      'pho.del': 'Delete point', 'pho.undo': 'Undo', 'pho.reset': 'Start over', 'pho.closeRing': 'Close outline',
      'pho.hint.find': 'Tap on the material.', 'pho.hint.more': 'Tap a part of the material that is still missing.', 'pho.hint.found': 'Drag points to correct them. Tap an edge to add a point. Tap elsewhere on the material to search again.',
      'pho.hint.draw': 'Tap the corners one by one around the material. Tap the first point to close.', 'pho.hint.edit': 'Drag points. Tap an edge to add a point. Tap a point, then delete it.',
      'pho.err.none': 'No outline found there. Tap another spot or change the colour difference.', 'pho.err.outline': 'Make the outline first.', 'pho.err.self': 'The outline crosses itself. Move or delete points.',
      'pho.known': 'Already to scale: {size}', 'pho.check': 'You can check it: tap two points and compare the distance.', 'pho.need': 'Tap two points whose real distance you know, then type it.',
      'pho.dist': 'Distance {i}', 'pho.real': 'Real length ({u})', 'pho.measured': 'now {v}', 'pho.remove': 'Remove', 'pho.addDist': 'Measure a distance', 'pho.addDist2': 'Add a second distance (corrects the proportions)',
      'pho.tapA': 'Tap the first point.', 'pho.tapB': 'Tap the second point.', 'pho.second': 'Measure the second one in another direction, for example one across and one up and down.',
      'pho.err.parallel': 'The two distances run in too similar directions. Only the size is set, not the proportions.', 'pho.err.inconsistent': 'The two distances do not fit together. Check the points and lengths. Only the size is set.',
      'pho.inset': 'Keep the outline this much inside ({u})', 'pho.name': 'Name', 'pho.name.ph': 'Remnant', 'pho.qty': 'Quantity',
      'pho.result': '{size}, area {area}', 'pho.noPhoto': 'The photo is no longer available. You can change the size, margin, name and quantity.',
      'pho.err.scale': 'Give the real length of a distance first.', 'pho.err.inset': 'Nothing is left with this margin.', 'pho.err.range': 'This size cannot be right. Check the distances.',
      'pho.discard': 'Close and lose this work?', 'pho.keep': 'Keep working', 'pho.lose': 'Close',
      'pho.canvas': 'Picture. Drag to move, scroll or pinch to zoom.',
    },
    nl: {
      'pho.title': 'Plaat uit een foto', 'pho.editTitle': 'Fotoplaat bewerken', 'pho.close': 'Sluiten',
      'pho.step1': 'Foto', 'pho.step2': 'Rechtzetten', 'pho.step3': 'Omtrek', 'pho.step4': 'Maat',
      'pho.back': 'Terug', 'pho.next': 'Verder', 'pho.add': 'Plaat toevoegen', 'pho.save': 'Opslaan',
      'pho.fit': 'Passend', 'pho.zoomIn': 'Inzoomen', 'pho.zoomOut': 'Uitzoomen',
      'pho.choose': 'Kies of maak een foto', 'pho.drop': 'of sleep hier een afbeelding heen', 'pho.other': 'Andere foto kiezen',
      'pho.tips': 'Voor het beste resultaat', 'pho.tip1': 'Ga zo recht mogelijk boven het stuk staan.', 'pho.tip2': 'Zorg dat het hele stuk in beeld is.',
      'pho.tip3': 'Gebruik een ondergrond met een andere kleur.', 'pho.tip4': 'Geen rechte hoeken (een huid)? Leg er een A4 vlak op.',
      'pho.private': 'De foto blijft op dit apparaat.', 'pho.loading': 'Foto wordt gelezen…',
      'pho.err.read': 'Dit bestand kan niet als afbeelding worden gelezen. Gebruik een JPG of PNG.', 'pho.err.heic': 'Dit is een HEIC-foto, die deze browser niet kan lezen. Sla hem op of verstuur hem als JPG en probeer opnieuw.',
      'pho.st.lead': 'Sleep de vier hoeken op iets dat in het echt een rechthoek is en vlak op de plaat ligt.',
      'pho.ref': 'Wat is de rechthoek?', 'pho.ref.sheet': 'De plaat zelf', 'pho.ref.a4': 'A4-papier (297 × 210 mm)', 'pho.ref.letter': 'Letter-papier (11 × 8,5 in)', 'pho.ref.other': 'Een andere rechthoek (tegel, plank)',
      'pho.ref.skip': 'Foto recht van boven genomen: overslaan', 'pho.unknown': 'Ik weet de maat niet', 'pho.width': 'Breedte ({u})', 'pho.height': 'Hoogte ({u})', 'pho.turn': 'Breedte en hoogte wisselen',
      'pho.preview': 'Rechtgezet', 'pho.err.cross': 'De vier hoeken kruisen elkaar of liggen op een lijn. Sleep ze rondom de rechthoek.', 'pho.err.size': 'Vul breedte en hoogte in, of vink "Ik weet de maat niet" aan.',
      'pho.find': 'Omtrek zoeken', 'pho.points': 'Punten tikken', 'pho.tol': 'Toegestaan kleurverschil', 'pho.more': 'Kleur toevoegen',
      'pho.del': 'Punt wissen', 'pho.undo': 'Ongedaan', 'pho.reset': 'Opnieuw beginnen', 'pho.closeRing': 'Omtrek sluiten',
      'pho.hint.find': 'Tik op het materiaal.', 'pho.hint.more': 'Tik op een deel van het materiaal dat nog ontbreekt.', 'pho.hint.found': 'Sleep punten om ze te verbeteren. Tik op een rand voor een extra punt. Tik elders op het materiaal om opnieuw te zoeken.',
      'pho.hint.draw': 'Tik de hoeken een voor een rond het materiaal. Tik op het eerste punt om te sluiten.', 'pho.hint.edit': 'Sleep punten. Tik op een rand voor een extra punt. Tik op een punt en wis het.',
      'pho.err.none': 'Daar is geen omtrek gevonden. Tik op een andere plek of verander het kleurverschil.', 'pho.err.outline': 'Maak eerst de omtrek.', 'pho.err.self': 'De omtrek kruist zichzelf. Verplaats of wis punten.',
      'pho.known': 'Al op schaal: {size}', 'pho.check': 'Je kunt het controleren: tik twee punten en vergelijk de afstand.', 'pho.need': 'Tik twee punten waarvan je de echte afstand weet en typ die.',
      'pho.dist': 'Afstand {i}', 'pho.real': 'Echte lengte ({u})', 'pho.measured': 'nu {v}', 'pho.remove': 'Weg', 'pho.addDist': 'Een afstand meten', 'pho.addDist2': 'Tweede afstand toevoegen (verbetert de verhouding)',
      'pho.tapA': 'Tik het eerste punt.', 'pho.tapB': 'Tik het tweede punt.', 'pho.second': 'Meet de tweede in een andere richting, bijvoorbeeld een overdwars en een van boven naar beneden.',
      'pho.err.parallel': 'De twee afstanden lopen bijna in dezelfde richting. Alleen de maat is ingesteld, niet de verhouding.', 'pho.err.inconsistent': 'De twee afstanden passen niet bij elkaar. Controleer punten en lengtes. Alleen de maat is ingesteld.',
      'pho.inset': 'Omtrek zoveel naar binnen houden ({u})', 'pho.name': 'Naam', 'pho.name.ph': 'Restplaat', 'pho.qty': 'Aantal',
      'pho.result': '{size}, oppervlak {area}', 'pho.noPhoto': 'De foto is niet meer beschikbaar. Je kunt maat, marge, naam en aantal aanpassen.',
      'pho.err.scale': 'Geef eerst de echte lengte van een afstand.', 'pho.err.inset': 'Met deze marge blijft er niets over.', 'pho.err.range': 'Deze maat kan niet kloppen. Controleer de afstanden.',
      'pho.discard': 'Sluiten en dit werk kwijtraken?', 'pho.keep': 'Doorgaan', 'pho.lose': 'Sluiten',
      'pho.canvas': 'Afbeelding. Sleep om te verschuiven, scrol of knijp om te zoomen.',
    },
    fr: {
      'pho.title': 'Plaque depuis une photo', 'pho.editTitle': 'Modifier la plaque photo', 'pho.close': 'Fermer',
      'pho.step1': 'Photo', 'pho.step2': 'Redresser', 'pho.step3': 'Contour', 'pho.step4': 'Taille',
      'pho.back': 'Retour', 'pho.next': 'Suivant', 'pho.add': 'Ajouter la plaque', 'pho.save': 'Enregistrer',
      'pho.fit': 'Ajuster', 'pho.zoomIn': 'Zoom avant', 'pho.zoomOut': 'Zoom arrière',
      'pho.choose': 'Choisir ou prendre une photo', 'pho.drop': 'ou déposez une image ici', 'pho.other': 'Choisir une autre photo',
      'pho.tips': 'Pour un bon résultat', 'pho.tip1': 'Placez-vous le plus à la verticale possible.', 'pho.tip2': 'Toute la pièce doit être visible.',
      'pho.tip3': 'Utilisez un fond d\'une autre couleur.', 'pho.tip4': 'Pas de coins droits (une peau) ? Posez une feuille A4 à plat dessus.',
      'pho.private': 'La photo reste sur cet appareil.', 'pho.loading': 'Lecture de la photo…',
      'pho.err.read': 'Ce fichier ne peut pas être lu comme image. Utilisez un JPG ou un PNG.', 'pho.err.heic': 'C\'est une photo HEIC, que ce navigateur ne sait pas lire. Enregistrez-la ou envoyez-la en JPG et réessayez.',
      'pho.st.lead': 'Placez les quatre coins sur un objet réellement rectangulaire, à plat sur la plaque.',
      'pho.ref': 'Quel est le rectangle ?', 'pho.ref.sheet': 'La plaque elle-même', 'pho.ref.a4': 'Feuille A4 (297 × 210 mm)', 'pho.ref.letter': 'Feuille Letter (11 × 8,5 in)', 'pho.ref.other': 'Un autre rectangle (carreau, planche)',
      'pho.ref.skip': 'Photo prise à la verticale : passer', 'pho.unknown': 'Je ne connais pas la taille', 'pho.width': 'Largeur ({u})', 'pho.height': 'Hauteur ({u})', 'pho.turn': 'Permuter largeur et hauteur',
      'pho.preview': 'Redressée', 'pho.err.cross': 'Les quatre coins se croisent ou sont alignés. Placez-les autour du rectangle.', 'pho.err.size': 'Indiquez la largeur et la hauteur, ou cochez « Je ne connais pas la taille ».',
      'pho.find': 'Trouver le contour', 'pho.points': 'Toucher des points', 'pho.tol': 'Écart de couleur admis', 'pho.more': 'Ajouter une couleur',
      'pho.del': 'Supprimer le point', 'pho.undo': 'Annuler', 'pho.reset': 'Recommencer', 'pho.closeRing': 'Fermer le contour',
      'pho.hint.find': 'Touchez la matière.', 'pho.hint.more': 'Touchez une partie de la matière qui manque encore.', 'pho.hint.found': 'Déplacez les points pour corriger. Touchez un bord pour ajouter un point. Touchez ailleurs sur la matière pour relancer.',
      'pho.hint.draw': 'Touchez les coins un par un autour de la matière. Touchez le premier point pour fermer.', 'pho.hint.edit': 'Déplacez les points. Touchez un bord pour ajouter un point. Touchez un point puis supprimez-le.',
      'pho.err.none': 'Aucun contour trouvé ici. Touchez un autre endroit ou changez l\'écart de couleur.', 'pho.err.outline': 'Tracez d\'abord le contour.', 'pho.err.self': 'Le contour se croise. Déplacez ou supprimez des points.',
      'pho.known': 'Déjà à l\'échelle : {size}', 'pho.check': 'Vous pouvez vérifier : touchez deux points et comparez la distance.', 'pho.need': 'Touchez deux points dont vous connaissez la distance réelle, puis saisissez-la.',
      'pho.dist': 'Distance {i}', 'pho.real': 'Longueur réelle ({u})', 'pho.measured': 'actuel {v}', 'pho.remove': 'Retirer', 'pho.addDist': 'Mesurer une distance', 'pho.addDist2': 'Ajouter une 2e distance (corrige les proportions)',
      'pho.tapA': 'Touchez le premier point.', 'pho.tapB': 'Touchez le second point.', 'pho.second': 'Mesurez la seconde dans une autre direction, par exemple une en largeur et une en hauteur.',
      'pho.err.parallel': 'Les deux distances ont des directions trop proches. Seule la taille est réglée, pas les proportions.', 'pho.err.inconsistent': 'Les deux distances ne concordent pas. Vérifiez points et longueurs. Seule la taille est réglée.',
      'pho.inset': 'Rentrer le contour de ({u})', 'pho.name': 'Nom', 'pho.name.ph': 'Chute', 'pho.qty': 'Quantité',
      'pho.result': '{size}, surface {area}', 'pho.noPhoto': 'La photo n\'est plus disponible. Vous pouvez changer la taille, la marge, le nom et la quantité.',
      'pho.err.scale': 'Donnez d\'abord la longueur réelle d\'une distance.', 'pho.err.inset': 'Il ne reste rien avec cette marge.', 'pho.err.range': 'Cette taille ne peut pas être juste. Vérifiez les distances.',
      'pho.discard': 'Fermer et perdre ce travail ?', 'pho.keep': 'Continuer', 'pho.lose': 'Fermer',
      'pho.canvas': 'Image. Glissez pour déplacer, molette ou pincement pour zoomer.',
    },
    es: {
      'pho.title': 'Chapa desde una foto', 'pho.editTitle': 'Editar chapa de foto', 'pho.close': 'Cerrar',
      'pho.step1': 'Foto', 'pho.step2': 'Enderezar', 'pho.step3': 'Contorno', 'pho.step4': 'Tamaño',
      'pho.back': 'Atrás', 'pho.next': 'Siguiente', 'pho.add': 'Añadir chapa', 'pho.save': 'Guardar',
      'pho.fit': 'Ajustar', 'pho.zoomIn': 'Acercar', 'pho.zoomOut': 'Alejar',
      'pho.choose': 'Elegir o hacer una foto', 'pho.drop': 'o suelte aquí una imagen', 'pho.other': 'Elegir otra foto',
      'pho.tips': 'Para el mejor resultado', 'pho.tip1': 'Póngase lo más en vertical posible sobre la pieza.', 'pho.tip2': 'Que se vea la pieza entera.',
      'pho.tip3': 'Use un fondo de otro color.', 'pho.tip4': '¿Sin esquinas rectas (un cuero)? Ponga encima una hoja A4 plana.',
      'pho.private': 'La foto se queda en este dispositivo.', 'pho.loading': 'Leyendo la foto…',
      'pho.err.read': 'Este archivo no se puede leer como imagen. Use un JPG o PNG.', 'pho.err.heic': 'Es una foto HEIC, que este navegador no puede leer. Guárdela o envíela como JPG y pruebe otra vez.',
      'pho.st.lead': 'Arrastre las cuatro esquinas sobre algo que sea rectangular de verdad y esté plano sobre la chapa.',
      'pho.ref': '¿Cuál es el rectángulo?', 'pho.ref.sheet': 'La propia chapa', 'pho.ref.a4': 'Hoja A4 (297 × 210 mm)', 'pho.ref.letter': 'Hoja Letter (11 × 8,5 in)', 'pho.ref.other': 'Otro rectángulo (baldosa, tablero)',
      'pho.ref.skip': 'Foto hecha justo desde arriba: omitir', 'pho.unknown': 'No sé el tamaño', 'pho.width': 'Ancho ({u})', 'pho.height': 'Alto ({u})', 'pho.turn': 'Intercambiar ancho y alto',
      'pho.preview': 'Enderezada', 'pho.err.cross': 'Las cuatro esquinas se cruzan o están en línea. Colóquelas alrededor del rectángulo.', 'pho.err.size': 'Indique ancho y alto, o marque "No sé el tamaño".',
      'pho.find': 'Buscar contorno', 'pho.points': 'Tocar puntos', 'pho.tol': 'Diferencia de color permitida', 'pho.more': 'Añadir un color',
      'pho.del': 'Borrar punto', 'pho.undo': 'Deshacer', 'pho.reset': 'Empezar de nuevo', 'pho.closeRing': 'Cerrar contorno',
      'pho.hint.find': 'Toque el material.', 'pho.hint.more': 'Toque una parte del material que aún falta.', 'pho.hint.found': 'Arrastre puntos para corregir. Toque un borde para añadir un punto. Toque en otro sitio del material para buscar de nuevo.',
      'pho.hint.draw': 'Toque las esquinas una a una alrededor del material. Toque el primer punto para cerrar.', 'pho.hint.edit': 'Arrastre puntos. Toque un borde para añadir un punto. Toque un punto y bórrelo.',
      'pho.err.none': 'No se encontró contorno ahí. Toque otro sitio o cambie la diferencia de color.', 'pho.err.outline': 'Haga primero el contorno.', 'pho.err.self': 'El contorno se cruza consigo mismo. Mueva o borre puntos.',
      'pho.known': 'Ya a escala: {size}', 'pho.check': 'Puede comprobarlo: toque dos puntos y compare la distancia.', 'pho.need': 'Toque dos puntos cuya distancia real conozca y escríbala.',
      'pho.dist': 'Distancia {i}', 'pho.real': 'Longitud real ({u})', 'pho.measured': 'ahora {v}', 'pho.remove': 'Quitar', 'pho.addDist': 'Medir una distancia', 'pho.addDist2': 'Añadir otra distancia (corrige las proporciones)',
      'pho.tapA': 'Toque el primer punto.', 'pho.tapB': 'Toque el segundo punto.', 'pho.second': 'Mida la segunda en otra dirección, por ejemplo una a lo ancho y otra a lo alto.',
      'pho.err.parallel': 'Las dos distancias van en direcciones demasiado parecidas. Solo se ajusta el tamaño, no las proporciones.', 'pho.err.inconsistent': 'Las dos distancias no concuerdan. Revise puntos y longitudes. Solo se ajusta el tamaño.',
      'pho.inset': 'Meter el contorno hacia dentro ({u})', 'pho.name': 'Nombre', 'pho.name.ph': 'Retal', 'pho.qty': 'Cantidad',
      'pho.result': '{size}, superficie {area}', 'pho.noPhoto': 'La foto ya no está disponible. Puede cambiar tamaño, margen, nombre y cantidad.',
      'pho.err.scale': 'Indique primero la longitud real de una distancia.', 'pho.err.inset': 'Con este margen no queda nada.', 'pho.err.range': 'Este tamaño no puede ser correcto. Revise las distancias.',
      'pho.discard': '¿Cerrar y perder este trabajo?', 'pho.keep': 'Seguir', 'pho.lose': 'Cerrar',
      'pho.canvas': 'Imagen. Arrastre para mover, rueda o pellizco para acercar.',
    },
  };
  if (root.I18n) for (const code in STRINGS) root.I18n.add(code, STRINGS[code]);

  // ---------- the dialog ----------
  const pictures = new Map(); // id -> canvas with the photo
  const T = (k, v) => (root.I18n ? root.I18n.t(k, v) : k);
  const MAX_PHOTO = 2000, TRACE_MAX = 1000, HANDLE = 22, EDGE = 14, A4 = { w: 297, h: 210 }, LETTER = { w: 279.4, h: 215.9 };
  let dom = null, S = null;

  const tpl = () =>
    '<div class="gm pho" role="dialog" aria-modal="true" aria-labelledby="phoTitle">' +
    '<div class="pho-head"><b id="phoTitle"></b><ol class="pho-steps">' +
    [1, 2, 3, 4].map((i) => '<li data-s="' + i + '"><span class="pho-n">' + i + '</span><span class="pho-l" data-i18n="pho.step' + i + '"></span></li>').join('') +
    '</ol><button type="button" class="icon pho-x" data-i18n-aria="pho.close" data-i18n-title="pho.close">×</button></div>' +
    '<div class="pho-body">' +
    '<div class="pho-stage"><canvas class="pho-cv" tabindex="0" data-i18n-aria="pho.canvas"></canvas>' +
    '<div class="pho-empty"><label class="pho-file"><input type="file" accept="image/*"><span class="pho-choose" data-i18n="pho.choose"></span></label><span class="muted" data-i18n="pho.drop"></span></div>' +
    '<div class="pho-zoom"><button type="button" class="ghost pho-zout" data-i18n-aria="pho.zoomOut" data-i18n-title="pho.zoomOut">−</button><button type="button" class="ghost pho-zin" data-i18n-aria="pho.zoomIn" data-i18n-title="pho.zoomIn">+</button><button type="button" class="ghost pho-zfit" data-i18n="pho.fit"></button></div></div>' +
    '<div class="pho-side">' +
    // 1
    '<section data-pane="1"><p class="pho-status" role="status"></p><label class="pho-file pho-again"><input type="file" accept="image/*"><span data-i18n="pho.other"></span></label>' +
    '<b data-i18n="pho.tips"></b><ul class="pho-tips"><li data-i18n="pho.tip1"></li><li data-i18n="pho.tip2"></li><li data-i18n="pho.tip3"></li><li data-i18n="pho.tip4"></li></ul><p class="muted" data-i18n="pho.private"></p></section>' +
    // 2
    '<section data-pane="2"><p data-i18n="pho.st.lead"></p><fieldset class="pho-refs"><legend data-i18n="pho.ref"></legend>' +
    ['sheet', 'a4', 'letter', 'other', 'skip'].map((r) => '<label class="pho-check"><input type="radio" name="phoRef" value="' + r + '"><span data-i18n="pho.ref.' + r + '"></span></label>').join('') +
    '</fieldset><div class="pho-sizes"><label class="pho-check"><input type="checkbox" class="pho-unknown"><span data-i18n="pho.unknown"></span></label>' +
    '<div class="pho-row"><label class="pho-field"><span class="pho-wl"></span><input type="text" inputmode="decimal" class="pho-w"></label><label class="pho-field"><span class="pho-hl"></span><input type="text" inputmode="decimal" class="pho-h"></label></div></div>' +
    '<button type="button" class="ghost pho-turn" data-i18n="pho.turn"></button>' +
    '<div class="pho-prevbox"><b data-i18n="pho.preview"></b><canvas class="pho-prev"></canvas></div></section>' +
    // 3
    '<section data-pane="3"><div class="pho-seg" role="radiogroup"><button type="button" role="radio" data-mode="find" data-i18n="pho.find"></button><button type="button" role="radio" data-mode="points" data-i18n="pho.points"></button></div>' +
    '<p class="pho-hint" role="status"></p><div class="pho-findbox"><label class="pho-field"><span data-i18n="pho.tol"></span><input type="range" class="pho-tol" min="4" max="50" step="1"></label><button type="button" class="ghost pho-more" data-i18n="pho.more"></button></div>' +
    '<div class="pho-tools"><button type="button" class="ghost pho-closering" data-i18n="pho.closeRing"></button><button type="button" class="ghost pho-del" data-i18n="pho.del"></button><button type="button" class="ghost pho-undo" data-i18n="pho.undo"></button><button type="button" class="ghost pho-reset" data-i18n="pho.reset"></button></div></section>' +
    // 4
    '<section data-pane="4"><p class="pho-nophoto" data-i18n="pho.noPhoto"></p><p class="pho-known"></p><p class="pho-lead4"></p><p class="pho-tap" role="status"></p><div class="pho-pairs"></div><p class="pho-warn" role="status"></p>' +
    '<button type="button" class="ghost pho-adddist"></button>' +
    '<label class="pho-field"><span class="pho-il"></span><input type="text" inputmode="decimal" class="pho-inset"></label>' +
    '<div class="pho-row"><label class="pho-field pho-grow"><span data-i18n="pho.name"></span><input type="text" class="pho-name" maxlength="80" data-i18n-placeholder="pho.name.ph"></label>' +
    '<label class="pho-field"><span data-i18n="pho.qty"></span><input type="number" class="pho-qty" min="1" max="999" step="1"></label></div>' +
    '<p class="pho-result" role="status"></p></section>' +
    '</div></div>' +
    '<div class="pho-foot"><button type="button" class="ghost pho-back" data-i18n="pho.back"></button><span class="pho-msg" role="status"></span><button type="button" class="primary pho-next"></button></div>' +
    '<div class="pho-confirm" hidden><div role="alertdialog" aria-labelledby="phoConfirm"><p id="phoConfirm" data-i18n="pho.discard"></p><button type="button" class="ghost pho-keep" data-i18n="pho.keep"></button><button type="button" class="dark pho-lose" data-i18n="pho.lose"></button></div></div>' +
    '</div>';

  function build() {
    const back = document.createElement('div');
    back.className = 'gm-back pho-back-layer'; back.hidden = true;
    back.innerHTML = tpl(); // static markup of our own only; user text goes in with textContent / value
    document.body.appendChild(back);
    const q = (s) => back.querySelector(s), qa = (s) => [...back.querySelectorAll(s)];
    dom = { back, box: q('.pho'), title: q('#phoTitle'), steps: qa('.pho-steps li'), panes: qa('[data-pane]'), stage: q('.pho-stage'), cv: q('.pho-cv'), empty: q('.pho-empty'), zoom: q('.pho-zoom'),
      status: q('.pho-status'), again: q('.pho-again'), refs: qa('input[name=phoRef]'), sizes: q('.pho-sizes'), unknown: q('.pho-unknown'), w: q('.pho-w'), h: q('.pho-h'), turn: q('.pho-turn'), prevbox: q('.pho-prevbox'), prev: q('.pho-prev'),
      modes: qa('[data-mode]'), hint: q('.pho-hint'), findbox: q('.pho-findbox'), tol: q('.pho-tol'), more: q('.pho-more'), closering: q('.pho-closering'), del: q('.pho-del'), undo: q('.pho-undo'), reset: q('.pho-reset'),
      nophoto: q('.pho-nophoto'), known: q('.pho-known'), lead4: q('.pho-lead4'), tap: q('.pho-tap'), pairs: q('.pho-pairs'), warn: q('.pho-warn'), adddist: q('.pho-adddist'), inset: q('.pho-inset'), name: q('.pho-name'), qty: q('.pho-qty'), result: q('.pho-result'),
      back1: q('.pho-back'), msg: q('.pho-msg'), next: q('.pho-next'), confirm: q('.pho-confirm'), keep: q('.pho-keep') };

    q('.pho-x').addEventListener('click', () => askClose());
    dom.keep.addEventListener('click', () => { dom.confirm.hidden = true; dom.next.focus(); });
    q('.pho-lose').addEventListener('click', () => close());
    dom.back1.addEventListener('click', () => go(S.step - 1));
    dom.next.addEventListener('click', () => forward());
    for (const i of qa('.pho-file input')) i.addEventListener('change', () => { const f = i.files[0]; i.value = ''; if (f) load(f); });
    for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      back.addEventListener(type, (e) => { // the app behind the dialog must not take the file
        e.preventDefault(); e.stopPropagation();
        if (type === 'drop' && S && S.step === 1 && !S.noPhoto && e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
      });
    }
    for (const r of dom.refs) r.addEventListener('change', () => { S.ref = r.value; S.turn = false; rectChanged(); });
    dom.unknown.addEventListener('change', () => { S.unknown[S.ref] = dom.unknown.checked; rectChanged(); });
    for (const [el, key] of [[dom.w, 'w'], [dom.h, 'h']]) el.addEventListener('input', () => {
      S.size[S.ref][key] = root.Units.parse(el.value.replace(',', '.'));
      if (el.value) S.unknown[S.ref] = dom.unknown.checked = false;
      rectChanged(true);
    });
    dom.turn.addEventListener('click', () => { S.turn = !S.turn; rectChanged(); });
    for (const b of dom.modes) b.addEventListener('click', () => { S.mode = b.dataset.mode; S.addColour = false; S.note = ''; render(); });
    dom.more.addEventListener('click', () => { S.addColour = !S.addColour; render(); });
    dom.tol.addEventListener('input', () => {
      S.tol = +dom.tol.value;
      if (!S.seeds.length || S.traceQueued) return;
      if (!S.tolUndo) { remember(); S.tolUndo = true; }
      S.traceQueued = true;
      requestAnimationFrame(() => { if (S) { S.traceQueued = false; runTrace(); render(); } });
    });
    dom.tol.addEventListener('change', () => { if (S) S.tolUndo = false; });
    dom.closering.addEventListener('click', () => { if (S.outline.length >= 3) { remember(); S.closed = true; S.auto = false; render(); } });
    dom.del.addEventListener('click', () => deletePoint());
    dom.undo.addEventListener('click', () => undo());
    dom.reset.addEventListener('click', () => { remember(); S.outline = []; S.closed = false; S.seeds = []; S.sel = -1; S.auto = false; S.addColour = false; S.note = ''; render(); });
    dom.adddist.addEventListener('click', () => { S.tapping = { a: null }; render(); });
    dom.inset.addEventListener('input', () => { const v = root.Units.parse(dom.inset.value.replace(',', '.')); S.inset = v > 0 ? v : 0; renderResult(); draw(); });
    dom.name.addEventListener('input', () => { S.name = dom.name.value; S.dirty = true; });
    dom.qty.addEventListener('input', () => { S.qty = Math.max(1, Math.round(+dom.qty.value) || 1); S.dirty = true; });

    q('.pho-zin').addEventListener('click', () => zoomAt(dom.cv.clientWidth / 2, dom.cv.clientHeight / 2, 1.4));
    q('.pho-zout').addEventListener('click', () => zoomAt(dom.cv.clientWidth / 2, dom.cv.clientHeight / 2, 1 / 1.4));
    q('.pho-zfit').addEventListener('click', () => { fit(); draw(); });
    dom.cv.addEventListener('wheel', (e) => { e.preventDefault(); const p = local(e); zoomAt(p[0], p[1], Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    dom.cv.addEventListener('pointerdown', onDown);
    dom.cv.addEventListener('pointermove', onMove);
    dom.cv.addEventListener('pointerup', onUp);
    dom.cv.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey, true);
    if (root.ResizeObserver) new ResizeObserver(() => { if (S) resize(); }).observe(dom.stage);
    else window.addEventListener('resize', () => { if (S) resize(); });
    if (root.I18n) root.I18n.onChange(() => { if (S) { root.I18n.apply(dom.back); render(); } });
  }

  function onKey(e) {
    if (!S) return;
    e.stopPropagation(); // the app's own shortcuts stay out while the dialog is open
    const tag = e.target && e.target.tagName;
    const typing = tag === 'INPUT' && !['radio', 'checkbox', 'range', 'file'].includes(e.target.type);
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!dom.confirm.hidden) { dom.confirm.hidden = true; dom.next.focus(); }
      else if (S.tapping) { S.tapping = null; render(); }
      else if (S.step > 1 && !S.noPhoto) go(S.step - 1);
      else askClose();
    } else if (e.key === 'Tab') { // focus stays in the dialog
      const scope = dom.confirm.hidden ? dom.box : dom.confirm;
      const list = [...scope.querySelectorAll('button, input, canvas[tabindex]')].filter((el) => !el.disabled && el.getClientRects().length && (el.type !== 'radio' || el.checked));
      if (!list.length) return;
      const i = list.indexOf(document.activeElement), n = list.length;
      e.preventDefault();
      list[i < 0 ? 0 : (i + (e.shiftKey ? n - 1 : 1)) % n].focus();
    } else if (!dom.confirm.hidden) return;
    else if (S.step === 3 && !typing && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deletePoint(); }
    else if (S.step === 3 && !typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if (e.key === 'Enter' && !e.isComposing && tag !== 'BUTTON' && tag !== 'INPUT') { e.preventDefault(); forward(); }
    else if (e.key === 'Enter' && typing) { e.preventDefault(); e.target.blur(); }
  }

  // ----- opening and closing -----
  function fresh(opts) {
    return { opts, step: 1, id: null, photo: null, photoData: null, noPhoto: false, corners: null, ref: 'sheet', turn: false,
      size: { sheet: { w: NaN, h: NaN }, other: { w: NaN, h: NaN } }, unknown: { sheet: true, other: true },
      rect: null, view: null, viewKey: '', mode: null, outline: [], closed: false, auto: false, seeds: [], tol: 14, sel: -1, stack: [],
      pairs: [], tapping: null, stored: null, inset: 0, name: opts.name || '', qty: opts.qty || 1, note: '', addColour: false, dirty: false,
      cam: { k: 1, x: 0, y: 0 }, pointers: new Map(), drag: null, pinch: null, status: '', loading: 0 };
  }
  function open(opts, onDone) {
    if (!dom) build();
    if (S) close();
    opts = opts || {};
    S = fresh(opts);
    S.done = onDone;
    S.opener = document.activeElement;
    const p = opts.p;
    if (p) {
      S.inset = p.inset || 0; S.tol = p.tol || 14; S.ref = p.ref || 'sheet'; S.turn = !!p.turn; S.auto = !!p.auto;
      for (const k of ['sheet', 'other']) {
        if (p.size && p.size[k]) S.size[k] = { w: p.size[k].w || NaN, h: p.size[k].h || NaN };
        if (p.unknown && k in p.unknown) S.unknown[k] = !!p.unknown[k];
      }
      const pic = pictures.get(p.id);
      if (pic) {
        S.id = p.id; S.photo = pic; S.corners = copy(p.corners); S.outline = copy(p.outline || []); S.closed = S.outline.length > 2;
        S.seeds = copy(p.seeds || []); S.pairs = copy(p.pairs || []); S.mode = 'points';
        S.step = 3;
      } else if (p.mm) {
        S.noPhoto = true; S.outline = copy(p.mm); S.closed = true; S.stored = true; S.step = 4;
      }
    }
    dom.confirm.hidden = true;
    dom.name.value = S.name; dom.qty.value = S.qty; dom.tol.value = S.tol;
    dom.inset.value = S.inset ? root.Units.inp(S.inset, 2) : '0';
    dom.back.hidden = false;
    if (root.I18n) root.I18n.apply(dom.back);
    if (S.step === 3) { makeRect(); ensureView(); }
    render(); resize(); fit(); draw();
    (S.step === 1 ? dom.empty.querySelector('input') : dom.next).focus();
  }
  function copy(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function askClose() {
    if (S.dirty) { dom.confirm.hidden = false; dom.keep.focus(); } else close();
  }
  function close() {
    if (!S) return;
    const o = S.opener;
    S = null;
    dom.back.hidden = true;
    dom.cv.width = dom.cv.height = 1;
    if (o && o.focus && document.contains(o)) o.focus();
  }

  // ----- the photo -----
  async function decode(file) {
    if (root.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* try an <img> */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { URL.revokeObjectURL(url); }
  }
  async function load(file) {
    const st = S, ticket = ++st.loading;
    st.status = T('pho.loading'); render();
    let bmp = null;
    try { bmp = await decode(file); } catch (e) { bmp = null; }
    if (S !== st || st.loading !== ticket) return;
    if (!bmp || !(bmp.width > 0)) {
      st.status = T(/\.(heic|heif)$/i.test(file.name || '') || /hei[cf]/i.test(file.type || '') ? 'pho.err.heic' : 'pho.err.read');
      st.bad = true; render(); return;
    }
    const k = Math.min(1, MAX_PHOTO / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    const w = c.width, h = c.height;
    Object.assign(st, { status: '', bad: false, photo: c, photoData: null, id: 'ph' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      corners: [[w * 0.25, h * 0.25], [w * 0.75, h * 0.25], [w * 0.75, h * 0.75], [w * 0.25, h * 0.75]],
      outline: [], closed: false, auto: false, seeds: [], pairs: [], stack: [], sel: -1, view: null, viewKey: '', rect: null, mode: null, dirty: true });
    pictures.set(st.id, c);
    go(2);
  }

  // ----- rectangle and straightened picture -----
  function refSize() {
    if (S.ref === 'a4') return A4;
    if (S.ref === 'letter') return LETTER;
    if (S.ref === 'skip' || S.unknown[S.ref]) return null;
    const s = S.size[S.ref];
    return s.w > 0 && s.h > 0 ? s : null;
  }
  const sizeMissing = () => (S.ref === 'sheet' || S.ref === 'other') && !S.unknown[S.ref] && !refSize();
  const known = () => !!(S.rect && S.rect.known);
  function makeRect() {
    if (S.noPhoto) return;
    if (S.ref === 'skip') S.rect = { H: [1, 0, 0, 0, 1, 0, 0, 0, 1], w: S.photo.width, h: S.photo.height, known: false, skip: true };
    else S.rect = rectify(S.corners, refSize(), S.photo.width, S.photo.height, S.turn);
  }
  function rectChanged(typing) {
    S.dirty = true;
    makeRect();
    render(typing);
    draw();
    preview();
  }
  // what part of the plane the whole photo covers, stopping well before the horizon
  function planeBounds() {
    const { H, w, h } = S.rect, iw = S.photo.width, ih = S.photo.height;
    if (S.rect.skip) return { x0: 0, y0: 0, x1: iw, y1: ih, min: 0 };
    let cx = 0, cy = 0;
    for (const c of S.corners) { cx += c[0] / 4; cy += c[1] / 4; }
    const den = (p) => H[6] * p[0] + H[7] * p[1] + H[8], d0 = den([cx, cy]), min = 0.3;
    let poly = [[0, 0], [iw, 0], [iw, ih], [0, ih]];
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], da = den(a) / d0 - min, db = den(b) / d0 - min;
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) out.push([a[0] + (b[0] - a[0]) * da / (da - db), a[1] + (b[1] - a[1]) * da / (da - db)]);
    }
    const pts = out.map((p) => applyH(H, p)).concat([[0, 0], [w, h]]);
    const b = Geo.bbox(pts);
    return { x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY, min: min * d0 };
  }
  // straightened picture, at most maxSide wide or high: every output pixel looks up its place in the photo
  function warp(maxSide) {
    const b = planeBounds(), bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    const c = orderCorners(S.corners) || S.corners;
    const native = (len(c[0], c[1]) + len(c[1], c[2]) + len(c[2], c[3]) + len(c[3], c[0])) / (2 * (S.rect.w + S.rect.h));
    const s = S.rect.skip ? Math.min(1, maxSide / Math.max(bw, bh)) : Math.min(maxSide / Math.max(bw, bh), Math.sqrt(2.6e6 / (bw * bh)), native * 1.5);
    const W = Math.max(1, Math.round(bw * s)), H = Math.max(1, Math.round(bh * s));
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    if (S.rect.skip) g.drawImage(S.photo, 0, 0, W, H);
    else {
      if (!S.photoData) S.photoData = S.photo.getContext('2d').getImageData(0, 0, S.photo.width, S.photo.height);
      const src = S.photoData.data, iw = S.photo.width, ih = S.photo.height, out = g.createImageData(W, H), d = out.data;
      const M = invert(S.rect.H), H0 = S.rect.H, sign = b.min < 0 ? -1 : 1;
      for (let y = 0, o = 0; y < H; y++) {
        const v = b.y0 + (y + 0.5) / s;
        for (let x = 0; x < W; x++, o += 4) {
          const u = b.x0 + (x + 0.5) / s;
          const q = M[6] * u + M[7] * v + M[8];
          const px = (M[0] * u + M[1] * v + M[2]) / q - 0.5, py = (M[3] * u + M[4] * v + M[5]) / q - 0.5;
          if (!(px >= -0.5 && py >= -0.5 && px <= iw - 0.5 && py <= ih - 0.5) || (H0[6] * (px + 0.5) + H0[7] * (py + 0.5) + H0[8]) * sign < b.min * sign) continue;
          const x0 = Math.max(0, Math.floor(px)), y0 = Math.max(0, Math.floor(py)), x1 = Math.min(iw - 1, x0 + 1), y1 = Math.min(ih - 1, y0 + 1);
          const fx = Math.max(0, px - x0), fy = Math.max(0, py - y0);
          const i00 = (y0 * iw + x0) * 4, i10 = (y0 * iw + x1) * 4, i01 = (y1 * iw + x0) * 4, i11 = (y1 * iw + x1) * 4;
          for (let k = 0; k < 3; k++) d[o + k] = (src[i00 + k] * (1 - fx) + src[i10 + k] * fx) * (1 - fy) + (src[i01 + k] * (1 - fx) + src[i11 + k] * fx) * fy;
          d[o + 3] = 255;
        }
      }
      g.putImageData(out, 0, 0);
    }
    return { cv, s, x0: b.x0, y0: b.y0 };
  }
  function ensureView() {
    if (S.noPhoto || !S.rect) return;
    const key = S.id + JSON.stringify([S.rect.H]);
    if (S.viewKey === key) return;
    S.view = warp(1800); S.viewKey = key; S.traceData = null;
  }
  let previewQueued = false;
  function preview() {
    if (previewQueued) return;
    previewQueued = true;
    requestAnimationFrame(() => {
      previewQueued = false;
      if (!S || S.step !== 2 || !S.rect || sizeMissing()) return;
      const v = warp(360);
      dom.prev.width = v.cv.width; dom.prev.height = v.cv.height;
      dom.prev.getContext('2d').drawImage(v.cv, 0, 0);
    });
  }

  // photo px <-> plane <-> the picture on screen ("world"); without a photo all three are mm
  const toPlane = (p) => (S.noPhoto ? p : applyH(S.rect.H, p));
  const planeToWorld = (p) => (S.noPhoto ? p : [(p[0] - S.view.x0) * S.view.s, (p[1] - S.view.y0) * S.view.s]);
  const toWorld = (p) => (S.step === 2 ? p : planeToWorld(toPlane(p)));
  function fromWorld(w) {
    if (S.step === 2 || S.noPhoto) return w;
    return applyH(invert(S.rect.H), [w[0] / S.view.s + S.view.x0, w[1] / S.view.s + S.view.y0]);
  }
  function worldBox() {
    if (S.noPhoto) { const b = Geo.bbox(S.outline); return { x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY }; }
    if (S.step === 1 || !S.photo) return null;
    if (S.step === 2) return { x0: 0, y0: 0, x1: S.photo.width, y1: S.photo.height };
    return S.view ? { x0: 0, y0: 0, x1: S.view.cv.width, y1: S.view.cv.height } : null;
  }

  // ----- steps -----
  function problem() { // why Next / Add is off, or ''
    if (S.step === 1) return S.photo ? '' : ' ';
    if (S.step === 2) {
      if (S.ref !== 'skip' && !quadOk(S.corners)) return T('pho.err.cross');
      return sizeMissing() ? T('pho.err.size') : '';
    }
    if (S.step === 3) {
      if (!S.closed || S.outline.length < 3) return T('pho.err.outline');
      return selfIntersects(S.outline.map(toPlane)) ? T('pho.err.self') : '';
    }
    const r = result();
    return r.error ? T(r.error) : '';
  }
  function forward() {
    if (!S || problem()) return;
    if (S.step < 4) { go(S.step + 1); return; }
    const r = result(), mm = S.outline.map((p) => { const q = toPlane(p); return [Math.round(q[0] * r.sx * 100) / 100, Math.round(q[1] * r.sy * 100) / 100]; });
    const base = S.noPhoto ? S.opts.p : null;
    const p = base ? Object.assign(copy(base), { inset: S.inset, mm }) : {
      id: S.id, corners: round(S.corners), ref: S.ref, turn: S.turn, size: copy(S.size), unknown: copy(S.unknown),
      outline: round(S.outline), auto: S.auto, seeds: round(S.seeds), tol: S.tol, pairs: copy(S.pairs), inset: S.inset, mm,
    };
    const name = S.name.trim() || T('pho.name.ph');
    const out = { kind: 'photo', p, rings: r.sheet.rings, w: r.sheet.w, h: r.sheet.h, qty: S.qty, name };
    const done = S.done;
    close();
    if (done) done(out);
  }
  const round = (pts) => pts.map((p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]);

  function go(step) {
    step = Math.min(4, Math.max(1, step));
    if (S.noPhoto) step = 4;
    const from = S.step;
    S.step = step; S.sel = -1; S.tapping = null; S.addColour = false; S.note = ''; S.drag = null; S.pinch = null; S.pointers.clear(); S.dirty = S.dirty || step !== from && !S.noPhoto && !S.opts.p;
    if (step >= 3 && !S.noPhoto) {
      makeRect();
      ensureView();
      // the sheet is the rectangle: the outline starts as its four corners (and follows them until it is changed)
      if (S.ref === 'sheet' && (S.auto || !S.outline.length)) { S.outline = copy(orderCorners(S.corners)); S.closed = true; S.auto = true; }
      else if (S.ref !== 'sheet' && S.auto) { S.outline = []; S.closed = false; S.auto = false; }
      if (!S.mode || from === 2) S.mode = S.closed ? 'points' : 'find';
    }
    if (step === 4 && !S.noPhoto && !known() && !S.pairs.some((p) => p.d > 0) && !S.pairs.length) S.tapping = { a: null };
    render(); resize(); fit(); draw();
    if (step === 2) preview();
  }

  // ----- outline -----
  const snapshot = () => JSON.stringify([S.outline, S.closed, S.seeds, S.auto]);
  function remember(s) {
    S.stack.push(s || snapshot());
    if (S.stack.length > 60) S.stack.shift();
    S.dirty = true;
  }
  function undo() {
    if (!S.stack.length) return;
    [S.outline, S.closed, S.seeds, S.auto] = JSON.parse(S.stack.pop());
    S.sel = -1; S.note = ''; render();
  }
  function deletePoint() {
    if (S.sel < 0 || S.sel >= S.outline.length) return;
    remember();
    S.outline.splice(S.sel, 1);
    if (S.outline.length < 3) S.closed = false;
    S.auto = false; S.sel = -1; render();
  }
  function traceImage() {
    if (!S.traceData) {
      const v = S.view.cv, k = Math.min(1, TRACE_MAX / Math.max(v.width, v.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(v.width * k)); c.height = Math.max(1, Math.round(v.height * k));
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(v, 0, 0, c.width, c.height);
      S.traceData = { img: g.getImageData(0, 0, c.width, c.height), k: c.width / v.width };
    }
    return S.traceData;
  }
  function runTrace() {
    const { img, k } = traceImage();
    const seeds = S.seeds.map((s) => toWorld(s)).map((w) => [w[0] * k, w[1] * k]);
    const r = seeds.length ? trace(img, seeds[0][0], seeds[0][1], S.tol, seeds.slice(1)) : null;
    if (!r) { S.note = T('pho.err.none'); return false; }
    const poly = simplify(r.polygon, 1.3, 200);
    S.outline = poly.map((p) => fromWorld([p[0] / k, p[1] / k]));
    S.closed = true; S.auto = false; S.sel = -1; S.note = '';
    return true;
  }
  function findAt(world) {
    const before = snapshot(), p = fromWorld(world);
    if (S.addColour && S.seeds.length) S.seeds.push(p); else S.seeds = [p];
    if (runTrace()) remember(before); else S.seeds = JSON.parse(before)[2];
    S.addColour = false;
    render();
  }

  // ----- scale and result -----
  const planePairs = () => S.pairs.map((p) => { const a = toPlane(p.a), b = toPlane(p.b); return { dx: b[0] - a[0], dy: b[1] - a[1], d: p.d }; });
  function scale() {
    const s = solveScale(planePairs());
    if (s) return s;
    return known() || S.noPhoto ? { sx: 1, sy: 1 } : null;
  }
  function result() {
    const s = scale();
    if (!s) return { error: 'pho.err.scale' };
    if (!S.closed || S.outline.length < 3) return { error: 'pho.err.outline' };
    const sheet = finish(S.outline.map(toPlane), { sx: s.sx, sy: s.sy, inset: S.inset });
    if (!sheet) return { error: 'pho.err.inset' };
    if (!(Math.max(sheet.w, sheet.h) < 100000 && Math.max(sheet.w, sheet.h) > 1)) return { error: 'pho.err.range' };
    return { sheet, sx: s.sx, sy: s.sy, warn: s.error };
  }

  // ----- the side panel -----
  function render(typing) {
    if (!S) return;
    const U = root.Units, u = U.label(), st = S.step;
    dom.title.textContent = T(S.opts.edit || S.opts.p ? 'pho.editTitle' : 'pho.title');
    dom.box.dataset.step = st;
    dom.steps.forEach((li, i) => {
      li.classList.toggle('on', i + 1 === st); li.classList.toggle('done', i + 1 < st);
      if (i + 1 === st) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
    });
    for (const p of dom.panes) p.hidden = +p.dataset.pane !== st;
    dom.empty.hidden = !(st === 1 && !S.photo);
    dom.cv.hidden = !dom.empty.hidden;
    dom.zoom.hidden = st === 1;
    if (st === 1) {
      dom.status.textContent = S.status;
      dom.status.classList.toggle('bad', !!S.bad);
      dom.again.hidden = !S.photo;
    } else if (st === 2) {
      for (const r of dom.refs) r.checked = r.value === S.ref;
      const sized = S.ref === 'sheet' || S.ref === 'other';
      dom.sizes.hidden = !sized;
      if (sized) {
        dom.unknown.checked = !!S.unknown[S.ref];
        dom.box.querySelector('.pho-wl').textContent = T('pho.width', { u });
        dom.box.querySelector('.pho-hl').textContent = T('pho.height', { u });
        if (!typing) for (const [el, k] of [[dom.w, 'w'], [dom.h, 'h']]) el.value = S.size[S.ref][k] > 0 ? U.inp(S.size[S.ref][k], 1) : '';
      }
      dom.turn.hidden = !(S.ref !== 'skip' && refSize());
      makeRect();
      dom.prevbox.hidden = S.ref === 'skip' || !S.rect || sizeMissing();
    } else if (st === 3) {
      for (const b of dom.modes) { const on = b.dataset.mode === S.mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
      dom.findbox.hidden = S.mode !== 'find';
      dom.more.hidden = !S.seeds.length;
      dom.more.classList.toggle('on', S.addColour);
      dom.more.setAttribute('aria-pressed', S.addColour);
      dom.hint.textContent = S.note || T(S.addColour ? 'pho.hint.more' : S.mode === 'find' ? (S.closed ? 'pho.hint.found' : 'pho.hint.find') : (S.closed ? 'pho.hint.edit' : 'pho.hint.draw'));
      dom.hint.classList.toggle('bad', !!S.note);
      dom.closering.hidden = S.closed || S.outline.length < 3;
      dom.del.disabled = S.sel < 0;
      dom.undo.disabled = !S.stack.length;
      dom.reset.disabled = !S.outline.length && !S.seeds.length;
    } else {
      dom.nophoto.hidden = !S.noPhoto;
      dom.known.hidden = !(known() && !S.noPhoto);
      if (known()) dom.known.textContent = T('pho.known', { size: U.size(S.rect.w, S.rect.h) });
      dom.lead4.textContent = T(known() || S.noPhoto ? 'pho.check' : 'pho.need');
      dom.tap.hidden = !S.tapping;
      if (S.tapping) dom.tap.textContent = T(S.tapping.a ? 'pho.tapB' : 'pho.tapA') + (S.pairs.length ? ' ' + T('pho.second') : '');
      dom.adddist.hidden = !!S.tapping || S.pairs.length >= 2;
      dom.adddist.textContent = T(S.pairs.length ? 'pho.addDist2' : 'pho.addDist');
      dom.box.querySelector('.pho-il').textContent = T('pho.inset', { u });
      if (!typing) renderPairs();
    }
    renderResult(true);
    dom.back1.hidden = st === 1 || S.noPhoto;
    dom.next.textContent = T(st < 4 ? 'pho.next' : S.opts.edit || S.opts.p ? 'pho.save' : 'pho.add');
    draw();
  }
  function renderPairs() {
    const U = root.Units;
    dom.pairs.textContent = '';
    S.pairs.forEach((pair, i) => {
      const row = document.createElement('div'); row.className = 'pho-pair';
      const title = document.createElement('b'); title.textContent = T('pho.dist', { i: i + 1 });
      const now = document.createElement('span'); now.className = 'muted pho-now';
      const lab = document.createElement('label'); lab.className = 'pho-field';
      const cap = document.createElement('span'); cap.textContent = T('pho.real', { u: U.label() });
      const inp = document.createElement('input'); inp.type = 'text'; inp.inputMode = 'decimal';
      inp.value = pair.d > 0 ? U.inp(pair.d, 2) : '';
      inp.addEventListener('input', () => { const v = U.parse(inp.value.replace(',', '.')); pair.d = v > 0 ? v : 0; S.dirty = true; renderResult(); draw(); });
      const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'ghost'; rm.textContent = T('pho.remove');
      rm.addEventListener('click', () => { S.pairs.splice(i, 1); S.dirty = true; S.tapping = null; render(); });
      lab.append(cap, inp);
      row.append(title, now, lab, rm);
      dom.pairs.appendChild(row);
    });
  }
  function renderResult() {
    if (!S) return;
    const U = root.Units;
    let why = S.step === 1 ? (S.photo ? '' : ' ') : '';
    if (S.step === 4) {
      const r = result();
      why = r.error ? T(r.error) : '';
      dom.result.textContent = r.sheet ? T('pho.result', { size: U.size(r.sheet.w, r.sheet.h), area: U.area(r.sheet.area) }) : '';
      dom.warn.textContent = r.warn ? T('pho.err.' + r.warn) : '';
      dom.warn.hidden = !r.warn;
      const s = scale();
      planePairs().forEach((p, i) => {
        const el = dom.pairs.children[i];
        if (el) el.querySelector('.pho-now').textContent = s ? T('pho.measured', { v: U.fmtU(Math.hypot(p.dx * s.sx, p.dy * s.sy)) }) : '';
      });
    } else if (S.step > 1) why = problem();
    dom.next.disabled = !!why;
    dom.msg.textContent = why.trim();
  }

  // ----- the canvas -----
  function resize() {
    const r = dom.stage.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
    if (dom.cv.width === w && dom.cv.height === h) return;
    const first = dom.cv.width <= 1;
    dom.cv.width = w; dom.cv.height = h;
    if (first || S.fitted) fit();
    draw();
  }
  function fit() {
    const b = worldBox();
    if (!b) return;
    const W = dom.cv.clientWidth || dom.stage.clientWidth || 300, H = dom.cv.clientHeight || dom.stage.clientHeight || 300;
    const k = Math.min((W - 36) / (b.x1 - b.x0 || 1), (H - 36) / (b.y1 - b.y0 || 1));
    S.cam = { k: k > 0 ? k : 1, x: 0, y: 0 };
    S.cam.x = W / 2 - (b.x0 + b.x1) / 2 * S.cam.k; S.cam.y = H / 2 - (b.y0 + b.y1) / 2 * S.cam.k;
    S.fitted = true;
  }
  const toScreen = (w) => [w[0] * S.cam.k + S.cam.x, w[1] * S.cam.k + S.cam.y];
  const fromScreen = (s) => [(s[0] - S.cam.x) / S.cam.k, (s[1] - S.cam.y) / S.cam.k];
  const local = (e) => { const r = dom.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function zoomAt(x, y, f) {
    const b = worldBox();
    if (!b) return;
    const min = 0.4 * Math.min(dom.cv.clientWidth / (b.x1 - b.x0), dom.cv.clientHeight / (b.y1 - b.y0));
    const k = Math.min(60, Math.max(min, S.cam.k * f));
    S.cam.x = x - (x - S.cam.x) * k / S.cam.k; S.cam.y = y - (y - S.cam.y) * k / S.cam.k; S.cam.k = k;
    S.fitted = false;
    draw();
  }

  // what a point under the pointer is: a handle that can be dragged
  function handles() {
    const out = [];
    if (S.step === 2) { if (S.ref !== 'skip') S.corners.forEach((p, i) => out.push({ type: 'corner', i, s: toScreen(p) })); return out; }
    if (S.step === 3) S.outline.forEach((p, i) => out.push({ type: 'point', i, s: toScreen(toWorld(p)) }));
    if (S.step === 4) S.pairs.forEach((p, i) => { out.push({ type: 'a', i, s: toScreen(toWorld(p.a)) }); out.push({ type: 'b', i, s: toScreen(toWorld(p.b)) }); });
    return out;
  }
  function hit(at, radius) {
    let best = null, d = radius;
    for (const h of handles()) { const k = len(h.s, at); if (k <= d) { d = k; best = h; } }
    return best;
  }
  function getPoint(h) { return h.type === 'corner' ? S.corners[h.i] : h.type === 'point' ? S.outline[h.i] : S.pairs[h.i][h.type]; }
  function setPoint(h, p) { if (h.type === 'corner') S.corners[h.i] = p; else if (h.type === 'point') S.outline[h.i] = p; else S.pairs[h.i][h.type] = p; }

  function onDown(e) {
    if (!S || S.step === 1 || (e.pointerType === 'mouse' && e.button > 1)) return;
    e.preventDefault();
    dom.cv.focus({ preventScroll: true });
    try { dom.cv.setPointerCapture(e.pointerId); } catch (x) { /* a pointer that is already gone */ }
    const at = local(e);
    S.pointers.set(e.pointerId, at);
    if (S.pointers.size === 2) { // pinch: a point already being dragged goes back
      const d = S.drag;
      if (d && d.h && d.moved) setPoint(d.h, d.from);
      S.drag = null;
      const [a, b] = [...S.pointers.values()];
      S.pinch = { d: len(a, b), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
      draw();
      return;
    }
    if (S.pointers.size > 2) return;
    const h = e.button === 1 ? null : hit(at, HANDLE);
    S.drag = { at, last: at, moved: false, h, from: h ? getPoint(h).slice() : null, before: S.step === 3 ? snapshot() : null,
      off: h ? [h.s[0] - at[0], h.s[1] - at[1]] : [0, 0] };
    if (h) draw();
  }
  function onMove(e) {
    if (!S || !S.pointers.has(e.pointerId)) return;
    const at = local(e);
    S.pointers.set(e.pointerId, at);
    if (S.pinch) {
      if (S.pointers.size < 2) return;
      const [a, b] = [...S.pointers.values()], d = len(a, b), m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      S.cam.x += m[0] - S.pinch.m[0]; S.cam.y += m[1] - S.pinch.m[1];
      zoomAt(m[0], m[1], S.pinch.d > 0 ? d / S.pinch.d : 1);
      S.pinch = { d, m };
      return;
    }
    const g = S.drag;
    if (!g) return;
    const slop = g.h && g.h.type === 'corner' ? 0.5 : e.pointerType === 'mouse' ? 3 : 8; // a corner has no tap: small corrections count
    if (!g.moved && len(g.at, at) < slop) return;
    g.moved = true;
    if (g.h) {
      const b = worldBox();
      let w = fromScreen([at[0] + g.off[0], at[1] + g.off[1]]);
      w = [Math.min(b.x1, Math.max(b.x0, w[0])), Math.min(b.y1, Math.max(b.y0, w[1]))];
      setPoint(g.h, fromWorld(w));
      if (g.h.type === 'corner') { S.dirty = true; renderResult(); preview(); }
      else if (g.h.type === 'point') { S.auto = false; S.sel = g.h.i; }
      else { S.dirty = true; renderResult(); }
    } else {
      S.cam.x += at[0] - g.last[0]; S.cam.y += at[1] - g.last[1];
      S.fitted = false;
    }
    g.last = at;
    draw();
  }
  function onUp(e) {
    if (!S || !S.pointers.has(e.pointerId)) return;
    S.pointers.delete(e.pointerId);
    if (S.pinch) { if (!S.pointers.size) S.pinch = null; return; }
    const g = S.drag;
    S.drag = null;
    if (!g) return;
    if (e.type === 'pointercancel') { if (g.h && g.moved) setPoint(g.h, g.from); render(); return; }
    if (g.moved) {
      if (g.h && g.h.type === 'point') remember(g.before);
      render();
    } else tap(g);
  }
  function tap(g) {
    const at = g.at, world = fromScreen(at), b = worldBox(), inside = world[0] >= b.x0 && world[0] <= b.x1 && world[1] >= b.y0 && world[1] <= b.y1;
    if (S.step === 3) {
      const h = g.h;
      if (h) {
        if (!S.closed && h.i === 0 && S.outline.length >= 3 && S.mode === 'points') { remember(); S.closed = true; S.auto = false; S.sel = -1; }
        else S.sel = S.sel === h.i ? -1 : h.i;
      } else if (S.closed && !S.addColour) {
        let best = -1, d = EDGE;
        const pts = S.outline.map((p) => toScreen(toWorld(p)));
        for (let i = 0; i < pts.length; i++) {
          const k = Math.sqrt(Geo.segDist2(at, pts[i], pts[(i + 1) % pts.length]));
          if (k <= d) { d = k; best = i; }
        }
        if (best >= 0) {
          remember();
          const a = pts[best], c = pts[(best + 1) % pts.length], dx = c[0] - a[0], dy = c[1] - a[1];
          const t = Math.min(1, Math.max(0, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
          S.outline.splice(best + 1, 0, fromWorld(fromScreen([a[0] + t * dx, a[1] + t * dy])));
          S.sel = best + 1; S.auto = false;
        } else if (S.mode === 'find' && inside) { findAt(world); return; }
        else S.sel = -1;
      } else if (S.mode === 'find' || S.addColour) { if (inside) findAt(world); return; }
      else if (inside) { remember(); S.outline.push(fromWorld(world)); S.sel = S.outline.length - 1; S.auto = false; }
      render();
    } else if (S.step === 4 && S.tapping && inside) {
      let w = world;
      for (const p of S.outline) { const q = toWorld(p); if (len(toScreen(q), at) < 10) w = q; } // snap to an outline point
      const p = fromWorld(w);
      if (!S.tapping.a) S.tapping.a = p;
      else if (len(toScreen(toWorld(S.tapping.a)), at) > 8) {
        S.pairs.push({ a: S.tapping.a, b: p, d: 0 });
        S.tapping = null; S.dirty = true;
        render();
        const inp = dom.pairs.lastElementChild.querySelector('input');
        inp.focus({ preventScroll: true });
        inp.scrollIntoView({ block: 'nearest' });
        return;
      }
      render();
    }
  }

  // ----- drawing -----
  let drawQueued = false;
  function draw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => { drawQueued = false; if (S) paint(); });
  }
  function picture() { return S.noPhoto ? null : S.step === 2 || S.step === 1 ? S.photo : S.view && S.view.cv; }
  function path(g, pts, close) {
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
    if (close) g.closePath();
  }
  function line(g, pts, close, colour, width, dash) { // a light line on a dark edge: visible on any picture
    g.setLineDash(dash || []);
    path(g, pts, close);
    g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = width + 2; g.stroke();
    g.strokeStyle = colour; g.lineWidth = width; g.stroke();
    g.setLineDash([]);
  }
  function dot(g, p, r, fill) {
    g.beginPath(); g.arc(p[0], p[1], r, 0, 2 * Math.PI);
    g.fillStyle = fill; g.fill();
    g.lineWidth = 2; g.strokeStyle = '#1f1a15'; g.stroke();
  }
  function paint() {
    const cv = dom.cv, g = cv.getContext('2d'), d = window.devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.setTransform(d, 0, 0, d, 0, 0);
    g.lineJoin = 'round';
    const bmp = picture();
    if (S.step === 1 && bmp) { // the chosen photo, fitted
      const W = cv.width / d, H = cv.height / d, k = Math.min((W - 24) / bmp.width, (H - 24) / bmp.height);
      g.drawImage(bmp, (W - bmp.width * k) / 2, (H - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
      return;
    }
    if (bmp) {
      g.imageSmoothingEnabled = S.cam.k < 3;
      g.drawImage(bmp, S.cam.x, S.cam.y, bmp.width * S.cam.k, bmp.height * S.cam.k);
    }
    overlay(g);
    if (S.drag && S.drag.h && bmp !== undefined) loupe(g);
  }
  function overlay(g) {
    const P = (p) => toScreen(toWorld(p));
    if (S.step === 2) {
      if (S.ref === 'skip') return;
      const pts = S.corners.map(toScreen), ok = quadOk(S.corners), col = ok ? '#ffd27a' : '#ff6b5e';
      if (ok) {
        const G = homography([[0, 0], [1, 0], [1, 1], [0, 1]], S.corners);
        // fewer lines when the rectangle is small on screen, so it stays visible
        const n = Math.max(2, Math.min(6, Math.round(len(pts[0], pts[2]) / 50)));
        if (G) for (let i = 1; i < n; i++) for (const seg of [[[i / n, 0], [i / n, 1]], [[0, i / n], [1, i / n]]]) line(g, seg.map((p) => toScreen(applyH(G, p))), false, 'rgba(255,255,255,.75)', 1);
      }
      line(g, pts, true, col, 2);
      for (const p of pts) { g.beginPath(); g.arc(p[0], p[1], 13, 0, 2 * Math.PI); g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 4; g.stroke(); g.strokeStyle = col; g.lineWidth = 2; g.stroke(); dot(g, p, 3, col); }
      return;
    }
    if (!S.outline.length && !(S.step === 4 && S.tapping)) return;
    const pts = S.outline.map(P);
    if (S.closed && pts.length > 2) {
      path(g, pts, true);
      g.fillStyle = S.noPhoto ? '#ebe3d3' : 'rgba(255,196,80,.2)'; g.fill();
    }
    if (pts.length > 1) line(g, pts, S.closed, '#ffd27a', 2);
    if (S.step === 3) {
      let around = 0; // small dots when the points are close together on screen
      pts.forEach((p, i) => { around += len(p, pts[(i + 1) % pts.length]); });
      const r = Math.min(6, Math.max(2.5, around / pts.length / 4));
      pts.forEach((p, i) => dot(g, p, i === S.sel ? 8 : !S.closed && i === 0 ? 9 : r, i === S.sel ? '#ff6b5e' : !S.closed && i === 0 ? '#8fe0a0' : '#fff'));
      return;
    }
    const s = scale();
    if (s && S.inset > 0 && S.closed) { // where the sheet ends up with the margin
      const inner = inset(S.outline.map((p) => { const q = toPlane(p); return [q[0] * s.sx, q[1] * s.sy]; }), S.inset);
      if (inner) line(g, inner.map((q) => toScreen(planeToWorld([q[0] / s.sx, q[1] / s.sy]))), true, '#8fe0a0', 2, [6, 4]);
    }
    S.pairs.forEach((pair, i) => {
      const a = P(pair.a), b = P(pair.b);
      line(g, [a, b], false, '#7fd4ff', 2);
      dot(g, a, 7, '#7fd4ff'); dot(g, b, 7, '#7fd4ff');
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      dot(g, m, 10, '#fff');
      g.fillStyle = '#1f1a15'; g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(String(i + 1), m[0], m[1]);
    });
    if (S.tapping && S.tapping.a) dot(g, P(S.tapping.a), 7, '#7fd4ff');
  }
  function loupe(g) {
    const h = S.drag.h, bmp = picture(), W = dom.cv.clientWidth, H = dom.cv.clientHeight;
    const world = toWorld(getPoint(h)), at = toScreen(world);
    const R = Math.min(62, W / 4, H / 4), z = Math.min(Math.max(4, S.cam.k * 3), 40);
    let cx = at[0], cy = at[1] - R - 48;
    if (cy < R + 4) { cy = Math.max(R + 4, at[1]); cx = at[0] + (at[0] > W / 2 ? -1 : 1) * (R + 48); }
    cx = Math.min(W - R - 4, Math.max(R + 4, cx)); cy = Math.min(H - R - 4, cy);
    g.save();
    g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI);
    g.fillStyle = '#2b2f31'; g.fill(); g.clip();
    if (bmp) { g.imageSmoothingEnabled = false; g.drawImage(bmp, cx - world[0] * z, cy - world[1] * z, bmp.width * z, bmp.height * z); }
    // the lines that end in this point
    const near = [];
    if (h.type === 'corner') near.push(S.corners[(h.i + 3) % 4], S.corners[(h.i + 1) % 4]);
    else if (h.type === 'point') {
      const n = S.outline.length;
      if (S.closed || h.i > 0) near.push(S.outline[(h.i + n - 1) % n]);
      if (S.closed || h.i < n - 1) near.push(S.outline[(h.i + 1) % n]);
    } else near.push(S.pairs[h.i][h.type === 'a' ? 'b' : 'a']);
    for (const p of near) { const q = toWorld(p); line(g, [[cx, cy], [cx + (q[0] - world[0]) * z, cy + (q[1] - world[1]) * z]], false, 'rgba(255,210,122,.9)', 1); }
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line(g, [[cx + ux * 4, cy + uy * 4], [cx + ux * 18, cy + uy * 18]], false, '#fff', 1);
    g.restore();
    g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI);
    g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
    g.beginPath(); g.arc(cx, cy, R + 2, 0, 2 * Math.PI);
    g.lineWidth = 1; g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke();
  }

  const api = { open, has: (id) => pictures.has(id), isOpen: () => !!S,
    homography, invert, applyH, quadOk, orderCorners, estimateAspect, rectify, trace, simplify, selfIntersects, inset, solveScale, finish, STRINGS };
  root.PhotoSheet = api;
  if (isNode) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
