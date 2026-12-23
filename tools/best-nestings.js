// The best validated layout per bench job, kept outside the code so no change can lose it. Run from the folder that holds debug/.
//   node tools/best-nestings.js                      list the records (each one checked again)
//   node tools/best-nestings.js --record=a.json,..   offer the layouts of bench-suite --json files; only a better one replaces a record
//   node tools/best-nestings.js --check=a.json,..    better / equal / worse than the record, per job and seed (nothing is written)
// Records: debug/best-nestings/<job>.json (private, git-ignored); the replaced one is kept as <job>.prev.json.
// Every version is compared with the same objective: the fitness nest-core gives the layout. A record whose stored fitness no longer
// matches means the objective changed; the tool then stops instead of comparing unlike numbers.
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');
const Core = require('../js/nest-core');
const Bench = require('./sparrow-bench');
const { load } = require('./compare-pairs');
const arg = n => (process.argv.find(a => a.startsWith('--' + n + '=')) || '').slice(n.length + 3);
const DIR = path.resolve('debug/best-nestings');
const jobs = new Map();

async function jobOf(name) {
  if (!jobs.has(name)) { const job = await load(name); jobs.set(name, { job, core: Core.create(structuredClone(job)) }); }
  return jobs.get(name);
}
// exact engine check plus the independent strict check (0.01 mm): the scored layout and its numbers, or a text
async function score(name, layout) {
  const { job, core } = await jobOf(name);
  const v = core.adoptLayout(layout.sheets, layout.unplaced, job.queue, { anyAngle: true });
  if (!v) return 'engine: ' + core.adoptWhy();
  const strict = Bench.validate(job, v, 0.01);
  if (!strict.ok) return 'strict: ' + strict.errors[0];
  const off = Core.measureOffcut(job, v);
  const fill = v.sheets.map(s => s.placements.reduce((n, p) => n + job.types[p.t].area, 0) / job.sheets[s.si].area);
  return { fitness: v.fitness, sheets: v.sheets.length, unplaced: v.unplaced.length, offcut: { w: off.w, h: off.h, area: off.area, sheet: off.sheet + 1 }, lastFill: fill.at(-1),
    layout: { sheets: v.sheets.map(s => ({ si: s.si, placements: s.placements.map(p => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi })) })), unplaced: v.unplaced } };
}
const same = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));
async function record(name) {
  const file = path.join(DIR, name + '.json');
  if (!fs.existsSync(file)) return null;
  const r = JSON.parse(fs.readFileSync(file, 'utf8'));
  const s = await score(name, r.layout);
  if (typeof s === 'string') throw Error('record ' + name + ' no longer validates (' + s + '): stop');
  if (!same(s.fitness, r.fitness)) throw Error('record ' + name + ': fitness ' + r.fitness + ' is now ' + s.fitness + ', the objective changed: stop');
  return r;
}
const line = r => `${r.sheets} sheets, offcut ${Math.round(r.offcut.w)} x ${Math.round(r.offcut.h)}, last sheet ${(100 * r.lastFill).toFixed(0)}%, fitness ${r.fitness.toFixed(0)}`;
const rowsOf = list => list.split(',').flatMap(f => JSON.parse(fs.readFileSync(f, 'utf8')).rows);

async function main() {
  const rec = arg('record'), check = arg('check');
  if (rec) {
    fs.mkdirSync(DIR, { recursive: true });
    let commit = '';
    try { commit = execSync('git rev-parse --short HEAD', { cwd: __dirname }).toString().trim(); } catch (e) { /* no git */ }
    for (const row of rowsOf(rec)) {
      const s = await score(row.name, row.layout);
      if (typeof s === 'string') { console.log(row.name, 'seed', row.seed, 'rejected:', s); process.exitCode = 1; continue; }
      const old = await record(row.name);
      if (old && !(s.fitness < old.fitness && !same(s.fitness, old.fitness))) continue;
      const file = path.join(DIR, row.name + '.json'), tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ job: row.name, commit, seed: row.seed, flags: row.flags || {}, saved: new Date().toISOString(), ...s }));
      if (old) fs.copyFileSync(file, path.join(DIR, row.name + '.prev.json'));
      fs.renameSync(tmp, file);
      console.log(row.name, 'seed', row.seed, old ? 'replaces the record:' : 'first record:', line(s));
    }
  } else if (check) {
    const best = new Map();
    for (const row of rowsOf(check)) {
      const old = await record(row.name);
      const s = await score(row.name, row.layout);
      if (typeof s === 'string') { console.log(row.name, 'seed', row.seed, 'INVALID:', s); process.exitCode = 1; continue; }
      const verdict = !old ? 'no record' : same(s.fitness, old.fitness) ? 'equal' : s.fitness < old.fitness ? 'better' : 'worse';
      const b = best.get(row.name);
      if (!b || s.fitness < b.s.fitness) best.set(row.name, { s, old, verdict });
      console.log(row.name, 'seed', row.seed, verdict, '|', line(s), old ? '| record: ' + line(old) : '');
    }
    const count = { better: 0, equal: 0, worse: 0, 'no record': 0 };
    for (const [, b] of best) count[b.verdict]++;
    console.log('best run per job:', JSON.stringify(count), 'worse:', [...best].filter(([, b]) => b.verdict === 'worse').map(([n, b]) => n + (b.s.sheets > b.old.sheets ? ' (more sheets)' : '')).join(' ') || '-');
  } else {
    const names = fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => /^[^.]+\.json$/.test(f)).map(f => f.slice(0, -5)) : [];
    let sheets = 0;
    for (const n of names) { const r = await record(n); sheets += n === 'stairs' ? 0 : r.sheets; console.log(n.padEnd(7), line(r), '|', r.commit, 'seed', r.seed); }
    console.log(names.length, 'records; CutNest jobs total', sheets, 'sheets');
  }
}
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exitCode = 1; });
module.exports = { score };
