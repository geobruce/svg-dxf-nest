// node tools/bench-suite.js [--seeds=3] [--seed=n] [--jobs=01,...,17,stairs] [--ms=2000] [--stairs-ms=19000] [--cfg=sheetFill,bigAngles=0,..] [--json=file] [--measure=path/to/nest-core.js]
//   node tools/bench-suite.js --report=a.json,b.json   merges the result files of parallel runs and prints the table
// --cfg sets engine flags (name = true, name=number). The JSON holds the layouts too (tools/best-nestings.js reads it).
// Run from the folder that holds debug/ (private inputs). Each job runs the paired search through the Lab evaluator, once per seed
// (cfg.seed; seed 0 is the historical behaviour). Prints sheets, placed/total, strict validity, time to the final sheet count and the
// offcut (largest empty rectangle on any sheet). strict = no overlap and spacing kept within 0.01 mm; * = not exact to 0 mm, per job and as the median over seeds, then totals.
const fs = require('node:fs');
const path = require('node:path');
const Core = require('../js/nest-core');
const Lab = require('../js/search-lab');
const Bench = require('./sparrow-bench');
const { load } = require('./compare-pairs');
const measure = process.argv.find(a => a.startsWith('--measure='));
const Measure = measure ? require(path.resolve(measure.slice(10))) : Core;
const arg = (n, d) => (process.argv.find(a => a.startsWith('--' + n + '=')) || '').slice(n.length + 3) || d;
const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN; };

const flags = Object.fromEntries(arg('cfg', '').split(',').filter(Boolean).map(f => { const [k, v] = f.split('='); return [k, v === undefined ? true : v === 'false' ? false : v === 'true' ? true : +v]; }));
// share of the sheet area covered by parts: of the last sheet, and the mean of the others
function fills(job, layout) {
  const f = layout.sheets.map(s => s.placements.reduce((n, p) => n + job.types[p.t].area, 0) / job.sheets[s.si].area);
  return { lastFill: f.at(-1) || 0, restFill: f.length > 1 ? f.slice(0, -1).reduce((a, b) => a + b, 0) / (f.length - 1) : 0 };
}

async function runJob(name, seed, ms) {
  const job = await load(name);
  Object.assign(job.cfg, { seed, pairPortfolio: true, pairTimeMs: ms }, flags);
  const t0 = Date.now(), core = Core.create(job), lab = await Lab.evaluator(Core, job, core);
  const order = job.instances.map(({ id, t, area }) => ({ id, t, area, r: core.nOri[t] > 1 ? 1 : 0 })).sort((a, b) => b.area - a.area || a.id - b.id);
  const seen = [];
  const layout = lab.evaluate(order, job.queue, null, false, null, false, true, v => { if (!v.unplaced.length) seen.push([v.sheets.length, Date.now() - t0]); });
  const total = Date.now() - t0;
  const strict = Bench.validate(job, layout, 0.01), exact = Bench.validate(job, layout, 0);
  const placed = layout.sheets.reduce((n, s) => n + s.placements.length, 0);
  const finalSheets = layout.sheets.length;
  const hit = seen.find(([n]) => n <= finalSheets);
  const off = Measure.measureOffcut(job, layout);
  return { name, seed, sheets: finalSheets, placed, total: job.instances.length, strict: strict.ok && !layout.unplaced.length, exact: exact.ok,
    msToFinal: hit ? hit[1] : total, ms: total, offW: off.w, offH: off.h, offArea: off.area, offSheet: off.sheet + 1,
    ...fills(job, layout), fitness: layout.fitness, flags,
    layout: { sheets: layout.sheets.map(s => ({ si: s.si, placements: s.placements.map(p => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi })) })), unplaced: layout.unplaced },
    fingerprint: layout.sheets.map(s => s.placements.map(p => [p.id, p.xi, p.yi, p.angle, +p.flip].join(',')).join(';')).join('|') };
}

function summarize(rows) {
  const names = [...new Set(rows.map(r => r.name))].sort((a, b) => (a === 'stairs') - (b === 'stairs') || a.localeCompare(b));
  console.log('job   sheets placed/total strict  to-final  offcut wxh mm  last% rest%   [per seed: sheets/offcut k/last%/ms]');
  const medians = names.map(name => {
    const mine = rows.filter(r => r.name === name).sort((a, b) => a.seed - b.seed), med = k => median(mine.map(r => r[k]));
    const m = { name, sheets: med('sheets'), best: Math.min(...mine.map(r => r.sheets)), placed: med('placed'), total: mine[0].total, strict: mine.every(r => r.strict), exact: mine.every(r => r.exact),
      msToFinal: med('msToFinal'), offArea: med('offArea'), offW: med('offW'), offH: med('offH'), lastFill: med('lastFill'), restFill: med('restFill') };
    console.log(name.padEnd(6), String(m.sheets).padStart(5), (m.placed + '/' + m.total).padStart(11), String(m.strict + (m.exact ? '' : '*')).padStart(6),
      String(Math.round(m.msToFinal)).padStart(8) + 'ms', ' ', Math.round(m.offW) + ' x ' + Math.round(m.offH), (100 * m.lastFill).toFixed(0), (100 * m.restFill).toFixed(0), ' ',
      '[' + mine.map(r => r.sheets + '/' + Math.round(r.offArea / 1000) + 'k/' + (100 * r.lastFill).toFixed(0) + '/' + r.ms).join(' ') + ']');
    return m;
  });
  const sum = f => medians.reduce((n, m) => n + f(m), 0);
  console.log('TOTAL sheets median', sum(m => m.sheets), 'best', sum(m => m.best), 'placed', sum(m => m.placed) + '/' + sum(m => m.total), 'all strict', medians.every(m => m.strict),
    'sum of offcut areas (m2)', (sum(m => m.offArea) / 1e6).toFixed(2), 'median ms to final', Math.round(median(medians.map(m => m.msToFinal))));
  return medians;
}

(async () => {
  const report = arg('report', '');
  if (report) { summarize(report.split(',').flatMap(f => JSON.parse(fs.readFileSync(f, 'utf8')).rows)); return; }
  const seeds = +arg('seeds', 3), one = arg('seed', ''), names = arg('jobs', '01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17,stairs').split(',');
  const ms = +arg('ms', 2000), stairsMs = +arg('stairs-ms', 19000);
  const rows = [];
  for (const name of names)
    for (let seed = one === '' ? 0 : +one; seed < (one === '' ? seeds : +one + 1); seed++) rows.push(await runJob(name, seed, name === 'stairs' ? stairsMs : ms));
  const medians = summarize(rows);
  const json = arg('json', '');
  if (json) fs.writeFileSync(json, JSON.stringify({ rows, medians }));
  if (!medians.every(m => m.strict && m.placed === m.total)) process.exitCode = 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
