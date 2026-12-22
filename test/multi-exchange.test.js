const assert = require('node:assert/strict');
const NestCore = require('../js/nest-core');

const shape = (w, h) => ({
  rings: [[[0, 0], [w, 0], [w, h], [0, h]]], area: w * h, bbW: w, bbH: h
});
const part = (id, x) => ({ id, t: id, r: 0, angle: 0, flip: false, xi: x * 1000, yi: 1000 });
const queue = [0, 0, 0];
const types = [40, 35, 46, 30, 24].map(w => shape(w, 95));
const core = NestCore.create({
  types, counts: types.map(() => 1), sheets: [shape(100, 100)],
  cfg: { spacing: 1, margin: 1, rotations: 1, tolerance: 0.1, sets: false }
});
const layout = {
  sheets: [[part(0, 1), part(1, 42.1)], [part(2, 1), part(3, 48.1)], [part(4, 1)]]
    .map(placements => ({ si: 0, placements })),
  unplaced: []
};
layout.fitness = core.compact(layout, queue, 0).fitness;
const original = JSON.stringify(layout);
const moves = [{ id: 4, k: 0 }, { id: 1, k: 1 }, { id: 3, k: 0 }];
assert.equal(core.transferChain(layout, moves.slice(0, 2), queue), null);
assert.equal(core.transferChain(layout, moves.concat({ id: 3, k: 1 }), queue), null);
assert.equal(core.transferChain(layout, moves, queue, Date.now()), null);
const sheetIds = result => result.sheets.map(s => s.placements.map(p => p.id).sort()).sort();
const expected = [[0, 3, 4], [1, 2]];
assert.deepEqual(sheetIds(core.transferChain(layout, moves, queue)), expected);
assert.equal(JSON.stringify(layout), original);

// Neither earlier sheet can take the tail, and a single ejection
// cannot fit on the remaining stock. A second ejection closes the route.
const improvements = [];
const result = core.compact(layout, queue, 1000, candidate => improvements.push(candidate));
assert.ok(result.exchanges > 0);
assert.deepEqual(sheetIds(result), expected);
assert.ok(improvements.some(candidate => candidate.sheets.length === 2));
assert.equal(JSON.stringify(layout), original);
console.log('OK multi-sheet exchanges');
