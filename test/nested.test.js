// Shapes.buildParts nested modes: 'separate' (even-odd, part-in-part) vs 'keep' (each outline whole)
const assert = require('assert');
global.Geo = require('../js/geometry.js');
const Shapes = require('../js/shapes.js');

const sq = (x, y, s) => ({ pts: [[x, y], [x + s, y], [x + s, y + s], [x, y + s]], closed: true });
// plate 0..100 with: an empty hole (10..30), and a hole (50..90) holding an island (60..80) with its own hole (65..75)
const contours = [sq(0, 0, 100), sq(10, 10, 20), sq(50, 50, 40), sq(60, 60, 20), sq(65, 65, 10), sq(200, 0, 30)];

const sep = Shapes.buildParts(contours, { nested: 'separate' });
assert.strictEqual(sep.parts.length, 3, 'separate: plate, island, loose square');
assert.deepStrictEqual(sep.nested, { inHoles: 2, maxDepth: 3, outlines: 2, groups: 0 });
const plateS = sep.parts.find((p) => p.w === 100);
assert.strictEqual(plateS.holes.length, 2);

const keep = Shapes.buildParts(contours, { nested: 'keep' });
assert.strictEqual(keep.parts.length, 2, 'keep: plate and loose square');
const plateK = keep.parts.find((p) => p.w === 100);
assert.strictEqual(plateK.holes.length, 1, 'only the empty hole stays a hole');
assert.strictEqual(plateK.extras.length, 3, 'filled hole, island and its hole are cut lines');
assert.ok(plateK.extras.every((e) => e.closed));
assert.strictEqual(Math.round(plateK.area), 10000 - 400, 'the filled hole counts as solid for nesting');

// open line inside the island travels with the plate in keep mode
const withLine = contours.concat([{ pts: [[62, 62], [64, 64]], closed: false }]);
const k2 = Shapes.buildParts(withLine, { nested: 'keep' });
assert.strictEqual(k2.parts.find((p) => p.w === 100).extras.length, 4);
assert.strictEqual(k2.droppedOpen, 0);

// default is 'separate' (unchanged behaviour)
assert.strictEqual(Shapes.buildParts(contours).parts.length, 3);

// outerAsSheet: the plate alone (without the loose square) is one outline around everything
const inPlate = contours.slice(0, 5);
const one = Shapes.buildParts(inPlate, {});
assert.ok(one.nested.single && one.nested.outer.rect && one.nested.outer.inside === 2);
assert.ok(!one.sheet && one.parts.length === 2, 'default: plate + island');
const asSheet = Shapes.buildParts(inPlate, { outerAsSheet: true });
assert.strictEqual(asSheet.sheet.w, 100);
// inside the sheet, one level up: squares 10..30 and 50..90 are parts, 60..80 is a hole of 50..90 again,
// and 65..75 is a part lying in that hole
assert.strictEqual(asSheet.parts.length, 3);
assert.strictEqual(asSheet.parts.find((p) => p.w === 40).holes.length, 1);
assert.ok(asSheet.parts.some((p) => p.w === 10 && p.origin[0] === 65));
assert.strictEqual(asSheet.nested.inHoles, 1);
const asSheetKeep = Shapes.buildParts(inPlate, { outerAsSheet: true, nested: 'keep' });
assert.strictEqual(asSheetKeep.parts.length, 2);
// outerAsSheet is ignored when there are several outer outlines
assert.ok(!Shapes.buildParts(contours, { outerAsSheet: true }).sheet);
console.log('OK nested');
