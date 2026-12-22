// Per-part orientations (rotation limits, mirroring, grain), sheet keepouts, largest-first GA and
// the fit check. Every layout is verified with exact geometry (mirror, rotate, translate the
// original rings), like stress.test.js.
const Geo = require('../js/geometry.js');
const NestCore = require('../js/nest-core.js');
const GA = require('../js/ga.js');
const CL = require('../lib/clipper.js');

let seed = 4242; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const S = 1000;
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };

function rect(w, h, x = 0, y = 0) { return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; }
function circle(r, cx, cy, n = 32) { const p = []; for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return p; }
// asymmetric parts: a mirrored copy is a different shape
const L = [[0, 0], [70, 0], [70, 15], [15, 15], [15, 40], [0, 40]];
const F = [[0, 0], [12, 0], [12, 30], [35, 30], [35, 42], [12, 42], [12, 55], [45, 55], [45, 67], [0, 67]];
const blade = [[0, 0], [60, 0], [60, 8], [20, 25], [0, 25]];
const flag = { rings: [[[0, 0], [80, 0], [80, 50], [0, 50]], [[10, 10], [10, 40], [30, 40], [50, 22], [30, 10]]] }; // asymmetric hole

const toInt = (rings, p) => rings.map((r) => {
  const m = p.flip ? r.map((q) => [-q[0], q[1]]) : r;
  return Geo.rotatePts(m, p.angle).map((q) => ({ X: Math.round((q[0] + p.x) * S), Y: Math.round((q[1] + p.y) * S) }));
});
function inter(A, B) { const c = new CL.Clipper(); c.AddPaths(A, 0, true); c.AddPaths(B, 1, true); const o = []; c.Execute(0, o, 1, 1); return o.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / S / S; }
function grow(paths, d) { const co = new CL.ClipperOffset(2, 5); co.AddPaths(paths, CL.JoinType.jtRound, 4); const o = []; co.Execute(o, d * S); return o; }
function outsideOf(sheetRings, margin) {
  const sp = sheetRings.map((r) => r.map((q) => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) })));
  const big = [[{ X: -1e8, Y: -1e8 }, { X: 1e8, Y: -1e8 }, { X: 1e8, Y: 1e8 }, { X: -1e8, Y: 1e8 }]];
  const c = new CL.Clipper(); c.AddPaths(big, 0, true); c.AddPaths(grow(sp, -margin + 0.01), 1, true); const o = []; c.Execute(2, o, 1, 1); return o;
}
// overlaps, spacing, sheet margin, keepout clearance (spacing/2)
function verify(name, types, sheets, res, cfg) {
  let n = 0;
  for (const sh of res.sheets) {
    const sheet = sheets[sh.si];
    const out = outsideOf(sheet.rings, cfg.margin);
    const kos = (sheet.keepouts || []).map((r) => r.map((q) => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) })));
    const ps = sh.placements;
    const shapes = ps.map((p) => toInt(types[p.t].rings, p));
    for (let i = 0; i < ps.length; i++) {
      n++;
      if (typeof ps[i].flip !== 'boolean') fail(name, 'placement without flip flag');
      const a = inter(shapes[i], out); if (a > 0.05) fail(name, 'outside the sheet margin', ps[i].t, a.toFixed(3));
      const g = grow(shapes[i], cfg.spacing / 2 - 0.01);
      if (kos.length) { const k = inter(g, kos); if (k > 0.01) fail(name, 'closer than spacing/2 to a keepout', ps[i].t, k.toFixed(3)); }
      for (let j = i + 1; j < ps.length; j++) {
        const o = inter(g, grow(shapes[j], cfg.spacing / 2 - 0.01));
        if (o > 0.05) fail(name, 'overlap/spacing', ps[i].id, ps[j].id, o.toFixed(3));
      }
    }
  }
  return n;
}
const area = (t) => Math.abs(Geo.area(t.rings[0])) - t.rings.slice(1).reduce((s, r) => s + Math.abs(Geo.area(r)), 0);
function runGA(core, types, instances, queue, gens, opts) {
  const ga = new GA(instances, Object.assign({ rotations: core.cfg.rotations, population: 8, mutation: 20 }, opts));
  let best = null;
  for (let g = 0; g < gens; g++) {
    for (const ind of ga.population) {
      if (ind.fitness !== undefined) continue;
      if (opts && opts.onInd) opts.onInd(ind);
      const r = core.evaluate(ind.order.map((id) => ({ id, t: instances[id].t, r: ind.rot[id] || 0 })), queue);
      ind.fitness = r.fitness;
      if (!best || r.fitness < best.fitness) best = r;
    }
    ga.next();
  }
  return { best, ga };
}

