/* Benchmark of the second search engine, sparrow (lib/sparrow, see js/sparrow-bridge.js), next to the nesting engine, the way the
 * app runs them: a GA population on the main thread, worker threads evaluating individuals (ruin-and-recreate compaction of every
 * new GA best on one of them), and a few worker threads that run sparrow (one strip when all parts fit one rectangular sheet, else one
 * sheet of the best layout at a time). The scheduling is the app's: SparrowBridge.createDriver / threadSplit / runSeconds / seedFor.
 * Their layouts are checked and adopted by the engine (NestCore adopt, adoptSheet) and offered like every other result.
 *
 *   node tools/sparrow-bench.js [frames|gussets|chairlegs|circle|tetris|octagon|m-frames|m-gussets|m-brackets|m-shirts|m-shapes1|m-unplaced|<esicup name>|all|multi]
 *                               [--time=60] [--threads=8] [--seed=1000] [--sparrow=compare|on|off] [--separate=on|off] [--zones=none|corners|mid]
 *                               [--adaptive=on|off] [--variants=off,app,fill,strip,both,worst] [--fill] [--log] [--dump=dir]
 * --adaptive=on|off (default on): adaptive threads (js/allocator.js, as the app); off = the fixed rules (a quarter of the threads for sparrow, overlap
 * and separate after 4 s of quiet). Variant 'app' = the sparrow schedule of the app (the default of --sparrow=on).
 *
 * jobs  frames, gussets, chairlegs: the showcase sets on one strip of 2.5 times the long side of their sheet (all parts on one sheet,
 *       as sparrow needs); circle, tetris, octagon: the pattern jobs as they are (octagon is no rectangle: sparrow is not used);
 *       the ESICUP names (albano, blaz1, ...): the job of tools/esicup-convert.js, spacing and margin 0;
 *       m-*: jobs that need several sheets (frames, gussets, brackets of the showcase with more copies, shirts and shapes1 of ESICUP on
 *       smaller sheets; m-unplaced has more parts than the sheets hold), see MULTI; 'multi' runs all of them.
 * --sparrow=compare (default) runs every job without and with sparrow on the same total number of threads; on / off run one of them.
 * --variants: for the jobs that need several sheets: off = no sparrow, fill = fill/squeeze tasks only, strip = the strip method only, both = as
 * the app schedules them (default of 'on'); other jobs: off / on. --dump=dir writes the best layout of every run (json).
 * --separate=on|off (default on): the overlap-and-separate step of our own engine (js/separate.js, scheduled by Separate.createDriver as the app does),
 * on the nesting threads once the search has been quiet for 4 s. --zones: no-cut zones on every sheet (none: default; corners: a circle of ZS mm,
 * default 40, in each corner; mid: a circle of 200 mm in the middle of the sheet (at 400 mm on a sheet longer than 1500 mm)); ZM=none|corners|mid
 * in the environment does the same, ZS is the corner size; the check of the best layout also measures the distance to the zones.
 * --fill: the setting "Fill all possible holes". --log: every sparrow task and its outcome.
 * The five switches of the push step (js/separate.js flagsOf; all on by default): --sep4=on|off (all five), or --sepflags=holes,swapsmart,fine,sets,goal
 * (exactly these on, the others off; 'none' = all off), or --sepvariants=sepnone,holes,swapsmart,fine,sets,goal,all: one run per entry on every job
 * (sepnone = all five off = the step as it was before; a name = that one alone; all = all on). --placement=box|gravity|gravity-y replaces the placement
 * of the job. --profile[=N]: debug mode (js/profiler.js) in all threads, the merged table of the N (default 40; all) functions with the most self time at
 * the end of every run.
 * Math.random is seeded (main thread, workers, sparrow seeds follow --seed); timing still makes runs differ a little.
 *
 * Per variant: parts placed, sheets used, used length (true outlines, along the gravity direction, from the sheet edge: of the last sheet),
 * fill of the earlier sheets (part area / sheet area), unplaced parts, the engine's fitness, material use (the app's number), when the last
 * improvement came, which engine found the best (sparrow when its layout, or a compaction of it, is the best), and an independent check
 * of the best layout that does not use the engine's own checks (validate, EVERY sheet): true outlines, the smallest distance between two
 * parts (holes included: a part in a hole is measured against the hole edge), overlaps, parts outside the margin. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.join(__dirname, '..');

const seeded = (s) => { s = (s % 2147483646) + 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };

// ---------- worker threads: the engine (js/nest-worker.js) and sparrow (js/sparrow-worker.js) ----------
if (!isMainThread && workerData && workerData.kind) {
  Math.random = seeded(workerData.seed);
  const Prof = require(path.join(ROOT, 'js/profiler.js'));
  if (workerData.data.debug) { Prof.enable(); Prof.reset(); }
  const NestCore = require(path.join(ROOT, 'js/nest-core.js'));
  const core = NestCore.create(workerData.data);
  let profAt = 0;
  const profTick = () => { if (Prof.enabled() && Date.now() - profAt > 1000) { profAt = Date.now(); parentPort.postMessage({ type: 'profile', data: Prof.snapshot() }); } };
  if (workerData.kind === 'nest') {
    const Separate = require(path.join(ROOT, 'js/separate.js'));
    if (Prof.enabled()) { Separate._profile(Prof); require(path.join(ROOT, 'js/sparrow-bridge.js'))._profile(Prof); }
    let sepJob = null;
    const ready = require('../js/search-lab').evaluator(NestCore, workerData.data, core);
    let lab;
    parentPort.on('message', async (m) => {
      lab = await ready;
      try { handleNest(m); } finally { profTick(); }
    });
    const handleNest = (m) => {
      if (m.type === 'separate') {
        if (!sepJob) {
          const instances = [];
          workerData.data.counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
          sepJob = { types: workerData.data.types, sheets: workerData.data.sheets, cfg: workerData.data.cfg, instances, queue: m.sheetQueue };
        }
        const info = Separate.run(core, sepJob, m, (x) => parentPort.postMessage(x));
        parentPort.postMessage({ type: 'separated', job: m.job, ok: !!info.ok, info });
      } else if (m.type === 'eval') parentPort.postMessage({ type: 'result', job: m.job, result: lab.evaluate(m.order, m.sheetQueue, null, false, m.pat, m.neighbors, m.pair, result => parentPort.postMessage({type:'pairBest',result})), cache:lab.shared?.counters });
      else if (m.type === 'compact') {
        const onImprove = (r) => parentPort.postMessage({ type: 'improve', job: m.job, result: r });
        parentPort.postMessage({ type: 'compacted', job: m.job, result: core.compact(m.layout, m.sheetQueue, m.budget, onImprove) });
      }
    };
  } else {
    globalThis.postMessage = () => {}; // the solver logs through it
    const SB = require(path.join(ROOT, 'js/sparrow-bridge.js'));
    if (Prof.enabled()) SB._profile(Prof);
    const instances = [];
    workerData.data.counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
    const job = { types: workerData.data.types, sheets: workerData.data.sheets, cfg: workerData.data.cfg, instances };
    const loading = import(pathToFileURL(path.join(ROOT, 'lib/sparrow/sparrow_web.js')).href).then(async (mod) => {
      await mod.default({ module_or_path: fs.readFileSync(path.join(ROOT, 'lib/sparrow/sparrow_web_bg.wasm')) });
      return mod;
    });
    loading.then(() => parentPort.postMessage({ type: 'ready' }), (e) => parentPort.postMessage({ type: 'failed', message: String(e && e.message || e) }));
    parentPort.on('message', async (m) => {
      try {
        const mod0 = await loading, mod = Prof.enabled() ? Object.assign({}, mod0, { run: Prof.fn('sparrow.wasm.run (the solver)', mod0.run) }) : mod0;
        if (m.type === 'solve') parentPort.postMessage({ type: 'solved', info: SB.solve(job, core, mod, m, (x) => parentPort.postMessage(x)) });
        else if (m.type === 'solveSheet') parentPort.postMessage({ type: 'solved', info: SB.solveSheet(job, core, mod, m, (x) => parentPort.postMessage(x)) });
        else if (m.type === 'solveStrip') parentPort.postMessage({ type: 'solved', info: SB.solveStrip(job, core, mod, m, (x) => parentPort.postMessage(x)) });
        else if (m.type === 'solveAll') parentPort.postMessage({ type: 'solved', info: SB.solveAll(job, core, mod, m, (x) => parentPort.postMessage(x)) });
        else if (m.type === 'solveRepeat') parentPort.postMessage({ type: 'solved', info: SB.solveRepeat(job, core, mod, m, (x) => parentPort.postMessage(x)) });
        else if (m.type === 'merge') parentPort.postMessage({ type: 'merged', result: SB.mergeSheet(core, m) });
      } catch (e) { parentPort.postMessage({ type: 'failed', message: String(e && e.message || e) }); } finally { profTick(); }
    });
  }
  return;
}

const GA = require(path.join(ROOT, 'js/ga.js'));
const CL = require(path.join(ROOT, 'lib/clipper.js'));
const SB = require(path.join(ROOT, 'js/sparrow-bridge.js'));

// ---------- the jobs ----------
const NAMES = ['frames', 'gussets', 'chairlegs', 'circle', 'tetris', 'octagon'];
/* Jobs that need several sheets: the showcase sets with more copies (mult) on their own kind of sheet, ESICUP sets on a smaller sheet
 * (the strip height is 1000 mm there): the parts need 2 to 4 sheets. */
