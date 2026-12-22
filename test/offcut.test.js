// Offcut measure on simple hand-made layouts (node test/offcut.test.js)
const assert = require('node:assert/strict');
const Core = require('../js/nest-core');
const sq = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const job = { cfg: { spacing: 2, margin: 5 }, types: [{ rings: [sq(100, 100)] }, { rings: [[[0, 0], [100, 0], [0, 100]]] }],
  sheets: [{ bbW: 1000, bbH: 500, rings: [sq(1000, 500)] }] };
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
// empty sheet: whole area inside the margin
let o = Core.measureOffcut(job, { sheets: [{ si: 0, placements: [] }] });
near(o.w, 990, 0.01); near(o.h, 490, 0.01);
// one square in the left corner: strip to its right is full height, 1000-5-(5+100+2)=888 wide
o = Core.measureOffcut(job, { sheets: [{ si: 0, placements: [{ t: 0, angle: 0, flip: false, xi: 5000, yi: 5000 }] }] });
near(o.w, 888, 1); near(o.h, 490, 0.01);
// the square in the middle: best is the wider side strip, never overlapping the part (clearance 2)
o = Core.measureOffcut(job, { sheets: [{ si: 0, placements: [{ t: 0, angle: 0, flip: false, xi: 450000, yi: 200000 }] }] });
assert.ok(o.area >= 490 * 443 - 5 && o.area <= 490 * 448 + 5, String(o.area));
// triangle: the empty corner next to the hypotenuse is not claimed by a part box, but the strip beyond is
o = Core.measureOffcut(job, { sheets: [{ si: 0, placements: [{ t: 1, angle: 0, flip: false, xi: 5000, yi: 5000 }] }] });
assert.ok(o.w >= 888 - 1 && o.h >= 490 - 0.01);
// rotated 90: the triangle is mirrored about the origin, offset keeps it inside; just check no overlap of the claimed rectangle
// second sheet empty is the better offcut
o = Core.measureOffcut({ ...job, sheets: [job.sheets[0]] }, { sheets: [{ si: 0, placements: [{ t: 0, angle: 0, flip: false, xi: 450000, yi: 200000 }] }, { si: 0, placements: [] }] });
assert.equal(o.sheet, 1);
// the boxes form used by the fitness never claims covered space
const e = Core.largestEmpty([[0, 0, 10, 10], [20, 0, 30, 10]], 0, 0, 30, 10);
assert.equal(e.area, 100);
console.log('offcut tests passed');
