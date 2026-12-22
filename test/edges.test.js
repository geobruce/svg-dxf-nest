// Edge-aligned orientations (cfg.edgeAlign) and edge matching against placed parts
// (cfg.edgeMatch): angle lists, rotation limits, grain, flush placement, compact / distribute with
// angles outside the list (placement.r = -1), NFPs at arbitrary angles and the bounded caches.
// Every layout is checked with exact geometry (mirror, rotate by any angle, translate).
const Geo = require('../js/geometry.js');
const NestCore = require('../js/nest-core.js');
const GA = require('../js/ga.js');
const CL = require('../lib/clipper.js');

let seed = 777; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const S = 1000;
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const rot = (pts, a) => Geo.rotatePts(pts, a);
const area = (t) => Math.abs(Geo.area(t.rings[0])) - t.rings.slice(1).reduce((s, r) => s + Math.abs(Geo.area(r)), 0);
const mod = (a, m) => ((a % m) + m) % m;
const angDist = (a, b, m) => { const d = mod(a - b, m); return Math.min(d, m - d); };

const toInt = (rings, p) => rings.map((r, i) => {
  const m = p.flip ? r.map((q) => [-q[0], q[1]]) : r;
  const o = Geo.rotatePts(m, p.angle).map((q) => ({ X: Math.round((q[0] + p.x) * S), Y: Math.round((q[1] + p.y) * S) }));
  return CL.Clipper.Orientation(o) === (i === 0) ? o : o.reverse();
});
function inter(A, B) { const c = new CL.Clipper(); c.AddPaths(A, 0, true); c.AddPaths(B, 1, true); const o = []; c.Execute(0, o, 1, 1); return o.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / S / S; }
function grow(paths, d) { const co = new CL.ClipperOffset(2, 5); co.AddPaths(paths, CL.JoinType.jtRound, 4); const o = []; co.Execute(o, d * S); return o; }
function verify(name, types, sheets, res, cfg) {
  let n = 0;
  for (const sh of res.sheets) {
    const sp = sheets[sh.si].rings.map((r) => r.map((q) => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) })));
    const big = [[{ X: -1e8, Y: -1e8 }, { X: 1e8, Y: -1e8 }, { X: 1e8, Y: 1e8 }, { X: -1e8, Y: 1e8 }]];
    const c = new CL.Clipper(); c.AddPaths(big, 0, true); c.AddPaths(grow(sp, -cfg.margin + 0.01), 1, true); const out = []; c.Execute(2, out, 1, 1);
    const ps = sh.placements;
    const shapes = ps.map((p) => toInt(types[p.t].rings, p));
    const gs = shapes.map((s) => grow(s, cfg.spacing / 2 - 0.01));
    for (let i = 0; i < ps.length; i++) {
      n++;
      if (typeof ps[i].flip !== 'boolean' || !isFinite(ps[i].angle)) fail(name, 'placement without angle / flip');
      const a = inter(shapes[i], out); if (a > 0.05) fail(name, 'outside the sheet margin', ps[i].t, a.toFixed(3));
      for (let j = i + 1; j < ps.length; j++) { const o = inter(gs[i], gs[j]); if (o > 0.05) fail(name, 'overlap/spacing', ps[i].id, ps[j].id, o.toFixed(3)); }
    }
  }
  return n;
}
// hull edges of a placed part in sheet coordinates (mm)
function placedHull(ring, p) {
  const m = p.flip ? ring.map((q) => [-q[0], q[1]]) : ring;
  return GA.hull(Geo.rotatePts(m, p.angle).map((q) => [q[0] + p.x, q[1] + p.y]));
}
function runGA(core, instances, queue, gens) {
  const ga = new GA(instances, { rotations: core.cfg.rotations, population: 8, mutation: 20 });
  let best = null;
  for (let g = 0; g < gens; g++) {
    for (const ind of ga.population) {
      if (ind.fitness !== undefined) continue;
      for (const id of ind.order) if (!(ind.rot[id] >= 0 && ind.rot[id] < core.nOri[instances[id].t])) fail('gene out of range');
      const r = core.evaluate(ind.order.map((id) => ({ id, t: instances[id].t, r: ind.rot[id] || 0 })), queue);
      ind.fitness = r.fitness;
      if (!best || r.fitness < best.fitness) best = r;
    }
    ga.next();
  }
  return best;
}
const tri = rot([[0, 0], [120, 0], [0, 90]], 23); // right triangle drawn at 23 degrees
const wedge = [[0, 0], [150, 0], [150, 25]];
const Lshape = rot([[0, 0], [90, 0], [90, 20], [20, 20], [20, 70], [0, 70]], 17);

