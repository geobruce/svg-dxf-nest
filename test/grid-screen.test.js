// Compare complete placements, including rotations, IDs and ties, with the
// exact-only path. Exercise word boundaries, narrow strips, holes and flips.
const assert = require('node:assert/strict');
const NestCore = require('../js/nest-core');
const Geo = require('../js/geometry');
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
let seed = 1298, blocked = 0;
const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
for (const w of [191, 192, 193, 320]) {
  const h = 146;
  const types = [[rect(105, 78)], [rect(70, 50)], [rect(64, 32)], [rect(31, 33)], [rect(2, 102)],
    [[[0, 0], [75, 4], [51, 26], [18, 19], [6, 95]]],
    [rect(93, 90), rect(73, 70).map(([x, y]) => [x + 10, y + 10]).reverse()]]
    .map(rings => ({ rings, area: Math.abs(Geo.area(rings[0])), orient: { flip: true } }));
  const cores = [false, true].map(gridScreen => NestCore.create({
    types: structuredClone(types), sheets: [{ rings: [rect(w, h)], area: w * h, bbW: w, bbH: h }],
    cfg: { gridScreen, spacing: w % 2, margin: w % 3, sets: false, patterns: false, snug: false, rotations: 4 }
  }));
  for (let k = 0; k < 8; k++) {
    const order = Array.from({ length: 18 }, (_, id) => ({ id, t: id % types.length, r: Math.floor(rnd() * 8), key: rnd() }))
      .sort((a, b) => a.key - b.key);
    const [reference, actual] = cores.map(c => c.evaluate(order, [0, 0, 0, 0]));
    assert.deepEqual(actual, reference);
  }
  blocked += cores[1].stats.gridBlocked || 0;
}
assert(blocked > 0);
console.log('Grid screen: 32 identical layouts,', blocked, 'blocked attempts');
