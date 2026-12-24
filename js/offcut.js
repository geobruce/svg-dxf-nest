/* The largest offcut of a sheet: see measureOffcut. Used by nest-core (fitness), the app (display) and the tools. */
(function (root) {
  'use strict';
  /* ---------- Largest offcut ----------
   * The offcut of a sheet is its largest axis-aligned empty rectangle that keeps the part spacing from every part, the
   * edge margin from the sheet edge and the keepout gap from every no-cut zone. A full-width or full-height strip counts.
   * The layout's offcut is the best rectangle over all sheets. largestEmpty is the cheap form used by the fitness (boxes
   * only: it never claims space a part box covers); measureOffcut works on the real outlines and is what is reported. */
  // Scratch buffers are reused: this runs for every evaluated layout and must not churn the heap.
  let occBuf = new Uint8Array(4096), hgtBuf = new Float64Array(256), stSBuf = new Float64Array(257), stHBuf = new Float64Array(257);
  const find = (arr, v) => { let lo = 0, hi = arr.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; } return lo; };
  /* cfg.offcutMin (mm): an offcut only counts when both sides are at least this long. On small sheets at most half of the
   * shorter side is asked for, so that there is always something to aim at. 0 or absent: every rectangle counts. */
  const minSide = (cfg, W, H) => Math.min(Math.max(0, +(cfg && cfg.offcutMin) || 0), Math.min(W, H) / 2);
  function largestEmpty(boxes, bx0, by0, bx1, by1, least = 0) {
    // boxes: [minX, minY, maxX, maxY] obstacles. Returns {area, x, y, w, h} of the largest empty rectangle inside the bounds.
    const xs = [bx0, bx1], ys = [by0, by1];
    for (const b of boxes) {
      if (b[2] <= bx0 || b[0] >= bx1 || b[3] <= by0 || b[1] >= by1) continue;
      xs.push(Math.max(bx0, b[0]), Math.min(bx1, b[2])); ys.push(Math.max(by0, b[1]), Math.min(by1, b[3]));
    }
    const ux = [...new Set(xs)].sort((a, b) => a - b), uy = [...new Set(ys)].sort((a, b) => a - b);
    const nx = ux.length - 1, ny = uy.length - 1;
    if (nx < 1 || ny < 1) return { area: 0, x: bx0, y: by0, w: 0, h: 0 };
    if (occBuf.length < nx * ny) occBuf = new Uint8Array(nx * ny * 2);
    const occ = occBuf; occ.fill(0, 0, nx * ny);
    for (const b of boxes) {
      if (b[2] <= bx0 || b[0] >= bx1 || b[3] <= by0 || b[1] >= by1) continue;
      const i0 = find(ux, Math.max(bx0, b[0])), i1 = find(ux, Math.min(bx1, b[2])), j0 = find(uy, Math.max(by0, b[1])), j1 = find(uy, Math.min(by1, b[3]));
      for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) occ[j * nx + i] = 1;
    }
    if (hgtBuf.length < nx + 1) { hgtBuf = new Float64Array(2 * nx + 2); stSBuf = new Float64Array(2 * nx + 3); stHBuf = new Float64Array(2 * nx + 3); }
    const hgt = hgtBuf, stS = stSBuf, stH = stHBuf;
    hgt.fill(0, 0, nx);
    let best = { area: 0, x: bx0, y: by0, w: 0, h: 0 };
    for (let j = 0; j < ny; j++) {
      const dy = uy[j + 1] - uy[j];
      for (let i = 0; i < nx; i++) hgt[i] = occ[j * nx + i] ? 0 : hgt[i] + dy;
      let sp = 0;
      for (let i = 0; i <= nx; i++) {
        const cur = i < nx ? hgt[i] : 0, x = ux[i];
        let start = x;
        while (sp && stH[sp - 1] > cur) {
          sp--;
          const h = stH[sp], w = x - stS[sp], a = h * w;
          if (a > best.area && w >= least && h >= least) best = { area: a, x: stS[sp], y: uy[j + 1] - h, w, h };
          start = stS[sp];
        }
        if (!sp || stH[sp - 1] < cur) { stS[sp] = start; stH[sp] = cur; sp++; }
      }
    }
    return best;
  }

  function placedRing(job, p) { // the outer outline of a placement in mm (flip mirrors x, then turn, then move by microns)
    const ring = job.types[p.t].rings[0], a = (p.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    const ox = (p.xi ?? p.x * 1000) / 1000, oy = (p.yi ?? p.y * 1000) / 1000;
    return ring.map(([px, y]) => { const x = p.flip ? -px : px; return [ox + x * c - y * s, oy + x * s + y * c]; });
  }
  function segRectDist(ax, ay, bx, by, r) { // distance between a segment and a rectangle [x0,y0,x1,y1] (0 when they touch)
    const [x0, y0, x1, y1] = r;
    const inside = (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
    if (inside(ax, ay) || inside(bx, by)) return 0;
    const segSeg = (px, py, qx, qy) => { // distance of segment AB to segment PQ (0 when they cross)
      const o = (ux, uy, vx, vy, wx, wy) => (vx - ux) * (wy - uy) - (vy - uy) * (wx - ux);
      const d1 = o(ax, ay, bx, by, px, py), d2 = o(ax, ay, bx, by, qx, qy), d3 = o(px, py, qx, qy, ax, ay), d4 = o(px, py, qx, qy, bx, by);
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
      const pt = (x, y, ux, uy, vx, vy) => {
        const dx = vx - ux, dy = vy - uy, L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, ((x - ux) * dx + (y - uy) * dy) / L)) : 0;
        return Math.hypot(x - ux - t * dx, y - uy - t * dy);
      };
      return Math.min(pt(ax, ay, px, py, qx, qy), pt(bx, by, px, py, qx, qy), pt(px, py, ax, ay, bx, by), pt(qx, qy, ax, ay, bx, by));
    };
    return Math.min(segSeg(x0, y0, x1, y0), segSeg(x1, y0, x1, y1), segSeg(x1, y1, x0, y1), segSeg(x0, y1, x0, y0));
  }
  function inRing(ring, x, y) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  /* job: {types, sheets, cfg}; layout: {sheets:[{si, placements:[{t, angle, flip, xi, yi}]}]}. Returns {sheet, w, h, area, x, y,
   * perSheet:[{w, h, area, x, y}]} in mm. opts.cell: raster size in mm (default 3). Never claims space a part covers: the raster
   * covers every cell an outline touches, grows it by the spacing, and the result is only then stretched on the exact outlines. */
  function measureOffcut(job, layout, opts) {
    const cfg = job.cfg || {}, spacing = cfg.spacing ?? 0, margin = cfg.margin ?? 0;
    const kGap = cfg.keepoutGap != null && isFinite(cfg.keepoutGap) ? Math.max(0, +cfg.keepoutGap) : Math.max(spacing, margin);
    const perSheet = layout.sheets.map((sh) => measureSheet(job, sh, spacing, margin, kGap, opts?.cell || 3, cfg));
    let sheet = -1, best = null;
    perSheet.forEach((o, i) => { if (!best || o.area > best.area + 1e-9) { best = o; sheet = i; } });
    return { sheet, w: best?.w || 0, h: best?.h || 0, area: best?.area || 0, x: best?.x || 0, y: best?.y || 0, perSheet };
  }
  function measureSheet(job, sh, spacing, margin, kGap, cell, cfg) {
    const stock = job.sheets[sh.si], W = stock.bbW, H = stock.bbH;
    const rect = !(stock.rings.length !== 1 || stock.rings[0].length !== 4 || stock.rings[0].some(([x, y]) => (x !== 0 && x !== W) || (y !== 0 && y !== H)));
    const obst = sh.placements.map((p) => ({ ring: placedRing(job, p), d: spacing }));
    for (const k of stock.keepouts || []) if (k && k.length >= 3) obst.push({ ring: k, d: kGap });
    const edges = !rect ? stock.rings.map((r) => ({ ring: r, d: margin })) : [];
    // window: the sheet inside the margin (rectangular stock) or its whole box
    const wx0 = rect ? margin : 0, wy0 = rect ? margin : 0, wx1 = rect ? W - margin : W, wy1 = rect ? H - margin : H;
    if (wx1 <= wx0 || wy1 <= wy0) return { w: 0, h: 0, area: 0, x: 0, y: 0 };
    let g = cell;
    while (((wx1 - wx0) / g) * ((wy1 - wy0) / g) > 1.2e6) g *= 1.5;
    const nx = Math.ceil((wx1 - wx0) / g), ny = Math.ceil((wy1 - wy0) / g);
    const cover = (groups) => { // cells touched by an outline (edges and inside)
      const m = new Uint8Array(nx * ny);
      for (const { ring } of groups) {
        let minY = Infinity, maxY = -Infinity;
        for (const [, y] of ring) { if (y < minY) minY = y; if (y > maxY) maxY = y; }
        const j0 = Math.max(0, Math.floor((minY - wy0) / g)), j1 = Math.min(ny - 1, Math.floor((maxY - wy0) / g));
        for (let j = j0; j <= j1; j++) {
          for (const yy of [wy0 + j * g, wy0 + (j + 0.5) * g, wy0 + (j + 1) * g]) {
            const xsx = [];
            for (let a = 0, n = ring.length; a < n; a++) {
              const [px, py] = ring[a], [qx, qy] = ring[(a + 1) % n];
              if ((py > yy) !== (qy > yy)) xsx.push(px + (yy - py) * (qx - px) / (qy - py));
            }
            xsx.sort((a, b) => a - b);
            for (let q = 0; q + 1 < xsx.length; q += 2) {
              const i0 = Math.max(0, Math.floor((xsx[q] - wx0) / g)), i1 = Math.min(nx - 1, Math.floor((xsx[q + 1] - wx0) / g));
              for (let i = i0; i <= i1; i++) m[j * nx + i] = 1;
            }
          }
        }
        for (let a = 0, n = ring.length; a < n; a++) { // edges, sampled finer than a cell
          const [px, py] = ring[a], [qx, qy] = ring[(a + 1) % n];
          const steps = Math.max(1, Math.ceil(Math.hypot(qx - px, qy - py) / (g / 3)));
          for (let s = 0; s <= steps; s++) {
            const x = px + (qx - px) * s / steps, y = py + (qy - py) * s / steps;
            for (const dx of [-1e-6, 1e-6]) for (const dy of [-1e-6, 1e-6]) {
              const i = Math.floor((x + dx - wx0) / g), j = Math.floor((y + dy - wy0) / g);
              if (i >= 0 && j >= 0 && i < nx && j < ny) m[j * nx + i] = 1;
            }
          }
        }
      }
      return m;
    };
    const grow = (m, k) => { // Chebyshev dilation by k cells (two passes with a sliding window)
      if (k <= 0) return m;
      const t = new Uint8Array(nx * ny), o = new Uint8Array(nx * ny);
      for (let j = 0; j < ny; j++) {
        let last = -1e9;
        const row = j * nx;
        for (let i = 0; i < nx; i++) if (m[row + i]) last = i; else if (i - last <= k) t[row + i] = 1;
        for (let i = 0; i < nx; i++) if (m[row + i]) t[row + i] = 1;
        last = 1e9;
        for (let i = nx - 1; i >= 0; i--) if (m[row + i]) last = i; else if (last - i <= k) t[row + i] = 1;
      }
      for (let i = 0; i < nx; i++) {
        let last = -1e9;
        for (let j = 0; j < ny; j++) if (t[j * nx + i]) { last = j; o[j * nx + i] = 1; } else if (j - last <= k) o[j * nx + i] = 1;
        last = 1e9;
        for (let j = ny - 1; j >= 0; j--) if (t[j * nx + i]) last = j; else if (last - j <= k) o[j * nx + i] = 1;
      }
      return o;
    };
    const blocked = new Uint8Array(nx * ny);
    const mark = (groups, d) => { const m = grow(cover(groups), Math.ceil(d / g) + (d > 0 ? 0 : 0)); for (let i = 0; i < m.length; i++) if (m[i]) blocked[i] = 1; };
    mark(obst.filter((o) => o.d === spacing), spacing);
    for (const o of obst) if (o.d !== spacing) mark([o], o.d);
    if (!rect) { // outside the outline: every cell that is not completely inside is an obstacle, grown by the margin
      const out = new Uint8Array(nx * ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const x0 = wx0 + i * g, y0 = wy0 + j * g;
        let all = true;
        for (const [x, y] of [[x0, y0], [x0 + g, y0], [x0, y0 + g], [x0 + g, y0 + g], [x0 + g / 2, y0 + g / 2]]) if (!inRing(stock.rings[0], x, y)) { all = false; break; }
        if (!all) out[j * nx + i] = 1;
      }
      const m = grow(out, Math.ceil(margin / g));
      for (let i = 0; i < m.length; i++) if (m[i]) blocked[i] = 1;
    }
    // largest empty rectangle of unblocked cells (histogram)
    const hgt = new Int32Array(nx), stS = new Int32Array(nx + 1), stH = new Int32Array(nx + 1);
    const least = minSide(cfg, W, H), none = { w: 0, h: 0, area: 0, x: wx0, y: wy0 };
    // cells: up to two cells less than asked, the stretch below may still add them; when it does not, again without that room
    for (const need of least > 0 ? [Math.max(1, Math.ceil(least / g) - 2), Math.ceil(least / g)] : [0]) {
    let ba = 0, bi = 0, bj = 0, bw = 0, bh = 0;
    hgt.fill(0);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) hgt[i] = blocked[j * nx + i] ? 0 : hgt[i] + 1;
      let sp = 0;
      for (let i = 0; i <= nx; i++) {
        const cur = i < nx ? hgt[i] : 0;
        let start = i;
        while (sp && stH[sp - 1] > cur) {
          sp--;
          const h = stH[sp], w = i - stS[sp], a = h * w;
          if (a > ba && w >= need && h >= need) { ba = a; bi = stS[sp]; bj = j - h + 1; bw = w; bh = h; }
          start = stS[sp];
        }
        if (!sp || stH[sp - 1] < cur) { stS[sp] = start; stH[sp] = cur; sp++; }
      }
    }
    if (!ba) return none;
    let r = [wx0 + bi * g, wy0 + bj * g, Math.min(wx1, wx0 + (bi + bw) * g), Math.min(wy1, wy0 + (bj + bh) * g)];
    // exact check and stretch on the real outlines
    const clear = (R) => {
      if (R[0] < wx0 - 1e-9 || R[1] < wy0 - 1e-9 || R[2] > wx1 + 1e-9 || R[3] > wy1 + 1e-9 || R[2] <= R[0] || R[3] <= R[1]) return false;
      const cx = (R[0] + R[2]) / 2, cy = (R[1] + R[3]) / 2;
      for (const { ring, d } of obst) {
        let lx = Infinity, ly = Infinity, hx = -Infinity, hy = -Infinity;
        for (const [x, y] of ring) { if (x < lx) lx = x; if (x > hx) hx = x; if (y < ly) ly = y; if (y > hy) hy = y; }
        if (hx < R[0] - d || lx > R[2] + d || hy < R[1] - d || ly > R[3] + d) continue;
        for (let a = 0, n = ring.length; a < n; a++) {
          const [px, py] = ring[a], [qx, qy] = ring[(a + 1) % n];
          if (segRectDist(px, py, qx, qy, R) < Math.max(d, 1e-3) - 1e-9) return false; // (no spacing: touching is still not allowed)
        }
        if (inRing(ring, cx, cy)) return false;
      }
      for (const { ring, d } of edges) {
        for (let a = 0, n = ring.length; a < n; a++) {
          const [px, py] = ring[a], [qx, qy] = ring[(a + 1) % n];
          if (segRectDist(px, py, qx, qy, R) < Math.max(d, 1e-3) - 1e-9) return false; // (no spacing: touching is still not allowed)
        }
        if (!inRing(ring, cx, cy)) return false;
      }
      return true;
    };
    for (let guard = 0; guard < 6 && !clear(r); guard++) r = [r[0] + g * 0.5, r[1] + g * 0.5, r[2] - g * 0.5, r[3] - g * 0.5];
    if (!clear(r)) continue;
    const reach = g * (Math.ceil(Math.max(spacing, margin, kGap) / g) + 2);
    for (let round = 0; round < 3; round++) for (let side = 0; side < 4; side++) {
      let lo = 0, hi = reach;
      const at = (t) => { const R = r.slice(); if (side === 0) R[0] -= t; else if (side === 1) R[2] += t; else if (side === 2) R[1] -= t; else R[3] += t; return R; };
      if (clear(at(hi))) lo = hi;
      else for (let k = 0; k < 9; k++) { const mid = (lo + hi) / 2; if (clear(at(mid))) lo = mid; else hi = mid; }
      r = at(lo);
    }
    const w = r[2] - r[0], h = r[3] - r[1];
    if (w >= least - 0.1 && h >= least - 0.1) return { w, h, area: w * h, x: r[0], y: r[1] };
    }
    return none;
  }

  root.Offcut = { largestEmpty, measureOffcut, minSide };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Offcut;
})(typeof self !== 'undefined' ? self : globalThis);
