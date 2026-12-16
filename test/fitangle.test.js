// Parts that fit a sheet only at an angle outside the rotation steps: GA.fitAngle + core.check()
const assert = require('assert');
global.ClipperLib = require('../lib/clipper.js');
global.Geo = require('../js/geometry.js');
global.Minkowski = require('../js/minkowski.js');
global.GA = require('../js/ga.js');
const NestCore = require('../js/nest-core.js');
const GA = global.GA;

// fitAngle: a 100 x 10 box fits a 90 x 65 box only tilted (90 x 60 misses by 0.7%)
const fa = GA.fitAngle([[0, 0], [100, 0], [100, 10], [0, 10]], 90, 65);
const tilted = (x) => { const m = x % 90; return m > 0.5 && m < 89.5; };
assert.ok(fa.f <= 1 && tilted(fa.angle), 'tilted fit found: ' + JSON.stringify(fa));
// and reports the closest miss when nothing fits
const miss = GA.fitAngle([[0, 0], [200, 0], [200, 10], [0, 10]], 90, 60);
assert.ok(miss.f > 1);

const strip = [[0, 0], [1000, 0], [1000, 20], [0, 20]];
const sheet = { rings: [[[0, 0], [1000, 0], [1000, 500], [0, 500]]], area: 500000, bbW: 1000, bbH: 500 };
const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.1 };
const t0 = Date.now();
const core = NestCore.create({ types: [{ rings: [strip], area: 20000 }], sheets: [sheet], cfg });
const res = core.check();
const ms = Date.now() - t0;
assert.strictEqual(res.fits[0], false, 'does not fit at 0/90/180/270');
const a = res.turn[0];
assert.ok(a != null && tilted(a), 'found angle ' + a + ': ' + res.why[0]);
assert.ok(/turned to/.test(res.why[0]));

// with that angle added, it fits and nests (no overlap with the sheet margin)
const core2 = NestCore.create({ types: [{ rings: [strip], area: 20000, orient: { rotations: null, extraAngles: [a, (a + 180) % 360] } }], sheets: [sheet], cfg });
assert.strictEqual(core2.check().fits[0], true);
const n = core2.nOri[0];
assert.strictEqual(n, GA.orientationCount({ rotations: null, extraAngles: [a, (a + 180) % 360] }, 4, [strip], false));
const lay = core2.evaluate([{ id: 0, t: 0, r: 4 }], [0]);
assert.strictEqual(lay.unplaced.length, 0, 'placed at the found angle');
const p = lay.sheets[0].placements[0];
const pts = Geo.rotatePts(strip, p.angle).map((q) => [q[0] + p.x, q[1] + p.y]);
for (const q of pts) assert.ok(q[0] >= 5 - 0.01 && q[0] <= 995 + 0.01 && q[1] >= 5 - 0.01 && q[1] <= 495 + 0.01, 'inside the margin: ' + q);

// rotation locked: reported, not added
const core3 = NestCore.create({ types: [{ rings: [strip], area: 20000, orient: { rotations: 1 } }], sheets: [sheet], cfg });
const r3 = core3.check();
assert.strictEqual(r3.turn[0], null);
assert.ok(/rotation is off/.test(r3.why[0]), r3.why[0]);

// far too big: says so with the best angle's size
const core4 = NestCore.create({ types: [{ rings: [[[0, 0], [1500, 0], [1500, 100], [0, 100]]], area: 150000 }], sheets: [sheet], cfg });
const r4 = core4.check();
assert.ok(r4.turn[0] == null && /even turned/.test(r4.why[0]), r4.why[0]);
console.log(`OK fitangle (strip fits turned to ${a}°, check ${ms} ms)`);
