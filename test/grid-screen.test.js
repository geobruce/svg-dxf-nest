// Compare complete placements, including rotations, IDs and ties, with the
// exact-only path. Exercise word boundaries, narrow strips, holes and flips.
const assert = require('node:assert/strict');
const NestCore = require('../js/nest-core');
const Geo = require('../js/geometry');
const GA = require('../js/ga');
{
  const cfg = { trueShape: true, placement: 'gravity' };
  const job = { cfg, queue: Array(5).fill(0), types: Array(24) };
  const instances = Array.from({ length: 24 }, (_, id) => ({ id, t: id, area: 24 - id, nOri: 4 }));
  const ga = new GA(instances, { population: 4, neighbors: GA.tryNeighbors(job) });
  const [base, paired] = ga.population;
  assert(!base.neighbors && paired.neighbors);
  assert.deepEqual(paired.order, base.order);
  assert(ga.mutate(paired, 0).neighbors);
  assert(ga.mate(paired, base)[0].neighbors);
  assert(!GA.tryNeighbors({ ...job, queue: [0] }));
}
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
{
  const types = [rect(10,80), rect(20,40), [[0,0],[40,0],[0,40]], rect(10,80)]
    .map((r,t) => ({ rings:[r], area:Math.abs(Geo.area(r)), orient:{ rotations:t === 3 ? 1 : 4 } }));
  const instances = types.map((p,t) => ({ id:t, t, area:p.area, nOri:p.orient.rotations }));
  const job = { types, instances, queue:[0], sheets:[{ bbW:100, bbH:100 }], cfg:{ trueShape:true, rotations:4 } };
  const ga = new GA(instances, { population:4, geometryJob:job });
  const candidate = ga.population[1];
  assert.equal(candidate.order[0], 2); // equal-area wedge before rectangular fillers
  assert.equal(candidate.rot[0] % 2, 1); // long edge horizontal
  assert.equal(candidate.rot[3], 0); // fixed rotation
  assert.deepEqual(candidate.order.slice().sort(), [0,1,2,3]);
}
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
    if (k === 0) {
      const paired = cores.map(c => c.evaluate(order, [0, 0, 0, 0], null, false, undefined, true));
      assert.deepEqual(paired[1], paired[0]);
      assert.deepEqual(cores[1].evaluate(order, [0, 0, 0, 0]), reference);
    }
  }
  blocked += cores[1].stats.gridBlocked || 0;
}
assert(blocked > 0);
console.log('Grid screen: 32 identical layouts,', blocked, 'blocked attempts');
