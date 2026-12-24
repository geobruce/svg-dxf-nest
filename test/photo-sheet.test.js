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

// ---------- minimum cut against brute force ----------
{
  const core = P.segmentationCore();
  const step = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [-1, 1], [1, -1]]; // the reverse of arc d is d ^ 1
  for (let round = 0; round < 150; round++) {
    const w = 3, h = 1 + round % 4, n = w * h;
    const nb = new Int32Array(n * 8).fill(-1), cap = new Int32Array(n * 8), tr = new Int32Array(n);
    for (let p = 0; p < n; p++) {
      tr[p] = Math.floor(rnd() * 21) - 10;
      step.forEach(([dx, dy], d) => {
        const x = p % w + dx, y = (p / w | 0) + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        nb[p * 8 + d] = y * w + x;
        cap[p * 8 + d] = Math.floor(rnd() * 8);
      });
    }
    const cost = (side) => {
      let c = 0;
      for (let p = 0; p < n; p++) {
        c += side(p) ? Math.max(0, -tr[p]) : Math.max(0, tr[p]);
        for (let d = 0; d < 8; d++) if (nb[p * 8 + d] >= 0 && side(p) && !side(nb[p * 8 + d])) c += cap[p * 8 + d];
      }
      return c;
    };
    let best = Infinity;
    for (let m = 0; m < 1 << n; m++) best = Math.min(best, cost((p) => (m >> p) & 1));
    const got = core.maxflow({ n, nb, cap: cap.slice(), tr: tr.slice() });
    ok(cost((p) => got[p]) === best, `min cut ${round}: ${cost((p) => got[p])} instead of ${best}`);
  }
}

// ---------- segmentation of synthetic textured pictures ----------
function picture(w, h, poly, bg, fg, noise, light) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = Geo.pointInPolygon([x + 0.5, y + 0.5], poly), base = inside ? fg : bg, i = (y * w + x) * 4;
    const grain = inside ? 18 * Math.sin(x / 7 + 3 * Math.sin(y / 23)) : 0;
    const k = 1 + light * (x / w - 0.5) + light * 0.5 * (y / h - 0.5), n = (rnd() - 0.5) * noise;
    for (let j = 0; j < 3; j++) data[i + j] = (base[j] + grain) * k + n + (rnd() - 0.5) * noise * 0.4;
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
// what the model would say: a soft, coarse and slightly shifted map of the polygon, over the squashed picture
function priorOf(poly, w, h, dx) {
  const size = 80, raw = new Float32Array(size * size), data = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) raw[y * size + x] = Geo.pointInPolygon([(x + 0.5) * w / size - dx, (y + 0.5) * h / size], poly) ? 1 : 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let s = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) s += raw[Math.min(size - 1, Math.max(0, y + v)) * size + Math.min(size - 1, Math.max(0, x + u))];
    data[y * size + x] = s / 9;
  }
  return { data, size };
}
{
  const core = P.segmentationCore();
  const check = (name, r, poly) => {
    ok(r, name + ' found');
    const s = P.straighten(r.polygon, 2.2);
    ok(s.length <= 150 && !P.selfIntersects(s), name + ' simple');
    const err = Math.abs(polyArea(s) - polyArea(poly)) / polyArea(poly);
    ok(err < 0.02, `${name} area ${(err * 100).toFixed(2)}%`);
    return s;
  };
  for (const [name, poly, bg, fg] of [['plate', plate, [150, 135, 110], [95, 100, 108]], ['blob', blob, [70, 90, 60], [170, 120, 80]]]) {
    const img = picture(640, 500, poly, bg, fg, 24, 0.35);
    const loop = [[30, 30], [330, 15], [610, 40], [625, 250], [600, 480], [300, 490], [25, 470], [15, 240]];
    const s = check(name + ' loop', core.segment(img, { loop }), poly);
    if (name === 'plate') ok(s.length <= 12, 'straight sides are one segment each: ' + s.length + ' points');
    check(name + ' tap', core.segment(img, { tap: [300, 250] }), poly);
    check(name + ' map', core.segment(img, { prior: priorOf(poly, 640, 500, 8) }), poly);
  }
  // brush strokes: a neighbouring piece of the same material is taken away again
  const piece = [[60, 60], [300, 60], [300, 340], [60, 340]], other = [[300, 120], [420, 120], [420, 300], [300, 300]];
  const both = [[60, 60], [300, 60], [300, 120], [420, 120], [420, 300], [300, 300], [300, 340], [60, 340]];
  const img = picture(480, 400, both, [60, 60, 60], [200, 190, 170], 14, 0);
  const first = core.segment(img, { prior: priorOf(both, 480, 400, 0) });
  check('both pieces', first, both);
  const strokes = [{ fg: false, r: 14, pts: [[330, 135], [400, 135], [400, 285], [330, 285], [325, 210], [405, 210]] }];
  const fixed = core.segment(img, { outline: first.polygon, strokes });
  ok(fixed && polyArea(fixed.polygon) < polyArea(both) - 0.7 * polyArea(other), 'stroke takes the neighbour away: ' + polyArea(fixed.polygon));
  // a map that the colours contradict: the map's shape is kept
  const flat = picture(400, 300, [[0, 0], [1, 0], [1, 1]], [128, 128, 128], [128, 128, 128], 30, 0);
  const box = [[100, 70], [300, 70], [300, 230], [100, 230]];
  const t = core.segment(flat, { prior: priorOf(box, 400, 300, 0) });
  ok(t && Math.abs(polyArea(t.polygon) - polyArea(box)) / polyArea(box) < 0.06, 'map kept when colours say nothing');
  // no answer without a clear object: weak, empty, tiny, or everything
  const map = (f) => ({ size: 80, data: Float32Array.from({ length: 6400 }, (_, i) => f(i % 80, i / 80 | 0)) });
  for (const [name, prior] of [['weak', map(() => 0.1 + rnd() * 0.3)], ['flat', map(() => 0)], ['tiny', map((x, y) => (x < 6 && y < 6 ? 1 : 0))],
    ['all', map((x, y) => (x > 1 || y > 1 ? 1 : 0))], ['vague', map((x, y) => (x > 20 && x < 60 && y > 20 && y < 60 ? 0.6 : x === 0 && y === 0 ? 1 : 0))]]) {
    ok(!core.clearObject(prior) && core.segment(flat, { prior }) === null, 'declines: ' + name);
  }
  // model input: squashed, scaled by the brightest value, normalised, channels first
  const input = core.modelInput({ width: 4, height: 2, data: new Uint8ClampedArray(32).map((_, i) => [200, 100, 0, 255][i % 4]) }, 2);
  ok(input.length === 12 && Math.abs(input[0] - (1 - 0.485) / 0.229) < 1e-5 && Math.abs(input[4] - (0.5 - 0.456) / 0.224) < 1e-5 && Math.abs(input[8] + 0.406 / 0.225) < 1e-5, 'model input');
}

