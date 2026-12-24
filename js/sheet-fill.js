/* Sheet-by-sheet filling (cfg.sheetFill). The paired search ranks whole layouts by their last sheet, so a badly filled middle
 * sheet costs it almost nothing. This search fills ONE sheet with many part orders, keeps the fullest, freezes it and goes on with
 * the rest; then it reopens the worst sheets together with the last one and refills them; at the end it optimises the normal
 * objective (sheet count, then largest offcut). It only proposes: every layout it reports went through core.adoptLayout.
 *
 *   SheetFill.create(Core, data, engine, queue, opts) -> search, or null when the job is not for it (see reason)
 *       opts: {seed, ms (planned time, turned into a number of evaluations), evals (that number), incumbent, cache}
 *   search.run(n, improve)  up to n more evaluations; improve(layout) for every layout better than all before (and than the
 *                           incumbent). Returns true when the search is finished.
 *   search.best             the best layout so far (the incumbent when nothing beat it)
 * The same job, seed and number of evaluations give the same layouts; the clock is only an outer stop (SAFE x the planned time).
 */
(function (root) {
  'use strict';
  const TIGHT_CALLS = 140; // feasible regions of the beam filler that count as one evaluation (measured, with Clipper2)
  // one run of the beam filler each: how much it favours the parts that are hard to place, and how much chance goes into its
  // choices (measured on the staircase: the mix fills more than any one of them repeated)
  const TIGHT_RUNS = [{ rankHard: 2, scoreHard: 4 }, { rankHard: 2, scoreHard: 4, noise: 0.1 }, { rankHard: 1, scoreHard: 1 },
    { rankHard: 1, scoreHard: 4, noise: 0.05 }, { rankHard: 2, scoreHard: 4, noise: 0.25 }];
  const PUSH_STEPS = 1500, PUSH_COST = 25; // one push: its budget, and what it counts as in evaluations
  const SAFE = 3, EVALS = 1200; // evaluations of one search unless opts.evals or opts.ms say otherwise
  // The app: the first search is a normal one (EVALS), for an early gain; all others get LONG. Staircase, 5 seeds: one long search
  // leaves the last sheet 42-63% full (1200: 63-69%), because every sheet gets more tries.
  const LONG = 7000;
  // b in the value of a part, area x (1 + b x (1 - area / smallest box)): measured on the staircase, 0 and 1 found nine sheets
  // in 10 of 10 seeds; larger b and a forced big anchor part in the first run did worse, so anchors are used on restarts only.
  const BETAS = [0, 1];
  // Planned cost of one evaluation of one sheet in ms, from the job only: calibrated on the staircase and CutNest jobs.
  const sheetMs = (data, parts) => {
    const verts = data.types.reduce((s, t, i) => s + t.rings[0].length * (data.counts ? data.counts[i] : 1), 0);
    return Math.max(2, 8 + 0.4 * parts + 0.004 * verts);
  };

  /* No-fit polygons shared by all engines of a search (nest-core.js, data.geoStore). They differ in how they search, not in
   * the shapes, and worked out most fits two or three times. The oldest go when it gets large (counted in points). */
  function fitStore(limit) {
    const map = new Map(), most = limit || 6000000; // points, 8 bytes each: at most about 50 MB, and the names of the fits
    let size = 0;
    return {
      get(k) {
        const d = map.get(k);
        if (!d) return undefined;
        const out = new Array(d[0]), bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (let r = 0, i = 1; r < out.length; r++) {
          const ring = out[r] = new Array(d[i++]);
          for (let q = 0; q < ring.length; q++) {
            const X = d[i++], Y = d[i++];
            if (X < bb.minX) bb.minX = X; if (X > bb.maxX) bb.maxX = X;
            if (Y < bb.minY) bb.minY = Y; if (Y > bb.maxY) bb.maxY = Y;
            ring[q] = { X, Y };
          }
        }
        out.bb = bb;
        return out;
      },
      set(k, v) {
        let n = 1;
        for (const p of v) n += 1 + 2 * p.length;
        const d = new Int32Array(n);
        let i = 0;
        d[i++] = v.length;
        for (const p of v) { d[i++] = p.length; for (const q of p) { if ((q.X | 0) !== q.X || (q.Y | 0) !== q.Y) return; d[i++] = q.X; d[i++] = q.Y; } }
        if (map.has(k)) size -= map.get(k).length / 2;
        map.set(k, d); size += n / 2;
        for (const [x, y] of map) { if (size <= most) break; map.delete(x); size -= y.length / 2; }
      },
    };
  }

  // names for the shapes in that store; parts drawn alike share one
  function nameShapes(types) {
    const seen = new Map();
    types.forEach((t, i) => {
      if (t.gk) return;
      const k = JSON.stringify([t.rings, !!t.noFill]);
      if (!seen.has(k)) seen.set(k, 't' + i);
      t.gk = seen.get(k);
    });
  }

  /* cfg.bigAngles: more angles for the largest awkward parts that may turn freely (about one part in eight by area times the
   * empty share of its smallest box): angles that lay a long side of the part's hull along a sheet edge or against a long side
   * of another such part, then a 5 degree grid. {type: [deg], contact: {type: n of them that are contact angles}} */
  function bigAngles(data, info) {
    const counts = countsOf(data), parts = counts.reduce((a, b) => a + b, 0);
    const GA = root.GA || (typeof require === 'function' ? require('./ga.js') : null);
    const big = data.types.map((t, i) => i).filter((i) => counts[i] && info[i].hard > 0.15 && GA.freeTurn(data.types[i].orient))
      .sort((a, b) => info[b].area * info[b].hard - info[a].area * info[a].hard || a - b);
    const chosen = [];
    for (let k = 0, n = 0; k < big.length && n < parts * 0.12; n += counts[big[k]], k++) chosen.push(big[k]);
    // long sides of the hull: direction in degrees
    const sides = chosen.map((t) => {
      const h = GA.hull(data.types[t].rings[0]);
      const e = h.map((p, i) => { const q = h[(i + 1) % h.length]; return { len: Math.hypot(q[0] - p[0], q[1] - p[1]), dir: Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI }; });
      const longest = Math.max(...e.map((x) => x.len));
      return e.filter((x) => x.len > 0.35 * longest).sort((a, b) => b.len - a.len).slice(0, 4).map((x) => x.dir);
    });
    const angles = {}, contact = {};
    chosen.forEach((t, k) => {
      const list = [];
      const add = (a) => {
        a = Math.round(((a % 360) + 360) % 360 * 100) / 100 % 360;
        if (a % 90 === 0 || list.some((b) => Math.abs(((a - b + 540) % 360) - 180) < 0.2)) return false;
        list.push(a);
        return true;
      };
      for (const d of sides[k]) for (let q = 0; q < 4; q++) add(q * 90 - d); // along a sheet edge
      for (let j = 0; j < chosen.length && list.length < 40; j++)
        for (const d of sides[k]) for (const e of sides[j].slice(0, 2)) add(e - d + 180); // against a neighbour as drawn
      contact[t] = list.length;
      for (let a = 5; a < 360; a += 5) add(a);
      angles[t] = list;
    });
    return { angles, contact };
  }

  function countsOf(data) { return data.counts || data.types.map(() => 1); }

  // why this search is not used on a job ('' = it is)
  function reason(data, queue) {
    const cfg = data.cfg || {};
    if (cfg.trueShape === false) return 'box nesting';
    if (!queue || queue.length < 2) return 'one sheet';
    const counts = countsOf(data);
    let area = 0, n = 0;
    data.types.forEach((t, i) => { area += t.area * counts[i]; n += counts[i]; });
    const sheet = data.sheets[queue[0]];
    if (!sheet || !(area > 0.98 * sheet.area)) return 'fits one sheet';
    if (n < 4) return 'too few parts';
    return '';
  }

  function create(Core, data, exact, queue, opts) {
    opts = opts || {};
    if (reason(data, queue)) return null;
    const cfg = data.cfg, counts = countsOf(data);
    const hollow = data.types.some((t) => t.rings.length > 1);
    const geo = opts.geo || (cfg.fitStore === false ? undefined : fitStore(cfg.fitStorePoints));
    const input = () => {
      const c = structuredClone({ types: data.types, sheets: data.sheets, counts, cfg });
      for (const t of c.types) delete t._base;
      if (geo) nameShapes(c.types);
      if (geo) c.geoStore = geo;
      if (!hollow) c.cfg.partInPart = false; // no part has a hole: the closed gaps inside a pair are not worth keeping either
      return c;
    };
    // Pairs (the sets engine) help to fill one sheet; with parts in holes the set plan of every new pool would cost too much.
    const holes = cfg.partInPart !== false && data.types.some((t) => t.rings.length > 1);
    const one = input();
    // a smaller geometry cache than the main engine's: this one comes on top of it
    Object.assign(one.cfg, { pairSingles: true, snug: false, patterns: false, nfpCacheVertices: cfg.sheetFillCacheVertices || 700000 });
    if (!holes) Object.assign(one.cfg, { sets: true, setLevels: 1, setBudget: 240, placement: 'box' });
    else one.cfg.sets = false;

    const seed = (opts.seed === undefined ? cfg.seed : opts.seed) | 0;
    let state = (Math.imul(seed + 1, 2654435761) + 12345) >>> 0;
    const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;

    const info = data.types.map((t, i) => {
      let box = Infinity;
      for (let o = 0; o < exact.nOri[i]; o++) {
        const b = exact.prep(i, o).bb;
        box = Math.min(box, (b.maxX - b.minX) * (b.maxY - b.minY) / (Core.SCALE * Core.SCALE));
      }
      return { area: t.area, box, hard: Math.max(0, Math.min(0.9, 1 - t.area / box)) };
    });
    let beta = BETAS[seed % BETAS.length];
    // cfg.partners (js/partners.js): which parts fill each other's empty space; their angles and gains go to the beam filler
    const Mates = cfg.partners && cfg.tightFill ? root.Partners || (typeof require === 'function' ? require('./partners.js') : null) : null;
    // on rough outlines (they only choose; every sheet is checked on the true ones); opts.mates: a table made before
    const rough = () => { const c = input(); Object.assign(c.cfg, { tolerance: Math.max(5, cfg.tolerance || 0), sets: false, patterns: false, snug: false }); return Core.create(c); };
    const mates = Mates ? opts.mates || Mates.table(rough(), data, { ms: cfg.partnerMs, flush: cfg.partnerFlush, cache: opts.pairCache, key: opts.pairKey }) : null;
    const extra = cfg.bigAngles ? bigAngles(data, info) : mates && cfg.partnerAngles !== false ? { contact: {}, angles: Mates.angles(mates, data,
      (t) => Array.from({ length: exact.nOri[t] }, (x, o) => { const p = exact.prep(t, o); return { angle: p.angle, flip: !!p.flip }; }), cfg.partnerAngles || 8) } : null;
    if (extra) one.extraAngles = extra.angles;
    const free = !!extra || (!!cfg.join && (cfg.rotations | 0) >= 4); // parts may sit at any angle
    // cfg.sheetFillTolerance: coarser outlines while filling. The engine only simplifies outward, and every sheet that is kept
    // is checked on the true outlines, so this can cost room but not validity.
    if (cfg.sheetFillTolerance) one.cfg.tolerance = cfg.sheetFillTolerance;
    // opts.clip (cfg.clipper2): Clipper2 for the no-fit polygon unions of the filling engine
    const engine = Core.create({ ...one, geoStore: geo, labCache: opts.clip ? undefined : opts.cache, labClip: opts.clip, labLevel: cfg.sheetFillTolerance || undefined, pairProposals: !holes });
    /* cfg.tightFill (js/tight-fill.js, off): a second way to make candidates for a sheet, a beam search that judges every spot
     * by how much of the outline touches something. cfg.tightMode 'back' (default) uses it when sheets are filled again, after
     * the first layout, so the way to that layout stays as it was; 'all' uses it from the start, 'first' only there. The order
     * search then gets cfg.tightShare of a sheet's budget. The beam works on the filling engine (the same geometry cache) and
     * has its own random stream. Its work is counted in feasible regions looked at, TIGHT_CALLS of them as one evaluation. */
    const Tight = cfg.tightFill ? root.TightFill || (typeof require === 'function' ? require('./tight-fill.js') : null) : null;
    // cfg.join: pairs that fill each other well count as one part in some runs of the beam filler (js/part-roles.js); every run
    // chooses again which ones, so no pair stays joined. The joined outlines need an engine that knows them.
    const Roles = cfg.join || cfg.roleOrder ? root.PartRoles || (typeof require === 'function' ? require('./part-roles.js') : null) : null;
    const joinList = cfg.join && (cfg.rotations | 0) >= 4 && mates && Tight ? Roles.joins(engine, data, mates, { least: cfg.joinLeast }) : [];
    let beamEngine = engine;
    if (joinList.length) {
      const c = input();
      Object.assign(c.cfg, one.cfg, { sets: false });
      if (one.extraAngles) c.extraAngles = one.extraAngles;
      for (const j of joinList) { c.types.push({ rings: j.rings, area: j.area, orient: {}, noFill: true, gk: j.members.map((m) => ['j' + one.types[m.t].gk, m.angle, m.flip ? 1 : 0].join('/')).join('+') }); c.counts.push(0); }
      beamEngine = Core.create({ ...c, geoStore: geo, labClip: opts.clip });
    }
    // cfg.roleOrder: the kinds of part in the order they go on a sheet, as 'LWCRSJ'; earlier kinds are placed first
    const roles = cfg.roleOrder ? data.types.map((t) => Roles.of(t, data.sheets[queue[0]].area)) : null;
    const roleRank = roles && roles.map((r) => Math.max(0, cfg.roleOrder.indexOf(r)));
    const roleBonus = roles && roleRank.map((k) => (cfg.roleWeight === undefined ? 0.3 : cfg.roleWeight) * (1 - k / Math.max(1, cfg.roleOrder.length - 1)));
    // cfg.roleSoft (0..1): the order only shifts a part's weight by this share instead of deciding
    const lean = (t) => weight(t) * (roleRank && cfg.roleSoft ? 1 - cfg.roleSoft * roleRank[t] / Math.max(1, cfg.roleOrder.length - 1) : 1);
    const filler = Tight && Tight.create(Core, data, beamEngine);
    let tightState = (Math.imul(seed + 7, 1597334677) + 1) >>> 0, tightWork = 0, looking = false; // looking: past the first pass
    const tightRandom = () => (tightState = (Math.imul(tightState, 1664525) + 1013904223) >>> 0) / 4294967296;
    // another orientation gene for a part: mostly one of the usual ones, for the parts with more angles also one of those
    function turn(t) {
      const usual = exact.nOri[t], all = engine.nOri[t];
      if (all <= usual || random() < 0.85) return Math.floor(random() * usual);
      const flips = data.types[t].orient && data.types[t].orient.flip ? 2 : 1, near = extra.contact[t] * flips;
      return usual + Math.floor(random() * (near || all - usual));
    }
    // cfg.sizeExp, cfg.addBeta: large and awkward parts count for more, so that the easy ones are left for later sheets
    const topArea = Math.max(...info.map((x) => x.area));
    const value = (t) => info[t].area * (1 + (beta + (cfg.addBeta || 0)) * info[t].hard) * Math.pow(info[t].area / topArea, cfg.sizeExp || 0);
    const weight = (t) => Math.pow(info[t].box, 0.7) * Math.pow(info[t].area, 0.3);

    const parts = [];
    for (let t = 0, id = 0; t < data.types.length; t++) for (let k = 0; k < counts[t]; k++) parts.push({ id: id++, t, r: exact.nOri[t] > 1 ? 1 : 0 });
    const ms = sheetMs(data, parts.length), wanted = opts.ms || cfg.sheetFillMs;
    const total = Math.max(40, opts.evals || (wanted ? Math.round(wanted / ms) : cfg.sheetFillEvals || EVALS));
    const planned = total * ms;
    const stockOf = (si) => data.sheets[si].area;
    const areaOf = (list) => list.reduce((n, p) => n + info[p.t].area, 0);
    const expected = Math.max(2, Math.ceil(areaOf(parts) / (stockOf(queue[0]) * 0.75)));

    let used = 0, best = opts.incumbent || null, improve = null, deadline = 0;
    /* cfg.fillPush: parts that did not fit the fullest sheet are tried again by letting them overlap and pushing the parts
     * apart (js/separate.js, a fill task). Its budget is counted in looks at the clock, not in time, so a run repeats. */
    let pusher = null;
    const Sep = cfg.fillPush ? root.Separate || (typeof require === 'function' ? require('./separate.js') : null) : null;
    function pushCore() {
      if (pusher) return pusher;
      const c = input();
      Object.assign(c.cfg, { sets: false, sepFine: false, sepSets: false, patterns: false, snug: false });
      const instances = [];
      counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
      return (pusher = { core: Core.create(c), job: { types: data.types, sheets: data.sheets, cfg: c.cfg, instances, queue } });
    }
    function push(cand, extras) {
      const P = pushCore();
      if (Sep.usable(P.job)) return null;
      const on = new Set(cand.placements.map((p) => p.id));
      const layout = P.core.adoptLayout([{ si: cand.si, placements: cand.placements }], parts.filter((p) => !on.has(p.id)).map((p) => p.id), queue,
        { counts, anyAngle: free });
      if (!layout) return null;
      let ticks = 0, result = null;
      const start = Date.now(), steps = cfg.fillPushSteps || PUSH_STEPS;
      const clock = () => (Date.now() - start > SAFE * 4000 ? 1e15 : ticks++);
      const task = { kind: 'fill', k: 0, si: cand.si, extras: extras.map((p) => p.id), key: 'push', ms: steps };
      Sep.run(P.core, P.job, { type: 'separate', job: 0, layout, task, sheetQueue: queue, ms: steps, seed: Math.floor(random() * 1e9), bestFitness: layout.fitness },
        (m) => { if (m.result) result = m.result; }, clock);
      stats.pushTicks += ticks; stats.pushMs += Date.now() - start; stats.pushes++;
      used += Math.round((cfg.fillPushCost || PUSH_COST) * steps / PUSH_STEPS); // it takes its share of the planned work
      const sheet = result && result.sheets[0];
      if (!sheet || !extras.every((p) => sheet.placements.some((q) => q.id === p.id))) return null;
      const fixed = exact.fitSheet(flat(sheet), cand.si, { counts, anyAngle: free });
      if (!fixed) return null;
      stats.pushed++;
      const ids = new Set(fixed.map((p) => p.id));
      const list = parts.filter((p) => ids.has(p.id));
      return { si: cand.si, placements: fixed, score: list.reduce((n, p) => n + value(p.t), 0), key: list.map((p) => p.t).sort((a, b) => a - b).join(','), fill: areaOf(list) / stockOf(cand.si), ids };
    }
    // when a sheet is nearly full: the one or two parts left over that would gain the most, if their area still fits
    function* pushed(cands, pool) {
      let cur = cands[0];
      if (!Sep || !cur || cur.fill < 0.55) return cands;
      for (let round = 0; round < (cfg.fillPushRounds || 2); round++) {
        const room = (0.93 - cur.fill) * stockOf(cur.si);
        const left = pool.filter((p) => !cur.ids.has(p.id) && info[p.t].area <= room).sort((a, b) => value(b.t) - value(a.t) || a.id - b.id);
        if (!left.length) break;
        const types = [...new Set(left.map((p) => p.t))];
        const first = left.find((p) => p.t === types[round % types.length]);
        const next = withSecond(first, left, room);
        const got = push(cur, next);
        yield;
        if (got) { cur = got; cands.unshift(got); }
      }
      return cands;
    }
    // the first part, and a second one (half of the tries) while their areas fit together
    function withSecond(first, left, room) {
      const second = random() < 0.5 && left.find((p) => p !== first && info[p.t].area <= room - info[first.t].area);
      return second ? [first, second] : [first];
    }

    const stats = { mateFits: mates ? mates.fits : 0, mateDone: !mates || mates.done, tight: 0, tightWins: 0, pushes: 0, pushed: 0, pushTicks: 0, pushMs: 0, evals: 0, sheets: 0, reopened: 0, gains: 0, offered: 0, rejected: 0 };

    const offer = (v) => {
      if (!v || v.unplaced.length || (best && !(v.fitness < best.fitness - 1e-9))) return false;
      best = v;
      stats.offered++;
      if (improve) improve(v);
      return true;
    };
    const flat = (sheet) => sheet.placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi }));
    // exact check of a whole layout; null when it is not valid (or not better than maxFitness)
    const adopt = (sheets, maxFitness) => exact.adoptLayout(sheets.map((s) => ({ si: s.si, placements: s.placements })), [], queue,
      { counts, anyAngle: free, maxFitness });

    // one mutation of an order: parts to the front part of the order, or another rotation
    function mutate(order) {
      const out = order.slice();
      const moves = 1 + Math.floor(random() * 2);
      for (let k = 0; k < moves; k++) {
        const q = random(), focus = Math.min(out.length, 14);
        const j = Math.floor(random() * (q < 0.4 ? out.length : focus));
        if (q < 0.75) { const [p] = out.splice(j, 1); out.splice(Math.floor(random() * focus), 0, p); }
        else out[j] = { ...out[j], r: turn(out[j].t) };
      }
      return out;
    }

    /* The fullest sheet of kind si that can be made from the pool. Returns up to 3 candidates with different part sets,
     * best first: {si, placements, score, fill, ids}. */
    function* fillSheet(pool, si, budget, anchor, dense) {
      let cur = pool.slice().sort((a, b) => (roleRank && !cfg.roleSoft ? roleRank[a.t] - roleRank[b.t] : 0) || lean(b.t) - lean(a.t) || a.id - b.id);
      if (anchor !== undefined) {
        const big = cur.slice(0, Math.min(cur.length, 8));
        const pick = big[anchor % big.length];
        cur.splice(cur.indexOf(pick), 1); cur.unshift(pick);
      }
      let curScore = -1, last = 0;
      const cands = [];
      const all = pool.reduce((n, p) => n + value(p.t), 0);
      const beam = filler && (mode === 'small' ? dense : mode === 'all' || (mode === 'back') === looking);
      const orders = beam ? Math.max(1, Math.round(budget * share())) : budget;
      for (let i = 0; i < orders; i++) {
        const trial = i ? mutate(cur) : cur;
        const layout = engine.evaluate(trial, [si]);
        used++; stats.evals++;
        const sheet = layout.sheets[0];
        if (sheet) {
          const score = sheet.placements.reduce((n, p) => n + value(p.t), 0);
          const key = sheet.placements.map((p) => p.t).sort((a, b) => a - b).join(',');
          const old = cands.findIndex((c) => c.key === key);
          let ok = true;
          if (old >= 0 ? score > cands[old].score : cands.length < 3 || score > cands[cands.length - 1].score) {
            // checked on its own before it can be kept, so that a frozen sheet is never invalid (a set can graze the spacing
            // by a few microns)
            const fixed = exact.fitSheet(flat(sheet), si, { counts, anyAngle: free });
            ok = !!fixed;
            if (fixed) {
              if (old >= 0) cands.splice(old, 1);
              if (!cands.length || score > cands[0].score) last = i;
              cands.push({ si, placements: fixed, score, key, fill: areaOf(sheet.placements) / stockOf(si), ids: new Set(sheet.placements.map((p) => p.id)) });
              cands.sort((a, b) => b.score - a.score);
              if (cands.length > 3) cands.pop();
            } else stats.rejected++;
          }
          if (ok && score >= curScore) { curScore = score; cur = trial; }
          if (ok && score >= all - 1e-9 && i >= 4) break; // everything is on it
        }
        yield;
        if (i - last > Math.max(24, budget * 0.6) && cands.length) break; // nothing better for a long while
      }
      if (beam) yield* tight(pool, si, cands);
      return yield* pushed(cands, pool);
    }

    // the order search's part of a sheet's budget when the beam fills sheets too
    function share() { return cfg.tightShare !== undefined ? cfg.tightShare : 0.3; }
    const mode = cfg.tightMode || 'back';

    // finished sheets of the beam search join the candidates, under the same rules: several runs that lean differently
    function* tight(pool, si, cands) {
      const values = data.types.map((t, i) => value(i)), hard = info.map((x) => x.hard);
      const runs = cfg.tightRuns || 3;
      for (let k = 0; k < runs; k++) {
        // every run: none, some or most of the pairs joined
        const part = joinList.length ? [0.5, 0, 0.9][k % 3] * cfg.join : 0;
        const joined = part ? joinList.map((j) => (tightRandom() < part ? j : { area: 0, members: [{ t: -1 }, { t: -1 }] })) : undefined;
        yield* beamInto(pool, si, cands, Object.assign({ role: roleBonus, joins: joined, rnd: tightRandom, value: values, hard, mates, reserve: cfg.partnerReserve === undefined ? 0.3 : cfg.partnerReserve, pairStart: cfg.partnerStart !== false && k % 2 === 1, width: cfg.tightWidth || 3,
          perState: cfg.tightPerState || 2 }, TIGHT_RUNS[k % TIGHT_RUNS.length]));
        if (cands.length && cands[0].ids.size === pool.length) break; // everything is on it
      }
      if (cands.length && cands[0].tight) stats.tightWins++;
    }
    function* beamInto(pool, si, cands, opts) {
      const gen = filler.fill(pool.map((p) => ({ id: p.id, t: p.t })), si, opts);
      let step;
      for (;;) {
        const before = filler.calls;
        step = gen.next();
        tightWork += filler.calls - before;
        const units = Math.floor(tightWork / TIGHT_CALLS);
        tightWork -= units * TIGHT_CALLS; used += units; stats.evals += units; stats.tight += units;
        if (step.done) break;
        yield;
      }
      for (const found of step.value) {
        const score = found.placed.reduce((n, p) => n + value(p.t), 0);
        const key = found.placed.map((p) => p.t).sort((a, b) => a - b).join(',');
        const old = cands.findIndex((c) => c.key === key);
        if (old >= 0 ? !(score > cands[old].score) : cands.length >= 3 && !(score > cands[cands.length - 1].score)) continue;
        const fixed = exact.fitSheet(found.placed, si, { counts, anyAngle: free });
        if (!fixed) { stats.rejected++; continue; }
        if (old >= 0) cands.splice(old, 1);
        const list = found.placed;
        cands.push({ si, placements: fixed, score, key, fill: areaOf(list) / stockOf(si), ids: new Set(list.map((p) => p.id)), tight: true });
        cands.sort((a, b) => b.score - a.score);
        if (cands.length > 3) cands.pop();
      }
    }

    // Fill sheets (kinds from sis) until the pool is empty. null: does not fit on these sheets.
    function* fillAll(pool, sis, perSheet, anchor, keep) {
      const sheets = [], alternates = [];
      let left = pool;
      while (left.length) {
        if (sheets.length >= sis.length) return null;
        const need = Math.max(1, Math.ceil(areaOf(left) / (stockOf(sis[sheets.length]) * 0.75)));
        // the last sheets need few tries: there is little to choose from
        const budget = need <= 1 ? Math.max(8, perSheet >> 2) : perSheet;
        /* cfg.smallSheets: the first sheets of a full pass take small parts only (under cfg.smallPart of a sheet, 0.06), while
         * there is plenty of them: small parts together fill a sheet best, as CutNest does on the staircase. */
        const stock = stockOf(sis[sheets.length]);
        const little = keep && sheets.length < (cfg.smallSheets || 0) ? left.filter((p) => info[p.t].area < (cfg.smallPart || 0.06) * stock) : [];
        const dense = areaOf(little) > 1.3 * stock;
        const cands = yield* fillSheet(dense ? little : left, sis[sheets.length], budget, anchor === undefined || sheets.length ? undefined : anchor, dense);
        if (!cands.length) return null;
        sheets.push(cands[0]);
        if (keep) alternates.push(cands.slice(1));
        left = left.filter((p) => !cands[0].ids.has(p.id));
        stats.sheets++;
      }
      return { sheets, alternates };
    }

    // fewer sheets first, then concentration: the sum of the squared fills
    const measure = (sheets) => sheets.reduce((n, s) => n + s.fill * s.fill, 0);
    // with one kind of sheet the emptiest goes last; a mixed queue keeps its order
    const uniform = queue.every((si) => si === queue[0]);
    const emptiestLast = (sheets) => (uniform ? sheets.slice().sort((a, b) => b.fill - a.fill) : sheets);

    // the same stock, packed in other directions: for the last sheet only
    let packers = null;
    const packersOf = () => packers || (packers = [exact, engine].concat(['gravity-y', 'box'].filter((pl) => pl !== cfg.placement).map((pl) => {
      const c = input();
      Object.assign(c.cfg, { placement: pl, sets: false, snug: false, patterns: false });
      return Core.create(c);
    })));

    // push the parts of the last sheet to one side (the normal objective of that sheet decides, a whole-layout check only when it
    // gets better), then let the engine empty a sheet
    function* polish(layout, tries) {
      let cur = layout;
      const tail = cur.sheets[cur.sheets.length - 1];
      let order = tail.placements.map((p) => ({ id: p.id, t: p.t, r: p.r < 0 ? 0 : p.r }))
        .sort((a, b) => weight(b.t) - weight(a.t) || a.id - b.id);
      const P = packersOf();
      const walk = P.map(() => ({ order, score: Infinity }));
      let record = Infinity;
      for (let i = 0; i < tries; i++) {
        const k = i % P.length, w = walk[k];
        const trial = i < P.length ? order : mutate(w.order);
        const one = P[k].evaluate(trial, [tail.si]);
        used++; stats.evals++;
        if (!one.unplaced.length && one.sheets.length === 1 && one.fitness <= w.score) {
          w.order = trial; w.score = one.fitness;
          if (one.fitness < record - 1e-6) {
            record = one.fitness;
            const sheets = cur.sheets.slice(0, -1).map((s) => ({ si: s.si, placements: flat(s) })).concat({ si: tail.si, placements: flat(one.sheets[0]) });
            const v = adopt(sheets, cur.fitness);
            if (v) { cur = v; offer(v); }
          }
        }
        yield;
      }
      if (exact.emptyOffcut && cur.sheets.length > 1) {
        const moved = exact.emptyOffcut(cur, queue, SAFE * 2000, 8);
        const v = moved && adopt(moved.sheets.map((s) => ({ si: s.si, placements: flat(s) })), cur.fitness);
        if (v) { cur = v; offer(v); }
        yield;
      }
      return cur;
    }

    function* search() {
      const perSheet = Math.max(12, Math.round(total * 0.45 / expected));
      let anchor, cycle = 0;
      while (used < total) {
        const built = yield* fillAll(parts, queue, perSheet, anchor, true);
        if (!built) return;
        let sheets = built.sheets;
        let layout = adopt(emptiestLast(sheets));
        if (!layout) return;
        offer(layout);
        looking = true;
        layout = yield* polish(layout, Math.min(16, Math.max(4, total - used)));
        // look back: reopen the worst sheets with the last one, or go on from a second-best sheet
        const alternates = built.alternates;
        let stale = 0, turn = 0;
        while (used < total * (cycle ? 0.92 : 0.85) && stale < 8) {
          const n = sheets.length;
          let next = null, open = null;
          const branches = uniform ? alternates.map((a, i) => (a.length && i < n - 1 ? i : -1)).filter((i) => i >= 0) : [];
          if (turn++ % 3 === 2 && branches.length) {
            const j = branches[Math.floor(random() * branches.length)];
            const alt = alternates[j].shift();
            const head = sheets.slice(0, j);
            const taken = new Set([].concat(...head.map((s) => [...s.ids])));
            if ([...alt.ids].every((id) => !taken.has(id))) {
              const rest = parts.filter((p) => !taken.has(p.id) && !alt.ids.has(p.id));
              const tail = yield* fillAll(rest, queue.slice(j + 1), perSheet, undefined, false);
              if (tail) next = head.concat(alt, tail.sheets);
            }
          } else {
            const order = sheets.map((s, i) => i).sort((a, b) => sheets[a].fill - sheets[b].fill);
            const pick = new Set([order[0]]);
            const size = Math.min(n, turn % 4 === 0 ? 4 : 3);
            if (n > 1) pick.add(order[turn % 2 ? 1 : 1 + Math.floor(random() * (n - 1))]);
            while (pick.size < size) pick.add(order[Math.floor(random() * n)]);
            open = [...pick];
            const pool = parts.filter((p) => open.some((i) => sheets[i].ids.has(p.id)));
            const sis = open.map((i) => sheets[i].si);
            beta = BETAS[Math.floor(random() * BETAS.length)];
            const refill = yield* fillAll(pool, sis, perSheet, undefined, false);
            beta = BETAS[seed % BETAS.length];
            if (refill) next = sheets.filter((s, i) => !pick.has(i)).concat(refill.sheets);
          }
          stats.reopened++;
          const gain = next && (next.length < sheets.length || (next.length === sheets.length && measure(next) > measure(sheets) + 1e-4));
          if (!gain) { stale++; continue; }
          const v = adopt(emptiestLast(next));
          if (!v) { stale++; continue; }
          stale = 0; stats.gains++;
          sheets = next;
          alternates.length = 0;
          if (offer(v) || v.sheets.length <= layout.sheets.length) layout = yield* polish(v, 8);
        }
        yield* polish(layout, Math.max(8, Math.min(Math.round(total * 0.2), total - used)));
        // budget left (stalled): another start from another big part and another weighting
        anchor = seed + 3 * cycle; cycle++;
        beta = BETAS[(seed + cycle) % BETAS.length];
        if (total - used < total * 0.3) break;
      }
    }

    const gen = search();
    let done = false, spent = 0;
    return {
      stats,
      mates,
      total,
      get best() { return best; },
      get done() { return done; },
      set incumbent(v) { if (v && (!best || v.fitness < best.fitness)) best = v; },
      run(n, callback) {
        if (done) return true;
        improve = callback || null;
        const start = Date.now(), until = used + n;
        if (!deadline) deadline = SAFE * planned;
        while (used < until) {
          if (spent + Date.now() - start > deadline || gen.next().done) { done = true; break; }
        }
        spent += Date.now() - start;
        improve = null;
        return done;
      },
    };
  }

  /* The tight search for small jobs (4 to SMALL_JOB parts): the same search with the beam filler (js/tight-fill.js), the partner
   * table (js/partners.js), exact spacing on straight sides and more weight for large parts. It finds close fits, as in a
   * puzzle, that the order search misses; on large jobs it gained nothing. It works on an engine of its own, and everything it
   * finds is checked by the main engine (core) before it is reported. Extra angles only when 4 or more rotations are allowed;
   * a part with its own rotation limit or a grain keeps that. Same interface as create. */
  const SMALL_JOB = 50, TIGHT_EVALS = 1500, PARTNER_MS = 15000;
  const partCount = (data) => (data.instances ? data.instances.length : countsOf(data).reduce((a, b) => a + b, 0));
  const smallJob = (data) => data.cfg.tightSmall !== false && partCount(data) <= SMALL_JOB;
  function createTight(Core, data, core, queue, opts) {
    if (reason(data, queue)) return null;
    // two leanings in turn: parts lined up along their long sides, or only parts that fill each other's hollows (with such pairs joined for a while: cfg.join)
    const lined = (opts.seed & 3) < 2, angles = (data.cfg.rotations | 0) >= 4, counts = countsOf(data);
    const own = structuredClone({ types: data.types, sheets: data.sheets, counts, cfg: data.cfg });
    for (const t of own.types) delete t._base; // outlines grown the other way
    Object.assign(own.cfg, { tightGrow: true, tightFill: true, tightMode: 'all', tightShare: 0.1, sizeExp: 0.7, partners: true, partnerMs: PARTNER_MS,
      edgeAlign: data.cfg.edgeAlign || angles, partnerAngles: angles && lined ? 8 : false, partnerFlush: lined ? undefined : 0, join: angles && !lined ? 1 : 0, allRotations: false, patterns: false, snug: false });
    const geo = opts.geo || (own.cfg.fitStore === false ? undefined : fitStore(own.cfg.fitStorePoints));
    if (geo) nameShapes(own.types);
    if (!own.types.some((t) => t.rings.length > 1)) own.cfg.partInPart = false;
    const search = create(Core, own, Core.create({ ...own, geoStore: geo }), queue, { geo, seed: opts.seed, clip: opts.clip, evals: opts.evals || TIGHT_EVALS, pairCache: opts.pairCache, pairKey: opts.pairKey });
    if (!search) return null;
    let limit = Infinity;
    return {
      stats: search.stats,
      get done() { return search.done; },
      set incumbent(v) { limit = Math.min(limit, v.fitness); search.incumbent = v; },
      run(n, callback) {
        return search.run(n, (v) => {
          const sheets = v.sheets.map((s) => ({ si: s.si, placements: s.placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi })) }));
          const checked = core.adoptLayout(sheets, [], queue, { counts, anyAngle: angles });
          if (!checked || checked.unplaced.length || !(checked.fitness < limit)) return;
          limit = checked.fitness;
          if (callback) callback(checked);
        });
      },
    };
  }

  /* The app's side: which workers fill sheets. A search stays with its worker (w.fillSeed) and runs in slices, so the thread
   * can change hands in between. hooks: {best() -> {layout} | null, post(w, msg), offer(layout), seed (of the first search),
   * threads, cap() -> threads allowed now (null: the default policy), now(), pump()}.
   * Default policy: with 3 or more threads a third of them; with 1 or 2 one worker, and only half the time, so that the
   * other search on that thread goes on. At most a quarter of the threads (at least one) keep a search. */
  const SLICE = 40;
  function createDriver(job, hooks) {
    if (reason(job, job.queue)) return null;
    const now = hooks.now || Date.now;
    // small jobs with 6 threads or more: the tight search and the normal one side by side (they need little memory)
    const small = smallJob(job), side = small && (hooks.threads || 1) >= 6;
    let seeds = 0, freeAt = 0;
    const D = { tasks: 0 };
    D.active = (ws) => ws.filter((w) => w.fill).length;
    D.hasWork = () => !!hooks.best();
    const capNow = (ws) => {
      const c = hooks.cap ? hooks.cap() : null;
      if (c !== null && c !== undefined) return side && c > 0 ? Math.max(2, c) : c;
      if (hooks.threads >= 3) return Math.max(1, Math.floor(ws.length / 3));
      return now() >= freeAt ? 1 : 0;
    };
    // a search holds its own geometry (some hundred MB on a detailed drawing), so only a quarter of the threads ever hold one
    const holders = Math.max(side ? 2 : 1, Math.floor((hooks.threads || 1) / 4));
    D.pump = (ws) => {
      const b = hooks.best();
      if (!b) return;
      const cap = capNow(ws);
      // workers that already hold a search go on with it
      for (const w of ws.slice().sort((a, b2) => (b2.fillSeed !== undefined) - (a.fillSeed !== undefined))) {
        if (D.active(ws) >= cap) break;
        if (w.busy || w.fill || w.sep || w.draining) continue;
        const fresh = w.fillSeed === undefined;
        if (fresh && ws.filter((x) => x.fillSeed !== undefined).length >= holders) continue;
        if (fresh) { // small jobs: the first and then every second search is the tight one
          w.fillTight = small && seeds % 2 === 0;
          w.fillTotal = w.fillTight ? TIGHT_EVALS : seeds ? LONG : 0; w.fillSeed = (hooks.seed | 0) + 1 + seeds++;
        }
        w.busy = w.fill = true; w.fillStart = now(); D.tasks++;
        hooks.post(w, { type: 'fill', seed: w.fillSeed, fresh, evals: SLICE, total: w.fillTotal, tight: w.fillTight || undefined, sheetQueue: job.queue, bestFitness: b.layout.fitness });
      }
    };
    D.onMessage = (w, m) => {
      if (m.type === 'fillImproved') { hooks.offer(m.result); return; }
      w.busy = w.fill = false;
      freeAt = now() + (now() - w.fillStart);
      if (m.done) w.fillSeed = undefined; // the next slice on this worker starts another search
      if (m.error) { w.fillSeed = undefined; freeAt = Infinity; }
      if (hooks.pump) hooks.pump();
    };
    return D;
  }

  /* The tight search for jobs of any size (cfg.tightBatch): the densest sheets of a finished layout stay as they are, the parts of
   * the emptiest ones (up to SMALL_JOB parts, at least two sheets) are nested again by createTight as a job of their own, and the
   * result goes back only when the whole layout gets better. Then the next batch, chosen from the layout as it is by then.
   * opts: {layout, seed, evals (per batch), clip}. run(n, cb) as create; every layout that cb gets was checked by core. */
  function createBatch(Core, data, core, queue, opts) {
    if (reason(data, queue)) return null;
    const counts = countsOf(data), cache = new Map(), limit = opts.parts || SMALL_JOB, evals = opts.evals || 500;
    let state = (Math.imul((opts.seed | 0) + 3, 2654435761) + 977) >>> 0, round = 0, sub = null, best = opts.layout, cur = best, idle = 0; // cur: the layout the batches are cut from
    const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296;
    const geo = fitStore(); // kept from batch to batch
    const stats = { batches: 0, wins: 0, steps: 0, parts: 0 }, seen = new Set();
    const flat = (s) => s.placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi }));
    const fill = (s) => s.placements.reduce((n, p) => n + data.types[p.t].area, 0) / data.sheets[s.si].area;
    // the emptiest sheet and, first the next emptiest, later others that chance picks with a leaning to the emptier ones
    function choose() {
      const order = cur.sheets.map((s, i) => ({ i, f: fill(s), n: s.placements.length })).sort((a, b) => a.f - b.f);
      for (let tries = 0; tries < 12; tries++) {
        const rest = order.slice(1), pick = [order[0]];
        let n = order[0].n;
        const most = 3 + (round + tries) % 3; // three to five sheets
        while (rest.length && pick.length < most) {
          const [q] = rest.splice(round + tries ? Math.floor(random() * random() * rest.length) : 0, 1);
          if (n + q.n <= limit) { pick.push(q); n += q.n; }
        }
        const key = pick.map((p) => cur.sheets[p.i].placements.map((x) => x.id).sort((a, b) => a - b).join()).sort().join('|');
        if (pick.length > 1 && (!seen.has(key) || tries === 11)) { seen.add(key); return pick.map((p) => p.i); }
      }
      return null;
    }
    function next() {
      if (cur !== best && idle >= 6) { cur = best; idle = 0; } // the walk led nowhere
      idle++;
      const pick = choose();
      if (!pick) return false;
      const open = new Set(pick), parts = pick.flatMap((i) => cur.sheets[i].placements);
      const types = [...new Set(parts.map((p) => p.t))].sort((a, b) => a - b), ids = types.map((t) => parts.filter((p) => p.t === t).map((p) => p.id));
      const kinds = pick.map((i) => cur.sheets[i].si), before = cur;
      const job = { types: types.map((t) => { const c = Object.assign({}, data.types[t]); delete c._base; c.gk = 't' + t; return c; }), sheets: data.sheets, counts: ids.map((l) => l.length), cfg: data.cfg };
      const own = Core.create(job); // checks the batch alone; its first ids per type are 0, 1, 2 ...
      const start = []; let k = 0;
      for (const l of ids) { start.push(k); k += l.length; }
      const search = createTight(Core, job, own, kinds, { seed: (opts.seed | 0) + round, evals, clip: opts.clip, geo, pairCache: cache, pairKey: (t) => types[t] });
      round++; stats.batches++; stats.parts += parts.length;
      if (!search) return false;
      sub = { search, take(v, callback) {
        const back = v.sheets.map((s) => ({ si: s.si, placements: flat(s).map((p) => Object.assign(p, { id: ids[p.t][p.id - start[p.t]], t: types[p.t] })) }));
        const frozen = before.sheets.filter((s, i) => !open.has(i)).map((s) => ({ si: s.si, placements: flat(s) }));
        const all = frozen.concat(back).sort((a, b) => fill(b) - fill(a));
        const checked = core.adoptLayout(all, [], queue, { counts, anyAngle: (data.cfg.rotations | 0) >= 4 });
        if (!checked || checked.unplaced.length) return;
        // fuller full sheets are worth going on from, also when the last sheet is no shorter yet; best only ever gets better
        const packed = (l) => l.sheets.reduce((n, s) => n + fill(s) * fill(s), 0);
        if (opts.walk !== false && checked.sheets.length <= cur.sheets.length && packed(checked) > packed(cur) + 1e-3) { cur = checked; idle = 0; stats.steps++; }
        if (!(checked.fitness < best.fitness - 1e-9)) return;
        best = cur = checked; idle = 0; stats.wins++;
        if (callback) callback(checked);
      } };
      return true;
    }
    return {
      stats, cache,
      get best() { return best; },
      get done() { return false; },
      set incumbent(v) { if (v && v.fitness < best.fitness) best = cur = v; }, // the batch at work goes on; it was cut from an older layout
      run(n, callback) {
        if (!sub && !next()) return true;
        if (sub.search.run(n, (v) => sub.take(v, callback))) sub = null;
        return false;
      },
    };
  }

  const SheetFill = { create, createBatch, createTight, createDriver, reason, sheetMs };
  root.SheetFill = SheetFill;
  if (typeof module !== 'undefined' && module.exports) module.exports = SheetFill;
})(typeof self !== 'undefined' ? self : globalThis);