// 1. angle lists: a triangle on an empty sheet takes an edge-aligned angle
{
  const types = [{ rings: [tri] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(400, 300)], area: 120000, bbW: 400, bbH: 300 }];
  // (preRotate off: this checks the edge-aligned angles against the plain grid)
  const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3, edgeAlign: true, allRotations: true, preRotate: false };
  const core = NestCore.create({ types, sheets, cfg });
  const list = core.oris[0];
  if (core.nOri[0] <= 4) fail('edgeAlign added no angles', core.nOri[0]);
  if (GA.orientationCount(null, 4, types[0].rings, true) !== core.nOri[0]) fail('GA.orientationCount disagrees with the core', core.nOri[0]);
  if (GA.orientationCount(null, 4) !== 4) fail('GA.orientationCount without edgeAlign');
  // the triangle's edges run at 23, 23 + 90 (legs) and the hypotenuse: the legs give 67 + k * 90
  for (const want of [67, 157, 247, 337]) if (!list.some((o) => !o.flip && angDist(o.angle, want, 360) < 0.02)) fail('missing edge-aligned angle', want, JSON.stringify(list.map((o) => o.angle)));
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (list[i].flip === list[j].flip && angDist(list[i].angle, list[j].angle, 360) < 0.25) fail('duplicate angles', list[i].angle, list[j].angle);
  if (list.some((o) => Math.abs(o.angle * 100 - Math.round(o.angle * 100)) > 1e-6)) fail('angles not on 0.01 degrees');
  const res = core.evaluate([{ id: 0, t: 0, r: 0 }], [0]);
  const p = res.sheets[0].placements[0];
  const H = placedHull(tri, p);
  let axis = false;
  for (let i = 0; i < H.length; i++) { const a = H[i], b = H[(i + 1) % H.length]; if (angDist(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI, 0, 90) < 0.02) axis = true; }
  if (!axis) fail('triangle on an empty sheet not edge-aligned', p.angle);
  if (p.r < 4) fail('expected an edge-aligned list orientation, got r', p.r);
  verify('align empty', types, sheets, res, cfg);
  // without edgeAlign it stays on the grid
  const c0 = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg: Object.assign({}, cfg, { edgeAlign: false }) });
  const p0 = c0.evaluate([{ id: 0, t: 0, r: 0 }], [0]).sheets[0].placements[0];
  if (p0.angle % 90) fail('grid angle expected without edgeAlign', p0.angle);
  console.log(`align: ${core.nOri[0]} orientations, triangle placed at ${p.angle} (r ${p.r}), ${p0.angle} without edgeAlign`);
}

// 2. rotations = 1 never gets extra angles (with flip: only the mirrored copy); edge matching
//    never turns it either
{
  const types = [{ rings: [tri], orient: { rotations: 1 } }, { rings: [Lshape], orient: { rotations: 1, flip: true } }, { rings: [wedge] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(500, 300)], area: 150000, bbW: 500, bbH: 300 }];
  const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3, edgeAlign: true, edgeMatch: true };
  const core = NestCore.create({ types, sheets, cfg });
  if (core.nOri[0] !== 1 || core.nOri[1] !== 2) fail('rotations=1 got extra angles', core.nOri[0], core.nOri[1]);
  if (GA.orientationCount(types[0].orient, 4, types[0].rings, true) !== 1 || GA.orientationCount(types[1].orient, 4, types[1].rings, true) !== 2) fail('GA.orientationCount rotations=1');
  if (GA.orientationCount(null, 1, tri, true) !== 1) fail('global rotations=1 got extra angles');
  const instances = []; let id = 0;
  [4, 4, 4].forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  const best = runGA(core, instances, [0, 0], 3);
  for (const sh of best.sheets) for (const p of sh.placements) if (p.t < 2 && p.angle !== 0) fail('rotations=1 part turned', p.t, p.angle, p.r);
  verify('rotations=1', types, sheets, best, cfg);
  console.log(`rotations=1: nOri ${core.nOri.join(',')}, ${best.sheets.reduce((s, x) => s + x.placements.length, 0)} placed`);
}