// ---------- camera angle from measured distances ----------
{
  const f = 1400;
  const marks = [[[-300, -400], [-280, 420]], [[-320, 80], [300, 60]], [[-250, -380], [260, -340]], [[280, -400], [330, 380]], [[-300, 390], [250, -200]], [[-200, -200], [180, 300]]];
  const checks = [[[-330, -430], [330, 430]], [[330, -430], [-330, 430]], [[0, -430], [0, 430]], [[-330, 0], [330, 0]]];
  const scene = (tx, ty) => camera(f, tx, ty, 4, 1600, [20, -10]);
  const worst = (r, cam) => Math.max(...checks.map(([a, b]) => Math.abs(dist(P.applyH(r.H, cam(...a)), P.applyH(r.H, cam(...b))) / dist(a, b) - 1)));
  const pairsOf = (cam, n, noise) => marks.slice(0, n).map(([a, b]) => ({ a: cam(...a), b: cam(...b), d: dist(a, b) * (1 + noise * (rnd() * 2 - 1)) }));
  const keep = (cam) => checks.flat().map((p) => cam(...p));
  const triangle = [[[-300, -390], [300, -370]], [[-300, -390], [-20, 400]], [[300, -370], [-20, 400]]];
  for (const [tx, ty] of [[0, 0], [15, -10], [25, 0], [0, 35], [-30, 20], [45, 0], [32, 30]]) {
    const cam = scene(tx, ty);
    for (const [name, set] of [['3', triangle], ['4', marks.slice(0, 4)], ['6', marks]]) {
      for (const [noise, limit] of [[0, 0.005], [0.003, 0.02]]) {
        const pairs = set.map(([a, b]) => ({ a: cam(...a), b: cam(...b), d: dist(a, b) * (1 + noise * (rnd() * 2 - 1)) }));
        const r = P.solveCamera(pairs, f, IW, IH, keep(cam));
        const told = name === '3' && noise > 0 && r.warn === 'ambiguous'; // three noisy distances may fit two angles: then it says so
        ok(r.warn !== 'contradict' && (worst(r, cam) < limit || told), `tilt ${tx}/${ty}, ${name} distances, noise ${noise}: ${(worst(r, cam) * 100).toFixed(2)}% ${r.warn}`);
      }
    }
  }
  { // three that two camera angles explain equally well
    const cam = scene(32, 30), r = P.solveCamera(pairsOf(cam, 3, 0), f, IW, IH, keep(cam));
    ok(r.warn === 'ambiguous', 'ambiguous is reported: ' + r.warn);
  }
  // one distance: scale only; two: proportions with the least tilt
  const cam = scene(0, 0), one = P.solveCamera(pairsOf(cam, 1, 0), f, IW, IH);
  ok(one.mode === 'scale' && one.tilt === 0 && worst(one, cam) < 0.005, 'one distance, straight on');
  const two = P.solveCamera(pairsOf(cam, 2, 0), f, IW, IH);
  ok(two.tilt < 3 && worst(two, cam) < 0.005 && !two.warn, 'two distances, straight on');
  const tilted = scene(20, 0), t2 = P.solveCamera(pairsOf(tilted, 2, 0), f, IW, IH);
  ok(!t2.warn && t2.tilt < 30 && Math.max(...t2.diff.map(Math.abs)) < 3, 'two distances, tilted: both are met');
  const par = P.solveCamera([marks[1], marks[2]].map(([a, b]) => ({ a: cam(...a), b: cam(...b), d: dist(a, b) })), f, IW, IH);
  ok(par.warn === 'parallel' && par.mode === 'scale', 'two the same way');
  ok(P.solveCamera([], f, IW, IH) === null, 'no distance');
  // a typing mistake is reported, and which one
  for (const [n, bad] of [[4, 1], [6, 2]]) {
    const c = scene(20, -10), pairs = pairsOf(c, n, 0);
    pairs[bad].d *= 1.3;
    const r = P.solveCamera(pairs, f, IW, IH, keep(c));
    ok(r.warn === 'contradict' && r.worst === bad && Math.abs(r.diff[bad]) > 30, `mistake in distance ${bad + 1} of ${n}: ${r.warn} ${r.worst}`);
  }
}

