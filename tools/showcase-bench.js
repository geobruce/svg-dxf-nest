/* Benchmark of the showcase examples (examples/showcase-*.svg): each set is nested with its
 * option off and on (and the rotation variants), with the same seeds and time budget, the way the
 * app does it: a GA population on the main thread, a pool of worker threads evaluating
 * individuals, and ruin-and-recreate compaction of every new GA best on one of the workers.
 * Math.random is seeded (main thread and every worker), so the start is the same for every
 * variant; timing still makes runs differ a little, hence the repeats.
 *
 *   node tools/showcase-bench.js [set ...] [--time=10] [--repeats=3] [--threads=8] [--parallel=2] [--sets=compare] [--patterns=compare]
 *
 * --patterns=compare runs every variant without and with pattern candidates (the "Look for repeating patterns" setting).
 * --sets=compare runs every variant without and with sets (parts nested as compact groups).
 *
 * Prints, per variant: parts placed, sheets used and material use (part area / used sheet area,
 * the last sheet counted by its used length, as the app's status line does), mean over repeats.
 * The settings and sheets per set are the ones of EXAMPLES in js/app.js (keep them in step). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.join(__dirname, '..');

const seeded = (s) => { s = (s % 2147483646) + 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };

// ---------- worker thread: the engine, as js/nest-worker.js ----------
if (!isMainThread && workerData && workerData.engine) {
  Math.random = seeded(workerData.seed);
  const NestCore = require(path.join(ROOT, 'js/nest-core.js'));
  const core = NestCore.create(workerData.data);
  parentPort.on('message', (m) => {
    if (m.type === 'eval') parentPort.postMessage({ type: 'result', job: m.job, result: core.evaluate(m.order, m.queue, null, false, m.pat) });
    else if (m.type === 'compact') parentPort.postMessage({ type: 'compacted', job: m.job, result: core.compact(m.layout, m.queue, m.budget) });
  });
  return;
}

/* ---------- the sets (as EXAMPLES in js/app.js) ---------- */
const TESTED = { spacing: 2, margin: 5, rotations: 4, placement: 'gravity', trueShape: true, partInPart: true, snug: true, allRotations: false, largestFirst: false, edgeAlign: false, edgeMatch: false, allowMirror: false, sets: true, population: 10, mutation: 10, tolerance: 0.3 };
const SETS = {
  trueshape: { file: 'showcase-brackets.svg', sheets: [{ w: 1000, h: 650, qty: 1 }], settings: {},
    variants: { 'bounding boxes': { trueShape: false }, 'true shape': {} } },
  placement: { file: 'showcase-shelf-kit.svg', sheets: [{ w: 2000, h: 1000, qty: 1 }], settings: {},
    variants: { 'gravity left': { placement: 'gravity' }, 'gravity top': { placement: 'gravity-y' }, 'smallest box': { placement: 'box' } } },
  holes: { file: 'showcase-frames.svg', sheets: [{ w: 1000, h: 600, qty: 2 }], settings: {},
    variants: { 'holes off': { partInPart: false }, 'holes on': {} } },
  rotations: { file: 'showcase-gussets.svg', sheets: [{ w: 1000, h: 600, qty: 1 }], settings: {},
    variants: { '1 (none)': { rotations: 1 }, '2 (0/180)': { rotations: 2 }, '4 (90°)': { rotations: 4 }, '8 (45°)': { rotations: 8 } } },
  edges: { file: 'showcase-slanted.svg', sheets: [{ w: 1000, h: 620, qty: 1 }], settings: {},
    variants: { 'align off': {}, 'align edges': { edgeAlign: true }, 'align + match': { edgeAlign: true, edgeMatch: true } } },
  mirror: { file: 'showcase-chair-legs.svg', sheets: [{ w: 1000, h: 700, qty: 1 }], settings: {},
    variants: { 'mirror off': {}, 'mirror on': { allowMirror: true } } },
  // drawn cut gaps 2.6 mm: spacing 2 plus what simplification adds on both pieces (~1.5 x tolerance each) must stay below
  snug: { file: 'showcase-jigsaw-coasters.svg', sheets: [{ w: 870, h: 570, qty: 1 }], settings: { tolerance: 0.1 },
    variants: { 'snug off': { snug: false }, 'snug on': {} } },
};