// 3. grain still restricts the edge-aligned and the edge-matched angles
{
  const types = [{ rings: [tri], orient: { grain: 0, flip: true } }, { rings: [wedge], orient: { grain: 90 } }, { rings: [Lshape] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(500, 400)], area: 200000, bbW: 500, bbH: 400, grain: 90 }];
  const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3, edgeAlign: true, edgeMatch: true };
  const core = NestCore.create({ types, sheets, cfg });
  const par = (p, g) => angDist(p.angle + (p.flip ? -g : g), 90, 180) <= 0.5;
  for (let t = 0; t < 2; t++) for (const o of core.allowedOn(t, 0)) { const x = core.oris[t][o]; if (!par(x, types[t].orient.grain)) fail('allowedOn lets a cross-grain angle through', t, x.angle); }
  if (core.allowedOn(0, 0).length >= core.nOri[0]) fail('grain did not filter the list');
  const instances = []; let id = 0;
  [4, 4, 5].forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  const best = runGA(core, instances, [0, 0], 3);
  let free = 0;
  for (const sh of best.sheets) for (const p of sh.placements) {
    const g = types[p.t].orient && types[p.t].orient.grain;
    if (g !== undefined && g !== null && !par(p, g)) fail('grain broken', p.t, p.angle, p.flip, p.r);
    if (p.t === 2 && p.angle % 90) free++;
  }
  verify('grain', types, sheets, best, cfg);
  console.log(`grain: all grained placements parallel, ${free} ungrained part(s) off the grid`);
}

// 4. edge matching: a wedge goes flush against the slanted edge of a placed triangle
let emLayout = null, emTypes = null, emSheets = null, emCfg = null, emCore = null;
{
  const big = [[0, 0], [200, 0], [0, 150]]; // hypotenuse from (200,0) to (0,150)
  const types = [{ rings: [big], orient: { rotations: 1 } }, { rings: [wedge] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(400, 300)], area: 120000, bbW: 400, bbH: 300 }];
  const cfg = { spacing: 3, margin: 5, rotations: 4, tolerance: 0.3, edgeMatch: true };
  const core = NestCore.create({ types, sheets, cfg });
  const order = [{ id: 0, t: 0, r: 0 }, { id: 1, t: 1, r: 0 }];
  const res = core.evaluate(order, [0]);
  verify('edge match', types, sheets, res, cfg);
  const [A, B] = res.sheets[0].placements;
  if (B.r !== -1 || !(B.angle % 90)) fail('wedge not turned by edge matching', B.angle, B.r);
  // the hypotenuse of A in sheet coords, outside normal
  const a = [200 + A.x, A.y], b = [A.x, 150 + A.y];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, nx = uy, ny = -ux; // CCW: outside on the right
  const H = placedHull(wedge, B);
  let best = null;
  for (let i = 0; i < H.length; i++) {
    const p = H[i], q = H[(i + 1) % H.length];
    const dir = Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
    if (angDist(dir, Math.atan2(uy, ux) * 180 / Math.PI + 180, 360) > 0.1) continue;
    const d1 = (p[0] - a[0]) * nx + (p[1] - a[1]) * ny, d2 = (q[0] - a[0]) * nx + (q[1] - a[1]) * ny;
    const s1 = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy, s2 = (q[0] - a[0]) * ux + (q[1] - a[1]) * uy;
    const ov = Math.min(len, Math.max(s1, s2)) - Math.max(0, Math.min(s1, s2));
    best = { d1, d2, ov, len: Math.hypot(q[0] - p[0], q[1] - p[1]) };
  }
  if (!best) fail('no wedge edge anti-parallel to the hypotenuse', B.angle);
  else {
    if (Math.abs(best.d1 - cfg.spacing) > 0.15 || Math.abs(best.d2 - cfg.spacing) > 0.15) fail('wedge not flush: gap', best.d1.toFixed(3), best.d2.toFixed(3));
    if (best.ov < 0.9 * best.len) fail('wedge edge does not lie along the hypotenuse', best.ov.toFixed(1), best.len.toFixed(1));
    console.log(`edge match: wedge at ${B.angle}° (r ${B.r}), gap ${best.d1.toFixed(3)} / ${best.d2.toFixed(3)} mm (spacing ${cfg.spacing}), contact ${best.ov.toFixed(1)} mm`);
  }
  // without edge matching: grid angles only
  const c0 = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg: Object.assign({}, cfg, { edgeMatch: false }) });
  for (const p of c0.evaluate(order, [0]).sheets[0].placements) if (p.angle % 90) fail('off-grid angle without edgeMatch');
  emCore = core; emTypes = types; emSheets = sheets; emCfg = cfg;
}