// 1. rotations = 1 never rotate, flip parts mirror without overlaps (GA + compact + distribute)
{
  const t0 = Date.now();
  const types = [
    { rings: [L], orient: { rotations: 1, flip: false, grain: null } },
    { rings: [F], orient: { rotations: null, flip: true, grain: null } },
    { rings: [blade], orient: { rotations: 2, flip: true } },
    { rings: flag.rings, orient: { flip: true } },
    { rings: [circle(6, 0, 0, 20)] }, // small: goes into the flag's hole
  ];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(300, 200)], area: 60000, bbW: 300, bbH: 200 }];
  const cfg = { spacing: 2, margin: 3, rotations: 4, tolerance: 0.3, partInPart: true, trueShape: true };
  const core = NestCore.create({ types, sheets, cfg });
  const want = [1, 8, 4, 8, 1]; // the circle: one orientation (turning it changes nothing)
  types.forEach((t, i) => { if (core.nOri[i] !== want[i]) fail('nOri', i, core.nOri[i], want[i]); if (GA.orientationCount(t.orient, 4, t.rings, false, GA.symmetryOpts(cfg)) !== want[i]) fail('GA.orientationCount', i); });
  const instances = []; let id = 0;
  [4, 6, 6, 3, 6].forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  const { best } = runGA(core, types, instances, [0, 0, 0], 6);
  const flips = best.sheets.reduce((s, sh) => s + sh.placements.filter((p) => p.flip).length, 0);
  for (const sh of best.sheets) for (const p of sh.placements) {
    if (p.t === 0 && (p.angle !== 0 || p.flip)) fail('rotations=1 part rotated', p.angle, p.flip);
    if (p.t === 2 && p.angle !== 0 && p.angle !== 180) fail('rotations=2 part at', p.angle);
    if (p.flip && !types[p.t].orient) fail('part without flip permission mirrored');
  }
  const n = verify('flip', types, sheets, best, cfg);
  // A valid GA winner can be unmirrored. Exercise a requested mirror directly
  // on the same full job, including the subsequent layout operations.
  const direct = NestCore.create({types,sheets,cfg:{...cfg,sets:false,snug:false}});
  const mirror = direct.oris[1].findIndex(o => o.flip);
  const forced = direct.evaluate(instances.map(({id,t}) => ({ id,t,r:t===1 ? mirror : 0 })), [0,0,0]);
  if (mirror<0 || forced.unplaced.length || !forced.sheets.some(s=>s.placements.some(p=>p.t===1 && p.flip)))
    fail('requested mirror was not placed');
  verify('requested mirror', types, sheets, forced, cfg);
  verify('requested mirror compact', types, sheets, direct.compact(forced,[0,0,0],500), cfg);
  verify('requested mirror distribute', types, sheets, direct.distribute(forced), cfg);
  const c = core.compact(best, [0, 0, 0], 1500);
  verify('flip compact', types, sheets, c, cfg);
  for (const sh of c.sheets) for (const p of sh.placements) if (p.t === 0 && (p.angle !== 0 || p.flip)) fail('compact rotated a rotations=1 part');
  const d = core.distribute(c);
  verify('flip distribute', types, sheets, d, cfg);
  // the mirror / rotation-relative NFP caches: sample translations and compare "inside the NFP"
  // with a direct overlap test of the two prepared shapes
  let cmp = 0;
  const segD = (p, a, b) => { const dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy; let t = l ? ((p.X - a.X) * dx + (p.Y - a.Y) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p.X - a.X - t * dx, p.Y - a.Y - t * dy); };
  for (const [ta, tb] of [[1, 3], [3, 1], [2, 1], [3, 3]]) for (let oa = 0; oa < core.nOri[ta]; oa++) for (let ob = 0; ob < core.nOri[tb]; ob++) {
    const A = core.prep(ta, oa), B = core.prep(tb, ob);
    const nf = core.nfp(A, B);
    const bb = nf.bb;
    for (let k = 0; k < 12; k++) {
      const v = { X: Math.round(bb.minX + Math.random() * (bb.maxX - bb.minX)), Y: Math.round(bb.minY + Math.random() * (bb.maxY - bb.minY)) };
      let near = false;
      for (const p of nf) for (let i = 0; i < p.length && !near; i++) if (segD(v, p[i], p[(i + 1) % p.length]) < 60) near = true;
      if (near) continue;
      let w = 0; for (const p of nf) if (CL.Clipper.PointInPolygon(v, p) === 1) w += CL.Clipper.Orientation(p) ? 1 : -1;
      const Bt = B.rings.map((r) => r.map((q) => ({ X: q.X + v.X, Y: q.Y + v.Y })));
      const c1 = new CL.Clipper(); c1.AddPaths(A.rings, 0, true); c1.AddPaths(Bt, 1, true); const o = []; c1.Execute(0, o, 1, 1);
      const ov = o.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / S / S;
      if ((w > 0) !== (ov > 1e-3)) fail('nfp cache mismatch', ta, oa, tb, ob, 'inside', w > 0, 'overlap', ov.toFixed(4));
      cmp++;
    }
  }
  console.log(`flip/rotations: ${n} parts, ${flips} mirrored, ${best.sheets.length} sheet(s), ${best.unplaced.length} unplaced, ${cmp} NFPs cross-checked, compact ${c.sheets.length} sheet(s), ${Date.now() - t0} ms`, core.stats);
}

