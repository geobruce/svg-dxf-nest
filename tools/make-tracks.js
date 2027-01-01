#!/usr/bin/env node
/* Draws examples/train-tracks.dxf: the pieces of a wooden toy railway, every kind once, as closed polylines with true arcs.
 * Which pieces and how many: a photo of a 58-piece set. The sizes are those of the common system (BRIO and compatible; not affiliated):
 * track 40 mm wide, straights 54, 108, 144 and 216 mm, curves of 45 degrees with an inner radius of 90 and 182 mm, adapters and ramps 54 mm,
 * knob 11.5 mm, socket 15 mm (woodenrailway.info, BRIO track guide); neck 6 mm, slot 7.5 mm, centre 12 mm from the end (dotscad/trains).
 * Layer GROOVES: what is milled for the wheels, 6 mm wide, 3 mm deep, 26 mm from centre to centre (same guide); where two tracks cross they
 * are one pocket, with the islands as contours of their own.
 * From the photo: the shape of the switches (the long one ends flush, which gives a radius of 163.6 mm at 144 mm) the bridge block,
 * where the grooves of the ramps end, and the recess of the piece for a road.
 * The ramps and slopes are drawn as they look from above (flat).
 *   node tools/make-tracks.js */
'use strict';
const fs = require('fs'), path = require('path'), CL = require('../lib/clipper.js');
const W = 40, BIG = 182, SMALL = 90, SWITCH = 144 * Math.SQRT2 - W; // mm: width of a track, inner radii of the curves (short switches and forks have the small one) and of the long switch
const KNOB = { half: 3, r: 5.75, at: 12 }, SOCKET = { half: 3.75, r: 7.5, at: 12 }; // half width of the neck, radius, distance of the centre from the end
const RAILS = [[4, 10], [30, 36]]; // the grooves across the width
const Q = Math.SQRT1_2, ARC = Math.tan(Math.PI / 16); // (bulge of 45 degrees)

// An outline is a list of [x, y, bulge], counter-clockwise, y up. The end of a track from p to q (not q itself): 'm' knob, 'f' socket, '' plain
function end(p, q, kind) {
  const out = [[p[0], p[1], 0]];
  if (!kind) return out;
  const ux = (q[0] - p[0]) / W, uy = (q[1] - p[1]) / W, at = (u, v, b) => out.push([p[0] + ux * u + uy * v, p[1] + uy * u - ux * v, b]);
  const c = kind === 'm' ? KNOB : SOCKET, s = kind === 'm' ? 1 : -1, neck = s * (c.at - Math.sqrt(c.r * c.r - c.half * c.half));
  at(W / 2 - c.half, 0, 0); at(W / 2 - c.half, neck, s * Math.tan((2 * Math.PI - 2 * Math.asin(c.half / c.r)) / 4)); at(W / 2 + c.half, neck, 0); at(W / 2 + c.half, 0, 0);
  return out;
}
const straight = (l, left, right) => [[0, 0, 0], ...end([l, 0], [l, W], right), [l, W, 0], ...end([0, W], [0, 0], left)];
function curve(r, left, right) {
  const a = Math.PI / 8, p = (R, s) => [s * R * Math.sin(a), R * Math.cos(a)], o = r + W;
  return [[...p(r, -1), -ARC], ...end(p(r, 1), p(o, 1), right), [...p(o, 1), ARC], ...end(p(o, -1), p(r, -1), left)];
}
// a straight track with a branch to the left end, below it: `two` at the left ends, `one` at the right end
function branch(r, two, one) {
  const o = (r + W) * Q;
  return [...end([o, 0], [o, W], one), [o, W, 0], ...end([0, W], [0, 0], two), ...(o < r ? [[0, 0, 0]] : []), ...end([0, o - r], [o - r * Q, r * Q - r], two), [o - r * Q, r * Q - r, -ARC]];
}
function fork(r, two, one) { // one end at the left, two at the right
  const o = (r + W) * Q, i = r * Q;
  return [[0, 0, -ARC], ...end([i, i - r], [o, o - r], two), [o, o - r, 0], ...end([o, W + r - o], [i, W + r - i], two), [i, W + r - i, -ARC], ...end([0, W], [0, 0], one)];
}
const mirror = (v) => v.map((p, i) => [p[0], -p[1], v[(i + v.length - 1) % v.length][2]]).reverse(); // (turned over: the other way round again, the bulges keep their sign)
const block = [[-2, 0, 0], [64.5, 0, 0], [64.5, 4, 0], [67, 6, 0], [67, 48, 0], [64.5, 50, 0], [64.5, 54, 0], [-2, 54, 0], [-2, 51, 0], [0, 49, 0], [0, 5, 0], [-2, 3, 0]];