const MULTI = {
  'm-frames': { set: 'holes', mult: 4, sheets: [{ w: 1000, h: 600, qty: 4 }] },
  'm-gussets': { set: 'rotations', variant: '4 (90°)', mult: 3, sheets: [{ w: 1000, h: 600, qty: 4 }] },
  'm-brackets': { set: 'trueshape', variant: 'true shape', mult: 4, sheets: [{ w: 1000, h: 650, qty: 4 }] },
  'm-shirts': { esicup: 'shirts', sheets: [{ w: 700, h: 1000, qty: 4 }] },
  'm-shapes1': { esicup: 'shapes1', sheets: [{ w: 600, h: 1000, qty: 4 }] },
  'm-unplaced': { set: 'rotations', variant: '4 (90°)', mult: 5, sheets: [{ w: 1000, h: 600, qty: 2 }] },
};
const MULTI_NAMES = Object.keys(MULTI);
const SCALE_LEN = 2.5; // the strip of the showcase jobs, times the long side of their sheet
const area = (ring) => { let s = 0; for (let i = 0, n = ring.length; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
const netOf = (t) => Math.abs(area(t.rings[0])) - t.rings.slice(1).reduce((s, h) => s + Math.abs(area(h)), 0);

function multiJob(name) {
  const d = MULTI[name];
  let types, cfg, instances, sheetsDef = d.sheets;
  if (d.esicup) {
    const C = require('./esicup-convert.js');
    const J = C.jobFor(C.loadSource(d.esicup), ROOT, { symmetry: false });
    types = J.types; instances = J.instances; cfg = J.cfg;
  } else {
    const SC = require('./showcase-bench.js');
    const set = SC.SETS[d.set];
    const settings = Object.assign({}, SC.TESTED, set.settings, d.variant ? set.variants[d.variant] : {});
    const parts = SC.loadParts(set.file).map((p) => Object.assign({}, p, { qty: (p.qty || 1) * d.mult }));
    const b = SC.buildJob(parts, sheetsDef, settings);
    types = b.types; instances = b.instances; cfg = Object.assign({}, b.cfg, { placement: 'gravity' });
  }
  const sheets = sheetsDef.map((x) => ({ rings: [[[0, 0], [x.w, 0], [x.w, x.h], [0, x.h]]], area: x.w * x.h, bbW: x.w, bbH: x.h }));
  const queue = [];
  sheetsDef.forEach((x, i) => { for (let k = 0; k < x.qty; k++) queue.push(i); });
  const counts = new Array(types.length).fill(0);
  for (const i of instances) counts[i.t]++;
  return finish(name, types, sheets, instances, cfg, sheetsDef[0], queue);
}
function jobOf(name) {
  if (MULTI[name]) return multiJob(name);
  const PB = require('./pattern-bench.js');
  let types, cfg, instances, sheet;
  if (name === 'frames') {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/frames-tall-job.json'), 'utf8'));
    types = j.types; instances = j.instances; cfg = Object.assign({}, j.cfg, { seedDrawn: false, placement: 'gravity' });
    const s = j.sheetDefs[0], long = Math.max(s.w, s.h), short = Math.min(s.w, s.h);
    sheet = { w: SCALE_LEN * long, h: short };
  } else if (name === 'gussets' || name === 'chairlegs') {
    const SC = require('./showcase-bench.js');
    const set = name === 'gussets' ? SC.SETS.rotations : SC.SETS.mirror;
    const settings = Object.assign({}, SC.TESTED, set.settings, set.variants[name === 'gussets' ? '4 (90°)' : 'mirror off']);
    const b = SC.buildJob(SC.loadParts(set.file), [{ w: set.sheets[0].w, h: set.sheets[0].h, qty: 1 }], settings);
    types = b.types; instances = b.instances; cfg = Object.assign({}, b.cfg, { placement: 'gravity' });
    const long = Math.max(set.sheets[0].w, set.sheets[0].h), short = Math.min(set.sheets[0].w, set.sheets[0].h);
    sheet = { w: SCALE_LEN * long, h: short };
  } else if (['circle', 'tetris', 'octagon'].includes(name)) {
    const j = PB.loadJob(name);
    return finish(name, j.types, j.sheets, j.instances, Object.assign({}, j.cfg, { seedDrawn: false }), { w: j.sheetDefs[0].w, h: j.sheetDefs[0].h });
  } else {
    const C = require('./esicup-convert.js');
    if (!C.NAMES.includes(name)) throw new Error('unknown job ' + name + ' (' + NAMES.concat(MULTI_NAMES).join(', ') + ', ' + C.NAMES.join(', ') + ', all, multi)');
    const J = C.jobFor(C.loadSource(name), ROOT, { symmetry: false });
    return finish(name, J.types, J.sheets, J.instances, J.cfg, { w: J.sheets[0].bbW, h: J.sheets[0].bbH });
  }
  const sheets = [{ rings: [[[0, 0], [sheet.w, 0], [sheet.w, sheet.h], [0, sheet.h]]], area: sheet.w * sheet.h, bbW: sheet.w, bbH: sheet.h }];
  return finish(name, types, sheets, instances, cfg, sheet);
}
// no-cut zones on every sheet (--zones, or ZM in the environment; ZS: the size of the corner zones, mm)
function addZones(sheets) {
  const a = process.argv.find((x) => x.startsWith('--zones=')), zm = a ? a.slice(8) : process.env.ZM || 'none';
  if (zm === 'none') return;
  if (!['corners', 'mid'].includes(zm)) throw new Error('--zones=none|corners|mid');
  const ZS = +(process.env.ZS || 40), circ = (x, y, r) => Array.from({ length: 64 }, (_, i) => [x + r * Math.cos(i * Math.PI / 32), y + r * Math.sin(i * Math.PI / 32)]);
  for (const s of sheets) {
    const W = s.bbW, H = s.bbH, r = ZS / 2;
    s.keepouts = zm === 'mid' ? [circ(W > 1500 ? 400 : W / 2, H / 2, 100)] : [circ(r, r, r), circ(W - r, r, r), circ(r, H - r, r), circ(W - r, H - r, r)];
  }
}
function finish(name, types, sheets, instances, cfg, sheet, queue) {
  const pa = process.argv.find((x) => x.startsWith('--placement='));
  if (pa) cfg = Object.assign({}, cfg, { placement: pa.slice(12) }); // --placement=box|gravity|gravity-y
  if (process.argv.includes('--fill')) cfg = Object.assign({}, cfg, { fillHoles: true }); // setting "Fill all possible holes"
  addZones(sheets);
  const counts = new Array(types.length).fill(0);
  for (const i of instances) counts[i.t]++;
  return { name, types, sheets, queue: queue || [0], instances, cfg, counts, sheet };
}

// ---------- the app's numbers ----------
// js/app.js utilisation(): part area / used sheet area, the last sheet by its used length in the gravity direction
function utilisation(layout, job) {
  let parts = 0, sheets = 0;
  layout.sheets.forEach((s, i) => {
    for (const p of s.placements) parts += netOf(job.types[p.t]);
    const sh = job.sheets[s.si], a = sh.bbW * sh.bbH;
    if (i === layout.sheets.length - 1 && job.cfg.placement !== 'box') sheets += a * Math.min(1, Math.max(job.cfg.placement === 'gravity-y' ? s.bbMM.maxY / sh.bbH : s.bbMM.maxX / sh.bbW, 0.0001));
    else sheets += a;
  });
  return sheets ? parts / sheets : 0;
}

// ---------- independent check: true outlines, plain geometry (no Clipper, none of the engine's checks) ----------
const mmPose = (p) => {
  const angle = p.angle || 0, r = angle * Math.PI / 180;
  // Quarter turns are exact. A nonzero cos(90°) can turn a 2 mm gap
  // into 1.9999999999999 mm during strict validation.
  const c = angle%90===0 ? Math.round(Math.cos(r)) : Math.cos(r);
  const s = angle%90===0 ? Math.round(Math.sin(r)) : Math.sin(r);
  return ([u,y]) => { const x = p.flip ? -u : u; return [c*x-s*y+p.x,s*x+c*y+p.y]; };
};
function inRing(pt, ring) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
function ptSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
function segDist(e, f) {
  const o = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d1 = o(f[0], f[1], f[2], f[3], e[0], e[1]), d2 = o(f[0], f[1], f[2], f[3], e[2], e[3]);
  const d3 = o(e[0], e[1], e[2], e[3], f[0], f[1]), d4 = o(e[0], e[1], e[2], e[3], f[2], f[3]);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return -Math.max(1e-9, Math.min(ptSeg(e[0], e[1], f[0], f[1], f[2], f[3]), ptSeg(e[2], e[3], f[0], f[1], f[2], f[3]), ptSeg(f[0], f[1], e[0], e[1], e[2], e[3]), ptSeg(f[2], f[3], e[0], e[1], e[2], e[3]))); // the edges cross: minus the depth (a lower bound: the nearest end point)
  return Math.min(ptSeg(e[0], e[1], f[0], f[1], f[2], f[3]), ptSeg(e[2], e[3], f[0], f[1], f[2], f[3]), ptSeg(f[0], f[1], e[0], e[1], e[2], e[3]), ptSeg(f[2], f[3], e[0], e[1], e[2], e[3]));
}
const edgesOf = (rings) => { const out = []; for (const r of rings) for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; out.push([a[0], a[1], b[0], b[1], Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])]); } return out; };
const inMaterial = (pt, P) => inRing(pt, P.rings[0]) && !P.rings.slice(1).some((h) => inRing(pt, h));
/* The layout (engine result) against the job: every part once, per sheet the true outlines. Returns {ok, errors, minDistance (mm, null: no pair
 * closer than the cut-off), overlaps, outside (parts beyond the margin), used (used length from the sheet edge along the gravity direction),
 * checked (pairs), per sheet}. A distance below spacing - tol, an overlap or a part beyond margin - tol is an error (tol 0.03 mm: the engine
 * keeps spacing to about 0.02 mm, see trueClear). Sheets must be rectangles from (0, 0) (all jobs here). */
