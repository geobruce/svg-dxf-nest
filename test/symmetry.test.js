// Symmetry-aware orientation lists: orientations that give the same shape as an earlier one are
// left out (circles, rectangles, squares, mirror-symmetric parts), the UI count matches the engine,
// grain keeps its choices, and layouts stay valid.
const NestCore = require('../js/nest-core.js');
const GA = require('../js/ga.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const eq = (name, got, want) => { if (got !== want) fail(name, 'got', got, 'want', want); };

function rect(w, h, x = 0, y = 0) { return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; }
function circle(r, cx, cy, n = 48) { const p = []; for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return p; }
function ngon(n, r, rot = 0) { const p = []; for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n + rot; p.push([r * Math.cos(a), r * Math.sin(a)]); } return p; }
function gear(teeth, r1, r2) { const p = []; for (let i = 0; i < teeth; i++) { const a = (2 * Math.PI * i) / teeth, d = Math.PI / teeth; p.push([r1 * Math.cos(a), r1 * Math.sin(a)], [r2 * Math.cos(a + d / 2), r2 * Math.sin(a + d / 2)], [r2 * Math.cos(a + d), r2 * Math.sin(a + d)], [r1 * Math.cos(a + 1.5 * d), r1 * Math.sin(a + 1.5 * d)]); } return p; }
const L = [[0, 0], [70, 0], [70, 15], [15, 15], [15, 40], [0, 40]];            // chiral
const T = [[0, 0], [60, 0], [60, 10], [35, 10], [35, 50], [25, 50], [25, 10], [0, 10]]; // mirror axis, no turn
const zig = [[0, 0], [30, 0], [30, 20], [10, 20], [10, 30], [-20, 30], [-20, 10], [0, 10]]; // Z: 180 degrees only

const all = { flip: true };
const list = (rings, orient, rot, opts) => GA.orientationList(rings, orient, rot, false, opts);
const fmt = (l) => l.map((o) => (o.flip ? 'm' : '') + o.angle).join(' ');

// 1. detection
{
  const s = (r, o) => GA.symmetry(r, o);
  eq('circle k', s([circle(20, 5, 7)]).k, Infinity);
  eq('rect k', s([rect(60, 30)]).k, 2);
  eq('square k', s([rect(30, 30)]).k, 4);
  eq('hexagon k', s([ngon(6, 20)]).k, 6);
  eq('gear k', s([gear(24, 30, 34)]).k, 24);
  eq('L k', s([L]).k, 1); eq('L axis', s([L]).axis, null);
  eq('T k', s([T]).k, 1);
  if (s([T]).axis === null || Math.abs(s([T]).axis - 90) > 0.01) fail('T axis', s([T]).axis);
  eq('Z k', s([zig]).k, 2); eq('Z axis', s([zig]).axis, null);
  // a disc with an off-centre hole: round outside, but the hole matters with parts in holes
  const disc = [circle(30, 0, 0), circle(5, 12, 0).reverse()];
  eq('disc+hole k', s(disc).k, 1);
  eq('disc+hole axis', s(disc).axis, 0);
  eq('disc+hole outline only', s(disc, { holes: false }).k, Infinity);
  // a washer: concentric hole stays round
  eq('washer k', s([circle(30, 0, 0), circle(10, 0, 0).reverse()]).k, Infinity);
  // a D (circle with one flat): many points at one radius, but tiny turns prove nothing
  const D = circle(30, 0, 0, 180).filter((p) => p[0] < 24);
  eq('D k', s([D]).k, 1);
  if (s([D]).axis === null || Math.abs(s([D]).axis) > 0.01) fail('D axis', s([D]).axis);
  // nearly a rectangle: one corner 2 mm off is not symmetric
  eq('bent rect k', s([[[0, 0], [60, 0], [60, 32], [0, 30]]]).k, 1);
}

