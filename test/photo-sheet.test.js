'use strict';
const assert = require('assert');
const Geo = require('../js/geometry.js');
const P = require('../js/photo-sheet.js');

let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

// ---------- homography round trip ----------
{
  const src = [[10, 20], [900, 60], [820, 700], [40, 640]], dst = [[0, 0], [297, 0], [297, 210], [0, 210]];
  const H = P.homography(src, dst), I = P.invert(H);
  src.forEach((p, i) => ok(dist(P.applyH(H, p), dst[i]) < 1e-6, 'corner ' + i));
  for (let i = 0; i < 50; i++) { const p = [rnd() * 900, rnd() * 700]; ok(dist(P.applyH(I, P.applyH(H, p)), p) < 1e-6, 'round trip'); }
  ok(P.homography([[0, 0], [1, 1], [2, 2], [3, 3]], dst) === null, 'degenerate corners');
  ok(P.quadOk(src) && !P.quadOk([src[0], src[2], src[1], src[3]]), 'crossing corners');
  const mirrored = [src[1], src[0], src[3], src[2]];
  ok(dist(P.orderCorners(mirrored)[0], src[0]) === 0 && dist(P.orderCorners(mirrored)[1], src[1]) === 0, 'corner order');
}

// ---------- synthetic camera ----------
const IW = 1600, IH = 1200;
function camera(f, tiltX, tiltY, roll, Z, shift) {
  const r = Math.PI / 180, a = tiltX * r, b = tiltY * r, c = roll * r;
  return (x, y) => {
    let X = x * Math.cos(c) - y * Math.sin(c), Y = x * Math.sin(c) + y * Math.cos(c), z = 0;
    [Y, z] = [Y * Math.cos(a) - z * Math.sin(a), Y * Math.sin(a) + z * Math.cos(a)];
    [X, z] = [X * Math.cos(b) + z * Math.sin(b), -X * Math.sin(b) + z * Math.cos(b)];
    X += shift[0]; Y += shift[1]; z += Z;
    return [IW / 2 + f * X / z, IH / 2 + f * Y / z];
  };
}
function views(w, h) { // tilts about two axes, a landscape and a portrait rectangle
  const c = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
  return [[1300, 25, 15, 5], [1300, 40, -20, -8], [1000, -30, 30, 12], [1700, 50, 10, 0], [1400, 15, -35, 3]].map(([f, a, b, roll]) => {
    const cam = camera(f, a, b, roll, Math.max(w, h) * 3, [w * 0.1, -h * 0.05]);
    return { f, a, b, cam, corners: c.map((p) => cam(p[0], p[1])) };
  });
}
for (const [w, h] of [[297, 210], [600, 900], [1000, 400]]) {
  for (const v of views(w, h)) {
    const r = P.rectify(v.corners, { w, h }, IW, IH);
    ok(Math.abs(r.w - w) < 1e-9 && Math.abs(r.h - h) < 1e-9, `orientation ${w}x${h} tilt ${v.a}/${v.b}: ${r.w}x${r.h}`);
    // known size: other points on the plane, also far outside the rectangle
    const pts = [[0, 0], [w, h * 0.3], [-w * 0.8, h], [w * 0.4, -h * 0.7], [w / 4, h / 5]];
    const got = pts.map((p) => P.applyH(r.H, v.cam(p[0], p[1])));
    for (let i = 1; i < pts.length; i++) {
      const want = dist(pts[0], pts[i]);
      ok(Math.abs(dist(got[0], got[i]) - want) / want < 0.001, 'known size distance');
    }
    const u = P.rectify(v.corners, null, IW, IH);
    ok(Math.abs(u.w / u.h - w / h) / (w / h) < 0.02, `unknown aspect ${w}x${h} tilt ${v.a}/${v.b}: ${(u.w / u.h).toFixed(3)}`);
  }
}
{
  // straight on and almost straight on: ratio of the sides
  for (const [a, b] of [[0, 0], [0.3, -0.2]]) {
    const cam = camera(1300, a, b, 4, 900, [0, 0]), c = [[-150, -100], [150, -100], [150, 100], [-150, 100]].map((p) => cam(p[0], p[1]));
    ok(Math.abs(P.estimateAspect(c, IW, IH) - 1.5) < 0.01, 'straight on');
  }
  // tilted about one axis only: the focal length is assumed
  const cam = camera(1300, 35, 0, 0, 900, [0, 0]), c = [[-150, -100], [150, -100], [150, 100], [-150, 100]].map((p) => cam(p[0], p[1]));
  ok(Math.abs(P.estimateAspect(c, IW, IH) / 1.5 - 1) < 0.05, 'one-axis tilt');
}