function validate(job, layout, tol) {
  tol = tol === undefined ? 0.03 : tol;
  const sp = +job.cfg.spacing || 0, m = +job.cfg.margin || 0, cut = Math.max(10, 3 * sp);
  const res = { ok: true, errors: [], minDistance: null, overlaps: 0, maxDepth: 0, outside: 0, used: 0, checked: 0, perSheet: [] };
  const err = (e) => { res.ok = false; if (res.errors.length < 8) res.errors.push(e); };
  const seen = new Set();
  const alongY = job.cfg.placement === 'gravity-y';
  layout.sheets.forEach((s) => {
    const sh = job.sheets[s.si], W = sh.bbW, H = sh.bbH;
    const P = s.placements.map((pl) => {
      if (seen.has(pl.id)) err('part ' + pl.id + ' twice'); seen.add(pl.id);
      const f = mmPose(pl), rings = job.types[pl.t].rings.map((r) => r.map(f));
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of rings[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
      return { id: pl.id, t: pl.t, rings, bb: { x0, y0, x1, y1 }, edges: edgesOf(rings) };
    });
    const kg = job.cfg.keepoutGap != null && isFinite(job.cfg.keepoutGap) ? +job.cfg.keepoutGap : Math.max(sp, m); // the distance to a no-cut zone
    for (const z of sh.keepouts || []) {
      const ze = edgesOf([z]);
      for (const p of P) {
        let d = Infinity;
        for (const e of p.edges) for (const f of ze) d = Math.min(d, segDist(e, f));
        if (d < kg - tol || inMaterial(z[0], p)) err('part ' + p.id + ' is ' + d.toFixed(3) + ' mm from a no-cut zone (gap ' + kg + ')');
      }
    }
    let used = 0;
    for (const p of P) {
      const b = p.bb;
      if (b.x0 < m - tol || b.y0 < m - tol || b.x1 > W - m + tol || b.y1 > H - m + tol) { res.outside++; err(`part ${p.id} outside the margin: [${b.x0.toFixed(3)}, ${b.y0.toFixed(3)}] - [${b.x1.toFixed(3)}, ${b.y1.toFixed(3)}]`); }
      used = Math.max(used, alongY ? b.y1 : b.x1);
    }
    res.used = Math.max(res.used, used);
    res.perSheet.push({ si: s.si, used, fill: P.reduce((a, p) => a + netOf(job.types[p.t]), 0) / (W * H), n: P.length });
    for (let i = 0; i < P.length; i++) for (let j = 0; j < i; j++) {
      const A = P[i], B = P[j];
      if (A.bb.x0 > B.bb.x1 + cut || B.bb.x0 > A.bb.x1 + cut || A.bb.y0 > B.bb.y1 + cut || B.bb.y0 > A.bb.y1 + cut) continue;
      res.checked++;
      let d = Infinity;
      for (const e of A.edges) for (const f of B.edges) {
        const lim = Math.min(d, cut);
        if (e[4] - f[6] > lim || f[4] - e[6] > lim || e[5] - f[7] > lim || f[5] - e[7] > lim) continue;
        const v = segDist(e, f);
        if (v < d) d = v;
      }
      // no edges near each other: one outline may lie inside the material of the other
      if (!(d < cut) && (inMaterial(A.rings[0][0], B) || inMaterial(B.rings[0][0], A))) d = -1;
      if (d < 0) { res.maxDepth = Math.max(res.maxDepth, -d); if (-d > tol) { res.overlaps++; err(`parts ${A.id} and ${B.id} overlap ${(1000 * -d).toFixed(1)} um deep`); } else if (sp > 0) err(`parts ${A.id} and ${B.id} touch (spacing ${sp})`); }
      else if (d >= 0 && d < sp - tol) err(`parts ${A.id} and ${B.id} are ${d.toFixed(4)} mm apart (spacing ${sp})`);
      if (d < cut && (res.minDistance === null || d < res.minDistance)) res.minDistance = d;
    }
  });
  const total = job.instances.length;
  if (seen.size + (layout.unplaced ? layout.unplaced.length : 0) !== total) err(`${seen.size} placed + ${layout.unplaced ? layout.unplaced.length : 0} unplaced of ${total}`);
  return res;
}

// ---------- one run: the app's search loop with sparrow workers ----------
function runOne(job, o) { // o: {seed, timeMs, threads, sparrow, separate, log}; resolves with the result record
  const NestCore = require(path.join(ROOT, 'js/nest-core.js'));
  const Separate = require(path.join(ROOT, 'js/separate.js'));
  const cfg = Object.assign({}, job.cfg, { sparrow: !!o.sparrow, separate: o.separate !== false }, o.sepCfg || {});
  const Prof = require(path.join(ROOT, 'js/profiler.js'));
  if (o.profile) { Prof.enable(); Prof.reset(); for (const k of ['next', 'mutate', 'mate', 'pick', 'random']) Prof.wrap(GA.prototype, k, 'ga.' + (k === 'mate' ? 'crossover (mate)' : k)); } else Prof.disable();
  const profs = new Map(), moves = { tried: 0, swaps: {}, extracted: 0, broken: 0 };
  const bj = { types: job.types, sheets: job.sheets, queue: job.queue, instances: job.instances, cfg };
  const mode = SB.modeOf(bj);
  const Allocator = require(path.join(ROOT, 'js/allocator.js'));
  // adaptive threads (js/allocator.js, as the app): every thread is a nesting worker, sparrow's own workers are made when it gets threads
  const adapt = o.adaptive !== false, sparrowOk = !!(o.sparrow && mode.mode && o.threads >= 2);
  const split = adapt ? { sparrow: sparrowOk ? 1 : 0, nest: o.threads } : o.sparrow && mode.mode ? SB.threadSplit(o.threads) : { sparrow: 0, nest: o.threads };
  const tStart = Date.now();
  const core0 = NestCore.create({ types: job.types, sheets: job.sheets, cfg, seeds: [], counts: job.counts });
  const nPat = cfg.patterns === false || typeof core0.patterns !== 'function' ? 0 : Math.min(3, core0.patterns().length);
  return new Promise((resolve) => {
    Math.random = seeded(o.seed);
    const ga = new GA(job.instances, { neighbors: GA.tryNeighbors(bj), geometryJob: GA.geometryJob(bj), rotations: cfg.rotations, population: 10, mutation: 10, largestFirst: cfg.largestFirst, splitGenes: cfg.sets !== false && cfg.trueShape !== false, seedGene: false, patterns: nPat });
    const data = { types: job.types, sheets: job.sheets, cfg, seeds: [], counts: job.counts };
    if (cfg.shareNfp) data.sharedNfp = require('../js/search-lab').allocate();
    if (o.profile) data.debug = true;
    if (nPat) data.patterns = { si: 0, list: core0.patterns() };
    const workers = [], spW = [];
    let searchAt = 0, best = null, gaBest = Infinity, compactQueue = null, compacting = false, compactLayout = null, seq = 0, evals = 0, done = false, bestAt = 0, quietAt = 0, spSeq = 0, spOff = false;
    const spBase = 100000 + o.seed * 31, pending = new Map(), t0 = tStart, now = () => Date.now() - t0;
    let alloc = null, targets = { search: o.threads, separate: 0, sparrow: 0 };
    const spMax = Math.max(1, Math.floor(o.threads * 0.6));
    const sp = { runs: 0, adopted: 0, fits: 0, failed: '', tasks: 0, okTasks: 0, merged: 0, mode: mode.mode, kinds: {} };
    let startEff = null;
    const effs = (l) => l.sheets.map((_, k) => SB.sheetEff(bj, l, k));
    const offer = (l) => { if (!best || l.fitness < best.fitness - 1e-9) { if (!best) startEff = effs(l); if (alloc) { if (best) alloc.credit(l.by === 'sparrow' ? 'sparrow' : l.by === 'separate' ? 'separate' : 'search', best.fitness - l.fitness, best.fitness, now()); else alloc.start(now(), l); }
      best = l; quietAt = bestAt = now(); if (o.onBest) o.onBest(l, bestAt); if (!l.by) searchAt = bestAt; return true; } return false; };
    const stopping = [];
    const finishRun = async () => {
      if (done) return; done = true;
      clearInterval(guard); clearInterval(ticker);
      clearTimeout(deadline);
      const elapsed = now();
      for (const w of workers.concat(spW)) stopping.push(w.terminate());
      await Promise.all(stopping);
      resolve({ moves, profile: o.profile ? Prof.merge([Prof.snapshot()].concat([...profs.values()])) : null, startEff, endEff: best ? effs(best) : [], layout: best, bestAt: bestAt / 1000, gens: ga.generation, evals, sp, avg: alloc.average(elapsed), sep: sepD ? { tasks: sepD.memory.ok + sepD.memory.failed, ok: sepD.memory.ok } : null, split, mode: driver ? driver.mode : mode.mode, reason: mode.why, ms: elapsed });
    };
    const addNest = (i) => {
      const w = new Worker(__filename, { workerData: { kind: 'nest', data: { ...data, workerIndex:i, workerCount:split.nest }, seed: o.seed * 101 + i }, execArgv: ['--no-warnings'] });
      w.busy = false;
      w.on('message', (m) => {
        if (done) return;
        if (m.type === 'pairBest') { offer(m.result); return; }
        if (m.cache && o.onCache) o.onCache(i,m.cache);
        if (m.type === 'profile') { profs.set('n' + i, m.data); return; }
        if (m.type === 'separated' && m.info && m.info.moves) { const mv = m.info.moves; for (const [k, v] of Object.entries(mv.swaps)) { const a = moves.swaps[k] || (moves.swaps[k] = [0, 0]); a[0] += v[0]; a[1] += v[1]; } moves.extracted += mv.extracted; moves.broken += mv.broken; }
        if (w.sep && (m.type === 'improve' || m.type === 'separated')) { sepD.onMessage(workers, w, m); return; } // (a task of overlap and separate)
        if (m.type === 'improve') { if (compactLayout && compactLayout.by && !m.result.by) m.result.by = compactLayout.by; offer(m.result); return; }
        w.busy = false;
        if (m.type === 'compacted') { const cl = compactLayout; compacting = false; compactLayout = null; quietAt = now(); if (m.result) { if (cl && cl.by && !m.result.by) m.result.by = cl.by; offer(m.result); } }
        else {
          const ind = pending.get(m.job); pending.delete(m.job);
          if (ind) { ind.running = false; ind.fitness = m.result.fitness; evals++; }
          if (sepD) sepD.observe(m.result);
          offer(m.result);
          if (m.result.fitness < gaBest - 1e-9) { gaBest = m.result.fitness; compactQueue = m.result; }
        }
        pump();
      });
      w.on('error', (e) => { if (!done) { sp.failed = String(e); console.error(e); finishRun(); } });
      workers.push(w);
    };
    const stopSparrow = (why) => {
      if (done || spOff || !spW.length) return;
      spOff = true; sp.failed = why;
      const k = spW.length;
      for (const w of spW.splice(0)) stopping.push(w.terminate());
      if (!adapt) for (let i = 0; i < k; i++) addNest(workers.length);
      else { targets.sparrow = 0; if (alloc) alloc.setTechs(techs()); }
      pump();
    };
    // sparrow: the scheduling of the app (SparrowBridge.createDriver)
    const driver = split.sparrow ? SB.createDriver(bj, {
      best: () => (best ? { layout: best } : null),
      offer: (l) => { const ok = offer(l); if (ok) sp.adopted++; return ok; },
      post: (w, m) => { if (m.type === 'solveStrip' && o.log) console.log(`    [${(now() / 1000).toFixed(0)} s] w${w.index} strip method, tries ${m.tries}`); if (m.type === 'solveSheet' && o.log) console.log(`    [${(now() / 1000).toFixed(0)} s] w${w.index} ${m.task.kind} sheet ${m.task.k}: ${m.task.extras.length} extra units (${m.task.variant || ''}) density ${(100 * (m.task.density || 0)).toFixed(1)}% -> ${(100 * (m.task.target || 0)).toFixed(1)}%, ${m.seconds} s`); w.postMessage(m); },
      pump: () => pump(),
      stop: (why, quiet) => stopSparrow(why),
      compact: () => { if (best.by === 'sparrow') compactQueue = best; },
      seed: () => SB.seedFor(spBase, spSeq++),
      trivial: () => ga.trivial,
      now,
      maxRun: () => (adapt && alloc ? Allocator.maxRun(alloc, targets) : 0),
    }, { methods: o.methods }) : null;
    // overlap and separate: the scheduling of the app (Separate.createDriver)
    const sepD = o.separate !== false && !Separate.usable(bj) ? Separate.createDriver(bj, {
      best: () => (best ? { layout: best } : null),
      offer: (l) => offer(l),
      post: (w, m) => { if (o.log) console.log(`    [${(now() / 1000).toFixed(0)} s] w${w.index} separate ${m.task.kind} sheet ${m.task.k}: ${m.task.extras.length} extra units`); w.postMessage(m); },
      pump: () => pump(),
      now,
      seed: () => Math.floor(Math.random() * 1e9),
      quietFor: () => now() - searchAt,
      compacting: () => compacting || !!compactQueue,
      sparrowActive: () => !!driver && !spOff && spW.length > 0,
      event: (e) => { if (o.log && e.type === 'end') console.log(`    [${(now() / 1000).toFixed(0)} s] w${e.worker} separate ${e.kind} sheet ${e.k} ${e.ok ? 'OK' : 'nothing'}`); },
      cap: adapt ? () => targets.separate | 0 : undefined,
    }) : null;
    const techs = () => ['search'].concat(sepD ? ['separate'] : [], driver && !spOff ? ['sparrow'] : []);
    alloc = Allocator.create({ techs: techs(), total: o.threads, now: 0 }); // (without adaptive threads it only measures: the average threads per technique)
    const allocTick = () => {
      alloc.setTechs(techs());
      alloc.sample(now(), { search: workers.filter((w) => w.busy && !w.sep).length, separate: workers.filter((w) => w.sep).length, sparrow: spW.filter((w) => w.busy).length });
      if (!adapt) return;
      const T = alloc.update(now(), { separate: !!sepD && sepD.hasWork(workers), sparrow: !!driver && !spOff && (spW.length === 0 || driver.mode === 'single' || driver.waiting(spW)) });
      targets = Allocator.capSparrow(Object.assign({ search: 0, separate: 0, sparrow: 0 }, T), spMax, !!sepD);
      if (driver && !spOff) while (spW.length < Math.min(spMax, targets.sparrow)) addSparrow(spW.length);
    };
    const ticker = setInterval(() => { if (!done) { allocTick(); pump(); } }, 500);
    const pump = () => {
      if (done) return;
      if (now() >= o.timeMs) { finishRun(); return; }
      if (driver) {
        let room = targets.sparrow - spW.filter((w) => w.busy).length; // (adaptive: the busy workers and as many free ones as sparrow may use)
        driver.pump(adapt ? spW.filter((w) => w.busy || !w.ready || room-- > 0) : spW);
      }
      let room = adapt ? (targets.search | 0) - workers.filter((x) => x.busy && !x.sep).length : Infinity;
      if (best && best.sheets.length > 1) {
        if (now() - bestAt > 8000 && (pump.promotedAt === undefined || pump.promotedAt < bestAt || now() - pump.promotedAt > 20000)) {
          pump.promotedAt = now();
          if (typeof ga.promote === 'function') ga.promote(new Set(best.sheets[best.sheets.length - 1].placements.map((p) => p.id)));
        }
        if (!compactQueue && !compacting && now() - quietAt > 8000) { compactQueue = best; quietAt = now(); }
      }
      if (compactQueue && !compacting) {
        const w = room > 0 ? workers.find((x) => !x.busy) : null;
        if (w) {
          room--; w.busy = true; compacting = true;
          const layout = compactQueue; compactQueue = null; compactLayout = layout;
          w.postMessage({ type: 'compact', job: ++seq, layout, sheetQueue: job.queue, budget: Math.max(200, Math.min(10000, 1500 + 60 * job.instances.length, o.timeMs - now())) });
        }
      }
      if (sepD) sepD.pump(workers);
      for (const w of workers) {
        if (w.busy) continue;
        if (room <= 0) break;
        const ind = ga.population.find(p=>p.pair && p.fitness === undefined && !p.running)
          || ga.population.find((p) => p.fitness === undefined && !p.running);
        if (!ind) break;
        ind.running = true; w.busy = true; room--;
        const id = ++seq;
        pending.set(id, ind);
        w.postMessage({ type: 'eval', job: id, order: ind.order.map((i) => (ind.sp && ind.sp[i] ? { id: i, t: job.instances[i].t, r: ind.rot[i] || 0, s: 1 } : { id: i, t: job.instances[i].t, r: ind.rot[i] || 0 })), sheetQueue: job.queue, pat: ind.pat, pair:ind.pair, neighbors: ind.neighbors });
      }
      if (ga.population.every((p) => p.fitness !== undefined)) {
        if (ga.trivial) { if (!compactQueue && !compacting && !workers.some((w) => w.busy) && !(driver && (adapt && !spW.length ? true : driver.waiting(spW))) && !(sepD && (adapt ? sepD.hasWork(workers) : sepD.waiting(workers)))) finishRun(); return; }
        ga.next(); pump();
      }
    };
    for (let i = 0; i < split.nest; i++) addNest(i);
    const addSparrow = (i) => {
      const w = new Worker(__filename, { workerData: { kind: 'sparrow', data: { types: job.types, sheets: job.sheets, cfg, counts: job.counts, debug: o.profile ? true : undefined }, seed: o.seed * 211 + i }, execArgv: ['--no-warnings'] });
      w.busy = false; w.ready = false; w.index = i; w.runs = 0; w.noFit = 0; w.improved = false;
      w.on('message', (m) => {
        if (done) return;
        if (m.type === 'profile') { profs.set('s' + i, m.data); return; }
        if (spOff) return;
        if (m.type === 'solved') {
          sp.runs++;
          if (m.info.fits) sp.fits++;
          if (m.info.kind) { sp.tasks++; const K = sp.kinds[m.info.kind] || (sp.kinds[m.info.kind] = { tasks: 0, ok: 0, ms: 0 }); K.tasks++; K.ms += m.info.ms; if (m.info.ok) { K.ok++; sp.okTasks++; } }
          if (o.log && m.info.kind === 'strip') console.log(`    [${(now() / 1000).toFixed(0)} s] w${w.index} strip ${m.info.ok ? 'OK' : 'failed'} after ${(m.info.ms / 1000).toFixed(1)} s, sheets ${m.info.sheets.join('+')} ${m.info.error} ${JSON.stringify(m.info.rejected)}`); else if (o.log && m.info.kind) console.log(`    [${(now() / 1000).toFixed(0)} s] w${w.index} ${m.info.kind} ${m.info.ok ? 'OK' : 'failed'} after ${(m.info.ms / 1000).toFixed(1)} s, ${m.info.seen} candidates, ${m.info.fits} short enough, adopted ${m.info.adopted}${m.info.error ? ', error: ' + m.info.error : ''}${Object.keys(m.info.rejected).length ? ', refused ' + JSON.stringify(m.info.rejected) : ''}`);
        }
        if (m.type === 'merged') { if (m.result) sp.merged++; if (o.log) console.log(`    [${(now() / 1000).toFixed(0)} s] w${w.index} merge into a changed best: ${m.result ? 'ok' : 'not possible'}`); }
        driver.onMessage(spW, w, m);
      });
      w.on('error', (e) => stopSparrow(String(e && e.message || e)));
      spW.push(w);
    };
    if (!adapt) for (let i = 0; i < split.sparrow; i++) addSparrow(i);
    const deadline = o.strictTime ? setTimeout(finishRun, Math.max(0,o.timeMs-now())) : null;
    const guard = setInterval(() => { if (!done && best && now() >= o.timeMs + 15000) finishRun(); }, 1000); // a compaction that overruns
    pump();
  });
}

// ---------- main ----------
async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
  const timeS = +opt('time', 60), threads = +opt('threads', Math.max(2, Math.min(os.cpus().length - 1, 8))), seed = +opt('seed', 1000), mode = opt('sparrow', 'compare'), sepOpt = opt('separate', 'on'), adOpt = opt('adaptive', 'on'), log = args.includes('--log');
  if (!['compare', 'on', 'off'].includes(mode)) { console.error('--sparrow=compare|on|off'); process.exit(1); }
  const which = args.filter((a) => !a.startsWith('--'));
  // the five switches of the push step (see the header): the runs per job
  const FL = { holes: 'sepHoles', swapsmart: 'sepSmartSwap', fine: 'sepFine', sets: 'sepSets', goal: 'sepGoal' };
  const cfgOf = (on) => { const c = {}; for (const [k, f] of Object.entries(FL)) c[f] = on.includes(k); return c; };
  const sepList = [];
  if (opt('sepvariants', '')) for (const n of opt('sepvariants', '').split(',')) { if (n === 'sepnone') sepList.push({ name: 'sepnone', cfg: cfgOf([]) }); else if (n === 'all') sepList.push({ name: 'all', cfg: cfgOf(Object.keys(FL)) }); else if (FL[n]) sepList.push({ name: n, cfg: cfgOf([n]) }); else { console.error('--sepvariants: sepnone, all or ' + Object.keys(FL).join(', ')); process.exit(1); } }
  else if (opt('sepflags', '')) { const l = opt('sepflags', '').split(',').filter((n) => n !== 'none'); sepList.push({ name: l.length ? l.join('+') : 'sepnone', cfg: cfgOf(l) }); }
  else if (opt('sep4', '')) sepList.push({ name: opt('sep4', '') === 'off' ? 'sepnone' : 'all', cfg: cfgOf(opt('sep4', '') === 'off' ? [] : Object.keys(FL)) });
  else sepList.push({ name: '', cfg: {} });
  const profN = args.includes('--profile') ? 40 : opt('profile', '') ? (opt('profile', '') === 'all' ? 1e9 : +opt('profile', '')) : 0;
  const names = !which.length || which.includes('all') ? NAMES : which.includes('multi') ? MULTI_NAMES : which;
  if (!['on', 'off'].includes(sepOpt) || !['on', 'off'].includes(adOpt)) { console.error('--separate=on|off --adaptive=on|off'); process.exit(1); }
  console.log(`time ${timeS} s per run, ${threads} threads in all, seed ${seed}, sparrow ${mode}, separate ${sepOpt}, adaptive ${adOpt}${opt('zones', '') ? ', zones ' + opt('zones', '') : ''}${args.includes('--fill') ? ', fill all holes' : ''}`);
  const rows = [];
  for (const name of names) {
    const job = jobOf(name);
    const bj = { types: job.types, sheets: job.sheets, queue: job.queue, instances: job.instances, cfg: Object.assign({}, job.cfg, { sparrow: true }) };
    const md = SB.modeOf(bj);
    const netAll = job.instances.reduce((s, i) => s + netOf(job.types[i.t]), 0);
    const s0 = job.sheets[job.queue[0]];
    console.log(`\n== ${name}: ${job.instances.length} parts (${job.types.length} types), ${job.queue.length} x sheet ${s0.bbW.toFixed(0)} x ${s0.bbH.toFixed(0)}, placement ${job.cfg.placement}, spacing ${job.cfg.spacing}, margin ${job.cfg.margin}, rotations ${job.cfg.rotations}, part area ${(100 * netAll / (s0.bbW * s0.bbH)).toFixed(0)}% of the first sheet; sparrow: ${md.mode ? md.mode + ' mode, ' + SB.threadSplit(threads).sparrow + ' of ' + threads + ' threads' : 'not applicable (' + md.why + ')'}`);
    const vopt = opt('variants', '');
    const names2 = vopt ? vopt.split(',') : (mode === 'compare' ? ['off', 'app'] : [mode === 'on' ? 'app' : 'off']);
    for (const vn of names2) {
      let on = vn !== 'off', na = false;
      const methods = { off: {}, app: {}, fill: { fill: true, worst: false, strip: false }, strip: { fill: false, worst: false, strip: true }, both: { fill: true, worst: false, strip: true }, worst: { fill: false, worst: true, strip: true }, 'worst-nostrip': { fill: false, worst: true, strip: false } }[vn];
      if (!methods) { console.error('unknown variant ' + vn); process.exit(1); }
      if (on && !md.mode && vn === 'app') { on = false; na = true; } // (as the app: where sparrow cannot work, the job runs without it)
      if (on && !md.mode) { console.log('  sparrow on: skipped (not applicable)'); continue; }
      if (on && md.mode === 'single' && vn !== 'worst' && vn !== 'both' && vn !== 'app') continue;
      for (const sv of sepList) {
      const r = await runOne(job, { seed, timeMs: timeS * 1000, threads, sparrow: on, separate: sepOpt === 'on', adaptive: adOpt === 'on', log, methods, sepCfg: sv.cfg, profile: profN > 0 });
      if (opt('dump', '')) { fs.mkdirSync(opt('dump', ''), { recursive: true }); fs.writeFileSync(path.join(opt('dump', ''), `${name}-${vn}-${seed}.json`), JSON.stringify(r.layout)); }
      const L = r.layout, v = validate(job, L);
      const placed = job.instances.length - L.unplaced.length;
      const by = L.by === 'sparrow' ? 'sparrow' : L.by === 'separate' ? 'separate' : 'nest';
      const ps = v.perSheet, lastS = ps[ps.length - 1], earlier = ps.slice(0, -1);
      const fillEarlier = earlier.length ? earlier.reduce((a, x) => a + x.fill, 0) / earlier.length : null;
      const row = { name, variant: (sv.name ? sv.name + ' ' : '') + (on ? (vn === 'both' ? 'sparrow on' : 'sparrow ' + vn) : na ? 'sparrow n/a' : 'sparrow off') + (sepOpt === 'on' ? ' +sep' : ' -sep') + (adOpt === 'on' ? ' +ad' : ' -ad'), sep: r.sep, avg: r.avg, effStart: r.startEff, effEnd: r.endEff, placed, total: job.instances.length, sheets: L.sheets.length, used: v.used, lastUsed: lastS ? lastS.used : 0, fillEarlier, unplaced: L.unplaced.length, fitness: L.fitness, util: utilisation(L, job), at: r.bestAt, by, valid: v.ok };
      rows.push(row);
      console.log(`  ${row.variant.padEnd(34)} placed ${placed}/${row.total}  sheets ${row.sheets}  last sheet used ${row.lastUsed.toFixed(1)} mm  fill of earlier sheets ${fillEarlier === null ? '-' : (100 * fillEarlier).toFixed(1) + '%'}  unplaced ${row.unplaced}  fitness ${L.fitness.toFixed(3)}  material use ${(100 * row.util).toFixed(1)}%  last improvement ${row.at.toFixed(1)} s  best by ${by}  gens ${r.gens} evals ${r.evals}` +
        (on ? `  [sparrow ${r.mode}: ${r.split.sparrow} threads, ${r.sp.runs} runs, ${r.sp.adopted} layouts adopted${r.mode === 'multi' ? ', tasks ' + r.sp.okTasks + '/' + r.sp.tasks + ' ok ' + JSON.stringify(r.sp.kinds) + ', merged ' + r.sp.merged : ''}${r.sp.failed ? ', STOPPED: ' + r.sp.failed : ''}]` : '') + (r.sep ? `  [separate: ${r.sep.ok} of ${r.sep.tasks} tasks gave a better layout]` : '') + `  [average threads: ${Object.entries(r.avg).map(([k, v]) => k + ' ' + v.toFixed(1)).join(', ')}]`);
      if (r.moves && (Object.keys(r.moves.swaps).length || r.moves.extracted || r.moves.broken)) console.log(`             push moves: swaps tried/ok ${Object.entries(r.moves.swaps).map(([k, v]) => k + ' ' + v[0] + '/' + v[1]).join(', ') || '-'}, parts taken out of holes ${r.moves.extracted}, sets broken ${r.moves.broken}`);
      if (r.profile) { const Prof = require(path.join(ROOT, 'js/profiler.js')); console.log('             profile (ms, merged over all threads, most self time first):\n' + Prof.text(Prof.rows(r.profile).slice(0, profN)).split('\n').map((l) => '               ' + l).join('\n')); }
      const pc = (a) => (a || []).map((x) => (x === null ? "-" : (100 * x).toFixed(1))).join(" / ");
      console.log(`             sheet efficiency (net area / sheet area, %) at the start: ${pc(row.effStart)}  at the end: ${pc(row.effEnd)}`);
      console.log(`             check (true outlines, ${ps.length} sheets): ${v.ok ? 'valid' : 'INVALID'}, smallest distance ${v.minDistance === null ? '> cut-off' : v.minDistance.toFixed(3) + ' mm'} (spacing ${job.cfg.spacing}), overlaps ${v.overlaps} (deepest crossing ${(1000 * v.maxDepth).toFixed(1)} um), outside margin ${v.outside}, ${v.checked} close pairs` + (v.errors.length ? '\n               ' + v.errors.join('\n               ') : ''));
      }
    }
  }
  console.log('\nsummary (' + timeS + ' s, ' + threads + ' threads, seed ' + seed + ')');
  console.log('  job          variant             placed   sheets  last used  earlier fill  unplaced  fitness      material use  last impr.  best by  valid');
  for (const r of rows) console.log(`  ${r.name.padEnd(12)} ${r.variant.padEnd(34)}  ${`${r.placed}/${r.total}`.padEnd(7)}  ${String(r.sheets).padEnd(6)}  ${`${r.lastUsed.toFixed(1)} mm`.padEnd(9)}  ${(r.fillEarlier === null ? '-' : (100 * r.fillEarlier).toFixed(1) + '%').padEnd(12)}  ${String(r.unplaced).padEnd(8)}  ${r.fitness.toFixed(3).padEnd(11)}  ${`${(100 * r.util).toFixed(1)}%`.padEnd(12)}  ${`${r.at.toFixed(1)} s`.padEnd(9)}  ${r.by.padEnd(7)}  ${r.valid ? 'yes' : 'NO'}`);
  process.exit(rows.some((r) => !r.valid) ? 1 : 0);
}
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
else module.exports = { jobOf, validate, utilisation, runOne, NAMES, MULTI_NAMES };
