/* Web worker: evaluates GA individuals (part order + orientations) into a nested layout.
 * Messages in: init {data}, eval, compact, distribute, check, plan {counts}.
 * plan -> {type: 'plan', groups: [{k, members: [{t, angle, flip, x, y}]}], counts, holes}: the sets (cfg.sets); holes (the hole
 *   fillings, see core.holeTrees) go to the other workers with setHoles {counts, holes}, so only this one spends the time on them.
 * init -> {type: 'ready', nOri: [genes per type]}: the length of each type's orientation list,
 *   edge-aligned angles included (cfg.edgeAlign), symmetric duplicates left out; equal to
 *   GA.orientationCount(orient, rotations, rings, edgeAlign, GA.symmetryOpts(cfg)) in the UI thread.
 * patterns {budget?} -> {type: 'patterns', result: [{name, density, n}], list}: the pattern candidates (cfg.patterns, see
 *   core.patterns) of the first sheet; eval's pat is an index into them. list (the full candidates) goes to the other
 *   workers with setPatterns {si, list} (or init's data.patterns), so all use the same ones (the finders are time-bound).
 * holes {done, total, parts}: sent while the holes are being filled (init's data.tellHoles), parts = parts in holes so far.
 * phase {phase, ...}: what the work is at the moment, for the activity panel only (see NestCore onPhase). 'holeIndex', 'holes', 'sets' while a
 *   plan is made (only from the worker that has init's tellHoles), 'empty', 'room', 'squeeze' (+ sheet) while compact runs.
 * separate {job, layout, task, sheetQueue, ms, seed, bestFitness} -> improve {job, result} for every better layout (result.by = 'separate'), then
 *   separated {job, ok, info}: one task of the overlap-and-separate step (js/separate.js), synchronous, at most ms.
 * fill {seed, fresh, evals, total (evaluations of the whole search, 0 = normal), sheetQueue, bestFitness} -> fillImproved {result} for every better layout (result.by = 'fill'), then
 *   filled {done, error?}: one slice of the sheet-by-sheet filling (js/sheet-fill.js, scheduled by SheetFill.createDriver).
 * profile {data} (debug mode, init's data.debug): the numbers of js/profiler.js of this worker so far, sent about every 2 s after a message was handled.
 * check -> {type: 'checked', result: {fits: [bool per type], why: [string per type]}, nOri}
 * Placements carry angle and flip as the truth; r is the index into the type's orientation list,
 * or -1 for an angle found by edge matching (cfg.edgeMatch) that is not in the list. */