// ---------- the grooves ----------
const box = (x0, y0, x1, y1) => [[x0, y0, 0], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0]];
const along = (x0, x1) => RAILS.map(([a, b]) => box(x0, a, x1, b));
// 45 degrees around c, from angle a0 (in eighths of a turn), between two radii
function bow(c, r0, r1, a0) {
  const p = (r, k) => [c[0] + r * Math.cos(k * Math.PI / 4), c[1] + r * Math.sin(k * Math.PI / 4)];
  return [[...p(r0, a0 + 1), -ARC], [...p(r0, a0), 0], [...p(r1, a0), ARC], [...p(r1, a0 + 1), 0]];
}
const bows = (c, r, a0) => RAILS.map(([a, b]) => bow(c, r + a, r + b, a0));
// All pockets that touch become one. Clipper works with points: the arcs (circles: [[x, y], ...] the centres) are put back afterwards
function merge(list, centres, r) {
  const K = 1e5, c = new CL.Clipper(), out = new CL.Paths(), N = CL.PolyFillType.pftNonZero;
  c.AddPaths(list.map((v) => flat(v, 0.0005).map((p) => ({ X: Math.round(p[0] * K), Y: Math.round(p[1] * K) }))), CL.PolyType.ptSubject, true);
  c.Execute(CL.ClipType.ctUnion, out, N, N);
  const circles = centres.flatMap((m) => RAILS.flat().map((d) => [m[0], m[1], r + d]));
  return CL.JS.Clean(out, 20).map((q) => {
    const P = q.map((p) => [p.X / K, p.Y / K]), n = P.length, off = (x, y, k) => Math.abs(Math.hypot(x - k[0], y - k[1]) - k[2]);
    const on = P.map((p, i) => { const b = P[(i + 1) % n]; return circles.findIndex((k) => off(p[0], p[1], k) < 0.002 && off(b[0], b[1], k) < 0.002 && off((p[0] + b[0]) / 2, (p[1] + b[1]) / 2, k) < 0.002); });
    const first = P.findIndex((p, i) => on[i] < 0 || on[i] !== on[(i + n - 1) % n]), v = [];
    for (let i = 0; i < n;) {
      const s = (first + i) % n, k = circles[on[s]]; let m = 1;
      if (k) while (m < n - i && on[(s + m) % n] === on[s]) m++;
      const a = P[s], b = P[(s + m) % n]; let w = 0;
      if (k) { w = Math.atan2(b[1] - k[1], b[0] - k[0]) - Math.atan2(a[1] - k[1], a[0] - k[0]); if (w > Math.PI) w -= 2 * Math.PI; if (w < -Math.PI) w += 2 * Math.PI; }
      v.push([a[0], a[1], k ? Math.tan(w / 4) : 0]); i += m;
    }
    return v;
  });
}
const curveRails = (r) => RAILS.map(([a, b]) => bow([0, 0], r + a, r + b, 1.5));
const branchRails = (r) => { const o = (r + W) * Q; return merge([...along(0, o), ...bows([o, -r], r, 2)], [[o, -r]], r); };
const forkRails = (r) => merge([...bows([0, -r], r, 1), ...bows([0, W + r], r, 6)], [[0, -r], [0, W + r]], r);
const crossing = () => merge([...along(0, 108), ...[41, 67].map((x) => box(x - 3, 0, x + 3, W))], [], 0);
const road = () => merge([...along(0, 108), box(36, 0, 78, W)], [], 0);

