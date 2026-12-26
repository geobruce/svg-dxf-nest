/* Overlap and separate: the second step of our own engine, after the genetic search has run out of ideas.
 *
 * The idea (the same one that makes sparrow good): do not look for a free place for every part, one after the other. Let parts
 * overlap, then move each overlapping part to the place where it overlaps least, and make the overlaps that do not go away
 * more expensive (a weight per pair of parts). Parts that keep fighting for the same room push each other apart in the end,
 * and when nothing overlaps any more the layout is valid. Everything is measured with the engine's own no-fit polygons
 * (NestCore nfp / outerNfp / ifp), so it works on any sheet shape, with holes and no-cut zones, and every result goes through
 * NestCore.adoptSheet (true outlines, spacing, margin, grain, every part exactly once) before it is offered.
 *
 *   Separate.run(core, job, msg, post, clock)   one task, synchronous, at most msg.ms. msg: {type: 'separate', job, layout, task,
 *                                               sheetQueue, ms, seed, bestFitness}. post({type: 'improve', job, result}) for every
 *                                               better layout (result.by = 'separate'); returns info {ok, ...}
 *   Separate.plan(layout, memory, job, opts)    the next task or null (pure); opts {running, skip}
 *   Separate.tasks(...)                         all tasks, best first (what plan picks from)
 *   Separate.newMemory(), Separate.report(memory, task, ok)   what failed (a task that failed 3 times is not dropped: it goes to the back of the list, further back with every failure)
 *   Separate.usable(job)                        null when the step may be used on this job, else a short reason
 *   Separate.createDriver(job, hooks, opts)     the scheduling, shared by the app (js/app.js) and the benchmark (tools/sparrow-bench.js)
 *
 * A "unit" is an outermost part together with everything that lies in its holes. A unit with parts inside moves as one block: the parts
 * inside follow by the same whole microns (and turn with it, to the host angles that keep every part inside allowed).
 * A single part may also turn to any other angle of its orientation list that the sheet allows (grain). Five switches (cfg flags, all on
 * unless false; false = the step as it was before, see flagsOf):
 *   sepHoles      holes are free during the step (the true no-fit polygon): loose units may move into the empty room of a hole, and a part
 *                 inside a hole may be taken out and placed elsewhere (a block still moves as one piece otherwise)
 *   sepSmartSwap  after a failed try: swap units next to the largest free gap / the most overlapping region, or of similar size, or move the
 *                 unit at the far end into the gap (random swap is one option among them)
 *   sepFine       parts that may turn freely also take the engine's extra fine angles and small turns (1 to 5 degrees) while refining
 *   sepSets       the parts of a set (tags gs / gi of the engine) move and turn as one rigid group (and are broken up now and then)
 *   sepGoal       placement 'box': the bounding box is shrunk (x and y in turn); a squeeze step only counts when the engine's fitness is better
 * Two kinds of tasks:
 *   squeeze  the last sheet: a shorter and shorter target length along the gravity direction, until time is up
 *   fill     sheet k and some extra units (from the last sheet, or parts without a place): the target is the whole sheet,
 *            done at the first layout without overlap */
