/* Sheets of several sizes: the mixes that are tried, and the score that lets less sheet area win. */
'use strict';
const assert = require('assert'), Mix = require('../js/sheet-mix'), Core = require('../js/nest-core'), Allocator = require('../js/allocator');
const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]], sheet = (w, h) => ({ rings: [box(w, h)], area: w * h, bbW: w, bbH: h });
const types = [{ rings: [box(90, 90)], area: 8100, orient: { rotations: null, flip: false, grain: null } }], sheets = [sheet(100, 100), sheet(300, 200), sheet(200, 100)];
const instances = [0, 1, 2, 3].map((id) => ({ id, t: 0 })), cfg = { spacing: 0, margin: 0, rotations: 4, trueShape: true, tolerance: 0.1, placement: 'gravity', sets: false, sheetAuto: true };
const job = () => ({ types, sheets, instances, cfg, queue: [0, 0, 1, 1, 2, 2] }), sorted = (q) => q.slice().sort().join(), area = (l) => l.reduce((s, si) => s + sheets[si].area, 0);
assert.ok(Mix.usable(job()) && !Mix.usable(Object.assign(job(), { queue: [0, 0] })) && !Mix.usable(Object.assign(job(), { cfg: {} })), 'only with several kinds and when the app may choose');
{
  const J = job(), M = Mix.create(J, 1), layout = { sheets: [{ si: 1 }], unplaced: [] }, seen = new Set();
  let q, n = 0;
  while ((q = M.next(layout))) { assert.strictEqual(sorted(q), sorted(M.base), 'every sheet stays in the list'); seen.add(q.join()); assert.ok(++n < 500, 'it ends'); }
  // 4 x 8100 = 32400: 40000 is the only smaller area that can hold them (two of 200 x 100, or one and two of 100 x 100)
  assert.ok([...seen].some((x) => x.startsWith('2,2,')) && [...seen].some((x) => /^(2,0,0|0,0,2|0,2,0)/.test(x)), [...seen].join(' | '));
  const list = J.queue; assert.ok(M.adopt({ sheets: [{ si: 2 }, { si: 2 }] })); assert.strictEqual(J.queue, list); assert.strictEqual(list.slice(0, 2).join(), '2,2'); assert.strictEqual(sorted(list), sorted(M.base));
  assert.ok(!M.adopt({ sheets: [{ si: 2 }, { si: 2 }] }), 'nothing new');
}
{ // the score: less sheet area wins, whatever the offcut and the order of the list
  const make = (auto) => { const c = Core.create({ types, instances, counts: [4], sheets, cfg: Object.assign({}, cfg, { sheetAuto: auto }) }); return (q) => c.evaluate(instances.map((i) => ({ id: i.id, t: 0, r: 0 })), q); };
  const one = make(true), big = one([1, 1, 0, 0, 2, 2]), two = one([2, 2, 1, 1, 0, 0]);
  assert.deepStrictEqual([big.sheets.map((s) => s.si), two.sheets.map((s) => s.si)], [[1], [2, 2]]);
  assert.ok(two.fitness < big.fitness, two.fitness + ' ' + big.fitness);
  assert.strictEqual(one([2, 2, 0, 0, 1, 1]).fitness, two.fitness, 'the order of the list does not count');
  assert.ok(area([2, 2]) < area([1]));
}
{ // one thread: every technique gets its turn, and sparrow may not keep it long
  const A = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 1, now: 0 }), got = {};
  A.start(0, { sheets: [], unplaced: [] });
  for (let t = 0; t < 60000; t += 500) { const T = A.update(t); assert.strictEqual(T.search + T.separate + T.sparrow, 1); for (const k in T) got[k] = (got[k] || 0) + T[k]; if (T.sparrow) assert.strictEqual(Allocator.maxRun(A, T), t < 9000 ? 15 : 30); }
  assert.ok(got.search > 20 && got.separate > 20 && got.sparrow > 20, JSON.stringify(got));
}
console.log('sheet-mix: ok');
