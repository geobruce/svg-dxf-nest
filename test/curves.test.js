// Exact curves: kept at import next to the flattened outline, written by the SVG and DXF export
// (mirrored, turned and moved with each placement), and read back to the same shape.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Geo = require('../js/geometry.js');
global.Geo = Geo;
const Curves = require('../js/curves.js');
global.Curves = Curves;
global.DOMParser = require('./fixtures/mini-dom.js').DOMParser;
const parseSVG = require('../js/import-svg.js');
const parseDXF = require('../js/import-dxf.js');
const Shapes = require('../js/shapes.js');
const GC = require('../js/geom-check.js');
require('../js/export.js');
const Exporter = global.Exporter;

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`);

// ---------- curves.js on its own ----------
{
  const circle = { start: [10, 0], segs: [{ k: 'E', c: [0, 0], u: [10, 0], v: [0, 10], t0: 0, dt: 2 * Math.PI, p: [10, 0] }], closed: true };
  // turned, mirrored and moved: still a circle of radius 10
  const m = Geo.M.mul(Geo.M.mul(Geo.M.translate(50, 20), Geo.M.rotate(37)), Geo.M.scale(-1, 1));
  const t = Curves.transform(circle, m);
  const e = Curves.dxfEntities(t);
  assert.strictEqual(e.length, 1); assert.strictEqual(e[0].type, 'CIRCLE');
  near(e[0].r, 10, 1e-9, 'radius'); near(e[0].c[0], 50, 1e-9, 'cx'); near(e[0].c[1], 20, 1e-9, 'cy');
  // a skewed circle becomes an ellipse with the right axes
  const sk = Curves.dxfEntities(Curves.transform(circle, [2, 0, 0, 1, 0, 0]))[0];
  assert.strictEqual(sk.type, 'ELLIPSE'); near(Math.hypot(sk.major[0], sk.major[1]), 20, 1e-9, 'major'); near(sk.ratio, 0.5, 1e-9, 'ratio');
  // arc direction survives a mirror: a quarter arc ccw from 0° to 90°, mirrored in x, runs from 180° back to 90°
  const q = { start: [1, 0], segs: [{ k: 'E', c: [0, 0], u: [1, 0], v: [0, 1], t0: 0, dt: Math.PI / 2, p: [0, 1] }], closed: false };
  const a = Curves.dxfEntities(Curves.transform(q, [-1, 0, 0, 1, 0, 0]))[0];
  assert.strictEqual(a.type, 'ARC'); near(a.a0, 90, 1e-9, 'mirrored arc start'); near(Math.abs(a.a1), 180, 1e-9, 'mirrored arc end');
  // reverse twice = same; SVG of a half circle uses arcs
  const r2 = Curves.reverse(Curves.reverse(q));
  assert.deepStrictEqual(r2.segs[0].p, q.segs[0].p);
  assert.ok(/A/.test(Curves.svgD(circle, String)) && !/L/.test(Curves.svgD(circle, String)), 'circle as SVG arcs');
  // a clamped cubic B-spline with an inner knot splits into two Béziers through the same points
  const N = { k: 'N', deg: 3, knots: [0, 0, 0, 0, 0.4, 1, 1, 1, 1], ctrl: [[0, 0], [1, 2], [3, 3], [4, 1], [6, 0]], w: null, p: [6, 0] };
  const bz = Curves.nurbsToBeziers(N);
  assert.strictEqual(bz.length, 2);
  const at = Curves.nurbsEval(3, N.knots, N.ctrl, null, 0.4);
  near(bz[0].p[0], at[0], 1e-9, 'split point x'); near(bz[0].p[1], at[1], 1e-9, 'split point y');
}

// ---------- round trip of the examples ----------
// every point of each read-back outline lies on the expected (placed, flattened) outlines and the other way round
function hausdorff(A, B) { // polylines (closed ones repeat their first point), one-sided max distance A -> B
  const segs = [];
  for (const pl of B) for (let i = 1; i < pl.length; i++) segs.push([pl[i - 1], pl[i]]);
  const cell = 5, grid = new Map();
  for (const s of segs) {
    const x0 = Math.floor(Math.min(s[0][0], s[1][0]) / cell), x1 = Math.floor(Math.max(s[0][0], s[1][0]) / cell);
    const y0 = Math.floor(Math.min(s[0][1], s[1][1]) / cell), y1 = Math.floor(Math.max(s[0][1], s[1][1]) / cell);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = x + ',' + y; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(s); }
  }
  let worst = 0;
  for (const pl of A) for (const p of pl) {
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
    let best = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const s of grid.get((cx + dx) + ',' + (cy + dy)) || []) best = Math.min(best, Geo.segDist2(p, s[0], s[1]));
    worst = Math.max(worst, Math.sqrt(best));
  }
  return worst;
}
const closedPl = (c) => (c.closed ? c.pts.concat([c.pts[0]]) : c.pts);

const files = ['demo-bracket.dxf', 'demo-chair.dxf', 'meccano.dxf', 'puzzle.dxf', 'tetris test.dxf', 'demo-parts.svg', 'meccano-cross.svg', 'showcase-jigsaw-coasters.svg'];
for (const file of files) {
  const text = fs.readFileSync(path.join(__dirname, '../examples', file), 'utf8');
  const isDXF = /\.dxf$/i.test(file);
  const raw = isDXF ? parseDXF(text, { tolerance: 0.05 }) : parseSVG(text, { tolerance: 0.05, unitlessMM: 25.4 / 96 });
  const parts = Shapes.mergeIdentical(Shapes.buildParts(raw.contours, { joinTolerance: 0.05 }).parts);
  // place every part four times: plain, turned 90°, mirrored, mirrored and turned 33°
  const poses = [[0, false], [90, false], [0, true], [33, true]];
  const placements = [];
  let x = 0;
  parts.forEach((p, t) => {
    const r = Math.hypot(p.w, p.h) + 5;
    poses.forEach(([angle, flip], k) => placements.push({ t, x: x + r, y: r + k * 2 * r, angle, flip }));
    x += 2 * r;
  });
  const H = 8 * Math.max(...parts.map((p) => Math.hypot(p.w, p.h) + 5)) + 10;
  const sheet = { name: 'S', rings: [[[0, 0], [x, 0], [x, H], [0, H]]], w: x, h: H, area: x * H };
  const layout = { sheets: [{ si: 0, placements }], unplaced: [] };
  const lookup = { part: (t) => parts[t], sheet: () => sheet };
  const withCurves = parts.filter((p) => p.curves).length;
  // what the nesting used, placed
  const expected = [];
  for (const pl of placements) {
    const part = parts[pl.t];
    const tf = (pts) => Geo.rotatePts(pl.flip ? pts.map((q) => [-q[0], q[1]]) : pts, pl.angle).map((q) => [q[0] + pl.x, q[1] + pl.y]);
    for (const r of [part.outer].concat(part.holes)) { const z = tf(r); expected.push(z.concat([z[0]])); }
    for (const e of part.extras) { const z = tf(e.pts); expected.push(e.closed ? z.concat([z[0]]) : z); }
  }
  const nRings = expected.length;
  for (const fmt of ['dxf', 'svg']) {
    const out = fmt === 'dxf' ? Exporter.toDXF(layout, lookup, { gap: 0, sheets: false, texts: false }) : Exporter.toSVG(layout, lookup, { gap: 0, sheets: false, texts: false });
    const back = fmt === 'dxf' ? parseDXF(out, { tolerance: 0.01 }) : parseSVG(out, { tolerance: 0.01 });
    // DXF back is y up: the exporter flips with the layout height (here the sheet height)
    const got = back.contours.map((c) => (fmt === 'dxf' ? { pts: c.pts.map((q) => [q[0], q[1] + H]), closed: c.closed } : c));
    const J = Shapes.joinOpen(got, 0.05);
    const pls = J.closed.map((c) => closedPl({ pts: c.pts, closed: true })).concat(J.open.map((c) => c.pts));
    const d1 = hausdorff(pls, expected), d2 = hausdorff(expected, pls);
    // the flattened outline is within 0.05 mm of the curve; read back at 0.01 mm
    assert.ok(d1 < 0.07 && d2 < 0.07, `${file} ${fmt}: read back ${d1.toFixed(4)} / ${d2.toFixed(4)} mm from the nested outlines`);
    assert.strictEqual(pls.length, nRings, `${file} ${fmt}: ${pls.length} outlines read back, ${nRings} written`);
    if (fmt === 'dxf' && withCurves) {
      assert.ok(/\n(CIRCLE|ARC|ELLIPSE|SPLINE)\n/.test(out) || /\n42\n/.test(out), `${file}: curves written as curves`);
    }
    if (fmt === 'svg' && withCurves) assert.ok(/[AC]/.test(out.split('<g id="parts"')[1]), `${file}: SVG arcs / Béziers`);
  }
  // without curves the export is the flattened outline (old behaviour)
  const flat = Exporter.toSVG(layout, lookup, { gap: 0, sheets: false, texts: false, curves: false });
  assert.ok(!/[AC]/.test(flat.split('<g id="parts"')[1].replace(/<\/?g[^>]*>/g, '')), `${file}: curves: false writes polylines`);
  console.log(`  ${file}: ${parts.length} part types, ${withCurves} with curves, round trip OK`);
}

// ---------- DXF entity types read back as the same kind ----------
{
  const dxf = (ents) => {
    const L = ['0', 'SECTION', '2', 'ENTITIES'];
    for (const e of ents) for (const [c, v] of e) L.push(String(c), String(v));
    L.push('0', 'ENDSEC', '0', 'EOF');
    return L.join('\n');
  };
  const src = dxf([
    [[0, 'CIRCLE'], [8, '0'], [10, 20], [20, 20], [40, 15]],
    [[0, 'ELLIPSE'], [8, '0'], [10, 20], [20, 20], [11, 8], [21, 0], [40, 0.5], [41, 0], [42, 2 * Math.PI]],
    [[0, 'LWPOLYLINE'], [8, '0'], [90, 4], [70, 1], [10, 50], [20, 0], [10, 90], [20, 0], [42, 1], [10, 90], [20, 30], [10, 50], [20, 30]],
  ]);
  const raw = parseDXF(src, { tolerance: 0.05 });
  const parts = Shapes.buildParts(raw.contours, {}).parts;
  assert.strictEqual(parts.length, 2);
  const layout = { sheets: [{ si: 0, placements: parts.map((p, t) => ({ t, x: 10 + t * 100, y: 10, angle: 90, flip: t === 1 })) }], unplaced: [] };
  const lookup = { part: (t) => parts[t], sheet: () => ({ rings: [[[0, 0], [300, 0], [300, 200], [0, 200]]], w: 300, h: 200 }) };
  const out = Exporter.toDXF(layout, lookup, { gap: 0 });
  assert.ok(/\nAC1015\n/.test(out), 'R2000');
  const count = (t) => out.split('\n0\n' + t + '\n').length - 1;
  assert.strictEqual(count('CIRCLE'), 1, 'circle stays a circle');
  assert.strictEqual(count('ELLIPSE'), 1, 'ellipse stays an ellipse');
  assert.ok(/\n42\n-?1\n/.test(out), 'half-circle bulge kept on the slot outline');
  // handles are unique
  const hs = [];
  const lines = out.split('\n');
  for (let i = 0; i + 1 < lines.length; i += 2) if (lines[i] === '5' || lines[i] === '105') hs.push(lines[i + 1]);
  assert.strictEqual(new Set(hs).size, hs.length, 'unique handles');
}

// ---------- repairs keep curves where the points stay, drop them where they change ----------
{
  const src = ['0', 'SECTION', '2', 'ENTITIES',
    '0', 'ARC', '8', '0', '10', '0', '20', '0', '40', '10', '50', '0', '51', '180',
    '0', 'LINE', '8', '0', '10', '-10', '20', '0', '11', '10.5', '21', '0', // 0.5 mm gap: needs the join fix
    '0', 'ENDSEC', '0', 'EOF'].join('\n');
  const raw = parseDXF(src, { tolerance: 0.05 });
  assert.ok(raw.contours.find((c) => c.src === 'ARC').curve, 'arc keeps its curve');
  const fixed = GC.repair(raw, [{ kind: 'join', params: { tolerance: 1 } }]);
  const ring = fixed.contours.find((c) => c.closed);
  assert.ok(ring && ring.curve && ring.curve.segs.some((s) => s.k === 'E'), 'joined ring keeps the arc');
  const scaled = GC.repair(raw, [{ kind: 'scale', params: { factor: 2 } }]);
  const sc = scaled.contours.find((c) => c.src === 'ARC').curve.segs[0];
  near(Math.hypot(sc.u[0], sc.u[1]), 20, 1e-9, 'scaled arc radius');
}
console.log('OK curves');