// ---------- trace ----------
function picture(w, h, poly, bg, fg, noise, light) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const base = Geo.pointInPolygon([x + 0.5, y + 0.5], poly) ? fg : bg, i = (y * w + x) * 4;
    const k = 1 + light * (x / w - 0.5) + light * 0.5 * (y / h - 0.5), n = (rnd() - 0.5) * noise;
    for (let j = 0; j < 3; j++) data[i + j] = base[j] * k + n + (rnd() - 0.5) * noise * 0.4;
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}
const polyArea = (p) => Math.abs(Geo.area(p));
const plate = [[90, 80], [520, 110], [530, 300], [380, 290], [330, 430], [70, 390]];
const blob = [];
for (let i = 0; i < 90; i++) {
  const t = i / 90 * 2 * Math.PI, r = 170 * (1 + 0.22 * Math.sin(3 * t) + 0.12 * Math.cos(5 * t + 1));
  blob.push([320 + r * 1.2 * Math.cos(t), 250 + r * 0.9 * Math.sin(t)]);
}
for (const [name, poly, bg, fg] of [['plate', plate, [150, 135, 110], [95, 100, 108]], ['blob', blob, [70, 90, 60], [170, 120, 80]]]) {
  const img = picture(640, 500, poly, bg, fg, 24, 0.35);
  const r = P.trace(img, 260, 240, 16);
  ok(r, name + ' found');
  const s = P.simplify(r.polygon, 1.3, 200);
  ok(s.length <= 200 && !P.selfIntersects(s), name + ' simple');
  const err = Math.abs(polyArea(s) - polyArea(poly)) / polyArea(poly);
  console.log(`  trace ${name}: ${s.length} points, area error ${(err * 100).toFixed(2)}%`);
  ok(err < 0.015, name + ' area');
}
{
  // a thin crack to a region of the same colour is cut; a hole inside is filled
  const shape = [[40, 40], [200, 40], [200, 98], [300, 98], [300, 40], [400, 40], [400, 200], [300, 200], [300, 101], [200, 101], [200, 200], [40, 200]];
  const img = picture(440, 240, shape, [40, 40, 40], [180, 180, 170], 6, 0);
  for (let y = 90; y < 150; y++) for (let x = 90; x < 150; x++) img.data.set([200, 30, 30, 255], (y * 440 + x) * 4);
  const r = P.trace(img, 60, 60, 16);
  ok(Math.abs(polyArea(r.polygon) - 160 * 160) / (160 * 160) < 0.02, 'no leak, hole filled: ' + polyArea(r.polygon));
  // a second seed adds material of another colour
  const two = picture(300, 200, [[20, 20], [150, 20], [150, 180], [20, 180]], [90, 90, 90], [230, 230, 230], 6, 0);
  for (let y = 20; y < 180; y++) for (let x = 150; x < 280; x++) two.data.set([30, 30, 30, 255], (y * 300 + x) * 4);
  const both = P.trace(two, 60, 100, 16, [[220, 100]]);
  ok(Math.abs(polyArea(both.polygon) - 260 * 160) / (260 * 160) < 0.02, 'two colours');
}