(function (root) {
  'use strict';
  const SB = root.SparrowBridge || (typeof require !== 'undefined' ? require('./sparrow-bridge.js') : null);
  const GAh = root.GA || (typeof require !== 'undefined' ? require('./ga.js') : null);
  let kernel;
  function nearestKernel() {
    if (kernel !== undefined) return kernel;
    try {
      if (typeof require === 'function') require('./nearest.js');
      const bytes = Uint8Array.from(atob(globalThis.NestNearest), c => c.charCodeAt(0));
      const { memory, nearest } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
      const data = new Float64Array(memory.buffer);
      let next = 2, generation = 1;
      return kernel = { data, run(E, I, x, y, limit) {
        if (I.generation !== generation) {
          if (next + 2 * E.length > data.length) { generation++; next = 2; }
          I.generation = generation; I.offset = next;
          data.set(E, next); data.set(I.box, next + E.length);
          next += 2 * E.length;
        }
        return nearest(I.offset * 8, (I.offset + E.length) * 8, x, y, limit);
      } };
    } catch (_) { return kernel = null; }
  }

  // ---------- numbers ----------
  const GAP = 20;        // microns of clearance asked on top of the no-fit polygons (they have the spacing, and are shrunk by 4)
  const CLEAR = 2;       // microns of depth that still count as clear
  const PATIENCE = 40;   // rounds without 2% less overlap, then a try is given up
  const STEP0 = 0.04;    // first squeeze step: share of the used length
  const CAP = 0.95;      // fill: units are added up to this share of the usable area of the sheet
  const MAX_FAILS = 3;   // a task that failed this often gets a lower priority (20 + 5 per further failure ranks), never dropped
  const MAX_ATT = 8;     // unfinished attempts the driver keeps (one per task key)
  const SMALL = 12;      // the 'small' fill: this many single parts at most
  const MAX_UNITS = 500;
  const QUIET_MS = 4000; // the search must have been quiet this long before the threads help
  const SECONDS = { squeeze: 8000, fill: 6000, empty: 8000 };
  const FINE_TURNS = [-5, -3, -2, -1, 1, 2, 3, 5]; // degrees: small turns of a freely turning part (always the same few, so the no-fit polygons are cached)
  const BREAK_SET = 0.2; // chance per try that one set is broken up (its parts move alone)
  let PF = null;         // the profiler (debug mode, see _profile)

  // the five switches of this step (all off unless the cfg flag is true: measured on 2 seeds, none of them helped reliably)
  function flagsOf(cfg) {
    cfg = cfg || {};
    return { holes: cfg.sepHoles === true, swap: cfg.sepSmartSwap === true, fine: cfg.sepFine === true, sets: cfg.sepSets === true && cfg.sets !== false, goal: cfg.sepGoal === true };
  }

  // small seeded random numbers
  function rng(seed) {
    let s = (seed | 0) * 7919 + 1;
    return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }

  // ---------- distance to a region (a list of rings, even-odd) ----------
  // the edges of a list of paths as one flat array [ax, ay, bx, by, ...], kept on the list (NFPs are cached, so this is done once)
  function flat(paths) {
    if (paths._f) return paths._f;
    let n = 0;
    for (const p of paths) n += p.length;
    const E = new Float64Array(n * 4);
    let k = 0;
    for (const p of paths) for (let i = 0, j = p.length - 1; i < p.length; j = i++) { E[k++] = p[j].X; E[k++] = p[j].Y; E[k++] = p[i].X; E[k++] = p[i].Y; }
    paths._f = E;
    return E;
  }

  // the pose of a part inside a unit (in a hole of its host, or a member of a set) when the unit has outline B: at the angle of the start the
  // offsets of the start, else the host's pose times the relative pose of the part (never a sum of steps)
  function kidPoseAt(u, q, B) {
    if (!u.B0 || u.B0 === B) return { angle: q.angle, flip: q.flip, dx: q.dx, dy: q.dy };
    const M = SB.mul(SB.poseOf(B.angle, !!B.flip, 0, 0), q.rel), d = SB.decompose(M);
    let angle = d.angle;
    for (const o of q.oris) if (!!o.flip === d.flip && SB.angDiff(o.angle, angle) < 0.011) { angle = o.angle; break; }
    angle = Math.round(angle * 1e9) / 1e9;
    return { angle: angle >= 360 ? 0 : angle, flip: d.flip, dx: Math.round(M[4] * 1000), dy: Math.round(M[5] * 1000) };
  }
  const ringBox = (r) => {
    if (r._bb) return r._bb;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of r) { if (p.X < x0) x0 = p.X; if (p.X > x1) x1 = p.X; if (p.Y < y0) y0 = p.Y; if (p.Y > y1) y1 = p.Y; }
    return (r._bb = { minX: x0, minY: y0, maxX: x1, maxY: y1 });
  };

  /* The search on one sheet. core: the engine, si: the sheet, rnd: random numbers, now: the clock, F: the switches (flagsOf), job: the job (the
   * parts' orientation rules, for the fine turns).
   * U: [{id, t, B, x, y, list}]: the units (B: the prepared outline at the unit's angle, x y: its place in microns).
   * ax: 0 when the target length is measured along x, 1 along y. */
  function search(core, si, ax, rnd, now, F, job) {
    F = F || flagsOf(core.cfg);
    const S = core.prepSheet(si).bb;
    const lo = ax ? S.minY : S.minX;                     // where the sheet starts along the axis
    const ext = (B, x, y) => (ax ? y + B.bb.maxY : x + B.bb.maxX);
    const ext2 = (B, x, y) => (ax ? x + B.bb.maxX : y + B.bb.maxY); // along the other axis
    let lim2 = Infinity;                                 // sepGoal, box: the other axis may not get longer than this
    const R = (n) => Math.floor(rnd() * n);
    const LEGACY = !!(core.cfg && core.cfg._sepLegacy); // hidden: the cost as it was before the speed-ups (only for the test that compares both)
    const wasm = !LEGACY && core.cfg.wasmNearest !== false && nearestKernel();
    const pairNfp = F.holes ? (A, B) => core.nfp(A, B) : (A, B) => core.outerNfp(A, B); // (holes free, or closed as before)
    const angsCache = new Map(), freeMap = new Map();
    // may the part turn freely (no grain, no rotation list of its own): the fine angles and small turns are for these only
    const isFree = (t) => {
      let v = freeMap.get(t);
      if (v === undefined) { const ty = job && job.types[t]; v = !!(F.fine && ty && core.cfg.trueShape !== false && GAh.freeTurn(ty.orient)); freeMap.set(t, v); }
      return v;
    };
    // the outlines a single part may take on this sheet: the list's own angles (the engine's extra ones too, a few, for a freely turning part
    // with sepFine), grain applied, room on the sheet
    function anglesOf(t) {
      let a = angsCache.get(t);
      if (!a) {
        a = [];
        const fr = isFree(t), ex = [];
        for (const o of core.allowedOn(t, si)) {
          if (core.oris[t][o].extra) { if (fr) ex.push(o); continue; }
          const B = core.prep(t, o);
          if (core.ifp(si, B).length) a.push(B);
        }
        const step = Math.max(1, ex.length / 6); // (at most 6 of the extra angles: every angle pair is a no-fit polygon of its own)
        for (let k = 0; k < ex.length; k += step) { const B = core.prep(t, ex[Math.floor(k)]); if (core.ifp(si, B).length) a.push(B); }
        angsCache.set(t, a);
      }
      return a;
    }
    // the parts of a unit with outline B: [{B, dx, dy, hole}] (host first) with .bb (the box of all of them), or null when the host alone counts
    // (a unit without parts inside; with sepHoles off a block counts by its host, its contents lie in the closed holes)
    function partsFor(u, B) {
      if (!u.kids.length || (!u.set && !F.holes)) return null;
      if (u._pK !== u.kids) { u._pK = u.kids; u._pm = new Map(); }
      let P = u._pm.get(B);
      if (!P) {
        P = [{ B, dx: 0, dy: 0, hole: false }];
        for (const q of u.kids) { const p = kidPoseAt(u, q, B); P.push({ B: core.prepAt(q.t, p.angle, p.flip), dx: p.dx, dy: p.dy, hole: !q.set }); }
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const p of P) { const b = p.B.bb; x0 = Math.min(x0, p.dx + b.minX); x1 = Math.max(x1, p.dx + b.maxX); y0 = Math.min(y0, p.dy + b.minY); y1 = Math.max(y1, p.dy + b.maxY); }
        P.bb = { minX: x0, minY: y0, maxX: x1, maxY: y1 };
        u._pm.set(B, P);
      }
      return P;
    }
    const partsOf = (u) => partsFor(u, u.B);
    // the pair NFP of (A, B) with its flat edge array and box, remembered for this search (a task): {E, x0, y0, x1, y1}
    const pairMemo = new Map();
    let memoBytes = 0;
    function pairInfo(A, B) {
      const key = A.uid * 67108864 + B.uid;
      let r = pairMemo.get(key);
      if (!r) {
        const E = flat(pairNfp(A, B));
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = 0; k < E.length; k += 2) { const X = E[k], Y = E[k + 1]; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
        r = { E, x0, y0, x1, y1 };
        // Long, detailed contours can consume the task budget in very few pairs.
        const cost = E.byteLength + 128;
        const limit = 16 * 1024 * 1024;
        if (cost <= limit) {
          if (memoBytes + cost > limit) { pairMemo.clear(); memoBytes = 0; }
          pairMemo.set(key, r);
          memoBytes += cost;
        }
      }
      return r;
    }
    // depth of (x, y) in the pair NFP, or -Infinity when the point is further than GAP outside its box (it could not count: depth < -GAP)
    function pairDepth(A, B, x, y) {
      const r = pairInfo(A, B);
      if (x < r.x0 - GAP || x > r.x1 + GAP || y < r.y0 - GAP || y > r.y1 + GAP) return -Infinity;
      return depthG(r.E, x, y, 0);
    }
    // depth with an index (y-bands for the crossing test, edge boxes for pruning), the same value as depth() wherever a caller uses it:
    // mode 0 (a pair NFP): exact when inside or less than GAP outside, else -Infinity; mode 1 (the sheet region): exact when outside or less
    // than GAP inside, else GAP. The nearest point (NX, NY) is set whenever the value is exact.
    function edgeIndex(E) {
      if (E._ix) return E._ix;
      const ne = E.length >> 2, box = new Float64Array(ne * 4);
      let y0 = Infinity, y1 = -Infinity;
      for (let e = 0, k = 0; e < ne; e++, k += 4) {
        const ax_ = E[k], ay = E[k + 1], bx = E[k + 2], by = E[k + 3];
        box[k] = Math.min(ax_, bx); box[k + 1] = Math.min(ay, by); box[k + 2] = Math.max(ax_, bx); box[k + 3] = Math.max(ay, by);
        if (box[k + 1] < y0) y0 = box[k + 1]; if (box[k + 3] > y1) y1 = box[k + 3];
      }
      const nb = Math.max(1, Math.min(64, ne >> 2)), inv = y1 > y0 ? nb / (y1 - y0) : 0, bi = (y) => Math.max(0, Math.min(nb - 1, Math.floor((y - y0) * inv)));
      const cnt = new Int32Array(nb + 1);
      for (let e = 0; e < ne; e++) for (let b = bi(box[e * 4 + 1]), t = bi(box[e * 4 + 3]); b <= t; b++) cnt[b + 1]++;
      for (let b = 0; b < nb; b++) cnt[b + 1] += cnt[b];
      const list = new Int32Array(cnt[nb]), fill = cnt.slice(0, nb);
      for (let e = 0; e < ne; e++) for (let b = bi(box[e * 4 + 1]), t = bi(box[e * 4 + 3]); b <= t; b++) list[fill[b]++] = e;
      return (E._ix = { ne, box, y0, y1, inv, nb, cnt, list, bi });
    }
    function depthG(E, x, y, mode) {
      if (E.length < 96) { const v = depth(E, x, y); return mode === 0 ? (v > -GAP ? v : -Infinity) : (v < GAP ? v : GAP); }
      const I = edgeIndex(E), box = I.box;
      let inside = false;
      if (y >= I.y0 && y <= I.y1) {
        const b = I.bi(y);
        for (let p = I.cnt[b], q = I.cnt[b + 1]; p < q; p++) {
          const k = I.list[p] * 4, ax_ = E[k], ay = E[k + 1], bx = E[k + 2], by = E[k + 3];
          if ((ay > y) !== (by > y) && x < (bx - ax_) * (y - ay) / (by - ay) + ax_) inside = !inside;
        }
      }
      let m = (mode === 0 ? !inside : inside) ? GAP * GAP : Infinity, found = false;
      if (wasm && E.length * 2 + 2 <= wasm.data.length) {
        const d = wasm.run(E, I, x, y, m);
        if (d >= m) return mode === 0 ? -Infinity : GAP;
        NX = wasm.data[0]; NY = wasm.data[1];
        return inside ? Math.sqrt(d) : -Math.sqrt(d);
      }
      for (let e = 0, k = 0; e < I.ne; e++, k += 4) {
        const ex = x < box[k] ? box[k] - x : x > box[k + 2] ? x - box[k + 2] : 0, ey = y < box[k + 1] ? box[k + 1] - y : y > box[k + 3] ? y - box[k + 3] : 0;
        if (ex * ex + ey * ey >= m) continue;
        const ax_ = E[k], ay = E[k + 1], dx = E[k + 2] - ax_, dy = E[k + 3] - ay, l = dx * dx + dy * dy;
        let t = l > 0 ? ((x - ax_) * dx + (y - ay) * dy) / l : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = ax_ + t * dx, py = ay + t * dy, d = (x - px) * (x - px) + (y - py) * (y - py);
        if (d < m) { m = d; NX = px; NY = py; found = true; }
      }
      if (!found) return mode === 0 ? -Infinity : GAP;
      m = Math.sqrt(m);
      return inside ? m : -m;
    }
    // index of the unit boxes (a grid), valid only while separate() runs on this U
    let IX = null;
    const unitBox = (u) => { const P = partsOf(u), b = P ? P.bb : u.B.bb; return [u.x + b.minX, u.y + b.minY, u.x + b.maxX, u.y + b.maxY]; };
    function ixCells(u) {
      const [a, b, c, d] = unitBox(u), g = IX.g, out = [];
      for (let cx = Math.floor(a / g); cx <= Math.floor(c / g); cx++) for (let cy = Math.floor(b / g); cy <= Math.floor(d / g); cy++) out.push(cx * 65537 + cy);
      return out;
    }
    function ixPut(j) { const cs = ixCells(IX.U[j]); IX.cells[j] = cs; for (const c of cs) { let a = IX.map.get(c); if (!a) IX.map.set(c, (a = [])); a.push(j); } }
    function ixDrop(j) { for (const c of IX.cells[j]) { const a = IX.map.get(c); const p = a.indexOf(j); if (p >= 0) a.splice(p, 1); } }
    function ixBuild(U) {
      const ws = U.map((u) => { const b = unitBox(u); return Math.max(b[2] - b[0], b[3] - b[1]); }).sort((a, b) => a - b);
      IX = { U, g: Math.max(20000, (ws[Math.floor(ws.length / 2)] || 0) * 1.5), map: new Map(), cells: new Array(U.length), stamp: new Int32Array(U.length), st: 0 };
      for (let j = 0; j < U.length; j++) ixPut(j);
    }
    // the indices (ascending) of the units whose box may come within GAP of the box [a, b, c, d], or null (look at all)
    function ixNear(a, b, c, d) {
      const g = IX.g, x0 = Math.floor((a - GAP - 1) / g), x1 = Math.floor((c + GAP + 1) / g), y0 = Math.floor((b - GAP - 1) / g), y1 = Math.floor((d + GAP + 1) / g);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > IX.U.length) return null;
      const out = [], st = ++IX.st;
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) { const l = IX.map.get(cx * 65537 + cy); if (l) for (const j of l) if (IX.stamp[j] !== st) { IX.stamp[j] = st; out.push(j); } }
      return out.sort((p, q) => p - q);
    }
    // nearest point of the last depth call
    let NX = 0, NY = 0;
    // signed distance of (x, y) to the region: > 0 inside (distance to the edge), < 0 outside
    function depth(E, x, y) {
      let inside = false, m = Infinity;
      for (let k = 0; k < E.length; k += 4) {
        const ax_ = E[k], ay = E[k + 1], bx = E[k + 2], by = E[k + 3];
        if ((ay > y) !== (by > y) && x < (bx - ax_) * (y - ay) / (by - ay) + ax_) inside = !inside;
        const dx = bx - ax_, dy = by - ay, l = dx * dx + dy * dy;
        let t = l > 0 ? ((x - ax_) * dx + (y - ay) * dy) / l : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const px = ax_ + t * dx, py = ay + t * dy, d = (x - px) * (x - px) + (y - py) * (y - py);
        if (d < m) { m = d; NX = px; NY = py; }
      }
      m = Math.sqrt(m);
      return inside ? m : -m;
    }

    /* The weighted overlap of unit i placed as B at x, y: the sheet (how far outside the usable region, or beyond the target length L) and
     * every other unit (how deep inside the no-fit polygon). The sum stops early when it reaches cap. det (optional) collects
     * [what, depth, nearest point x, y, side] for the pushes of refine. A unit of several parts (a set; with sepHoles also a block) is
     * measured part by part (the sheet, the other units: the deepest pair counts). */
    function cost(U, i, B, x, y, L, W, cap, det) {
      let c = 0;
      const n = U.length, Pi = partsFor(U[i], B), bb = Pi ? Pi.bb : B.bb;
      for (let k = 0, m = Pi ? Pi.length : 1; k < m; k++) {
        const pt = Pi ? Pi[k] : null;
        if (pt && pt.hole) continue; // (a part in a hole lies inside its host)
        const PB = pt ? pt.B : B, px = pt ? x + pt.dx : x, py = pt ? y + pt.dy : y, reg = core.ifp(si, PB);
        if (!reg.length) return Infinity;
        let wd = 0, wx = 0, wy = 0;
        const d = GAP - (LEGACY ? depth(flat(reg), px, py) : depthG(flat(reg), px, py, 1));
        if (d > 0) { wd = d; wx = NX; wy = NY; }
        const ov = ext(PB, px, py) - L;
        if (ov > wd) { wd = ov; wx = ax ? px : px - ov; wy = ax ? py - ov : py; }
        if (lim2 !== Infinity) { const o2 = ext2(PB, px, py) - lim2; if (o2 > wd) { wd = o2; wx = ax ? px - o2 : px; wy = ax ? py : py - o2; } }
        if (wd > CLEAR + (U[i].tol || 0)) { c += wd * W[i * n + i]; if (det) det.push([i, wd, wx - (pt ? pt.dx : 0), wy - (pt ? pt.dy : 0), 1]); }
      }
      if (c >= cap) return c;
      const near = !LEGACY && IX && IX.U === U ? ixNear(x + bb.minX, y + bb.minY, x + bb.maxX, y + bb.maxY) : null, nn = near ? near.length : n;
      for (let jj = 0; jj < nn; jj++) {
        const j = near ? near[jj] : jj;
        if (j === i) continue;
        const u = U[j], Pj = partsOf(u), b = Pj ? Pj.bb : u.B.bb;
        if (x + bb.minX >= u.x + b.maxX + GAP || x + bb.maxX + GAP <= u.x + b.minX || y + bb.minY >= u.y + b.maxY + GAP || y + bb.maxY + GAP <= u.y + b.minY) continue;
        let q, qx, qy, side;
        if (!Pi && !Pj) {
          q = (LEGACY ? depth(flat(pairNfp(u.B, B)), x - u.x, y - u.y) : pairDepth(u.B, B, x - u.x, y - u.y)) + GAP; qx = NX + u.x; qy = NY + u.y;
        } else {
          q = -Infinity;
          const A = Pi || [{ B, dx: 0, dy: 0 }], Z = Pj || [{ B: u.B, dx: 0, dy: 0 }];
          for (const pi of A) {
            const ib = pi.B.bb;
            for (const pj of Z) {
              const jb = pj.B.bb, ox = (x + pi.dx) - (u.x + pj.dx), oy = (y + pi.dy) - (u.y + pj.dy);
              if (ox + ib.minX >= jb.maxX + GAP || ox + ib.maxX + GAP <= jb.minX || oy + ib.minY >= jb.maxY + GAP || oy + ib.maxY + GAP <= jb.minY) continue;
              const v = (LEGACY ? depth(flat(pairNfp(pj.B, pi.B)), ox, oy) : pairDepth(pj.B, pi.B, ox, oy)) + GAP;
              if (v > q) { q = v; qx = NX + u.x + pj.dx - pi.dx; qy = NY + u.y + pj.dy - pi.dy; }
            }
          }
          if (q === -Infinity) continue;
        }
        if (q > CLEAR) { c += (q + 300) * W[i * n + j]; if (det) det.push([j, q, qx, qy, q > GAP ? 1 : -1]); if (c >= cap) return c; }
      }
      return c;
    }

    // push a unit out of its worst overlaps, then a pattern search of shrinking steps; returns [cost, x, y]
    function refine(U, i, B, x, y, L, W, c) {
      for (let k = 0; k < 6 && c > 0; k++) {
        const D = [];
        cost(U, i, B, x, y, L, W, Infinity, D);
        if (!D.length) return [0, x, y];
        let hit = false;
        D.sort((a, b) => b[1] - a[1]);
        for (const e of D.slice(0, 3)) {
          const l = Math.hypot(e[2] - x, e[3] - y) || 1, g = (GAP + 1) * e[4];
          const X = Math.round(e[2] + (e[2] - x) / l * g), Y = Math.round(e[3] + (e[3] - y) / l * g), q = cost(U, i, B, X, Y, L, W, c);
          if (q < c) { c = q; x = X; y = Y; hit = true; break; }
        }
        if (!hit) break;
      }
      for (let s = 8000; s >= 4 && c > 0;) {
        let hit = false;
        const a = rnd() * Math.PI / 2;
        for (let k = 0; k < 4; k++) {
          const X = Math.round(x + s * Math.cos(a + k * Math.PI / 2)), Y = Math.round(y + s * Math.sin(a + k * Math.PI / 2)), q = cost(U, i, B, X, Y, L, W, c);
          if (q < c) { c = q; x = X; y = Y; hit = true; break; }
        }
        s = hit ? s * 1.2 : s * 0.45;
      }
      return [c, x, y];
    }

    // the empty room inside the holes of the other units (sepHoles): [{cx, cy, w, h}] in microns of the sheet
    function holesOf(U, i) {
      const out = [];
      for (let j = 0; j < U.length; j++) {
        if (j === i) continue;
        const u = U[j];
        for (const p of partsOf(u) || [{ B: u.B, dx: 0, dy: 0 }]) {
          const rs = p.B.rings;
          for (let h = 1; h < rs.length; h++) { const r = ringBox(rs[h]); out.push({ cx: u.x + p.dx + (r.minX + r.maxX) / 2, cy: u.y + p.dy + (r.minY + r.maxY) / 2, w: r.maxX - r.minX, h: r.maxY - r.minY }); }
        }
      }
      return out;
    }

    // setNear(r): units keep their angle and only go to the cheapest place within r microns of where they are (0: only pushed out of their overlaps)
    let near = null;
    function nudge(U, i, L, W) {
      const u = U[i], c0 = cost(U, i, u.B, u.x, u.y, L, W, Infinity);
      if (c0 === 0) return false;
      let best = refine(U, i, u.B, u.x, u.y, L, W, c0);
      for (let k = 0; near > 0 && k < 6 && best[0] > 0; k++) {
        const x = Math.round(u.x + (rnd() - 0.5) * 2 * near), y = Math.round(u.y + (rnd() - 0.5) * 2 * near), q = cost(U, i, u.B, x, y, L, W, Infinity);
        if (!isFinite(q)) continue;
        const r = refine(U, i, u.B, x, y, L, W, q);
        if (r[0] < best[0]) best = r;
      }
      if (!(best[0] < c0)) return false;
      const ix = IX && IX.U === U;
      if (ix) ixDrop(i);
      u.x = best[1]; u.y = best[2];
      if (ix) ixPut(i);
      return true;
    }

    // move unit i to its cheapest place: random places (any angle for a single part), the best few refined
    function move(U, i, L, W) {
      if (U[i].pin) return false; // (js/shove.js: the part put down by hand; the others make room for it)
      if (near !== null) return nudge(U, i, L, W);
      const u = U[i], list = u.list || anglesOf(u.t);
      let best = [cost(U, i, u.B, u.x, u.y, L, W, Infinity), u.x, u.y, u.B];
      if (best[0] === 0) return false;
      const c0 = best[0], cand = [best.slice()], hi = Math.min(L, ax ? S.maxY : S.maxX), holes = F.holes ? holesOf(U, i) : null;
      for (let k = 0; k < 50; k++) {
        const local = k % 3 === 0, B = local || !list.length ? u.B : list[R(list.length)], pb = u.kids.length ? (partsFor(u, B) || { bb: B.bb }).bb : B.bb;
        let x, y, spot = null;
        if (holes && holes.length && !local && k % 4 === 1) { const h = holes[R(holes.length)]; if (h.w > pb.maxX - pb.minX && h.h > pb.maxY - pb.minY) spot = h; } // (a try in the room of a hole)
        if (spot) { x = Math.round(spot.cx - (pb.minX + pb.maxX) / 2); y = Math.round(spot.cy - (pb.minY + pb.maxY) / 2); }
        else if (local) { x = Math.round(u.x + (rnd() - 0.5) * 60000); y = Math.round(u.y + (rnd() - 0.5) * 60000); }
        else {
          const along = lo + rnd() * Math.max(0, hi - lo - ((ax ? pb.maxY - pb.minY : pb.maxX - pb.minX))), across = (ax ? S.minX : S.minY) + rnd() * Math.max(0, (ax ? S.maxX - S.minX - (pb.maxX - pb.minX) : S.maxY - S.minY - (pb.maxY - pb.minY)));
          x = Math.round(ax ? across - pb.minX : along - pb.minX);
          y = Math.round(ax ? along - pb.minY : across - pb.minY);
        }
        cand.sort((a, b) => a[0] - b[0]);
        const cap = cand.length < 4 ? Infinity : cand[3][0], q = cost(U, i, B, x, y, L, W, cap);
        if (q < cap) cand.push([q, x, y, B]);
        if (cand.length > 6) { cand.sort((a, b) => a[0] - b[0]); cand.length = 5; }
        if (q === 0) { best = [0, x, y, B]; break; }
      }
      if (best[0] > 0) {
        cand.sort((a, b) => a[0] - b[0]);
        for (const q of cand.slice(0, 4)) {
          const r = refine(U, i, q[3], q[1], q[2], L, W, q[0]);
          if (r[0] < best[0]) best = [r[0], r[1], r[2], q[3]];
          if (best[0] === 0) break;
        }
      }
      // sepFine: a part that turns freely also tries a few small turns about its centre
      if (best[0] > 0 && F.fine && !u.kids.length && isFree(u.t) && rnd() < 0.5) {
        for (let n = 0; n < 3 && best[0] > 0; n++) {
          const B0 = best[3], B2 = core.prepAt(u.t, B0.angle + FINE_TURNS[R(FINE_TURNS.length)], !!B0.flip);
          if (B2 === B0) continue;
          const X = Math.round(best[1] + (B0.bb.minX + B0.bb.maxX) / 2 - (B2.bb.minX + B2.bb.maxX) / 2), Y = Math.round(best[2] + (B0.bb.minY + B0.bb.maxY) / 2 - (B2.bb.minY + B2.bb.maxY) / 2);
          const q = cost(U, i, B2, X, Y, L, W, Infinity);
          if (!isFinite(q)) continue;
          const r = refine(U, i, B2, X, Y, L, W, q);
          if (r[0] < best[0]) best = [r[0], r[1], r[2], B2];
        }
      }
      if (best[0] < c0) { const ix = IX && IX.U === U; if (ix) ixDrop(i); u.x = best[1]; u.y = best[2]; u.B = best[3]; if (ix) ixPut(i); return true; }
      return false;
    }

    /* Move the overlapping units until nothing overlaps (true) or the time is up / no progress for `patience` rounds (false).
     * L: the target length along the axis (Infinity: only the sheet counts). U is changed in place. */
    function separate(U, L, until, patience, st) {
      // st (optional): {weights: [[idA, idB, w]] to start from} in, {total, poses, weights} out: the poses with the least total overlap seen and the
      // pair weights above 1 at the end (an unfinished attempt another try can go on from)
      const n = U.length, W = new Float64Array(n * n).fill(1);
      let lowest = Infinity, still = 0;
      if (st) {
        st.total = Infinity; st.poses = null;
        if (st.weights) { const ix = new Map(U.map((u, i) => [u.id, i])); for (const [a, b, w] of st.weights) { const i = ix.get(a), j = ix.get(b); if (i !== undefined && j !== undefined) { W[i * n + j] = w; W[j * n + i] = w; } } }
      }
      const keep = () => { if (st) { const wl = []; for (let i = 0; i < n; i++) for (let j = i; j < n; j++) if (W[i * n + j] > 1.01) wl.push([U[i].id, U[j].id, Math.round(W[i * n + j] * 1000) / 1000]); wl.sort((x, y) => y[2] - x[2]); st.weights = wl.slice(0, 200); } };
      if (!LEGACY) ixBuild(U);
      try { return run(); } finally { IX = null; }
      function run() {
      let flags = null; // units that overlap something (kept from the pass at the end of each round; nothing moves in between)
      while (now() < until) {
        const bad = [];
        if (flags && !LEGACY) { for (let i = 0; i < n; i++) if (flags[i]) bad.push(i); }
        else for (let i = 0; i < n; i++) if (cost(U, i, U[i].B, U[i].x, U[i].y, L, W, 1e-9) > 0) bad.push(i);
        if (!bad.length) return true;
        for (let k = bad.length - 1; k > 0; k--) { const j = R(k + 1); const t = bad[k]; bad[k] = bad[j]; bad[j] = t; }
        for (const i of bad) { if (now() >= until) return false; move(U, i, L, W); }
        // the overlaps that are left, and the weights: the pairs that stay stuck get dearer
        let total = 0, worst = 0;
        const pairs = [];
        flags = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          const D = [];
          cost(U, i, U[i].B, U[i].x, U[i].y, L, W, Infinity, D);
          if (D.length) flags[i] = 1;
          for (const e of D) if (e[0] === i || e[0] > i) { pairs.push([i, e[0], e[1]]); total += e[1]; if (e[1] > worst) worst = e[1]; }
        }
        if (!pairs.length) return true;
        if (st && total < st.total) { st.total = total; st.poses = U.map((u) => ({ id: u.id, angle: u.B.angle, flip: !!u.B.flip, x: u.x, y: u.y })); }
        for (let k = 0; k < n * n; k++) W[k] = Math.max(1, W[k] * 0.95);
        for (const [a, b, d] of pairs) { const f = (1.2 + 0.8 * d / worst) / 0.95; W[a * n + b] *= f; if (a !== b) W[b * n + a] *= f; }
        if (total < lowest * 0.98) { lowest = total; still = 0; } else if (++still > patience) { keep(); return false; }
      }
      keep();
      return false;
      }
    }
    if (PF) { depth = PF.fn('sep.depth', depth); depthG = PF.fn('sep.depth', depthG); cost = PF.fn('sep.search.cost', cost); refine = PF.fn('sep.refine', refine); move = PF.fn('sep.move', move); separate = PF.fn('sep.separate()', separate); }
    return { separate, cost, depth, depthG, flat, nearest: () => [NX, NY], anglesOf, ext, lo, S, partsOf, partsFor, isFree, setL2: (v) => { lim2 = v; }, refine: (...a) => refine(...a), setNear: (v) => { near = v; } };
  }

  // ---------- units of a task ----------
  const copyUnits = (U) => U.map((u) => Object.assign({}, u));
  const centre = (u) => [u.x + (u.B.bb.minX + u.B.bb.maxX) / 2, u.y + (u.B.bb.minY + u.B.bb.maxY) / 2];
  function axisOf(cfg, S) {
    if (cfg.placement === 'gravity-y') return 1;
    if (cfg.placement === 'box') return S.maxY - S.minY > S.maxX - S.minX ? 1 : 0;
    return 0;
  }
  const mod180 = (a) => ((a % 180) + 180) % 180;
  function grainOk(job, t, si, angle, flip) {
    const g = (v) => (v === null || v === undefined || v === '' || !isFinite(+v) ? null : +v);
    const gp = g(job.types[t].orient && job.types[t].orient.grain), gs = g(job.sheets[si].grain);
    if (gp === null || gs === null) return true;
    const d = mod180(angle + (flip ? -gp : +gp) - gs);
    return Math.min(d, 180 - d) <= 0.5;
  }

  /* The units of sheet k of the layout, and the extras of the task. Returns {si, units, extras} or {error}. A unit: {id, t, B, x, y,
   * ids, kids: [{id, t, angle, flip, dx, dy, rel, set?}]} (kids: what lies in its holes: pose at the start, and rel, the pose relative to the host, as the
   * bridge keeps it; a unit with kids turns as one piece, see hostList; with sepSets (F.sets) the parts of a set of the engine are the kids of
   * the set's first part, marked set: they are no contents of holes, set: true on the unit). An extra from the unplaced parts
   * has no place yet (B null). */
  const inv = (M) => { const det = M[0] * M[3] - M[2] * M[1], a = M[3] / det, b = -M[1] / det, c = -M[2] / det, d = M[0] / det; return [a, b, c, d, -(a * M[4] + c * M[5]), -(b * M[4] + d * M[5])]; };
  function unitsOf(core, job, layout, k, task, F) {
    const sh = layout.sheets[k], si = sh.si, U = SB.layoutUnits(job, layout);
    const at = new Map(), roots = SB.rootsOf(job, layout);
    for (const s of layout.sheets) for (const p of s.placements) at.set(p.id, p);
    const make = (u) => {
      const h = at.get(u.id);
      if (!h) return { id: u.id, t: u.t, B: null, x: 0, y: 0, ids: [u.id], kids: [] };
      const rel = new Map(((roots.get(u.id) || {}).members || []).map((m) => [m.id, m.rel]));
      const kids = u.ids.slice(1).map((id) => { const q = at.get(id); return { id, t: q.t, angle: q.angle, flip: !!q.flip, dx: q.xi - h.xi, dy: q.yi - h.yi, rel: rel.get(id), oris: core.oris[q.t] }; });
      if (kids.some((q) => !q.rel)) return { id: u.id, t: u.t, B: core.prepOf(h), x: h.xi, y: h.yi, ids: u.ids, kids, noTurn: true };
      return { id: u.id, t: u.t, B: core.prepOf(h), x: h.xi, y: h.yi, ids: u.ids, kids };
    };
    let units = U.sheets[k].map(make);
    const by = new Map();
    for (const l of U.sheets) for (const u of l) by.set(u.id, u);
    for (const u of U.unplaced) by.set(u.id, u);
    // sepSets: the parts of a set (all of it on this sheet, none with parts in its holes) become one unit
    if (F && F.sets && task.kind !== 'swap') {
      const poseOf = (p) => SB.poseOf(p.angle || 0, !!p.flip, p.xi / 1000, p.yi / 1000), groups = new Map();
      for (const u of units) { const p = at.get(u.id); if (p && typeof p.gs === 'string' && !u.kids.length) { const key = p.g + '|' + p.gs; let G = groups.get(key); if (!G) groups.set(key, (G = [])); G.push({ u, p }); } }
      const gone = new Set();
      for (const G of groups.values()) {
        let n = 0;
        try { n = JSON.parse(G[0].p.gs.slice(G[0].p.gs.indexOf('['))).length; } catch (e) { n = 0; }
        if (n < 2 || G.length !== n) continue;
        const m = new Array(n).fill(null);
        let ok = true;
        for (const e of G) { if (!(e.p.gi >= 0 && e.p.gi < n) || m[e.p.gi]) { ok = false; break; } m[e.p.gi] = e; }
        if (!ok || m.some((e) => !e)) continue;
        const h = m[0], Hi = inv(poseOf(h.p));
        h.u.kids = m.slice(1).map((e) => ({ id: e.u.id, t: e.u.t, angle: e.p.angle, flip: !!e.p.flip, dx: e.p.xi - h.p.xi, dy: e.p.yi - h.p.yi, rel: SB.mul(Hi, poseOf(e.p)).map((v) => Math.round(v * 1e9) / 1e9), oris: core.oris[e.u.t], set: true }));
        h.u.ids = m.map((e) => e.u.id); h.u.set = true;
        for (const e of m.slice(1)) gone.add(e.u);
      }
      units = units.filter((u) => !gone.has(u));
    }
    const extras = [];
    for (const id of task.extras || []) {
      const u = by.get(id);
      if (!u) return { error: 'extra unit ' + id + ' is gone' };
      extras.push(make(u));
    }
    return { si, units, extras };
  }

  /* The angles a unit with parts in its holes (or a set) may take (the host's own outlines of the list on this sheet, as the bridge does in toInput): every
   * part inside must keep an allowed orientation after the turn (grain of this sheet, its orientation list, any angle for a part that turns
   * freely), else only the angle it has now (when that is valid here). Units without parts: null (any angle, see anglesOf). */
  function hostList(core, job, si, u, base, own) {
    if (!u.kids.length) return null;
    const cfg = core.cfg, symOpts = GAh.symmetryOpts(cfg);
    const memberOk = (B) => u.kids.every((m) => {
      if (!m.rel) return false;
      const d = SB.decompose(SB.mul(SB.poseOf(B.angle, !!B.flip, 0, 0), m.rel)), ty = job.types[m.t];
      if (!grainOk(job, m.t, si, d.angle, d.flip)) return false;
      if (GAh.orientAllowed(core.oris[m.t], ty.rings, ty.orient, symOpts, d.angle, d.flip)) return true;
      return (cfg.sets !== false || u.set) && GAh.freeTurn(ty.orient) && (!d.flip || !!(ty.orient && ty.orient.flip)); // (a part that turns freely may sit at any angle in a hole)
    });
    const list = u.noTurn ? [] : base.filter(memberOk);
    // the present angle stays possible (a unit that is on this sheet already is valid as it is; an extra must be allowed here)
    if (u.B && !list.includes(u.B) && (own || (grainOk(job, u.t, si, u.B.angle, !!u.B.flip) && u.kids.every((m) => grainOk(job, m.t, si, m.angle, m.flip)) && core.ifp(si, u.B).length))) list.push(u.B);
    return list;
  }

  /* The placements of the units for NestCore.adoptSheet. A unit with parts inside: the parts follow the host rigidly. At the host's angle of
   * the start they keep their whole-micron offsets; at another angle their pose is the host's final pose times the relative pose (never a sum
   * of steps), the angle taken from the list where it matches, the place in whole microns. The parts of a set are no members of a hole. */
  function placementsOf(U) {
    const out = [];
    for (const u of U) {
      out.push({ id: u.id, t: u.t, angle: u.B.angle, flip: !!u.B.flip, x: u.x, y: u.y, member: false });
      const same = !u.B0 || (u.B0 === u.B);
      const Mh = same ? null : SB.poseOf(u.B.angle, !!u.B.flip, u.x / 1000, u.y / 1000);
      for (const q of u.kids) {
        if (same) { out.push({ id: q.id, t: q.t, angle: q.angle, flip: q.flip, x: u.x + q.dx, y: u.y + q.dy, member: !q.set }); continue; }
        const Mm = SB.mul(Mh, q.rel), d = SB.decompose(Mm);
        let angle = d.angle;
        for (const o of q.oris) if (!!o.flip === d.flip && SB.angDiff(o.angle, angle) < 0.011) { angle = o.angle; break; }
        angle = Math.round(angle * 1e9) / 1e9;
        out.push({ id: q.id, t: q.t, angle: angle >= 360 ? 0 : angle, flip: d.flip, x: Math.round(Mm[4] * 1000), y: Math.round(Mm[5] * 1000), member: !q.set });
      }
    }
    return out;
  }

  const outerArea = (B) => { // area of the outer outline of a prepared part (microns squared), kept on the part
    if (B._oa === undefined) { let s = 0; const r = B.rings[0]; for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; s += a.X * b.Y - b.X * a.Y; } B._oa = Math.abs(s / 2); }
    return B._oa;
  };
  const inRingXY = (r, x, y) => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i].Y > y) !== (r[j].Y > y) && x < (r[j].X - r[i].X) * (y - r[i].Y) / (r[j].Y - r[i].Y) + r[i].X) c = !c;
    return c;
  };
  /* The largest free gap of the sheet before the end of the layout along the axis: a coarse grid of the sheet, a cell is taken when its middle is
   * inside the outline of a part (the holes count as taken), the free cell farthest from every taken one wins. {x, y} in microns, or null. */
  function gapOf(V, sp, axis, limit) {
    const S = sp.S, G = 28, cw = (S.maxX - S.minX) / G, ch = (S.maxY - S.minY) / G;
    if (!(cw > 0 && ch > 0)) return null;
    const occ = new Uint8Array(G * G), cl = (v, n) => Math.max(0, Math.min(n - 1, v));
    for (const u of V) {
      for (const p of sp.partsOf(u) || [{ B: u.B, dx: 0, dy: 0 }]) {
        const bb = p.B.bb, ox = u.x + p.dx, oy = u.y + p.dy, r = p.B.rings[0];
        const i0 = cl(Math.floor((ox + bb.minX - S.minX) / cw), G), i1 = cl(Math.floor((ox + bb.maxX - S.minX) / cw), G), j0 = cl(Math.floor((oy + bb.minY - S.minY) / ch), G), j1 = cl(Math.floor((oy + bb.maxY - S.minY) / ch), G);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (inRingXY(r, S.minX + (i + 0.5) * cw - ox, S.minY + (j + 0.5) * ch - oy)) occ[j * G + i] = 1;
      }
    }
    const taken = [];
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) if (occ[j * G + i]) taken.push([i, j]);
    let best = null;
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      if (occ[j * G + i] || (axis ? S.minY + (j + 0.5) * ch : S.minX + (i + 0.5) * cw) > limit) continue;
      let m = Infinity;
      for (const [a, b] of taken) { const d = (a - i) * (a - i) + (b - j) * (b - j); if (d < m) m = d; }
      if (!best || m > best.d) best = { d: m, x: S.minX + (i + 0.5) * cw, y: S.minY + (j + 0.5) * ch };
    }
    return best && best.d > 1 ? best : null;
  }

  // Rebuild two or three underfilled sheets together with the last one.
  // The original layout stays intact until the whole replacement passes
  // the engine's ownership, orientation, clearance and fitness checks.
  function repack(core, job, msg, post, now, end, info) {
    const { layout, task, sheetQueue } = msg, rnd = rng(msg.seed);
    const chainEnd = now() + task.ms / 3;
    for (const moves of task.chains || []) {
      if (now() >= chainEnd) break;
      info.tried++;
      const candidate = core.transferChain(layout, moves, sheetQueue, Date.now() + Math.max(0, Math.min(chainEnd,end)-now()));
      if (!candidate) continue;
      candidate.by = 'separate';
      info.ok = true; info.adopted++;
      post({ type: 'improve', job: msg.job, result: candidate });
      return;
    }
    const selected = new Set(task.indices);
    const sheets = task.indices.map(k => layout.sheets[k]);
    const queue = sheets.slice(0, -1).map(s => s.si);
    const tail = sheets[sheets.length - 1];
    const area = p => job.types[p.t].area;
    const total = ps => ps.reduce((a, p) => a + area(p), 0);
    const pool = sheets.flatMap(s => s.placements);
    const fixed = layout.sheets.filter((_, k) => !selected.has(k));
    const raw = s => ({ si: s.si, placements: s.placements.map(p => ({
      id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi
    })) });
    let order = pool.slice().sort((a, b) => area(b) - area(a));
    let best = layout.fitness, residual = total(tail.placements), leaders = order;
    for (let i = 0; i < 32 && now() < end; i++) {
      if (i === 1) order = pool.slice();
      if (i >= 2) {
        order = leaders.slice();
        const from = Math.floor(rnd() * order.length);
        const [p] = order.splice(from, 1);
        order.splice(Math.floor(rnd() * (from + 1)), 0, { ...p, r: Math.floor(rnd() * core.nOri[p.t]) });
      }
      const genes = order.map(p => ({ id: p.id, t: p.t, r: p.r >= 0 ? p.r : 0 }));
      const result = core.evaluate(genes, queue, null, false, undefined, i % 4 === 3);
      info.tried++;
      const missed = new Set(result.unplaced);
      const left = order.filter(p => missed.has(p.id)), waste = total(left);
      if (waste <= residual) {
        leaders = order.filter(p => !missed.has(p.id));
        // Move the stranded group ahead of a random suffix next time.
        leaders.splice(Math.floor(rnd() * (leaders.length + 1)), 0, ...left);
      }
      if (missed.size && (waste >= residual || missed.size >= tail.placements.length)) continue;
      const rebuilt = result.sheets.slice();
      if (missed.size) {
        const rest = core.evaluate(genes.filter(p => missed.has(p.id)), [tail.si]);
        if (rest.unplaced.length) continue;
        rebuilt.push(...rest.sheets);
      }
      const candidate = core.adoptLayout(fixed.concat(rebuilt).map(raw), [], sheetQueue,
        { maxFitness: best, prev: layout });
      if (!candidate) continue;
      candidate.by = 'separate';
      info.ok = true; info.adopted++;
      best = candidate.fitness; residual = waste;
      post({ type: 'improve', job: msg.job, result: candidate });
      if (candidate.sheets.length < layout.sheets.length) break;
    }
  }

  /* One task (see the header). Returns {kind, ok, tried, done, adopted, rejected, ms, error}: ok = a better layout was posted. */
  function run(core, job, msg, post, clock) { // msg.resume: an attempt (info.attempt of an earlier try of the same task) to go on from
    const now = clock || Date.now, t0 = now(), end = t0 + Math.max(200, msg.ms || 6000), task = msg.task, F = flagsOf(core.cfg);
    const info = { kind: task.kind, ok: false, tried: 0, done: 0, adopted: 0, rejected: {}, ms: 0, error: '' };
    const sw = { gap: [0, 0], similar: [0, 0], far: [0, 0], random: [0, 0] };
    if (F.swap || F.holes || F.sets) info.moves = { swaps: sw, extracted: 0, broken: 0 };
    let attempt = null; // the best unfinished attempt of this task: the poses with the least total overlap
    const reject = (why) => { why = String(why).replace(/[0-9.]+/g, '#'); info.rejected[why] = (info.rejected[why] || 0) + 1; };
    try {
      const layout = msg.layout, k = task.k;
      if (task.kind === 'global') {
        globalRepair(core, job, msg, post, now, end, info);
        info.ms = now() - t0;
        return info;
      }
      if (task.kind === 'repack') {
        repack(core, job, msg, post, now, end, info);
        info.ms = now() - t0;
        return info;
      }
      if (msg.merge) {
        // The destination still has to contain the same parts. Recheck
        // clearance, ownership and fitness against the current layout.
        const result = SB.mergeSheet(core, { cur: layout, merge: msg.merge, sheetQueue: msg.sheetQueue });
        if (result) {
          result.by = 'separate';
          info.ok = true; info.adopted++;
          post({ type: 'improve', job: msg.job, result });
        }
        return info;
      }
      if (!layout || !layout.sheets[k]) { info.error = 'no such sheet'; return info; }
      const T = unitsOf(core, job, layout, k, task, F);
      if (T.error) { info.error = T.error; return info; }
      const si = T.si, rnd = rng(msg.seed), SS = core.prepSheet(si).bb, ax = axisOf(core.cfg, SS);
      const boxMode = F.goal && core.cfg.placement === 'box'; // sepGoal: the box is shrunk along x and y in turn
      const seps = boxMode ? [search(core, si, 0, rnd, now, F, job), search(core, si, 1, rnd, now, F, job)] : [search(core, si, ax, rnd, now, F, job)];
      const sep = seps[0];
      for (const u of T.units.concat(T.extras)) {
        u.B0 = u.B; // (the angle at the start: kids keep their offsets there)
        u.own = T.units.includes(u);
        u.list = hostList(core, job, si, u, sep.anglesOf(u.t), u.own);
        if (u.list && !u.list.length) { info.error = 'extra unit ' + u.id + ' does not fit this sheet'; return info; }
      }
      let best = msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness;
      // a result goes through the engine's own check; it is posted when it is better than the best so far
      const anyAngle = F.fine || F.sets; // (parts that turn freely may stand at any angle: fine turns, sets)
      const adopt0 = (V, fitnessOnly) => {
        const res = core.adoptSheet(layout, k, placementsOf(V), msg.sheetQueue, { prev: layout, maxFitness: fitnessOnly ? best : undefined, out: task.kind === 'swap' ? task.outs : undefined, anyAngle });
        if (!res) { reject(core.adoptWhy()); return null; }
        if (res.fitness < best - 1e-9) {
          best = res.fitness; res.by = 'separate'; info.adopted++; info.ok = true;
          const update = { type: 'improve', job: msg.job, result: res };
          if (task.quick) update.merge = { k, si, ids: layout.sheets[k].placements.map(p => p.id), placements: placementsOf(V) };
          post(update);
        }
        return res;
      };
      const adopt = PF ? PF.fn('sep.adopt (adoptSheet + post)', adopt0) : adopt0;
      const extentOf = (V, a) => {
        let m = -Infinity;
        for (const u of V) {
          const P = sep.partsOf(u);
          if (P) { for (const p of P) if (!p.hole) m = Math.max(m, a ? u.y + p.dy + p.B.bb.maxY : u.x + p.dx + p.B.bb.maxX); }
          else m = Math.max(m, a ? u.y + u.B.bb.maxY : u.x + u.B.bb.maxX);
        }
        return m;
      };
      if (task.kind === 'swap') { // the single parts that leave go: they are not units of this sheet any more (the engine places them elsewhere)
        const gone = new Set(task.outs || []);
        T.units = T.units.filter((u) => !gone.has(u.id));
        if (T.units.length + (task.outs || []).length !== layout.sheets[k].placements.filter((p) => !p.member).length) { info.error = 'a part that should leave is not a unit of this sheet'; return info; }
      }
      if (T.units.length + T.extras.length < 2) { info.error = 'fewer than 2 units'; return info; }
      // an unfinished attempt of an earlier try (msg.resume): poses by unit id, back onto the units when every angle is still there
      const byId = (V) => new Map(V.map((u) => [u.id, u]));
      const applyPoses = (V, poses) => {
        const m = byId(V);
        if (poses.length !== V.length || !poses.every((q) => m.has(q.id))) return false;
        const set = [];
        for (const q of poses) {
          const u = m.get(q.id), cands = [u.B0].concat(u.list || sep.anglesOf(u.t));
          const B = cands.find((c) => c && !!c.flip === q.flip && SB.angDiff(c.angle, q.angle) < 1e-6);
          if (!B) return false;
          set.push([u, B, q]);
        }
        for (const [u, B, q] of set) { u.B = B; u.x = q.x; u.y = q.y; }
        return true;
      };
      const note = (st, target) => { if (st.poses && (!attempt || st.total < attempt.total)) attempt = { total: st.total, target: target === Infinity ? null : target, poses: st.poses, weights: st.weights || [] }; };
      let resume = msg.resume && msg.resume.poses ? msg.resume : null;
      const symOpts = GAh.symmetryOpts(core.cfg);

      // ---- sepHoles: a part inside a hole is taken out of its block and becomes a unit of its own (the block keeps the rest) ----
      const extractKid = (V) => {
        const ok = (q) => !q.set && q.rel && job.types[q.t].rings.length === 1;
        const hosts = [];
        V.forEach((u, i) => { if (u.kids.some(ok)) hosts.push(i); });
        if (!hosts.length) return false;
        const hi = hosts[Math.floor(rnd() * hosts.length)], h = V[hi], cands = h.kids.filter(ok), q = cands[Math.floor(rnd() * cands.length)];
        const p = kidPoseAt(h, q, h.B), ty = job.types[q.t];
        if (!grainOk(job, q.t, si, p.angle, p.flip)) return false;
        if (!GAh.orientAllowed(core.oris[q.t], ty.rings, ty.orient, symOpts, p.angle, p.flip) && !(anyAngle && GAh.freeTurn(ty.orient) && (!p.flip || !!(ty.orient && ty.orient.flip)))) return false;
        const kids = h.kids.filter((z) => z !== q), host = Object.assign({}, h, { kids, ids: h.ids.filter((id) => id !== q.id), noTurn: kids.some((z) => !z.rel), _pK: null, _pm: null });
        host.list = hostList(core, job, si, host, sep.anglesOf(host.t), h.own);
        if (host.list && !host.list.length) return false;
        const B = core.prepAt(q.t, p.angle, p.flip), kid = { id: q.id, t: q.t, B, B0: B, x: h.x + p.dx, y: h.y + p.dy, ids: [q.id], kids: [], own: h.own };
        V[hi] = host; V.push(kid);
        return true;
      };
      // ---- sepSets: a set is broken up: its parts move alone (their tags are lost unless they stay where they are) ----
      const breakSet = (V) => {
        const idx = [];
        V.forEach((u, i) => { if (u.set) idx.push(i); });
        if (!idx.length) return false;
        const hi = idx[Math.floor(rnd() * idx.length)], h = V[hi], out = [Object.assign({}, h, { kids: [], ids: [h.id], set: false, noTurn: false, list: null, _pK: null, _pm: null })];
        for (const q of h.kids) { const p = kidPoseAt(h, q, h.B), B = core.prepAt(q.t, p.angle, p.flip); out.push({ id: q.id, t: q.t, B, B0: B, x: h.x + p.dx, y: h.y + p.dy, ids: [q.id], kids: [], own: h.own }); }
        V.splice(hi, 1, ...out);
        return true;
      };
      // ---- sepSmartSwap: what to change after a failed try; returns the name of the kind used ----
      const swapRandom = (V) => {
        const a = V[Math.floor(rnd() * V.length)], b = V[Math.floor(rnd() * V.length)];
        if (a !== b) { const ca = centre(a), cb = centre(b); a.x = Math.round(a.x + cb[0] - ca[0]); a.y = Math.round(a.y + cb[1] - ca[1]); b.x = Math.round(b.x + ca[0] - cb[0]); b.y = Math.round(b.y + ca[1] - cb[1]); }
      };
      const nearest = (V, p, skip) => { let m = null, d = Infinity; for (const u of V) { if (u === skip) continue; const c = centre(u), e = (c[0] - p[0]) * (c[0] - p[0]) + (c[1] - p[1]) * (c[1] - p[1]); if (e < d) { d = e; m = u; } } return m; };
      const swapSmart = (V, s, axis, hot) => {
        const r = rnd();
        let kind = r < 0.3 ? 'gap' : r < 0.55 ? 'similar' : r < 0.8 ? 'far' : 'random';
        const g = kind === 'gap' || kind === 'far' ? gapOf(V, s, axis, extentOf(V, axis)) : null;
        if ((kind === 'gap' || kind === 'far') && !g) kind = 'random';
        const swap2 = (a, b) => { const ca = centre(a), cb = centre(b); a.x = Math.round(a.x + cb[0] - ca[0]); a.y = Math.round(a.y + cb[1] - ca[1]); b.x = Math.round(b.x + ca[0] - cb[0]); b.y = Math.round(b.y + ca[1] - cb[1]); };
        if (kind === 'gap') { // the unit next to the largest gap and the unit in the most crowded place trade places
          const a = nearest(V, [g.x, g.y], null), b = hot ? nearest(V, hot, a) : V[Math.floor(rnd() * V.length)];
          if (a && b && a !== b) { swap2(a, b); return kind; }
          kind = 'random';
        } else if (kind === 'similar') { // two units of nearly the same outer area (within 25%)
          const a = V[Math.floor(rnd() * V.length)], A = outerArea(a.B), c = V.filter((u) => u !== a && Math.abs(outerArea(u.B) - A) <= 0.25 * A);
          if (c.length) { swap2(a, c[Math.floor(rnd() * c.length)]); return kind; }
          kind = 'random';
        } else if (kind === 'far') { // the unit at the far end moves into the free room beside it
          let a = null, m = -Infinity;
          for (const u of V) { const e = axis ? u.y + u.B.bb.maxY : u.x + u.B.bb.maxX; if (e > m) { m = e; a = u; } }
          const c = centre(a);
          if (a && (axis ? g.y : g.x) < (axis ? c[1] : c[0])) { a.x = Math.round(a.x + g.x - c[0]); a.y = Math.round(a.y + g.y - c[1]); return kind; }
          kind = 'random';
        }
        swapRandom(V);
        return 'random';
      };
      // the most overlapping place of a failed try (where the units are stuck): [x, y] or null
      const hotOf = (V, s, L) => {
        const W1 = new Float64Array(V.length * V.length).fill(1);
        let d = 0, h = null;
        for (let i = 0; i < V.length; i++) { const D = []; s.cost(V, i, V[i].B, V[i].x, V[i].y, L, W1, Infinity, D); for (const e of D) if (e[1] > d && e[0] !== i) { d = e[1]; h = [e[2], e[3]]; } }
        return h;
      };

      if (task.kind === 'squeeze') {
        // a shorter and shorter target; a try that works is the new start, a try that does not makes the step smaller. With sepGoal and placement
        // 'box' the two axes take turns (the other one may not get longer) and a try only counts when the box is smaller; with sepGoal every try
        // only counts when the fitness of the engine is better than that of the layout it started from.
        let good = T.units, bad = 0, axis = ax, goodFit = isFinite(layout.fitness) ? layout.fitness : Infinity, hot = null;
        const ex = [extentOf(good, 0), extentOf(good, 1)], rr = [STEP0, STEP0];
        if (boxMode) axis = (ex[0] - SS.minX) >= (ex[1] - SS.minY) ? 0 : 1;
        while (now() < end) {
          const s = seps[boxMode ? axis : 0], L = ex[axis], target = L - Math.max(100, (L - s.lo) * rr[axis]);
          s.setL2(boxMode ? ex[1 - axis] : Infinity);
          let V = copyUnits(good), tg = target, st = { weights: null }, kind = null;
          if (resume && resume.target !== null && resume.target !== undefined && !boxMode) { // go on from an earlier attempt (once)
            const W2 = copyUnits(good);
            if (applyPoses(W2, resume.poses) && resume.target < ex[axis]) { V = W2; tg = resume.target; st.weights = resume.weights; info.resumed = true; }
            resume = null;
          } else if (bad > 0 && rnd() < 0.7) { // after a failure: two units swap places (or a smarter change, see swapSmart)
            if (F.swap) kind = swapSmart(V, s, axis, hot); else swapRandom(V);
          }
          if (F.sets && rnd() < BREAK_SET && breakSet(V)) info.moves.broken++;
          if (F.holes && bad > 0 && rnd() < 0.25 && extractKid(V)) info.moves.extracted++;
          info.tried++;
          const done = s.separate(V, tg, Math.min(end, now() + 8000), PATIENCE, st);
          let res = null;
          if (done) {
            info.done++; res = adopt(V, false);
            if (res && F.goal && !(res.fitness < goodFit - 1e-9)) { reject('not better by the engine fitness'); res = null; }
          } else { note(st, tg); hot = F.swap ? hotOf(V, s, tg) : null; }
          if (kind) { sw[kind][0]++; if (res) sw[kind][1]++; }
          if (res) { good = V; ex[0] = extentOf(V, 0); ex[1] = extentOf(V, 1); goodFit = res.fitness; bad = 0; if (boxMode) axis = 1 - axis; }
          else { bad++; rr[axis] = Math.max(0.001, rr[axis] * 0.7); if (boxMode) axis = 1 - axis; }
        }
      } else {
        // fill: the extras start at the place with the least overlap, then everything is separated; the first success ends the task
        while (now() < end && !info.ok) {
          const V = copyUnits(T.units).concat(copyUnits(T.extras));
          const placed = T.units.length, st = { weights: null };
          let resumed = false;
          if (resume) { resumed = applyPoses(V, resume.poses); if (resumed) { st.weights = resume.weights; info.resumed = true; } resume = null; }
          for (let i = resumed ? V.length : placed; i < V.length; i++) {
            const u = V[i], list = u.list || sep.anglesOf(u.t);
            if (!list.length) { info.error = 'part ' + u.id + ' has no angle on the sheet'; return info; }
            const sub = V.slice(0, i + 1), W1 = new Float64Array(sub.length * sub.length).fill(1); // (the units that have a place so far)
            let pick = null;
            for (let c = 0; c < 30; c++) {
              const B = list[Math.floor(rnd() * list.length)], bb = B.bb;
              let rx = rnd(), ry = rnd();
              if (task.quick && c < 16) {
                if (c & 1) rx = (c >> 1) & 1;
                else ry = (c >> 1) & 1;
              }
              const x = Math.round(SS.minX - bb.minX + rx * Math.max(0, SS.maxX - SS.minX - (bb.maxX - bb.minX))), y = Math.round(SS.minY - bb.minY + ry * Math.max(0, SS.maxY - SS.minY - (bb.maxY - bb.minY)));
              const q = sep.cost(sub, i, B, x, y, Infinity, W1, Infinity);
              if (!pick || q < pick[0]) pick = [q, x, y, B];
            }
            u.B = pick[3]; u.x = pick[1]; u.y = pick[2];
          }
          info.tried++;
          const done = sep.separate(V, Infinity, Math.min(end, now() + 8000), PATIENCE, st);
          if (done) { info.done++; adopt(V, true); } else note(st, Infinity);
        }
      }
    } catch (e) { info.error = String(e && e.message || e); }
    if (attempt && !info.ok) info.attempt = attempt; // (a task that did not finish hands its best attempt back)
    info.ms = now() - t0;
    return info;
  }

  // ---------- planning ----------
  const newMemory = () => ({ fails: new Map(), attempts: new Map(), ok: 0, failed: 0 });
  // a finished task: ok = it found a better layout
  // info (optional): the task's reply; its unfinished attempt is kept for the next try of the same key (a few only, the oldest go first)
  function report(memory, task, ok, info) {
    if (ok) { memory.ok++; memory.fails.delete(task.key); memory.attempts.delete(task.key); }
    else {
      if (info && info.attempt) { memory.attempts.delete(task.key); memory.attempts.set(task.key, info.attempt); while (memory.attempts.size > MAX_ATT) memory.attempts.delete(memory.attempts.keys().next().value); } memory.failed++; memory.fails.set(task.key, (memory.fails.get(task.key) || 0) + 1); }
  }
  const ringArea = (r) => { let s = 0; for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s / 2); };
  // the area of sheet si that parts can use (mm2): the sheet less the margin along its edge and the no-cut zones, roughly (adoptSheet decides)
  function usableArea(job, si) {
    const sh = job.sheets[si], m = Math.max(0, +(job.cfg && job.cfg.margin) || 0), outer = sh.rings[0];
    let a = sh.area || ringArea(outer), per = 0;
    for (let i = 0, n = outer.length; i < n; i++) per += Math.hypot(outer[(i + 1) % n][0] - outer[i][0], outer[(i + 1) % n][1] - outer[i][1]);
    a -= per * m;
    for (const z of sh.keepouts || []) if (z && z.length >= 3) a -= ringArea(z);
    return Math.max(0, a);
  }
  const byArea = (a, b) => b.area - a.area || a.id - b.id;
  const sumArea = (l) => l.reduce((s, u) => s + u.area, 0);
  const extentKey = (sh) => Math.round(sh.bb.maxX / 100) + ',' + Math.round(sh.bb.maxY / 100); // (0.1 mm: a squeeze that moved on is a new try)

  /* All tasks that make sense now, best first: [{kind, variant, k, si, extras (ids of units), key, ms, rank, free, area}].
   * Fill tasks come first (the sheets with the most free room first); with parts that found no place they come before everything, the
   * last sheet included. The squeeze of the last sheet is last. Pure: the same layout and memory give the same list.
   * opts: {skip(k, si) -> true for a sheet that is not ours to work on, running: [task]} */
  function tasks(job, layout, memory, opts) {
    opts = opts || {};
    const U = SB.layoutUnits(job, layout), n = layout.sheets.length, last = n - 1, out = [];
    const heap = U.unplaced.slice().sort(byArea), tail = n > 1 ? U.sheets[last].slice().sort(byArea) : [];
    for (let k = 0; k < n; k++) {
      const sh = layout.sheets[k], units = U.sheets[k];
      if (!units.length || (opts.skip && opts.skip(k, sh.si))) continue;
      const sig = sh.si + ':' + units.map((u) => u.id).join(',');
      const cand = (k === last ? heap : heap.concat(tail)).sort(byArea);
      const free = CAP * usableArea(job, sh.si) - sumArea(units);
      const seen = new Set();
      const add = (variant, rank, list, outs) => {
        if (!list.length || units.length + list.length > MAX_UNITS) return;
        const extras = list.map((u) => u.id).sort((a, b) => a - b), key = sig + '>' + extras.join(',') + (outs ? '~' + outs.join(',') : '');
        if (seen.has(key)) return;
        seen.add(key);
        const f = memory.fails.get(key) || 0, cool = f >= MAX_FAILS ? 20 + 5 * (f - MAX_FAILS) : 0; // (a task that failed often goes back, it is not dropped)
        const lost = list.some((u) => heap.includes(u)); // (parts without a place cost most)
        out.push({ kind: variant === 'swap' ? 'swap' : 'fill', variant, k, si: sh.si, extras, key, ms: variant === 'empty' ? SECONDS.empty : SECONDS.fill, rank: rank - (lost ? 10 : 0) + cool, free, area: sumArea(list), outs: outs || undefined });
      };
      if (cand.length) {
        if (free > 0 && k !== last && sumArea(cand) <= free) add('empty', 0, cand);   // the last sheet (and what is unplaced) in one go: that sheet is gone
        const fit = cand.filter((u) => u.area <= free);
        if (fit.length) {
          add('big', 1, [fit[0]]);
          if (opts.quick) {
            for (const u of fit.slice(1, 4)) add('probe', 4, [u]);
            if (fit.length >= 2 && fit[0].area + fit[1].area < free / 3) add('pair', 0, fit.slice(0, 2));
          }
          add('medium', 2, [fit.slice().sort((a, b) => Math.abs(a.area - free / 2) - Math.abs(b.area - free / 2) || a.id - b.id)[0]]);
          const small = []; let a = 0;
          for (const u of fit.slice().reverse()) { if (a + u.area > free || small.length >= SMALL) break; small.push(u); a += u.area; }
          add('small', 3, small);
        }
        // swap: a bigger unit (of the last sheet, or unplaced) that does not fit goes in, one or two smaller single parts of this sheet go out;
        // only when the net area on this sheet rises (the engine places the parts that leave)
        if (k !== last || heap.length) {
          const singles = units.filter((u) => u.ids.length === 1).sort(byArea);
          let made = 0;
          for (const c of cand) {
            if (made >= 2) break;
            if (c.area <= free) continue; // (it fits: a fill does it)
            if (n < 2 || (!heap.includes(c) && tail.length < 2)) continue; // (the parts that leave need another sheet that stays: the engine does not open one)
            const need = c.area - free; let pick = null;
            for (let i = 0; i < singles.length; i++) {
              const a = singles[i].area;
              if (a >= c.area) break;
              if (a >= need && (!pick || a < pick.a)) pick = { a, list: [singles[i]] };
              for (let j = i + 1; j < singles.length; j++) { const b = a + singles[j].area; if (b >= c.area) break; if (b >= need && (!pick || b < pick.a)) pick = { a: b, list: [singles[i], singles[j]] }; }
            }
            if (pick) { add('swap', 4, [c], pick.list.map((u) => u.id).sort((x, y) => x - y)); made++; }
          }
        }
      }
      if (k === last && units.length >= 2) {
        const key = sig + '|sq@' + extentKey(sh);
        if ((memory.fails.get(key) || 0) < MAX_FAILS) out.push({ kind: 'squeeze', variant: 'squeeze', k, si: sh.si, extras: [], key, ms: SECONDS.squeeze, rank: 9, free, area: 0 });
      }
    }
    out.sort((a, b) => a.rank - b.rank || b.free - a.free || b.area - a.area || a.k - b.k);
    return out;
  }
  // Sample occupied material once per incumbent. The summed-area table
  // makes testing a rectangular footprint constant time at each origin.
  const gapCache = new WeakMap();
  function gapMaps(job, layout) {
    if (gapCache.has(layout)) return gapCache.get(layout);
    // Keep the scheduling thread responsive on very large batches.
    if (layout.sheets.length > 32 || job.instances.length > 512) return null;
    const si = layout.sheets[0].si, box = SB.plainRect(job, si);
    if (!box || !layout.sheets.every(s => s.si === si)) return null;
    const margin = job.cfg.margin || 0, width = box.x1 - box.x0 - 2 * margin, height = box.y1 - box.y0 - 2 * margin;
    const step = Math.max(width, height) / 48, nx = Math.ceil(width / step), ny = Math.ceil(height / step);
    const dx = width / nx, dy = height / ny, stride = nx + 1;
    // Scan the occupied spans of a rotated outline, including open notches.
    // These are estimates for ordering tasks. Exact placement still runs in
    // the worker and checks spacing and the original outlines before adoption.
    const masks = new Map();
    function spans(p, angle, placed) {
      const t = job.types[p.t], [a,b,c,d] = SB.poseOf(angle, p.flip, 0, 0);
      const rings = (job.cfg.partInPart && !t.noFill ? t.rings : t.rings.slice(0,1))
        .map(r => r.map(([u,v]) => [a*u+c*v, b*u+d*v]));
      let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity;
      for (const [x,y] of rings[0]) {
        x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y);
      }
      const w=x1-x0, h=y1-y0;
      if (!placed && (w>width+1e-6 || h>height+1e-6)) return null;
      const W=placed ? nx : Math.max(1,Math.round(w/dx));
      const H=placed ? ny : Math.max(1,Math.round(h/dy));
      const ox=placed ? p.xi/1000-box.x0-margin : -x0;
      const oy=placed ? p.yi/1000-box.y0-margin : -y0;
      const sx=placed ? dx : w/W, sy=placed ? dy : h/H;
      const rows=[];
      let cells=0;
      for (let j=0; j<H; j++) {
        const xs=[], line=(j+0.5)*sy-oy;
        for (const ring of rings) for (let i=0,k=ring.length-1; i<ring.length; k=i++) {
          const u=ring[i], v=ring[k];
          if ((u[1]>line)!==(v[1]>line)) xs.push((ox+u[0]+(v[0]-u[0])*(line-u[1])/(v[1]-u[1]))/sx);
        }
        xs.sort((a,b)=>a-b);
        for (let i=1; i<xs.length; i+=2) {
          const left=Math.max(0,Math.ceil(xs[i-1]-0.5)), right=Math.min(W,Math.ceil(xs[i]-0.5));
          if (left<right) { rows.push([j,left,right]); cells+=right-left; }
        }
      }
      return { W,H,rows,cells,w,h,angle };
    }
    function footprints(p) {
      const key=[p.t,p.angle,!!p.flip].join('/');
      if (masks.has(key)) return masks.get(key);
      const turns=job.types[p.t].orient?.rotations || job.cfg.rotations || 1;
      const count=turns%4===0 ? 4 : turns%2===0 ? 2 : 1;
      const list=[];
      for (let i=0;i<count;i++) {
        const angle=(p.angle||0)+360*i/count;
        if (!grainOk(job,p.t,si,angle,p.flip)) continue;
        const mask=spans(p,angle,false);
        if (mask && mask.cells) list.push(mask);
      }
      masks.set(key,list);
      return list;
    }
    const maps = layout.sheets.map(s => {
      const owner = new Int32Array(nx * ny).fill(-1), sum = new Int32Array(stride * (ny + 1));
      for (const p of s.placements) {
        for (const [row,l,r] of spans(p,p.angle||0,true).rows) owner.fill(p.id,row*nx+l,row*nx+r);
      }
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = y * stride + x;
        sum[i+stride+1] = sum[i+1] + sum[i+stride] - sum[i] + (owner[y*nx+x] >= 0);
      }
      const cache = new Map();
      return p => {
        if (cache.has(p.id)) return cache.get(p.id);
        let best = { cost: 1, blockers: [] }, footprint;
        for (const mask of footprints(p)) {
          const {W,H,rows,cells,w,h,angle}=mask;
          for (let y=0;y<=ny-H && best.cost;y++) for (let x=0;x<=nx-W;x++) {
            const i=y*stride+x, j=i+H*stride;
            let hits=sum[j+W]-sum[j]-sum[i+W]+sum[i];
            if (hits && cells<W*H) {
              hits=0;
              for (const [row,l,r] of rows) {
                const k=i+row*stride;
                hits+=sum[k+stride+r]-sum[k+stride+l]-sum[k+r]+sum[k+l];
                if (hits>=best.cost*cells) break;
              }
            }
            if (!footprint || hits<best.cost*cells) {
              best={ cost:hits/cells, x,y,W,H,w,h,angle,blockers:[] };
              footprint=mask;
            }
            if (!hits) break;
          }
          if (!best.cost) break;
        }
        if (best.cost && footprint) {
          const hits = new Map();
          for (const [row,l,r] of footprint.rows) for (let x=l;x<r;x++) {
            const id = owner[(best.y+row)*nx+best.x+x];
            if (id >= 0) hits.set(id, (hits.get(id) || 0) + 1);
          }
          best.blockers = [...hits.keys()].sort((a,b) => hits.get(b)-hits.get(a));
        }
        cache.set(p.id, best);
        return best;
      };
    });
    gapCache.set(layout, maps);
    return maps;
  }

  // A bounded set-partition search. Branch on the rarest uncovered ID,
  // retaining the actual poses on each sheet, even from losing layouts.
  function sheetLibrary(job) {
    const n = job.instances.length, columns = new Map(), full = (1n << BigInt(n)) - 1n;
    let version = 0, tried = -1;
    function observe(layout) {
      for (const s of layout.sheets) {
        if (!s.placements.length) continue;
        let mask = 0n, area = 0;
        for (const p of s.placements) {
          mask |= 1n << BigInt(p.id);
          area += job.types[p.t].area;
        }
        if (columns.has(mask)) continue;
        columns.set(mask, { mask, area, sheet: s });
        if (columns.size > 400) columns.delete(columns.keys().next().value);
        version++;
      }
    }
    function select(limit) {
      if (tried === version) return null;
      tried = version;
      const byId = Array.from({ length: n }, () => []);
      const sorted = [...columns.values()].sort((a,b) => b.area - a.area);
      for (const c of sorted) for (const p of c.sheet.placements) byId[p.id].push(c);
      const ids = byId.map((_, i) => i).sort((a,b) => byId[a].length - byId[b].length);
      let budget = 1200;
      const chosen = [];
      function visit(mask) {
        if (mask === full) return true;
        if (chosen.length >= limit || --budget <= 0) return false;
        const id = ids.find(i => !(mask & (1n << BigInt(i))));
        for (const c of byId[id]) {
          if (budget <= 0) break;
          if (mask & c.mask) continue;
          chosen.push(c.sheet);
          if (visit(mask | c.mask)) return true;
          chosen.pop();
        }
        return false;
      }
      return visit(0n) ? chosen : null;
    }
    return { observe, select };
  }

  // Remove one sheet, assign all its pieces to the survivors and allow
  // temporary overlap. Only the complete, revalidated solution can escape.
  function globalRepair(core, job, msg, post, now, end, info) {
    const { layout, sheetQueue, task } = msg, si = layout.sheets[0].si;
    let best = layout.fitness;
    const submit = (sheets, partial = false) => {
      const result = core.adoptLayout(sheets, [], sheetQueue, { maxFitness: best, prev: layout });
      if (!result || (!partial && result.sheets.length >= layout.sheets.length)) return false;
      best = result.fitness;
      info.ok = true; info.adopted++; result.by = 'separate';
      post({ type: 'improve', job: msg.job, result });
      return true;
    };
    if (task.cover && submit(task.cover.map(s => ({ si, placements: s.placements.map(p =>
      ({ id:p.id, t:p.t, angle:p.angle, flip:p.flip, x:p.xi, y:p.yi })) })))) return;
    const random = rng(msg.seed), sep = search(core, si, 0, random, now, flagsOf(job.cfg), job);
    const saved = task.state;
    const bins = (saved ? saved.bins.concat([saved.pending]) : layout.sheets.map(s => s.placements)).map(list => list.map(p => ({
      id:p.id, t:p.t, B:core.prepOf(p), x:p.xi, y:p.yi, kids:[], ids:[p.id]
    })));
    const area = u => job.types[u.t].area;
    const pending = bins.pop().sort((a,b) => area(b)-area(a));
    const loads = bins.map(bin => bin.reduce((s,u) => s+area(u),0));
    const dirty = new Set(saved?.dirty), S = sep.S, cap = usableArea(job, si);
    function checkpoint() {
      if (!job.cfg.persistentRepair) return;
      const pack = U => U.map(u => ({ id:u.id, t:u.t, angle:u.B.angle, flip:u.B.flip, xi:u.x, yi:u.y }));
      info.state = { bins:bins.map(pack), pending:pack(pending), dirty:[...dirty] };
    }
    // Keep an independent feasible fallback. A solved bin can be installed
    // while other bins are still overlapping, by removing its IDs from
    // their original positions. Never publish the speculative bins.
    const safe = layout.sheets.map(s => ({ si, placements: s.placements.map(p =>
      ({ id:p.id, t:p.t, angle:p.angle, flip:p.flip, x:p.xi, y:p.yi })) }));
    function saveBin(k) {
      const moved = new Set(bins[k].map(u => u.id));
      if (!safe[k].placements.every(p => moved.has(p.id))) return;
      safe[k].placements = placementsOf(bins[k]);
      for (let j = 0; j < safe.length; j++) if (k !== j)
        safe[j].placements = safe[j].placements.filter(p => !moved.has(p.id));
      submit(safe.filter(s => s.placements.length), true);
    }
    function assign(u, avoid) {
      let best = null;
      const list = sep.anglesOf(u.t);
      if (!list.length) return false;
      const choices = bins.map((_,k) => k).filter(k => k !== avoid && loads[k]+area(u) <= cap)
        .sort((a,b) => loads[a]-loads[b]).slice(0, 3);
      for (const k of choices) {
        const U = bins[k].concat(u), i = U.length-1, W = new Float64Array(U.length ** 2).fill(1);
        for (let j = 0; j < 12 && now() < end; j++) {
          const B = list[j % list.length], b = B.bb;
          const rx = j%3 === 0 ? (j%2) : random(), ry = j%3 === 1 ? (j%2) : random();
          const x = Math.round(S.minX-b.minX + rx*(S.maxX-S.minX-b.maxX+b.minX));
          const y = Math.round(S.minY-b.minY + ry*(S.maxY-S.minY-b.maxY+b.minY));
          const cost = sep.cost(U,i,B,x,y,Infinity,W,Infinity);
          if (!best || cost < best.cost) best = { k, B, x, y, cost };
          if (!cost) break;
        }
        if (best && !best.cost) break;
      }
      if (!best) return false;
      const { k, B, x, y } = best;
      bins[k].push({ ...u, B, x, y });
      loads[k] += area(u); dirty.add(k);
      return true;
    }
    while (pending.length) {
      if (!assign(pending[0], -1)) {
        if (now() >= end) checkpoint();
        return;
      }
      pending.shift();
    }
    for (let round = 0; round < 8 && dirty.size && now() < end; round++) {
      for (const k of [...dirty]) {
        if (now() >= end) { checkpoint(); return; }
        const U = bins[k];
        info.tried++;
        if (sep.separate(U, Infinity, Math.min(end, now()+90), 8)) {
          dirty.delete(k);
          if (dirty.size) saveBin(k);
          continue;
        }
        // Move the worst conflict to another sheet and revisit both.
        const W = new Float64Array(U.length ** 2).fill(1);
        let worst = 0, index = -1;
        U.forEach((u,i) => {
          const c = sep.cost(U,i,u.B,u.x,u.y,Infinity,W,Infinity);
          if (c > worst) { worst = c; index = i; }
        });
        if (index >= 0 && U.length > 1 && assign(U[index], k)) loads[k] -= area(U.splice(index,1)[0]);
      }
    }
    if (!dirty.size) submit(bins.map(U => ({ si, placements: placementsOf(U) })));
    else checkpoint();
  }
  function repackTask(job, layout, memory) {
    const last = layout.sheets.length - 1;
    if (last < 2 || layout.unplaced.length || job.cfg.sets !== false || job.cfg.largestFirst) return null;
    const tail = layout.sheets[last], si = tail.si;
    if (!tail.placements.length || !layout.sheets.every(s => s.si === si)) return null;
    const capacity = usableArea(job, si);
    const loads = layout.sheets.map((s, k) => ({ k, area: s.placements.reduce((a, p) => a + job.types[p.t].area, 0) }));
    const extra = loads.pop();
    // Let the inexpensive transfers run first if the tail is still large.
    if (extra.area > 0.4 * capacity) return null;
    const maps = gapMaps(job, layout);
    const movers = tail.placements.slice().sort((a,b) => job.types[b.t].area - job.types[a.t].area).slice(0, 6);
    for (const g of loads) {
      const cost = maps ? movers.reduce((v, p) => v + maps[g.k](p).cost, 0) / movers.length : 0;
      g.rank = g.area / capacity + 0.6 * cost;
    }
    loads.sort((a, b) => a.rank - b.rank);
    // Keep the preferred pair and triple first. Then try the remaining
    // pairs and triples among the six highest-ranked donors.
    const donors = loads.slice(0, 6);
    const groups = [2, 3].filter(count => donors.length >= count).map(count => donors.slice(0, count));
    const alternativeTriples = [];
    for (let a = 0; a < donors.length; a++) {
      for (let b = a + 1; b < donors.length; b++) {
        if (b !== 1) groups.push([donors[a], donors[b]]);
        for (let c = b + 1; c < donors.length; c++) {
          if (c !== 2) alternativeTriples.push([donors[a], donors[b], donors[c]]);
        }
      }
    }
    for (const group of groups.concat(alternativeTriples)) {
      const count = group.length;
      if (extra.area + sumArea(group) > capacity * count * 0.9) continue;
      const indices = group.map(g => g.k).concat(last);
      const ids = indices.flatMap(k => layout.sheets[k].placements.map(p => p.id));
      if (ids.length > 64) continue;
      const key = 'repack:' + ids.sort((a, b) => a - b).join(',');
      if (memory.fails.has(key)) continue;
      const chains = [];
      if (maps) for (const p of movers) for (const { k } of group) {
        const id = maps[k](p).blockers[0];
        if (id === undefined) continue;
        const blocker = layout.sheets[k].placements.find(q => q.id === id);
        const dest = loads.filter(g => g.k !== k)
          .sort((a, b) => maps[a.k](blocker).cost - maps[b.k](blocker).cost)[0];
        chains.push([{ id: p.id, k }, { id, k: dest.k }]);
      }
      return { kind: 'repack', k: indices[0], indices, chains, key, extras: [], ms: 750 };
    }
    return null;
  }

  // Learn from accepted improvements only. Classify in the frame of the
  // longest edge, so turning a rail in the drawing does not make it compact.
  const shapeClasses = new WeakMap();
  function shapeClass(type) {
    if (shapeClasses.has(type)) return shapeClasses.get(type);
    const ring = type.rings[0];
    let longest = 0, c = 1, s = 0;
    for (let i=0; i<ring.length; i++) {
      const [x,y]=ring[i], [u,v]=ring[(i+1)%ring.length];
      const length=Math.hypot(u-x,v-y);
      if (length>longest) { longest=length; c=(u-x)/length; s=(v-y)/length; }
    }
    let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
    for (const [x,y] of ring) {
      const u=c*x+s*y, v=c*y-s*x;
      left=Math.min(left,u); right=Math.max(right,u);
      top=Math.min(top,v); bottom=Math.max(bottom,v);
    }
    const w=right-left, h=bottom-top;
    // Drill holes in a long rail should not turn it into a frame.
    const holes=type.rings.slice(1).reduce((a,r)=>a+ringArea(r),0);
    const kind = holes>0.1*ringArea(ring) ? 'frame' :
      ring.length>=6 && type.area<0.82*w*h ? 'recessed' :
      Math.max(w,h)>=3*Math.min(w,h) ? 'slender' : 'compact';
    shapeClasses.set(type,kind);
    return kind;
  }
  function strategyKey(job, task, quick) {
    if (!task.extras?.length || task.variant==='empty') return null;
    const kinds = new Set(task.extras.map(id=>shapeClass(job.types[job.instances[id].t])));
    return (quick ? 'quick/' : 'full/') + (kinds.size===1 ? [...kinds][0] : 'mixed') + '/' + task.variant;
  }
  function learn(history, key, gain, ms) {
    if (!key) return;
    const prev = history.get(key) || { trials:0, wins:0, reward:0, seconds:0 };
    // Decay so early successes cannot dominate after the layout changes.
    history.set(key, { trials:prev.trials+1, wins:prev.wins+(gain>0?1:0),
      reward:prev.reward*0.85+Math.min(1,gain*1000),
      seconds:prev.seconds*0.85+Math.max(0.05,ms/1000) });
  }
  function preference(history, key) {
    const row=history?.get(key);
    // Small prior for untried methods, with bounded influence on ordering.
    return row ? (0.25+row.reward)/(1+row.reward+row.seconds) : 0.25;
  }

  // the next task for a free worker: not one that runs now, and a sheet that nobody works on if there is one
  function plan(layout, memory, job, opts) {
    const running = (opts && opts.running) || [];
    const n = layout.sheets.length;
    const quick = n >= 5 && layout.sheets[n - 1].placements.length >= 4 && !layout.unplaced.length;
    const list = tasks(job, layout, memory, quick ? Object.assign({}, opts, { quick }) : opts)
      .filter((t) => !running.some((r) => r.key === t.key));
    if (quick) {
      // Distribute the tail across several sheets before spending a long
      // solve on any one of them. Keep failed attempts for later refinement.
      const candidates = list.filter(t => (t.variant === 'big' || t.variant === 'probe' || t.variant === 'pair') && !memory.fails.has(t.key) &&
        !running.some(r => r.k === t.k || t.extras.some(id => r.extras.includes(id))));
      const maps = job.cfg.sets === false && candidates.length ? gapMaps(job, layout) : null;
      if (maps) {
        const tail = new Map(layout.sheets[n-1].placements.map(p => [p.id, p]));
        const cost = t => t.extras.reduce((a,id) => a + maps[t.k](tail.get(id)).cost, 0) / t.extras.length;
        const scores = new Map(candidates.map(t=>[t, cost(t) -
          0.08*preference(memory.history,strategyKey(job,t,true))]));
        candidates.sort((a,b) => scores.get(a) - scores.get(b));
      }
      const fast = candidates[0];
      if (fast) return Object.assign({}, fast, { ms: 250, quick: true });
    }
    const free = list.filter(t => !running.some(r => r.k === t.k));
    const pool = free.length ? free : list;
    const first = pool[0];
    if (!first || !memory.history?.size || first.variant==='empty') return first || null;
    // Keep unplaced-part priority and failure cooldowns. Only compare nearby
    // alternatives, with the original ordering as the deterministic tie break.
    let chosen=first, best=Infinity;
    for (const t of pool) {
      if (t.rank>first.rank+2) break;
      const score=t.rank-3*preference(memory.history,strategyKey(job,t,false));
      if (score<best) { best=score; chosen=t; }
    }
    return chosen;
  }

  // null when the step may be used on this job, else why not
  function usable(job) {
    const cfg = job.cfg || {};
    if (cfg.separate === false) return 'switched off';
    if (cfg.trueShape === false) return 'bounding boxes only';
    if (!job.queue || !job.queue.length) return 'no sheet';
    if (!job.instances || job.instances.length < 2) return 'fewer than 2 parts';
    return null;
  }

  /* The scheduling, the same in the app and in the benchmark (they only send and receive messages). The nesting workers `ws` ({busy,
   * sep, ...}) are the host's objects. Once the search has been quiet for 4 s (no better layout from the genetic search or its compaction,
   * and no compaction running), up to half of them (at least one of two or more) work on tasks of plan, 5 to 8 s each; the rest keep
   * the search. When sparrow works on the job: one worker at most, and only for sheets sparrow cannot take. hooks: {best() -> {layout} or
   * null, offer(layout) -> true when it became the best, post(w, msg), pump() (the host's own pump), now() -> ms, seed(), quietFor() -> ms
   * since the last better layout of the normal search, compacting() -> bool, sparrowActive() -> bool, event(e) (display only: {type:
   * 'start' | 'end', worker, kind, k, task, ok})}.
   * Adaptive threads (js/allocator.js): with hooks.cap() -> how many threads this technique may use now, the quiet time, the compaction and
   * sparrow gates are not used (the allocator decides) and the step works on every sheet. D.hasWork(ws) tells whether a task could start. */
  function createDriver(job, hooks) {
    const D = { memory: newMemory(), seq: 0, tasks: 0, ok: 0, idle: false };
    D.memory.history = hooks.strategyHistory || new Map();
    const clock = hooks.now || Date.now;
    const emit = (type, w, extra) => { if (typeof hooks.event === 'function') { try { hooks.event(Object.assign({ type, worker: w.index, kind: w.sep ? w.sep.kind : '', k: w.sep ? w.sep.k : -1, task: w.sep || null }, extra)); } catch (e) { /* a broken listener must not stop the search */ } } };
    const adaptive = typeof hooks.cap === 'function';
    const skipFor = () => (!adaptive && hooks.sparrowActive && hooks.sparrowActive() ? (k, si) => !!SB.sheetRect(job, si) : null);
    const capNow = (ws) => (adaptive ? hooks.cap() : hooks.sparrowActive && hooks.sparrowActive() ? 1 : ws.length >= 2 ? Math.max(1, Math.floor(ws.length / 2)) : 0);
    const unitsOk = (layout) => { const U = SB.layoutUnits(job, layout); return U.sheets.reduce((s, l) => s + l.length, 0) + U.unplaced.length >= 2; };
    const running = (ws) => ws.filter((w) => w.sep).map((w) => w.sep);
    let nextRepack = 0;
    const library = (job.cfg.globalRepair || job.cfg.persistentRepair) && adaptive && job.cfg.sets === false && !job.cfg.largestFirst &&
      job.queue.length >= 5 && job.queue.every(si => si === job.queue[0]) &&
      job.instances.length <= 512 && SB.plainRect(job, job.queue[0]) ? sheetLibrary(job) : null;
    D.observe = layout => { if (library) library.observe(layout); };
    let nextGlobal = 0, repairState = null;
    const next = (b, ws) => {
      const active = running(ws);
      if (library && D.tasks >= nextGlobal && !active.some(t => t.kind === 'global') &&
          b.layout.sheets.length >= 3 && !b.layout.unplaced.length) {
        const k = b.layout.sheets.length - 1;
        return { kind: 'global', k, key: 'global:' + D.tasks, ms: 1600, extras: [] };
      }
      // Reserve at most one worker for reconstruction. Other workers keep
      // attempting direct transfers against the same complete fallback.
      if (adaptive && D.tasks >= nextRepack && !active.some(t => t.kind === 'repack')) {
        const task = repackTask(job, b.layout, D.memory);
        if (task) return task;
      }
      return plan(b.layout, D.memory, job, { running: active, skip: skipFor() });
    };
    D.active = (ws) => ws.filter((w) => w.sep).length;
    D.pump = (ws) => {
      if (usable(job)) return;
      const b = hooks.best();
      if (!b || (!adaptive && (!(hooks.quietFor() >= QUIET_MS) || hooks.compacting()))) return;
      if (!unitsOk(b.layout)) return;
      const cap = capNow(ws);
      for (const w of ws) {
        if (D.active(ws) >= cap) break;
        if (w.busy || w.sep) continue;
        const task = next(b, ws);
        if (!task) break;
        w.busy = true; w.sep = task; w.improved = false;
        w.sepLearning = { key:strategyKey(job,task,task.quick), start:clock(), gain:0 };
        w.sepBase = task.quick ? b.layout : null;
        D.tasks++;
        if (task.kind === 'global') {
          nextGlobal = D.tasks + (job.cfg.persistentRepair ? 0 : 22);
          if (repairState?.bins.length === task.k) task.state = repairState;
          library.observe(b.layout);
          task.cover = library.select(task.k);
        }
        if (task.kind === 'repack') nextRepack = D.tasks + 9;
        emit('start', w);
        const seed = hooks.seed(), att = D.memory.attempts.get(task.key);
        // about every second try of the same task goes on from its unfinished attempt (the others start fresh)
        const resume = att && Math.abs(seed) % 2 === 0 ? att : undefined;
        hooks.post(w, { type: 'separate', job: ++D.seq, layout: b.layout, task, ms: task.ms, seed, bestFitness: b.layout.fitness, sheetQueue: job.queue, resume });
      }
    };
    // a trivial search waits while this step has work (a task running, or one to start)
    D.waiting = (ws) => {
      if (usable(job)) return false;
      if (D.active(ws)) return true;
      const b = hooks.best();
      if (!b || (!adaptive && hooks.compacting()) || !unitsOk(b.layout)) return false;
      return capNow(ws) > 0 && !!next(b, ws);
    };
    // is there a task that could start (whatever the number of threads)?
    D.hasWork = (ws) => {
      if (usable(job)) return false;
      const b = hooks.best();
      return D.active(ws) > 0 || !!(b && unitsOk(b.layout) && next(b, ws));
    };
    D.onMessage = (ws, w, m) => {
      if (m.type === 'improve') {
        const previous = hooks.best()?.layout?.fitness;
        if (m.result && hooks.offer(m.result)) {
          w.improved = true; D.ok++;
          if (w.sepLearning && previous>0 && m.result.fitness<previous)
            w.sepLearning.gain += (previous-m.result.fitness)/previous;
        }
        else if (m.merge && w.sepBase !== hooks.best()?.layout) w.sepMerge = m.merge;
        return;
      }
      if (m.type === 'separated') {
        if (!w.sep) return;
        if (w.sep.kind === 'global') repairState = m.info?.state || null;
        const merge = w.sepMerge;
        w.sepMerge = w.sepBase = null;
        if (merge && !w.improved) {
          const cur = hooks.best()?.layout;
          if (cur) {
            hooks.post(w, { type: 'separate', job: ++D.seq, task: w.sep, layout: cur, merge, sheetQueue: job.queue });
            return;
          }
        }
        const ok = !!(m.ok || w.improved);
        emit('end', w, { ok, improved: !!w.improved });
        if (w.sepLearning) {
          const { key, start, gain } = w.sepLearning;
          learn(D.memory.history,key,gain,clock()-start);
          w.sepLearning=null;
        }
        report(D.memory, w.sep, ok, m.info);
        w.busy = false; w.sep = null;
        hooks.pump();
      }
    };
    return D;
  }

  /* Debug mode (js/profiler.js): the main functions of this step are replaced by timed copies. Call once, with the profiler enabled, before the first task. */
  function _profile(P) {
    PF = P && P.enabled && P.enabled() ? P : null;
    if (!PF || _profile.done) return;
    _profile.done = true;
    run = PF.fn('sep.run', run); unitsOf = PF.fn('sep.unitsOf', unitsOf); hostList = PF.fn('sep.hostList', hostList); placementsOf = PF.fn('sep.placementsOf', placementsOf);
    gapOf = PF.fn('sep.gapOf', gapOf); plan = PF.fn('sep.plan', plan); tasks = PF.fn('sep.tasks', tasks);
    Separate.run = run; Separate.plan = plan; Separate.tasks = tasks; Separate._units = unitsOf; Separate._placements = placementsOf; Separate._hostList = hostList;
  }
  const Separate = { _strategyKey: strategyKey, _gapMaps: gapMaps, _units: unitsOf, _placements: placementsOf, _hostList: hostList, _profile, run, plan, tasks, newMemory, report, usable, createDriver, usableArea, search, flagsOf, GAP, CLEAR, QUIET_MS, MAX_FAILS, CAP, FINE_TURNS };
  root.Separate = Separate;
  if (typeof module !== 'undefined' && module.exports) module.exports = Separate;
})(typeof self !== 'undefined' ? self : globalThis);
