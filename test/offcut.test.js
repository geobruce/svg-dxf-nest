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

// Emptying step: the one part on sheet 2 fits into the gap on sheet 1, so the layout needs one sheet and keeps a big offcut.
{
  const types = [{ rings: [sq(100, 100)], area: 10000, orient: { flip: false } }];
  const stock = { bbW: 1000, bbH: 500, area: 500000, rings: [sq(1000, 500)] };
  const cfg = { spacing: 2, margin: 5, rotations: 4, trueShape: true, placement: 'gravity', sets: false, partInPart: false, patterns: false };
  const job = { cfg, types, sheets: [stock], counts: [4], queue: [0, 0], instances: [0, 1, 2, 3].map((id) => ({ id, t: 0, area: 10000 })) };
  const core = Core.create(job);
  const at = (id, mm) => ({ id, t: 0, angle: 0, flip: false, x: mm * 1000, y: 5000 });
  const layout = core.adoptLayout([{ si: 0, placements: [at(0, 5), at(1, 110), at(2, 215)] }, { si: 0, placements: [at(3, 5)] }], [], job.queue);
  assert.ok(layout, 'hand-made two sheet layout is valid: ' + core.adoptWhy?.());
  assert.equal(layout.sheets.length, 2);
  const better = core.emptyOffcut(layout, job.queue, 2000);
  assert.ok(better, 'a part moved');
  assert.equal(better.sheets.length, 1);
  assert.ok(better.fitness < layout.fitness);
  const o = Core.measureOffcut(job, better);
  assert.ok(o.area > 0.4 * 990 * 490, 'offcut after emptying: ' + o.area);
}
console.log('emptying test passed');

{ // cfg.offcutMin: a long narrow strip (1000 x 190) loses from a smaller piece with two useful sides
  const rc = (w, h) => ({ rings: [[[0, 0], [w, 0], [w, h], [0, h]]], area: w * h, orient: {} });
  const sheet = { bbW: 1000, bbH: 1000, area: 1e6, rings: [[[0, 0], [1000, 0], [1000, 1000], [0, 1000]]] };
  const jobOf = (offcutMin) => ({ cfg: { spacing: 0, margin: 0, rotations: 1, tolerance: 0.3, placement: 'gravity', trueShape: true, offcutMin }, types: [rc(1000, 500), rc(600, 310)], counts: [1, 1], sheets: [sheet] });
  const at = (t, y) => ({ t, angle: 0, flip: false, xi: 0, yi: y * 1000 }), L = { sheets: [{ si: 0, placements: [at(0, 0), at(1, 500)] }] };
  // above the 600 x 310 part: a strip of 1000 x 190; beside it 400 x 500, the largest; with spacing 0 neither may cover a part
  const free = Core.measureOffcut(jobOf(0), L), use = Core.measureOffcut(jobOf(250), L), none = Core.measureOffcut(jobOf(450), L);
  assert.ok(Math.abs(free.area - 200000) < 100 && Math.abs(use.area - 200000) < 100, free.area + ' ' + use.area);
  assert.strictEqual(none.area, 0);
  const strip = jobOf(0), narrow = jobOf(250);
  strip.types = narrow.types = [rc(1000, 500), rc(740, 310)]; // now the strip wins, unless both sides must be 250
  assert.ok(Math.abs(Core.measureOffcut(strip, L).h - 190) < 0.1);
  assert.ok(Math.abs(Core.measureOffcut(narrow, L).w - 260) < 0.1);
  // the strip is the largest rectangle, but too narrow
  const boxes = [[0, 0, 1000, 500], [0, 690, 740, 1000]];
  assert.strictEqual(Core.largestEmpty(boxes, 0, 0, 1000, 1000).h, 190);
  const e2 = Core.largestEmpty(boxes, 0, 0, 1000, 1000, 250);
  assert.ok(e2.w === 260 && e2.h === 500);
  assert.strictEqual(Core.largestEmpty(boxes, 0, 0, 1000, 1000, 261).area, 0);
  // small sheets ask for at most half of their shorter side; the exact measure finds a piece of exactly the asked size
  assert.strictEqual(require('../js/offcut').minSide({ offcutMin: 250 }, 600, 400), 200);
  const tight = jobOf(250); tight.types = [rc(1000, 750)]; tight.counts = [1];
  assert.ok(Math.abs(Core.measureOffcut(tight, { sheets: [{ si: 0, placements: [at(0, 0)] }] }).h - 250) < 0.1);
  // the fitness: a layout with a useful offcut beats one with the narrow strip only when the setting asks for it
  const fit = (m) => { const j = jobOf(m); j.types = [rc(1000, 810)]; j.counts = [1]; return Core.create(j).evaluate([{ id: 0, t: 0, r: 0 }], [0]).fitness; };
  assert.ok(fit(250) > fit(0));
  console.log('smallest useful offcut: ok');
}
