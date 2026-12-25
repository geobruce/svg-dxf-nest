'use strict';
const assert = require('assert');
require('../js/i18n.js');
require('../js/units.js');
const Shapes = require('../js/sheet-shapes.js');
const { I18n, Units } = globalThis;

let count = 0;
const close = (a, b, what) => { assert.ok(Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(b)), `${what}: ${a} != ${b}`); };

function area(r) {
  let a = 0;
  for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}
const side = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
function simple(r, what) {
  const n = r.length;
  for (let i = 0; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n];
    assert.ok(Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6, what + ': repeated point');
    assert.ok(side(a, b, r[(i + 2) % n]) !== 0, what + ': collinear points');
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = r[j], d = r[(j + 1) % n];
      assert.ok(!(side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
        && Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0]))
        && Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]))),
      what + ': edges cross');
    }
  }
}
function good(kind, p, wantArea, w, h, points) {
  const what = kind + ' ' + JSON.stringify(p);
  const res = Shapes.rings(kind, p);
  assert.ok(!res.error, what + ' ' + JSON.stringify(res.error));
  assert.strictEqual(res.rings.length, 1);
  const r = res.rings[0];
  assert.strictEqual(r.length, points, what + ': points');
  simple(r, what);
  close(area(r), wantArea, what + ' area'); // positive: same turning direction everywhere
  close(res.w, w, what + ' w'); close(res.h, h, what + ' h');
  close(Math.min(...r.map((q) => q[0])), 0, what + ' x0'); close(Math.min(...r.map((q) => q[1])), 0, what + ' y0');
  close(Math.max(...r.map((q) => q[0])), w, what + ' x1'); close(Math.max(...r.map((q) => q[1])), h, what + ' y1');
  count++;
  return r;
}
const has = (r, x, y) => r.some((q) => Math.abs(q[0] - x) < 1e-6 && Math.abs(q[1] - y) < 1e-6);
function bad(kind, p, field, key, v) {
  const res = Shapes.rings(kind, p);
  assert.ok(res.error && !res.rings, `${kind} ${JSON.stringify(p)} should fail`);
  assert.strictEqual(res.error.field, field, JSON.stringify(p));
  assert.strictEqual(res.error.key, 'shp.err.' + key, JSON.stringify(p));
  if (v === null) assert.strictEqual(res.error.v, null); else close(res.error.v, v, 'error value');
  assert.notStrictEqual(I18n.t(res.error.key), res.error.key, 'translated ' + res.error.key);
  count++;
}

// L: every missing corner
const L = { W: 1000, H: 600, leg: 400, foot: 250 };
for (const [corner, x, y] of [['tr', 1000, 0], ['tl', 0, 0], ['br', 1000, 600], ['bl', 0, 600]]) {
  const r = good('L', { ...L, corner }, 1000 * 600 - 600 * 350, 1000, 600, 6);
  assert.ok(!has(r, x, y), 'missing corner ' + corner);
  // the inner corner: leg from the side opposite the missing corner, foot from the other side
  assert.ok(has(r, x === 0 ? 600 : 400, y === 0 ? 350 : 250), 'inner corner ' + corner);
}
// U: every opening; W and H are the size on screen
for (const [open, W, H] of [['top', 1000, 600], ['bottom', 1000, 600], ['left', 600, 1000], ['right', 600, 1000]]) {
  const p = { W, H, left: 200, right: 300, base: 150, open };
  const r = good('U', p, 1000 * 600 - 500 * 450, W, H, 8);
  const corner = { top: [200, 450], bottom: [200, 150], left: [450, 200], right: [150, 200] }[open];
  assert.ok(has(r, ...corner), 'inner corner of U ' + open);
}
// legs of different length: area = bottom + both legs above it
for (const open of ['top', 'bottom', 'left', 'right']) for (const [lenL, lenR] of [[600, 400], [350, 900]]) {
  const side = open === 'left' || open === 'right', deep = Math.max(lenL, lenR);
  const r = good('U', { [side ? 'H' : 'W']: 1000, lenL, lenR, left: 200, right: 300, base: 150, open }, 1000 * 150 + 200 * (lenL - 150) + 300 * (lenR - 150), side ? deep : 1000, side ? 1000 : deep, 8);
  const tip = { top: [0, deep - lenL], bottom: [0, lenL], left: [deep - lenL, 0], right: [lenL, 0] }[open];
  assert.ok(has(r, ...tip), 'end of the first leg, open ' + open);
}
bad('U', { W: 1000, lenL: 600, lenR: 150, left: 200, right: 200, base: 200, open: 'top' }, 'base', 'base', 150);
bad('U', { W: 1000, lenL: 600, lenR: 0, left: 200, right: 200, base: 200, open: 'top' }, 'lenR', 'pos', null);
good('U', { W: 600, H: 1000, left: 250, right: 250, base: 100, open: 'top' }, 600 * 1000 - 100 * 900, 600, 1000, 8);
// triangles
good('tri', { mode: 'height', base: 1000, height: 600, apex: 300 }, 300000, 1000, 600, 3);
good('tri', { mode: 'height', base: 1000, height: 600, apex: 0 }, 300000, 1000, 600, 3);
assert.ok(has(good('tri', { mode: 'height', base: 1000, height: 600, apex: -200 }, 300000, 1200, 600, 3), 0, 0));
assert.ok(has(good('tri', { mode: 'height', base: 1000, height: 600, apex: 1500 }, 300000, 1500, 600, 3), 1500, 0));
good('tri', { mode: 'right', a: 800, b: 500 }, 200000, 800, 500, 3);
good('tri', { mode: 'sides', a: 500, b: 300, c: 400 }, 60000, 500, 240, 3);
{
  const [a, b, c] = [700, 900, 400], s = (a + b + c) / 2;
  const res = Shapes.rings('tri', { mode: 'sides', a, b, c });
  const want = Math.sqrt(s * (s - a) * (s - b) * (s - c));
  close(area(res.rings[0]), want, 'heron');
  const lengths = res.rings[0].map((p, i) => Math.hypot(p[0] - res.rings[0][(i + 1) % 3][0], p[1] - res.rings[0][(i + 1) % 3][1])).sort((x, y) => x - y);
  [400, 700, 900].forEach((l, i) => assert.ok(Math.abs(lengths[i] - l) < 1e-3, 'side ' + l));
  count++;
}

