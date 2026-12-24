// the tight search for small jobs (SheetFill.createTight, js/partners.js, tightGrow): node test/tight-small.test.js
const assert = require('node:assert');
const Core = require('../js/nest-core');
const Fill = require('../js/sheet-fill');
const Partners = require('../js/partners');
const Bench = require('../tools/sparrow-bench');
const area = (r) => Math.abs(r.reduce((s, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return s + x * v - u * y; }, 0)) / 2;
// a 600 x 400 sheet cut into pieces that fit exactly with 2 mm between them, and a second copy: two full sheets
const pieces = [[[0, 0], [200, 0], [120, 396], [0, 396]], [[0, 0], [158, 0], [158, 396], [-80, 396]], [[0, 0], [234, 0], [234, 150], [100, 150], [100, 396], [0, 396]], [[0, 0], [132, 0], [132, 244], [0, 244]]]
  .map((r) => { const x = Math.min(...r.map((p) => p[0])); return r.map((p) => [p[0] - x, p[1]]); });
function job(cfg, orient) {
  const types = pieces.map((r) => ({ rings: [r], area: area(r), orient: Object.assign({}, orient) })), counts = [2, 2, 2, 2], instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  return { cfg: Object.assign({ spacing: 2, margin: 2, rotations: 4, tolerance: 0.3, placement: 'gravity', trueShape: true, sets: false, partInPart: true, patterns: false, snug: false, sheetFill: true }, cfg),
    types, counts, instances, queue: Array(6).fill(0), sheets: [{ bbW: 600, bbH: 400, area: 240000, rings: [[[0, 0], [600, 0], [600, 400], [0, 400]]] }] };
}
function run(data, seed, evals) {
  const core = Core.create(structuredClone(data)), found = [];
  const s = Fill.createTight(Core, data, core, data.queue, { seed, evals });
  while (!s.run(40, (v) => found.push(v)));
  return found;
}
{
  for (const seed of [1, 3]) { // 3: the leaning with joined pairs
  const data = job(), a = run(data, seed, 300), b = run(data, seed, 300);
  assert(a.length, 'a layout');
  a.forEach((v, i) => { assert(Bench.validate(data, v, 0.01).ok && !v.unplaced.length); if (i) assert(v.fitness < a[i - 1].fitness); });
  assert.deepStrictEqual(a.map((v) => v.fitness), b.map((v) => v.fitness));
  assert(data.types.every((t) => !t._base), 'the job is left as it was');
  console.log('tight search: valid, better each time, repeatable,', a.at(-1).sheets.length, 'sheets');
  }
}
// (the rectangle, type 3, looks the same after half a turn: two rotations are 0 and 90 for it, as everywhere in the engine)
for (const [name, cfg, orient, ok] of [['2 rotations', { rotations: 2 }, {}, (p) => p.angle % (p.t === 3 ? 90 : 180) === 0], ['own rotation limit', {}, { rotations: 1 }, (p) => p.angle % 360 === 0]]) {
  const got = [1, 3].flatMap((seed) => run(job(Object.assign({ preRotate: false }, cfg), orient), seed, 120)).flatMap((v) => v.sheets.flatMap((s) => s.placements));
  assert(got.length && got.every((p) => ok(p) && !p.flip), name);
  console.log('limits kept:', name);
}
{ // the scheduler: every second search of a small job is tight, never on a large one
  for (const [n, want] of [[8, [true, false, true, false]], [60, [false, false, false, false]]]) {
    const data = job(); data.instances = Array.from({ length: n }, (x, i) => ({ id: i, t: i % 4, area: 1 })); data.counts = [n / 4, n / 4, n / 4, n / 4];
    const sent = [], w = {}, D = Fill.createDriver(data, { best: () => ({ layout: { fitness: 1e9 } }), post: (x, m) => sent.push(m), offer() {}, threads: 4, cap: () => 1, seed: 0, now: () => 0 });
    for (let k = 0; k < 4; k++) { D.pump([w]); D.onMessage(w, { type: 'filled', done: true }); }
    assert.deepStrictEqual(sent.map((m) => !!m.tight), want);
  }
  const sent = [], D = Fill.createDriver(job(), { best: () => ({ layout: { fitness: 1e9 } }), post: (x, m) => sent.push(m), offer() {}, threads: 6, cap: () => 1, seed: 0, now: () => 0 });
  D.pump(Array.from({ length: 6 }, () => ({})));
  assert.deepStrictEqual(sent.map((m) => !!m.tight), [true, false], 'side by side from six threads on');
  console.log('scheduling: ok');
}
{ // two wedges save space together; exact growth never falls short of the spacing by more than the rounding
  const data = job(), core = Core.create(structuredClone(data)), T = Partners.table(core, data, {});
  assert(T.done && T.gain[1] > 1000 && T.gain[1] === T.gain[4] && Partners.table(core, data, { flush: 0 }).gain[1] === 0);
  const CL = require('../lib/clipper.js'), sq = [{ X: 0, Y: 0 }, { X: 50000, Y: 0 }, { X: 50000, Y: 50000 }, { X: 0, Y: 50000 }];
  const g = Core.tightGrow([sq], 1000, 25)[0], xs = g.map((p) => p.X);
  assert(Math.max(...xs) <= 51002 && Math.min(...xs) >= -1002 && CL.Clipper.Area(g) > 51000 * 51000);
  console.log('partners and exact growth: ok');
}
{ // joined pairs (js/part-roles.js): two interlocking parts become one outline, its members lie clear of each other at any turn
  const Roles = require('../js/part-roles.js'), Partners = require('../js/partners.js'), NC = require('../js/nest-core.js');
  const L = [[0, 0], [600, 0], [600, 200], [200, 200], [200, 600], [0, 600]], S = [[0, 0], [390, 0], [390, 390], [0, 390]];
  const types = [L, S].map((r) => ({ rings: [r], area: Bench.area ? Bench.area(r) : Math.abs(r.reduce((s, a, i) => { const b = r[(i + 1) % r.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2, orient: {} }));
  const data = { types, counts: [1, 1], sheets: [{ bbW: 2000, bbH: 2000, area: 4e6, rings: [[[0, 0], [2000, 0], [2000, 2000], [0, 2000]]] }],
    cfg: { spacing: 2, margin: 2, tolerance: 0.3, rotations: 4, trueShape: true, tightGrow: true, sets: false, patterns: false } };
  const core = NC.create(data), list = Roles.joins(core, data, Partners.table(core, data, {}));
  assert.strictEqual(list.length, 1); assert(list[0].full > 0.95, 'fills the hollow');
  for (const at of [{ angle: 0, flip: false }, { angle: 37, flip: false }, { angle: 211.5, flip: false }]) {
    const placed = Roles.spread(list[0], { ...at, x: 1000000, y: 1000000 }).map((p, id) => ({ id, ...p }));
    assert(core.fitSheet(placed, 0, { counts: [1, 1], anyAngle: true }), 'members clear at ' + at.angle);
  }
  assert.strictEqual(Roles.of({ rings: [[[0, 0], [900, 0], [900, 100], [0, 100]]], area: 9e4 }, 4e6), 'S');
  // the browser worker loads the files in turn: a file that looks one up while loading must come after it
  const order = [...require('fs').readFileSync(require('path').join(__dirname, '../js/nest-worker.js'), 'utf8').matchAll(/'([\w-]+\.js)'/g)].map((m) => m[1]);
  assert(order.indexOf('part-roles.js') > order.indexOf('ga.js') && order.indexOf('part-roles.js') < order.indexOf('tight-fill.js'), 'worker load order');
  console.log('joined pairs: clear at every turn, loaded in time');
}
{ // the shared store of fits (cfg.fitStore) only saves time: the same layouts, also when it is so small that it keeps dropping
  for (const seed of [1, 3]) {
    const all = [{ fitStore: false }, {}, { fitStorePoints: 300 }].map((c) => run(job(c), seed, 300).map((v) => v.fitness));
    assert(all[0].length); assert.deepStrictEqual(all[1], all[0]); assert.deepStrictEqual(all[2], all[0]);
  }
  console.log('shared fits: same layouts');
}
{ // batches (SheetFill.createBatch, not used by the app): frozen sheets stay, every part once, never worse
  const data = job({ sheetFill: true }), core = Core.create(structuredClone(data)), first = run(data, 1, 60)[0];
  const B = Fill.createBatch(Core, data, core, data.queue, { layout: first, seed: 0, evals: 60 });
  for (let i = 0; i < 12; i++) B.run(20);
  assert(B.best.fitness <= first.fitness && Bench.validate(data, B.best, 0.01).ok && !B.best.unplaced.length);
  console.log('batches: valid, not worse,', B.stats.batches, 'batches');
}
