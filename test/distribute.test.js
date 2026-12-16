// Nest the chair example (part in part), then distribute: parts in holes must end up centred,
// with the smallest clearance never getting worse and nothing overlapping.
const fs = require('fs');
const path = require('path');
const Geo = require('../js/geometry.js');
const parseDXF = require('../js/import-dxf.js');
const Shapes = require('../js/shapes.js');
const NestCore = require('../js/nest-core.js');
const CL = require('../lib/clipper.js');

const S = 1000;
const raw = parseDXF(fs.readFileSync(path.join(__dirname, '../examples/demo-chair.dxf'), 'utf8'));
const parts = Shapes.buildParts(raw.contours).parts;
// a few extra small discs so one hole holds several parts
const disc = []; for (let i = 0; i < 40; i++) { const a = (2 * Math.PI * i) / 40; disc.push([20 + 20 * Math.cos(a), 20 + 20 * Math.sin(a)]); }
const types = parts.map((p) => ({ rings: [p.outer].concat(p.holes), area: p.area }));
types.push({ rings: [disc], area: Math.abs(Geo.area(disc)) });
const sheets = [{ rings: [[[0, 0], [1200, 0], [1200, 1000], [0, 1000]]], area: 1.2e6, bbW: 1200, bbH: 1000 }];
const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3, partInPart: true, trueShape: true };
const core = NestCore.create({ types, sheets, cfg });

const order = [{ id: 0, t: 0, r: 0 }, { id: 1, t: 1, r: 0 }, { id: 2, t: 2, r: 0 }];
for (let i = 0; i < 3; i++) order.push({ id: 3 + i, t: 3, r: 0 });
const res = core.evaluate(order, [0]);

const shapeOf = (p) => types[p.t].rings.map((r) => Geo.rotatePts(r, p.angle).map((q) => ({ X: Math.round((q[0] + p.x) * S), Y: Math.round((q[1] + p.y) * S) })));
function overlaps(layout) {
  let bad = 0;
  for (const sh of layout.sheets) {
    const ps = sh.placements;
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const c = new CL.Clipper(); c.AddPaths(shapeOf(ps[i]), 0, true); c.AddPaths(shapeOf(ps[j]), 1, true);
      const o = []; c.Execute(0, o, 0, 0); // intersection, even-odd
      const a = o.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / S / S;
      if (a > 0.01) { bad++; console.log('overlap', ps[i].id, ps[j].id, a.toFixed(3)); }
    }
  }
  return bad;
}
// smallest edge-to-edge distance from each part to every other part (vertex to segment, both ways)
function segDist(p, a, b) {
  const dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy;
  let t = l ? ((p.X - a.X) * dx + (p.Y - a.Y) * dy) / l : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.X - a.X - t * dx, p.Y - a.Y - t * dy);
}
function ringDist(A, B) {
  let m = Infinity;
  for (const [P, Q] of [[A, B], [B, A]]) for (const p of P) for (let i = 0; i < Q.length; i++) m = Math.min(m, segDist(p, Q[i], Q[(i + 1) % Q.length]));
  return m / S;
}
function clearances(layout) {
  const ps = layout.sheets[0].placements;
  return ps.map((p) => {
    let m = Infinity;
    const A = shapeOf(p);
    for (const q of ps) if (q !== p) { const B = shapeOf(q); for (const a of A) for (const b of B) m = Math.min(m, ringDist(a, b)); }
    return { id: p.id, t: p.t, min: m };
  });
}

const before = clearances(res);
const t0 = Date.now();
const dist = core.distribute(res);
const ms = Date.now() - t0;
const after = clearances(dist);
console.log('distribute', ms, 'ms', dist.distributed);
let bad = overlaps(res) + overlaps(dist);
const minB = Math.min(...before.map((c) => c.min)), minA = Math.min(...after.map((c) => c.min));
for (let i = 0; i < before.length; i++) console.log(`part ${before[i].id} (type ${before[i].t}): clearance ${before[i].min.toFixed(2)} -> ${after[i].min.toFixed(2)} mm`);
if (minA < minB - 0.05) { bad++; console.log('smallest clearance got worse', minB, minA); }
if (!(dist.distributed.moved > 0)) { bad++; console.log('nothing moved'); }
console.log(bad ? 'FAIL ' + bad : 'OK distribute');
process.exit(bad ? 1 : 0);