// name, how many in the photo, outline, grooves
const PARTS = [
  ['long straight', 8, straight(144, 'f', 'm'), along(0, 144)], ['straight', 8, straight(108, 'f', 'm'), along(0, 108)], ['short straight', 8, straight(54, 'f', 'm'), along(0, 54)],
  ['level crossing', 1, straight(108, 'f', 'm'), crossing()], ['road crossing', 1, straight(108, 'f', 'm'), road()],
  ['large curve', 8, curve(BIG, 'f', 'm'), curveRails(BIG)], ['small curve', 8, curve(SMALL, 'f', 'm'), curveRails(SMALL)],
  ['two sockets', 2, straight(54, 'f', 'f'), along(0, 54)], ['two knobs', 2, straight(54, 'm', 'm'), along(0, 54)],
  ['ramp with knob', 1, straight(54, 'm', ''), along(0, 36)], ['ramp with socket', 1, straight(54, 'f', ''), along(0, 36)],
  ['slope', 2, straight(216, 'f', 'm'), along(0, 216)], ['bridge block', 2, block, []],
  ['switch, knobs', 1, branch(SWITCH, 'm', 'f'), branchRails(SWITCH)], ['switch, sockets', 1, branch(SWITCH, 'f', 'm'), branchRails(SWITCH)],
  ['short switch, knobs', 1, mirror(branch(SMALL, 'm', 'f')), branchRails(SMALL).map(mirror)], ['short switch, sockets', 1, mirror(branch(SMALL, 'f', 'm')), branchRails(SMALL).map(mirror)],
  ['fork, knobs', 1, fork(SMALL, 'm', 'f'), forkRails(SMALL)], ['fork, sockets', 1, mirror(fork(SMALL, 'f', 'm')), forkRails(SMALL).map(mirror)],
];

// points along the outline (for the checks and the place in the drawing)
function flat(v, tol = 0.01) {
  const out = [];
  v.forEach((p, i) => {
    const q = v[(i + 1) % v.length]; out.push([p[0], p[1]]);
    if (!p[2]) return;
    const sweep = 4 * Math.atan(p[2]), dx = q[0] - p[0], dy = q[1] - p[1], k = (1 - p[2] * p[2]) / (4 * p[2]), cx = (p[0] + q[0]) / 2 - dy * k, cy = (p[1] + q[1]) / 2 + dx * k;
    const r = Math.hypot(p[0] - cx, p[1] - cy), a0 = Math.atan2(p[1] - cy, p[0] - cx), n = Math.ceil(Math.abs(sweep) / (2 * Math.acos(1 - tol / r)));
    for (let j = 1; j < n; j++) out.push([cx + r * Math.cos(a0 + sweep * j / n), cy + r * Math.sin(a0 + sweep * j / n)]);
  });
  return out;
}

if (require.main === module) {
  const f = (v) => String(+v.toFixed(6)), L = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  let x = 0, y = 0, high = 0;
  for (const [name, n, v, grooves] of PARTS) {
    const p = flat(v), x0 = Math.min(...p.map((q) => q[0])), y0 = Math.min(...p.map((q) => q[1])), w = Math.max(...p.map((q) => q[0])) - x0, h = Math.max(...p.map((q) => q[1])) - y0;
    if (x && x + w > 620) { x = 0; y += high + 10; high = 0; }
    L.push('999', `${name} (${n}x)`);
    for (const [layer, q] of [['CUT', v], ...grooves.map((g) => ['GROOVES', g])]) {
      L.push('0', 'LWPOLYLINE', '8', layer, '90', String(q.length), '70', '1');
      for (const p of q) { L.push('10', f(p[0] - x0 + x), '20', f(p[1] - y0 + y)); if (p[2]) L.push('42', f(p[2])); }
    }
    x += w + 10; high = Math.max(high, h);
    console.log(name.padEnd(22), n + 'x', w.toFixed(1) + ' x ' + h.toFixed(1) + ' mm');
  }
  L.push('0', 'ENDSEC', '0', 'EOF', '');
  fs.writeFileSync(path.join(__dirname, '../examples/train-tracks.dxf'), L.join('\n'));
}
module.exports = { PARTS, flat };
