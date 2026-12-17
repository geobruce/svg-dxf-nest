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
 * A "unit" is an outermost part together with everything that lies in its holes. A unit with parts inside is SOLID: it only
 * slides (keeps its angle), nothing else may enter its holes, and the parts inside move with it by the same whole microns.
 * A single part may also turn to any other angle of its orientation list that the sheet allows (grain). Two kinds of tasks:
 *   squeeze  the last sheet: a shorter and shorter target length along the gravity direction, until time is up
 *   fill     sheet k and some extra units (from the last sheet, or parts without a place): the target is the whole sheet,
 *            done at the first layout without overlap */
(function (root) {
  'use strict';
  const SB = root.SparrowBridge || (typeof require !== 'undefined' ? require('./sparrow-bridge.js') : null);
  const GAh = root.GA || (typeof require !== 'undefined' ? require('./ga.js') : null);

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

  /* The search on one sheet. core: the engine, si: the sheet, rnd: random numbers, now: the clock.
   * U: [{id, t, B, x, y, list}]: the units (B: the prepared outline at the unit's angle, x y: its place in microns).
   * ax: 0 when the target length is measured along x, 1 along y. */
  function search(core, si, ax, rnd, now) {
    const S = core.prepSheet(si).bb;
    const lo = ax ? S.minY : S.minX;                     // where the sheet starts along the axis
    const ext = (B, x, y) => (ax ? y + B.bb.maxY : x + B.bb.maxX);
    const R = (n) => Math.floor(rnd() * n);
    const angsCache = new Map();
    // the outlines a single part may take on this sheet: the list's own angles (no extra ones), grain applied, room on the sheet
    function anglesOf(t) {
      let a = angsCache.get(t);
      if (!a) {
        a = [];
        for (const o of core.allowedOn(t, si)) {
          if (core.oris[t][o].extra) continue;
          const B = core.prep(t, o);
          if (core.ifp(si, B).length) a.push(B);
        }
        angsCache.set(t, a);
      }
      return a;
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

    /* The weighted overlap of unit i placed as B at x, y: the sheet (how far outside the usable region, or beyond the target length L)
     * and every other unit (how deep inside the no-fit polygon). The sum stops early when it reaches cap. det (optional) collects
     * [what, depth, nearest point x, y, side] for the pushes of refine. */
    function cost(U, i, B, x, y, L, W, cap, det) {
      let c = 0;
      const n = U.length, bb = B.bb, reg = core.ifp(si, B);
      if (!reg.length) return Infinity;
      let wd = 0, wx = 0, wy = 0;
      const d = GAP - depth(flat(reg), x, y);
      if (d > 0) { wd = d; wx = NX; wy = NY; }
      const ov = ext(B, x, y) - L;
      if (ov > wd) { wd = ov; wx = ax ? x : x - ov; wy = ax ? y - ov : y; }
      if (wd > CLEAR) { c += wd * W[i * n + i]; if (det) det.push([i, wd, wx, wy, 1]); }
      if (c >= cap) return c;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const u = U[j], b = u.B.bb;
        if (x + bb.minX >= u.x + b.maxX + GAP || x + bb.maxX + GAP <= u.x + b.minX || y + bb.minY >= u.y + b.maxY + GAP || y + bb.maxY + GAP <= u.y + b.minY) continue;
        const q = depth(flat(core.outerNfp(u.B, B)), x - u.x, y - u.y) + GAP;
        if (q > CLEAR) { c += (q + 300) * W[i * n + j]; if (det) det.push([j, q, NX + u.x, NY + u.y, q > GAP ? 1 : -1]); if (c >= cap) return c; }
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

    // move unit i to its cheapest place: random places (any angle for a single part), the best few refined
    function move(U, i, L, W) {
      const u = U[i], list = u.list || anglesOf(u.t);
      let best = [cost(U, i, u.B, u.x, u.y, L, W, Infinity), u.x, u.y, u.B];
      if (best[0] === 0) return false;
      const c0 = best[0], cand = [best.slice()], hi = Math.min(L, ax ? S.maxY : S.maxX);
      for (let k = 0; k < 50; k++) {
        const local = k % 3 === 0, B = local || !list.length ? u.B : list[R(list.length)], bb = B.bb;
        let x, y;
        if (local) { x = Math.round(u.x + (rnd() - 0.5) * 60000); y = Math.round(u.y + (rnd() - 0.5) * 60000); }
        else {
          const along = lo + rnd() * Math.max(0, hi - lo - ((ax ? bb.maxY - bb.minY : bb.maxX - bb.minX))), across = (ax ? S.minX : S.minY) + rnd() * Math.max(0, (ax ? S.maxX - S.minX - (bb.maxX - bb.minX) : S.maxY - S.minY - (bb.maxY - bb.minY)));
          x = Math.round(ax ? across - bb.minX : along - bb.minX);
          y = Math.round(ax ? along - bb.minY : across - bb.minY);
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
      if (best[0] < c0) { u.x = best[1]; u.y = best[2]; u.B = best[3]; return true; }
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
      while (now() < until) {
        const bad = [];
        for (let i = 0; i < n; i++) if (cost(U, i, U[i].B, U[i].x, U[i].y, L, W, 1e-9) > 0) bad.push(i);
        if (!bad.length) return true;
        for (let k = bad.length - 1; k > 0; k--) { const j = R(k + 1); const t = bad[k]; bad[k] = bad[j]; bad[j] = t; }
        for (const i of bad) { if (now() >= until) return false; move(U, i, L, W); }
        // the overlaps that are left, and the weights: the pairs that stay stuck get dearer
        let total = 0, worst = 0;
        const pairs = [];
        for (let i = 0; i < n; i++) {
          const D = [];
          cost(U, i, U[i].B, U[i].x, U[i].y, L, W, Infinity, D);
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
    return { separate, cost, anglesOf, ext, lo, S };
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
   * ids, kids: [{id, t, angle, flip, dx, dy, rel}]} (kids: what lies in its holes: pose at the start, and rel, the pose relative to the host, as the
   * bridge keeps it; a unit with kids turns as one piece, see hostList). An extra from the unplaced parts
   * has no place yet (B null). */
  function unitsOf(core, job, layout, k, task) {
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
    const units = U.sheets[k].map(make), by = new Map();
    for (const l of U.sheets) for (const u of l) by.set(u.id, u);
    for (const u of U.unplaced) by.set(u.id, u);
    const extras = [];
    for (const id of task.extras || []) {
      const u = by.get(id);
      if (!u) return { error: 'extra unit ' + id + ' is gone' };
      extras.push(make(u));
    }
    return { si, units, extras };
  }

  /* The angles a unit with parts in its holes may take (the host's own outlines of the list on this sheet, as the bridge does in toInput): every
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
      return cfg.sets !== false && GAh.freeTurn(ty.orient) && (!d.flip || !!(ty.orient && ty.orient.flip)); // (a part that turns freely may sit at any angle in a hole)
    });
    const list = u.noTurn ? [] : base.filter(memberOk);
    // the present angle stays possible (a unit that is on this sheet already is valid as it is; an extra must be allowed here)
    if (u.B && !list.includes(u.B) && (own || (grainOk(job, u.t, si, u.B.angle, !!u.B.flip) && u.kids.every((m) => grainOk(job, m.t, si, m.angle, m.flip)) && core.ifp(si, u.B).length))) list.push(u.B);
    return list;
  }

  /* The placements of the units for NestCore.adoptSheet. A unit with parts inside: the parts follow the host rigidly. At the host's angle of
   * the start they keep their whole-micron offsets; at another angle their pose is the host's final pose times the relative pose (never a sum
   * of steps), the angle taken from the list where it matches, the place in whole microns. */
  function placementsOf(U) {
    const out = [];
    for (const u of U) {
      out.push({ id: u.id, t: u.t, angle: u.B.angle, flip: !!u.B.flip, x: u.x, y: u.y, member: false });
      const same = !u.B0 || (u.B0 === u.B);
      const Mh = same ? null : SB.poseOf(u.B.angle, !!u.B.flip, u.x / 1000, u.y / 1000);
      for (const q of u.kids) {
        if (same) { out.push({ id: q.id, t: q.t, angle: q.angle, flip: q.flip, x: u.x + q.dx, y: u.y + q.dy, member: true }); continue; }
        const Mm = SB.mul(Mh, q.rel), d = SB.decompose(Mm);
        let angle = d.angle;
        for (const o of q.oris) if (!!o.flip === d.flip && SB.angDiff(o.angle, angle) < 0.011) { angle = o.angle; break; }
        angle = Math.round(angle * 1e9) / 1e9;
        out.push({ id: q.id, t: q.t, angle: angle >= 360 ? 0 : angle, flip: d.flip, x: Math.round(Mm[4] * 1000), y: Math.round(Mm[5] * 1000), member: true });
      }
    }
    return out;
  }

  /* One task (see the header). Returns {kind, ok, tried, done, adopted, rejected, ms, error}: ok = a better layout was posted. */
  function run(core, job, msg, post, clock) { // msg.resume: an attempt (info.attempt of an earlier try of the same task) to go on from
    const now = clock || Date.now, t0 = now(), end = t0 + Math.max(200, msg.ms || 6000), task = msg.task;
    const info = { kind: task.kind, ok: false, tried: 0, done: 0, adopted: 0, rejected: {}, ms: 0, error: '' };
    let attempt = null; // the best unfinished attempt of this task: the poses with the least total overlap
    const reject = (why) => { why = String(why).replace(/[0-9.]+/g, '#'); info.rejected[why] = (info.rejected[why] || 0) + 1; };
    try {
      const layout = msg.layout, k = task.k;
      if (!layout || !layout.sheets[k]) { info.error = 'no such sheet'; return info; }
      const T = unitsOf(core, job, layout, k, task);
      if (T.error) { info.error = T.error; return info; }
      const si = T.si, rnd = rng(msg.seed), SS = core.prepSheet(si).bb, ax = axisOf(core.cfg, SS);
      const sep = search(core, si, ax, rnd, now);
      for (const u of T.units.concat(T.extras)) {
        u.B0 = u.B; // (the angle at the start: kids keep their offsets there)
        u.list = hostList(core, job, si, u, sep.anglesOf(u.t), T.units.includes(u));
        if (u.list && !u.list.length) { info.error = 'extra unit ' + u.id + ' does not fit this sheet'; return info; }
      }
      let best = msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness;
      // a result goes through the engine's own check; it is posted when it is better than the best so far
      const adopt = (V, fitnessOnly) => {
        const res = core.adoptSheet(layout, k, placementsOf(V), msg.sheetQueue, { prev: layout, maxFitness: fitnessOnly ? best : undefined, out: task.kind === 'swap' ? task.outs : undefined });
        if (!res) { reject(core.adoptWhy()); return null; }
        if (res.fitness < best - 1e-9) {
          best = res.fitness; res.by = 'separate'; info.adopted++; info.ok = true;
          post({ type: 'improve', job: msg.job, result: res });
        }
        return res;
      };
      const extent = (V) => { let m = -Infinity; for (const u of V) m = Math.max(m, sep.ext(u.B, u.x, u.y)); return m; };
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

      if (task.kind === 'squeeze') {
        // a shorter and shorter target; a try that works is the new start, a try that does not makes the step smaller
        let good = T.units, L = extent(good), r = STEP0, bad = 0;
        while (now() < end) {
          const target = L - Math.max(100, (L - sep.lo) * r);
          let V = copyUnits(good), tg = target, st = { weights: null };
          if (resume && resume.target !== null && resume.target !== undefined) { // go on from an earlier attempt (once)
            const W2 = copyUnits(good);
            if (applyPoses(W2, resume.poses) && resume.target < extent(good)) { V = W2; tg = resume.target; st.weights = resume.weights; info.resumed = true; }
            resume = null;
          } else if (bad > 0 && rnd() < 0.7) { // after a failure: two units swap places
            const a = V[Math.floor(rnd() * V.length)], b = V[Math.floor(rnd() * V.length)];
            if (a !== b) { const ca = centre(a), cb = centre(b); a.x = Math.round(a.x + cb[0] - ca[0]); a.y = Math.round(a.y + cb[1] - ca[1]); b.x = Math.round(b.x + ca[0] - cb[0]); b.y = Math.round(b.y + ca[1] - cb[1]); }
          }
          info.tried++;
          const done = sep.separate(V, tg, Math.min(end, now() + 8000), PATIENCE, st);
          let res = null;
          if (done) { info.done++; res = adopt(V, false); } else note(st, tg);
          if (res) { good = V; L = extent(V); bad = 0; }
          else { bad++; r = Math.max(0.001, r * 0.7); }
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
              const x = Math.round(SS.minX - bb.minX + rnd() * Math.max(0, SS.maxX - SS.minX - (bb.maxX - bb.minX))), y = Math.round(SS.minY - bb.minY + rnd() * Math.max(0, SS.maxY - SS.minY - (bb.maxY - bb.minY)));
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
  // the next task for a free worker: not one that runs now, and a sheet that nobody works on if there is one
  function plan(layout, memory, job, opts) {
    const running = (opts && opts.running) || [];
    const list = tasks(job, layout, memory, opts).filter((t) => !running.some((r) => r.key === t.key));
    return list.find((t) => !running.some((r) => r.k === t.k)) || list[0] || null;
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
    const emit = (type, w, extra) => { if (typeof hooks.event === 'function') { try { hooks.event(Object.assign({ type, worker: w.index, kind: w.sep ? w.sep.kind : '', k: w.sep ? w.sep.k : -1, task: w.sep || null }, extra)); } catch (e) { /* a broken listener must not stop the search */ } } };
    const adaptive = typeof hooks.cap === 'function';
    const skipFor = () => (!adaptive && hooks.sparrowActive && hooks.sparrowActive() ? (k, si) => !!SB.sheetRect(job, si) : null);
    const capNow = (ws) => (adaptive ? hooks.cap() : hooks.sparrowActive && hooks.sparrowActive() ? 1 : ws.length >= 2 ? Math.max(1, Math.floor(ws.length / 2)) : 0);
    const unitsOk = (layout) => { const U = SB.layoutUnits(job, layout); return U.sheets.reduce((s, l) => s + l.length, 0) + U.unplaced.length >= 2; };
    const running = (ws) => ws.filter((w) => w.sep).map((w) => w.sep);
    const next = (b, ws) => plan(b.layout, D.memory, job, { running: running(ws), skip: skipFor() });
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
        D.tasks++;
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
      if (m.type === 'improve') { if (m.result && hooks.offer(m.result)) { w.improved = true; D.ok++; } return; }
      if (m.type === 'separated') {
        if (!w.sep) return;
        const ok = !!(m.ok || w.improved);
        emit('end', w, { ok, improved: !!w.improved });
        report(D.memory, w.sep, ok, m.info);
        w.busy = false; w.sep = null;
        hooks.pump();
      }
    };
    return D;
  }

  const Separate = { _units: unitsOf, _placements: placementsOf, _hostList: hostList, run, plan, tasks, newMemory, report, usable, createDriver, usableArea, search, GAP, CLEAR, QUIET_MS, MAX_FAILS, CAP };
  root.Separate = Separate;
  if (typeof module !== 'undefined' && module.exports) module.exports = Separate;
})(typeof self !== 'undefined' ? self : globalThis);