// ---------- simplify, self-intersection, inset ----------
{
  const dense = [];
  for (let i = 0; i < 3000; i++) {
    const t = i / 3000 * 2 * Math.PI, r = 500 + 60 * Math.sin(9 * t) + rnd() * 3;
    dense.push([r * Math.cos(t), r * Math.sin(t)]);
  }
  const s = P.simplify(dense, 1, 200);
  ok(s.length <= 200 && s.length > 20 && !P.selfIntersects(s), 'simplified ' + s.length);
  ok(Math.abs(polyArea(s) - polyArea(dense)) / polyArea(dense) < 0.01, 'area kept');
  ok(P.selfIntersects([[0, 0], [10, 10], [10, 0], [0, 10]]), 'bow tie');
  ok(P.selfIntersects([[0, 0], [10, 0], [5, 0], [5, 5]]), 'folded back');
  ok(!P.selfIntersects([[0, 0], [10, 0], [10, 10], [5, 2], [0, 10]]), 'concave is fine');

  const sq = [[0, 0], [100, 0], [100, 60], [0, 60]];
  ok(Math.abs(polyArea(P.inset(sq, 5)) - 90 * 50) < 1, 'inset');
  ok(P.inset(sq, 40) === null, 'inset too far');
  // a narrow neck splits in two: the larger piece stays
  const bone = [[0, 0], [100, 0], [100, 45], [140, 45], [140, 20], [180, 20], [180, 80], [140, 80], [140, 55], [100, 55], [100, 100], [0, 100]];
  ok(Math.abs(polyArea(P.inset(bone, 8)) - 84 * 84) < 1, 'largest piece');
}

// ---------- scale ----------
{
  const sx = 2.5, sy = 2.2, pair = (dx, dy) => ({ dx, dy, d: Math.hypot(dx * sx, dy * sy) });
  const r = P.solveScale([pair(300, 20), pair(-15, 250)]);
  ok(Math.abs(r.sx - sx) < 1e-9 && Math.abs(r.sy - sy) < 1e-9 && !r.error, 'two pairs');
  const d = P.solveScale([pair(300, 200), pair(100, 280)]);
  ok(Math.abs(d.sx - sx) < 1e-9 && Math.abs(d.sy - sy) < 1e-9, 'two slanted pairs');
  const par = P.solveScale([pair(300, 20), pair(200, 30)]);
  ok(par.error === 'parallel' && par.sx === par.sy, 'parallel falls back');
  const bad = P.solveScale([{ dx: 100, dy: 0, d: 100 }, { dx: 0, dy: 100, d: 900 }]);
  ok(bad.error === 'inconsistent' && bad.sx === bad.sy, 'inconsistent falls back');
  const one = P.solveScale([{ dx: 30, dy: 40, d: 100 }]);
  ok(one.sx === 2 && one.sy === 2, 'one pair');
  ok(P.solveScale([]) === null, 'no pair');
}

// ---------- finish ----------
{
  const f = P.finish([[10, 10], [10, 30], [60, 30], [60, 10], [10, 10]], { sx: 2, sy: 3 });
  ok(f.w === 100 && f.h === 60 && Math.abs(f.area - 6000) < 1e-9 && f.rings.length === 1 && f.rings[0].length === 4, 'finish');
  ok(Math.min(...f.rings[0].map((p) => p[0])) === 0 && Math.min(...f.rings[0].map((p) => p[1])) === 0 && Geo.area(f.rings[0]) > 0, 'at 0,0');
  const g = P.finish([[0, 0], [100, 0], [100, 60], [0, 60]], { inset: 5 });
  ok(g.w === 90 && g.h === 50, 'finish with margin');
}

// ---------- texts ----------
{
  const keys = Object.keys(P.STRINGS.en).sort();
  const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const lang of ['nl', 'fr', 'es']) {
    assert.deepStrictEqual(Object.keys(P.STRINGS[lang]).sort(), keys, lang);
    for (const k of keys) ok(vars(P.STRINGS[lang][k]) === vars(P.STRINGS.en[k]), lang + ' ' + k);
  }
  ok(keys.every((k) => k.startsWith('pho.')), 'key prefix');
  for (const lang in P.STRINGS) for (const s of Object.values(P.STRINGS[lang])) ok(!s.includes('—'), 'no em dash');
}

console.log(`photo-sheet ok (${passed} checks)`);
