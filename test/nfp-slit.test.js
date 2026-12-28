/* A no-fit polygon must have no slit: two edges that should coincide, a few microns apart by rounding, through places where the parts overlap.
 * The search put parts there (a rhombus turned until an edge is straight, and an L shape: 250 cm2 of overlap). */
'use strict';
const assert = require('assert'), CL = require('../lib/clipper'), Core = require('../js/nest-core');
const k = 1000 / 6, L = [[k, 0], [2 * k, 0], [2 * k, 2 * k], [0, 2 * k], [0, k], [k, k]];
const shapes = [[[250, 0], [500, 1000 / 3], [250, 2000 / 3], [0, 1000 / 3]], [[250, 0], [500, k], [250, 2 * k], [0, k]], L];
const types = shapes.map((r, i) => ({ name: 's' + i, rings: [r], area: Math.abs(r.reduce((s, p, j) => { const q = r[(j + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2) }));
const core = Core.create({ types, counts: [1, 1, 1], sheets: [{ rings: [[[0, 0], [1200, 0], [1200, 1200], [0, 1200]]], area: 1.44e6, keepouts: [] }], cfg: { spacing: 0, margin: 0, rotations: 4, freeRotation: true, trueShape: true, partInPart: true, tolerance: 0.05, placement: 'gravity-y', sets: false } });
const inside = (ps, X, Y) => { let w = 0; for (const p of ps) { const r = CL.Clipper.PointInPolygon({ X, Y }, p); if (r === -1) return true; if (r === 1) w += CL.Clipper.Orientation(p) ? 1 : -1; } return w > 0; };
const overlap = (A, B, x, y) => { const c = new CL.Clipper(), o = new CL.Paths(); c.AddPaths(A.rings, 0, true); c.AddPaths(B.rings.map((r) => r.map((q) => ({ X: q.X + x, Y: q.Y + y }))), 1, true); c.Execute(0, o, 1, 1); return o.reduce((s, p) => s + CL.Clipper.Area(p), 0) / 1e6; };
let points = 0;
const angles = [0, 90, 180, 270];
for (const t of [0, 1]) { const a = Math.atan2(shapes[t][1][1] - shapes[t][0][1], 250) * 180 / Math.PI; for (const q of [0, 90, 180, 270]) angles.push(Math.round((q + a) * 100) / 100, Math.round((q + 90 - a) * 100) / 100, Math.round((q + 360 - a) * 100) / 100); }
for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) for (const aa of [0, 53.13]) for (const ba of angles) {
  const A = core.prepAt(a, aa, false), B = core.prepAt(b, ba, false), N = core.nfp(A, B);
  // the places the engine looks at are the corners: just next to every corner, on the outside, the parts do not overlap
  for (const p of N) for (const q of p) for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (dx || dy ? inside(N, q.X + dx, q.Y + dy) : false) continue;
    points++;
    const o = overlap(A, B, q.X + dx, q.Y + dy);
    assert.ok(o < 20, `shapes ${a} at ${aa} and ${b} at ${ba}: ${o.toFixed(0)} mm2 of overlap in a free place`);
  }
}
console.log('nfp-slit: ok (' + points + ' places)');