// 2. orientation lists
{
  eq('circle 4 rot + mirror', list([circle(20, 0, 0)], all, 4).length, 1);
  eq('circle 8 rot', list([circle(20, 0, 0)], null, 8).length, 1);
  // the regular steps (360 / n) first, then the rotation count spread over the turn after which the
  // part looks the same again (GA.rotationPeriod: a rectangle 180, a square 90, a hexagon 60 degrees)
  eq('rect', fmt(list([rect(60, 30)], all, 4)), '0 90 45 135');
  eq('rect 8', fmt(list([rect(60, 30)], all, 8)), '0 45 90 135 22.5 67.5 112.5 157.5');
  eq('square', fmt(list([rect(30, 30)], all, 4)), '0 22.5 45 67.5');
  eq('square 8', fmt(list([rect(30, 30)], all, 8)), '0 45 11.25 22.5 33.75 56.25 67.5 78.75');
  eq('square base genes', GA.baseCount([rect(30, 30)], all, 8, false), 2);
  eq('hexagon 12', list([ngon(6, 20)], null, 12).length, 12);
  eq('hexagon period', GA.rotationPeriod([ngon(6, 20)]), 60);
  eq('L period', GA.rotationPeriod([L]), 360);
  eq('L keeps all', list([L], all, 4).length, 8);
  eq('T: no mirrored copies', fmt(list([T], all, 4)), '0 90 180 270');
  eq('Z: half turn, mirrored too', fmt(list([zig], all, 4)), '0 90 m0 m90 45 135 m45 m135');
  eq('symmetry off', list([rect(60, 30)], all, 4, { symmetry: false }).length, 8);
  // bounding boxes: 180 and mirror never matter, so the steps are spread over a half turn
  eq('bbox L', fmt(list([L], all, 4, { trueShape: false })), '0 90 45 135');
  eq('bbox L 8', fmt(list([L], all, 8, { trueShape: false })), '0 45 90 135 22.5 67.5 112.5 157.5');
  // grain: a rectangle with a grain keeps 0 and 90 (half turns only), mirrored copies only when
  // they keep the grain direction
  eq('rect grain 0', fmt(list([rect(60, 30)], { flip: true, grain: 0 }, 4)), '0 90');
  eq('L grain', list([L], { flip: true, grain: 0 }, 4).length, 8);
  eq('square grain', fmt(list([rect(30, 30)], { flip: true, grain: 0 }, 4)), '0 90');
  eq('circle grain', fmt(list([circle(20, 0, 0)], { flip: true, grain: 0 }, 4)), '0 90');
  // T (axis 90) with grain 30: the mirror would turn the grain, keep the mirrored copies
  eq('T grain 30', list([T], { flip: true, grain: 30 }, 4).length, 8);
  eq('T grain 0', list([T], { flip: true, grain: 0 }, 4).length, 4);
  // UI count == list length
  eq('count', GA.orientationCount(all, 4, [rect(60, 30)], false), 4);
  eq('count without rings', GA.orientationCount(all, 4), 8);
  // each list orientation really differs: rasterise-free check via the key of every other one
  for (const [name, r] of [['L', [L]], ['T', [T]], ['zig', [zig]], ['gear', [gear(10, 30, 34)]]]) {
    const sym = GA.symmetry(r);
    const keys = list(r, all, 8).map((o) => GA.orientationKey(o.angle, o.flip, sym));
    if (new Set(keys).size !== keys.length) fail('duplicate keys', name);
  }
}

// 3. the engine agrees with the UI count; equivalent orientations really are translates
{
  const types = [{ rings: [circle(15, 0, 0)] }, { rings: [rect(60, 30)], orient: { flip: true } }, { rings: [T], orient: { flip: true } }, { rings: [L], orient: { flip: true } }, { rings: [zig], orient: { flip: true } }];
  types.forEach((t) => (t.area = 1000));
  const sheets = [{ rings: [rect(300, 200)], area: 60000, bbW: 300, bbH: 200 }];
  for (const cfg of [{ rotations: 4 }, { rotations: 8, trueShape: false }, { rotations: 4, partInPart: false, edgeAlign: true }]) {
    const c = Object.assign({ spacing: 2, margin: 2, tolerance: 0.3 }, cfg);
    const core = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg: c });
    types.forEach((t, i) => eq('core vs UI ' + JSON.stringify(cfg) + ' type ' + i, core.nOri[i], GA.orientationCount(t.orient || null, c.rotations, t.rings, !!c.edgeAlign, GA.symmetryOpts(c))));
    // every left-out orientation has the same prepared shape as a kept one, up to a translation
    const raw = (t) => GA.orientationList(types[t].rings, types[t].orient || {}, c.rotations, !!c.edgeAlign, { symmetry: false });
    const norm = (p) => { const b = p.bb; return p.rings.map((r) => r.map((q) => [q.X - b.minX, q.Y - b.minY])); };
    const near = (A, B) => {
      if (A.length !== B.length) return false;
      // every vertex of A within 3 units (rounding) of a vertex or edge of B
      for (let i = 0; i < A.length; i++) for (const p of A[i]) {
        let ok = false;
        for (const r of B) { for (let j = 0; j < r.length && !ok; j++) { const a = r[j], b = r[(j + 1) % r.length]; const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy; let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); if (Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) < 60) ok = true; } if (ok) break; }
        if (!ok) return false;
      }
      return true;
    };
    for (let t = 0; t < types.length; t++) for (const o of raw(t)) {
      const P = norm(core.prepAt(t, o.angle, o.flip));
      if (!core.oris[t].some((k) => near(P, norm(core.prepAt(t, k.angle, k.flip))))) fail('left out an orientation with no equivalent', JSON.stringify(cfg), t, o.angle, o.flip);
    }
  }
}

console.log(bad ? 'FAIL ' + bad : 'OK symmetry');
process.exit(bad ? 1 : 0);
