/* Genetic algorithm over part order + orientation genes (same scheme as SVGnest/Deepnest).
 *
 * instances: [{id, t, area, nOri?, nBase?}]. nOri is how many orientations the part's type has (its own
 * rotation count, times 2 when it may be mirrored, plus the edge-aligned angles with
 * cfg.edgeAlign: use GA.orientationCount(orient, rotations, rings, edgeAlign) or the engine's
 * core.nOri[t]); without it opts.rotations is used.
 * opts: {rotations, population, mutation, restartAfter?, largestFirst?, splitGenes?, seedGene?}
 * patterns: how many pattern candidates core.patterns() found; the first three start as individuals of their own
 * (ind.pat = k: that pattern goes on the first sheet first, see evaluate(..., pat) in nest-core.js). Pattern genes that
 * do not beat the reference individual in the first generation are dropped again (see next).
 * seedGene: every individual also has seed (true: the parts of the layout as drawn start on the first
 * sheet as drawn, see data.seeds in nest-core.js); the second individual has it, newcomers sometimes.
 * The first individual is the reference: largest first, every set of the plan kept (no split genes,
 * no seed: seeded parts leave their sets), so the search starts from the planner's sets and has to
 * beat them.
 * splitGenes: every part also gets a gene sp[id] (true: the set it would join is broken up in this
 * layout, see cfg.sets in nest-core.js); rare at random, mutated and crossed like the others.
 * largestFirst: the order stays sorted by area, largest first (parts of equal area may swap);
 * only the orientation genes evolve.
 * nBase: the first nBase orientations are the regular ones; the ones after them are extras (the
 * symmetry steps, see rotationPeriod, and orient.fillAngles: fine angles for parts with many copies).
 * A single gene picks an extra in EXTRA_RATE of its changes; the copies of a type are also turned
 * to an extra all together. Many copies of one part usually pack best in one regular pattern, all at the same
 * angle, which random genes hardly ever produce: for every type with UNIFORM_MIN copies or more the
 * search also tries "every copy at orientation k" for each k (queued seeds, see next) and, as a
 * mutation, turns all copies of a type to one orientation. */