// ---------- focal length from EXIF ----------
{
  const jpeg = (le, f35) => {
    const b = Buffer.alloc(70), u16 = (o, v) => (le ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o)), u32 = (o, v) => (le ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
    b.writeUInt16BE(0xffd8, 0); b.writeUInt16BE(0xffe1, 2); b.writeUInt16BE(60, 4); b.write('Exif\0\0', 6, 'latin1');
    const t = 12;
    b.write(le ? 'II' : 'MM', t); u16(t + 2, 42); u32(t + 4, 8);
    u16(t + 8, 1); u16(t + 10, 0x8769); u16(t + 12, 4); u32(t + 14, 1); u32(t + 18, 26);
    u16(t + 26, 1); u16(t + 28, 0xa405); u16(t + 30, 3); u32(t + 32, 1); u16(t + 36, f35);
    return new Uint8Array(b.buffer, b.byteOffset, b.length);
  };
  ok(P.exifFocal(jpeg(true, 24)) === 24 && P.exifFocal(jpeg(false, 70)) === 70, 'EXIF focal length');
  ok(P.exifFocal(jpeg(true, 0)) === null && P.exifFocal(jpeg(true, 24).slice(0, 30)) === null, 'absent or cut off');
  ok(P.exifFocal(new Uint8Array([0x89, 0x50, 0x4e, 0x47])) === null && P.exifFocal(new Uint8Array(0)) === null, 'not a JPEG');
  ok(Math.abs(P.focalPixels(null, IW, IH) - 26 * 2000 / Math.hypot(36, 24)) < 1e-9, 'assumed lens');
}

// ---------- longest straight side level ----------
{
  const r = 7 * Math.PI / 180, rect = [[0, 0], [400, 0], [400, 100], [0, 100]].map(([x, y]) => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)]);
  ok(Math.abs(P.levelAngle(rect) + 7) < 1e-9, 'level');
  ok(P.levelAngle(blob) === 0, 'no straight side');
  const f = P.finish(rect, { turn: P.levelAngle(rect) });
  ok(f.w === 400 && f.h === 100, 'turned upright');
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
