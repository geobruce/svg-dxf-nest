/* node test/import-nsp.test.js: .nsp files of CypNest (made-up drawings) */
const assert = require('assert'), P = require('../js/import-nsp.js'), S = require('../js/shapes.js');
const poly = (L) => `<PolylineNode><CommonProperty layer="O" tlayer="1" /><leadIn Type="1" /><pListAndBulges>${L.map(([x, y, b]) => `<endNode x="${x}" y="${y}"${b === undefined ? '' : ` bul="${b}"`} />`).join('\r\n')}</pListAndBulges></PolylineNode>`;
const file = (s) => `\uFEFF<?xml version="1.0" encoding="utf-8" standalone="yes"?>\r\n<root V2="1.0.0.1" unit="4">${s}</root>`;
const plate = poly([[0, 0, 0], [100, 0, 0], [100, 50, 0], [0, 50, 0], [0, 0, 0]]), hole = poly([[20, 25, 1], [40, 25, 1], [20, 25, 0]]);
const parts = (raw) => S.buildParts(raw.contours, { joinTolerance: 0.05 }).parts, near = (a, b, e) => assert(Math.abs(a - b) < (e || 1e-6), a + ' is not ' + b);
// a plate with a round hole; circles stay true arcs; y points down
let raw = P(file(`<GroupNode><shapes>${plate}${hole}</shapes></GroupNode>`)), p = parts(raw);
assert(p.length === 1 && p[0].holes.length === 1); near(p[0].w, 100); near(p[0].h, 50);
assert(raw.contours[1].curve.segs.every((s) => s.k === 'E')); near(raw.contours[1].curve.segs[0].u[0], 10); near(Math.min(...raw.contours[0].pts.map((q) => q[1])), -50);
// attributes that are left out are 0; a bulge bends to the same side as in a DXF (positive = counter-clockwise, y up): this rounded end lies outside
raw = P(file(`<GroupNode><shapes>${poly([['0', '0'], [30, 0, 1], [30, 20], [0, 20], [0, 0]])}</shapes></GroupNode>`)); near(parts(raw)[0].w, 40, 0.06);
// a cut that stops just before its start is closed, a loose line stays open
raw = P(file(`<GroupNode><shapes>${poly([[0, 0], [60, 0], [60, 60], [0, 60], [0, 0.4]])}${poly([[200, 0], [260, 0]])}</shapes></GroupNode>`)); assert(raw.contours[0].closed && !raw.contours[1].closed);
// the part list: as many copies as asked, next to each other; the nested sheets are then not read as well
raw = P(file(`<CutPieceNode><CutPieceInfo partName="a" totalnum="3" /><shapes>${plate}${hole}</shapes></CutPieceNode><PlateNode><shapes><PartNode><shapes>${plate}</shapes></PartNode></shapes></PlateNode>`));
assert.strictEqual(raw.contours.length, 6); assert.strictEqual(S.buildParts(raw.contours, { joinTolerance: 0.05 }).parts.reduce((n, q) => n + (q.drawn ? q.drawn.length : 1), 0) >= 1, true);
// only nested sheets: their parts
assert.strictEqual(P(file(`<PlateNode><shapes><PartNode><shapes>${plate}</shapes></PartNode></shapes></PlateNode>`)).contours.length, 1);
// recognised by name and by content; damaged files give no parts instead of an error
assert(P.is('x.NSP', '') && P.is('x', file(plate)) && !P.is('a.svg', '<?xml version="1.0"?><svg/>'));
for (const t of ['', '<root>', '<root><GroupNode><shapes><PolylineNode><pListAndBulges><endNode x="a"/>', 'nonsense < > "']) assert.strictEqual(P(t).contours.length, 0);
console.log('OK');