// ---------- the job, as buildJob() in js/app.js ----------
function loadParts(file) {
  global.DOMParser = require(path.join(ROOT, 'test/fixtures/mini-dom.js')).DOMParser;
  const parseSVG = require(path.join(ROOT, 'js/import-svg.js'));
  const parseDXF = require(path.join(ROOT, 'js/import-dxf.js'));
  const Shapes = require(path.join(ROOT, 'js/shapes.js'));
  const text = fs.readFileSync(path.resolve(ROOT, 'examples', file), 'utf8');
  const raw = /\.dxf$/i.test(file) ? parseDXF(text, { tolerance: 0.05 }) : parseSVG(text, { tolerance: 0.05, unitlessMM: 0.2645833333 });
  return Shapes.mergeIdentical(Shapes.buildParts(raw.contours, { joinTolerance: 0.05 }).parts);
}
function buildJob(parts, sheetsDef, settings) {
  const GA = require(path.join(ROOT, 'js/ga.js'));
  const cfg = {
    spacing: settings.spacing, margin: settings.margin, rotations: Math.max(1, settings.rotations | 0), trueShape: settings.trueShape, partInPart: settings.partInPart,
    tolerance: settings.tolerance, placement: settings.placement, allRotations: settings.allRotations, snug: settings.snug, largestFirst: !!settings.largestFirst,
    edgeAlign: !!settings.edgeAlign, edgeMatch: !!settings.edgeMatch, sets: settings.sets !== false, patterns: settings.patterns !== false, keepoutGap: Math.max(settings.spacing, settings.margin),
  };
  const types = parts.map((p) => { const t = { rings: [p.outer].concat(p.holes), area: p.area }; if (settings.allowMirror) t.orient = { rotations: null, flip: true, grain: null }; return t; });
  const sheets = sheetsDef.map((s) => ({ rings: [[[0, 0], [s.w, 0], [s.w, s.h], [0, s.h]]], area: s.w * s.h, bbW: s.w, bbH: s.h }));
  const queue = [];
  sheetsDef.forEach((s, i) => { for (let k = 0; k < s.qty; k++) queue.push(i); });
  const instances = [];
  parts.forEach((p, t) => {
    const nOri = GA.orientationCount(types[t].orient || null, cfg.rotations, types[t].rings, cfg.edgeAlign, GA.symmetryOpts(cfg));
    for (let k = 0; k < (p.qty || 1); k++) instances.push({ id: instances.length, t, area: p.area, nOri });
  });
  const counts = new Array(types.length).fill(0);
  for (const i of instances) counts[i.t]++;
  return { types, sheets, queue, instances, cfg, parts, sheetsDef, counts };
}
// js/app.js utilisation(): the last sheet counts by its used length in the gravity direction
function utilisation(layout, job) {
  let parts = 0, sheets = 0;
  layout.sheets.forEach((s, i) => {
    const sh = job.sheetsDef[s.si];
    for (const p of s.placements) parts += job.parts[p.t].area;
    const a = sh.w * sh.h;
    if (i === layout.sheets.length - 1 && job.cfg.placement !== 'box') {
      const frac = job.cfg.placement === 'gravity-y' ? s.bbMM.maxY / sh.h : s.bbMM.maxX / sh.w;
      sheets += a * Math.min(1, Math.max(frac, 0.0001));
    } else sheets += a;
  });
  return sheets ? parts / sheets : 0;
}

