// Several files at once: jobs by material from the file names, pockets that run out over a part's edge, panels that differ only in their drilling
const assert = require('assert');
global.Geo = require('../js/geometry.js');
const Shapes = require('../js/shapes.js'), G = require('../js/geom-check.js');
require('../js/import-options.js');
const M = globalThis.ImportOptions.materials;

assert.deepStrictEqual(M(['sheet-01_oak-18mm.dxf', 'sheet-02_oak-18mm.dxf', 'sheet-03_mdf-6mm.dxf']), { labels: ['oak-18mm', 'oak-18mm', 'mdf-6mm'], sure: true });
assert.deepStrictEqual(M(['1 oak 18 mm.dxf', '2 Oak 18 mm.dxf', '3 mdf 6 mm (2).dxf']).labels, ['oak 18 mm', 'oak 18 mm', 'mdf 6 mm'], 'one spelling per material');
assert.deepStrictEqual(M(['side_18mm.svg', 'door_18mm.svg', 'back_6mm.svg']).labels, ['18 mm', '18 mm', '6 mm'], 'all names differ: thickness only');
assert.strictEqual(M(['a 5mm.svg', 'b 8mm.svg']).sure, false);
assert.strictEqual(M(['a.svg', 'b.svg']), null);
assert.strictEqual(M(['plate 600x400mm.dxf', 'other.dxf']), null, 'a size is not a thickness');
assert.strictEqual(M(['sheet-1_oak-18mm.dxf', 'sheet-2_oak-18mm.dxf']), null, 'one material: nothing to divide');

const R = (x, y, w, h, layer) => ({ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true, layer });
const sheet = R(0, 0, 1000, 500, 'SHEET');
// a part with a groove 4 mm past both ends, a drill in the groove, and a neighbour that only touches the first part
const draw = [sheet, R(20, 20, 300, 200, 'CUT'), R(16, 40, 308, 15, 'POCKET'), R(100, 45, 5, 5, 'DRILL'), R(320, 20, 100, 200, 'CUT2')];
for (const nested of ['separate', 'keep']) {
  const r = Shapes.buildParts(draw, { nested, outerAsSheet: true });
  assert.strictEqual(r.parts.length, 2, nested + ': the groove is no part');
  const p = r.parts.find((q) => q.w === 300);
  assert.strictEqual(p.extras.length, 2, 'groove and drill stay with the part');
  assert.strictEqual(Math.round(p.area), 60000);
  assert.strictEqual(r.parts.find((q) => q.w === 100).extras.length, 0);
}
const plain = draw.map((c) => ({ pts: c.pts, closed: true }));
assert.strictEqual(Shapes.buildParts(plain, { outerAsSheet: true }).parts.length, 3, 'without layers: as before');
const overlap = (cs) => G.analyze({ contours: cs }, {}).issues.some((i) => i.id === 'overlap-parts');
assert.strictEqual(overlap(draw), false, 'a pocket over the edge is no mistake');
assert.strictEqual(overlap(plain), true);
assert.strictEqual(overlap([sheet, R(20, 20, 300, 200, 'CUT'), R(100, 100, 8, 8, 'D8'), R(105, 105, 5, 5, 'D5')]), true, 'two drills that cross in one part are');
const fixed = G.repair({ contours: draw }, { kind: 'join', params: { tolerance: 0.1 } });
assert.strictEqual(Shapes.buildParts(fixed.contours, { outerAsSheet: true }).parts.length, 2, 'a repair keeps the layers');

// the same panel turned half round is the same part; with the holes on the other side it is not
const panel = (x, holes) => [R(x, 0, 100, 60, 'CUT')].concat(holes.map(([a, b]) => R(x + a, b, 4, 4, 'DRILL')));
const types = (cs) => new Set(Shapes.classify(Shapes.buildParts(cs, {}).parts).map((c) => c.k)).size;
assert.strictEqual(types(panel(0, [[10, 10], [50, 10]]).concat(panel(200, [[86, 46], [46, 46]]))), 1);
assert.strictEqual(types(panel(0, [[10, 10], [50, 10]]).concat(panel(200, [[86, 10], [46, 10]]))), 2, 'left and right side');
console.log('import-many: ok');
