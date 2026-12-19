/* Polyomino exact-cover packer: when every part is a rectilinear shape that, grown by spacing / 2,
 * sits on a common square grid (e.g. tetromino pieces of 50 mm cells), the nest is an exact-cover
 * puzzle on a W x H grid, solved here by backtracking instead of the general nesting search.
 *
 * Polyomino.solve(job, opts) -> null | {place: [{id, t, angle, flip, x, y}], cells, filled, ms, ...}
 *   job  = {types: [{rings, orient}], sheets: [{rings}], instances: [{id, t}], cfg}
 *   opts = {budgetMs = 2000, maxCells = 4000, sheetIndex = 0, partial = false}
 * Pose convention as the engine's: flip (x -> -x), turn by angle degrees, scale by 1000 (microns),
 * add (x, y) integer microns.
 * Returns null when not applicable (non-rectilinear part, holes, sheet not a plain rectangle, no
 * common grid, too many cells, a rotation that is no multiple of 90) or not solved in time; with
 * opts.partial the best partial layout found (most area placed) is returned instead of null when
 * the search ends without a full solution (result.complete is false then).
 * Result: cells = W * H grid cells, filled = cells covered by parts, grid = {w, h, pitch, x0, y0}.
 *
 * Grid: a part's outline is made clean (axis-parallel edges, collinear points removed), then grown
 * by spacing / 2 with mitred corners (exact for rectilinear shapes). The pitch is the GCD (tolerance
 * 0.05 mm, at least 5 mm) of all coordinates of all grown orientations relative to their own box.
 * Two parts whose grown shapes do not share a cell are at least spacing apart. The usable rectangle
 * is the sheet inset by margin - spacing / 2 (a grown part may reach spacing / 2 beyond the margin
 * line), i.e. inner size - 2 * margin + spacing, e.g. 352 - 4 + 2 = 350 = 7 * 50.
 */