(function (root) {
  'use strict';
  function GA(instances, opts) {
    opts = opts || {};
    this.instances = instances;   // [{id, t, area, nOri}]
    this.nRot = Math.max(1, opts.rotations | 0);
    this.size = Math.max(2, opts.population | 0);
    this.mut = Math.max(0, Math.min(1, (opts.mutation || 10) / 100));
    this.largestFirst = !!opts.largestFirst;
    this.splitGenes = !!opts.splitGenes;
    this.seedGene = !!opts.seedGene;
    this.patterns = Math.max(0, opts.patterns | 0); // pattern candidates (core.patterns): ind.pat = k puts candidate k on the first sheet first
    this.generation = 0;
    this.restartAfter = Math.max(3, opts.restartAfter | 0 || 8); // generations without improvement
    this.stale = 0;
    this.restarts = 0;
    this.heat = 0;          // see updateHeat
    this.coldRestarts = 0;  // restarts since the last improvement
    this.events = [];       // [{gen, heat}] when the heat changes (the progress graph shows them)
    this.nOri = {};
    this.nBase = {};
    this.area = {};
    for (const i of instances) {
      this.nOri[i.id] = Math.max(1, (i.nOri | 0) || this.nRot);
      this.nBase[i.id] = Math.max(1, Math.min(this.nOri[i.id], (i.nBase | 0) || this.nOri[i.id]));
      this.area[i.id] = +i.area || 0;
    }
    // types with many copies (largest total area first): their copies can be turned together
    const byType = new Map();
    for (const i of instances) { if (i.t === undefined) continue; if (!byType.has(i.t)) byType.set(i.t, []); byType.get(i.t).push(i.id); }
    this.groups = [...byType.values()].filter((ids) => ids.length >= GA.UNIFORM_MIN && this.nOri[ids[0]] > 1)
      .sort((a, b) => b.length * this.area[b[0]] - a.length * this.area[a[0]]);
    const base = { order: instances.slice().sort((a, b) => b.area - a.area).map((i) => i.id), rot: {}, sp: {} };
    for (const i of instances) base.rot[i.id] = 0;
    // nothing to search: one orientation per part and the order is fixed (or a single part)
    const anyOri = instances.some((i) => this.nOri[i.id] > 1);
    let anySwap = !this.largestFirst && instances.length > 1;
    if (this.largestFirst) for (let k = 0; k + 1 < base.order.length; k++) if (this.sameArea(base.order[k], base.order[k + 1])) anySwap = true;
    this.trivial = !anyOri && !anySwap;
    // "every copy of a type at orientation k": queued, they join the population first
    this.seeds = [];
    for (const ids of this.groups) {
      for (let k = 1; k < this.nOri[ids[0]] && this.seeds.length < GA.SEEDS_MAX; k++) {
        const c = this.clone(base);
        for (const id of ids) c.rot[id] = k;
        this.seeds.push(c);
      }
    }
    this.population = [base];
    // one individual per pattern (3 at most), right after the reference and before the seed individual:
    // a human-style lattice is hard to reach by order mutations, so it must be in the first generation
    for (let k = 0; k < Math.min(3, this.patterns); k++) { const p = this.clone(base); p.pat = k; this.population.push(p); }
    if (this.seedGene) { const s = this.clone(base); s.seed = true; this.population.push(s); }
    if (opts.neighbors && this.population.length < this.size && !this.trivial) {
      const c = this.clone(base);
      c.neighbors = true;
      this.population.push(c);
    }
    if (opts.geometryJob && !this.largestFirst && !this.trivial && this.population.length < this.size) {
      this.population.push(GA.geometrySeed(opts.geometryJob, this.clone(base)));
      const {cfg,types} = opts.geometryJob;
      if (cfg.preRotate && cfg.rotations === 4 && cfg.sets === false && this.population.length < this.size) {
        const c = this.clone(base);
        for (const {id} of instances) c.rot[id] = this.nOri[id] > 1 ? 1 : 0;
        c.pair = true;
        this.population.push(c);
      }
    }
    while (this.population.length < this.size && this.seeds.length) this.population.push(this.seeds.shift());
    while (this.population.length < this.size) this.population.push(this.mutate(base, Math.max(this.mut, 0.3)));
  }
  GA.geometryJob = job => {
    const {cfg,queue,types}=job;
    if (!cfg.geometrySeed || !cfg.trueShape || !queue.length) return null;
    if (queue.length>=2 && types.length>=12 && types.every(t=>t.rings[0].length>=10)) return job;
    if (types.length<24) return null;
    if (queue.length>=5) return job;
    return types.every(t=>{
      const r=t.rings[0];
      return t.rings.length===1 && r.length<=12 &&
        r.every(([x,y],i)=>x===r[(i+1)%r.length][0] || y===r[(i+1)%r.length][1]);
    }) ? job : null;
  };
  GA.tryNeighbors = ({ cfg, queue, types }) => queue.length >= 5 && types.length >= 24 &&
    cfg.trueShape && !cfg.edgeMatch && !cfg.allRotations && cfg.placement === 'gravity';
  // One alternative order. Slender irregular pieces and wedges go first,
  // rectangular rows later, narrow fillers last. Only score listed angles.
  GA.geometrySeed = function (job, child) {
    const { cfg, types, sheets, queue, instances } = job, sheet = sheets[queue[0]];
    const profiles = new Map(), previous = new Map();
    function profile(t) {
      if (profiles.has(t)) return profiles.get(t);
      const ty = types[t], hull = GA.hull(ty.rings[0]);
      const edges = GA.hullEdges(ty.rings[0], { all: true }).sort((a,b) => b.len-a.len);
      const list = GA.orientationList(ty.rings, ty.orient || {}, cfg.rotations, !!cfg.edgeAlign, GA.symmetryOpts(cfg));
      const poses = [];
      list.forEach(({angle, flip}, r) => {
        const a = angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        let l = Infinity, b = Infinity, h = -Infinity, u = -Infinity;
        for (const [px,y] of hull) {
          const x = flip ? -px : px, X = x*c-y*s, Y = x*s+y*c;
          l = Math.min(l,X); h = Math.max(h,X); b = Math.min(b,Y); u = Math.max(u,Y);
        }
        const w = h-l, height = u-b;
        if (w > sheet.bbW || height > sheet.bbH) return;
        const dominant = edges[0]?.dir || 0;
        const dir = (flip ? 180-dominant : dominant) + angle;
        poses.push({ r, w, height, box: w*height, dir });
      });
      poses.sort((a,b) => a.box-b.box);
      const p = poses[0], fill = p ? ty.area/p.box : 0;
      const thin = p && Math.max(p.w,p.height) > 3*Math.min(p.w,p.height);
      const family = fill > 0.9 ? (thin ? 'strip' : 'row') : thin ? 'rail' : 'wedge';
      const weight = { rail: 1.4, wedge: 1.15, row: 1, strip: 0.7 }[family];
      const result = { family, poses, priority: ty.area*weight };
      profiles.set(t, result);
      return result;
    }
    const of = id => profile(instances[id].t);
    child.order.sort((a,b) => of(b).priority-of(a).priority);
    for (const id of child.order) {
      const { family, poses } = of(id);
      if (!poses.length) continue;
      const prev = previous.get(family);
      let best = Infinity;
      for (const p of poses) {
        const edge = prev ? Math.cos((p.dir-prev.dir)*Math.PI/180) : 0;
        const score = p.box/poses[0].box + (family === 'row' || family === 'strip'
          ? 0.3*p.height/sheet.bbH : 0.2*edge + 0.1*Math.abs(Math.sin(p.dir*Math.PI/90)));
        if (score < best) { best = score; child.rot[id] = p.r; previous.set(family,p); }
      }
    }
    return child;
  };
  GA.EXTRA_RATE = 0.2; // share of single-gene changes that may pick an extra orientation
  GA.UNIFORM_MIN = 4; // copies of a type before its copies are also turned together
  GA.SEEDS_MAX = 120;
  GA.prototype.rand = function (n) { return Math.floor(Math.random() * n); };
  GA.prototype.sameArea = function (a, b) {
    const x = this.area[a], y = this.area[b];
    return Math.abs(x - y) <= 1e-9 * Math.max(Math.abs(x), Math.abs(y), 1);
  };
  GA.prototype.clone = function (ind) { const c = { order: ind.order.slice(), rot: Object.assign({}, ind.rot), sp: Object.assign({}, ind.sp) }; if (ind.neighbors) c.neighbors = true; if (ind.seed) c.seed = true; if (ind.pat !== undefined) c.pat = ind.pat; return c; };
  /* Stagnation help: the best individual again, with the parts in ids (instance ids, e.g. the ones
   * stranded on the last sheet) moved to the front of the order, so they are placed first, before the
   * gaps of the earlier sheets are used up. It is queued like the other seeds and enters the next
   * generation. Not queued twice for the same front and the same best fitness. */
  GA.prototype.promote = function (ids) {
    let el = null;
    for (const p of this.population) if (p.fitness !== undefined && (!el || p.fitness < el.fitness)) el = p;
    if (!el) return false;
    const front = el.order.filter((i) => ids.has(i));
    if (!front.length || front.length === el.order.length) return false;
    const sig = front.join(',') + '|' + el.fitness;
    if (sig === this.promoted) return false;
    this.promoted = sig;
    const c = this.clone(el);
    if (this.largestFirst) { // the order stays sorted by area: the ids go first among parts of equal area only
      c.order = [];
      for (let s = 0; s < el.order.length;) {
        let e = s + 1;
        while (e < el.order.length && this.sameArea(el.order[s], el.order[e])) e++;
        const run = el.order.slice(s, e);
        c.order.push(...run.filter((i) => ids.has(i)), ...run.filter((i) => !ids.has(i)));
        s = e;
      }
      if (c.order.every((id, i) => id === el.order[i])) return false; // nothing moves
    } else c.order = front.concat(el.order.filter((i) => !ids.has(i)));
    this.seeds.unshift(c); // ahead of the orientation seeds still queued: it joins the next generation
    return true;
  };
  GA.prototype.mutate = function (ind, rate) {
    const c = this.clone(ind);
    const r = rate === undefined ? this.mut : rate;
    for (let i = 0; i < c.order.length; i++) {
      if (Math.random() < r && i + 1 < c.order.length && (!this.largestFirst || this.sameArea(c.order[i], c.order[i + 1]))) {
        const t = c.order[i]; c.order[i] = c.order[i + 1]; c.order[i + 1] = t;
      }
      const id = c.order[i], n = Math.random() < GA.EXTRA_RATE ? this.nOri[id] : this.nBase[id];
      if (Math.random() < r && n > 1) c.rot[id] = this.rand(n);
      if (this.splitGenes && Math.random() < r * 0.1 * (1 + 3 * this.heat)) c.sp[c.order[i]] = !c.sp[c.order[i]];
    }
    if (this.seedGene && Math.random() < r * 0.2) c.seed = !c.seed;
    // pattern gene: clone() copied it; drop it 20% of the time so the child can also explore without it
    if (c.pat !== undefined && Math.random() >= 0.8) delete c.pat;
    // all copies of one type to one orientation: the one of a random copy, or any of the type's
    if (this.groups.length && Math.random() < Math.min(0.5, 2 * r)) {
      const ids = this.groups[this.rand(this.groups.length)];
      const k = Math.random() < 0.5 ? c.rot[ids[this.rand(ids.length)]] : this.rand(this.nOri[ids[0]]);
      for (const id of ids) c.rot[id] = k;
    }
    return c;
  };
  // (orders of two largest-first parents are both sorted by area, so the child's order is too)
  GA.prototype.mate = function (a, b) {
    const cut = Math.round(Math.min(Math.max(Math.random(), 0.1), 0.9) * (a.order.length - 1));
    const mk = (p, q) => {
      const head = p.order.slice(0, cut);
      const seen = new Set(head);
      const order = head.concat(q.order.filter((id) => !seen.has(id)));
      const rot = {}, sp = {};
      for (const id of order) { const s = seen.has(id) ? p : q; rot[id] = s.rot[id]; if (s.sp && s.sp[id]) sp[id] = true; }
      const kid = { order, rot, sp };
      if (p.neighbors) kid.neighbors = true;
      if (p.seed) kid.seed = true;
      if (p.pat !== undefined && Math.random() < 0.8) kid.pat = p.pat; // the pattern follows the parent of the head (as seed)
      return kid;
    };
    if (this.largestFirst) { // the order hardly matters here: uniform crossover of the genes
      const ka = this.clone(a), kb = this.clone(b);
      if (ka.pat !== undefined && Math.random() >= 0.8) delete ka.pat;
      if (kb.pat !== undefined && Math.random() >= 0.8) delete kb.pat;
      for (const id of a.order) if (Math.random() < 0.5) { ka.rot[id] = b.rot[id]; kb.rot[id] = a.rot[id]; ka.sp[id] = !!(b.sp && b.sp[id]); kb.sp[id] = !!(a.sp && a.sp[id]); }
      return [ka, kb];
    }
    return [mk(a, b), mk(b, a)];
  };
  GA.prototype.pick = function (exclude) {
    // rank-weighted roulette (population sorted best first)
    const pop = this.population.filter((p) => p !== exclude);
    const w = 1 / pop.length;
    let r = Math.random(), lower = 0, weight = 2 * w;
    for (let i = 0; i < pop.length; i++) {
      const upper = lower + weight;
      if (r > lower && r < upper) return pop[i];
      lower = upper;
      weight = Math.max(0, 2 * w * ((pop.length - i - 1) / pop.length));
    }
    return pop[0];
  };
  // a fresh random individual: shuffled order (largest first: shuffled among equal areas only),
  // random orientations
  GA.prototype.random = function (spRate) {
    let order;
    if (this.largestFirst) {
      order = this.instances.slice().sort((a, b) => b.area - a.area).map((i) => i.id);
      for (let s = 0; s < order.length;) { // shuffle each run of equal areas
        let e = s + 1;
        while (e < order.length && this.sameArea(order[s], order[e])) e++;
        for (let i = e - 1; i > s; i--) { const j = s + this.rand(i - s + 1); const t = order[i]; order[i] = order[j]; order[j] = t; }
        s = e;
      }
    } else {
      order = this.instances.map((i) => i.id);
      for (let i = order.length - 1; i > 0; i--) { const j = this.rand(i + 1); const t = order[i]; order[i] = order[j]; order[j] = t; }
    }
    const rot = {}, sp = {};
    for (const id of order) { const n = Math.random() < GA.EXTRA_RATE ? this.nOri[id] : this.nBase[id]; rot[id] = n > 1 ? this.rand(n) : 0; }
    const q = spRate === undefined ? 0.01 : spRate;
    if (this.splitGenes) for (const id of order) if (Math.random() < q) sp[id] = true;
    const ind = { order, rot, sp };
    if (this.seedGene && Math.random() < 0.3) ind.seed = true;
    return ind;
  };
  /* Heat (0..3): how long the search has gone without a better layout. Every half restart period
   * without progress raises it one step (and it stays up over restarts); the first improvement
   * resets it. Hotter means bigger steps: a higher mutation rate, more set-breaking (split genes)
   * and, at restarts, newcomers that break many sets. */
  GA.prototype.updateHeat = function () {
    const half = Math.max(2, Math.ceil(this.restartAfter / 2));
    const h = Math.min(3, this.coldRestarts + Math.floor(this.stale / half));
    if (h !== this.heat) this.events.push({ gen: this.generation, heat: h });
    this.heat = h;
  };
  GA.prototype.rate = function () { return Math.min(0.6, this.mut * (1 + this.heat)); };
  GA.prototype.next = function () {
    // first generation, patterns: a pattern gene whose layout is not better than the reference individual's (the
    // reference is still first: nothing is sorted yet) is dropped, so a weak pattern takes a place in the first
    // generation only and its offspring do not carry it on
    if (this.generation === 0 && this.patterns) {
      const ref = this.population[0];
      if (ref && ref.fitness !== undefined) for (const p of this.population) if (p.pat !== undefined && !(p.fitness < ref.fitness - 1e-9)) delete p.pat;
    }
    this.population.sort((a, b) => a.fitness - b.fitness);
    const elite = this.population[0];
    // stagnation: the population has collapsed around one layout (a local optimum, e.g. a puzzle
    // half assembled the wrong way). Keep the best, refill the rest with new random layouts.
    // With a fixed order only the orientations are searched: refill with mostly small changes of
    // the best (a few genes) and some random ones.
    if (this.bestFit === undefined || elite.fitness < this.bestFit - 1e-9) { this.bestFit = elite.fitness; this.stale = 0; this.coldRestarts = 0; } else this.stale++;
    if (this.stale >= this.restartAfter) {
      this.stale = 0;
      this.restarts++;
      this.coldRestarts++;
      this.updateHeat();
      // hotter restarts: part of the newcomers break sets (25% / 50% / all of their parts' sets)
      const spRate = this.splitGenes && this.heat ? [0.01, 0.25, 0.5, 1][this.heat] : 0.01;
      const np = [elite];
      while (np.length < this.size && this.seeds.length) np.push(this.seeds.shift());
      while (np.length < this.size) {
        const k = np.length % 3;
        if (this.largestFirst) np.push(k === 0 ? this.random(spRate) : this.mutate(elite, k === 1 ? 0.15 : 0.5));
        else np.push(k === 0 ? this.mutate(elite, 0.5) : this.random(k === 1 ? spRate : 0.01));
      }
      this.population = np;
      this.generation++;
      return;
    }
    this.updateHeat();
    const np = [elite];
    while (np.length < this.size && this.seeds.length) np.push(this.seeds.shift()); // queued seeds first
    const r = this.rate();
    while (np.length < this.size) {
      const a = this.pick(), b = this.pick(a);
      const kids = this.mate(a, b);
      np.push(this.mutate(kids[0], r));
      if (np.length < this.size) np.push(this.mutate(kids[1], r));
    }
    this.population = np;
    this.generation++;
  };
  /* Orientation lists (pure, shared by the engine in the workers and the UI thread, so both agree
   * on the number of genes per part type). */

  // convex hull of [[x, y], ...], counter-clockwise (monotone chain)
  GA.hull = function (pts) {
    const P = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (P.length < 3) return P;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], hi = [];
    for (const p of P) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p) <= 0) hi.pop(); hi.push(p); }
    lo.pop(); hi.pop();
    return lo.concat(hi);
  };
  // edges of the convex hull of a ring: [{a, b, len, dir}] (dir in degrees, CCW hull, outside on
  // the right of a -> b). opts: minFrac (share of the hull perimeter, default 0.08), max (default
  // 6), minLen (absolute), all (every edge, no parallel dedupe, hull order)
  GA.hullEdges = function (ring, opts) {
    opts = opts || {};
    const H = GA.hull(ring);
    const E = [];
    let per = 0;
    for (let i = 0; i < H.length; i++) {
      const a = H[i], b = H[(i + 1) % H.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      per += len;
      if (len > 0) E.push({ a, b, len, dir: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI });
    }
    if (opts.all) return E.filter((e) => !(e.len < (opts.minLen || 0)));
    const minLen = Math.max(opts.minLen || 0, (opts.minFrac === undefined ? 0.08 : opts.minFrac) * per);
    const max = opts.max || 6;
    const out = [];
    for (const e of E.slice().sort((x, y) => y.len - x.len)) {
      if (e.len < minLen || out.length >= max) break;
      if (out.some((o) => { const d = (((o.dir - e.dir) % 180) + 180) % 180; return Math.min(d, 180 - d) < 0.25; })) continue;
      out.push(e);
    }
    return out;
  };
  const norm360 = (a) => { a = ((a % 360) + 360) % 360; a = Math.round(a * 100) / 100; return a >= 360 ? 0 : a; };

  /* Symmetry of a part, about the centroid of its outline: {k, axis}. k is the rotational order
   * (turning by 360 / k gives the same shape; Infinity: a circle, with only concentric circular
   * holes), axis one mirror axis in degrees (null: chiral; the others are axis + j * 180 / k).
   * Every symmetry maps the vertices and edge midpoints of every ring onto the boundary within a
   * tolerance of 0.15% of the part's size (curve flattening stays well within that); a shape that
   * is only nearly symmetric loses at most an orientation that differs by that little, the layout
   * is always computed with the exact shape. rings: [[x, y], ...] outline first; with holes
   * (opts.holes) they must be symmetric too. Cached per rings array. */
  const symCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  GA.symmetry = function (rings, opts) {
    const holes = !(opts && opts.holes === false);
    const ck = holes ? 'h' : 'o';
    if (symCache && rings && typeof rings === 'object') { const c = symCache.get(rings); if (c && c[ck]) return c[ck]; }
    const res = detectSymmetry(rings, holes);
    if (symCache && rings && typeof rings === 'object') { const c = symCache.get(rings) || {}; c[ck] = res; symCache.set(rings, c); }
    return res;
  };
  function detectSymmetry(rings, holes) {
    const none = { k: 1, axis: null };
    if (!rings || !rings[0] || rings[0].length < 3) return none;
    const R = (holes ? rings : [rings[0]]).filter((r) => r && r.length >= 2);
    const outer = R[0];
    // area centroid of the outline (any symmetry of the part keeps it in place)
    let A = 0, cx = 0, cy = 0;
    for (let i = 0; i < outer.length; i++) {
      const p = outer[i], q = outer[(i + 1) % outer.length];
      const w = p[0] * q[1] - q[0] * p[1];
      A += w; cx += (p[0] + q[0]) * w; cy += (p[1] + q[1]) * w;
    }
    if (Math.abs(A) < 1e-12) return none;
    cx /= 3 * A; cy /= 3 * A;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of outer) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    const size = Math.hypot(x1 - x0, y1 - y0);
    const tol = Math.max(1e-6, 0.0015 * size);
    // polar view of the rings around the centroid
    const polar = (r) => r.map((p) => { const dx = p[0] - cx, dy = p[1] - cy; return { r: Math.hypot(dx, dy), a: Math.atan2(dy, dx) * 180 / Math.PI }; });
    // a circle: the outline's points all at one radius (and many of them), every hole a
    // concentric circle as well
    const isCircle = (r, needCentre) => {
      if (r.length < 12) return false;
      let mx = 0, sx = 0, sy = 0;
      for (const p of r) { sx += p[0]; sy += p[1]; }
      if (needCentre && Math.hypot(sx / r.length - cx, sy / r.length - cy) > tol) return false;
      const P = polar(r);
      let lo = Infinity, hi = 0;
      for (const p of P) { if (p.r < lo) lo = p.r; if (p.r > hi) hi = p.r; mx = Math.max(mx, p.r); }
      return hi - lo <= Math.max(tol, 0.005 * mx);
    };
    if (isCircle(outer, false) && R.slice(1).every((h) => isCircle(h, true))) return { k: Infinity, axis: 0 };

    // segments of all rings in a uniform grid, for "is this point on the boundary" queries
    const segs = [];
    for (const r of R) for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; if (p[0] !== q[0] || p[1] !== q[1]) segs.push([p[0], p[1], q[0], q[1]]); }
    const G = Math.max(4, Math.min(64, Math.ceil(Math.sqrt(segs.length))));
    const cw = Math.max((x1 - x0) / G, (y1 - y0) / G, 1e-9);
    const grid = new Map();
    const cell = (x, y) => Math.floor((x - x0) / cw) + ',' + Math.floor((y - y0) / cw);
    for (let s = 0; s < segs.length; s++) {
      const g = segs[s];
      const ia = Math.floor((Math.min(g[0], g[2]) - tol - x0) / cw), ib = Math.floor((Math.max(g[0], g[2]) + tol - x0) / cw);
      const ja = Math.floor((Math.min(g[1], g[3]) - tol - y0) / cw), jb = Math.floor((Math.max(g[1], g[3]) + tol - y0) / cw);
      for (let i = ia; i <= ib; i++) for (let j = ja; j <= jb; j++) { const key = i + ',' + j; let L = grid.get(key); if (!L) grid.set(key, (L = [])); L.push(s); }
    }
    const tol2 = tol * tol;
    const onBoundary = (x, y) => {
      const L = grid.get(cell(x, y));
      if (!L) return false;
      for (const s of L) {
        const g = segs[s], dx = g[2] - g[0], dy = g[3] - g[1], l = dx * dx + dy * dy;
        let t = l ? ((x - g[0]) * dx + (y - g[1]) * dy) / l : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = g[0] + t * dx - x, ey = g[1] + t * dy - y;
        if (ex * ex + ey * ey <= tol2) return true;
      }
      return false;
    };
    // test points: vertices and edge midpoints, relative to the centroid
    const pts = [];
    for (const r of R) for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; pts.push([p[0] - cx, p[1] - cy], [(p[0] + q[0]) / 2 - cx, (p[1] + q[1]) / 2 - cy]); }
    // a rotation by deg (mirror false) or a reflection in the axis at deg (mirror true)
    const maps = (deg, mirror) => {
      const t = (mirror ? 2 * deg : deg) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
      for (const p of pts) {
        const x = mirror ? p[0] * c + p[1] * s : p[0] * c - p[1] * s;
        const y = mirror ? p[0] * s - p[1] * c : p[0] * s + p[1] * c;
        if (!onBoundary(x + cx, y + cy)) return false;
      }
      return true;
    };
    // candidates: the outline vertex farthest from the centroid must land on another one as far
    const P = polar(outer);
    let v = 0;
    for (let i = 1; i < P.length; i++) if (P[i].r > P[v].r) v = i;
    const rot = [], mir = [];
    for (let i = 0; i < P.length; i++) {
      if (Math.abs(P[i].r - P[v].r) > tol) continue;
      const d = ((P[i].a - P[v].a) % 360 + 360) % 360;
      if (d > 0.05 && d < 359.95) rot.push(d);
      mir.push((((P[i].a + P[v].a) / 2) % 180 + 180) % 180);
    }
    // the smallest rotation that maps the shape onto itself generates all others (a turn too small
    // to move the far vertex clearly beyond the tolerance proves nothing: skip it)
    let k = 1;
    const minTurn = (8 * tol / Math.max(P[v].r, 1e-12)) * 180 / Math.PI;
    for (const d of rot.sort((a, b) => a - b)) {
      if (d < minTurn || 360 - d < minTurn) continue;
      const n = Math.round(360 / d);
      if (n < 2 || n > 720 || Math.abs(360 / n - d) > Math.min(0.05, 0.02 * d)) continue;
      if (maps(360 / n, false)) { k = n; break; }
    }
    let axis = null;
    const seen = [];
    for (const m of mir) {
      if (seen.some((s) => { const e = Math.abs(s - m) % 180; return Math.min(e, 180 - e) < 0.05; })) continue;
      seen.push(m);
      if (maps(m, true)) { axis = Math.round(m * 1000) / 1000; if (axis >= 180) axis -= 180; break; }
    }
    return { k, axis };
  }

  /* Canonical key of an orientation: two orientations with the same key give the same shape (up to
   * a translation), so only the first needs to be tried. sym: GA.symmetry; opts.bbox: parts are
   * nested as their bounding boxes (180 degrees and mirroring never change those); grain (part
   * grain, degrees or null): only symmetries that keep the grain direction count, so a sheet's
   * grain filter keeps the same choices. */
  GA.orientationKey = function (angle, flip, sym, opts) {
    opts = opts || {};
    const g = opts.grain === null || opts.grain === undefined || opts.grain === '' || !isFinite(+opts.grain) ? null : +opts.grain;
    const k0 = sym ? sym.k : 1;
    let a = +angle, fl = !!flip;
    if (fl && sym && sym.axis !== null && sym.axis !== undefined) {
      // a mirror axis at theta: mirrored = turned by 180 - 2 theta. Pick an axis that keeps the grain
      // (parallel or square to it)
      let th = null;
      if (g === null) th = sym.axis;
      else if (k0 === Infinity) th = g;
      else for (let j = 0; j < k0 && th === null; j++) {
        const c = sym.axis + j * 180 / k0, e = (((c - g) % 90) + 90) % 90;
        if (Math.min(e, 90 - e) < 0.05) th = c;
      }
      if (th !== null) { a += 180 - 2 * th; fl = false; }
    }
    // bounding boxes: mirroring at a gives the box of the part turned by -a (grain: not the same)
    if (fl && opts.bbox && g === null) { a = -a; fl = false; }
    let k = k0;
    if (opts.bbox) k = k === Infinity ? Infinity : (k % 2 ? 2 * k : k);
    if (g !== null) k = (k === Infinity || k % 2 === 0) ? 2 : 1; // only half turns keep the grain
    if (k === Infinity) a = 0;
    else {
      const step = 360 / k;
      a = ((a % step) + step) % step;
      if (step - a < 0.005) a = 0;
    }
    return (fl ? 'm' : 'r') + (Math.round(a * 100) / 100).toFixed(2);
  };
  /* The orientations {angle, flip} of a part type, in gene order: angles (360 / n) * i for n =
   * orient.rotations || rotations, then the mirrored copies when orient.flip. With edgeAlign
   * (and n > 1) the angles that turn a significant convex-hull edge of the outline (see
   * hullEdges) parallel to one of the n directions follow (k * 360 / n - edge direction, rounded to
   * 0.01 degrees, unless within 0.25 degrees of one already listed), first unmirrored, then
   * mirrored. rings[0] is the outline in part coordinates.
   * Orientations that give the same shape as an earlier one (the part's symmetry, see
   * GA.symmetry / GA.orientationKey) are left out: a circle keeps one, a rectangle 0 and 90
   * without mirrored copies, a square one, a mirror-symmetric part no mirrored copies. opts:
   * {trueShape, partInPart, symmetry} as the nesting cfg (symmetry: false keeps every
   * orientation; without rings nothing is left out). */
  GA.orientationList = function (rings, orient, rotations, edgeAlign, opts) {
    const list = rawOrientationList(rings, orient, rotations, edgeAlign, opts);
    opts = opts || {};
    if (opts.symmetry === false || !rings || !rings[0] || rings[0].length < 3 || list.length < 2) return list;
    const bbox = opts.trueShape === false;
    const sym = GA.symmetry(rings, { holes: !bbox && opts.partInPart !== false });
    if (sym.k === 1 && sym.axis === null && !bbox) return list;
    const ko = { bbox, grain: orient ? orient.grain : null };
    const seen = new Set();
    return list.filter((o) => { const key = GA.orientationKey(o.angle, o.flip, sym, ko); if (seen.has(key)) return false; seen.add(key); return true; });
  };
  // orientationList opts from a nesting cfg (the engine's defaults: true shape, parts in holes,
  // parts start at their smallest box)
  GA.symmetryOpts = function (cfg) {
    cfg = cfg || {};
    return { trueShape: cfg.trueShape !== false && cfg.trueShape !== 0, partInPart: cfg.partInPart !== false && cfg.partInPart !== 0, symmetry: cfg.symmetry !== false, preRotate: cfg.preRotate !== false };
  };
  /* The turn (degrees, -45..45, 0.01 steps) that gives a ring its smallest bounding box (area),
   * or 0 when the box as drawn is within 0.5% of that. The smallest box always has a side along an
   * edge of the convex hull, so the hull edges are the candidates. Cached per ring. */
  const boxCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  GA.minBoxAngle = function (ring) {
    if (!ring || ring.length < 3) return 0;
    if (boxCache && boxCache.has(ring)) return boxCache.get(ring);
    const H = GA.hull(ring);
    const area = (deg) => {
      const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of H) { const x = p[0] * c - p[1] * s, y = p[0] * s + p[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return (x1 - x0) * (y1 - y0);
    };
    let best = 0, bestA = area(0);
    const a0 = bestA;
    for (let i = 0; i < H.length; i++) {
      const a = H[i], b = H[(i + 1) % H.length];
      if (a[0] === b[0] && a[1] === b[1]) continue;
      let d = -Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI; // turns this edge level
      d = ((d % 90) + 90) % 90; if (d > 45) d -= 90;             // the same box every 90 degrees
      const v = area(d);
      if (v < bestA - 1e-9 * a0) { bestA = v; best = d; }
    }
    let res = bestA < a0 * 0.995 ? Math.round(best * 100) / 100 : 0;
    if (Object.is(res, -0)) res = 0;
    if (boxCache) boxCache.set(ring, res);
    return res;
  };
  /* The turn after which a part looks the same again (degrees): 360 / its rotational symmetry
   * order (GA.symmetry, 0.15% tolerance). A square or a cross: 90, a rectangle: 180, an irregular
   * part: 360. The rotation count is spread over this turn (rotationPeriod / n per step), so
   * symmetric parts are tried at finer angles: 4 rotations give a cross 0, 22.5, 45 and 67.5.
   * Mirror lines do not shorten it (turned +a and -a are mirror images); they only make mirrored
   * copies redundant (see orientationKey). 360 for parts with a grain (only half turns keep the
   * grain direction, and those are left to the dedupe), with symmetry off, and for circles (any
   * turn is the same: one orientation). opts as orientationList. */
  GA.rotationPeriod = function (rings, orient, opts) {
    opts = opts || {};
    const g = orient ? orient.grain : null;
    if (opts.symmetry === false || !(g === null || g === undefined || g === '') || !rings || !rings[0] || rings[0].length < 3) return 360;
    const bbox = opts.trueShape === false;
    const sym = GA.symmetry(rings, { holes: !bbox && opts.partInPart !== false });
    let k = sym.k;
    if (k === Infinity) return 360;
    if (bbox) k = k % 2 ? 2 * k : k; // a box always looks the same after a half turn
    return 360 / k;
  };
  function rawOrientationList(rings, orient, rotations, edgeAlign, opts) {
    const n = orient && orient.rotations ? Math.max(1, orient.rotations | 0) : Math.max(1, rotations | 0);
    const P = GA.rotationPeriod(rings, orient, opts), stepA = P / n;
    const flip = !!(orient && orient.flip);
    // parts that may turn freely start at their smallest box (opts.preRotate, default on): the
    // rotation steps count from there. Not for parts with their own rotation count or a grain
    // (those keep the drawing's directions), nor with rotation off.
    const g = orient ? orient.grain : null;
    const free = n >= 2 && !(orient && orient.rotations) && (g === null || g === undefined || g === '');
    const a0 = free && !(opts && opts.preRotate === false) && rings && rings[0] ? GA.minBoxAngle(rings[0]) : 0;
    // the smallest-box angles come first (where the search starts), the drawing's angles after
    // them (a puzzle piece must still be able to go back to how it was drawn); mirrored (x -> -x),
    // the smallest box is at -a0
    const list = [];
    if (a0) {
      for (let i = 0; i < n; i++) list.push({ angle: norm360(a0 + (360 / n) * i), flip: false, pre: true });
      if (flip) for (let i = 0; i < n; i++) list.push({ angle: norm360(-a0 + (360 / n) * i), flip: true, pre: true });
    }
    const near = (a, fl) => list.some((o) => { if (o.flip !== fl) return false; const d = Math.abs(o.angle - a) % 360; return Math.min(d, 360 - d) < 0.01; });
    for (let i = 0; i < n; i++) if (!near((360 / n) * i, false)) list.push({ angle: (360 / n) * i, flip: false });
    if (flip) for (let i = 0; i < n; i++) if (!near((360 / n) * i, true)) list.push({ angle: (360 / n) * i, flip: true });
    // orient.extraAngles: angles found by the fit check for parts that only fit turned (see
    // GA.fitAngle); they come right after the regular ones (also mirrored when flip is allowed)
    const extra = orient && Array.isArray(orient.extraAngles) ? orient.extraAngles : [];
    for (const fl of flip ? [false, true] : [false]) {
      for (const x of extra) {
        const a = norm360(+x);
        if (!isFinite(a)) continue;
        if (!list.some((o) => o.flip === fl && Math.min(Math.abs(o.angle - a) % 360, 360 - Math.abs(o.angle - a) % 360) < 0.01)) list.push({ angle: a, flip: fl, fit: true });
      }
    }
    // symmetric parts: the rotation count spread over the symmetry period (rotationPeriod), as
    // extras after the regular steps (from the smallest-box angle too when the part starts there)
    if (P < 360 && n >= 2) {
      for (const fl of flip ? [false, true] : [false]) {
        for (const base of a0 ? [fl ? -a0 : a0, 0] : [0]) {
          for (let i = 1; i < n; i++) {
            const a = norm360(base + stepA * i);
            if (!list.some((o) => o.flip === fl && Math.min(Math.abs(o.angle - a) % 360, 360 - Math.abs(o.angle - a) % 360) < 0.01)) list.push({ angle: a, flip: fl, sym: true });
          }
        }
      }
    }
    addFill(list, orient, flip);
    const order = (l) => l.filter((o) => !o.sym && !o.fill).concat(l.filter((o) => o.sym), l.filter((o) => o.fill));
    if (!edgeAlign || n < 2 || !rings || !rings[0] || rings[0].length < 3) return order(list);
    const step = 360 / n;
    for (const fl of flip ? [false, true] : [false]) {
      const ring = fl ? rings[0].map((q) => [-q[0], q[1]]) : rings[0];
      for (const e of GA.hullEdges(ring)) {
        for (let k = 0; k < n; k++) {
          const a = norm360(k * step - e.dir);
          const near = list.some((o) => { if (o.flip !== fl) return false; const d = Math.abs(o.angle - a) % 360; return Math.min(d, 360 - d) < 0.25; });
          if (!near) list.push({ angle: a, flip: fl, edge: true });
        }
      }
    }
    // regular (and edge) angles first, then the symmetry steps, then the fine angles
    return order(list);
  }
  // orient.fillAngles: fine angles for parts with many copies (see the GA's nBase)
  function addFill(list, orient, flip) {
    const fill = orient && Array.isArray(orient.fillAngles) ? orient.fillAngles : [];
    for (const fl of flip ? [false, true] : [false]) {
      for (const x of fill) {
        const a = norm360(+x);
        if (!isFinite(a)) continue;
        if (!list.some((o) => o.flip === fl && Math.min(Math.abs(o.angle - a) % 360, 360 - Math.abs(o.angle - a) % 360) < 0.01)) list.push({ angle: a, flip: fl, fill: true });
      }
    }
  }
  /* Fine angles for a part with many copies: every step degrees over one symmetry period (5 degrees,
   * or 10 when that would be more than 36 angles). rings: the part's rings; opts as orientationList. */
  GA.fillAngles = function (rings, opts) {
    const sym = rings && rings[0] && rings[0].length >= 3 ? GA.symmetry(rings, { holes: !(opts && opts.partInPart === false) }) : { k: 1 };
    if (sym.k === Infinity) return [];
    const period = 360 / sym.k;
    const step = period / 5 > 36 ? 10 : 5;
    const out = [];
    for (let a = step; a < period - 1e-9; a += step) out.push(a);
    return out;
  };
  // number of orientation genes of a part type: orient = {rotations, flip} (see PLAN.md); give the
  // rings and the cfg options (opts, see orientationList) to get the engine's count: edge-aligned
  // angles added, symmetric duplicates left out
  // rotation steps over a full turn (the engine rounds angles on this grid)
  GA.rotationSteps = function (rings, orient, rotations, opts) {
    const n = orient && orient.rotations ? Math.max(1, orient.rotations | 0) : Math.max(1, rotations | 0);
    return Math.round(n * 360 / GA.rotationPeriod(rings, orient, opts));
  };
  // how many of the orientation list's entries are regular genes (no symmetry steps, no fine angles)
  GA.baseCount = function (rings, orient, rotations, edgeAlign, opts) {
    return GA.orientationList(rings, orient, rotations, edgeAlign, opts).filter((o) => !o.sym && !o.fill).length;
  };
  GA.orientationCount = function (orient, rotations, rings, edgeAlign, opts) {
    if (rings || (orient && ((Array.isArray(orient.extraAngles) && orient.extraAngles.length) || (Array.isArray(orient.fillAngles) && orient.fillAngles.length)))) {
      return GA.orientationList(rings || null, orient, rotations, !!edgeAlign, opts).length;
    }
    const n = orient && orient.rotations ? Math.max(1, orient.rotations | 0) : Math.max(1, rotations | 0);
    return orient && orient.flip ? 2 * n : n;
  };

  /* May the part take any angle (no grain, no rotation count of its own, no extra angles)? Only such parts join sets (cfg.sets in
   * nest-core.js), whose members sit at angles that are not in their own orientation list. */
  GA.freeTurn = function (orient) {
    if (!orient || orient.free) return true; // (free: cfg.freeRotation, for a part that also has an angle from the fit check)
    const g = orient.grain;
    return !orient.rotations && (g === null || g === undefined || g === '') && !(Array.isArray(orient.extraAngles) && orient.extraAngles.length);
  };
  /* Is (angle, flip) one of the orientations of a part (its orientationList), or the same shape as one (the part's
   * symmetry, see orientationKey)? The list leaves symmetric duplicates out, so a pose composed from other poses (a
   * part in the hole of a turned host) is checked by key as well. angle in degrees; 0.011 degrees of slack (the list
   * rounds edge angles to 0.01); rings, orient, opts as for orientationList. */
  GA.orientAllowed = function (list, rings, orient, opts, angle, flip) {
    flip = !!flip;
    const near = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d) < 0.011; };
    for (const o of list) if (!!o.flip === flip && near(o.angle, angle)) return true;
    opts = opts || {};
    if (opts.symmetry === false || !rings || !rings[0] || rings[0].length < 3) return false;
    const bbox = opts.trueShape === false;
    const sym = GA.symmetry(rings, { holes: !bbox && opts.partInPart !== false });
    const ko = { bbox, grain: orient ? orient.grain : null };
    const key = GA.orientationKey(angle, flip, sym, ko);
    return list.some((o) => GA.orientationKey(o.angle, !!o.flip, sym, ko) === key);
  };

  /* Turn a part so its bounding box fits a W x H box best: minimise f(a) = max(w(a) / W, h(a) / H)
   * over a in [0, 180) (180 more gives the same box). w and h come from the convex hull. Critical
   * angles (a hull edge lying along x or y) and a 1 degree sweep give the start points; the best
   * few are refined by golden-section search to 0.01 degrees. Returns {angle, w, h, f}: f <= 1
   * means the box fits. Cheap: hull size x ~200 evaluations. ring: [[x, y], ...] */
  GA.fitAngle = function (ring, W, H) {
    const P = GA.hull(ring);
    if (P.length < 2 || !(W > 0) || !(H > 0)) return null;
    const box = (deg) => {
      const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of P) { const x = p[0] * c - p[1] * s, y = p[0] * s + p[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return { w: x1 - x0, h: y1 - y0 };
    };
    const f = (deg) => { const b = box(deg); return Math.max(b.w / W, b.h / H); };
    const starts = [];
    for (let a = 0; a < 180; a += 1) starts.push(a);
    for (let i = 0; i < P.length; i++) {
      const a = P[i], b = P[(i + 1) % P.length];
      const dir = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
      starts.push(((-dir % 180) + 180) % 180, (((90 - dir) % 180) + 180) % 180);
    }
    const scored = starts.map((a) => ({ a, v: f(a) })).sort((x, y) => x.v - y.v);
    let best = scored[0];
    const g = (Math.sqrt(5) - 1) / 2;
    for (const s of scored.slice(0, 4)) {
      let lo = s.a - 1, hi = s.a + 1;
      let c = hi - g * (hi - lo), d = lo + g * (hi - lo), fc = f(c), fd = f(d);
      while (hi - lo > 0.01) {
        if (fc < fd) { hi = d; d = c; fd = fc; c = hi - g * (hi - lo); fc = f(c); } else { lo = c; c = d; fc = fd; d = lo + g * (hi - lo); fd = f(d); }
      }
      const m = (lo + hi) / 2, v = f(m);
      if (v < best.v) best = { a: m, v };
      if (s.v < best.v) best = s;
    }
    const a = Math.round((((best.a % 180) + 180) % 180) * 100) / 100;
    const b = box(a);
    return { angle: a, w: b.w, h: b.h, f: Math.max(b.w / W, b.h / H) };
  };
  root.GA = GA;
  if (typeof module !== 'undefined' && module.exports) module.exports = GA;
})(typeof self !== 'undefined' ? self : globalThis);
