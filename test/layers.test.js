// Layers of a DXF drawing come back in the DXF export: drill and pocket layers tell the machine how deep to go
const assert = require('assert');
global.Geo = require('../js/geometry.js');
const Shapes = require('../js/shapes.js'), I = require('../js/import-dxf.js');
require('../js/export.js');
const parseDXF = I.parseDXF || I, { toDXF, toSVG } = globalThis.Exporter;

const poly = (l, x, y, w, h, closed = 1) => `0\nLWPOLYLINE\n8\n${l}\n90\n4\n70\n${closed}\n` + [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map((p) => `10\n${p[0]}\n20\n${p[1]}\n`).join('');
const circle = (l, x, y, r) => `0\nCIRCLE\n8\n${l}\n10\n${x}\n20\n${y}\n40\n${r}\n`;
const file = (body) => `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;
const build = (body, o) => { const raw = parseDXF(file(body), { tolerance: 0.05 }); return Shapes.buildParts(raw.contours, Object.assign({ joinTolerance: 0.05 }, o)); };
const byLayer = (dxf) => { const m = {}; for (const c of parseDXF(dxf, { tolerance: 0.05 }).contours) m[c.layer] = (m[c.layer] || 0) + 1; return m; };
const place = (parts, pose) => toDXF({ sheets: [{ si: 0, placements: parts.map((p, t) => Object.assign({ t, x: 400 * t + 200, y: 300, angle: 0, flip: false }, pose)) }] },
  { sheet: () => ({ rings: [[[0, 0], [2000, 0], [2000, 1000], [0, 1000]]], w: 2000, h: 1000, name: 's' }), part: (t) => parts[t] }, { gap: 0, sheets: true });

const drawing = poly('CUT_THROUGH', 0, 0, 200, 100) + circle('DRILL_D5_D12', 20, 20, 2.5) + circle('DRILL_D5_D12', 40, 20, 2.5) + circle('DRILL_D5_THRU', 60, 20, 2.5)
  + poly('POCKET_D5', -4, 60, 208, 15) + circle('DRILL_D6_D10', 100, 67, 3) + poly('ENGRAVE', 120, 20, 20, 10, 0);
const want = { SHEETS: 1, CUT_THROUGH: 1, DRILL_D5_D12: 2, DRILL_D5_THRU: 1, POCKET_D5: 1, DRILL_D6_D10: 1, ENGRAVE: 1 };
for (const nested of ['separate', 'keep']) {
  const r = build(drawing, { nested });
  assert.strictEqual(r.parts.length, 1);
  for (const pose of [{}, { angle: 90 }, { angle: 180, flip: true }]) assert.deepStrictEqual(byLayer(place(r.parts, pose)), want, nested + JSON.stringify(pose));
}
// the drill of each layer is still at its own place
const c = parseDXF(place(build(drawing).parts, { x: 0, y: 0 }), { tolerance: 0.05 }).contours.filter((x) => x.layer === 'DRILL_D5_THRU')[0];
const src = parseDXF(file(drawing), { tolerance: 0.05 }).contours, part = src[0], drill = src.find((x) => x.layer === 'DRILL_D5_THRU');
const mid = (x) => { const b = Geo.bbox(x.pts); return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]; }, P = Geo.bbox(part.pts), out = parseDXF(place(build(drawing).parts, { x: 0, y: 0 }), { tolerance: 0.05 }).contours.find((x) => x.layer === 'CUT_THROUGH'), Q = Geo.bbox(out.pts);
mid(c).forEach((v, k) => assert.ok(Math.abs(v - (k ? Q.minY : Q.minX) - (mid(drill)[k] - (k ? P.minY : P.minX))) < 1e-3));

// one panel drilled deep, one drilled through: two part types
const panel = (x, l) => poly('CUT', x, 0, 100, 60) + circle(l, x + 20, 20, 2) + circle('D', x + 70, 20, 2);
const types = (b) => new Set(Shapes.classify(build(b).parts).map((q) => q.k)).size;
assert.strictEqual(types(panel(0, 'THRU') + panel(200, 'THRU')), 1);
assert.strictEqual(types(panel(0, 'THRU') + panel(200, 'BLIND')), 2);
assert.strictEqual(types(poly('CUT', 0, 0, 100, 60) + circle('A', 20, 20, 2) + circle('B', 70, 20, 2) + poly('CUT', 200, 0, 100, 60) + circle('B', 220, 20, 2) + circle('A', 270, 20, 2)), 2, 'same holes, layers swapped');

// layer 0 and drawings without layers: PARTS, as before; odd names stay valid
assert.deepStrictEqual(byLayer(place(build(poly('0', 0, 0, 100, 60)).parts)), { SHEETS: 1, PARTS: 1 });
assert.strictEqual(build(poly('0', 0, 0, 100, 60)).parts[0].layers, undefined);
const odd = place(build(poly('a/b*c', 0, 0, 100, 60) + poly('A/B*C', 20, 20, 20, 10) + poly('Fräsen', 60, 20, 20, 10)).parts);
assert.ok(odd.includes('\na_b_c\n') && !odd.includes('A_B_C') && odd.includes('\nFr\\U+00E4sen\n'));
const names = odd.split('\n').reduce((l, s, i, a) => (s === 'AcDbLayerTableRecord' ? l.concat(a[i + 2]) : l), []);
assert.strictEqual(new Set(names).size, names.length);
assert.ok(toSVG);
console.log('layers: ok');