(function (root) {
  'use strict';
  const Polyomino = {};
  const TOL = 0.05, MIN_PITCH = 5;

  // clean rectilinear ring -> alternating H/V polygon [[x, y], ...] or null
  function clean(ring) {
    let P = ring.map((q) => [+q[0], +q[1]]);
    if (P.length > 1 && Math.abs(P[0][0] - P[P.length - 1][0]) < TOL && Math.abs(P[0][1] - P[P.length - 1][1]) < TOL) P.pop();
    // drop repeated points
    P = P.filter((q, i) => { const r = P[(i + 1) % P.length]; return Math.abs(q[0] - r[0]) >= TOL || Math.abs(q[1] - r[1]) >= TOL; });
    if (P.length < 4) return null;
    const n = P.length;
    // edge i: P[i] -> P[i+1]; type 'H' (y const) or 'V'
    const ty = [];
    for (let i = 0; i < n; i++) {
      const a = P[i], b = P[(i + 1) % n];
      const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
      if (dy < TOL) ty.push(0); else if (dx < TOL) ty.push(1); else return null;
    }
    // merge runs of same-type edges into one edge with a constant coordinate (mean)
    const runs = [];
    let start = ty.findIndex((t, i) => t !== ty[(i + n - 1) % n]);
    if (start < 0) return null;
    for (let k = 0; k < n;) {
      const t = ty[(start + k) % n];
      let s = 0, c = 0, j = k;
      while (j < n && ty[(start + j) % n] === t) {
        const i = (start + j) % n, a = P[i], b = P[(i + 1) % n];
        s += t === 0 ? a[1] + b[1] : a[0] + b[0]; c += 2; j++;
      }
      runs.push({ t, v: s / c });
      k = j;
    }
    if (runs.length < 4 || runs.length % 2) return null;
    // vertex between run r and r + 1
    const out = [];
    for (let r = 0; r < runs.length; r++) {
      const a = runs[r], b = runs[(r + 1) % runs.length];
      out.push(a.t === 0 ? [b.v, a.v] : [a.v, b.v]);
    }
    return out;
  }
  const area2 = (P) => { let s = 0; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length]; s += a[0] * b[1] - b[0] * a[1]; } return s; };
  // grow a CCW rectilinear polygon by d (mitred)
  function grow(P, d) {
    const n = P.length, out = [];
    const nrm = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); return [dy / l, -dx / l]; };
    for (let i = 0; i < n; i++) {
      const p = P[(i + n - 1) % n], q = P[i], r = P[(i + 1) % n];
      const n1 = nrm(p, q), n2 = nrm(q, r);
      out.push([q[0] + (n1[0] + n2[0]) * d, q[1] + (n1[1] + n2[1]) * d]);
    }
    return out;
  }
  const near90 = (a) => { const k = Math.round(a / 90); return Math.abs(a - k * 90) < 0.01 ? ((k % 4) + 4) % 4 : -1; };
  function xform(P, k, flip) {
    return P.map((q) => {
      let x = flip ? -q[0] : q[0], y = q[1];
      for (let i = 0; i < k; i++) { const t = x; x = -y; y = t; }
      return [x, y];
    });
  }
  function gcd(a, b) { while (b > TOL) { const t = a % b; a = b; b = t; } return a; }
  function inside(P, x, y) {
    let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const a = P[i], b = P[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }

  Polyomino.solve = function (job, opts) {
    const T0 = Date.now();
    opts = opts || {};
    const budget = opts.budgetMs === undefined ? 2000 : opts.budgetMs;
    const maxCells = opts.maxCells || 4000;
    const cfg = job.cfg || {};
    const sp = +cfg.spacing || 0, mg = +cfg.margin || 0;
    const sheet = (job.sheets || [])[opts.sheetIndex || 0];
    if (!sheet || !sheet.rings || sheet.rings.length !== 1 || (sheet.keepouts && sheet.keepouts.length) || (sheet.holes && sheet.holes.length)) return null;
    // sheet: axis-aligned rectangle
    const S = sheet.rings[0].map((q) => [+q[0], +q[1]]);
    if (S.length === 5 && Math.hypot(S[0][0] - S[4][0], S[0][1] - S[4][1]) < 1e-6) S.pop();
    if (S.length !== 4) return null;
    const sx = S.map((q) => q[0]), sy = S.map((q) => q[1]);
    const sx0 = Math.min(...sx), sx1 = Math.max(...sx), sy0 = Math.min(...sy), sy1 = Math.max(...sy);
    for (let i = 0; i < 4; i++) {
      const a = S[i], b = S[(i + 1) % 4];
      if (Math.abs(a[0] - b[0]) > 1e-6 && Math.abs(a[1] - b[1]) > 1e-6) return null;
    }
    if (Math.abs((sx1 - sx0) * (sy1 - sy0) - Math.abs(area2(S)) / 2) > 1e-6 * (sx1 - sx0) * (sy1 - sy0) + 1e-6) return null;
    const ux0 = sx0 + mg - sp / 2, uy0 = sy0 + mg - sp / 2;
    const uw = sx1 - sx0 - 2 * mg + sp, uh = sy1 - sy0 - 2 * mg + sp;

    const insts = job.instances || [];
    if (!insts.length) return null;
    const used = [...new Set(insts.map((i) => i.t))];
    // orientations (grown polygons relative to their own box) per used type
    const raw = {};
    for (const t of used) {
      const ty = job.types[t];
      if (!ty || !ty.rings || ty.rings.length !== 1) return null; // missing or holes
      const o = ty.orient || {};
      if (o.grain !== null && o.grain !== undefined && o.grain !== '') return null;
      if (Array.isArray(o.extraAngles) && o.extraAngles.length) return null;
      const n = o.rotations ? Math.max(1, o.rotations | 0) : Math.max(1, (+cfg.rotations) | 0);
      const flipOk = !!o.flip;
      let P = clean(ty.rings[0]);
      if (!P) return null;
      const list = [];
      for (let i = 0; i < n; i++) {
        const k = near90(360 / n * i);
        if (k < 0) return null;
        for (const fl of flipOk ? [false, true] : [false]) list.push({ angle: 360 / n * i, flip: fl, k });
      }
      raw[t] = { P, list };
    }
    // grown polygons
    let g = 0;
    const ori = {}; // t -> [{angle, flip, k, G (grown poly, min at 0,0), bx, by (transformed outline bbox min)}]
    const coords = [];
    for (const t of used) {
      ori[t] = raw[t].list.map((o) => {
        let Q = xform(raw[t].P, o.k, o.flip);
        if (area2(Q) < 0) Q = Q.slice().reverse();
        const bx = Math.min(...Q.map((q) => q[0])), by = Math.min(...Q.map((q) => q[1]));
        // outline bbox min of the transformed (unreversed) original rings is what the pose needs; same box
        let G = grow(Q, sp / 2);
        const gx = Math.min(...G.map((q) => q[0])), gy = Math.min(...G.map((q) => q[1]));
        G = G.map((q) => [q[0] - gx, q[1] - gy]);
        for (const q of G) coords.push(q[0], q[1]);
        return Object.assign({}, o, { G, bx, by });
      });
    }
    // pitch
    for (const c of coords) if (c > TOL) g = g ? gcd(Math.max(g, c), Math.min(g, c)) : c;
    // coordinates need not be gcd-stable under noise: refine by rounding g to 0.001
    const p = Math.round(g * 1000) / 1000;
    if (!(p >= MIN_PITCH)) return null;
    for (const c of coords) { const r = c / p; if (Math.abs(r - Math.round(r)) * p > TOL) return null; }
    const W = Math.floor((uw + TOL) / p), H = Math.floor((uh + TOL) / p);
    if (W < 1 || H < 1 || W * H > maxCells) return null;

    // cell sets, anchored at first cell in scan order (row-major)
    const types = []; // {t, cnt, area, ori: [{angle, flip, dx[], dy[], ax, ay}]}
    for (const t of used) {
      const seen = new Set(), os = [];
      for (const o of ori[t]) {
        const gw = Math.max(...o.G.map((q) => q[0])), gh = Math.max(...o.G.map((q) => q[1]));
        const cw = Math.round(gw / p), ch = Math.round(gh / p), cells = [];
        for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) if (inside(o.G, (i + 0.5) * p, (j + 0.5) * p)) cells.push([i, j]);
        if (!cells.length) return null;
        const key = cells.map((c) => c.join(',')).join(';');
        if (seen.has(key)) continue;
        seen.add(key);
        const a = cells[0]; // row-major first (j outer)
        os.push({ angle: o.angle, flip: o.flip, bx: o.bx, by: o.by, dx: cells.map((c) => c[0] - a[0]), dy: cells.map((c) => c[1] - a[1]), ax: a[0], ay: a[1], n: cells.length });
      }
      types.push({ t, cnt: 0, area: os[0].n, ori: os });
    }
    const byT = new Map(types.map((x, i) => [x.t, i]));
    for (const i of insts) types[byT.get(i.t)].cnt++;
    let need = 0;
    for (const x of types) need += x.cnt * x.area;
    const N = W * H;
    if (need > N) return opts.partial ? partialOnly() : null;
    const slack0 = N - need;

    // search
    const grid = new Uint8Array(N); // 0 free, 1 covered, 2 left empty
    const remain = types.map((x) => x.cnt);
    const stack = []; // placements {ti, oi, pos}
    let nodes = 0, timeout = false, slack = slack0, scan = 0, placedArea = 0;
    let best = null, bestArea = -1;
    const deadline = T0 + budget;
    const smallRegion = N <= 1500;
    const seenR = new Int32Array(N), queue = new Int32Array(N);
    let stamp = 0;
    const minPiece = () => { let m = Infinity; for (let i = 0; i < types.length; i++) if (remain[i] > 0 && types[i].area < m) m = types[i].area; return m; };

    function prune() { // small free regions can only be wasted
      const mp = minPiece();
      if (mp === Infinity) return false;
      stamp++;
      let forced = 0;
      for (let s = scan; s < N; s++) {
        if (grid[s] !== 0 || seenR[s] === stamp) continue;
        let h = 0, t = 0;
        queue[t++] = s; seenR[s] = stamp;
        while (h < t) {
          const c = queue[h++], x = c % W;
          let d;
          if (x > 0 && grid[d = c - 1] === 0 && seenR[d] !== stamp) { seenR[d] = stamp; queue[t++] = d; }
          if (x < W - 1 && grid[d = c + 1] === 0 && seenR[d] !== stamp) { seenR[d] = stamp; queue[t++] = d; }
          if (c >= W && grid[d = c - W] === 0 && seenR[d] !== stamp) { seenR[d] = stamp; queue[t++] = d; }
          if (c + W < N && grid[d = c + W] === 0 && seenR[d] !== stamp) { seenR[d] = stamp; queue[t++] = d; }
        }
        if (t < mp) { forced += t; if (forced > slack) return true; }
      }
      return false;
    }
    function snap() {
      if (placedArea > bestArea) { bestArea = placedArea; best = stack.slice(); }
    }
    function dfs() {
      if ((++nodes & 1023) === 0 && Date.now() > deadline) timeout = true;
      if (timeout) return false;
      while (scan < N && grid[scan] !== 0) scan++;
      if (opts.partial) snap();
      if (placedCount === insts.length) return true;
      if (scan >= N) return false;
      const save = scan;
      const x0 = scan % W, y0 = (scan / W) | 0;
      if (smallRegion && prune()) { scan = save; return false; }
      scan = save;
      for (let ti = 0; ti < types.length; ti++) {
        if (remain[ti] === 0) continue;
        const os = types[ti].ori;
        for (let oi = 0; oi < os.length; oi++) {
          const o = os[oi], n = o.n;
          let ok = true;
          for (let k = 0; k < n; k++) {
            const x = x0 + o.dx[k], y = y0 + o.dy[k];
            if (x < 0 || x >= W || y >= H || grid[y * W + x] !== 0) { ok = false; break; }
          }
          if (!ok) continue;
          for (let k = 0; k < n; k++) grid[(y0 + o.dy[k]) * W + x0 + o.dx[k]] = 1;
          remain[ti]--; placedCount++; placedArea += n; stack.push({ ti, oi, x: x0, y: y0 });
          if (dfs()) return true;
          stack.pop(); remain[ti]++; placedCount--; placedArea -= n;
          for (let k = 0; k < n; k++) grid[(y0 + o.dy[k]) * W + x0 + o.dx[k]] = 0;
          scan = save;
          if (timeout) return false;
        }
      }
      if (slack > 0) {
        grid[save] = 2; slack--;
        if (dfs()) return true;
        grid[save] = 0; slack++; scan = save;
      }
      return false;
    }
    let placedCount = 0;
    const done = dfs();
    function build(stk, complete) {
      const left = new Map(); // t -> instance ids not yet used
      for (const i of insts) { if (!left.has(i.t)) left.set(i.t, []); left.get(i.t).push(i.id); }
      let filled = 0;
      const place = [];
      for (const s of stk) {
        const ty = types[s.ti], o = ty.ori[s.oi];
        const cx = s.x - o.ax, cy = s.y - o.ay; // grown box min cell
        const mmx = ux0 + cx * p + sp / 2 - o.bx, mmy = uy0 + cy * p + sp / 2 - o.by;
        const ids = left.get(ty.t);
        place.push({ id: ids.shift(), t: ty.t, angle: o.angle, flip: o.flip, x: Math.round(mmx * 1000), y: Math.round(mmy * 1000) });
        filled += o.n;
      }
      return { place, cells: N, filled, complete, grid: { w: W, h: H, pitch: p, x0: ux0, y0: uy0 }, ms: Date.now() - T0 };
    }
    function partialOnly() { return null; }
    if (done) return build(stack, true);
    if (opts.partial && best && best.length) return build(best, false);
    return null;
  };

  root.Polyomino = Polyomino;
  if (typeof module !== 'undefined' && module.exports) module.exports = Polyomino;
})(typeof self !== 'undefined' ? self : globalThis);
