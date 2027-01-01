/* examples/train-tracks.dxf (tools/make-tracks.js): every kind once and read with the right size, and the numbers in js/app.js belong to the right parts. */
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const parseDXF = require('../js/import-dxf'), Shapes = require('../js/shapes'), { PARTS, flat } = require('../tools/make-tracks');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const area = (r) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const box = (r) => { const x = r.map((p) => p[0]), y = r.map((p) => p[1]); return [Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y)]; };
const text = read('examples/train-tracks.dxf'), raw = parseDXF(text, { tolerance: 0.05 }), roles = Object.fromEntries(Shapes.layerRoles(raw.contours).map((l) => [l.layer, l.role]));
assert.deepStrictEqual(roles, { CUT: 'cut', GROOVES: 'op' });
const parts = Shapes.buildParts(raw.contours, { roles, joinTolerance: 0.05 }).parts;
assert.strictEqual(parts.length, 19); assert.strictEqual(PARTS.length, 19); assert.strictEqual(PARTS.reduce((s, p) => s + p[1], 0), 58);
const extra = {}, used = new Set(), sum = (l) => l.reduce((s, r) => s + area(r), 0);
parts.forEach((p, i) => {
  const b = box(p.outer), lines = p.extras.map((e) => e.pts || e);
  const k = PARTS.findIndex((q, j) => { const r = flat(q[2]), c = box(r); return !used.has(j) && Math.abs(area(r) - area(p.outer)) < 6 && Math.hypot(c[0] - b[0], c[1] - b[1]) < 0.3 && lines.length === q[3].length && Math.abs(sum(lines) - sum(q[3].map((g) => flat(g)))) < 12; });
  assert.ok(k >= 0, 'part ' + (i + 1) + ' is none of the pieces: ' + b + ', ' + lines.length + ' grooves'); used.add(k); assert.strictEqual(p.holes.length, 0);
  if (PARTS[k][1] > 1) extra['train-tracks #' + (i + 1)] = PARTS[k][1] - 1;
});
// the grooves stay on their piece and are 6 mm wide (the area of a curve: its middle line times the width)
for (const [name, , v, g] of PARTS) { const b = flat(v), lo = (k) => Math.min(...b.map((p) => p[k])) - 1e-3, hi = (k) => Math.max(...b.map((p) => p[k])) + 1e-3; for (const q of g) for (const p of flat(q)) assert.ok(p[0] > lo(0) && p[0] < hi(0) && p[1] > lo(1) && p[1] < hi(1), name + ': a groove sticks out'); }
const bend = PARTS.find((p) => p[0] === 'large curve')[3]; assert.ok(Math.abs(sum(bend.map((g) => flat(g, 0.001))) - 6 * (189 + 215) * Math.PI / 4) < 1);
// no outline crosses itself
const cross = (a, b, c, d) => { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0; };
for (const [name, , v] of PARTS) { const r = flat(v, 0.05), n = r.length; for (let i = 0; i < n; i++) { assert.ok(Math.hypot(r[i][0] - r[(i + 1) % n][0], r[i][1] - r[(i + 1) % n][1]) > 1e-6, name + ': a point twice'); for (let j = i + 2; j < n; j++) assert.ok(!cross(r[i], r[(i + 1) % n], r[j], r[(j + 1) % n]), name + ' crosses itself'); } }
// grooves that end exactly at a slanted edge are no mistake in the drawing; one that sticks out of a hole's layer still is
const Check = require('../js/geom-check'), look = (x) => Check.analyze(x, {}).issues.filter((i) => i.severity !== 'info').map((i) => i.title || i.type || i.kind);
assert.deepStrictEqual(look(raw), [], 'the check of the drawing complains');
const moved = raw.contours.map((c) => (c.layer === 'GROOVES' ? Object.assign({}, c, { pts: c.pts.map((p) => [p[0] + 0.5, p[1]]) }) : c)); // (half a millimetre over the edge)
assert.ok(look(Object.assign({}, raw, { contours: moved })).length > 0);
const one = raw.contours.map((c) => Object.assign({}, c, { layer: '0' })); // (all on one layer: a hole that touches the edge is a mistake)
assert.ok(look(Object.assign({}, raw, { contours: one })).length > 0);
if (process.argv[2] === 'extra') console.log(JSON.stringify(extra));
else {
  const m = /file: 'train-tracks\.dxf'[\s\S]*?extra: (\{[^}]*\})/.exec(read('js/app.js'));
  assert.ok(m, 'the example is not in js/app.js'); assert.deepStrictEqual(JSON.parse(m[1].replace(/'/g, '"')), extra);
  console.log('train-tracks: ok');
}
