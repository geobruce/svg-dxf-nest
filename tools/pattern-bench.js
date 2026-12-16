/* Benchmark of the three "pattern" jobs (a human fits every part, the search has to find it):
 *   tetris   17 tetromino pieces on one 352 x 502 sheet (a 7 x 10 grid of 50 mm cells)
 *   octagon  8 curved wedges (4 types x 2) in an octagon sheet, box placement
 *   circle   61 circles / stars / half-stars on a 1504 x 1504 sheet
 * The jobs are test/fixtures/pattern-<name>-job.json (the engine input of a debug package, with seeds
 * [] and cfg.seedDrawn false: the drawn layout is never used by the search).
 *
 *   node tools/pattern-bench.js [tetris|octagon|circle|all] [--time=30] [--repeats=3] [--threads=8] [--root=PATH] [--human] [--patterns=off]
 *
 * --root=PATH   load js/ (nest-core.js, ga.js) from another copy of the repo (before/after comparisons)
 * --patterns=off  cfg.patterns false (no pattern candidates); default on
 * --dump=DIR    write each run's best layout to DIR/<job>-<run>.json (for spacing checks)
 * --human       no search: evaluate the human layout once (test/fixtures/pattern-human-seeds.json with
 *               evaluate(order, queue, null, true)) and print what it places and its material use
 *
 * The search is the app's: a GA population on the main thread, worker threads evaluating individuals,
 * ruin-and-recreate compaction of every new GA best on one worker, and, when the best stalls on several
 * sheets, the stagnation promote of the last sheet's parts and a re-compaction of the best.
 * Math.random is seeded per repeat (main thread and workers); timing still makes runs differ a little.
 *
 * Per job and repeat: parts placed / total, sheets used, material use (part area / used sheet area, the
 * last sheet counted by its used length unless placement is box, as js/app.js utilisation()), the time the
 * best was found, and whether the human target was reached (tetris 17/17 on 1 sheet, octagon 8/8, circle 61/61). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const HERE = path.join(__dirname, '..');

const seeded = (s) => { s = (s % 2147483646) + 1; return () => (s = (s * 16807) % 2147483647) / 2147483647; };

// ---------- worker thread: the engine, as js/nest-worker.js ----------
if (!isMainThread && workerData && workerData.engine) {
  Math.random = seeded(workerData.seed);
  const NestCore = require(path.join(workerData.root, 'js/nest-core.js'));
  const core = NestCore.create(workerData.data);
  parentPort.on('message', (m) => {
    if (m.type === 'eval') parentPort.postMessage({ type: 'result', job: m.job, result: core.evaluate(m.order, m.sheetQueue, null, false, m.pat) });
    else if (m.type === 'compact') {
      const onImprove = (r) => parentPort.postMessage({ type: 'improve', job: m.job, result: r });
      parentPort.postMessage({ type: 'compacted', job: m.job, result: core.compact(m.layout, m.sheetQueue, m.budget, onImprove) });
    }
  });
  return;
}

const JOBS = {
  tetris: { target: (r) => r.placed === r.total && r.sheets === 1, label: '17/17 on 1 sheet' },
  octagon: { target: (r) => r.placed === 8, label: '8/8' },
  circle: { target: (r) => r.placed === 61, label: '61/61' },
};
const loadJob = (name) => JSON.parse(fs.readFileSync(path.join(HERE, 'test/fixtures', `pattern-${name}-job.json`), 'utf8'));

// js/app.js utilisation(): the last sheet counts by its used length in the gravity direction (all of it for box)
function utilisation(layout, job) {
  let parts = 0, sheets = 0;
  layout.sheets.forEach((s, i) => {
    const sh = job.sheetDefs[s.si];
    for (const p of s.placements) parts += job.parts[p.t].area;
    const a = sh.w * sh.h;
    if (i === layout.sheets.length - 1 && job.cfg.placement !== 'box') {
      const frac = job.cfg.placement === 'gravity-y' ? s.bbMM.maxY / sh.h : s.bbMM.maxX / sh.w;
      sheets += a * Math.min(1, Math.max(frac, 0.0001));
    } else sheets += a;
  });
  return sheets ? parts / sheets : 0;
}

function summarize(layout, job, extra) {
  const total = job.instances.length;
  return Object.assign({ placed: total - layout.unplaced.length, total, sheets: layout.sheets.length, util: utilisation(layout, job), layout }, extra);
}

// one search: resolves with {placed, total, sheets, util, bestAt (s), gens, evals, compactions}
function runOne(root, job, seed, timeMs, nThreads) {
  const GA = require(path.join(root, 'js/ga.js'));
  const NestCore = require(path.join(root, 'js/nest-core.js'));
  // pattern candidates (cfg.patterns, as js/app.js: one core asks, the workers compute the same ones themselves)
  const counts = new Array(job.types.length).fill(0);
  for (const i of job.instances) counts[i.t]++;
  const tStart = Date.now(); // the search time includes finding the patterns, as in the app
  const core0 = NestCore.create({ types: job.types, sheets: job.sheets, cfg: job.cfg, seeds: [], counts });
  const nPat = job.cfg.patterns === false || typeof core0.patterns !== 'function' ? 0 : Math.min(3, core0.patterns().length);
  return new Promise((resolve) => {
    Math.random = seeded(seed);
    const ga = new GA(job.instances, { rotations: job.cfg.rotations, population: 10, mutation: 10, largestFirst: job.cfg.largestFirst, splitGenes: job.cfg.sets !== false && job.cfg.trueShape !== false, seedGene: false, patterns: nPat });
    const data = { types: job.types, sheets: job.sheets, cfg: job.cfg, seeds: [], counts };
    if (nPat) data.patterns = { si: 0, list: core0.patterns() }; // the workers use these candidates, as in the app
    const workers = [];
    let best = null, gaBest = Infinity, compactQueue = null, compacting = false, seq = 0, evals = 0, done = false, compactions = 0;
    let bestAt = 0, quietAt = 0, promotedAt = -1;
    const pending = new Map();
    const t0 = tStart;
    const now = () => Date.now() - t0;
    const offer = (l) => { if (!best || l.fitness < best.fitness - 1e-9) { best = l; quietAt = bestAt = now(); } };
    const finish = () => {
      if (done) return; done = true;
      clearInterval(guard);
      for (const w of workers) w.terminate();
      resolve(summarize(best, job, { bestAt: bestAt / 1000, gens: ga.generation, evals, compactions }));
    };
    const pump = () => {
      if (done) return;
      if (now() >= timeMs) { finish(); return; }
      if (best && best.sheets.length > 1) {
        // no better result for 8 s on several sheets: the last sheet's parts go first in a copy of the best order
        if (now() - bestAt > 8000 && (promotedAt < bestAt || now() - promotedAt > 20000)) {
          promotedAt = now();
          if (typeof ga.promote === 'function') ga.promote(new Set(best.sheets[best.sheets.length - 1].placements.map((p) => p.id)));
        }
        // stalled on several sheets: compact the best again (ruin and recreate is random)
        if (!compactQueue && !compacting && now() - quietAt > 8000) { compactQueue = best; quietAt = now(); }
      }
      if (compactQueue && !compacting) {
        const w = workers.find((x) => !x.busy);
        if (w) {
          w.busy = true; compacting = true;
          const layout = compactQueue; compactQueue = null;
          const budget = Math.max(200, Math.min(10000, 1500 + 60 * job.instances.length, timeMs - now()));
          w.postMessage({ type: 'compact', job: ++seq, layout, sheetQueue: job.queue, budget });
        }
      }
      for (const w of workers) {
        if (w.busy) continue;
        const ind = ga.population.find((p) => p.fitness === undefined && !p.running);
        if (!ind) break;
        ind.running = true; w.busy = true;
        const id = ++seq;
        pending.set(id, ind);
        w.postMessage({ type: 'eval', job: id, order: ind.order.map((i) => (ind.sp && ind.sp[i] ? { id: i, t: job.instances[i].t, r: ind.rot[i] || 0, s: 1 } : { id: i, t: job.instances[i].t, r: ind.rot[i] || 0 })), sheetQueue: job.queue, pat: ind.pat });
      }
      if (ga.population.every((p) => p.fitness !== undefined)) {
        if (ga.trivial) { if (!compactQueue && !compacting && !workers.some((w) => w.busy)) finish(); return; }
        ga.next(); pump();
      }
    };
    for (let i = 0; i < nThreads; i++) {
      const w = new Worker(__filename, { workerData: { engine: true, root, data, seed: seed * 101 + i } });
      w.busy = false;
      w.on('message', (m) => {
        if (m.type === 'improve') { offer(m.result); return; }
        w.busy = false;
        if (m.type === 'compacted') { compacting = false; compactions++; quietAt = now(); if (m.result) offer(m.result); }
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
    const guard = setInterval(() => { if (!done && best && now() >= timeMs + 15000) finish(); }, 1000); // a compaction that overruns
    pump();
  });
}

// the human layout: the seeded evaluation of the drawn parts, once
function humanRef(root, name) {
  const NestCore = require(path.join(root, 'js/nest-core.js'));
  const job = loadJob(name);
  const seeds = JSON.parse(fs.readFileSync(path.join(HERE, 'test/fixtures/pattern-human-seeds.json'), 'utf8'))[name];
  const core = NestCore.create({ types: job.types, sheets: job.sheets, cfg: Object.assign({}, job.cfg, { seedDrawn: true }), seeds });
  const order = job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
  return { job, res: summarize(core.evaluate(order, job.queue, null, true), job, {}) };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
  const timeS = +opt('time', 30), repeats = +opt('repeats', 3), threads = +opt('threads', 8);
  const root = path.resolve(opt('root', HERE));
  const patOff = opt('patterns', 'on') === 'off'; // --patterns=off: cfg.patterns false
  const dump = opt('dump', '');
  if (dump) fs.mkdirSync(dump, { recursive: true });
  const which = args.filter((a) => !a.startsWith('--'));
  const names = !which.length || which.includes('all') ? Object.keys(JOBS) : which;
  for (const n of names) if (!JOBS[n]) { console.error('unknown job ' + n + ' (tetris, octagon, circle, all)'); process.exit(1); }

  if (args.includes('--human')) {
    console.log(`human reference (drawn layout, evaluate(order, queue, null, true)), engine ${root}`);
    for (const n of names) {
      const { res } = humanRef(root, n);
      console.log(`  ${n.padEnd(8)} placed ${res.placed}/${res.total}  sheets ${res.sheets}  material use ${(100 * res.util).toFixed(1)}%  target ${JOBS[n].label}: ${JOBS[n].target(res) ? 'reached' : 'NOT reached'}`);
    }
    process.exit(0);
  }

  console.log(`engine ${root}\ntime ${timeS} s per run, ${repeats} repeats, ${threads} threads`);
  const summary = [];
  for (const n of names) {
    const job = loadJob(n);
    if (patOff) job.cfg.patterns = false;
    console.log(`\n== ${n}: ${job.instances.length} parts (${job.types.length} types), sheet ${job.sheetDefs.map((s) => `${s.qty} x ${s.w.toFixed(0)} x ${s.h.toFixed(0)}`).join(', ')}, placement ${job.cfg.placement}, rotations ${job.cfg.rotations}, target ${JOBS[n].label}`);
    if (!patOff) { // what the engine's patterns() finds for this job
      const counts = new Array(job.types.length).fill(0);
      for (const i of job.instances) counts[i.t]++;
      const c0 = require(path.join(root, 'js/nest-core.js')).create({ types: job.types, sheets: job.sheets, cfg: job.cfg, seeds: [], counts });
      if (typeof c0.patterns === 'function') {
        const t0 = Date.now(), P = c0.patterns();
        console.log(`  patterns(): ${P.length} found in ${Date.now() - t0} ms${c0.stats.patternErr ? ' ERROR ' + c0.stats.patternErr : ''}`);
        for (const p of P) console.log(`    ${p.name}  density ${(100 * p.density).toFixed(1)}%  places ${p.place.length} parts` + (p.info.cell ? `  cell ${p.info.cell.toFixed(0)} mm2  v1 ${p.info.v1.join(',')} v2 ${p.info.v2.join(',')} mm` : '  (exact construction)'));
      }
    }
    console.log('  run  placed   sheets  material use  best found at  gens  evals  target');
    const runs = [];
    for (let r = 0; r < repeats; r++) {
      const x = await runOne(root, job, 1000 + r, timeS * 1000, threads);
      x.hit = JOBS[n].target(x);
      if (dump) fs.writeFileSync(path.join(dump, `${n}-${r + 1}.json`), JSON.stringify(x.layout));
      runs.push(x);
      console.log(`  ${String(r + 1).padStart(3)}  ${`${x.placed}/${x.total}`.padEnd(7)}  ${String(x.sheets).padEnd(6)}  ${`${(100 * x.util).toFixed(1)}%`.padEnd(12)}  ${`${x.bestAt.toFixed(1)} s`.padEnd(13)}  ${String(x.gens).padEnd(4)}  ${String(x.evals).padEnd(5)}  ${x.hit ? 'yes' : 'no'}`);
    }
    const mean = (f) => runs.reduce((s, x) => s + f(x), 0) / runs.length;
    summary.push(`${n.padEnd(8)} mean placed ${mean((x) => x.placed).toFixed(2)}/${runs[0].total}  mean use ${(100 * mean((x) => x.util)).toFixed(1)}%  target hit ${runs.filter((x) => x.hit).length}/${runs.length}`);
  }
  console.log('\nsummary (' + timeS + ' s, ' + repeats + ' repeats)');
  for (const s of summary) console.log('  ' + s);
  process.exit(0);
}
if (require.main === module) main();
else module.exports = { JOBS, loadJob, utilisation, runOne, humanRef };
