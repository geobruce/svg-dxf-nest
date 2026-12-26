/* Sheet from a photo of a remnant: a slab of wood with live edges, an odd steel offcut or a hide becomes a
 * true-to-size outline to nest on. Everything runs in the browser; the photo never leaves it.
 * Photo, then the outline on the photo itself (found automatically, corrected with a loop, brushes or points),
 * then size and camera angle from a few measured distances (or from something rectangular in the picture).
 *
 * PhotoSheet.open({name?, qty?, p?, edit?, rings?}, onDone)   onDone({kind:'photo', p, rings, w, h, qty, name}), or nothing on close
 * PhotoSheet.has(id)                                          is the picture of p.id still here (same session)?
 *
 * p is small plain JSON (id, outline and measured points in photo pixels, choices, the outline in mm); the
 * picture itself stays in a module-level Map. Without the picture, editing works from the stored outline.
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
  function estimateAspect(c, imgW, imgH, focal) {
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
    if (!plausible) f2 = (focal || 0.65 * diag) ** 2;
    const q = (n) => (n[0] * n[0] + n[1] * n[1]) / f2 + n[2] * n[2];
    const r = Math.sqrt(q(n2) / q(n3));
    return isFinite(r) && r > 0 ? r : sides;
  }

  /* Image -> plane of the rectangle. size {w, h} in mm (which of the two is "across" follows from the picture,
   * turn swaps it), or null when unknown: then the plane is in picture-like units with the estimated proportions.
   * -> {H, w, h, known} or null */
  function rectify(corners, size, imgW, imgH, turn, focal) {
    const c = orderCorners(corners);
    if (!c) return null;
    const ratio = estimateAspect(c, imgW, imgH, focal);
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

  /* ---------- finding the piece in the photo ----------
   * A GrabCut: colour mixtures for "material" and "background", a smoothness term that prefers to cut along
   * edges, and a minimum cut, on a small copy first and then in a narrow band along the border.
   * This function uses nothing from outside itself: its source is also the code of the worker. */
  function segmentationCore() {
    // ----- minimum cut (Boykov and Kolmogorov) on a graph of at most 8 arcs per node -----
    // g = {n, nb: neighbour of arc i*8+d or -1, cap: residual capacity of that arc, tr: >0 from the source, <0 to the sink}
    // the arc back from the neighbour is number d^1 there. -> Uint8Array, 1 = on the source side
    function maxflow(g) {
      const { n, nb, cap, tr } = g;
      const tree = new Uint8Array(n), parent = new Int8Array(n).fill(-1), ts = new Int32Array(n), dist = new Int32Array(n);
      const queue = new Int32Array(n + 1), queued = new Uint8Array(n), TERM = 8;
      let qh = 0, qt = 0, time = 0;
      const orphans = [];
      const activate = (i) => { if (!queued[i]) { queued[i] = 1; queue[qt] = i; qt = qt === n ? 0 : qt + 1; } };
      for (let i = 0; i < n; i++) if (tr[i]) { tree[i] = tr[i] > 0 ? 1 : 2; parent[i] = TERM; dist[i] = 1; activate(i); }
      const orphan = (i) => { parent[i] = -1; orphans.push(i); };
      function augment(s, d, t) { // s on the source side, arc d of s leads to t on the sink side
        let b = cap[s * 8 + d], i = s, p;
        for (; (p = parent[i]) !== TERM; i = nb[i * 8 + p]) { const c = cap[nb[i * 8 + p] * 8 + (p ^ 1)]; if (c < b) b = c; }
        if (tr[i] < b) b = tr[i];
        for (i = t; (p = parent[i]) !== TERM; i = nb[i * 8 + p]) { const c = cap[i * 8 + p]; if (c < b) b = c; }
        if (-tr[i] < b) b = -tr[i];
        cap[s * 8 + d] -= b; cap[t * 8 + (d ^ 1)] += b;
        for (i = s; (p = parent[i]) !== TERM;) {
          const j = nb[i * 8 + p];
          cap[j * 8 + (p ^ 1)] -= b; cap[i * 8 + p] += b;
          if (!cap[j * 8 + (p ^ 1)]) orphan(i);
          i = j;
        }
        tr[i] -= b; if (!tr[i]) orphan(i);
        for (i = t; (p = parent[i]) !== TERM;) {
          const j = nb[i * 8 + p];
          cap[i * 8 + p] -= b; cap[j * 8 + (p ^ 1)] += b;
          if (!cap[i * 8 + p]) orphan(i);
          i = j;
        }
        tr[i] += b; if (!tr[i]) orphan(i);
      }
      function adopt() {
        for (let h = 0; h < orphans.length; h++) {
          const o = orphans[h], side = tree[o];
          let best = -1, bestD = 1e9;
          for (let d = 0; d < 8; d++) {
            const q = nb[o * 8 + d];
            if (q < 0 || tree[q] !== side || !(side === 1 ? cap[q * 8 + (d ^ 1)] : cap[o * 8 + d])) continue;
            // does q still hang from the terminal?
            let j = q, len = 0;
            for (;;) {
              if (ts[j] === time) { len += dist[j]; break; }
              const p = parent[j];
              if (p === TERM) { ts[j] = time; dist[j] = 1; len += 1; break; }
              if (p < 0) { len = 1e9; break; }
              j = nb[j * 8 + p]; len++;
            }
            if (len >= 1e9) continue;
            if (len < bestD) { bestD = len; best = d; }
            for (j = q; ts[j] !== time; j = nb[j * 8 + parent[j]]) { ts[j] = time; dist[j] = len--; }
          }
          if (best >= 0) { parent[o] = best; ts[o] = time; dist[o] = bestD + 1; continue; }
          for (let d = 0; d < 8; d++) {
            const q = nb[o * 8 + d];
            if (q < 0 || tree[q] !== side) continue;
            if (side === 1 ? cap[q * 8 + (d ^ 1)] : cap[o * 8 + d]) activate(q);
            const p = parent[q];
            if (p >= 0 && p !== TERM && nb[q * 8 + p] === o) orphan(q);
          }
          tree[o] = 0;
        }
        orphans.length = 0;
      }
      while (qh !== qt) {
        const p = queue[qh];
        const side = tree[p];
        let found = -1;
        if (side) {
          for (let d = 0; d < 8; d++) {
            const q = nb[p * 8 + d];
            if (q < 0 || !(side === 1 ? cap[p * 8 + d] : cap[q * 8 + (d ^ 1)])) continue;
            if (!tree[q]) { tree[q] = side; parent[q] = d ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; activate(q); }
            else if (tree[q] !== side) { found = d; break; }
            else if (ts[q] <= ts[p] && dist[q] > dist[p] && parent[q] !== TERM) { parent[q] = d ^ 1; ts[q] = ts[p]; dist[q] = dist[p] + 1; }
          }
        }
        if (found < 0) { queued[p] = 0; qh = qh === n ? 0 : qh + 1; continue; }
        time++;
        const q = nb[p * 8 + found];
        if (side === 1) augment(p, found, q); else augment(q, found ^ 1, p);
        adopt();
      }
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i++) out[i] = tree[i] === 1 ? 1 : 0;
      return out;
    }

    // ----- picture -----
    function shrink(img, max) { // area average
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
      if (w === img.width && h === img.height) return img;
      const sum = new Float64Array(w * h * 3), count = new Int32Array(w * h), d = img.data;
      for (let y = 0; y < img.height; y++) {
        const row = Math.min(h - 1, (y * h / img.height) | 0) * w;
        for (let x = 0; x < img.width; x++) {
          const p = row + Math.min(w - 1, (x * w / img.width) | 0), i = (y * img.width + x) * 4;
          sum[p * 3] += d[i]; sum[p * 3 + 1] += d[i + 1]; sum[p * 3 + 2] += d[i + 2]; count[p]++;
        }
      }
      const data = new Uint8ClampedArray(w * h * 4);
      for (let p = 0; p < w * h; p++) { for (let c = 0; c < 3; c++) data[p * 4 + c] = sum[p * 3 + c] / count[p]; data[p * 4 + 3] = 255; }
      return { width: w, height: h, data };
    }
    function toLab(img) {
      const n = img.width * img.height, d = img.data, lab = new Float32Array(n * 3), lin = new Float32Array(256);
      for (let i = 0; i < 256; i++) { const v = i / 255; lin[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
      const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
      for (let i = 0; i < n; i++) {
        const r = lin[d[i * 4]], g = lin[d[i * 4 + 1]], b = lin[d[i * 4 + 2]];
        const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
        lab[i * 3] = 116 * y - 16; lab[i * 3 + 1] = 500 * (x - y); lab[i * 3 + 2] = 200 * (y - z);
      }
      return lab;
    }

    // ----- colour mixtures -----
    const K = 5;
    function stats(lab, list) {
      const m = [0, 0, 0], c = [0, 0, 0, 0, 0, 0];
      for (const p of list) { m[0] += lab[p * 3]; m[1] += lab[p * 3 + 1]; m[2] += lab[p * 3 + 2]; }
      for (let i = 0; i < 3; i++) m[i] /= list.length || 1;
      for (const p of list) {
        const x = lab[p * 3] - m[0], y = lab[p * 3 + 1] - m[1], z = lab[p * 3 + 2] - m[2];
        c[0] += x * x; c[1] += x * y; c[2] += x * z; c[3] += y * y; c[4] += y * z; c[5] += z * z;
      }
      for (let i = 0; i < 6; i++) c[i] /= list.length || 1;
      return { mean: m, cov: c };
    }
    // the pixels `list` into at most K groups, by cutting the widest group along its longest axis again and again
    function split(lab, list) {
      const groups = [list];
      while (groups.length < K) {
        let pick = -1, axis = null, mean = null, spread = 1e-3;
        groups.forEach((g, gi) => {
          if (g.length < 8) return;
          const s = stats(lab, g), c = s.cov;
          let v = [1, 1, 1], l = 0;
          for (let it = 0; it < 12; it++) {
            const w = [c[0] * v[0] + c[1] * v[1] + c[2] * v[2], c[1] * v[0] + c[3] * v[1] + c[4] * v[2], c[2] * v[0] + c[4] * v[1] + c[5] * v[2]];
            l = Math.hypot(w[0], w[1], w[2]);
            v = [w[0] / (l || 1), w[1] / (l || 1), w[2] / (l || 1)];
          }
          if (l * g.length > spread) { spread = l * g.length; pick = gi; axis = v; mean = s.mean; }
        });
        if (pick < 0) break;
        const a = [], b = [];
        for (const p of groups[pick]) ((lab[p * 3] - mean[0]) * axis[0] + (lab[p * 3 + 1] - mean[1]) * axis[1] + (lab[p * 3 + 2] - mean[2]) * axis[2] > 0 ? a : b).push(p);
        if (!a.length || !b.length) break;
        groups.splice(pick, 1, a, b);
      }
      return groups;
    }
    function component3(lab, list, total) {
      const s = stats(lab, list), c = s.cov.slice();
      c[0] += 2; c[3] += 1; c[5] += 1; // never thinner than the noise of a photo
      const A = c[3] * c[5] - c[4] * c[4], B = c[2] * c[4] - c[1] * c[5], C = c[1] * c[4] - c[2] * c[3], det = c[0] * A + c[1] * B + c[2] * C;
      return { m: s.mean, inv: [A / det, B / det, C / det, (c[0] * c[5] - c[2] * c[2]) / det, (c[1] * c[2] - c[0] * c[4]) / det, (c[0] * c[3] - c[1] * c[1]) / det],
        w: Math.log(list.length / total) - 0.5 * Math.log(det) };
    }
    const logp = (k, x, y, z) => {
      x -= k.m[0]; y -= k.m[1]; z -= k.m[2];
      const v = k.inv;
      return k.w - 0.5 * (x * (v[0] * x + 2 * v[1] * y + 2 * v[2] * z) + y * (v[3] * y + 2 * v[4] * z) + v[5] * z * z);
    };
    function fit(lab, list, old) {
      let groups;
      if (old) { // every pixel to the component that explains it best, then each component afresh
        groups = old.map(() => []);
        for (const p of list) {
          let best = 0, v = -Infinity;
          for (let i = 0; i < old.length; i++) { const q = logp(old[i], lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]); if (q > v) { v = q; best = i; } }
          groups[best].push(p);
        }
      } else groups = split(lab, list);
      return groups.filter((g) => g.length > 3).map((g) => component3(lab, g, list.length));
    }
    const terms = new Float64Array(K);
    function cost(model, x, y, z) { // -log of the mixture
      let m = -Infinity, s = 0;
      for (let i = 0; i < model.length; i++) { const q = terms[i] = logp(model[i], x, y, z); if (q > m) m = q; }
      for (let i = 0; i < model.length; i++) s += Math.exp(terms[i] - m);
      return Math.min(60, -(m + Math.log(s)));
    }

    // ----- the graph over (part of) a picture -----
    const DX = [1, -1, 0, 0, 1, -1, -1, 1], DY = [0, 0, 1, -1, 1, -1, 1, -1];
    const GAMMA = 50, SCALE = 16;
    // label: 0 background, 1 material, 2 background for now, 3 material for now. Only 2 and 3 are decided here,
    // and of those only the pixels in `active` (all when null). -> the share that changed
    function cut(lab, w, h, label, models, active) {
      const id = new Int32Array(w * h).fill(-1), list = [];
      for (let p = 0; p < w * h; p++) if (label[p] > 1 && (!active || active[p])) { id[p] = list.length; list.push(p); }
      const n = list.length;
      if (!n) return 0;
      const nb = new Int32Array(n * 8).fill(-1), cap = new Int32Array(n * 8), tr = new Int32Array(n);
      const diff = (p, q) => (lab[p * 3] - lab[q * 3]) ** 2 + (lab[p * 3 + 1] - lab[q * 3 + 1]) ** 2 + (lab[p * 3 + 2] - lab[q * 3 + 2]) ** 2;
      let sum = 0, count = 0;
      for (const p of list) {
        const x = p % w, y = (p / w) | 0;
        if (x < w - 1) { sum += diff(p, p + 1); count++; }
        if (y < h - 1) { sum += diff(p, p + w); count++; }
      }
      const beta = 1 / (2 * (sum / (count || 1)) + 1e-6);
      for (let i = 0; i < n; i++) {
        const p = list[i], x = p % w, y = (p / w) | 0;
        let t = Math.round(SCALE * (cost(models.bg, lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]) - cost(models.fg, lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2])));
        for (let d = 0; d < 8; d++) {
          const X = x + DX[d], Y = y + DY[d];
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const q = Y * w + X;
          const c = Math.max(1, Math.round(SCALE * GAMMA * (0.04 + 0.96 * Math.exp(-beta * diff(p, q))) / (d > 3 ? Math.SQRT2 : 1)));
          if (id[q] >= 0) { nb[i * 8 + d] = id[q]; cap[i * 8 + d] = c; }
          else t += label[q] & 1 ? c : -c; // a neighbour that is already decided pulls towards its side
        }
        tr[i] = t;
      }
      const src = maxflow({ n, nb, cap, tr });
      let changed = 0;
      for (let i = 0; i < n; i++) { const v = src[i] ? 3 : 2; if (label[list[i]] !== v) { label[list[i]] = v; changed++; } }
      return changed / n;
    }

    // ----- shapes on a pixel grid -----
    function fillPolygon(mask, w, h, pts, value) {
      const xs = [];
      for (let y = 0; y < h; y++) {
        const c = y + 0.5;
        xs.length = 0;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const a = pts[i], b = pts[j];
          if ((a[1] > c) !== (b[1] > c)) xs.push(a[0] + (c - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
        }
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.ceil(xs[i] - 0.5)); x < Math.min(w, xs[i + 1] - 0.5); x++) mask[y * w + x] = value;
      }
    }
    function stamp(mask, w, h, pts, r, value) { // a thick stroke
      r = Math.max(1, r);
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[Math.min(i + 1, pts.length - 1)], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (r / 2)));
        for (let s = 0; s <= n; s++) {
          const cx = a[0] + (b[0] - a[0]) * s / n, cy = a[1] + (b[1] - a[1]) * s / n;
          for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, cy + r); y++) for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, cx + r); x++) {
            if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) mask[y * w + x] = value;
          }
        }
      }
    }
    // square erosion (grow = false) or dilation; outside the picture counts as the nearest pixel
    function morph(mask, w, h, r, grow) {
      const pass = (src, horizontal) => {
        const out = new Uint8Array(src.length), outer = horizontal ? h : w, inner = horizontal ? w : h, step = horizontal ? 1 : w, sum = new Int32Array(inner + 1);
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
    // the largest 4-connected piece; pieces that hold a `wanted` pixel go first
    function largest(mask, w, h, wanted) {
      const seen = new Uint8Array(mask.length), queue = new Int32Array(mask.length);
      let best = null, score = 0;
      for (let s = 0; s < mask.length; s++) {
        if (!mask[s] || seen[s]) continue;
        let head = 0, tail = 0, hit = 0;
        queue[tail++] = s; seen[s] = 1;
        while (head < tail) {
          const p = queue[head++], x = p % w;
          if (wanted && wanted[p] === 1) hit = 1;
          for (const q of [x ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < mask.length && mask[q] && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
        }
        const v = tail + hit * mask.length;
        if (v > score) { score = v; best = queue.slice(0, tail); }
      }
      const out = new Uint8Array(mask.length);
      if (best) for (const p of best) out[p] = 1;
      return out;
    }
    function fillHoles(mask, w, h) {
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
    function boundary(mask, w, h) { // the edge of one region, along pixel borders, corners only
      for (let again = true, n = 0; again && n < 20; n++) { // two pixels that only touch at a corner
        again = false;
        for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
          const p = y * w + x, a = mask[p], b = mask[p + 1], c = mask[p + w], d = mask[p + w + 1];
          if (a && d && !b && !c) { mask[p + 1] = 1; again = true; } else if (!a && !d && b && c) { mask[p] = 1; again = true; }
        }
      }
      const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] === 1;
      let s = 0;
      while (s < mask.length && !mask[s]) s++;
      if (s === mask.length) return [];
      const x0 = s % w, y0 = (s / w) | 0, DIR = [[1, 0], [0, 1], [-1, 0], [0, -1]];
      const AHEAD = [[[0, 0], [0, -1]], [[-1, 0], [0, 0]], [[-1, -1], [-1, 0]], [[0, -1], [-1, -1]]];
      const out = [[x0, y0]];
      let x = x0, y = y0, d = 0;
      for (let n = 0; n < 4 * mask.length; n++) {
        x += DIR[d][0]; y += DIR[d][1];
        if (x === x0 && y === y0) break;
        const [r, l] = AHEAD[d];
        const nd = at(x + l[0], y + l[1]) ? (d + 3) % 4 : at(x + r[0], y + r[1]) ? d : (d + 1) % 4;
        if (nd !== d) out.push([x, y]);
        d = nd;
      }
      return out;
    }
    function rim(label, w, h, value) {
      const r = Math.max(2, Math.round(0.02 * Math.min(w, h)));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < r || y < r || x >= w - r || y >= h - r) label[y * w + x] = value;
    }

    // the cut on a small copy: label (see cut) -> the models, or null when there is too little to learn from
    function coarse(lab, w, h, label, certain, rounds) {
      const pick = (test) => { const l = []; for (let p = 0; p < w * h; p++) if (test(label[p])) l.push(p); return l; };
      // the first models: for a tap only what is certain, otherwise everything on its side
      const fg0 = pick(certain ? (v) => v === 1 : (v) => v & 1), bg0 = pick(certain ? (v) => v === 0 : (v) => !(v & 1));
      if (fg0.length < 6 || bg0.length < 6) return null;
      const models = { fg: fit(lab, fg0), bg: fit(lab, bg0) };
      for (let round = 0; round < rounds; round++) {
        if (round) {
          const fg = pick((v) => v & 1), bg = pick((v) => !(v & 1));
          if (fg.length < 6 || bg.length < 6) break;
          models.fg = fit(lab, fg, models.fg); models.bg = fit(lab, bg, models.bg);
        }
        const changed = cut(lab, w, h, label, models);
        if (round >= 2 && changed < 0.003) break;
      }
      return models;
    }

    // ----- the map of a model that points out the main object -----
    // prior: {data: Float32Array of size x size values 0..1 over the whole (squashed) picture, size}
    // Nothing clear in it (weak, tiny, or nearly everything): false.
    function clearObject(prior) {
      let lo = Infinity, hi = -Infinity;
      for (const v of prior.data) { if (v < lo) lo = v; if (v > hi) hi = v; }
      if (!(hi - lo > 0.5)) return false;
      let area = 0, sure = 0;
      for (const v of prior.data) { const q = (v - lo) / (hi - lo); if (q > 0.5) { area++; if (q > 0.8) sure++; } }
      const n = prior.data.length;
      return area > 0.03 * n && area < 0.92 * n && sure > 0.6 * area;
    }
    function priorAt(prior, w, h) { // the map, 0..1, at the pixels of a w x h picture
      const { data, size } = prior, out = new Float32Array(w * h);
      let lo = Infinity, hi = -Infinity;
      for (const v of data) { if (v < lo) lo = v; if (v > hi) hi = v; }
      for (let y = 0; y < h; y++) {
        const fy = Math.min(size - 1, Math.max(0, (y + 0.5) * size / h - 0.5)), y0 = fy | 0, y1 = Math.min(size - 1, y0 + 1), ty = fy - y0;
        for (let x = 0; x < w; x++) {
          const fx = Math.min(size - 1, Math.max(0, (x + 0.5) * size / w - 0.5)), x0 = fx | 0, x1 = Math.min(size - 1, x0 + 1), tx = fx - x0;
          const v = (data[y0 * size + x0] * (1 - tx) + data[y0 * size + x1] * tx) * (1 - ty) + (data[y1 * size + x0] * (1 - tx) + data[y1 * size + x1] * tx) * ty;
          out[y * w + x] = (v - lo) / (hi - lo || 1);
        }
      }
      return out;
    }
    // certain material deep inside the clearly high part, certain background away from anything likely, the rest open
    function priorLabels(p, w, h) {
      const high = new Uint8Array(w * h), likely = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) { high[i] = p[i] > 0.9 ? 1 : 0; likely[i] = p[i] > 0.5 ? 1 : 0; }
      const r = Math.max(2, Math.round(0.02 * Math.max(w, h)));
      const core = morph(high, w, h, r, false), near = morph(likely, w, h, r, true), label = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) label[i] = core[i] ? 1 : p[i] < 0.1 && !near[i] ? 0 : likely[i] ? 3 : 2;
      return { label, likely };
    }

    /* img: {width, height, data (RGBA)}. hint, all in picture pixels:
     *   loop: [[x, y]] drawn around the piece (outside is background), or
     *   tap: [x, y] on the material, with radius for how much around it is certainly material, or
     *   outline: [[x, y]] the outline as it is now (used when neither of the above), or
     *   prior: {data, size} the map of the model (the first attempt)
     *   strokes: [{fg, r, pts}] brushed: these pixels are certain
     * -> {polygon (along pixel edges of the picture), pixels} or null */
    function segment(img, hint, opts) {
      const o = opts || {};
      const small = shrink(img, o.small || 400), w = small.width, h = small.height, k = w / img.width, ky = h / img.height;
      const scale = (p) => [p[0] * k, p[1] * ky];
      const label = new Uint8Array(w * h);
      const disc = !hint.loop && !hint.outline && !!hint.tap;
      let likely = null;
      if (hint.prior) {
        if (!clearObject(hint.prior)) return null;
        const t = priorLabels(priorAt(hint.prior, w, h), w, h);
        label.set(t.label); likely = t.likely;
      } else if (hint.loop) {
        fillPolygon(label, w, h, hint.loop.map(scale), 3);
        let out = 0;
        for (const v of label) if (!v) out++;
        if (out < 0.02 * w * h) rim(label, w, h, 0); // drawn around the whole picture: its edge is the background
      } else if (hint.outline) {
        const inside = new Uint8Array(w * h);
        fillPolygon(inside, w, h, hint.outline.map(scale), 1);
        const near = morph(inside, w, h, Math.round(0.08 * Math.max(w, h)), true);
        for (let p = 0; p < w * h; p++) label[p] = inside[p] ? 3 : near[p] ? 2 : 0;
        for (const t of hint.strokes || []) { // added material may lie well outside the present outline
          if (!t.fg) continue;
          const around = new Uint8Array(w * h);
          stamp(around, w, h, t.pts.map(scale), t.r * k + 0.15 * Math.max(w, h), 1);
          for (let p = 0; p < w * h; p++) if (around[p] && !label[p]) label[p] = 2;
        }
      } else if (disc) {
        label.fill(2);
        rim(label, w, h, 0);
        stamp(label, w, h, [scale(hint.tap)], (hint.radius || 0.05) * Math.min(w, h), 1);
      } else return null;
      for (const s of hint.strokes || []) stamp(label, w, h, s.pts.map(scale), s.r * k, s.fg ? 1 : 0);
      const lab = toLab(small);
      let models = coarse(lab, w, h, label, disc, o.rounds || 5);
      let trusted = false;
      if (likely) { // colour and map far apart: the colours have misled, keep the map's shape
        let both = 0, any = 0;
        for (let p = 0; p < w * h; p++) { both += label[p] & 1 & likely[p]; any += (label[p] & 1) | likely[p]; }
        if (!models || both < 0.92 * any) {
          for (let p = 0; p < w * h; p++) label[p] = likely[p];
          const fg = [], bg = [];
          for (let p = 0; p < w * h; p++) (likely[p] ? fg : bg).push(p);
          models = { fg: fit(lab, fg), bg: fit(lab, bg) };
          trusted = true;
        }
      }
      if (!models) return null;
      // ----- finer, along the border only -----
      const big = shrink(img, o.large || 1200), W = big.width, H = big.height;
      let mask = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) mask[y * W + x] = label[Math.min(h - 1, (y * h / H) | 0) * w + Math.min(w - 1, (x * w / W) | 0)] & 1;
      const hard = new Uint8Array(W * H).fill(2); // 2 = not brushed
      for (const s of hint.strokes || []) stamp(hard, W, H, s.pts.map((p) => [p[0] * W / img.width, p[1] * H / img.height]), s.r * W / img.width, s.fg ? 1 : 0);
      if (W > w) {
        const r = Math.round(1.5 * W / w) + 1;
        const grown = morph(mask, W, H, r, true), shrunk = morph(mask, W, H, r, false), active = new Uint8Array(W * H), fine = new Uint8Array(W * H);
        for (let p = 0; p < W * H; p++) {
          active[p] = grown[p] && !shrunk[p] && hard[p] === 2 ? 1 : 0;
          fine[p] = active[p] ? 2 + mask[p] : mask[p];
        }
        cut(toLab(big), W, H, fine, models, active);
        for (let p = 0; p < W * H; p++) mask[p] = fine[p] & 1;
      }
      // light smoothing, one piece without holes
      const r = Math.max(1, Math.round(Math.max(W, H) / 500));
      const opened = morph(morph(mask, W, H, r, false), W, H, r, true);
      for (let p = 0; p < W * H; p++) opened[p] = hard[p] === 1 || (opened[p] && mask[p] && hard[p] !== 0) ? 1 : 0;
      const wanted = new Uint8Array(W * H);
      for (let p = 0; p < W * H; p++) wanted[p] = hard[p] === 1 ? 1 : 0;
      if (disc) stamp(wanted, W, H, [[hint.tap[0] * W / img.width, hint.tap[1] * H / img.height]], 2, 1);
      mask = largest(opened, W, H, wanted);
      fillHoles(mask, W, H);
      let pixels = 0;
      for (const v of mask) pixels += v;
      if (pixels < 0.001 * W * H) return null;
      const polygon = boundary(mask, W, H).map((p) => [p[0] * img.width / W, p[1] * img.height / H]);
      return polygon.length >= 3 ? { polygon, pixels, trusted } : null;
    }

    // the model's input: squashed to size x size, scaled by the brightest value, normalised, channels first
    function modelInput(img, size) {
      const out = new Float32Array(3 * size * size), sum = new Float64Array(size * size * 3), count = new Int32Array(size * size), d = img.data;
      for (let y = 0; y < img.height; y++) {
        const row = Math.min(size - 1, (y * size / img.height) | 0) * size;
        for (let x = 0; x < img.width; x++) {
          const p = row + Math.min(size - 1, (x * size / img.width) | 0), i = (y * img.width + x) * 4;
          for (let c = 0; c < 3; c++) sum[p * 3 + c] += d[i + c];
          count[p]++;
        }
      }
      let max = 0;
      for (let p = 0; p < size * size * 3; p++) { sum[p] /= count[(p / 3) | 0] || 1; if (sum[p] > max) max = sum[p]; }
      const mean = [0.485, 0.456, 0.406], dev = [0.229, 0.224, 0.225];
      for (let p = 0; p < size * size; p++) for (let c = 0; c < 3; c++) out[c * size * size + p] = (sum[p * 3 + c] / (max || 1) - mean[c]) / dev[c];
      return out;
    }

    return { maxflow, segment, shrink, fillPolygon, modelInput, clearObject };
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

  const rotate = (pts, deg) => {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return pts.map((p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c]);
  };
  /* The sheet: scaled to mm, turned, moved inwards, bounding box at 0,0, y down, clockwise, no repeated last point */
  function finish(poly, o) {
    o = o || {};
    const sx = o.sx || 1, sy = o.sy || sx;
    let pts = rotate(poly.map((p) => [p[0] * sx, p[1] * sy]), o.turn || 0);
    pts = inset(pts, o.inset || 0);
    if (!pts) return null;
    const b = Geo.bbox(pts), round = (v) => Math.round(v * 100) / 100;
    pts = pts.map((p) => [round(p[0] - b.minX), round(p[1] - b.minY)]);
    pts = pts.filter((p, i) => { const q = pts[(i + pts.length - 1) % pts.length]; return p[0] !== q[0] || p[1] !== q[1]; });
    if (pts.length < 3) return null;
    if (Geo.area(pts) < 0) pts.reverse();
    return { rings: [pts], w: round(b.maxX - b.minX), h: round(b.maxY - b.minY), area: Math.abs(Geo.area(pts)) };
  }

  /* ---------- outlines with straight sides ----------
   * The traced edge follows the pixels. Sides that are straight in reality become one segment (a line fitted to
   * all their points, corners where the lines meet); wavy edges keep their detail. */
  function straighten(contour, tol, max) {
    max = max || 150;
    // points about one pixel apart, lightly smoothed (the staircase of the pixel edges)
    const dense = [];
    for (let i = 0; i < contour.length; i++) {
      const a = contour[i], b = contour[(i + 1) % contour.length], n = Math.max(1, Math.round(len(a, b)));
      for (let s = 0; s < n; s++) dense.push([a[0] + (b[0] - a[0]) * s / n, a[1] + (b[1] - a[1]) * s / n]);
    }
    const N = dense.length;
    if (N < 8) return contour.map((p) => p.slice());
    const pts = dense.map((p, i) => {
      let x = 0, y = 0;
      for (let k = -2; k <= 2; k++) { const q = dense[(i + k + N) % N]; x += q[0] / 5; y += q[1] / 5; }
      return [x, y];
    });
    let t = tol, out = null;
    for (let i = 0; i < 14; i++) {
      out = fitSides(pts, t);
      if (out.length <= max && !selfIntersects(out)) return out;
      t = out.length > max ? t * 1.3 : t * 0.7;
    }
    return simplify(contour, tol, max);
  }
  function fitLine(pts, from, to) { // total least squares over pts[from..to] (round the ring) -> {c, u, max, rms}
    const N = pts.length, n = (to - from + N) % N + 1;
    let x = 0, y = 0, xx = 0, xy = 0, yy = 0;
    for (let i = 0; i < n; i++) { const p = pts[(from + i) % N]; x += p[0] / n; y += p[1] / n; }
    for (let i = 0; i < n; i++) { const p = pts[(from + i) % N], dx = p[0] - x, dy = p[1] - y; xx += dx * dx; xy += dx * dy; yy += dy * dy; }
    const a = 0.5 * Math.atan2(2 * xy, xx - yy), u = [Math.cos(a), Math.sin(a)];
    let max = 0, sq = 0;
    for (let i = 0; i < n; i++) { const p = pts[(from + i) % N], d = Math.abs((p[1] - y) * u[0] - (p[0] - x) * u[1]); if (d > max) max = d; sq += d * d; }
    return { c: [x, y], u, max, rms: Math.sqrt(sq / n), n };
  }
  function fitSides(pts, tol) {
    const N = pts.length;
    // first breakpoints: Douglas-Peucker with a finer tolerance, the ring cut at two far points
    let far = 0, d = -1;
    for (let i = 1; i < N; i++) { const q = len(pts[0], pts[i]); if (q > d) { d = q; far = i; } }
    const keep = new Uint8Array(N);
    keep[0] = keep[far] = 1;
    const stack = [[0, far], [far, N]], t2 = (tol * 0.7) ** 2;
    while (stack.length) {
      const [s, e] = stack.pop();
      let best = -1, m = t2;
      for (let i = s + 1; i < e; i++) { const q = Geo.segDist2(pts[i], pts[s], pts[e % N]); if (q > m) { m = q; best = i; } }
      if (best >= 0) { keep[best] = 1; stack.push([s, best], [best, e]); }
    }
    const b = [];
    for (let i = 0; i < N; i++) if (keep[i]) b.push(i);
    // join neighbouring stretches that one line describes, the best first
    const merged = (i) => { // the cost of dropping breakpoint i, or null
      const f = fitLine(pts, b[(i + b.length - 1) % b.length], b[(i + 1) % b.length]);
      return f.max <= tol && f.rms <= tol * 0.45 ? f.rms : null;
    };
    const costs = b.map((_, i) => merged(i));
    while (b.length > 3) {
      let pick = -1;
      for (let i = 0; i < b.length; i++) if (costs[i] !== null && (pick < 0 || costs[i] < costs[pick])) pick = i;
      if (pick < 0) break;
      b.splice(pick, 1); costs.splice(pick, 1);
      for (const i of [(pick + b.length - 1) % b.length, pick % b.length]) costs[i] = merged(i);
    }
    // a corner where two fitted sides meet; the point of the edge itself where that makes no sense
    const n = b.length;
    const lines = b.map((from, i) => {
      const to = b[(i + 1) % n], span = (to - from + N) % N, cut = Math.floor(Math.min(4, span / 5));
      return span > 6 ? fitLine(pts, (from + cut) % N, (to - cut + N) % N) : null; // the very corners are rounded: left out
    });
    return b.map((at, i) => {
      const p = lines[(i + n - 1) % n], q = lines[i], here = pts[at];
      if (p && q) {
        const cr = p.u[0] * q.u[1] - p.u[1] * q.u[0];
        if (Math.abs(cr) > 0.25) {
          const s = ((q.c[0] - p.c[0]) * q.u[1] - (q.c[1] - p.c[1]) * q.u[0]) / cr, x = [p.c[0] + s * p.u[0], p.c[1] + s * p.u[1]];
          if (len(x, here) < 4 * tol) return x;
          return here.slice();
        }
      }
      const l = p && q ? (p.n > q.n ? p : q) : p || q;
      if (!l) return here.slice();
      const s = (here[0] - l.c[0]) * l.u[0] + (here[1] - l.c[1]) * l.u[1], x = [l.c[0] + s * l.u[0], l.c[1] + s * l.u[1]];
      return len(x, here) < 2 * tol ? x : here.slice();
    });
  }
  // degrees to turn the outline so that its longest straight side lies level or upright (0 when there is none)
  function levelAngle(poly) {
    const b = Geo.bbox(poly);
    let best = 0.2 * Math.max(b.maxX - b.minX, b.maxY - b.minY), a = 0;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length], l = len(p, q);
      if (l > best) { best = l; const t = Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI; a = Math.round(t / 90) * 90 - t; }
    }
    return a;
  }

  /* ---------- size and angle from measured distances ----------
   * A pinhole camera (square pixels, principal point in the middle of the photo) looking at the plane the piece
   * lies in. Unknown: how that plane is tilted (two slopes a, b of its normal (a, b, 1)) and the distance to it,
   * which is the scale. Damped least squares from several starting tilts, with a small preference for little
   * tilt, so that one or two distances give a sensible answer too. */
  const DIAG35 = Math.hypot(36, 24);
  function focalPixels(f35, imgW, imgH) { return (f35 > 0 ? f35 : 26) * Math.hypot(imgW, imgH) / DIAG35; }
  const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
  // image px -> plane (unit: scale), for a plane with normal (a, b, 1) seen with focal length f
  function planeHomography(a, b, scale, f, imgW, imgH) {
    const n = unit([a, b, 1]), e1 = unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]);
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    const row = (e, k) => [e[0] * k / f, e[1] * k / f, k * (e[2] - (e[0] * imgW + e[1] * imgH) / (2 * f))];
    return row(e1, scale).concat(row(e2, scale), row(n, 1));
  }
  const inFront = (H, pts) => pts.every((p) => H[6] * p[0] + H[7] * p[1] + H[8] > 0.15);
  function levenberg(x, residuals, most) {
    let r = residuals(x), cost = r.reduce((s, v) => s + v * v, 0), damp = 1e-3;
    for (let it = 0; it < (most || 60); it++) {
      const J = x.map((_, j) => { const y = x.slice(); y[j] += 1e-6; return residuals(y).map((v, i) => (v - r[i]) / 1e-6); });
      const A = J.map((ji) => J.map((jk) => ji.reduce((s, v, i) => s + v * jk[i], 0))), g = J.map((ji) => -ji.reduce((s, v, i) => s + v * r[i], 0));
      for (let i = 0; i < x.length; i++) A[i][i] = A[i][i] * (1 + damp) + damp * 1e-6;
      const step = solveLinear(A, g);
      if (!step) break;
      const y = x.map((v, i) => v + step[i]), ry = residuals(y), cy = ry.reduce((s, v) => s + v * v, 0);
      if (cy < cost) {
        const done = cost - cy < 1e-14;
        x = y; r = ry; cost = cy; damp = Math.max(1e-7, damp / 5);
        if (done) break;
      } else if ((damp *= 8) > 1e7) break;
    }
    return { x, cost };
  }
  // directions of the distances as seen on the photo: the largest angle between any two, in degrees
  function spread(pairs) {
    let m = 0;
    for (const p of pairs) for (const q of pairs) {
      const a = Math.atan2(p.b[1] - p.a[1], p.b[0] - p.a[0]) - Math.atan2(q.b[1] - q.a[1], q.b[0] - q.a[0]);
      m = Math.max(m, Math.asin(Math.min(1, Math.abs(Math.sin(a)))) * 180 / Math.PI);
    }
    return m;
  }
  function fitCamera(pairs, f0, imgW, imgH, keep, freeFocal) {
    const all = keep.concat(...pairs.map((p) => [p.a, p.b]));
    const residuals = (x) => {
      const f = freeFocal ? f0 * Math.exp(x[3]) : f0;
      const H = planeHomography(x[0], x[1], Math.exp(x[2]), f, imgW, imgH);
      const out = inFront(H, all) ? pairs.map((p) => len(applyH(H, p.a), applyH(H, p.b)) / p.d - 1) : pairs.map(() => 10);
      out.push(0.0015 * x[0], 0.0015 * x[1]);
      if (freeFocal) out.push(0.03 * x[3]);
      return out;
    };
    let best = null;
    const found = [];
    for (const [a, b] of [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6], [1.2, 0], [0, 1.2], [0, -1.2], [-1.2, 0]]) {
      const H = planeHomography(a, b, 1, f0, imgW, imgH);
      if (!inFront(H, all)) continue;
      const s = pairs.reduce((v, p) => v + Math.log(p.d / len(applyH(H, p.a), applyH(H, p.b))), 0) / pairs.length;
      const r = levenberg(freeFocal ? [a, b, s, 0] : [a, b, s], residuals);
      found.push(r);
      if (!best || r.cost < best.cost) best = r;
    }
    if (best) best.found = found;
    return best;
  }
  /* pairs: [{a, b (photo px), d (mm)}]. keep: further points that must stay in front of the camera (the outline).
   * -> {H (photo px -> mm), tilt (degrees), f, mode: 'scale'|'tilt'|'xy', diff: [mm per distance],
   *     warn: ''|'contradict'|'parallel'|'ambiguous'|'steep', worst: index or -1} or null without a distance */
  function solveCamera(pairs, f, imgW, imgH, keep) {
    const ok = pairs.filter((p) => p.d > 0 && len(p.a, p.b) > 1e-6);
    if (!ok.length) return null;
    const flat = (mode, sx, sy, warn) => {
      const H = [sx, 0, -sx * imgW / 2, 0, sy, -sy * imgH / 2, 0, 0, 1];
      return finishSolve({ H, tilt: 0, f, mode, warn: warn || '' });
    };
    const finishSolve = (r) => {
      r.diff = pairs.map((p) => (p.d > 0 ? len(applyH(r.H, p.a), applyH(r.H, p.b)) - p.d : 0));
      r.worst = -1;
      const rel = pairs.map((p, i) => (p.d > 0 ? Math.abs(r.diff[i]) / p.d : 0));
      const top = rel.indexOf(Math.max(...rel));
      if (rel[top] > 0.025) { r.warn = 'contradict'; r.worst = top; }
      return r;
    };
    const uniform = () => ok.reduce((s, p) => s + p.d / len(p.a, p.b), 0) / ok.length;
    const dirs = spread(ok);
    if (ok.length === 1) return flat('scale', uniform(), uniform());
    if (ok.length === 2 && dirs < 20) return flat('scale', uniform(), uniform(), 'parallel');
    const free = ok.length >= 5 && dirs > 60;
    const best = fitCamera(ok, f, imgW, imgH, keep || [], free);
    const [a, b, ls, lf] = best.x, F = free ? f * Math.exp(lf) : f, tilt = Math.atan(Math.hypot(a, b)) * 180 / Math.PI;
    const H = planeHomography(a, b, Math.exp(ls), F, imgW, imgH);
    const r = finishSolve({ H, tilt, f: F, mode: 'tilt', warn: '' });
    if (ok.length === 2 && (tilt > 55 || r.worst >= 0)) { // no believable camera: separate x and y scales
      const s = solveScale(ok.map((p) => ({ dx: p.b[0] - p.a[0], dy: p.b[1] - p.a[1], d: p.d })));
      return flat('xy', s.sx, s.sy, s.error ? 'contradict' : '');
    }
    if (ok.length >= 4 && r.worst >= 0) { // which one is the odd one? the one without which the others agree best
      let w = -1, low = Infinity;
      ok.forEach((p, i) => { const c = fitCamera(ok.filter((q) => q !== p), f, imgW, imgH, keep || [], false).cost; if (c < low) { low = c; w = i; } });
      r.worst = pairs.indexOf(ok[w]);
    }
    if (!r.warn && dirs < 20) r.warn = 'parallel';
    // three distances can fit two camera angles equally well: say so when those give another shape
    if (!r.warn && ok.length === 3) {
      const marks = (keep && keep.length > 2 ? keep : [].concat(...ok.map((p) => [p.a, p.b])));
      const size = (M) => marks.map((p, i) => len(applyH(M, p), applyH(M, marks[(i + (marks.length >> 1)) % marks.length])));
      const mine = size(H), top = Math.max(...mine);
      for (const o of best.found) {
        const M = planeHomography(o.x[0], o.x[1], Math.exp(o.x[2]), f, imgW, imgH);
        if (!inFront(M, marks) || ok.some((p) => Math.abs(len(applyH(M, p.a), applyH(M, p.b)) / p.d - 1) > 0.004)) continue;
        if (size(M).some((v, i) => Math.abs(v - mine[i]) > 0.03 * top)) { r.warn = 'ambiguous'; break; }
      }
    }
    if (!r.warn && tilt > 60) { r.warn = 'steep'; r.worst = -1; }
    return r;
  }

  /* ---------- bank cards as reference ----------
   * Any card of the bank card format (ISO/IEC 7810 ID-1: 85.60 x 53.98 mm). The corners are round, so a card is
   * located by its four sides; its corners are where those sides would meet. */
  const CARD = { w: 85.6, h: 53.98 };
  // sheets of paper work the same way (one is enough: it is much bigger). C in the functions below: the size looked for
  const PAPER = { a4: { w: 297, h: 210 }, a3: { w: 420, h: 297 }, letter: { w: 279.4, h: 215.9 } };
  const meet = (l, m) => { // lines {p, d}
    const det = l.d[0] * m.d[1] - l.d[1] * m.d[0];
    if (Math.abs(det) < 1e-6) return null;
    const t = ((m.p[0] - l.p[0]) * m.d[1] - (m.p[1] - l.p[1]) * m.d[0]) / det;
    return [l.p[0] + t * l.d[0], l.p[1] + t * l.d[1]];
  };
  // colour at a fractional place of {width, height, data: RGBA}
  function sampler(img) {
    const { width: w, height: h, data: d } = img;
    return (x, y, out) => {
      x = Math.min(w - 1.001, Math.max(0, x)); y = Math.min(h - 1.001, Math.max(0, y));
      const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, o = (j * w + i) * 4;
      for (let c = 0; c < 3; c++) out[c] = (d[o + c] * (1 - u) + d[o + 4 + c] * u) * (1 - v) + (d[o + w * 4 + c] * (1 - u) + d[o + w * 4 + 4 + c] * u) * v;
      return out;
    };
  }
  /* Moves the sides of a roughly right quad onto the edges in the picture: the strongest colour steps across each
   * side, then the line most of them lie on. -> {quad, support: worst share of a side that has an edge} or null.
   * With several: also sides, for each side up to that many lines {p, d, rel: how strong beside the best one}. */
  function refineQuad(img, quad, band, several) {
    const at = sampler(img), lines = [], sides = [];
    let support = 1;
    for (let s = 0; s < 4; s++) {
      const a = quad[s], b = quad[(s + 1) % 4], L = len(a, b);
      if (L < 8) return null;
      const d = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-d[1], d[0]], count = Math.max(16, Math.min(60, Math.round(L * 0.7)));
      const step = 0.5, m = Math.ceil(band / step) + 2, marks = [], c0 = [0, 0, 0], sum = new Float64Array((2 * m + 1) * 3);
      for (let k = 0; k < count; k++) {
        const t = L * (0.11 + 0.78 * k / (count - 1));
        sum.fill(0);
        for (const along of [-1, 0, 1]) for (let i = -m; i <= m; i++) {
          at(a[0] + d[0] * (t + along) + n[0] * i * step, a[1] + d[1] * (t + along) + n[1] * i * step, c0);
          for (let c = 0; c < 3; c++) sum[(i + m) * 3 + c] += c0[c] / 3;
        }
        const g = [];
        for (let i = 2; i < 2 * m - 1; i++) { let v = 0; for (let c = 0; c < 3; c++) v += (sum[(i + 2) * 3 + c] - sum[(i - 2) * 3 + c]) ** 2; g.push(Math.sqrt(v)); }
        const peaks = [];
        for (let i = 1; i < g.length - 1; i++) if (g[i] > 9 && g[i] >= g[i - 1] && g[i] > g[i + 1]) {
          const q = g[i - 1] - 2 * g[i] + g[i + 1], o = q ? 0.5 * (g[i - 1] - g[i + 1]) / q : 0;
          peaks.push({ t, o: (i + 2 + o - m) * step, g: g[i], k });
        }
        peaks.sort((p, q) => q.g - p.g);
        for (const p of peaks.slice(0, several ? 5 : 3)) { p.w = p.g / (p.g + 25); marks.push(p); }
      }
      // the line o = u + v t that most samples agree with; then the next one without those samples
      const tol = Math.max(0.7, L * 0.006), slope = Math.min(0.2, 2.2 * band / L), found = [];
      let left = marks;
      for (let round = 0; round < (several || 1); round++) {
        let best = null;
        for (let i = 0; i < left.length; i++) for (let j = i + 1; j < left.length; j++) {
          const p = left[i], q = left[j];
          if (q.k - p.k < count / 3) continue;
          const v = (q.o - p.o) / (q.t - p.t), u = p.o - v * p.t;
          if (Math.abs(v) > slope || Math.abs(u + v * L / 2) > band) continue;
          let score = 0, last = -1;
          for (const r of left) if (r.k !== last && Math.abs(r.o - u - v * r.t) < tol) { score += r.w; last = r.k; }
          if (!best || score > best.score) best = { u, v, score };
        }
        if (!best || (found.length && best.score < 0.5 * found[0].score)) break;
        let fine = true;
        for (let it = 0; it < 3 && fine; it++) { // least squares through the samples on it
          let w = 0, x = 0, y = 0, xx = 0, xy = 0;
          const seen = new Set();
          for (const r of left) if (Math.abs(r.o - best.u - best.v * r.t) < tol) { seen.add(r.k); w += r.w; x += r.w * r.t; y += r.w * r.o; xx += r.w * r.t * r.t; xy += r.w * r.t * r.o; }
          const det = w * xx - x * x;
          if (seen.size < 5 || !(det > 0)) { fine = false; break; }
          best.v = (w * xy - x * y) / det; best.u = (y - best.v * x) / w; best.n = seen.size;
        }
        if (!fine) break;
        found.push(best);
        left = left.filter((r) => Math.abs(r.o - best.u - best.v * r.t) >= 1.5 * tol);
      }
      if (!found.length) return null;
      support = Math.min(support, found[0].n / count);
      sides.push(found.map((l) => ({ p: [a[0] + n[0] * l.u, a[1] + n[1] * l.u], d: [d[0] + n[0] * l.v, d[1] + n[1] * l.v], rel: l.score / found[0].score })));
      lines.push(sides[s][0]);
    }
    const out = [0, 1, 2, 3].map((i) => meet(lines[(i + 3) % 4], lines[i]));
    return out.every(Boolean) && quadOk(out) ? { quad: out, support, sides } : null;
  }
  /* The card around a tapped place: straight edges in a window around it, and the four of them that look most like
   * a card with the tap near its middle. Tried at several sizes. Print, wood grain or a shadow may run beside a
   * side, so with the focal length f given, other readings come along as alts [{quad, pen}], best first: those that
   * a card can look like. pickCards chooses between them once there are more cards.
   * -> {quad, support, score, alts} or null */
  function findCard(img, tap, f, C) {
    C = C || CARD;
    const shape = C.w / C.h;
    let best = null;
    const good = [], N = 200, at = sampler(img), diag = Math.max(img.width, img.height), c3 = [0, 0, 0];
    for (const R of (C === CARD ? [0.025, 0.04, 0.065, 0.1, 0.16, 0.26] : [0.04, 0.065, 0.1, 0.16, 0.26, 0.42]).map((k) => k * diag)) {
      const z = 2 * R / N, sub = Math.max(1, Math.min(4, Math.round(z)));
      if (z < 0.25) continue;
      const px = new Float32Array(N * N * 3);
      for (let y = 0, o = 0; y < N; y++) for (let x = 0; x < N; x++, o += 3) for (let j = 0; j < sub; j++) for (let i = 0; i < sub; i++) {
        at(tap[0] - R + (x + (i + 0.5) / sub) * z - 0.5, tap[1] - R + (y + (j + 0.5) / sub) * z - 0.5, c3);
        for (let c = 0; c < 3; c++) px[o + c] += c3[c] / (sub * sub);
      }
      const mag = new Float32Array(N * N), ang = new Float32Array(N * N), edge = new Uint8Array(N * N);
      for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) {
        let xx = 0, yy = 0, xy = 0;
        for (let c = 0; c < 3; c++) {
          const v = (i, j) => px[((y + j) * N + x + i) * 3 + c];
          const gx = (v(1, -1) + 2 * v(1, 0) + v(1, 1) - v(-1, -1) - 2 * v(-1, 0) - v(-1, 1)) / 8, gy = (v(-1, 1) + 2 * v(0, 1) + v(1, 1) - v(-1, -1) - 2 * v(0, -1) - v(1, -1)) / 8;
          xx += gx * gx; yy += gy * gy; xy += gx * gy;
        }
        mag[y * N + x] = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
        ang[y * N + x] = 0.5 * Math.atan2(2 * xy, xx - yy); // direction across the edge
      }
      const sorted = Float32Array.from(mag).sort(), low = Math.max(2.5, sorted[Math.floor(0.75 * N * N)]);
      const A = 90, half = 150, acc = new Float32Array(A * 2 * half), cos = [], sin = [];
      for (let k = 0; k < A; k++) { cos.push(Math.cos(k * Math.PI / A)); sin.push(Math.sin(k * Math.PI / A)); }
      const mid = N / 2, list = [];
      for (let y = 2; y < N - 2; y++) for (let x = 2; x < N - 2; x++) {
        const i = y * N + x, v = mag[i];
        if (v < low) continue;
        const dx = Math.round(Math.cos(ang[i])), dy = Math.round(Math.sin(ang[i]));
        if (v < mag[i + dx + dy * N] || v <= mag[i - dx - dy * N]) continue;
        edge[i] = 1; list.push(i);
        const w = v / (v + 10), k0 = Math.round(ang[i] / Math.PI * A);
        for (let e = -3; e <= 3; e++) {
          let k = k0 + e; k = ((k % A) + A) % A;
          acc[k * 2 * half + Math.round((x - mid) * cos[k] + (y - mid) * sin[k]) + half] += w;
        }
      }
      // the strongest lines, each with the edge found along it
      const lines = [], used = acc.slice();
      while (lines.length < 34) {
        let top = 0;
        for (let i = 1; i < used.length; i++) if (used[i] > used[top]) top = i;
        if (used[top] < 9) break;
        const k = Math.floor(top / (2 * half)), rho = top % (2 * half) - half;
        for (let e = -2; e <= 2; e++) for (let r = -2; r <= 2; r++) {
          let kk = k + e, rr = rho + r;
          if (kk < 0) { kk += A; rr = -rr; } else if (kk >= A) { kk -= A; rr = -rr; }
          if (Math.abs(rr) < half) used[kk * 2 * half + rr + half] = 0;
        }
        const c = cos[k], s = sin[k], sum = new Float32Array(2 * half + 2);
        for (let t = -half; t <= half; t++) {
          let hit = 0;
          for (let o = -2; o <= 2 && !hit; o++) {
            const x = Math.round(mid + c * (rho + o) - s * t), y = Math.round(mid + s * (rho + o) + c * t);
            if (x < 1 || y < 1 || x >= N - 1 || y >= N - 1 || !edge[y * N + x]) continue;
            if (Math.abs(Math.cos(ang[y * N + x] - k * Math.PI / A)) > 0.95) hit = 1;
          }
          sum[t + half + 1] = sum[t + half] + hit;
        }
        lines.push({ k, p: [mid + c * rho, mid + s * rho], d: [-s, c], sum });
      }
      const share = (l, t0, t1) => { // of the stretch t0..t1 of a line
        if (t0 > t1) { const t = t0; t0 = t1; t1 = t; }
        const i = Math.max(0, Math.round(t0) + half), j = Math.min(2 * half + 1, Math.round(t1) + half);
        return j > i ? (l.sum[j] - l.sum[i]) / (j - i) : 0;
      };
      const pairs = [], turn = (a, b) => { const d = Math.abs(a - b) % A; return Math.min(d, A - d) * 180 / A; };
      for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) if (turn(lines[i].k, lines[j].k) < 16) {
        const side = (l) => (mid - l.p[0]) * -l.d[1] + (mid - l.p[1]) * l.d[0];
        const a = side(lines[i]), b = side(lines[j]) * Math.sign(lines[i].d[0] * lines[j].d[0] + lines[i].d[1] * lines[j].d[1]);
        if (a * b < 0 && Math.abs(a - b) > 20 && Math.min(Math.abs(a), Math.abs(b)) > 0.2 * Math.abs(a - b)) pairs.push([lines[i], lines[j]]);
      }
      for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
        const [a, c] = pairs[i], [b, d] = pairs[j];
        if (turn(a.k, b.k) < 40) continue;
        const ls = [a, b, c, d], q = [meet(d, a), meet(a, b), meet(b, c), meet(c, d)];
        if (!q.every((p) => p && p[0] > 1 && p[1] > 1 && p[0] < N - 1 && p[1] < N - 1)) continue;
        const L = [0, 1, 2, 3].map((s) => len(q[s], q[(s + 1) % 4]));
        if (Math.min(...L) < 20 || L[0] / L[2] > 1.4 || L[2] / L[0] > 1.4 || L[1] / L[3] > 1.4 || L[3] / L[1] > 1.4) continue;
        let ratio = (L[0] + L[2]) / (L[1] + L[3]);
        if (ratio < 1) ratio = 1 / ratio;
        if (ratio > 2.7) continue;
        let sum = 0, min = 1, over = 0;
        for (let s = 0; s < 4; s++) {
          const l = ls[s], pos = (p) => (p[0] - l.p[0]) * l.d[0] + (p[1] - l.p[1]) * l.d[1], u = pos(q[s]), v = pos(q[(s + 1) % 4]), w = v - u;
          const on = share(l, u + 0.1 * w, v - 0.1 * w);
          sum += on / 4; min = Math.min(min, on);
          over += (share(l, u - 0.3 * w, u - 0.04 * w) + share(l, v + 0.04 * w, v + 0.3 * w)) / 8;
        }
        if (min < 0.45) continue;
        const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4 - mid, cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4 - mid;
        const off = Math.hypot(cx, cy) / Math.sqrt(L[0] * L[1]);
        const score = 0.5 * sum + 0.5 * min - 0.8 * over - 0.6 * Math.abs(Math.log(ratio / shape)) - 0.5 * off;
        if (score < 0.35 || (best && score < best.score - 0.3)) continue;
        const one = { score, z, quad: q.map((p) => [tap[0] - R + (p[0] + 0.5) * z - 0.5, tap[1] - R + (p[1] + 0.5) * z - 0.5]) };
        good.push(one);
        if (!best || score > best.score) best = one;
      }
    }
    if (!best) return null;
    // the best ones that really differ, each with its sides laid on the nearest edges
    const away = (a, b) => Math.max(...a.map((p) => Math.min(...b.map((q) => len(p, q))))), alts = [], tried = [];
    good.sort((a, b) => b.score - a.score);
    for (const g of good) {
      if (g.score < best.score - 0.3 || tried.length >= 14) break;
      const side = Math.sqrt(len(g.quad[0], g.quad[1]) * len(g.quad[1], g.quad[2]));
      if (tried.some((q) => away(g.quad, q) < 0.05 * side)) continue;
      tried.push(g.quad);
      const r = refineQuad(img, g.quad, Math.max(2.5, 3 * g.z), 2);
      if (!r || r.support < 0.4) continue;
      for (const a of r.sides[0]) for (const b of r.sides[1]) for (const c of r.sides[2]) for (const d of r.sides[3]) {
        const q = [meet(d, a), meet(a, b), meet(b, c), meet(c, d)];
        if (!q.every(Boolean) || !quadOk(q)) continue;
        const quad = orderCorners(q);
        if (alts.some((o) => away(quad, o.quad) < 0.7)) continue;
        let pen = 60 * (best.score - g.score);
        for (const l of [a, b, c, d]) pen += 14 * (1 - l.rel);
        const fit = f ? fitCards([quad], [], f, false, img.width, img.height, quad, true, C) : null;
        alts.push({ quad, pen, support: r.support, cost: pen + (fit ? fit.cost : f ? 1e6 : 0) });
      }
    }
    if (!alts.length) return null;
    alts.sort((a, b) => a.cost - b.cost);
    alts.length = Math.min(alts.length, 9);
    for (const a of alts) {
      const r = refineQuad(img, a.quad, 1.5);
      if (r && r.support > 0.4) a.quad = orderCorners(r.quad);
    }
    return { quad: alts[0].quad, support: alts[0].support, score: best.score, alts };
  }

  /* A sheet of white paper somewhere in the picture, without a tap: the bright patches that are nearly as full as their
   * hull, then findCard around the middle of each; the four sides found must go round that patch. outline: the piece
   * (photo px); the paper lies on it and is smaller. -> as findCard, or null */
  function findPaper(img, f, C, outline) {
    const k = Math.max(1, Math.max(img.width, img.height) / 220), W = Math.floor(img.width / k), H = Math.floor(img.height / k), low = new Uint8Array(W * H), d = img.data;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = [0, 0, 0]; let n = 0;
      for (const j of [0.2, 0.5, 0.8]) for (const i of [0.2, 0.5, 0.8]) { const o = (Math.floor((y + j) * k) * img.width + Math.floor((x + i) * k)) * 4; for (let c = 0; c < 3; c++) v[c] += d[o + c]; n++; }
      low[y * W + x] = Math.min(v[0], v[1], v[2]) / n;
    }
    const inside = (q, p) => { let c = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) if ((q[i][1] > p[1]) !== (q[j][1] > p[1]) && p[0] < (q[j][0] - q[i][0]) * (p[1] - q[i][1]) / (q[j][1] - q[i][1]) + q[i][0]) c = !c; return c; };
    const size = (q) => Math.abs(q.reduce((v, a, i) => { const b = q[(i + 1) % q.length]; return v + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
    const whole = outline && outline.length > 2 ? size(outline) : 0, spots = [];
    for (let t = 240; t >= 90; t -= 10) {
      const seen = new Uint8Array(W * H);
      for (let s = 0; s < W * H; s++) {
        if (seen[s] || low[s] < t) continue;
        const stack = [s], pts = []; let rim = false, sx = 0, sy = 0;
        seen[s] = 1;
        while (stack.length) {
          const i = stack.pop(), x = i % W, y = (i - x) / W;
          pts.push([x, y]); sx += x; sy += y;
          if (!x || !y || x === W - 1 || y === H - 1) rim = true;
          for (const [a, b] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) if (a >= 0 && b >= 0 && a < W && b < H && !seen[b * W + a] && low[b * W + a] >= t) { seen[b * W + a] = 1; stack.push(b * W + a); }
        }
        if (rim || pts.length < 60) continue;
        const area = pts.length * k * k, at = [(sx / pts.length + 0.5) * k, (sy / pts.length + 0.5) * k];
        if (whole && (area > 0.75 * whole || !inside(outline, at))) continue;
        // its hull (Andrew), over the corners of the cells
        const P = [].concat(...pts.map(([x, y]) => [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]])).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const half = (l) => { const h = []; for (const p of l) { while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (p[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (p[0] - h[h.length - 2][0]) <= 0) h.pop(); h.push(p); } return h.slice(0, -1); };
        const hull = size(half(P).concat(half(P.reverse()))), fill = pts.length / hull;
        if (fill < 0.75) continue;
        const near = spots.find((q) => len(q.at, at) < 0.15 * Math.sqrt(area) && Math.abs(Math.log(q.area / area)) < 0.25);
        if (near) { near.n++; near.fill = Math.max(near.fill, fill); } else spots.push({ at, area: hull * k * k, fill, n: 1 });
      }
    }
    // a patch that stays the same over many levels has a sharp edge all round
    spots.sort((a, b) => b.fill + 0.05 * Math.min(8, b.n) - a.fill - 0.05 * Math.min(8, a.n));
    let best = null;
    for (const q of spots.slice(0, 5)) {
      const r = findCard(img, q.at, f, C);
      if (!r || r.score < 0.5) continue;
      r.alts = r.alts.filter((a) => Math.abs(Math.log(size(a.quad) / q.area)) < 0.22);
      if (!r.alts.length) continue;
      r.quad = r.alts[0].quad;
      if (!best || r.score > best.score) best = r;
      if (r.score > 0.75) break;
    }
    return best;
  }

  /* Camera from cards and measured distances together, as solveCamera. Everything is weighed by how precisely it
   * can be placed (about a pixel) or measured, so the spread of the answer follows too.
   * cards: [[4 corners in photo px]]. fixed: is the focal length known from the photo's data?
   * -> as solveCamera, with card: index of a card that does not fit or -1, and error: {len, plus} (mm): a length
   *    over the piece and how far off it may be; warn also 'onecard', 'card', 'cardangle' */
  const PX = 0.8, RIM = 0.3; // pixels; and mm, for the shadow and the rounded rim of a card
  function cardMisfit(H, c, out, sigma, C) { // how the 4 mapped corners differ from a true card laid over them as well as possible
    const q = c.map((p) => applyH(H, p));
    const long = len(q[0], q[1]) + len(q[2], q[3]) >= len(q[1], q[2]) + len(q[3], q[0]);
    const w = (long ? C.w : C.h) / 2, h = (long ? C.h : C.w) / 2, ideal = [[-w, -h], [w, -h], [w, h], [-w, h]];
    const mx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, my = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4;
    let a = 0, b = 0;
    q.forEach((p, i) => { const x = p[0] - mx, y = p[1] - my; a += x * ideal[i][0] + y * ideal[i][1]; b += y * ideal[i][0] - x * ideal[i][1]; });
    const l = Math.hypot(a, b) || 1; a /= l; b /= l;
    q.forEach((p, i) => { out.push((p[0] - mx - a * ideal[i][0] + b * ideal[i][1]) / sigma, (p[1] - my - b * ideal[i][0] - a * ideal[i][1]) / sigma); });
    return out;
  }
  function fitCards(qs, measured, f0, fixed, imgW, imgH, keep, quick, C) {
    C = C || CARD;
    const camera = (x) => planeHomography(x[0], x[1], Math.exp(x[2]), f0 * Math.exp(x[3]), imgW, imgH);
    const all = keep.concat(...qs, ...measured.map((p) => [p.a, p.b]));
    const sig = qs.map((q) => Math.hypot(RIM, PX * 2 * (C.w + C.h) / (len(q[0], q[1]) + len(q[1], q[2]) + len(q[2], q[3]) + len(q[3], q[0]))));
    const n = qs.length * 8 + measured.length + 4;
    const residuals = (x) => {
      const H = camera(x);
      if (!inFront(H, all)) return new Array(n).fill(1e4);
      const out = [];
      qs.forEach((q, i) => cardMisfit(H, q, out, sig[i], C));
      for (const p of measured) out.push((len(applyH(H, p.a), applyH(H, p.b)) - p.d) / Math.hypot(PX * 1.4 * p.d / len(p.a, p.b), 0.5 + 0.002 * p.d));
      out.push(x[0] / 2, x[1] / 2, x[2] * 1e-6, x[3] / (fixed ? 0.04 : 0.25));
      return out;
    };
    const found = [], area = (q) => Math.abs((q[2][0] - q[0][0]) * (q[3][1] - q[1][1]) - (q[3][0] - q[1][0]) * (q[2][1] - q[0][1])) / 2;
    for (const s of quick ? [0, 0.7] : [0, 0.5, 1.1]) for (let k = 0; k < (s ? 8 : 1); k += quick ? 2 : 1) {
      const a = s * Math.cos(k * Math.PI / 4), b = s * Math.sin(k * Math.PI / 4), H = planeHomography(a, b, 1, f0, imgW, imgH);
      if (!inFront(H, all)) continue;
      const scale = qs.length ? qs.reduce((v, q) => v + 0.5 * Math.log(C.w * C.h / area(q.map((p) => applyH(H, p)))), 0) / qs.length
        : measured.reduce((v, p) => v + Math.log(p.d / len(applyH(H, p.a), applyH(H, p.b))), 0) / measured.length;
      found.push(levenberg([a, b, scale, 0], residuals, quick ? 12 : 60));
    }
    found.sort((p, q) => p.cost - q.cost);
    return found.length ? { x: found[0].x, cost: found[0].cost, found, residuals, camera } : null;
  }
  /* Which reading of each card fits the others: they lie in one plane and are equally large.
   * list: [[{quad, pen}, ...] per card] -> index per card */
  function pickCards(list, pairs, f0, fixed, imgW, imgH, C) {
    const measured = pairs.filter((p) => p.d > 0 && len(p.a, p.b) > 1e-6), pick = list.map(() => 0);
    if (list.length + measured.length < 2) return pick;
    const cost = (at) => {
      const r = fitCards(at.map((k, i) => list[i][k].quad), measured, f0, fixed, imgW, imgH, [], true, C);
      return r ? r.cost + at.reduce((v, k, i) => v + list[i][k].pen, 0) : Infinity;
    };
    let best = cost(pick);
    const attempt = (change) => { const at = pick.slice(); for (const [i, k] of change) at[i] = k; const c = cost(at); if (c < best - 1e-6) { best = c; change.forEach(([i, k]) => { pick[i] = k; }); return true; } return false; };
    if (list.length === 2) list[0].forEach((_, a) => list[1].forEach((__, b) => attempt([[0, a], [1, b]])));
    else for (let round = 0, more = true; round < 3 && more; round++) {
      more = false;
      list.forEach((alts, i) => alts.forEach((_, k) => { if (k !== pick[i] && attempt([[i, k]])) more = true; }));
    }
    return pick;
  }
  function solveCards(cards, pairs, f0, fixed, imgW, imgH, keep, C) {
    const paper = !!C && C !== CARD;
    const quads = cards.map(orderCorners);
    if (!quads.length || quads.includes(null)) return null;
    const outline = keep && keep.length > 2 ? keep : [].concat(...quads);
    const measured = pairs.filter((p) => p.d > 0 && len(p.a, p.b) > 1e-6);
    const best = fitCards(quads, measured, f0, fixed, imgW, imgH, outline, false, C);
    if (!best) return null;
    const camera = best.camera, x = best.x, H = camera(x), tilt = Math.atan(Math.hypot(x[0], x[1])) * 180 / Math.PI;
    const r = { H, tilt, f: f0 * Math.exp(x[3]), mode: 'tilt', warn: '', worst: -1, card: -1,
      diff: pairs.map((p) => (p.d > 0 ? len(applyH(H, p.a), applyH(H, p.b)) - p.d : 0)) };
    // lengths over the piece in four directions, and how much they may vary
    const flat = outline.map((p) => applyH(H, p)), spans = [];
    for (let k = 0; k < 4; k++) {
      const c = Math.cos(k * Math.PI / 4), s = Math.sin(k * Math.PI / 4), v = flat.map((p) => p[0] * c + p[1] * s);
      spans.push([outline[v.indexOf(Math.min(...v))], outline[v.indexOf(Math.max(...v))]]);
    }
    const sizes = (y) => { const M = camera(y); return spans.map(([a, b]) => len(applyH(M, a), applyH(M, b))); };
    const r0 = best.residuals(x), mine = sizes(x), J = [], G = [];
    for (let j = 0; j < 4; j++) {
      const y = x.slice(); y[j] += 1e-5;
      J.push(best.residuals(y).map((v, i) => (v - r0[i]) / 1e-5)); G.push(sizes(y).map((v, i) => (v - mine[i]) / 1e-5));
    }
    const N = J.map((a) => J.map((b) => a.reduce((s, v, i) => s + v * b[i], 0)));
    const misfit = Math.max(1, Math.sqrt(best.cost / Math.max(1, quads.length * 5 + measured.length - 3)));
    r.error = { len: 0, plus: 0 };
    mine.forEach((l, i) => {
      const g = G.map((v) => v[i]), c = solveLinear(N, g), plus = c ? Math.hypot(0.005 * l, 2 * misfit * Math.sqrt(Math.max(0, g.reduce((s, v, j) => s + v * c[j], 0)))) : l; // the rims are off the same way on all cards: 0.5%
      if (plus > r.error.plus) r.error = { len: l, plus };
    });
    // does something not fit?
    const off = quads.map((q, i) => { const v = r0.slice(i * 8, i * 8 + 8); return Math.sqrt(v.reduce((s, e) => s + e * e, 0) / 5); });
    const rel = pairs.map((p, i) => (p.d > 0 ? Math.abs(r.diff[i]) / p.d : 0));
    if (Math.max(...off) > 3 || Math.max(0, ...rel) > 0.025) { // the odd one out is the one without which the rest agree
      let low = Infinity, odd = null;
      if (quads.length + measured.length > 2) {
        const attempt = (q, m, name) => { const o = q.length && fitCards(q, m, f0, fixed, imgW, imgH, outline, true, C); if (o && o.cost < low) { low = o.cost; odd = name; } };
        quads.forEach((_, i) => attempt(quads.filter((q, j) => j !== i), measured, { card: i }));
        measured.forEach((p) => attempt(quads, measured.filter((q) => q !== p), { worst: pairs.indexOf(p) }));
      }
      if (!odd) odd = Math.max(...off) > 3 ? { card: off.indexOf(Math.max(...off)) } : { worst: rel.indexOf(Math.max(...rel)) };
      Object.assign(r, odd, { warn: 'card' in odd ? 'card' : 'contradict' });
    } else {
      for (const o of best.found) { // another camera angle that fits about as well and gives another shape
        if (o.cost - best.cost > 6) break;
        const size = sizes(o.x);
        const change = size.map((v, i) => Math.abs(v - mine[i])), i = change.indexOf(Math.max(...change));
        if (change[i] > 0.03 * mine[i]) { r.warn = 'cardangle'; if (change[i] > r.error.plus) r.error = { len: mine[i], plus: change[i] }; }
      }
      if (paper) { // one is enough, unless the piece reaches far beyond it
        if (r.warn || (!measured.length && r.error.plus > 0.02 * r.error.len)) r.warn = 'paperfar';
        else if (tilt > 60) r.warn = 'steep';
      } else if (quads.length === 1 && !measured.length) r.warn = 'onecard';
      else if (!r.warn && tilt > 60) r.warn = 'steep';
    }
    return r;
  }

  /* 35 mm equivalent focal length from the EXIF block of a JPEG, or null */
  function exifFocal(buffer) {
    const v = new DataView(buffer.buffer || buffer, buffer.byteOffset || 0, buffer.byteLength);
    try {
      if (v.getUint16(0) !== 0xffd8) return null;
      for (let p = 2; p + 4 <= v.byteLength;) {
        const marker = v.getUint16(p), size = v.getUint16(p + 2);
        if ((marker & 0xff00) !== 0xff00 || marker === 0xffda || size < 2) return null;
        if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) { // "Exif"
          const t = p + 10, le = v.getUint16(t) === 0x4949;
          const u16 = (o) => v.getUint16(t + o, le), u32 = (o) => v.getUint32(t + o, le);
          const find = (ifd, tag) => { for (let i = 0, n = u16(ifd); i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return ifd + 2 + i * 12; return -1; };
          const sub = find(u32(4), 0x8769);
          if (sub < 0) return null;
          const e = find(u32(sub + 8), 0xa405);
          if (e < 0) return null;
          const f = u16(e + 2) === 4 ? u32(e + 8) : u16(e + 8);
          return f > 5 && f < 400 ? f : null;
        }
        p += 2 + size;
      }
    } catch (e) { return null; } // cut off or damaged
    return null;
  }

  // ---------- texts ----------
  const STRINGS = {
    en: {
      'pho.title': 'Sheet from a photo',
      'pho.editTitle': 'Edit photo sheet',
      'pho.close': 'Close',
      'pho.step1': 'Photo',
      'pho.step2': 'Outline',
      'pho.step3': 'Size',
      'pho.back': 'Back',
      'pho.next': 'Next',
      'pho.add': 'Add sheet',
      'pho.save': 'Save',
      'pho.fit': 'Fit',
      'pho.zoomIn': 'Zoom in',
      'pho.zoomOut': 'Zoom out',
      'pho.choose': 'Choose or take a photo',
      'pho.drop': 'or drop a picture here',
      'pho.other': 'Choose another photo',
      'pho.tips': 'For the best result',
      'pho.tip1': 'Stand as straight in front of the piece as you can.',
      'pho.tip2': 'Get the whole piece in view.',
      'pho.tip3': 'A background with another colour helps.',
      'pho.tip4': 'Put one sheet of A4 paper flat on the piece: it gives the size. No measuring needed.',
      'pho.private': 'The photo stays on this device.',
      'pho.loading': 'Reading the photo…',
      'pho.err.read': 'This file cannot be read as a picture. Use a JPG or PNG.',
      'pho.err.heic': 'This is a HEIC photo, which this browser cannot read. Save or send it as JPG and try again.',
      'pho.draw': 'Draw around it',
      'pho.points': 'Tap points',
      'pho.plus': 'Belongs to it',
      'pho.minus': 'Does not belong',
      'pho.brush': 'Brush size',
      'pho.del': 'Delete point',
      'pho.undo': 'Undo',
      'pho.reset': 'Start over',
      'pho.closeRing': 'Close outline',
      'pho.looking': 'Looking for the outline…',
      'pho.auto.ok': 'Is this right? Then press Next. If not, draw around the piece, or use the two brushes.',
      'pho.auto.no': 'Draw a rough loop around the piece, or tap on it.',
      'pho.auto.off': 'The automatic outline is not available here. Draw a rough loop around the piece, or tap on it.',
      'pho.hint.draw': 'Draw a rough loop around the piece, or tap on it.',
      'pho.hint.tap': 'Tap the corners one by one around the piece. Tap the first point to close.',
      'pho.hint.edit': 'Drag points. Tap an edge to add a point. Tap a point, then delete it.',
      'pho.hint.plus': 'Paint over a part that is missing.',
      'pho.hint.minus': 'Paint over a part that should not be there.',
      'pho.again': 'Found again from your outline. Undo brings the old one back.',
      'pho.err.none': 'No outline found there. Try a wider loop, or tap points.',
      'pho.err.outline': 'Make the outline first.',
      'pho.err.self': 'The outline crosses itself. Move or delete points.',
      'pho.how': 'How do you know the size?',
      'pho.how.paper': 'A sheet of paper on the piece',
      'pho.paper.lead': 'Lay one sheet of printer paper flat on the piece, completely on it. It sets the size and corrects the camera angle.',
      'pho.paper.a4': 'A4',
      'pho.paper.a3': 'A3',
      'pho.paper.letter': 'Letter',
      'pho.paper.look': 'Looking for the paper…',
      'pho.paper.ok': 'Paper found. Check that the green line runs along its edges; drag a corner if not. For a big piece, a measured distance makes it more precise.',
      'pho.paper.tap': 'No paper found by itself. Tap the middle of the paper.',
      'pho.paper.hand': 'No clear paper edges found there. Drag the four corners onto the corners of the paper.',
      'pho.err.paper': 'Tap the paper first.',
      'pho.warn.paperfar': 'The paper is small for this piece, so the far edges are less certain. Measure one long distance too, or add a second sheet of paper.',
      'pho.warn.paper': 'The paper does not fit. Check its corners, that it lies flat, and the paper size chosen.',
      'pho.how.dist': 'I measured distances',
      'pho.how.cards': 'Bank cards on the piece',
      'pho.cards.lead': 'Lay three or four bank cards (at least two) flat on the piece, far apart and completely on it. Any card of that size will do, such as a loyalty card. They set the size and correct the camera angle.',
      'pho.card.first': 'Tap the middle of a card.',
      'pho.card.next': 'Tap the middle of the next card.',
      'pho.card.hand': 'No clear card edges found there. Drag the four corners to where the sides would meet (the real corners are round).',
      'pho.card': 'Card {i}',
      'pho.err.card': 'Tap a card first.',
      'pho.err.cardcross': 'The corners of a card cross. Drag them so they go round the card.',
      'pho.warn.onecard': 'One card gives a rough size only. Add a card far from it, or a measured distance.',
      'pho.warn.card': 'Card {i} does not fit. Check its corners, and that it lies flat.',
      'pho.warn.cardangle': 'These cards fit more than one camera angle. Add a card further away, or a measured distance.',
      'pho.acc': 'Estimated accuracy: about ± {v} on {l}, if the piece is flat.',
      'pho.how.rect': 'Something rectangular in the picture',
      'pho.how.above': 'Taken straight from above',
      'pho.dist.lead': 'Tap two points whose real distance you know, then type it. Two distances set the proportions, three or four also correct the camera angle. Spread them over the piece in different directions.',
      'pho.rect.lead': 'Drag the four corners onto the rectangle. It must lie flat on the piece.',
      'pho.above.lead': 'Measure one distance on the piece.',
      'pho.ref': 'What is the rectangle?',
      'pho.ref.sheet': 'The piece itself',
      'pho.ref.other': 'Another rectangle',
      'pho.unknown': 'I don\'t know its size',
      'pho.width': 'Width ({u})',
      'pho.height': 'Height ({u})',
      'pho.swap': 'Swap width and height',
      'pho.err.cross': 'The four corners cross or lie on one line. Drag them so they go round the rectangle.',
      'pho.err.size': 'Fill in the width and the height, or tick "I don\'t know its size".',
      'pho.dist': 'Distance {i}',
      'pho.real': 'Real length ({u})',
      'pho.diff': '{v} off',
      'pho.remove': 'Remove',
      'pho.addDist': 'Measure a distance',
      'pho.addDist2': 'Add another distance',
      'pho.tapA': 'Tap the first point.',
      'pho.tapB': 'Tap the second point.',
      'pho.warn.contradict': 'The distances do not agree. Check distance {i}: it is {v} off.',
      'pho.warn.ambiguous': 'These distances fit more than one camera angle. Measure one more.',
      'pho.warn.parallel': 'The distances all run the same way. Measure one across them too.',
      'pho.warn.inconsistent': 'The distances do not agree. Check points and lengths.',
      'pho.warn.steep': 'These distances need a very steep camera angle. Check them.',
      'pho.preview': 'Straightened piece',
      'pho.turn': 'Turn 90°',
      'pho.grid': 'Squares of {v}',
      'pho.inset': 'Keep the outline this much inside ({u})',
      'pho.name': 'Name',
      'pho.name.ph': 'Remnant',
      'pho.qty': 'Quantity',
      'pho.result': '{size}, area {area}',
      'pho.noPhoto': 'The photo is no longer available. You can change the size, margin, name and quantity.',
      'pho.err.scale': 'Give the real length of a distance first.',
      'pho.err.inset': 'Nothing is left with this margin.',
      'pho.err.range': 'This size cannot be right. Check the distances.',
      'pho.discard': 'Close and lose this work?',
      'pho.keep': 'Keep working',
      'pho.lose': 'Close',
      'pho.canvas': 'Photo. Scroll or pinch to zoom.',
    },
    nl: {
      'pho.title': 'Plaat uit een foto',
      'pho.editTitle': 'Fotoplaat bewerken',
      'pho.close': 'Sluiten',
      'pho.step1': 'Foto',
      'pho.step2': 'Omtrek',
      'pho.step3': 'Maat',
      'pho.back': 'Terug',
      'pho.next': 'Verder',
      'pho.add': 'Plaat toevoegen',
      'pho.save': 'Opslaan',
      'pho.fit': 'Passend',
      'pho.zoomIn': 'Inzoomen',
      'pho.zoomOut': 'Uitzoomen',
      'pho.choose': 'Kies of maak een foto',
      'pho.drop': 'of sleep hier een afbeelding heen',
      'pho.other': 'Andere foto kiezen',
      'pho.tips': 'Voor het beste resultaat',
      'pho.tip1': 'Ga zo recht mogelijk voor het stuk staan.',
      'pho.tip2': 'Zorg dat het hele stuk in beeld is.',
      'pho.tip3': 'Een achtergrond met een andere kleur helpt.',
      'pho.tip4': 'Leg één vel A4 plat op het stuk: dat geeft de maat. Meten is niet nodig.',
      'pho.private': 'De foto blijft op dit apparaat.',
      'pho.loading': 'Foto wordt gelezen…',
      'pho.err.read': 'Dit bestand kan niet als afbeelding worden gelezen. Gebruik een JPG of PNG.',
      'pho.err.heic': 'Dit is een HEIC-foto, die deze browser niet kan lezen. Sla hem op of verstuur hem als JPG en probeer opnieuw.',
      'pho.draw': 'Er omheen tekenen',
      'pho.points': 'Punten tikken',
      'pho.plus': 'Hoort erbij',
      'pho.minus': 'Hoort er niet bij',
      'pho.brush': 'Penseelgrootte',
      'pho.del': 'Punt wissen',
      'pho.undo': 'Ongedaan',
      'pho.reset': 'Opnieuw beginnen',
      'pho.closeRing': 'Omtrek sluiten',
      'pho.looking': 'Omtrek wordt gezocht…',
      'pho.auto.ok': 'Klopt dit? Druk dan op Verder. Zo niet, teken er omheen of gebruik de twee penselen.',
      'pho.auto.no': 'Teken een ruwe lus om het stuk, of tik erop.',
      'pho.auto.off': 'Automatisch zoeken is hier niet beschikbaar. Teken een ruwe lus om het stuk, of tik erop.',
      'pho.hint.draw': 'Teken een ruwe lus om het stuk, of tik erop.',
      'pho.hint.tap': 'Tik de hoeken een voor een rond het stuk. Tik op het eerste punt om te sluiten.',
      'pho.hint.edit': 'Sleep punten. Tik op een rand voor een extra punt. Tik op een punt en wis het.',
      'pho.hint.plus': 'Schilder over een deel dat ontbreekt.',
      'pho.hint.minus': 'Schilder over een deel dat er niet hoort.',
      'pho.again': 'Opnieuw gezocht vanaf uw omtrek. Met Ongedaan komt de oude terug.',
      'pho.err.none': 'Daar is geen omtrek gevonden. Probeer een ruimere lus, of tik punten.',
      'pho.err.outline': 'Maak eerst de omtrek.',
      'pho.err.self': 'De omtrek kruist zichzelf. Verplaats of wis punten.',
      'pho.how': 'Hoe weet u de maat?',
      'pho.how.paper': 'Een vel papier op het stuk',
      'pho.paper.lead': 'Leg één vel printerpapier plat op het stuk, er helemaal op. Het geeft de maat en corrigeert de camerahoek.',
      'pho.paper.a4': 'A4',
      'pho.paper.a3': 'A3',
      'pho.paper.letter': 'Letter',
      'pho.paper.look': 'Papier zoeken…',
      'pho.paper.ok': 'Papier gevonden. Kijk of de groene lijn langs de randen loopt; versleep anders een hoek. Bij een groot stuk maakt een gemeten afstand het nauwkeuriger.',
      'pho.paper.tap': 'Papier niet vanzelf gevonden. Tik op het midden van het papier.',
      'pho.paper.hand': 'Daar zijn geen duidelijke papierranden gevonden. Sleep de vier hoeken naar de hoeken van het papier.',
      'pho.err.paper': 'Tik eerst op het papier.',
      'pho.warn.paperfar': 'Het papier is klein voor dit stuk, dus de verre randen zijn minder zeker. Meet ook één lange afstand, of leg er een tweede vel bij.',
      'pho.warn.paper': 'Het papier klopt niet. Controleer de hoeken, of het plat ligt, en het gekozen papierformaat.',
      'pho.how.dist': 'Ik heb afstanden gemeten',
      'pho.how.cards': 'Bankpassen op het stuk',
      'pho.cards.lead': 'Leg drie of vier bankpassen (minstens twee) plat op het stuk, ver uit elkaar en er helemaal op. Elke pas van dat formaat is goed, zoals een klantenkaart. Ze bepalen de maat en corrigeren de camerahoek.',
      'pho.card.first': 'Tik op het midden van een pas.',
      'pho.card.next': 'Tik op het midden van de volgende pas.',
      'pho.card.hand': 'Daar zijn geen duidelijke randen van een pas gevonden. Sleep de vier hoeken naar waar de zijden elkaar zouden raken (de echte hoeken zijn rond).',
      'pho.card': 'Pas {i}',
      'pho.err.card': 'Tik eerst op een pas.',
      'pho.err.cardcross': 'De hoeken van een pas kruisen elkaar. Sleep ze zo dat ze rond de pas lopen.',
      'pho.warn.onecard': 'Eén pas geeft alleen een ruwe maat. Voeg een pas toe die er ver vandaan ligt, of een gemeten afstand.',
      'pho.warn.card': 'Pas {i} past niet. Controleer de hoeken en of de pas plat ligt.',
      'pho.warn.cardangle': 'Deze passen kloppen bij meer dan één camerahoek. Voeg een pas toe die verder weg ligt, of een gemeten afstand.',
      'pho.acc': 'Geschatte nauwkeurigheid: ongeveer ± {v} op {l}, als het stuk vlak is.',
      'pho.how.rect': 'Iets rechthoekigs op de foto',
      'pho.how.above': 'Recht van boven genomen',
      'pho.dist.lead': 'Tik twee punten waarvan u de echte afstand weet en typ die. Twee afstanden bepalen de verhouding, drie of vier corrigeren ook de camerahoek. Verdeel ze over het stuk, in verschillende richtingen.',
      'pho.rect.lead': 'Sleep de vier hoeken op de rechthoek. Die moet vlak op het stuk liggen.',
      'pho.above.lead': 'Meet één afstand op het stuk.',
      'pho.ref': 'Wat is de rechthoek?',
      'pho.ref.sheet': 'Het stuk zelf',
      'pho.ref.other': 'Een andere rechthoek',
      'pho.unknown': 'Ik weet de maat ervan niet',
      'pho.width': 'Breedte ({u})',
      'pho.height': 'Hoogte ({u})',
      'pho.swap': 'Breedte en hoogte wisselen',
      'pho.err.cross': 'De vier hoeken kruisen elkaar of liggen op een lijn. Sleep ze rondom de rechthoek.',
      'pho.err.size': 'Vul breedte en hoogte in, of vink "Ik weet de maat ervan niet" aan.',
      'pho.dist': 'Afstand {i}',
      'pho.real': 'Echte lengte ({u})',
      'pho.diff': '{v} verschil',
      'pho.remove': 'Weg',
      'pho.addDist': 'Een afstand meten',
      'pho.addDist2': 'Nog een afstand meten',
      'pho.tapA': 'Tik het eerste punt.',
      'pho.tapB': 'Tik het tweede punt.',
      'pho.warn.contradict': 'De afstanden kloppen niet met elkaar. Controleer afstand {i}: die scheelt {v}.',
      'pho.warn.ambiguous': 'Deze afstanden passen bij meer dan één camerahoek. Meet er nog een.',
      'pho.warn.parallel': 'De afstanden lopen allemaal dezelfde kant op. Meet er ook een dwars erop.',
      'pho.warn.inconsistent': 'De afstanden kloppen niet met elkaar. Controleer punten en lengtes.',
      'pho.warn.steep': 'Deze afstanden vragen een heel schuine camerahoek. Controleer ze.',
      'pho.preview': 'Rechtgezet stuk',
      'pho.turn': '90° draaien',
      'pho.grid': 'Vakjes van {v}',
      'pho.inset': 'Omtrek zoveel naar binnen houden ({u})',
      'pho.name': 'Naam',
      'pho.name.ph': 'Restplaat',
      'pho.qty': 'Aantal',
      'pho.result': '{size}, oppervlak {area}',
      'pho.noPhoto': 'De foto is niet meer beschikbaar. U kunt maat, marge, naam en aantal aanpassen.',
      'pho.err.scale': 'Geef eerst de echte lengte van een afstand.',
      'pho.err.inset': 'Met deze marge blijft er niets over.',
      'pho.err.range': 'Deze maat kan niet kloppen. Controleer de afstanden.',
      'pho.discard': 'Sluiten en dit werk kwijtraken?',
      'pho.keep': 'Doorgaan',
      'pho.lose': 'Sluiten',
      'pho.canvas': 'Foto. Scrol of knijp om te zoomen.',
    },
    fr: {
      'pho.title': 'Plaque depuis une photo',
      'pho.editTitle': 'Modifier la plaque photo',
      'pho.close': 'Fermer',
      'pho.step1': 'Photo',
      'pho.step2': 'Contour',
      'pho.step3': 'Taille',
      'pho.back': 'Retour',
      'pho.next': 'Suivant',
      'pho.add': 'Ajouter la plaque',
      'pho.save': 'Enregistrer',
      'pho.fit': 'Ajuster',
      'pho.zoomIn': 'Zoom avant',
      'pho.zoomOut': 'Zoom arrière',
      'pho.choose': 'Choisir ou prendre une photo',
      'pho.drop': 'ou déposez une image ici',
      'pho.other': 'Choisir une autre photo',
      'pho.tips': 'Pour un bon résultat',
      'pho.tip1': 'Placez-vous le plus en face possible de la pièce.',
      'pho.tip2': 'Toute la pièce doit être visible.',
      'pho.tip3': 'Un fond d\'une autre couleur aide.',
      'pho.tip4': 'Posez une feuille A4 à plat sur la pièce : elle donne la taille. Rien à mesurer.',
      'pho.private': 'La photo reste sur cet appareil.',
      'pho.loading': 'Lecture de la photo…',
      'pho.err.read': 'Ce fichier ne peut pas être lu comme image. Utilisez un JPG ou un PNG.',
      'pho.err.heic': 'C\'est une photo HEIC, que ce navigateur ne sait pas lire. Enregistrez-la ou envoyez-la en JPG et réessayez.',
      'pho.draw': 'Entourer la pièce',
      'pho.points': 'Toucher des points',
      'pho.plus': 'En fait partie',
      'pho.minus': 'N\'en fait pas partie',
      'pho.brush': 'Taille du pinceau',
      'pho.del': 'Supprimer le point',
      'pho.undo': 'Annuler',
      'pho.reset': 'Recommencer',
      'pho.closeRing': 'Fermer le contour',
      'pho.looking': 'Recherche du contour…',
      'pho.auto.ok': 'Est-ce juste ? Alors appuyez sur Suivant. Sinon, entourez la pièce ou utilisez les deux pinceaux.',
      'pho.auto.no': 'Tracez une boucle grossière autour de la pièce, ou touchez-la.',
      'pho.auto.off': 'La recherche automatique n\'est pas disponible ici. Tracez une boucle grossière autour de la pièce, ou touchez-la.',
      'pho.hint.draw': 'Tracez une boucle grossière autour de la pièce, ou touchez-la.',
      'pho.hint.tap': 'Touchez les coins un par un autour de la pièce. Touchez le premier point pour fermer.',
      'pho.hint.edit': 'Déplacez les points. Touchez un bord pour ajouter un point. Touchez un point puis supprimez-le.',
      'pho.hint.plus': 'Peignez une partie qui manque.',
      'pho.hint.minus': 'Peignez une partie en trop.',
      'pho.again': 'Recherche refaite à partir de votre contour. Annuler rend l\'ancien.',
      'pho.err.none': 'Aucun contour trouvé ici. Essayez une boucle plus large, ou touchez des points.',
      'pho.err.outline': 'Tracez d\'abord le contour.',
      'pho.err.self': 'Le contour se croise. Déplacez ou supprimez des points.',
      'pho.how': 'Comment connaissez-vous la taille ?',
      'pho.how.paper': 'Une feuille de papier sur la pièce',
      'pho.paper.lead': 'Posez une feuille de papier d\'imprimante bien à plat, entièrement sur la pièce. Elle donne la taille et corrige l\'angle de prise de vue.',
      'pho.paper.a4': 'A4',
      'pho.paper.a3': 'A3',
      'pho.paper.letter': 'Letter',
      'pho.paper.look': 'Recherche de la feuille…',
      'pho.paper.ok': 'Feuille trouvée. Vérifiez que la ligne verte suit ses bords ; sinon, faites glisser un coin. Pour une grande pièce, une distance mesurée est plus précise.',
      'pho.paper.tap': 'Feuille non trouvée. Touchez le milieu de la feuille.',
      'pho.paper.hand': 'Aucun bord net trouvé ici. Faites glisser les quatre coins sur les coins de la feuille.',
      'pho.err.paper': 'Touchez d\'abord la feuille.',
      'pho.warn.paperfar': 'La feuille est petite pour cette pièce : les bords éloignés sont moins sûrs. Mesurez aussi une longue distance, ou ajoutez une deuxième feuille.',
      'pho.warn.paper': 'La feuille ne correspond pas. Vérifiez ses coins, qu\'elle est à plat, et le format choisi.',
      'pho.how.dist': 'J\'ai mesuré des distances',
      'pho.how.cards': 'Cartes bancaires sur la pièce',
      'pho.cards.lead': 'Posez trois ou quatre cartes bancaires (au moins deux) à plat sur la pièce, bien écartées et entièrement dessus. Toute carte de ce format convient, comme une carte de fidélité. Elles donnent la taille et corrigent l\'angle de vue.',
      'pho.card.first': 'Touchez le milieu d\'une carte.',
      'pho.card.next': 'Touchez le milieu de la carte suivante.',
      'pho.card.hand': 'Aucun bord de carte net trouvé ici. Faites glisser les quatre coins là où les côtés se rejoindraient (les vrais coins sont arrondis).',
      'pho.card': 'Carte {i}',
      'pho.err.card': 'Touchez d\'abord une carte.',
      'pho.err.cardcross': 'Les coins d\'une carte se croisent. Faites-les glisser pour qu\'ils fassent le tour de la carte.',
      'pho.warn.onecard': 'Une seule carte ne donne qu\'une taille approximative. Ajoutez une carte éloignée ou une distance mesurée.',
      'pho.warn.card': 'La carte {i} ne correspond pas. Vérifiez ses coins et qu\'elle est bien à plat.',
      'pho.warn.cardangle': 'Ces cartes correspondent à plusieurs angles de vue. Ajoutez une carte plus loin ou une distance mesurée.',
      'pho.acc': 'Précision estimée : environ ± {v} sur {l}, si la pièce est plane.',
      'pho.how.rect': 'Un objet rectangulaire sur la photo',
      'pho.how.above': 'Prise à la verticale',
      'pho.dist.lead': 'Touchez deux points dont vous connaissez la distance réelle, puis saisissez-la. Deux distances fixent les proportions, trois ou quatre corrigent aussi l\'angle. Répartissez-les sur la pièce, dans des directions différentes.',
      'pho.rect.lead': 'Placez les quatre coins sur le rectangle. Il doit être à plat sur la pièce.',
      'pho.above.lead': 'Mesurez une distance sur la pièce.',
      'pho.ref': 'Quel est le rectangle ?',
      'pho.ref.sheet': 'La pièce elle-même',
      'pho.ref.other': 'Un autre rectangle',
      'pho.unknown': 'Je ne connais pas sa taille',
      'pho.width': 'Largeur ({u})',
      'pho.height': 'Hauteur ({u})',
      'pho.swap': 'Permuter largeur et hauteur',
      'pho.err.cross': 'Les quatre coins se croisent ou sont alignés. Placez-les autour du rectangle.',
      'pho.err.size': 'Indiquez la largeur et la hauteur, ou cochez « Je ne connais pas sa taille ».',
      'pho.dist': 'Distance {i}',
      'pho.real': 'Longueur réelle ({u})',
      'pho.diff': 'écart {v}',
      'pho.remove': 'Retirer',
      'pho.addDist': 'Mesurer une distance',
      'pho.addDist2': 'Ajouter une distance',
      'pho.tapA': 'Touchez le premier point.',
      'pho.tapB': 'Touchez le second point.',
      'pho.warn.contradict': 'Les distances ne concordent pas. Vérifiez la distance {i} : écart de {v}.',
      'pho.warn.ambiguous': 'Ces distances correspondent à plusieurs angles de vue. Mesurez-en une de plus.',
      'pho.warn.parallel': 'Les distances vont toutes dans le même sens. Mesurez-en une en travers.',
      'pho.warn.inconsistent': 'Les distances ne concordent pas. Vérifiez points et longueurs.',
      'pho.warn.steep': 'Ces distances demandent un angle de vue très incliné. Vérifiez-les.',
      'pho.preview': 'Pièce redressée',
      'pho.turn': 'Tourner de 90°',
      'pho.grid': 'Carreaux de {v}',
      'pho.inset': 'Rentrer le contour de ({u})',
      'pho.name': 'Nom',
      'pho.name.ph': 'Chute',
      'pho.qty': 'Quantité',
      'pho.result': '{size}, surface {area}',
      'pho.noPhoto': 'La photo n\'est plus disponible. Vous pouvez changer la taille, la marge, le nom et la quantité.',
      'pho.err.scale': 'Donnez d\'abord la longueur réelle d\'une distance.',
      'pho.err.inset': 'Il ne reste rien avec cette marge.',
      'pho.err.range': 'Cette taille ne peut pas être juste. Vérifiez les distances.',
      'pho.discard': 'Fermer et perdre ce travail ?',
      'pho.keep': 'Continuer',
      'pho.lose': 'Fermer',
      'pho.canvas': 'Photo. Molette ou pincement pour zoomer.',
    },
    es: {
      'pho.title': 'Chapa desde una foto',
      'pho.editTitle': 'Editar chapa de foto',
      'pho.close': 'Cerrar',
      'pho.step1': 'Foto',
      'pho.step2': 'Contorno',
      'pho.step3': 'Tamaño',
      'pho.back': 'Atrás',
      'pho.next': 'Siguiente',
      'pho.add': 'Añadir chapa',
      'pho.save': 'Guardar',
      'pho.fit': 'Ajustar',
      'pho.zoomIn': 'Acercar',
      'pho.zoomOut': 'Alejar',
      'pho.choose': 'Elegir o hacer una foto',
      'pho.drop': 'o suelte aquí una imagen',
      'pho.other': 'Elegir otra foto',
      'pho.tips': 'Para el mejor resultado',
      'pho.tip1': 'Póngase lo más de frente posible a la pieza.',
      'pho.tip2': 'Que se vea la pieza entera.',
      'pho.tip3': 'Ayuda un fondo de otro color.',
      'pho.tip4': 'Ponga una hoja A4 plana sobre la pieza: da el tamaño. No hace falta medir.',
      'pho.private': 'La foto se queda en este dispositivo.',
      'pho.loading': 'Leyendo la foto…',
      'pho.err.read': 'Este archivo no se puede leer como imagen. Use un JPG o PNG.',
      'pho.err.heic': 'Es una foto HEIC, que este navegador no puede leer. Guárdela o envíela como JPG y pruebe otra vez.',
      'pho.draw': 'Rodear la pieza',
      'pho.points': 'Tocar puntos',
      'pho.plus': 'Forma parte',
      'pho.minus': 'No forma parte',
      'pho.brush': 'Tamaño del pincel',
      'pho.del': 'Borrar punto',
      'pho.undo': 'Deshacer',
      'pho.reset': 'Empezar de nuevo',
      'pho.closeRing': 'Cerrar contorno',
      'pho.looking': 'Buscando el contorno…',
      'pho.auto.ok': '¿Está bien? Entonces pulse Siguiente. Si no, rodee la pieza o use los dos pinceles.',
      'pho.auto.no': 'Trace un lazo aproximado alrededor de la pieza, o tóquela.',
      'pho.auto.off': 'La búsqueda automática no está disponible aquí. Trace un lazo aproximado alrededor de la pieza, o tóquela.',
      'pho.hint.draw': 'Trace un lazo aproximado alrededor de la pieza, o tóquela.',
      'pho.hint.tap': 'Toque las esquinas una a una alrededor de la pieza. Toque el primer punto para cerrar.',
      'pho.hint.edit': 'Arrastre puntos. Toque un borde para añadir un punto. Toque un punto y bórrelo.',
      'pho.hint.plus': 'Pinte una parte que falta.',
      'pho.hint.minus': 'Pinte una parte que sobra.',
      'pho.again': 'Se ha buscado de nuevo desde su contorno. Deshacer recupera el anterior.',
      'pho.err.none': 'No se encontró contorno ahí. Pruebe un lazo más amplio, o toque puntos.',
      'pho.err.outline': 'Haga primero el contorno.',
      'pho.err.self': 'El contorno se cruza consigo mismo. Mueva o borre puntos.',
      'pho.how': '¿Cómo sabe el tamaño?',
      'pho.how.paper': 'Una hoja de papel sobre la pieza',
      'pho.paper.lead': 'Ponga una hoja de papel de impresora plana, entera sobre la pieza. Da el tamaño y corrige el ángulo de la cámara.',
      'pho.paper.a4': 'A4',
      'pho.paper.a3': 'A3',
      'pho.paper.letter': 'Letter',
      'pho.paper.look': 'Buscando el papel…',
      'pho.paper.ok': 'Papel encontrado. Compruebe que la línea verde sigue sus bordes; si no, arrastre una esquina. En una pieza grande, una distancia medida da más precisión.',
      'pho.paper.tap': 'No se encontró el papel. Toque el centro del papel.',
      'pho.paper.hand': 'Ahí no se ven bordes claros. Arrastre las cuatro esquinas a las del papel.',
      'pho.err.paper': 'Toque primero el papel.',
      'pho.warn.paperfar': 'El papel es pequeño para esta pieza: los bordes lejanos son menos seguros. Mida también una distancia larga o añada otra hoja.',
      'pho.warn.paper': 'El papel no encaja. Revise sus esquinas, que esté plano y el formato elegido.',
      'pho.how.dist': 'He medido distancias',
      'pho.how.cards': 'Tarjetas bancarias sobre la pieza',
      'pho.cards.lead': 'Coloque tres o cuatro tarjetas bancarias (al menos dos) planas sobre la pieza, separadas y completamente dentro de ella. Sirve cualquier tarjeta de ese formato, como una de fidelidad. Dan el tamaño y corrigen el ángulo de la cámara.',
      'pho.card.first': 'Toque el centro de una tarjeta.',
      'pho.card.next': 'Toque el centro de la siguiente tarjeta.',
      'pho.card.hand': 'No se encontraron bordes claros de una tarjeta ahí. Arrastre las cuatro esquinas hasta donde se unirían los lados (las esquinas reales son redondas).',
      'pho.card': 'Tarjeta {i}',
      'pho.err.card': 'Toque primero una tarjeta.',
      'pho.err.cardcross': 'Las esquinas de una tarjeta se cruzan. Arrástrelas para que rodeen la tarjeta.',
      'pho.warn.onecard': 'Una sola tarjeta da solo un tamaño aproximado. Añada una tarjeta lejos de ella o una distancia medida.',
      'pho.warn.card': 'La tarjeta {i} no encaja. Revise sus esquinas y que esté plana.',
      'pho.warn.cardangle': 'Estas tarjetas encajan con más de un ángulo de cámara. Añada una tarjeta más lejos o una distancia medida.',
      'pho.acc': 'Precisión estimada: aprox. ± {v} en {l}, si la pieza es plana.',
      'pho.how.rect': 'Algo rectangular en la foto',
      'pho.how.above': 'Hecha justo desde arriba',
      'pho.dist.lead': 'Toque dos puntos cuya distancia real conozca y escríbala. Dos distancias fijan las proporciones, tres o cuatro corrigen además el ángulo. Repártalas por la pieza, en direcciones distintas.',
      'pho.rect.lead': 'Arrastre las cuatro esquinas sobre el rectángulo. Debe estar plano sobre la pieza.',
      'pho.above.lead': 'Mida una distancia en la pieza.',
      'pho.ref': '¿Cuál es el rectángulo?',
      'pho.ref.sheet': 'La propia pieza',
      'pho.ref.other': 'Otro rectángulo',
      'pho.unknown': 'No sé su tamaño',
      'pho.width': 'Ancho ({u})',
      'pho.height': 'Alto ({u})',
      'pho.swap': 'Intercambiar ancho y alto',
      'pho.err.cross': 'Las cuatro esquinas se cruzan o están en línea. Colóquelas alrededor del rectángulo.',
      'pho.err.size': 'Indique ancho y alto, o marque "No sé su tamaño".',
      'pho.dist': 'Distancia {i}',
      'pho.real': 'Longitud real ({u})',
      'pho.diff': '{v} de diferencia',
      'pho.remove': 'Quitar',
      'pho.addDist': 'Medir una distancia',
      'pho.addDist2': 'Añadir otra distancia',
      'pho.tapA': 'Toque el primer punto.',
      'pho.tapB': 'Toque el segundo punto.',
      'pho.warn.contradict': 'Las distancias no concuerdan. Revise la distancia {i}: difiere {v}.',
      'pho.warn.ambiguous': 'Estas distancias encajan con más de un ángulo de cámara. Mida una más.',
      'pho.warn.parallel': 'Todas las distancias van en la misma dirección. Mida también una atravesada.',
      'pho.warn.inconsistent': 'Las distancias no concuerdan. Revise puntos y longitudes.',
      'pho.warn.steep': 'Estas distancias exigen un ángulo de cámara muy inclinado. Revíselas.',
      'pho.preview': 'Pieza enderezada',
      'pho.turn': 'Girar 90°',
      'pho.grid': 'Cuadros de {v}',
      'pho.inset': 'Meter el contorno hacia dentro ({u})',
      'pho.name': 'Nombre',
      'pho.name.ph': 'Retal',
      'pho.qty': 'Cantidad',
      'pho.result': '{size}, superficie {area}',
      'pho.noPhoto': 'La foto ya no está disponible. Puede cambiar tamaño, margen, nombre y cantidad.',
      'pho.err.scale': 'Indique primero la longitud real de una distancia.',
      'pho.err.inset': 'Con este margen no queda nada.',
      'pho.err.range': 'Este tamaño no puede ser correcto. Revise las distancias.',
      'pho.discard': '¿Cerrar y perder este trabajo?',
      'pho.keep': 'Seguir',
      'pho.lose': 'Cerrar',
      'pho.canvas': 'Foto. Rueda o pellizco para acercar.',
    },
  };
  if (root.I18n) for (const code in STRINGS) root.I18n.add(code, STRINGS[code]);

  // ---------- the dialog ----------
  const pictures = new Map(); // id -> canvas with the photo
  const T = (k, v) => (root.I18n ? root.I18n.t(k, v) : k);
  const MAX_PHOTO = 3000, SEG_MAX = 1200, HANDLE = 22, EDGE = 14;
  let dom = null, S = null;

  const radio = (name, value, key) => '<label class="pho-check"><input type="radio" name="' + name + '" value="' + value + '"><span data-i18n="' + key + '"></span></label>';
  const button = (cls, key) => '<button type="button" class="ghost ' + cls + '" data-i18n="' + key + '"></button>';
  const tpl = () =>
    '<div class="gm pho" role="dialog" aria-modal="true" aria-labelledby="phoTitle">' +
    '<div class="pho-head"><b id="phoTitle"></b><ol class="pho-steps">' +
    [1, 2, 3].map((i) => '<li data-s="' + i + '"><span class="pho-n">' + i + '</span><span class="pho-l" data-i18n="pho.step' + i + '"></span></li>').join('') +
    '</ol><button type="button" class="icon pho-x" data-i18n-aria="pho.close" data-i18n-title="pho.close">×</button></div>' +
    '<div class="pho-body">' +
    '<div class="pho-stage"><canvas class="pho-cv" tabindex="0" data-i18n-aria="pho.canvas"></canvas>' +
    '<div class="pho-busy" role="status" hidden><i></i><span data-i18n="pho.looking"></span></div>' +
    '<div class="pho-empty"><label class="pho-file"><input type="file" accept="image/*"><span data-i18n="pho.choose"></span></label><span class="muted" data-i18n="pho.drop"></span></div>' +
    '<div class="pho-zoom"><button type="button" class="ghost pho-zout" data-i18n-aria="pho.zoomOut" data-i18n-title="pho.zoomOut">−</button><button type="button" class="ghost pho-zin" data-i18n-aria="pho.zoomIn" data-i18n-title="pho.zoomIn">+</button>' + button('pho-zfit', 'pho.fit') + '</div></div>' +
    '<div class="pho-side">' +
    // 1
    '<section data-pane="1"><p class="pho-status" role="status"></p><label class="pho-file pho-again"><input type="file" accept="image/*"><span data-i18n="pho.other"></span></label>' +
    '<b data-i18n="pho.tips"></b><ul class="pho-tips"><li data-i18n="pho.tip1"></li><li data-i18n="pho.tip2"></li><li data-i18n="pho.tip3"></li><li data-i18n="pho.tip4"></li></ul><p class="muted" data-i18n="pho.private"></p></section>' +
    // 2
    '<section data-pane="2"><p class="pho-hint" role="status"></p>' +
    '<div class="pho-seg pho-make">' + ['draw', 'points'].map((t) => '<button type="button" data-tool="' + t + '" data-i18n="pho.' + t + '"></button>').join('') + '</div>' +
    '<div class="pho-seg pho-brushes">' + ['plus', 'minus'].map((t) => '<button type="button" data-tool="' + t + '" data-i18n="pho.' + t + '"></button>').join('') + '</div>' +
    '<label class="pho-field pho-size"><span data-i18n="pho.brush"></span><input type="range" class="pho-brush" min="6" max="40" step="1"></label>' +
    '<div class="pho-tools">' + button('pho-closering', 'pho.closeRing') + button('pho-del', 'pho.del') + button('pho-undo', 'pho.undo') + button('pho-reset', 'pho.reset') + '</div></section>' +
    // 3
    '<section data-pane="3"><p class="pho-nophoto" data-i18n="pho.noPhoto"></p>' +
    '<fieldset class="pho-refs pho-how"><legend data-i18n="pho.how"></legend>' + ['paper', 'dist', 'cards', 'rect', 'above'].map((m) => radio('phoHow', m, 'pho.how.' + m)).join('') + '</fieldset>' +
    '<div class="pho-rect"><fieldset class="pho-refs"><legend data-i18n="pho.ref"></legend>' + ['sheet', 'other'].map((r) => radio('phoRef', r, 'pho.ref.' + r)).join('') + '</fieldset>' +
    '<div class="pho-sizes"><label class="pho-check"><input type="checkbox" class="pho-unknown"><span data-i18n="pho.unknown"></span></label>' +
    '<div class="pho-row"><label class="pho-field"><span class="pho-wl"></span><input type="text" inputmode="decimal" class="pho-w"></label><label class="pho-field"><span class="pho-hl"></span><input type="text" inputmode="decimal" class="pho-h"></label></div></div>' +
    button('pho-swap', 'pho.swap') + '</div>' +
    '<div class="pho-seg pho-papers" role="group">' + ['a4', 'a3', 'letter'].map((t) => '<button type="button" data-paper="' + t + '" data-i18n="pho.paper.' + t + '"></button>').join('') + '</div>' +
    '<p class="pho-lead"></p><p class="pho-tap" role="status"></p><div class="pho-cards"></div><div class="pho-pairs"></div><p class="pho-warn" role="status"></p>' +
    button('pho-adddist', 'pho.addDist') +
    '<div class="pho-prevbox"><b data-i18n="pho.preview"></b><canvas class="pho-prev"></canvas><div class="pho-prevrow"><span class="muted pho-grid"></span>' + button('pho-turn', 'pho.turn') + '</div></div>' +
    '<p class="pho-result" role="status"></p><p class="pho-acc muted"></p>' +
    '<label class="pho-field"><span class="pho-il"></span><input type="text" inputmode="decimal" class="pho-inset"></label>' +
    '<div class="pho-row"><label class="pho-field pho-grow"><span data-i18n="pho.name"></span><input type="text" class="pho-name" maxlength="80" data-i18n-placeholder="pho.name.ph"></label>' +
    '<label class="pho-field"><span data-i18n="pho.qty"></span><input type="number" class="pho-qty" min="1" max="999" step="1"></label></div></section>' +
    '</div></div>' +
    '<div class="pho-foot">' + button('pho-back', 'pho.back') + '<span class="pho-msg" role="status"></span><button type="button" class="primary pho-next"></button></div>' +
    '<div class="pho-confirm" hidden><div role="alertdialog" aria-labelledby="phoConfirm"><p id="phoConfirm" data-i18n="pho.discard"></p>' + button('pho-keep', 'pho.keep') + '<button type="button" class="dark pho-lose" data-i18n="pho.lose"></button></div></div>' +
    '</div>';

  function build() {
    const back = document.createElement('div');
    back.className = 'gm-back pho-back-layer'; back.hidden = true;
    back.innerHTML = tpl(); // static markup of our own only; user text goes in with textContent / value
    document.body.appendChild(back);
    const q = (s) => back.querySelector(s), qa = (s) => [...back.querySelectorAll(s)];
    dom = { back, box: q('.pho'), title: q('#phoTitle') };
    for (const n of ['stage', 'cv', 'busy', 'empty', 'zoom', 'status', 'again', 'hint', 'brushes', 'size', 'brush', 'closering', 'del', 'undo', 'reset',
      'nophoto', 'how', 'rect', 'sizes', 'unknown', 'w', 'h', 'swap', 'lead', 'tap', 'cards', 'pairs', 'warn', 'acc', 'adddist', 'prevbox', 'prev', 'grid', 'turn', 'result', 'inset', 'name', 'qty', 'msg', 'next', 'confirm', 'keep']) dom[n] = q('.pho-' + n);
    Object.assign(dom, { steps: qa('.pho-steps li'), panes: qa('[data-pane]'), tools: qa('[data-tool]'), hows: qa('input[name=phoHow]'), refs: qa('input[name=phoRef]'), back1: q('.pho-back') });

    q('.pho-x').addEventListener('click', () => askClose());
    dom.keep.addEventListener('click', () => { dom.confirm.hidden = true; dom.next.focus(); });
    q('.pho-lose').addEventListener('click', () => close());
    dom.back1.addEventListener('click', () => go(S.step - 1));
    dom.next.addEventListener('click', () => forward());
    for (const i of qa('.pho-file input')) i.addEventListener('change', () => { const f = i.files[0]; i.value = ''; if (f) load(f); });
    for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
      back.addEventListener(type, (e) => { // the app behind the dialog must not take the file
        e.preventDefault(); e.stopPropagation();
        if (type === 'drop' && S && S.step === 1 && e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
      });
    }
    // step 2
    for (const b of dom.tools) b.addEventListener('click', () => { S.tool = b.dataset.tool; S.sel = -1; S.note = ''; render(); });
    dom.brush.addEventListener('input', () => { S.brush = +dom.brush.value; S.showBrush = true; draw(); });
    dom.brush.addEventListener('change', () => { S.showBrush = false; draw(); });
    dom.closering.addEventListener('click', () => closeRing());
    dom.del.addEventListener('click', () => deletePoint());
    dom.undo.addEventListener('click', () => undo());
    dom.reset.addEventListener('click', () => { stopSearch(); remember(); Object.assign(S, { outline: [], closed: false, strokes: [], edited: false, sel: -1, note: '', found: '', tool: 'draw' }); render(); });
    // step 3
    dom.papers = dom.box.querySelector('.pho-papers');
    for (const b of dom.papers.children) b.addEventListener('click', () => {
      if (S.paper === b.dataset.paper) return;
      S.paper = b.dataset.paper; S.dirty = true;
      if (!S.papers.length) S.looked = false; // (another shape: look again)
      render(); autoPaper();
    });
    for (const r of dom.hows) r.addEventListener('change', () => { S.how = r.value; S.tapping = null; S.dirty = true; if (S.how === 'rect') needCorners(); else if (S.how === 'paper') autoPaper(); else if (S.how !== 'cards' && !S.pairs.length) S.tapping = { a: null }; render(); });
    for (const r of dom.refs) r.addEventListener('change', () => { S.ref = r.value; S.swap = false; S.dirty = true; if (S.cornersAuto) S.corners = null; needCorners(); render(); });
    dom.unknown.addEventListener('change', () => { S.unknown[S.ref] = dom.unknown.checked; S.dirty = true; render(); });
    for (const [el, key] of [[dom.w, 'w'], [dom.h, 'h']]) el.addEventListener('input', () => {
      S.size[S.ref][key] = root.Units.parse(el.value.replace(',', '.'));
      if (el.value) S.unknown[S.ref] = dom.unknown.checked = false;
      S.dirty = true;
      render(true);
    });
    dom.swap.addEventListener('click', () => { S.swap = !S.swap; S.dirty = true; render(); });
    dom.adddist.addEventListener('click', () => { S.tapping = { a: null }; render(); });
    dom.turn.addEventListener('click', () => { S.quarter = (S.quarter + 1) % 4; S.dirty = true; renderResult(); });
    dom.inset.addEventListener('input', () => { const v = root.Units.parse(dom.inset.value.replace(',', '.')); S.inset = v > 0 ? v : 0; S.dirty = true; renderResult(); });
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
    dom.cv.addEventListener('contextmenu', (e) => e.preventDefault());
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
      else if (S.step === 3 && S.tapping && (S.pairs.length || byRef())) { S.tapping = null; render(); }
      else if (S.step === 2 && (S.tool === 'plus' || S.tool === 'minus')) { S.tool = 'points'; render(); }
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
    else if (S.step === 2 && !typing && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deletePoint(); }
    else if (S.step === 2 && !typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    else if (e.key === 'Enter' && !e.isComposing && tag !== 'BUTTON' && tag !== 'INPUT') { e.preventDefault(); forward(); }
    else if (e.key === 'Enter' && typing) { e.preventDefault(); e.target.blur(); }
  }

  // ----- opening and closing -----
  function fresh(opts) {
    return { opts, step: 1, id: null, photo: null, segImg: null, noPhoto: false, focal: null,
      outline: [], closed: false, strokes: [], edited: false, sel: -1, stack: [], tool: 'draw', brush: 16, found: '', note: '', searching: 0,
      how: 'paper', paper: root.Units && root.Units.isInch() ? 'letter' : 'a4', papers: [], looked: false, ref: 'sheet', swap: false, size: { sheet: { w: NaN, h: NaN }, other: { w: NaN, h: NaN } }, unknown: { sheet: true, other: true },
      corners: null, cornersAuto: true, cards: [], pairs: [], tapping: null, quarter: 0, inset: 0, name: opts.name || '', qty: opts.qty || 1, dirty: false,
      cam: { k: 1, x: 0, y: 0 }, pointers: new Map(), drag: null, pinch: null, status: '', loading: 0, cache: null };
  }
  function copy(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  const isPoints = (l) => Array.isArray(l) && l.every((p) => Array.isArray(p) && isFinite(p[0]) && isFinite(p[1]));
  // what an earlier dialog (of this or the previous version) stored
  function restore(p) {
    S.inset = p.inset > 0 ? p.inset : 0;
    if (p.ref && p.ref !== 'skip') S.ref = p.ref;
    if (PAPER[p.paper]) S.paper = p.paper;
    S.how = p.v === 2 ? p.how : p.ref === 'skip' ? 'above' : p.ref ? 'rect' : 'dist';
    S.swap = !!(p.v === 2 ? p.swap : p.turn);
    S.quarter = p.quarter || 0;
    S.focal = p.focal || null;
    for (const k of ['sheet', 'other']) {
      if (p.size && p.size[k]) S.size[k] = { w: p.size[k].w || NaN, h: p.size[k].h || NaN };
      if (p.unknown && k in p.unknown) S.unknown[k] = !!p.unknown[k];
    }
    const pic = pictures.get(p.id);
    if (pic) {
      S.id = p.id; S.photo = pic;
      S.outline = isPoints(p.outline) ? copy(p.outline) : []; S.closed = S.outline.length > 2;
      if (isPoints(p.corners) && p.corners.length === 4) { S.corners = copy(p.corners); S.cornersAuto = false; }
      S.cards = (p.cards || []).filter((q) => q && isPoints(q.c) && q.c.length === 4).map(copy);
      S.papers = (p.papers || []).filter((q) => q && isPoints(q.c) && q.c.length === 4).map(copy);
      if (S.how === 'paper') S.looked = true;
      if (PAPER[S.ref]) { // (an earlier version: paper was one of the rectangles)
        S.paper = S.ref; S.ref = 'other';
        if (S.how === 'rect') { S.how = 'paper'; S.looked = true; S.papers = S.corners ? [{ c: S.corners }] : []; S.corners = null; }
      }
      S.pairs = (p.pairs || []).filter((q) => isPoints([q.a, q.b])).map(copy);
      S.tool = S.closed ? 'points' : 'draw';
      S.step = 2;
      return;
    }
    const mm = isPoints(p.mm) ? p.mm : S.opts.rings && S.opts.rings[0];
    if (isPoints(mm) && mm.length > 2) { S.noPhoto = true; S.outline = copy(mm); S.closed = true; S.step = 3; S.how = 'dist'; S.quarter = 0; }
  }
  function open(opts, onDone) {
    if (!dom) build();
    if (S) close();
    opts = opts || {};
    S = fresh(opts);
    S.done = onDone;
    S.opener = document.activeElement;
    if (opts.p) restore(opts.p);
    if (!S.noPhoto) warmUp(); // the model loads while the photo is being chosen
    dom.confirm.hidden = true;
    dom.name.value = S.name; dom.qty.value = S.qty; dom.brush.value = S.brush;
    dom.inset.value = S.inset ? root.Units.inp(S.inset, 2) : '0';
    dom.back.hidden = false;
    if (root.I18n) root.I18n.apply(dom.back);
    render(); resize(); fit(); draw();
    (S.step === 1 ? dom.empty.querySelector('input') : dom.next).focus();
  }
  function askClose() {
    if (S.dirty) { dom.confirm.hidden = false; dom.keep.focus(); } else close();
  }
  function close() {
    if (!S) return;
    stopSearch();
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
    st.status = T('pho.loading'); st.bad = false; render();
    let bmp = null, focal = null;
    try { bmp = await decode(file); } catch (e) { bmp = null; }
    try { focal = exifFocal(new Uint8Array(await file.slice(0, 262144).arrayBuffer())); } catch (e) { /* none */ }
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
    stopSearch();
    Object.assign(st, { status: '', photo: c, segImg: null, focal, id: 'ph' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      outline: [], closed: false, strokes: [], edited: false, stack: [], sel: -1, tool: 'draw', found: '', note: '',
      corners: null, cornersAuto: true, cards: [], papers: [], looked: false, pairs: [], quarter: 0, cache: null, dirty: true });
    pictures.set(st.id, c);
    go(2);
    search({ auto: true }, 'auto');
  }

  // ----- finding the outline -----
  function segImage() {
    if (!S.segImg) {
      const p = S.photo, k = Math.min(1, SEG_MAX / Math.max(p.width, p.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(p.width * k)); c.height = Math.max(1, Math.round(p.height * k));
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(p, 0, 0, c.width, c.height);
      S.segImg = { img: g.getImageData(0, 0, c.width, c.height), k: c.width / p.width };
    }
    return S.segImg;
  }
  /* The segmentation runs in a worker, which also holds the model for the first attempt. The model and its
   * runtime (lib/photo-model, about 20 MB) are loaded only once this dialog is used. */
  function workerMain() { // source of the worker; `core` is defined before it
    let session = null;
    const load = (base) => session || (session = (async () => {
      importScripts(base + 'ort.wasm.min.js');
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1; // no shared memory on a plain web server
      return ort.InferenceSession.create(base + 'u2netp.onnx', { executionProviders: ['wasm'] });
    })());
    onmessage = async (e) => {
      const m = e.data;
      let r = null, failed = false;
      try {
        if (m.base) {
          try {
            const s = await load(m.base);
            if (m.img) {
              const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', core.modelInput(m.img, 320), [1, 3, 320, 320]) });
              r = core.segment(m.img, { prior: { data: out[s.outputNames[0]].data, size: 320 } });
            }
          } catch (x) { failed = true; }
        } else r = core.segment(m.img, m.hint);
      } catch (x) { r = null; }
      if (m.id) postMessage({ id: m.id, r, failed });
    };
  }
  let worker = null, noWorker = false, jobs = 0;
  const waiting = new Map(); // id -> resolve
  function startWorker() {
    if (worker || noWorker) return worker;
    try {
      const src = 'const core = (' + segmentationCore.toString() + ')(); (' + workerMain.toString() + ')();';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = (e) => { const f = waiting.get(e.data.id); waiting.delete(e.data.id); if (f) f(e.data); };
      worker.onerror = (e) => { e.preventDefault(); worker = null; noWorker = true; for (const f of waiting.values()) f(null); waiting.clear(); };
    } catch (e) { noWorker = true; }
    return worker;
  }
  const modelBase = () => (location.protocol === 'http:' || location.protocol === 'https:' ? new URL('lib/photo-model/', document.baseURI).href : null);
  function warmUp() { const base = modelBase(); if (base && startWorker()) worker.postMessage({ base }); }
  // -> {r, failed}: failed = the first attempt is not possible here
  function segmentAsync(img, hint) {
    const data = { width: img.width, height: img.height, data: img.data };
    const here = () => new Promise((res) => setTimeout(() => res(hint.auto ? { r: null, failed: true } : { r: segmentationCore().segment(data, hint) }), 30));
    const base = hint.auto ? modelBase() : null;
    if ((hint.auto && !base) || !startWorker()) return here();
    return new Promise((res) => {
      const id = ++jobs;
      waiting.set(id, (m) => res(m || here()));
      worker.postMessage(hint.auto ? { id, img: data, base } : { id, img: data, hint });
    });
  }
  function stopSearch() {
    if (S && S.searching) { S.searching = 0; if (worker) { worker.terminate(); worker = null; waiting.clear(); } }
  }
  /* why: 'auto' (the first attempt), 'loop', 'tap', 'brush' */
  async function search(hint, why) {
    stopSearch();
    const st = S, ticket = st.searching = ++jobs;
    st.note = ''; render();
    await new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0))); // let the busy sign show
    if (S !== st || st.searching !== ticket) return;
    const { img, k } = segImage(), scale = (p) => [p[0] * k, p[1] * k];
    const h = {};
    for (const key in hint) h[key] = key === 'loop' || key === 'outline' ? hint[key].map(scale) : key === 'tap' ? scale(hint[key]) : key === 'strokes' ? hint[key].map((s) => ({ fg: s.fg, r: s.r * k, pts: s.pts.map(scale) })) : hint[key];
    const answer = await segmentAsync(img, h);
    if (S !== st || st.searching !== ticket) return;
    st.searching = 0;
    const r = answer.r;
    if (r) {
      const poly = straighten(r.polygon, Math.max(2, 0.0035 * Math.max(img.width, img.height)));
      if (why !== 'auto') remember();
      if (why === 'brush') st.stack[st.stack.length - 1] = JSON.stringify([st.outline, st.closed, st.strokes.slice(0, -1), st.edited]);
      st.outline = poly.map((p) => [p[0] / k, p[1] / k]);
      st.closed = true; st.sel = -1; st.dirty = true;
      st.note = why === 'brush' && st.edited ? T('pho.again') : '';
      st.edited = false;
      if (why !== 'brush') { st.tool = 'points'; st.strokes = []; st.found = 'ok'; }
    } else if (why === 'auto') st.found = answer.failed ? 'off' : 'no';
    else { st.note = T('pho.err.none'); if (why === 'brush') st.strokes.pop(); }
    render();
  }

  // ----- outline editing -----
  const snapshot = () => JSON.stringify([S.outline, S.closed, S.strokes, S.edited]);
  function remember(s) {
    S.stack.push(s || snapshot());
    if (S.stack.length > 60) S.stack.shift();
    S.dirty = true;
  }
  function undo() {
    if (!S.stack.length) return;
    stopSearch();
    [S.outline, S.closed, S.strokes, S.edited] = JSON.parse(S.stack.pop());
    S.sel = -1; S.note = ''; S.found = ''; render();
  }
  function closeRing() {
    if (S.closed || S.outline.length < 3) return;
    remember(); S.closed = true; S.edited = true; S.sel = -1; render();
  }
  function deletePoint() {
    if (S.sel < 0 || S.sel >= S.outline.length) return;
    remember();
    S.outline.splice(S.sel, 1);
    if (S.outline.length < 3) S.closed = false;
    S.edited = true; S.sel = -1; render();
  }

  // ----- size and angle -----
  // things of a known size lying on the piece: cards, or paper
  const byRef = () => S.how === 'cards' || S.how === 'paper';
  const refs = () => (S.how === 'paper' ? S.papers : S.cards);
  const refKind = () => (S.how === 'paper' ? PAPER[S.paper] : CARD);
  function refSize() {
    if (S.unknown[S.ref]) return null;
    const s = S.size[S.ref];
    return s.w > 0 && s.h > 0 ? s : null;
  }
  const sizeMissing = () => (S.ref === 'sheet' || S.ref === 'other') && !S.unknown[S.ref] && !refSize();
  function needCorners() {
    if (S.how !== 'rect' || S.corners || S.noPhoto) return;
    const o = S.outline, ext = (f) => o.reduce((a, b) => (f(b) < f(a) ? b : a)).slice();
    if (S.ref === 'sheet') S.corners = [ext((p) => p[0] + p[1]), ext((p) => p[1] - p[0]), ext((p) => -p[0] - p[1]), ext((p) => p[0] - p[1])];
    else {
      const b = Geo.bbox(o), x = (t) => b.minX + t * (b.maxX - b.minX), y = (t) => b.minY + t * (b.maxY - b.minY);
      S.corners = [[x(0.35), y(0.4)], [x(0.65), y(0.4)], [x(0.65), y(0.6)], [x(0.35), y(0.6)]];
    }
    S.cornersAuto = true;
  }
  // photo px (mm without a photo) -> mm on the piece: {H, diff, warn, worst} or {error}
  function solve() {
    const have = S.pairs.filter((p) => p.d > 0);
    const diffs = (r) => Object.assign(r, { diff: S.pairs.map((p) => (p.d > 0 ? len(applyH(r.H, p.a), applyH(r.H, p.b)) - p.d : 0)), worst: -1 });
    if (S.noPhoto || S.how === 'above') {
      if (!have.length) return S.noPhoto ? { H: [1, 0, 0, 0, 1, 0, 0, 0, 1], diff: [], worst: -1, warn: '' } : { error: 'pho.err.scale' };
      const s = have.reduce((v, p) => v + p.d / len(p.a, p.b), 0) / have.length;
      const r = diffs({ H: [s, 0, 0, 0, s, 0, 0, 0, 1], warn: '' });
      const rel = r.diff.map((v, i) => (S.pairs[i].d > 0 ? Math.abs(v) / S.pairs[i].d : 0));
      if (Math.max(...rel) > 0.025) { r.warn = 'contradict'; r.worst = rel.indexOf(Math.max(...rel)); }
      return r;
    }
    const W = S.photo.width, H = S.photo.height, f = focalPixels(S.focal, W, H);
    if (S.how === 'dist') return solveCamera(S.pairs, f, W, H, S.outline) || { error: 'pho.err.scale' };
    if (byRef()) {
      if (!refs().length) return { error: S.how === 'paper' ? 'pho.err.paper' : 'pho.err.card' };
      return solveCards(refs().map((q) => q.c), S.pairs, f, S.focal > 0, W, H, S.outline, refKind()) || { error: 'pho.err.cardcross' };
    }
    if (!S.corners || !quadOk(S.corners)) return { error: 'pho.err.cross' };
    if (sizeMissing()) return { error: 'pho.err.size' };
    const rect = rectify(S.corners, refSize(), W, H, S.swap, f);
    if (!rect) return { error: 'pho.err.cross' };
    let s = solveScale(have.map((p) => { const a = applyH(rect.H, p.a), b = applyH(rect.H, p.b); return { dx: b[0] - a[0], dy: b[1] - a[1], d: p.d }; }));
    if (!s) { if (!rect.known) return { error: 'pho.err.scale' }; s = { sx: 1, sy: 1 }; }
    return diffs({ H: mul3([s.sx, 0, 0, 0, s.sy, 0, 0, 0, 1], rect.H), warn: s.error === 'parallel' && !rect.known ? 'parallel' : s.error === 'inconsistent' ? 'inconsistent' : '' });
  }
  function model() {
    const key = JSON.stringify([S.how, S.pairs, S.cards, S.papers, S.paper, S.corners, S.ref, S.size, S.unknown, S.swap, S.outline]);
    if (!S.cache || S.cache.key !== key) S.cache = { key, m: solve() };
    return S.cache.m;
  }
  function result() {
    const m = model();
    if (!m.H) return m;
    if (!S.closed || S.outline.length < 3) return { error: 'pho.err.outline' };
    const d = (p) => m.H[6] * p[0] + m.H[7] * p[1] + m.H[8];
    if (!S.outline.every((p) => d(p) * d(S.outline[0]) > 0)) return { error: 'pho.err.range', m };
    const pts = S.outline.map((p) => applyH(m.H, p));
    const turn = (S.noPhoto ? 0 : levelAngle(pts)) + 90 * S.quarter;
    const sheet = finish(pts, { inset: S.inset, turn });
    if (!sheet) return { error: 'pho.err.inset', m };
    if (!(Math.max(sheet.w, sheet.h) < 100000 && Math.max(sheet.w, sheet.h) > 1)) return { error: 'pho.err.range', m };
    return { sheet, m, turn, full: rotate(pts, turn) };
  }

  // ----- steps -----
  function problem() { // why Next / Add is off, or ''
    if (S.step === 1) return S.photo ? '' : ' ';
    if (S.step === 2) {
      if (S.searching) return ' ';
      if (!S.closed || S.outline.length < 3) return T('pho.err.outline');
      return selfIntersects(S.outline) ? T('pho.err.self') : '';
    }
    const r = result();
    return r.error ? T(r.error) : '';
  }
  const round = (pts) => pts.map((p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]);
  function forward() {
    if (!S || problem()) return;
    if (S.step < 3) { go(S.step + 1); return; }
    const r = result(), b = Geo.bbox(r.full), mm = round(r.full.map((p) => [p[0] - b.minX, p[1] - b.minY]));
    const p = S.noPhoto ? Object.assign(copy(S.opts.p), { inset: S.inset, mm, quarter: 0 }) : {
      v: 2, id: S.id, outline: round(S.outline), how: S.how, ref: S.ref, size: copy(S.size), unknown: copy(S.unknown), swap: S.swap,
      corners: S.corners && !S.cornersAuto ? round(S.corners) : null, cards: S.cards.map((q) => ({ c: round(q.c), hand: q.hand })), paper: S.paper, papers: S.papers.map((q) => ({ c: round(q.c), hand: q.hand })), pairs: copy(S.pairs), focal: S.focal, quarter: S.quarter, inset: S.inset, mm,
    };
    const out = { kind: 'photo', p, rings: r.sheet.rings, w: r.sheet.w, h: r.sheet.h, qty: S.qty, name: S.name.trim() || T('pho.name.ph') };
    const done = S.done;
    close();
    if (done) done(out);
  }
  function go(step) {
    step = Math.min(3, Math.max(1, step));
    if (S.noPhoto) step = 3;
    stopSearch();
    S.step = step; S.sel = -1; S.tapping = null; S.note = ''; S.drag = null; S.pinch = null; S.pointers.clear();
    if (step === 3 && !S.noPhoto) {
      needCorners();
      if (S.how !== 'rect' && !byRef() && !S.pairs.length) S.tapping = { a: null };
    }
    render(); resize(); fit(); draw();
    if (step === 3 && !S.noPhoto) autoPaper();
    dom.box.querySelector('.pho-side').scrollTop = 0;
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
    dom.busy.hidden = !S.searching;
    dom.stage.setAttribute('aria-busy', !!S.searching);
    if (st === 1) {
      dom.status.textContent = S.status;
      dom.status.classList.toggle('bad', !!S.bad);
      dom.again.hidden = !S.photo;
    } else if (st === 2) {
      const brushing = S.tool === 'plus' || S.tool === 'minus';
      for (const b of dom.tools) { const on = b.dataset.tool === S.tool; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
      dom.brushes.hidden = !S.closed;
      dom.size.hidden = !brushing;
      let hint;
      if (S.searching) hint = T('pho.looking');
      else if (S.note) hint = S.note;
      else if (brushing) hint = T('pho.hint.' + S.tool);
      else if (S.found === 'ok' && S.tool === 'points' && !S.edited) hint = T('pho.auto.ok');
      else if ((S.found === 'no' || S.found === 'off') && !S.outline.length && S.tool === 'draw') hint = T('pho.auto.' + S.found);
      else hint = T(S.tool === 'draw' ? 'pho.hint.draw' : S.closed ? 'pho.hint.edit' : 'pho.hint.tap');
      dom.hint.textContent = hint;
      dom.hint.classList.toggle('bad', S.note === T('pho.err.none'));
      dom.closering.hidden = S.closed || S.outline.length < 3;
      dom.del.disabled = S.sel < 0;
      dom.undo.disabled = !S.stack.length;
      dom.reset.disabled = !S.outline.length;
    } else {
      dom.nophoto.hidden = !S.noPhoto;
      dom.how.hidden = S.noPhoto;
      for (const r of dom.hows) r.checked = r.value === S.how;
      dom.rect.hidden = S.noPhoto || S.how !== 'rect';
      for (const r of dom.refs) r.checked = r.value === S.ref;
      const sized = S.ref === 'sheet' || S.ref === 'other';
      dom.sizes.hidden = !sized;
      if (sized) {
        dom.unknown.checked = !!S.unknown[S.ref];
        dom.box.querySelector('.pho-wl').textContent = T('pho.width', { u });
        dom.box.querySelector('.pho-hl').textContent = T('pho.height', { u });
        if (!typing) for (const [el, k] of [[dom.w, 'w'], [dom.h, 'h']]) el.value = S.size[S.ref][k] > 0 ? U.inp(S.size[S.ref][k], 1) : '';
      }
      dom.swap.hidden = !refSize();
      dom.papers.hidden = S.noPhoto || S.how !== 'paper';
      for (const b of dom.papers.children) { const on = b.dataset.paper === S.paper; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
      dom.lead.textContent = S.noPhoto ? '' : T('pho.' + S.how + '.lead');
      const cards = byRef() && !S.noPhoto, ap = S.how === 'paper';
      dom.tap.hidden = !S.tapping && !cards;
      if (S.tapping) dom.tap.textContent = T(S.tapping.a ? 'pho.tapB' : 'pho.tapA');
      else if (cards) dom.tap.textContent = T(ap ? (S.lookingPaper ? 'pho.paper.look' : refs().some((q) => q.hand) ? 'pho.paper.hand' : refs().length ? 'pho.paper.ok' : 'pho.paper.tap') : S.cards.some((q) => q.hand) ? 'pho.card.hand' : S.cards.length ? 'pho.card.next' : 'pho.card.first');
      dom.cards.hidden = !cards || !refs().length;
      if (cards && !typing) renderCards();
      dom.adddist.hidden = !!S.tapping;
      dom.adddist.textContent = T(S.pairs.length ? 'pho.addDist2' : 'pho.addDist');
      dom.box.querySelector('.pho-il').textContent = T('pho.inset', { u });
      if (!typing) renderPairs();
    }
    renderResult();
    dom.back1.hidden = st === 1 || S.noPhoto;
    dom.next.textContent = T(st < 3 ? 'pho.next' : S.opts.edit || S.opts.p ? 'pho.save' : 'pho.add');
    draw();
  }
  function renderCards() {
    dom.cards.textContent = '';
    refs().forEach((card, i) => {
      const row = document.createElement('div'); row.className = 'pho-card';
      const title = document.createElement('b'); title.textContent = S.how === 'paper' ? T('pho.paper.' + S.paper) + (S.papers.length > 1 ? ' ' + (i + 1) : '') : T('pho.card', { i: i + 1 });
      const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'ghost'; rm.textContent = '×';
      rm.setAttribute('aria-label', T('pho.remove') + ': ' + title.textContent);
      rm.addEventListener('click', () => { refs().splice(i, 1); S.dirty = true; render(); });
      row.append(title, rm);
      dom.cards.appendChild(row);
    });
  }
  // the photo around a place, for finding a card
  function cut(x, y, r) {
    const p = S.photo, x0 = Math.max(0, Math.floor(x - r)), y0 = Math.max(0, Math.floor(y - r));
    const w = Math.min(p.width, Math.ceil(x + r)) - x0, h = Math.min(p.height, Math.ceil(y + r)) - y0;
    const img = p.getContext('2d').getImageData(x0, y0, w, h);
    return { img, x0, y0 };
  }
  // the paper is looked for once by itself, after the panel is on screen; a tap on it does the same by hand
  function autoPaper() {
    if (S.how !== 'paper' || S.looked || S.papers.length || !S.photo) return;
    const st = S;
    S.looked = true; S.lookingPaper = true; render();
    setTimeout(() => {
      if (S !== st) return;
      S.lookingPaper = false;
      const p = S.photo;
      let r = null;
      try { r = findPaper(p.getContext('2d').getImageData(0, 0, p.width, p.height), focalPixels(S.focal, p.width, p.height), PAPER[S.paper], S.outline); } catch (e) { console.warn(e); }
      if (r && !S.papers.length) { S.papers.push({ c: r.quad, hand: false, alts: r.alts }); S.dirty = true; }
      render();
    }, 40);
  }
  function addCard(at) {
    const p = S.photo, all = { img: p.getContext('2d').getImageData(0, 0, p.width, p.height) };
    const f = focalPixels(S.focal, p.width, p.height), r = findCard(all.img, at, f, refKind()), have = refs(), big = S.how === 'paper' ? 2 : 1;
    let c = r && r.quad;
    if (!c) { // to be put right by hand, starting from the size of the last one
      const last = have[have.length - 1], w = 45 * big / S.cam.k, h = 28 * big / S.cam.k;
      const m = last && last.c.reduce((v, q) => [v[0] + q[0] / 4, v[1] + q[1] / 4], [0, 0]);
      c = last ? last.c.map((q) => clamp([q[0] - m[0] + at[0], q[1] - m[1] + at[1]])) : [[-w, -h], [w, -h], [w, h], [-w, h]].map((q) => clamp([at[0] + q[0], at[1] + q[1]]));
    }
    have.push({ c, hand: !r || r.score < 0.45, alts: r && r.alts });
    // the readings of the cards found so far are weighed again with this one; those moved by hand stay
    const pick = pickCards(have.map((q) => q.alts || [{ quad: q.c, pen: 0 }]), S.pairs, f, S.focal > 0, p.width, p.height, refKind());
    if (!have.some((q) => q.hand)) have.forEach((q, i) => { if (q.alts) q.c = q.alts[pick[i]].quad.map((c) => c.slice()); });
    S.dirty = true;
    render();
  }
  // a card placed by hand jumps to the edges once it is nearly right
  function settle(card) {
    if (!card.hand || !quadOk(card.c)) return;
    const b = Geo.bbox(card.c), size = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    const { img, x0, y0 } = cut((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, size);
    const r = refineQuad(img, card.c.map((q) => [q[0] - x0, q[1] - y0]), Math.max(2.5, 0.06 * size));
    if (r && r.support > 0.6) { card.c = r.quad.map((q) => [q[0] + x0, q[1] + y0]); card.hand = false; }
  }
  function renderPairs() {
    const U = root.Units;
    dom.pairs.textContent = '';
    S.pairs.forEach((pair, i) => {
      const row = document.createElement('div'); row.className = 'pho-pair';
      const title = document.createElement('b'); title.textContent = T('pho.dist', { i: i + 1 });
      const off = document.createElement('span'); off.className = 'muted pho-off';
      const lab = document.createElement('label'); lab.className = 'pho-field';
      const cap = document.createElement('span'); cap.textContent = T('pho.real', { u: U.label() });
      const inp = document.createElement('input'); inp.type = 'text'; inp.inputMode = 'decimal';
      inp.value = pair.d > 0 ? U.inp(pair.d, 2) : '';
      inp.addEventListener('input', () => { const v = U.parse(inp.value.replace(',', '.')); pair.d = v > 0 ? v : 0; S.dirty = true; renderResult(); });
      const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'ghost'; rm.textContent = T('pho.remove');
      rm.addEventListener('click', () => { S.pairs.splice(i, 1); S.dirty = true; S.tapping = null; render(); });
      lab.append(cap, inp);
      row.append(title, off, lab, rm);
      dom.pairs.appendChild(row);
    });
  }
  function renderResult() {
    if (!S) return;
    const U = root.Units;
    let why = '';
    if (S.step === 3) {
      const r = result();
      why = r.error ? T(r.error) : '';
      dom.result.textContent = r.sheet ? T('pho.result', { size: U.size(r.sheet.w, r.sheet.h), area: U.area(r.sheet.area) }) : '';
      const m = r.m;
      const warn = m && m.warn, digits = { digits: U.isInch() ? 2 : 0 };
      dom.warn.textContent = warn ? T('pho.warn.' + (warn === 'card' && S.how === 'paper' ? 'paper' : warn), m.card >= 0 ? { i: m.card + 1 } : m.worst >= 0 ? { i: m.worst + 1, v: U.fmtU(Math.abs(m.diff[m.worst]), digits) } : {}) : '';
      dom.warn.hidden = !warn;
      const acc = r.sheet && m.error && m.error.plus < 0.2 * m.error.len ? m.error : null;
      dom.acc.hidden = !acc;
      if (acc) dom.acc.textContent = T('pho.acc', { v: U.fmtU(acc.plus, { digits: U.isInch() ? 2 : acc.plus < 10 ? 1 : 0 }), l: U.fmtU(acc.len, digits) });
      [...dom.cards.children].forEach((el, i) => el.classList.toggle('bad', !!warn && m.card === i));
      S.pairs.forEach((p, i) => {
        const el = dom.pairs.children[i];
        if (!el) return;
        el.querySelector('.pho-off').textContent = m && m.diff && p.d > 0 && S.pairs.length > 1 ? T('pho.diff', { v: U.fmtU(Math.abs(m.diff[i]), digits) }) : '';
        el.classList.toggle('bad', !!warn && m.worst === i);
      });
      preview(r.sheet ? r : null);
      draw();
    } else why = problem();
    dom.next.disabled = !!why;
    dom.msg.textContent = why.trim();
  }
  // the piece as it will be: straightened, on a grid of squares
  function preview(r) {
    dom.prevbox.hidden = !r;
    if (!r) return;
    const U = root.Units, b = Geo.bbox(r.full), bw = b.maxX - b.minX, bh = b.maxY - b.minY;
    const s = 300 / Math.max(bw, bh), W = Math.max(1, Math.round(bw * s)) + 2, H = Math.max(1, Math.round(bh * s)) + 2;
    const cv = dom.prev;
    cv.width = W; cv.height = H;
    const g = cv.getContext('2d');
    const place = (list) => list.map((p) => [(p[0] - b.minX) * s + 1, (p[1] - b.minY) * s + 1]);
    const pts = place(r.full);
    g.save();
    path(g, pts, true);
    g.fillStyle = '#ebe3d3'; g.fill(); g.clip();
    if (!S.noPhoto) g.drawImage(warp(r, b, s, W, H), 0, 0);
    const k = U.isInch() ? 25.4 : 1;
    let unit = 1;
    for (const v of U.isInch() ? [1, 2, 5, 10, 20, 50, 100, 200, 500] : [10, 20, 50, 100, 200, 500, 1000, 2000, 5000]) { unit = v; if (Math.max(bw, bh) / (v * k) <= 10) break; }
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1;
    for (let x = unit * k * s + 1; x < W; x += unit * k * s) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = unit * k * s + 1; y < H; y += unit * k * s) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.restore();
    path(g, pts, true);
    g.strokeStyle = '#1f1a15'; g.lineWidth = 1.5; g.stroke();
    if (S.inset > 0) {
      const inner = inset(r.full, S.inset);
      if (inner) { g.setLineDash([4, 3]); path(g, place(inner), true); g.stroke(); g.setLineDash([]); }
    }
    dom.grid.textContent = T('pho.grid', { v: unit + ' ' + U.label() });
  }
  // every pixel of the preview looks up its place in the photo (the copy for segmenting is enough)
  function warp(r, box, s, W, H) {
    const src = segImage(), img = src.img, out = document.createElement('canvas');
    out.width = W; out.height = H;
    const g = out.getContext('2d'), data = g.createImageData(W, H), d = data.data;
    const M = invert(r.m.H), a = r.turn * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
    for (let y = 0, o = 0; y < H; y++) for (let x = 0; x < W; x++, o += 4) {
      const u = (x - 0.5) / s + box.minX, v = (y - 0.5) / s + box.minY;
      const p = applyH(M, [u * c + v * sn, v * c - u * sn]);
      const px = Math.round(p[0] * src.k), py = Math.round(p[1] * src.k);
      if (!(px >= 0 && py >= 0 && px < img.width && py < img.height)) continue;
      const i = (py * img.width + px) * 4;
      d[o] = img.data[i]; d[o + 1] = img.data[i + 1]; d[o + 2] = img.data[i + 2]; d[o + 3] = 255;
    }
    g.putImageData(data, 0, 0);
    return out;
  }

  // ----- the canvas: the world is the photo (the outline itself, in mm, without a photo) -----
  function resize() {
    const r = dom.stage.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(r.width * d)), h = Math.max(1, Math.round(r.height * d));
    if (dom.cv.width === w && dom.cv.height === h) return;
    const first = dom.cv.width <= 1;
    dom.cv.width = w; dom.cv.height = h;
    if (first || S.fitted) fit();
    draw();
  }
  function worldBox() {
    if (S.noPhoto) { const b = Geo.bbox(S.outline); return { x0: b.minX, y0: b.minY, x1: b.maxX, y1: b.maxY }; }
    return S.photo ? { x0: 0, y0: 0, x1: S.photo.width, y1: S.photo.height } : null;
  }
  function fit() {
    const b = worldBox();
    if (!b) return;
    const W = dom.cv.clientWidth || dom.stage.clientWidth || 300, H = dom.cv.clientHeight || dom.stage.clientHeight || 300;
    const k = Math.min((W - 24) / (b.x1 - b.x0 || 1), (H - 24) / (b.y1 - b.y0 || 1));
    S.cam = { k: k > 0 ? k : 1, x: 0, y: 0 };
    S.cam.x = W / 2 - (b.x0 + b.x1) / 2 * S.cam.k; S.cam.y = H / 2 - (b.y0 + b.y1) / 2 * S.cam.k;
    S.fitted = true;
  }
  const toScreen = (w) => [w[0] * S.cam.k + S.cam.x, w[1] * S.cam.k + S.cam.y];
  const fromScreen = (s) => [(s[0] - S.cam.x) / S.cam.k, (s[1] - S.cam.y) / S.cam.k];
  const local = (e) => { const r = dom.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const clamp = (w) => { const b = worldBox(); return [Math.min(b.x1, Math.max(b.x0, w[0])), Math.min(b.y1, Math.max(b.y0, w[1]))]; };
  function zoomAt(x, y, f) {
    const b = worldBox();
    if (!b) return;
    const min = 0.4 * Math.min(dom.cv.clientWidth / (b.x1 - b.x0), dom.cv.clientHeight / (b.y1 - b.y0));
    const k = Math.min(60, Math.max(min, S.cam.k * f));
    S.cam.x = x - (x - S.cam.x) * k / S.cam.k; S.cam.y = y - (y - S.cam.y) * k / S.cam.k; S.cam.k = k;
    S.fitted = false;
    draw();
  }

  // what can be dragged
  function handles() {
    const out = [];
    if (S.step === 2 && S.tool === 'points') S.outline.forEach((p, i) => out.push({ type: 'point', i, s: toScreen(p) }));
    if (S.step === 3) {
      if (S.how === 'rect' && !S.noPhoto && S.corners) S.corners.forEach((p, i) => out.push({ type: 'corner', i, s: toScreen(p) }));
      if (byRef() && !S.noPhoto) refs().forEach((q, i) => q.c.forEach((p, j) => out.push({ type: 'card', i, j, s: toScreen(p) })));
      S.pairs.forEach((p, i) => { out.push({ type: 'a', i, s: toScreen(p.a) }); out.push({ type: 'b', i, s: toScreen(p.b) }); });
    }
    return out;
  }
  function hit(at, radius) {
    let best = null, d = radius;
    for (const h of handles()) { const k = len(h.s, at); if (k <= d) { d = k; best = h; } }
    return best;
  }
  function getPoint(h) { return h.type === 'card' ? refs()[h.i].c[h.j] : h.type === 'corner' ? S.corners[h.i] : h.type === 'point' ? S.outline[h.i] : S.pairs[h.i][h.type]; }
  function setPoint(h, p) {
    if (h.type === 'card') { refs()[h.i].c[h.j] = p; refs()[h.i].alts = null; } else if (h.type === 'corner') { S.corners[h.i] = p; S.cornersAuto = false; } else if (h.type === 'point') S.outline[h.i] = p; else S.pairs[h.i][h.type] = p;
  }
  // the nearest place on the outline: {i: edge, p (screen), d}
  function onEdge(at) {
    let best = null;
    const pts = S.outline.map(toScreen);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], c = pts[(i + 1) % pts.length], dx = c[0] - a[0], dy = c[1] - a[1];
      const t = Math.min(1, Math.max(0, ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const p = [a[0] + t * dx, a[1] + t * dy], d = len(p, at);
      if (!best || d < best.d) best = { i, p, d };
    }
    return best;
  }
  // a measured point jumps to a corner or an edge of the outline that is very near
  function snap(at) {
    for (const p of S.outline) if (len(toScreen(p), at) < 12) return p.slice();
    const e = S.outline.length > 1 && onEdge(at);
    return clamp(fromScreen(e && e.d < 8 ? e.p : at));
  }

  const paintMode = () => (S.step !== 2 ? null : (S.tool === 'plus' || S.tool === 'minus') && S.closed ? 'stroke' : S.tool === 'draw' ? 'loop' : null);
  function onDown(e) {
    if (!S || S.step === 1) return;
    e.preventDefault();
    dom.cv.focus({ preventScroll: true });
    try { dom.cv.setPointerCapture(e.pointerId); } catch (x) { /* a pointer that is already gone */ }
    const at = local(e);
    S.pointers.set(e.pointerId, at);
    if (S.pointers.size === 2) { // pinch: whatever the first finger was doing is taken back
      const g = S.drag;
      if (g && g.h && g.moved) setPoint(g.h, g.from);
      S.drag = null;
      const [a, b] = [...S.pointers.values()];
      S.pinch = { d: len(a, b), m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
      draw();
      return;
    }
    if (S.pointers.size > 2) return;
    const pan = e.button === 1 || e.button === 2;
    const paint = pan ? null : paintMode();
    const h = pan || paint ? null : hit(at, HANDLE);
    S.drag = { at, last: at, moved: false, h, paint, path: paint ? [clamp(fromScreen(at))] : null, long: 0, from: h ? getPoint(h).slice() : null, before: S.step === 2 ? snapshot() : null,
      off: h ? [h.s[0] - at[0], h.s[1] - at[1]] : [0, 0] };
    draw();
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
    const slop = g.h && (g.h.type === 'corner' || g.h.type === 'card') ? 0.5 : g.paint === 'stroke' ? 2 : e.pointerType === 'mouse' ? 3 : 8; // a corner has no tap: small corrections count
    if (!g.moved && len(g.at, at) < slop) return;
    g.moved = true;
    if (g.paint) {
      if (len(g.last, at) < 3) return;
      g.long += len(g.last, at);
      g.path.push(clamp(fromScreen(at)));
    } else if (g.h) {
      const s = [at[0] + g.off[0], at[1] + g.off[1]];
      setPoint(g.h, g.h.type === 'a' || g.h.type === 'b' ? snap(s) : clamp(fromScreen(s)));
      if (g.h.type === 'point') { S.edited = true; S.sel = g.h.i; }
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
    if (g.paint === 'stroke') {
      S.strokes.push({ fg: S.tool === 'plus', r: S.brush / S.cam.k, pts: g.path });
      S.dirty = true;
      search({ outline: S.outline, strokes: S.strokes }, 'brush');
    } else if (g.paint === 'loop') {
      const b = Geo.bbox(g.path.map(toScreen));
      if (g.long > 60 && b.maxX - b.minX > 25 && b.maxY - b.minY > 25) search({ loop: g.path }, 'loop');
      else {
        const p = fromScreen(g.at), w = worldBox();
        if (p[0] >= w.x0 && p[0] <= w.x1 && p[1] >= w.y0 && p[1] <= w.y1) search({ tap: p }, 'tap');
        else draw();
      }
    } else if (g.moved) {
      if (g.h && g.h.type === 'point') remember(g.before);
      if (g.h && g.h.type === 'card') settle(refs()[g.h.i]);
      render();
    } else tap(g);
  }
  function tap(g) {
    const at = g.at, world = fromScreen(at), b = worldBox(), inside = world[0] >= b.x0 && world[0] <= b.x1 && world[1] >= b.y0 && world[1] <= b.y1;
    if (S.step === 2) {
      const h = g.h;
      if (S.tool !== 'points') return;
      if (h) {
        if (!S.closed && h.i === 0 && S.outline.length >= 3) { closeRing(); return; }
        S.sel = S.sel === h.i ? -1 : h.i;
      } else if (S.closed) {
        const near = onEdge(at);
        if (near && near.d <= EDGE) {
          remember();
          S.outline.splice(near.i + 1, 0, fromScreen(near.p));
          S.sel = near.i + 1; S.edited = true;
        } else S.sel = -1;
      } else if (inside) { stopSearch(); remember(); S.outline.push(world); S.sel = S.outline.length - 1; S.edited = true; S.found = ''; }
      render();
    } else if (S.step === 3 && S.tapping) {
      if (!inside) return;
      const p = snap(at);
      if (!S.tapping.a) S.tapping.a = p;
      else if (len(toScreen(S.tapping.a), toScreen(p)) > 8) {
        S.pairs.push({ a: S.tapping.a, b: p, d: 0 });
        S.tapping = null; S.dirty = true;
        render();
        const inp = dom.pairs.lastElementChild.querySelector('input');
        inp.focus({ preventScroll: true });
        inp.scrollIntoView({ block: 'nearest' });
        return;
      }
      render();
    } else if (S.step === 3 && byRef() && !S.lookingPaper && !S.noPhoto && inside && !refs().some((q) => within(q.c, world))) addCard(world);
  }
  const within = (q, p) => { const s = q.map((a, i) => { const b = q[(i + 1) % 4]; return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]); }); return s.every((v) => v > 0) || s.every((v) => v < 0); };

  // ----- drawing -----
  let drawQueued = false;
  function draw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => { drawQueued = false; if (S) paint(); });
  }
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
  function badge(g, m, n) {
    dot(g, m, 10, '#fff');
    g.fillStyle = '#1f1a15'; g.font = '700 12px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(n), m[0], m[1]);
  }
  function brushLine(g, pts, r, fg) {
    g.lineCap = 'round'; g.lineWidth = 2 * r;
    g.strokeStyle = fg ? 'rgba(80,220,120,.5)' : 'rgba(255,80,60,.5)';
    path(g, pts.length > 1 ? pts : [pts[0], pts[0]], false); g.stroke();
    g.lineCap = 'butt';
  }
  function paint() {
    const cv = dom.cv, g = cv.getContext('2d'), d = window.devicePixelRatio || 1;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.setTransform(d, 0, 0, d, 0, 0);
    g.lineJoin = 'round';
    const bmp = S.noPhoto ? null : S.photo;
    if (S.step === 1) { // the chosen photo, fitted
      if (!bmp) return;
      const W = cv.width / d, H = cv.height / d, k = Math.min((W - 24) / bmp.width, (H - 24) / bmp.height);
      g.drawImage(bmp, (W - bmp.width * k) / 2, (H - bmp.height * k) / 2, bmp.width * k, bmp.height * k);
      return;
    }
    if (bmp) {
      g.imageSmoothingEnabled = S.cam.k < 3;
      g.drawImage(bmp, S.cam.x, S.cam.y, bmp.width * S.cam.k, bmp.height * S.cam.k);
    }
    overlay(g);
    const gesture = S.drag;
    if (gesture && gesture.paint === 'loop' && gesture.moved) line(g, gesture.path.map(toScreen), true, '#7fd4ff', 2, [7, 5]);
    if (gesture && gesture.paint === 'stroke') brushLine(g, gesture.path.map(toScreen), S.brush, S.tool === 'plus');
    if (S.showBrush) brushLine(g, [[cv.width / d / 2, cv.height / d / 2]], S.brush, S.tool === 'plus');
    if (gesture && gesture.h && bmp) loupe(g);
  }
  function overlay(g) {
    const pts = S.outline.map(toScreen);
    if (S.closed && pts.length > 2) {
      path(g, pts, true);
      g.fillStyle = S.noPhoto ? '#ebe3d3' : 'rgba(255,196,80,.22)'; g.fill();
    }
    if (pts.length > 1) line(g, pts, S.closed, '#ffd27a', 2);
    if (S.step === 2) {
      if (S.tool !== 'points') return;
      let around = 0; // small dots when the points are close together on screen
      pts.forEach((p, i) => { around += len(p, pts[(i + 1) % pts.length]); });
      const r = Math.min(6, Math.max(3, around / pts.length / 4));
      pts.forEach((p, i) => dot(g, p, i === S.sel ? 8 : !S.closed && i === 0 ? 9 : r, i === S.sel ? '#ff6b5e' : !S.closed && i === 0 ? '#8fe0a0' : '#fff'));
      return;
    }
    if (S.how === 'rect' && !S.noPhoto && S.corners) {
      const c = S.corners.map(toScreen), ok = quadOk(S.corners), col = ok ? '#8fe0a0' : '#ff6b5e';
      if (ok) {
        const G = homography([[0, 0], [1, 0], [1, 1], [0, 1]], S.corners);
        const n = Math.max(2, Math.min(6, Math.round(len(c[0], c[2]) / 50)));
        if (G) for (let i = 1; i < n; i++) for (const seg of [[[i / n, 0], [i / n, 1]], [[0, i / n], [1, i / n]]]) line(g, seg.map((p) => toScreen(applyH(G, p))), false, 'rgba(255,255,255,.75)', 1);
      }
      line(g, c, true, col, 2);
      for (const p of c) { g.beginPath(); g.arc(p[0], p[1], 13, 0, 2 * Math.PI); g.strokeStyle = 'rgba(0,0,0,.55)'; g.lineWidth = 4; g.stroke(); g.strokeStyle = col; g.lineWidth = 2; g.stroke(); dot(g, p, 3, col); }
    }
    if (byRef() && !S.noPhoto) refs().forEach((q, i) => {
      const c = q.c.map(toScreen), col = !quadOk(q.c) ? '#ff6b5e' : q.hand ? '#ffb347' : '#8fe0a0';
      line(g, c, true, col, 2);
      const b = Geo.bbox(c), size = Math.min(b.maxX - b.minX, b.maxY - b.minY), r = Math.max(2, Math.min(5, size / 14));
      for (const p of c) { g.beginPath(); g.arc(p[0], p[1], r, 0, 2 * Math.PI); g.fillStyle = col; g.fill(); g.lineWidth = 1; g.strokeStyle = '#1f1a15'; g.stroke(); }
      badge(g, [(b.minX + b.maxX) / 2, b.minY > 26 ? b.minY - 14 : b.maxY + 14], i + 1); // beside it: the card stays visible
    });
    S.pairs.forEach((pair, i) => {
      const a = toScreen(pair.a), b = toScreen(pair.b);
      line(g, [a, b], false, '#7fd4ff', 2);
      dot(g, a, 7, '#7fd4ff'); dot(g, b, 7, '#7fd4ff');
      badge(g, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], i + 1);
    });
    if (S.tapping && S.tapping.a) dot(g, toScreen(S.tapping.a), 7, '#7fd4ff');
  }
  function loupe(g) {
    const h = S.drag.h, bmp = S.photo, W = dom.cv.clientWidth, H = dom.cv.clientHeight;
    const world = getPoint(h), at = toScreen(world);
    const R = Math.min(62, W / 4, H / 4), z = Math.min(Math.max(3, S.cam.k * 3), 40);
    let cx = at[0], cy = at[1] - R - 48;
    if (cy < R + 4) { cy = Math.max(R + 4, at[1]); cx = at[0] + (at[0] > W / 2 ? -1 : 1) * (R + 48); }
    cx = Math.min(W - R - 4, Math.max(R + 4, cx)); cy = Math.min(H - R - 4, cy);
    g.save();
    g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI);
    g.fillStyle = '#2b2f31'; g.fill(); g.clip();
    g.imageSmoothingEnabled = false;
    g.drawImage(bmp, cx - world[0] * z, cy - world[1] * z, bmp.width * z, bmp.height * z);
    // the lines that end in this point
    const near = [];
    if (h.type === 'card') near.push(refs()[h.i].c[(h.j + 3) % 4], refs()[h.i].c[(h.j + 1) % 4]);
    else if (h.type === 'corner') near.push(S.corners[(h.i + 3) % 4], S.corners[(h.i + 1) % 4]);
    else if (h.type === 'point') {
      const n = S.outline.length;
      if (S.closed || h.i > 0) near.push(S.outline[(h.i + n - 1) % n]);
      if (S.closed || h.i < n - 1) near.push(S.outline[(h.i + 1) % n]);
    } else near.push(S.pairs[h.i][h.type === 'a' ? 'b' : 'a']);
    for (const q of near) line(g, [[cx, cy], [cx + (q[0] - world[0]) * z, cy + (q[1] - world[1]) * z]], false, 'rgba(255,210,122,.9)', 1);
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line(g, [[cx + ux * 4, cy + uy * 4], [cx + ux * 18, cy + uy * 18]], false, '#fff', 1);
    g.restore();
    g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI);
    g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke();
    g.beginPath(); g.arc(cx, cy, R + 2, 0, 2 * Math.PI);
    g.lineWidth = 1; g.strokeStyle = 'rgba(0,0,0,.6)'; g.stroke();
  }

  const api = { open, has: (id) => pictures.has(id), isOpen: () => !!S,
    homography, invert, applyH, quadOk, orderCorners, estimateAspect, rectify, selfIntersects, simplify, inset, solveScale, finish,
    segmentationCore, straighten, levelAngle, focalPixels, planeHomography, solveCamera, CARD, PAPER, refineQuad, findCard, findPaper, pickCards, solveCards, exifFocal, STRINGS };
  root.PhotoSheet = api;
  if (isNode) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
