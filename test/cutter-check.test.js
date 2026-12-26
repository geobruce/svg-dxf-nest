/* Smallest inside radius, narrowest slot and sharp inside corners (js/cutter-check.js), on shapes whose sizes are known. */
'use strict';
const assert = require('assert');
global.Geo = require('../js/geometry.js'); global.Curves = require('../js/curves.js');
const C = require('../js/cutter-check.js');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; }, near = (a, b, m) => ok(a != null && Math.abs(a - b) < 0.011, `${m}: ${a} instead of ${b}`);
const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const part = (o) => Object.assign({ name: 'p', holes: [], extras: [] }, o);
const only = (p, kind) => C.analyze([{ part: p }]).rows.find((r) => r.kind === (kind || 'outline'));
const turned = (pts, a) => Geo.rotatePts(pts, a), rev = (p) => p.slice().reverse();
const arc = (c, r, a0, a1, k) => Array.from({ length: k + 1 }, (_, i) => { const a = (a0 + (a1 - a0) * i / k) * Math.PI / 180; return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]; });

{ const r = only(part({ outer: rect(0, 0, 100, 50) })); ok(r.max === null && r.sharp === 0 && r.slot === null, 'a rectangle: any cutter'); }
for (const a of [0, 17, 90, 200]) for (const f of [(p) => p, rev]) {
  const u = f(turned([[0, 0], [100, 0], [100, 60], [57, 60], [57, 20], [50, 20], [50, 60], [0, 60]], a)), r = only(part({ outer: u }));
  near(r.slot, 7, 'slot of 7 mm at ' + a); ok(r.sharp === 2 && r.max === r.slot, 'its two sharp corners');
  const h = only(part({ outer: turned(rect(-50, -50, 300, 200), a), holes: [f(turned(rect(0, 0, 80, 9), a))] }), 'hole');
  near(h.slot, 9, 'a hole of 80 x 9'); ok(h.sharp === 4, 'four corners');
}
{ // a slot with a round end, drawn as many short lines, and a dog bone narrower in the middle
  const end = [[0, 0], [100, 0], [100, 60], [58, 60]].concat(arc([54, 24], 4, 0, -180, 16), [[50, 60], [0, 60]]), r = only(part({ outer: end }));
  near(r.radius, 4, 'round end'); near(r.slot, 8, 'slot'); ok(r.sharp === 0, 'no sharp corners');
  const neck = only(part({ outer: rect(-50, -50, 300, 200), holes: [[[0, 0], [40, 0], [50, 12], [60, 0], [100, 0], [100, 40], [60, 40], [50, 17], [40, 40], [0, 40]]] }), 'hole');
  near(neck.slot, 5, 'two points facing each other');
  const v = only(part({ outer: [[0, 0], [100, 0], [100, 60], [60, 60], [50, 10], [40, 60], [0, 60]] }));
  ok(v.slot === null && v.sharp === 1, 'a wedge is one sharp corner, not a slot: ' + v.slot);
  const l = only(part({ outer: [[0, 0], [100, 0], [100, 20], [20, 20], [20, 80], [0, 80]] }));
  ok(l.slot === null && l.sharp === 1, 'an L: one corner');
}
{ // exact arcs of a drawing: rounded rectangle, circles, ellipse
  const E = (c, r, t0, dt) => ({ k: 'E', c, u: [r, 0], v: [0, r], t0, dt, p: [c[0] + r * Math.cos(t0 + dt), c[1] + r * Math.sin(t0 + dt)] }), q = Math.PI / 2;
  const rr = { start: [3, 0], closed: true, segs: [{ k: 'L', p: [57, 0] }, E([57, 3], 3, -q, q), { k: 'L', p: [60, 27] }, E([57, 27], 3, 0, q), { k: 'L', p: [3, 30] }, E([3, 27], 3, q, q), { k: 'L', p: [0, 3] }, E([3, 3], 3, 2 * q, q)] };
  const outer = rect(-20, -20, 200, 100), flat = [[3, 0], [57, 0], [60, 3], [60, 27], [57, 30], [3, 30], [0, 27], [0, 3]];
  const h = only(part({ outer, holes: [flat], curves: { outer: null, holes: [rr], extras: [] } }), 'hole');
  near(h.radius, 3, 'corner radius 3'); near(h.slot, 30, 'its width'); ok(h.sharp === 0 && Math.abs(h.max - 6) < 0.011, 'cutter 6');
  const o = only(part({ outer: flat, curves: { outer: rr, holes: [], extras: [] } })); ok(o.max === null, 'the same shape as an outline: rounded outside corners do not count');
  const circ = { start: [55, 50], closed: true, segs: [E([50, 50], 5, 0, 4 * q)] }, dots = arc([50, 50], 5, 0, 337.5, 15);
  near(only(part({ outer: rect(0, 0, 100, 100), holes: [dots], curves: { holes: [circ] } }), 'hole').max, 10, 'round hole of 10');
  near(only(part({ outer: rect(0, 0, 100, 100), holes: [dots] }), 'hole').max, 10, 'the same drawn with lines');
  const d = C.analyze([{ part: part({ outer: rect(0, 0, 100, 100), extras: [{ pts: dots, closed: true }], layers: { outer: 'CUT', holes: [], extras: ['DRILL_D10'] } }), qty: 3 }]);
  ok(d.max === null && d.rows[1].kind === 'drill' && d.rows[1].dia[0].join() === '10,3', 'drill holes are listed, they do not limit the cutter');
  const e = arc([0, 0], 1, 0, 355, 71).map((p) => [100 + 40 * p[0], 100 + 10 * p[1]]);
  const el = only(part({ outer: rect(0, 0, 200, 200), holes: [e] }), 'hole'); ok(Math.abs(el.radius - 2.5) < 0.15 && el.sharp === 0, `ellipse 80 x 20, end radius 2.5: ${el.radius}`);
}
{ // pockets: over the edge only what lies on the part counts; information does not count at all
  const outer = rect(0, 0, 200, 100);
  const over = only(part({ outer, extras: [{ pts: rect(-10, 40, 220, 12), closed: true }] }), 'pocket');
  near(over.slot, 12, 'groove from edge to edge'); ok(over.sharp === 0, 'its corners lie outside the part');
  const edge = only(part({ outer, extras: [{ pts: rect(20, 92, 100, 20), closed: true }] }), 'pocket');
  ok(edge.slot === null && edge.max === null && edge.sharp === 2, `rebate along the edge: ${edge.slot} ${edge.sharp}`);
  const flush = only(part({ outer, extras: [{ pts: rect(20, 90, 100, 10), closed: true }] }), 'pocket'); ok(flush.slot === null, 'a rebate up to the edge is open there');
  ok(C.analyze([{ part: part({ outer, extras: [{ pts: rect(20, 20, 2, 2), closed: true, info: true }] }) }]).rows.length === 1, 'information');
}
{
  const r = C.analyze([{ part: part({ name: 'a', outer: rect(0, 0, 100, 50), holes: [rect(10, 10, 30, 8)] }) }, { part: part({ name: 'b', outer: rect(0, 0, 100, 50), holes: [rect(10, 10, 30, 6.5)] }), qty: 2 }]);
  near(r.max, 6.5, 'whole job'); ok(r.at.slotAt === 'b' && r.at.n === 3 && r.at.sharp === 12, 'where it is, and how many');
  ok(C.standard(6.5) === 6 && C.standard(6) === 6 && C.standard(0.3) === null && Math.abs(C.standard(6.5, true) - 6.35) < 1e-9, 'usual sizes');
  const d = C.describe(r, (k, v) => k + (v ? JSON.stringify(v) : ''), (v) => v + ' mm', 2, false);
  ok(/cut.std/.test(d.head) && d.notes.length === 2 && d.rows.length === 2 && d.rows[0].cells.length === 5, 'text');
  ok(C.describe(r, (k) => k, String, 8, false).notes.join() === 'cut.sharp', 'enough spacing: no remark');
}
{ // speed: an outline of 4000 points
  const big = Array.from({ length: 4000 }, (_, i) => { const a = i / 4000 * 2 * Math.PI, r = 500 + 40 * Math.sin(40 * a); return [r * Math.cos(a), r * Math.sin(a)]; }), t = Date.now(); C.analyze([{ part: part({ outer: big }) }]);
  ok(Date.now() - t < 1500, 'fast enough: ' + (Date.now() - t) + ' ms');
}
console.log(`cutter-check ok (${n} checks)`);