importScripts('profiler.js', '../lib/clipper.js', 'geometry.js', 'minkowski.js', 'ga.js', 'polyomino.js', 'ring-pattern.js', 'offcut.js', 'nest-core.js', 'sparrow-bridge.js', 'separate.js', 'shove.js', 'part-roles.js', 'tight-fill.js', 'partners.js', 'sheet-fill.js', 'locks.js', 'settle.js');
try { importScripts('nearest.js'); } catch (_) { /* JS distance fallback */ }
importScripts('search-lab.js');
let core = null, initData = null, sepJob = null, lab = null, filling = null, fillClip = null;
// phases of the work (data.onPhase / compact's onPhase), for the activity panel only: {type: 'phase', ...}. Plan phases come from the worker
// that was asked to tell (init's tellHoles); compaction phases from the worker that compacts, a few a second at most
let phaseAt = 0, phaseKey = '';
const phaseSend = (p) => {
  const now = Date.now(), key = p.phase;
  if (key === phaseKey && now - phaseAt < 250) return;
  phaseKey = key; phaseAt = now;
  self.postMessage(Object.assign({ type: 'phase' }, p));
};
// debug mode: the profile of this worker goes to the app now and then (the work of a message is synchronous: after it)
let profAt = 0;
const profTick = () => {
  if (!self.Profiler || !Profiler.enabled()) return;
  const now = Date.now();
  if (now - profAt > 2000) { profAt = now; self.postMessage({ type: 'profile', data: Profiler.snapshot() }); }
};
// Clipper2 (WebAssembly) for the two places where the engine spends most of its time: where shapes may touch, and the free space that is left. Two to
// three times as many tries on detailed parts. undefined (the engine then uses clipper.js) when it does not load; cfg.fastClipper = false turns it off
let fastClip = null;
const loadClip = async () => (fastClip === null ? (fastClip = await SearchLab.clipper().catch((err) => { console.warn('Clipper2 unavailable', err); return undefined; })) : fastClip);
let pending = Promise.resolve();
self.onmessage = e => {
  pending = pending.then(() => handle(e)).catch(err => {
    self.postMessage({ type:'error', job:e.data.job, message:String(err) });
  }).finally(profTick);
};
async function handle(e) {
  const m = e.data;
  if (m.type === 'validateStart') {
    // Use the new job's constraints, independent of the paused worker caches.
    const check = NestCore.create(m.data);
    const sheets = m.layout.sheets.map(s => ({ si: s.si, placements: s.placements.map(p =>
      ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi })) }));
    const result = check.adoptLayout(sheets, m.layout.unplaced, m.queue, { checkMode: m.keep ? 'keep' : true });
    self.postMessage({ type: 'validated', result });
    return;
  }
  if (m.type === 'init') {
    if (m.data.debug) { Profiler.enable(); Profiler.reset(); Separate._profile(Profiler); SparrowBridge._profile(Profiler); }
    if (m.data.tellHoles) m.data.onHoleProgress = (p) => self.postMessage({ type: 'holes', done: p.done, total: p.total, parts: p.parts });
    initData = m.data;
    const labClip = m.data.cfg.fastClipper !== false && NestCore.quickPays(m.data.types, m.data.counts) && await loadClip();
    core = NestCore.create(labClip ? Object.assign({}, m.data, { labClip: NestCore.quickClip(labClip) }) : m.data); // (not in initData: that is copied, and a function cannot be)
    if (m.data.lab) {
      try { lab = await SearchLab.evaluator(NestCore, m.data, core, (msg, transfer) => self.postMessage(msg, transfer)); }
      catch (err) { console.warn('Experimental evaluator unavailable', err); lab = null; }
    }
    sepJob = null;
    self.postMessage({ type: 'ready', nOri: core.nOri });
  } else if (m.type === 'geometry') {
    lab?.shared?.receive(m);
  } else if (m.type === 'check') {
    try {
      self.postMessage({ type: 'checked', result: core.check(), nOri: core.nOri });
    } catch (err) {
      self.postMessage({ type: 'checked', error: String(err && err.stack || err) });
    }
  } else if (m.type === 'eval') {
    const t0 = performance.now();
    try {
      const onPartial = m.live ? (layout) => self.postMessage({ type: 'partial', job: m.job, layout }) : null;
      const result = (lab || core).evaluate(m.order, m.sheetQueue, onPartial, !!m.seed, m.pat, m.neighbors, m.pair, result => self.postMessage({type:'pairBest',result}));
      result.ms = performance.now() - t0;
      self.postMessage({ type: 'result', job: m.job, result });
    } catch (err) {
      self.postMessage({ type: 'error', job: m.job, message: String(err && err.stack || err) });
    }
  } else if (m.type === 'patterns') {
    try {
      const res = core.patterns(m.budget);
      self.postMessage({ type: 'patterns', result: res.map((p) => ({ name: p.name, density: p.density, n: p.place.length })), list: res });
    } catch (err) {
      self.postMessage({ type: 'patterns', result: [], error: String(err && err.stack || err) });
    }
  } else if (m.type === 'setHoles') {
    core.setHoleTrees(m.counts, m.holes);
  } else if (m.type === 'setPatterns') {
    core.setPatterns(m.si, m.list);
  } else if (m.type === 'plan') {
    // the sets the nesting will use (cfg.sets) for these part counts: [{k, members: [{t, angle,
    // flip, x, y}]}] (mm, members in the frame of the set), for the start view
    try {
      if (initData && initData.tellHoles) initData.onPhase = (p) => self.postMessage(Object.assign({ type: 'phase' }, p));
      let plan;
      try { plan = core.setPlan(m.counts); } finally { if (initData) delete initData.onPhase; }
      const byT = new Map(core.setTypes().map((s) => [s.t, s]));
      const groups = plan.map((g) => ({ k: g.k, members: byT.get(g.t).members.map((x) => ({ t: x.t, angle: x.angle, flip: x.flip, x: x.x / 1000, y: x.y / 1000 })) }));
      self.postMessage({ type: 'plan', groups, counts: m.counts, holes: core.holeTrees(m.counts) });
    } catch (err) {
      self.postMessage({ type: 'plan', error: String(err && err.stack || err) });
    }
  } else if (m.type === 'distribute') {
    try {
      self.postMessage({ type: 'distributed', result: core.distribute(m.layout) });
    } catch (err) {
      self.postMessage({ type: 'distributed', error: String(err && err.stack || err) });
    }
  } else if (m.type === 'separate') {
    // one task of the overlap-and-separate step: the job as the bridge knows it (types, sheets, cfg, the instances from the counts)
    try {
      if (!sepJob) {
        const instances = [];
        (initData.counts || []).forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
        sepJob = { types: initData.types, sheets: initData.sheets, cfg: initData.cfg, instances, queue: m.sheetQueue };
      }
      sepJob.queue = m.sheetQueue;
      const info = Separate.run(core, sepJob, m, (x) => self.postMessage(x));
      self.postMessage({ type: 'separated', job: m.job, ok: !!info.ok, info });
    } catch (err) {
      self.postMessage({ type: 'separated', job: m.job, ok: false, info: { error: String(err && err.stack || err) } });
    }
  } else if (m.type === 'shove') {
    // a part put down by hand on a paused layout (js/shove.js): {op: 'insert' | 'queue' | 'angles', ...} -> shoved {seq, info}
    let info;
    try {
      if (!sepJob) {
        const instances = [];
        (initData.counts || []).forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
        sepJob = { types: initData.types, sheets: initData.sheets, cfg: initData.cfg, instances, queue: m.sheetQueue };
      }
      info = Shove[m.op](core, sepJob, m);
    } catch (err) { info = { ok: false, why: 'error', error: String(err && err.stack || err) }; }
    self.postMessage({ type: 'shoved', seq: m.seq, op: m.op, info });
  } else if (m.type === 'fill') {
    // one slice of the sheet-by-sheet filling (js/sheet-fill.js); the search itself stays here between the slices
    try {
      // Clipper2 (WebAssembly) for the filling engine: the same layouts, sooner. Without it the old library does the work.
      if (fillClip === null) fillClip = initData.cfg.sheetFillClipper2 === false ? undefined : await loadClip();
      if (m.fresh || !filling) filling = (m.tight ? SheetFill.createTight : SheetFill.create)(NestCore, initData, core, m.sheetQueue, { seed: m.seed, clip: fillClip, evals: initData.cfg.sheetFillEvals || m.total });
      if (!filling) { self.postMessage({ type: 'filled', done: true, error: SheetFill.reason(initData, m.sheetQueue) }); return; }
      filling.incumbent = { fitness: m.bestFitness };
      const done = filling.run(m.evals, (r) => { r.by = 'fill'; self.postMessage({ type: 'fillImproved', result: r }); });
      if (done) filling = null;
      self.postMessage({ type: 'filled', done });
    } catch (err) {
      filling = null;
      self.postMessage({ type: 'filled', done: true, error: String(err && err.stack || err) });
    }
  } else if (m.type === 'level') { // every sheet of a repeated part as full as the fullest one (SparrowBridge.level) -> leveled {result or null}
    let result = null;
    try {
      const instances = [];
      (initData.counts || []).forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
      result = SparrowBridge.level({ types: initData.types, sheets: initData.sheets, cfg: initData.cfg, instances, queue: m.sheetQueue }, core, m);
    } catch (err) { console.error(err); }
    self.postMessage({ type: 'leveled', result });
  } else if (m.type === 'settle') { // the parts of the best layout slide together (js/settle.js) -> settled {result or null}
    let result = null;
    try { result = Settle.settle(initData, core, m.layout, m.sheetQueue, 3000); } catch (err) { console.error(err); }
    self.postMessage({ type: 'settled', result: result && result.layout });
  } else if (m.type === 'compact') {
    try {
      const onImprove = (r) => self.postMessage({ type: 'improve', job: m.job, result: r });
      const result = core.compact(m.layout, m.sheetQueue, m.budget, onImprove, phaseSend);
      self.postMessage({ type: 'compacted', job: m.job, result });
    } catch (err) {
      self.postMessage({ type: 'compacted', job: m.job, error: String(err && err.stack || err) });
    }
  }
}