// 5. slanted parts with both features: GA, compact and distribute keep working with angles
//    outside the list (r = -1)
{
  const types = [
    { rings: [tri] }, { rings: [rot([[0, 0], [100, 0], [50, 60]], 41)] },
    { rings: [rot([[0, 0], [140, 0], [110, 50], [20, 50]], -17)], orient: { flip: true } },
    { rings: [Lshape] }, { rings: [rot(wedge, 61)] },
    { rings: [rect(100, 100), rect(80, 80, 10, 10).reverse()] }, // frame: small parts go in its hole
  ];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(700, 400)], area: 280000, bbW: 700, bbH: 400 }];
  const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3, edgeAlign: true, edgeMatch: true, sets: false }; // no sets: they may take the slanted parts in (pairs that need no edge match)
  const core = NestCore.create({ types, sheets, cfg });
  const instances = []; let id = 0;
  [5, 5, 4, 4, 5, 2].forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  const t0 = Date.now();
  const best = runGA(core, instances, [0, 0], 3);
  const dyn = best.sheets.reduce((s, sh) => s + sh.placements.filter((p) => p.r === -1).length, 0);
  if (!dyn) fail('no edge-matched placement in the slanted layout');
  for (const sh of best.sheets) for (const p of sh.placements) {
    if (p.r >= 0) { const o = core.oris[p.t][p.r]; if (Math.abs(o.angle - p.angle) > 1e-6 || o.flip !== p.flip) fail('r does not match angle', p.r, p.angle); }
    if (p.flip && !(types[p.t].orient && types[p.t].orient.flip)) fail('mirrored without permission');
  }
  verify('slanted GA', types, sheets, best, cfg);
  const c = core.compact(best, [0, 0], 2000);
  verify('slanted compact', types, sheets, c, cfg);
  const cdyn = c.sheets.reduce((s, sh) => s + sh.placements.filter((p) => p.r === -1).length, 0);
  const d = core.distribute(c);
  verify('slanted distribute', types, sheets, d, cfg);
  for (let s = 0; s < c.sheets.length; s++) c.sheets[s].placements.forEach((p, i) => { const q = d.sheets[s].placements[i]; if (q.angle !== p.angle || q.flip !== p.flip || q.r !== p.r) fail('distribute changed an orientation'); });
  // the edge-match layout of test 4 through compact (keeps r = -1 parts placeable) and distribute
  const c4 = emCore.compact(emCore.evaluate([{ id: 0, t: 0, r: 0 }, { id: 1, t: 1, r: 0 }], [0]), [0], 500);
  verify('edge match compact', emTypes, emSheets, c4, emCfg);
  if (c4.unplaced.length) fail('compact lost a part');
  console.log(`slanted: ${dyn} edge-matched of ${instances.length}, compact ${c.sheets.length} sheet(s) ext ${c.sheets.at(-1).bbMM.maxX.toFixed(1)} (${cdyn} r=-1), distribute moved ${d.distributed.moved}, ${Date.now() - t0} ms`, JSON.stringify({ nfp: core.stats.nfp, em: core.stats.emTried, pruned: core.stats.emPruned }));
}

