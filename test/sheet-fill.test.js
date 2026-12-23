// sheet-by-sheet filling (js/sheet-fill.js): node test/sheet-fill.test.js
const assert = require('node:assert');
const Core = require('../js/nest-core');
const Fill = require('../js/sheet-fill');
const Bench = require('../tools/sparrow-bench');

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const SHEET = { bbW: 600, bbH: 400, area: 240000, rings: [rect(600, 400)] };
function job(cfg, extra) {
  // L shapes, triangles and rectangles: a little under three sheets
  const shapes = [[[0, 0], [300, 0], [300, 90], [90, 90], [90, 260], [0, 260]], [[0, 0], [280, 0], [0, 200]], rect(190, 150), rect(120, 80)];
  const counts = [4, 6, 4, 8];
  const area = (r) => Math.abs(r.reduce((s, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return s + x * v - u * y; }, 0)) / 2;
  const types = shapes.map((r) => ({ rings: [r], area: area(r), orient: { flip: false } }));
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  return Object.assign({ cfg: Object.assign({ spacing: 2, margin: 2, rotations: 4, tolerance: 0.3, placement: 'gravity', trueShape: true, sets: false, partInPart: false, patterns: false, snug: false }, cfg),
    types, counts, instances, queue: Array(8).fill(0), sheets: [SHEET] }, extra);
}
const poses = (l) => l.sheets.map((s) => s.placements.map((p) => [p.id, p.xi, p.yi, p.angle, +p.flip].join(',')).join(';')).join('|');
function solve(data, opts) {
  const core = Core.create(structuredClone(data));
  const search = Fill.create(Core, data, core, data.queue, opts);
  const offered = [];
  while (!search.run(7, (v) => offered.push(v.fitness)));
  return { best: search.best, offered, core, search };
}
function valid(data, l) {
  assert.strictEqual(l.unplaced.length, 0);
  const ids = l.sheets.flatMap((s) => s.placements.map((p) => p.id)).sort((a, b) => a - b);
  assert.deepStrictEqual(ids, data.instances.map((p) => p.id), 'every part exactly once');
  const strict = Bench.validate(data, l, 0.01);
  assert.ok(strict.ok, strict.errors.join('; '));
}

const data = job();
const a = solve(data, { seed: 1, evals: 200 });
valid(data, a.best);
assert.ok(a.best.sheets.length <= 4, a.best.sheets.length + ' sheets');
assert.ok(a.offered.length && a.offered.every((f, i) => !i || f < a.offered[i - 1]), 'only improvements are reported');
console.log('valid result, every part once,', a.best.sheets.length, 'sheets');

assert.strictEqual(poses(solve(data, { seed: 1, evals: 200 }).best), poses(a.best));
console.log('same seed, same layout (whatever the size of the slices)');

// never worse than the layout it was given: with an unbeatable one nothing is reported and it stays
const keep = { fitness: a.best.fitness * 0.5, mark: true };
const b = solve(data, { seed: 2, evals: 100, incumbent: keep });
assert.strictEqual(b.offered.length, 0);
assert.strictEqual(b.best, keep);
const c = solve(data, { seed: 1, evals: 200, incumbent: a.best });
assert.ok(c.best.fitness <= a.best.fitness);
console.log('never worse than the incumbent');

// jobs it is not for
for (const [name, d] of [['one sheet in the queue', job({}, { queue: [0] })], ['box nesting', job({ trueShape: false })],
  ['fits one sheet', job({}, { counts: [1, 1, 1, 1] })]]) {
  assert.strictEqual(Fill.create(Core, d, Core.create(structuredClone(d)), d.queue, {}), null, name);
  assert.ok(Fill.reason(d, d.queue), name);
}
console.log('declines unsupported jobs');

// a second sheet kind with a no-cut zone, and a grain
const mixed = job({}, { sheets: [SHEET, { bbW: 700, bbH: 420, area: 294000, rings: [rect(700, 420)], keepouts: [[[300, 0], [340, 0], [340, 120], [300, 120]]], grain: 0 }], queue: [1, 0, 0, 0, 0] });
mixed.types[1].orient = { grain: 0, flip: false };
const m = solve(mixed, { seed: 0, evals: 120 });
valid(mixed, m.best);
for (const s of m.best.sheets) if (s.si === 1) for (const p of s.placements) if (p.t === 1) assert.ok(p.angle % 180 === 0, 'grain kept');
console.log('mixed sheets, no-cut zone, grain');

// the app's driver: slices per worker, at most the allowed number
const posts = [], layout = { fitness: 1e12 };
const large = { ...data, cfg: { ...data.cfg, tightSmall: false } }; // the rule for large jobs (small ones: test/tight-small.test.js)
const driver = Fill.createDriver(large, { threads: 6, best: () => ({ layout }), post: (w, msg) => posts.push([w, msg]), offer: () => {}, seed: 0 });
const ws = [0, 1, 2, 3, 4, 5, 6, 7].map(() => ({ busy: false }));
driver.pump(ws);
assert.strictEqual(posts.length, 1, 'six threads: one keeps a search');
const two = [], d8 = Fill.createDriver(large, { threads: 8, best: () => ({ layout }), post: (w, msg) => two.push(msg), offer: () => {}, seed: 0 });
d8.pump(ws.map(() => ({ busy: false })));
assert.strictEqual(two.length, 2);
assert.notStrictEqual(two[0].seed, two[1].seed);
assert.ok(!two[0].total && two[1].total > 1200, 'the first search is short, the next ones are long');
driver.onMessage(ws[0], { type: 'filled', done: false });
driver.pump(ws);
assert.strictEqual(posts[1][0], posts[0][0]);
assert.strictEqual(posts[1][1].fresh, false);
assert.strictEqual(Fill.createDriver(job({}, { queue: [0] }), {}), null);
console.log('driver: a quarter of the threads keep a search, and it stays with its worker');
console.log('sheet-fill: ok');

// cfg.bigAngles: more angles for the big awkward parts, never against a grain or a part's own orientation limits
{
  const d = job({ bigAngles: true });
  d.types[1].orient = { grain: 0, flip: false };
  const r = solve(d, { seed: 3, evals: 200 });
  valid(d, r.best);
  const angles = (t) => r.best.sheets.flatMap((s) => s.placements).filter((p) => p.t === t).map((p) => p.angle % 90);
  assert.ok(angles(1).every((a) => a === 0), 'grain part keeps its angles');
  assert.strictEqual(Core.create(structuredClone(d)).adoptLayout(r.best.sheets.map((s) => ({ si: s.si, placements: s.placements.map((p) => ({ ...p, angle: p.t === 1 ? p.angle + 45 : p.angle, x: p.xi, y: p.yi })) })), [], d.queue), null);
  console.log('big angles: valid, limits kept');
}

// cfg.fillPush: the push step while filling only adds checked sheets
{
  const d = job({ fillPush: true });
  const r = solve(d, { seed: 2, evals: 200 });
  valid(d, r.best);
  assert.strictEqual(poses(solve(d, { seed: 2, evals: 200 }).best), poses(r.best));
  console.log('push while filling: valid and repeatable,', r.search.stats.pushed, 'sheets gained a part');
}