// 2. grain: the rotated (and mirrored) part grain must be parallel to the sheet grain
{
  const t0 = Date.now();
  const types = [
    { rings: [L], orient: { flip: true, grain: 0 } },
    { rings: [F], orient: { rotations: 12, flip: true, grain: 30 } },
    { rings: [blade], orient: { grain: 45 } },   // never aligns with 90 at 4 rotations
    { rings: [rect(30, 20)] },                   // no grain: anything goes
  ];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [
    { rings: [rect(250, 250)], area: 62500, bbW: 250, bbH: 250, grain: 90 },
  ];
  const cfg = { spacing: 2, margin: 2, rotations: 4, tolerance: 0.3, allRotations: true };
  const core = NestCore.create({ types, sheets, cfg });
  const instances = []; let id = 0;
  [5, 5, 2, 4].forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  const { best } = runGA(core, types, instances, [0, 0], 4);
  const par = (p, g) => { const d = ((((p.angle + (p.flip ? -g : g) - 90) % 180) + 180) % 180); return Math.min(d, 180 - d) < 0.5; };
  const seen = new Set();
  for (const sh of best.sheets) for (const p of sh.placements) {
    const g = types[p.t].orient && types[p.t].orient.grain;
    if (p.t === 2) fail('grain 45 part placed on a grain 90 sheet');
    if (g !== undefined && g !== null && !par(p, g)) fail('grain not aligned', p.t, p.angle, p.flip);
    seen.add(p.t + ':' + p.angle + ':' + p.flip);
  }
  const allowed = core.allowedOn(1, 0).map((o) => core.oris[1][o]);
  const exp = JSON.stringify([[60, false], [240, false], [120, true], [300, true]]);
  if (JSON.stringify(allowed.map((o) => [Math.round(o.angle), o.flip])) !== exp) fail('grain 30 allowed orientations', JSON.stringify(allowed));
  if (best.unplaced.filter((u) => instances[u].t !== 2).length) fail('grain parts left unplaced');
  verify('grain', types, sheets, best, cfg);
  const ch = core.check();
  if (ch.fits[2] || !/grain/i.test(ch.why[2])) fail('check: grain part', ch.fits[2], ch.why[2]);
  console.log(`grain: ${[...seen].sort().join(' ')}, ${Date.now() - t0} ms`);
}

// 3. keepouts: parts stay spacing/2 away, the sheet no longer takes the rectangle fast path, a
//    frame can surround a keepout with its hole
{
  const t0 = Date.now();
  const types = [
    { rings: [L] }, { rings: [F], orient: { flip: true } }, { rings: [circle(10, 0, 0, 24)] }, { rings: [rect(25, 12)] },
  ];
  types.forEach((t) => (t.area = area(t)));
  const keepouts = [circle(8, 15, 15), circle(8, 285, 15), circle(8, 15, 185), circle(8, 285, 185), circle(12, 150, 100), rect(60, 10, 120, 0)];
  const sheets = [{ rings: [rect(300, 200)], area: 60000, bbW: 300, bbH: 200, keepouts }];
  for (const sp of [0, 4]) {
    const cfg = { spacing: sp, margin: 2, rotations: 4, tolerance: 0.3 };
    // fresh type objects: the core caches the grown outline on them (it depends on the spacing)
    const core = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg });
    if (core.prepSheet(0).isRect) fail('sheet with keepouts took the rectangle fast path');
    const instances = []; let id = 0;
    [6, 6, 10, 12].forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
    const { best } = runGA(core, types, instances, [0, 0, 0], 3);
    const n = verify('keepouts sp=' + sp, types, sheets, best, cfg);
    const c = core.compact(best, [0, 0, 0], 1000);
    verify('keepouts compact sp=' + sp, types, sheets, c, cfg);
    console.log(`keepouts spacing ${sp}: ${n} parts on ${best.sheets.length} sheet(s), ${best.unplaced.length} unplaced, ${Date.now() - t0} ms`);
  }
  // frame around a keepout: only fits with the keepout inside its hole
  const ftypes = [{ rings: [rect(110, 110), rect(80, 80, 15, 15).reverse()] }];
  ftypes[0].area = area(ftypes[0]);
  const fsheets = [{ rings: [rect(116, 116)], area: 116 * 116, bbW: 116, bbH: 116, keepouts: [circle(5, 58, 58)] }];
  const fcfg = { spacing: 2, margin: 2, rotations: 4, tolerance: 0.3 };
  const fc = NestCore.create({ types: ftypes, sheets: fsheets, cfg: fcfg });
  const fr = fc.evaluate([{ id: 0, t: 0, r: 0 }], [0]);
  if (fr.unplaced.length) fail('frame around a keepout not placed');
  if (!fc.check().fits[0]) fail('check: frame around a keepout should fit');
  verify('frame keepout', ftypes, fsheets, fr, fcfg);
  // the same frame with the keepout on its rim can't go anywhere
  const fs2 = [{ rings: [rect(116, 116)], area: 116 * 116, bbW: 116, bbH: 116, keepouts: [circle(5, 8, 58)] }];
  const fc2 = NestCore.create({ types: ftypes, sheets: fs2, cfg: fcfg });
  const ch2 = fc2.check();
  if (ch2.fits[0] || !fc2.evaluate([{ id: 0, t: 0, r: 0 }], [0]).unplaced.length) fail('frame over a keepout should not fit');
  console.log('keepout check:', ch2.why[0]);
}

