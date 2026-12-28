/* Square packing challenge: the side is measured honestly, and the steps towards the record end. */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), S = require('../js/squares.js');
const near = (a, b, e) => assert(Math.abs(a - b) < (e || 1e-6), a + ' is not ' + b);
// the known best for 5: four corners and one square at 45 degrees in the middle
const s = S.RECORDS[5].side * 100, r = Math.SQRT1_2 * 100, five = [[0, 0], [s - 100, 0], [0, s - 100], [s - 100, s - 100]].map(([x, y]) => ({ x, y, angle: 0 })).concat({ x: s / 2, y: s / 2 - r, angle: 45 });
near(S.measure(five).side, S.RECORDS[5].side);
// an overlap makes the side larger, never smaller
const off = five.slice(); off[4] = { x: s / 2 + 1, y: s / 2 - r, angle: 45 }; assert(S.measure(off).side > S.RECORDS[5].side + 0.005);
near(S.depth(S.corners({ x: 0, y: 0 }), S.corners({ x: 98, y: 0 })), 2); assert(S.depth(S.corners({ x: 0, y: 0 }), S.corners({ x: 101, y: 0 })) < 0);
near(S.tilt({ angle: 90 }), 0); near(S.tilt({ angle: -45 }), 45); near(S.tilt({ angle: 89 }), 1);
for (const k of Object.keys(S.RECORDS).map(Number)) {
  const g = S.measure(S.grid(k)); assert.strictEqual(S.grid(k).length, k); near(g.side, Math.ceil(Math.sqrt(k))); assert(g.side > S.RECORDS[k].side);
  let share = S.START, tries = 0, t; while ((t = S.target(k, g.side, share)) !== null) { assert(t < g.side && t > S.RECORDS[k].side); share = S.after(share, false); assert(++tries < 10); }
  let best = g.side; share = S.START; tries = 0; while ((t = S.target(k, best, share)) !== null) { best = t; share = S.after(share, true); assert(++tries < 40); }
}
// reached from the feature list in the README only, not from the app
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
assert(read('README.md').includes('squares.html')); assert(!read('index.html').includes('squares'));
console.log('squares: ok');
