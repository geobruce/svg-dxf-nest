// outlines with very many corners (gears): narrow notches are bridged, always outside the part: node test/notches.test.js
const assert = require('node:assert');
const Core = require('../js/nest-core'), CL = require('../lib/clipper.js');
const gear = (teeth, r, depth, per) => { const o = []; for (let i = 0; i < teeth * per; i++) { const a = 2 * Math.PI * i / (teeth * per), q = r - depth * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / per)); o.push([q * Math.cos(a), q * Math.sin(a)]); } return o; };
const box = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const make = (rings, over) => Core.create({ types: [{ rings, area: 1000 }], counts: [2], sheets: [{ rings: [box(900, 900)], area: 810000, bbW: 900, bbH: 900 }], seeds: [], cfg: Object.assign({ spacing: 1, margin: 0, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.05, placement: 'gravity' }, over) });
const outside = (a, b) => { const c = new CL.Clipper(), o = new CL.Paths(); c.AddPaths([a], CL.PolyType.ptSubject, true); c.AddPaths([b], CL.PolyType.ptClip, true); c.Execute(CL.ClipType.ctDifference, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero); return o.reduce((s, r) => s + Math.abs(CL.Clipper.Area(r)), 0) / 1e6; };
for (const [teeth, r, depth] of [[60, 60, 4], [90, 100, 5], [48, 45, 4]]) {
  const g = [gear(teeth, r, depth, 16)], on = make(g).prepAt(0, 30, false).rings[0], off = make(g, { bridgeNotches: false }).prepAt(0, 30, false).rings[0];
  assert(off.length > 300 && on.length <= off.length / 2, `${teeth} teeth: ${off.length} -> ${on.length}`);
  assert(outside(off, on) < 1e-3, 'the exact outline lies inside the bridged one');
  const size = (p) => Math.max(...p.map((q) => Math.hypot(q.X, q.Y))) / 1000;
  assert(size(on) <= size(off) + 1e-6, 'not a hair larger than the tips');
}
// large notches stay: other parts can use them; light outlines are never touched
for (const g of [[gear(24, 300, 60, 40)], [gear(12, 60, 4, 8)]]) assert.deepStrictEqual(make(g).prepAt(0, 0, false).rings, make(g, { bridgeNotches: false }).prepAt(0, 0, false).rings);
console.log('notches: ok');
