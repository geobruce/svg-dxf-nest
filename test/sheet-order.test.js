/* Sheets are used in the order of the list; a long list of equal sheets (the option "unlimited") costs nothing. */
'use strict';
const assert = require('assert'), Core = require('../js/nest-core');
const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]], sheet = (w, h) => ({ rings: [box(w, h)], area: w * h, bbW: w, bbH: h });
const make = (parts, sheets, queue) => {
  const types = parts.map(([w, h]) => ({ rings: [box(w, h)], area: w * h, orient: { rotations: null, flip: false, grain: null } })), instances = [];
  parts.forEach(([, , n], t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
  const core = Core.create({ types, instances, counts: parts.map((p) => p[2]), sheets, queue, cfg: { spacing: 0, margin: 0, rotations: 4, trueShape: true, tolerance: 0.1, placement: 'gravity', sets: false, patterns: false } });
  return { core, run: (q) => core.evaluate(instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), q || queue) };
};
const K = Core.SCALE || 1000, at = (id, x, y) => ({ id, t: 0, angle: 0, flip: false, x: x * K, y: y * K });
{ // two parts; a leftover of 100 x 100 and full sheets of 300 x 200
  const S = [sheet(100, 100), sheet(300, 200)], { core, run } = make([[90, 90, 2]], S, [0, 1, 1]);
  assert.deepStrictEqual(run().sheets.map((s) => s.si), [0, 1], 'the first sheet of the list first');
  assert.deepStrictEqual(run([1, 1, 0]).sheets.map((s) => s.si), [1], 'the other order');
  const both = core.adoptLayout([{ si: 0, placements: [at(0, 0, 0)] }, { si: 1, placements: [at(1, 0, 0)] }], [], [0, 1, 1], {});
  const skip = core.adoptLayout([{ si: 1, placements: [at(0, 0, 0), at(1, 100, 0)] }], [], [0, 1, 1], {});
  assert.ok(both && skip, core.adoptWhy()); assert.ok(both.fitness < skip.fitness, 'leaving the first sheet out does not pay: ' + both.fitness + ' ' + skip.fitness);
  const late = core.adoptLayout([{ si: 1, placements: [at(0, 0, 0), at(1, 100, 0)] }], [], [1, 1, 0], {});
  const more = core.adoptLayout([{ si: 1, placements: [at(0, 0, 0)] }, { si: 0, placements: [at(1, 0, 0)] }], [], [1, 1, 0], {});
  assert.ok(late.fitness < more.fitness, 'a later sheet is only used when needed');
}
{ // equal sheets: the score is what it was, however many there are
  const S = [sheet(200, 100)], { run } = make([[90, 90, 5]], S, [0, 0, 0]), few = run(), many = run(Array(400).fill(0));
  assert.strictEqual(few.sheets.length, 3); assert.strictEqual(many.sheets.length, 3); assert.strictEqual(few.fitness, many.fitness);
}
{ // a part that fits nowhere is tried on one empty sheet of a kind, not on all 400; a later kind still gets it
  const { run } = make([[500, 50, 1], [90, 90, 1]], [sheet(200, 100), sheet(600, 100)], []);
  let r = run(Array(400).fill(0)); assert.deepStrictEqual([r.sheets.length, r.unplaced], [1, [0]]);
  r = run(Array(400).fill(0).concat(1)); assert.deepStrictEqual([r.sheets.map((s) => s.si), r.unplaced], [[0, 1], []]);
}
console.log('sheet-order: ok');