// 6. distribute with a part at an arbitrary angle inside a hole
{
  const types = [{ rings: [rect(100, 100), rect(80, 80, 10, 10).reverse()] }, { rings: [[[0, 0], [30, 0], [30, 8]]] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(200, 200)], area: 40000, bbW: 200, bbH: 200 }];
  const cfg = { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3 };
  const core = NestCore.create({ types, sheets, cfg });
  const pl = (id, t, r, angle, x, y) => ({ id, t, r, angle, flip: false, x, y, xi: x * S, yi: y * S });
  const layout = { sheets: [{ si: 0, placements: [pl(0, 0, 0, 0, 10, 10), pl(1, 1, -1, 17.35, 32, 26)] }], unplaced: [], unplacedItems: [] };
  verify('hole start', types, sheets, layout, cfg);
  const d = core.distribute(layout);
  const q = d.sheets[0].placements[1];
  if (q.angle !== 17.35 || q.r !== -1) fail('distribute lost the angle');
  if (Math.hypot(q.x - 32, q.y - 26) < 5) fail('part in hole not centred', q.x, q.y);
  verify('hole distribute', types, sheets, d, cfg);
  // an r that does not match the angle: angle / flip win
  const B = core.prepOf({ t: 1, r: 0, angle: 17.35, flip: false });
  if (Math.abs(B.angle - 17.35) > 1e-9) fail('prepOf trusted a stale r');
  console.log(`distribute: wedge at 17.35° moved to ${q.x.toFixed(1)}, ${q.y.toFixed(1)}`);
}

// 7. NFPs at arbitrary angles (rotation-relative and mirror caches) against direct overlap tests,
//    and the bounded cache for shapes outside the lists
{
  const types = [{ rings: [Lshape], orient: { flip: true } }, { rings: [rot([[0, 0], [140, 0], [110, 50], [20, 50]], -17)], orient: { flip: true } }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(500, 500)], area: 250000, bbW: 500, bbH: 500 }];
  const core = NestCore.create({ types, sheets, cfg: { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3 } });
  const segD = (p, a, b) => { const dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy; let t = l ? ((p.X - a.X) * dx + (p.Y - a.Y) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p.X - a.X - t * dx, p.Y - a.Y - t * dy); };
  let cmp = 0;
  for (const [aa, fa, ab, fb] of [[17.35, false, 203.1, true], [133.05, true, 12.4, false], [301.7, true, 77.75, true], [0, false, 44.45, false]]) {
    const A = core.prepAt(0, aa, fa), B = core.prepAt(1, ab, fb);
    const nf = core.nfp(A, B);
    for (let k = 0; k < 40; k++) {
      const v = { X: Math.round(nf.bb.minX + Math.random() * (nf.bb.maxX - nf.bb.minX)), Y: Math.round(nf.bb.minY + Math.random() * (nf.bb.maxY - nf.bb.minY)) };
      let near = false;
      for (const p of nf) for (let i = 0; i < p.length && !near; i++) if (segD(v, p[i], p[(i + 1) % p.length]) < 60) near = true;
      if (near) continue;
      let w = 0; for (const p of nf) if (CL.Clipper.PointInPolygon(v, p) === 1) w += CL.Clipper.Orientation(p) ? 1 : -1;
      const ov = inter(A.rings, B.rings.map((r) => r.map((q) => ({ X: q.X + v.X, Y: q.Y + v.Y }))));
      if ((w > 0) !== (ov > 1e-3)) fail('nfp mismatch at', aa, fa, ab, fb, w > 0, ov.toFixed(4));
      cmp++;
    }
  }
  for (let i = 0; i < 1400; i++) core.prepAt(i % 2, 0.05 * (i + 1) + 0.013, i % 3 === 0);
  if (!core.stats.prepEvict) fail('prepared-shape cache never evicted');
  const again = core.prepAt(0, 17.35, false);
  if (Math.abs(again.angle - 17.35) > 1e-9) fail('prepAt after eviction');
  console.log(`arbitrary-angle NFPs: ${cmp} samples cross-checked, ${core.stats.prepEvict} cache eviction(s)`);
}

// Ordinary rotation pairs used to stay in memory for the entire worker lifetime.
{
  const types = Array.from({ length: 125 }, (_, i) => ({ rings: [rect(30+i,20)], area: (30+i)*20 }));
  const core = NestCore.create({ types, sheets: [], cfg: { rotations: 1, nfpCacheVertices: 350000 } });
  const poses = types.map((_, i) => core.prep(i, 0));
  const first = core.nfp(poses[0], poses[1]);
  for (const a of poses) for (const b of poses) core.nfp(a,b);
  if (!core.stats.nfpEvict) fail('ordinary rotation cache did not evict');
  const again = core.nfp(poses[0], poses[1]);
  if (again === first || JSON.stringify(first) !== JSON.stringify(again)) fail('recompute after ordinary NFP eviction');
}

console.log(bad ? 'FAIL ' + bad : 'OK edges');
process.exit(bad ? 1 : 0);
