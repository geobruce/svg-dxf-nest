// node tools/replay-nest.js path/to/debug.zip [seconds] [workers] [seed] [--compare | --target=9] [--baseline | --all | --global | --geometry]
// Rebuild the search from job.json without using the saved winning layout.
const fs = require('fs');
const Zip = require('../js/zip');
const Bench = require('./sparrow-bench');
const NestCore = require('../js/nest-core');
const assert = require('node:assert/strict');

async function main() {
  const flags = process.argv.slice(2);
  const args = flags.filter(a => !['--global', '--geometry', '--baseline', '--all'].includes(a));
  const targets = args.filter(a => a.startsWith('--target='));
  const target = targets.length ? Number(targets[0].slice(9)) : null;
  const [file, seconds = '60', threads = '8', seed = '1000', extra] = args.filter(a => a !== '--compare' && !targets.includes(a));
  if (!file || extra !== undefined || ![seconds, threads, seed].every(v => Number.isSafeInteger(+v) && +v > 0) || +threads > 64 ||
      (target !== null && (targets.length !== 1 || args.includes('--compare') || !Number.isSafeInteger(target) || target < 1)))
    throw Error('Usage: node tools/replay-nest.js debug.zip [seconds] [workers] [seed] [--compare | --target=9] [--baseline | --all | --global | --geometry]');
  const files = await Zip.read(fs.readFileSync(file));
  const entry = files.find(f => f.name === 'job.json');
  if (!entry) throw Error('No job.json in archive');
  const job = JSON.parse(new TextDecoder().decode(entry.data));
  if (flags.includes('--baseline')) Object.assign(job.cfg, { geometrySeed:false, globalRepair:false, wasmNearest:false });
  if (flags.includes('--all') || flags.includes('--geometry')) job.cfg.geometrySeed = true;
  if (flags.includes('--all') || flags.includes('--global')) job.cfg.globalRepair = true;
  if (flags.includes('--all')) job.cfg.wasmNearest = true;
  console.log({ globalRepair: !!job.cfg.globalRepair, geometrySeed: !!job.cfg.geometrySeed,
    wasmRequested: job.cfg.wasmNearest !== false });
  if (job.cfg.seedDrawn && job.seeds?.length) throw Error('Replay requires a job without a drawn-layout seed');
  if (job.sheetDefs.some(s => s.rings || s.keepouts?.length) || job.sheets.some(s => s.rings.length !== 1 || s.rings[0].length !== 4 || s.keepouts?.length))
    throw Error('The benchmark validator requires plain rectangular sheets');
  console.log(job.instances.length, 'parts,', job.types.length, 'types,', job.queue.length, 'sheets');
  if (args.includes('--compare')) {
    const order = job.instances.map(({ id, t, area }) => ({ id, t, area, r: 0 })).sort((a, b) => b.area - a.area);
    let reference;
    for (const gridScreen of [false, true]) {
      const input = structuredClone(job);
      input.cfg.gridScreen = gridScreen;
      const start = performance.now(), core = NestCore.create(input);
      const layout = core.evaluate(order, input.queue);
      const ms = Math.round(performance.now() - start);
      console.log({ gridScreen, ms, nfp: core.stats.nfp, skipped: core.stats.gridBlocked || 0 });
      if (reference) assert.deepEqual(layout, reference);
      reference = layout;
    }
    console.log('Identical first layout');
    return;
  }
  let fewest = Infinity;
  const hits = [];
  const result = await Bench.runOne(job, {
    timeMs: +seconds * 1000, threads: +threads, seed: +seed,
    sparrow: job.cfg.sparrow, separate: job.cfg.separate, adaptive: job.cfg.adaptive,
    onBest(layout, ms) {
      if (layout.unplaced.length) return;
      if (target !== null && layout.sheets.length <= target && ms < seconds * 1000) hits.push({ layout, ms });
      if (layout.sheets.length >= fewest) return;
      fewest = layout.sheets.length;
      console.log((ms / 1000).toFixed(3), 's to', fewest, 'sheets', layout.by || 'search/compact');
    }
  });
  if (!result.layout) throw Error('Time expired before the first layout');
  const check = Bench.validate(job, result.layout, 0.01);
  console.log({ evals: result.evals, sheets: result.layout.sheets.length, unplaced: result.layout.unplaced.length,
    valid: check.ok, minDistance: check.minDistance, errors: check.errors, sparrow: result.sp.runs,
    sparrowFailure: result.sp.failed, separate: result.sep, averageWorkers: result.avg });
  if (!check.ok || result.layout.unplaced.length) process.exitCode = 1;
  if (target !== null) {
    const hit = hits.find(h => Bench.validate(job, h.layout, 0.01).ok);
    const met = check.ok && !result.layout.unplaced.length && result.layout.sheets.length <= target && !!hit;
    const last = result.layout.sheets[result.layout.sheets.length - 1];
    const lastArea = last?.placements.reduce((sum, p) => sum + job.types[p.t].area, 0);
    console.log({ target, hitMs: hit?.ms ?? null, met, lastParts: last?.placements.length,
      lastFillPercent: last && +(100 * lastArea / job.sheets[last.si].area).toFixed(2) });
    if (!met) process.exitCode = 1;
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
