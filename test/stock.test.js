// the material library (js/stock.js): node test/stock.test.js
const assert = require('node:assert');
const mem = new Map(); let full = false;
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { if (full) throw new Error('full'); mem.set(k, v); } } });
const S = require('../js/stock.js'), q = (id) => S.get(id).qty;
assert.deepStrictEqual(S.list(), []); assert.strictEqual(S.on(), false, 'off until it is switched on'); S.setOn(true); assert.strictEqual(S.on(), true); S.setOn(false); assert.strictEqual(S.on(), false);
const a = S.add({ material: ' Birch ', th: 18, w: 2440, h: 1220, qty: 5, grain: 0 }), b = S.add({ material: 'MDF', th: 6, w: 1220, h: 610, qty: 2 });
assert.strictEqual(S.add({ material: 'birch', th: 18, w: 2440, h: 1220, qty: 1, grain: 0 }), a, 'equal sheets are added up'); assert.strictEqual(q(a), 6);
assert.notStrictEqual(S.add({ material: 'Birch', th: 12, w: 2440, h: 1220, qty: 1, grain: 0 }), a, 'another thickness is another entry');
assert.strictEqual(S.add({ material: 'x', w: 0, h: 5 }), null);
// an export takes sheets once, however often it is exported
let r = S.book('k1', 'Kitchen', { [a]: 2, [b]: 1 });
assert.strictEqual(r.again, false); assert.deepStrictEqual(r.took.map((t) => [t.id, t.n, t.left, t.short]), [[a, 2, 4, 0], [b, 1, 1, 0]]);
assert.strictEqual(S.book('k1', 'Kitchen', { [a]: 2, [b]: 1 }), null, 'the same again: nothing'); assert.strictEqual(q(a), 4);
r = S.book('k1', 'Kitchen', { [a]: 1 }); // a better layout: a sheet less, and none of b
assert.strictEqual(r.again, true); assert.deepStrictEqual([q(a), q(b)], [5, 2]); assert.strictEqual(S.booked('k1', a), 1); assert.strictEqual(S.booked('k1', b), 0);
r = S.book('k2', 'Shelf', { [b]: 5 }); // more than there is
assert.deepStrictEqual([r.took[0].n, r.took[0].left, r.took[0].short], [2, 0, 3]); assert.strictEqual(q(b), 0);
assert.strictEqual(S.log().length, 2); S.putBack('k2'); assert.strictEqual(q(b), 2, 'only what was taken comes back'); S.putBack('k2'); assert.strictEqual(q(b), 2); assert.strictEqual(S.log().length, 1);
S.remove(b); assert.strictEqual(S.book('k3', '', { [b]: 1 }), null, 'deleted from the library');
{ // random exports: the stock plus what is booked never changes, never below zero
  let s = 5; const rnd = (n) => (s = (s * 16807) % 2147483647) % n, id = S.add({ material: 'r', w: 10, h: 10, qty: 20 });
  for (let i = 0; i < 500; i++) { const k = 'z' + rnd(6); if (rnd(4)) S.book(k, '', { [id]: rnd(9) }); else S.putBack(k); assert(q(id) >= 0); assert.strictEqual(q(id) + [0, 1, 2, 3, 4, 5].reduce((t, j) => t + S.booked('z' + j, id), 0), 20); }
  S.remove(id);
}
// a file as backup, shapes included; a broken store or file does no harm
const L = [[[0, 0], [500, 0], [500, 200], [200, 200], [200, 400], [0, 400]]], c = S.add({ material: 'Offcut', th: 3, w: 500, h: 400, qty: 1, shape: { kind: 'weird', rings: L } });
assert.deepStrictEqual(S.get(c).shape, { kind: 'drawn', p: null, rings: L });
const text = S.toText(), n = S.list().length; mem.clear(); assert.strictEqual(S.fromText(text), n); assert.deepStrictEqual(S.get(c).shape.rings, L); assert.strictEqual(S.fromText(text), n); assert.strictEqual(S.list().length, n, 'read twice: not double');
assert.strictEqual(S.fromText('{oops'), 0); assert.strictEqual(S.fromText('{"items":[null,{"w":-1}]}'), 0);
full = true; assert.strictEqual(S.add({ material: 'y', w: 1, h: 1, qty: 1 }), null); assert.strictEqual(S.book('k9', '', { [a]: 1 }), null); full = false;
mem.set('nest-stock', '{broken'); assert.deepStrictEqual(S.list(), []);
console.log('stock: ok');