// one run: resolves with {placed, total, sheets, util, extent, gens, evals}
function runOne(job, settings, seed, timeMs, nThreads) {
  const GA = require(path.join(ROOT, 'js/ga.js'));
  const NestCore = require(path.join(ROOT, 'js/nest-core.js'));
  const t0 = Date.now();
  return new Promise((resolve) => {
    const rnd = seeded(seed);
    Math.random = rnd;
    // pattern candidates (cfg.patterns), found once up front as the app asks one worker; the time counts
    const core0 = job.cfg.patterns === false || job.cfg.trueShape === false ? null : NestCore.create({ types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts });
    const nPat = core0 && typeof core0.patterns === 'function' ? Math.min(3, core0.patterns().length) : 0;
    const ga = new GA(job.instances, { rotations: job.cfg.rotations, population: settings.population, mutation: settings.mutation, largestFirst: job.cfg.largestFirst, splitGenes: job.cfg.sets !== false && job.cfg.trueShape !== false, patterns: nPat });
    const data = { types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts };
    if (nPat) data.patterns = { si: 0, list: core0.patterns() }; // the workers use these candidates, as in the app
    const workers = [];
    let best = null, gaBest = Infinity, compactQueue = null, compacting = false, seq = 0, evals = 0, done = false;
    const pending = new Map();
    const offer = (l) => { if (!best || l.fitness < best.fitness - 1e-9) best = l; };
    const finish = () => {
      if (done) return; done = true;
      for (const w of workers) w.terminate();
      const total = job.instances.length;
      resolve({ placed: total - best.unplaced.length, total, sheets: best.sheets.length, util: utilisation(best, job), gens: ga.generation, evals, layout: best });
    };
    const pump = () => {
      if (done) return;
      if (Date.now() - t0 >= timeMs) { finish(); return; }
      if (compactQueue && !compacting) {
        const w = workers.find((x) => !x.busy);
        if (w) {
          w.busy = true; compacting = true;
          const layout = compactQueue; compactQueue = null;
          const budget = Math.max(200, Math.min(Math.min(10000, 1500 + 60 * job.instances.length), timeMs - (Date.now() - t0)));
          w.postMessage({ type: 'compact', job: ++seq, layout, queue: job.queue, budget });
        }
      }
      for (const w of workers) {
        if (w.busy) continue;
        const ind = ga.population.find((p) => p.fitness === undefined && !p.running);
        if (!ind) break;
        ind.running = true; w.busy = true;
        const id = ++seq;
        pending.set(id, ind);
        w.postMessage({ type: 'eval', job: id, order: ind.order.map((i) => (ind.sp && ind.sp[i] ? { id: i, t: job.instances[i].t, r: ind.rot[i] || 0, s: 1 } : { id: i, t: job.instances[i].t, r: ind.rot[i] || 0 })), queue: job.queue, pat: ind.pat });
      }
      if (ga.population.every((p) => p.fitness !== undefined)) {
        if (ga.trivial) { if (!compactQueue && !compacting && !workers.some((w) => w.busy)) finish(); return; }
        ga.next(); pump();
      }
    };
    for (let i = 0; i < nThreads; i++) {
      const w = new Worker(__filename, { workerData: { engine: true, data, seed: seed * 101 + i } });
      w.busy = false;
      w.on('message', (m) => {
        w.busy = false;
        if (m.type === 'compacted') { compacting = false; if (m.result) offer(m.result); }
        else {
          const ind = pending.get(m.job); pending.delete(m.job);
          if (ind) { ind.running = false; ind.fitness = m.result.fitness; evals++; }
          offer(m.result);
          if (m.result.fitness < gaBest - 1e-9) { gaBest = m.result.fitness; compactQueue = m.result; }
        }
        pump();
      });
      w.on('error', (e) => { console.error(e); finish(); });
      workers.push(w);
    }
    setTimeout(() => { if (!done && best) finish(); }, timeMs + 15000); // a compaction that overruns
    pump();
  });
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
  const timeMs = +opt('time', 10) * 1000, repeats = +opt('repeats', 3), threads = +opt('threads', Math.max(1, Math.min(os.cpus().length - 1, 8)));
  const parallel = +opt('parallel', 1);
  const only = args.filter((a) => !a.startsWith('--'));
  const dump = opt('dump', '');
  const keys = only.length ? only : Object.keys(SETS);
  console.log(`time ${timeMs / 1000} s per run, ${repeats} repeats, ${threads} threads per run, ${parallel} run(s) at a time`);
  for (const key of keys) {
    const set = SETS[key];
    if (!set) { console.log('unknown set', key); continue; }
    const parts = loadParts(set.file);
    const area = parts.reduce((s, p) => s + p.area * p.qty, 0);
    const sheetArea = set.sheets.reduce((s, x) => s + x.w * x.h * x.qty, 0);
    console.log(`\n== ${key}: ${set.file}, ${parts.reduce((s, p) => s + p.qty, 0)} parts (${parts.length} types), part area ${(area / 1e6).toFixed(3)} m², sheets ${set.sheets.map((s) => `${s.qty} × ${s.w} × ${s.h}`).join(', ')} (${(100 * area / sheetArea).toFixed(0)}% of the sheet area)`);
    const variants = [];
    for (const [vname, v] of Object.entries(set.variants)) {
      if (opt('patterns', '') === 'compare') variants.push([vname + ' -pat', Object.assign({}, v, { patterns: false })], [vname + ' +pat', Object.assign({}, v, { patterns: true })]);
      else if (opt('sets', '') === 'compare') variants.push([vname + ' -sets', Object.assign({}, v, { sets: false })], [vname + ' +sets', Object.assign({}, v, { sets: true })]);
      else variants.push([vname, v]);
    }
    for (const [vname, v] of variants) {
      const settings = Object.assign({}, TESTED, set.settings, v);
      const job = buildJob(parts, set.sheets, settings);
      const runs = [];
      for (let r = 0; r < repeats; r += parallel) {
        const batch = [];
        for (let k = r; k < Math.min(repeats, r + parallel); k++) batch.push(runOne(job, settings, 1000 + k, timeMs, threads));
        runs.push(...(await Promise.all(batch)));
      }
      const mean = (f) => runs.reduce((s, x) => s + f(x), 0) / runs.length;
      const ext = (x) => { const s = x.layout.sheets[x.layout.sheets.length - 1]; return s ? `${s.bbMM.maxX.toFixed(0)}×${s.bbMM.maxY.toFixed(0)}` : '-'; };
      console.log(`  ${vname.padEnd(16)} placed ${mean((x) => x.placed).toFixed(1)}/${runs[0].total}  sheets ${mean((x) => x.sheets).toFixed(2)}  material use ${(100 * mean((x) => x.util)).toFixed(1)}%   [runs: ${runs.map((x) => `${x.placed}p ${x.sheets}s ${(100 * x.util).toFixed(1)}% last ${ext(x)}`).join(' | ')}]  gens ${mean((x) => x.gens).toFixed(0)}`);
      if (dump) fs.writeFileSync(path.join(dump, `${key}-${vname.replace(/[^\w]+/g, '_')}.json`), JSON.stringify({ parts: job.parts.map((p) => ({ rings: [p.outer].concat(p.holes), extras: p.extras })), sheets: set.sheets, layout: runs[0].layout }));
    }
  }
  process.exit(0);
}
if (require.main === module) main();
else module.exports = { SETS, TESTED, loadParts, buildJob, runOne, utilisation };