// errors
bad('L', { ...L, W: NaN, corner: 'tr' }, 'W', 'num', null);
bad('L', { ...L, H: 0 }, 'H', 'pos', null);
bad('L', { ...L, foot: -5 }, 'foot', 'pos', null);
bad('L', { ...L, leg: 1000 }, 'leg', 'leg', 1000);
bad('L', { ...L, foot: 700 }, 'foot', 'foot', 600);
const U = { W: 1000, H: 600, left: 200, right: 200, base: 200, open: 'top' };
bad('U', { ...U, base: undefined }, 'base', 'num', null);
bad('U', { ...U, left: 0 }, 'left', 'pos', null);
bad('U', { ...U, left: 600, right: 400 }, 'left', 'legs', 1000);
bad('U', { ...U, right: 900 }, 'right', 'legs', 1000);
bad('U', { ...U, open: 'right', left: 300, right: 300 }, 'left', 'legs', 600);
bad('U', { ...U, base: 600 }, 'base', 'base', 600);
bad('U', { ...U, open: 'left', base: 1000 }, 'base', 'base', 1000);
bad('tri', { mode: 'height', base: 0, height: 5, apex: 1 }, 'base', 'pos', null);
bad('tri', { mode: 'height', base: 5, height: -1, apex: 1 }, 'height', 'pos', null);
bad('tri', { mode: 'height', base: 5, height: 5, apex: NaN }, 'apex', 'num', null);
bad('tri', { mode: 'sides', a: 100, b: 300, c: 100 }, 'b', 'sides', 200);
bad('tri', { mode: 'sides', a: 500, b: 200, c: 300 }, 'a', 'sides', 500);
bad('tri', { mode: 'right', a: 100, b: 0 }, 'b', 'pos', null);

// a circle: touches its box on all sides, never sticks out of the real circle, at most 0.1 mm inside it
for (const d of [80, 600, 1000, 2500]) {
  const r = Shapes.rings('round', { d }), ring = r.rings[0];
  assert.ok(Math.abs(r.w - d) < 1e-5 && Math.abs(r.h - d) < 1e-5, 'circle box ' + d);
  ring.forEach((q, i) => {
    const z = ring[(i + 1) % ring.length], R = d / 2;
    assert.ok(Math.hypot(q[0] - R, q[1] - R) < R + 1e-5 && Math.hypot((q[0] + z[0]) / 2 - R, (q[1] + z[1]) / 2 - R) > R - 0.11, 'circle outline ' + d);
  });
}
bad('round', { d: 0 }, 'd', 'pos', null);
bad('round', { d: NaN }, 'd', 'num', null);
assert.strictEqual(Shapes.label('round', { d: 600 }), 'Circle 600 mm');

// defaults and names
for (const k of ['L', 'U', 'tri', 'round']) assert.ok(!Shapes.rings(k, Shapes.defaults(k)).error, 'defaults ' + k);
for (const mode of ['sides', 'right']) assert.ok(!Shapes.rings('tri', { ...Shapes.defaults('tri'), mode }).error, 'defaults ' + mode);
assert.strictEqual(Shapes.label('L', { ...L, corner: 'tr' }), 'L 1000 × 600 mm');
assert.strictEqual(Shapes.label('tri', { mode: 'right', a: 800, b: 500 }), 'Triangle 800 × 500 mm');
I18n.set('nl');
assert.strictEqual(Shapes.label('tri', { mode: 'right', a: 800, b: 500 }), 'Driehoek 800 × 500 mm');
Units.set('in');
assert.strictEqual(Shapes.label('L', Shapes.defaults('L')), 'L 40 × 24 in');
Units.set('mm');
I18n.set('en');

// the four languages have the same keys and placeholders
const keys = Object.keys(Shapes.texts.en);
assert.ok(keys.length > 30 && keys.every((k) => k.startsWith('shp.')));
for (const lang of ['nl', 'fr', 'es']) {
  assert.deepStrictEqual(Object.keys(Shapes.texts[lang]), keys, lang);
  for (const k of keys) {
    const t = Shapes.texts[lang][k];
    assert.ok(typeof t === 'string' && t.length, `${lang} ${k}`);
    assert.deepStrictEqual(t.match(/\{\w+\}/g), Shapes.texts.en[k].match(/\{\w+\}/g), `placeholders ${lang} ${k}`);
    assert.strictEqual(I18n.t(k, undefined, lang), t, `registered ${lang} ${k}`);
  }
}
for (const lang of ['en', 'nl', 'fr', 'es']) for (const k of keys) assert.ok(!Shapes.texts[lang][k].includes('\u2014'), 'em dash ' + k);

console.log(`sheet-shapes ok (${count} shapes and errors, ${keys.length} texts in 4 languages)`);