// 4. largest first: the GA keeps the order sorted by area and only evolves the orientations
{
  const types = [{ rings: [rect(60, 40)] }, { rings: [L], orient: { flip: true } }, { rings: [rect(20, 20)] }, { rings: [blade] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(200, 150)], area: 30000, bbW: 200, bbH: 150 }];
  const cfg = { spacing: 1, margin: 1, rotations: 4, tolerance: 0.3, largestFirst: true };
  const core = NestCore.create({ types, sheets, cfg });
  const instances = []; let id = 0;
  // ids deliberately not in size order
  [[2, 5], [0, 3], [3, 4], [1, 4]].forEach(([t, q]) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  let checked = 0, rotSeen = new Set();
  const onInd = (ind) => {
    checked++;
    for (let k = 0; k + 1 < ind.order.length; k++) if (instances[ind.order[k]].area < instances[ind.order[k + 1]].area - 1e-9) { fail('largest-first order broken', ind.order.join(',')); break; }
    for (const id of ind.order) { const g = ind.rot[id]; if (!(g >= 0 && g < core.nOri[instances[id].t])) fail('gene out of range', id, g); rotSeen.add(g); }
  };
  const { ga, best } = runGA(core, types, instances, [0, 0], 25, { largestFirst: true, restartAfter: 3, onInd });
  if (ga.restarts < 1) fail('expected a stagnation restart');
  verify('largest first', types, sheets, best, cfg);
  // GA without nOri falls back to opts.rotations
  const g2 = new GA(instances.map((i) => ({ id: i.id, t: i.t, area: i.area })), { rotations: 3, population: 6 });
  for (let k = 0; k < 50; k++) for (const g of Object.values(g2.random().rot)) if (g < 0 || g > 2) fail('gene beyond rotations', g);
  const g3 = new GA([{ id: 0, t: 0, area: 5, nOri: 1 }, { id: 1, t: 1, area: 3, nOri: 1 }], { rotations: 4, population: 4, largestFirst: true });
  if (!g3.trivial) fail('a fixed order with single orientations should be trivial');
  console.log(`largest first: ${checked} individuals checked, genes seen ${[...rotSeen].sort().join(',')}, ${ga.restarts} restart(s), fitness ${best.fitness.toFixed(0)}`);
}

// 5. check(): an oversize part is flagged, others fit; rotation limits count
{
  const types = [{ rings: [rect(50, 50)] }, { rings: [rect(400, 50)] }, { rings: [rect(180, 40)], orient: { rotations: 1 } }, { rings: [rect(180, 40)] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(200, 150)], area: 30000, bbW: 200, bbH: 150 }, { rings: [rect(100, 195)], area: 19500, bbW: 100, bbH: 195 }];
  const core = NestCore.create({ types, sheets, cfg: { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3 } });
  const r = core.check();
  const exp = [true, false, true, true];
  if (JSON.stringify(r.fits) !== JSON.stringify(exp)) fail('check fits', JSON.stringify(r.fits));
  if (!/too big/i.test(r.why[1])) fail('check why', r.why[1]);
  if (r.why[0] !== '') fail('why for a fitting part should be empty');
  // only the 2nd sheet: the unrotatable 180 x 40 part doesn't fit, the rotatable one does
  const core2 = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets: [sheets[1]], cfg: { spacing: 2, margin: 5, rotations: 4, tolerance: 0.3 } });
  const r2 = core2.check();
  if (r2.fits[2] || !r2.fits[3]) fail('check with rotation limits', JSON.stringify(r2.fits));
  console.log('check:', JSON.stringify(r.fits), '|', r.why[1], '|', r2.why[2]);
}

console.log(bad ? 'FAIL ' + bad : 'OK orient');
process.exit(bad ? 1 : 0);
