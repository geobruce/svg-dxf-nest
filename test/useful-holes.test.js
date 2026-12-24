// holes that no part fits are left out for the engine (Shapes.usefulHoles): node test/useful-holes.test.js
const assert = require('node:assert');
const Shapes = require('../js/shapes'), Core = require('../js/nest-core');
const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], sheet = 3000 * 1500;
const plate = [box(0, 0, 600, 400), box(20, 20, 8, 8).reverse(), box(100, 100, 304, 204).reverse(), box(450, 100, 100, 60).reverse()];
const count = (list, gap) => Shapes.usefulHoles(list, gap, sheet).map((r) => r.length - 1);
assert.deepStrictEqual(count([plate, [box(0, 0, 300, 200)]], 2), [1, 0], 'fits exactly with the spacing around it: kept');
assert.deepStrictEqual(count([plate, [box(0, 0, 300, 200)]], 2.1), [0, 0], 'a hair too large');
assert.deepStrictEqual(count([plate, [box(0, 0, 90, 50)]], 2), [2, 0], 'fits both large holes');
assert.deepStrictEqual(count([plate, [box(0, 0, 90, 50)], [box(0, 0, 4, 1)]], 2), [2, 0, 0], 'a scrap does not keep the screw hole');
const turned = box(0, 0, 200, 300).map(([x, y]) => [x * Math.cos(0.4) - y * Math.sin(0.4), x * Math.sin(0.4) + y * Math.cos(0.4)]);
assert.deepStrictEqual(count([plate, [turned]], 2), [1, 0], 'also when the part is drawn turned');
const none = [[box(0, 0, 50, 50)]]; assert.strictEqual(Shapes.usefulHoles(none, 2, sheet), none);
{ // never a hole that the engine can use: random holes and parts, every fit the engine finds is in a kept hole
  let s = 7, used = 0; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 150; k++) {
    const w = 60 + 200 * rnd(), h = 60 + 200 * rnd(), cut = 20 * rnd(), a = 50 + 200 * rnd(), b = 50 + 200 * rnd();
    const hole = [[100, 100], [100 + w, 100], [100 + w, 100 + h - cut], [100 + w - cut, 100 + h], [100, 100 + h]].reverse();
    const list = [[box(0, 0, 500, 500), hole], [[[0, 0], [a, 0], [a * rnd(), b]]]];
    const core = Core.create({ types: list.map((rings) => ({ rings, area: 1000 })), counts: [1, 1], sheets: [{ bbW: 3000, bbH: 1500, area: sheet, rings: [box(0, 0, 3000, 1500)] }], cfg: { spacing: 2, margin: 2, tolerance: 0, rotations: 4, trueShape: true, partInPart: true } });
    let fits = false;
    for (let t = 0; t < 360 && !fits; t += 15) fits = core.nfp(core.prepAt(0, 0, false), core.prepAt(1, t, false)).some((r) => r.reduce((x, p, i) => { const q = r[(i + 1) % r.length]; return x + p.X * q.Y - q.X * p.Y; }, 0) < 0);
    if (fits) { used++; assert.strictEqual(count(list, 2)[0], 1, 'hole ' + k + ' is usable but was left out'); }
  }
  assert(used > 20 && used < 150, 'both cases seen: ' + used);
  console.log('useful holes: ok,', used, 'of 150 random holes usable, all kept');
}
