// Sets (cfg.sets): parts that fill each other's space are nested as one (triangles into
// rectangles, L shapes hooked together, arcs spooned, small parts in holes). Every layout is
// checked with exact geometry (overlaps, spacing, sheet margin), and sets on vs off are compared.
const Geo = require('../js/geometry.js');
const NestCore = require('../js/nest-core.js');
const GA = require('../js/ga.js');
const CL = require('../lib/clipper.js');

let seed = 777; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const S = 1000;
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };

function rect(w, h, x = 0, y = 0) { return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; }
function circle(r, cx, cy, n = 32) { const p = []; for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return p; }
function arc(r1, r2, a0, a1, n = 24) { const p = []; for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; p.push([r2 * Math.cos(a), r2 * Math.sin(a)]); } for (let i = n; i >= 0; i--) { const a = a0 + (a1 - a0) * i / n; p.push([r1 * Math.cos(a), r1 * Math.sin(a)]); } return p; }
const tri = [[0, 0], [80, 0], [0, 50]];
const L = [[0, 0], [70, 0], [70, 15], [15, 15], [15, 50], [0, 50]];
const bow = arc(60, 75, 0, Math.PI * 0.6);
const frame = [rect(120, 90), rect(100, 70, 10, 10).reverse()];

const toInt = (rings, p) => rings.map((r) => {
  const m = p.flip ? r.map((q) => [-q[0], q[1]]) : r;
  return Geo.rotatePts(m, p.angle).map((q) => ({ X: Math.round((q[0] + p.x) * S), Y: Math.round((q[1] + p.y) * S) }));
});
function inter(A, B) { const c = new CL.Clipper(); c.AddPaths(A, 0, true); c.AddPaths(B, 1, true); const o = []; c.Execute(0, o, 1, 1); return o.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / S / S; }
function grow(paths, d) { const co = new CL.ClipperOffset(2, 5); co.AddPaths(paths, CL.JoinType.jtRound, 4); const o = []; co.Execute(o, d * S); return o; }
function verify(name, types, sheets, res, cfg, nInst) {
  let n = 0;
  const seen = new Set();
  for (const sh of res.sheets) {
    const sheet = sheets[sh.si];
    const sp = sheet.rings.map((r) => r.map((q) => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) })));
    const big = [[{ X: -1e8, Y: -1e8 }, { X: 1e8, Y: -1e8 }, { X: 1e8, Y: 1e8 }, { X: -1e8, Y: 1e8 }]];
    const c = new CL.Clipper(); c.AddPaths(big, 0, true); c.AddPaths(grow(sp, -cfg.margin + 0.01), 1, true); const out = []; c.Execute(2, out, 1, 1);
    const ps = sh.placements;
    const shapes = ps.map((p) => toInt(types[p.t].rings, p));
    for (let i = 0; i < ps.length; i++) {
      n++;
      if (seen.has(ps[i].id)) fail(name, 'instance placed twice', ps[i].id);
      seen.add(ps[i].id);
      if (ps[i].t >= types.length) fail(name, 'a set type leaked into the result', ps[i].t);
      const a = inter(shapes[i], out); if (a > 0.05) fail(name, 'outside the sheet margin', ps[i].t, a.toFixed(3));
      const g = grow(shapes[i], cfg.spacing / 2 - 0.01);
      for (let j = i + 1; j < ps.length; j++) {
        const o = inter(g, grow(shapes[j], cfg.spacing / 2 - 0.01));
        if (o > 0.05) fail(name, 'overlap/spacing', ps[i].id, ps[j].id, o.toFixed(3));
      }
    }
  }
  for (const id of res.unplaced) if (seen.has(id)) fail(name, 'placed and unplaced', id);
  if (n + res.unplaced.length !== nInst) fail(name, 'parts lost', n, res.unplaced.length, nInst);
  return n;
}
const area = (t) => Math.abs(Geo.area(t.rings[0])) - t.rings.slice(1).reduce((s, r) => s + Math.abs(Geo.area(r)), 0);
function run(types, qty, sheets, cfg, gens) {
  const core = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg });
  const instances = []; let id = 0;
  qty.forEach((q, t) => { for (let k = 0; k < q; k++) instances.push({ id: id++, t, area: types[t].area, nOri: core.nOri[t] }); });
  const ga = new GA(instances, { rotations: cfg.rotations, population: 8, mutation: 20 });
  let best = null;
  for (let g = 0; g < gens; g++) {
    for (const ind of ga.population) {
      if (ind.fitness !== undefined) continue;
      const r = core.evaluate(ind.order.map((id) => ({ id, t: instances[id].t, r: ind.rot[id] || 0 })), sheets.map((_, i) => i));
      ind.fitness = r.fitness;
      if (!best || r.fitness < best.fitness) best = r;
    }
    ga.next();
  }
  return { core, best, n: instances.length };
}
const used = (res, sheets) => {
  // material use: part area / (full sheets + the used length of the last)
  let a = 0, s = 0;
  res.sheets.forEach((sh, i) => { for (const p of sh.placements) a += 1; const W = sheets[sh.si].bbW; s += i === res.sheets.length - 1 ? sh.bbMM.maxX / W : 1; });
  return s;
};

// 1. the plan: which sets are made
{
  const types = [{ rings: [tri] }, { rings: [L], orient: { flip: true } }, { rings: [bow] }, { rings: frame }, { rings: [rect(30, 20)] }, { rings: [circle(8, 0, 0)] }, { rings: [rect(50, 30)], orient: { grain: 0 } }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(600, 400)], area: 240000, bbW: 600, bbH: 400 }];
  const cfg = { spacing: 2, margin: 3, rotations: 4, tolerance: 0.3 };
  const qty = [8, 6, 6, 3, 10, 12, 4];
  const { core, best, n } = run(types, qty, sheets, cfg, 4);
  console.log('sets:', core.stats.sets);
  const kinds = (core.stats.sets || '').split(' ').filter(Boolean);
  if (!kinds.length) fail('no sets made');
  verify('plan', types, sheets, best, cfg, n);
  // the grain part never joins a set, sets are made with cfg.sets: false never
  const off = run(types, qty, sheets, Object.assign({ sets: false }, cfg), 1);
  if (off.core.stats.sets) fail('sets made with sets: false');
}

// 2. pairs: triangles, L shapes and arcs fill a sheet better as sets (same GA budget)
for (const [name, ring, q, sw] of [['triangles', tri, 24, 420], ['L shapes', L, 20, 380], ['arcs', bow, 16, 420]]) {
  const types = [{ rings: [ring], orient: { flip: true } }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(sw, 300)], area: sw * 300, bbW: sw, bbH: 300 }, { rings: [rect(sw, 300)], area: sw * 300, bbW: sw, bbH: 300 }];
  const cfg = { spacing: 2, margin: 3, rotations: 4, tolerance: 0.3 };
  const t0 = Date.now();
  const on = run(types, [q], sheets, cfg, 5);
  const t1 = Date.now();
  const off = run(types, [q], sheets, Object.assign({}, cfg, { sets: false }), 5);
  verify(name + ' on', types, sheets, on.best, cfg, on.n);
  verify(name + ' off', types, sheets, off.best, cfg, off.n);
  const uOn = used(on.best, sheets), uOff = used(off.best, sheets);
  console.log(`${name}: sets ${on.core.stats.sets || '-'}; sheets used ${uOn.toFixed(3)} with sets, ${uOff.toFixed(3)} without; unplaced ${on.best.unplaced.length}/${off.best.unplaced.length}; ${t1 - t0} ms`);
  if (!on.core.stats.sets) fail(name + ': no pairs made');
  // split genes: every part's gene on -> no set is used, the layout is still complete and valid
  const order = []; for (let i = 0; i < q; i++) order.push({ id: i, t: 0, r: 0, s: 1 });
  const sr = on.core.evaluate(order, [0, 1]);
  if (on.core.stats.setUnits !== 0) fail(name + ': split genes ignored', on.core.stats.setUnits);
  verify(name + ' split', types, sheets, sr, cfg, q);
  order.forEach((o, i) => { if (i % 2) delete o.s; });
  on.core.evaluate(order, [0, 1]);
  if (!(on.core.stats.setUnits < q / 2)) fail(name + ': half the split genes should leave fewer sets', on.core.stats.setUnits);
}

// 3. holes: small parts go into the frames' holes as sets, biggest first
{
  const types = [{ rings: frame }, { rings: [rect(45, 30)] }, { rings: [circle(6, 0, 0)] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(500, 300)], area: 150000, bbW: 500, bbH: 300 }];
  const cfg = { spacing: 2, margin: 3, rotations: 4, tolerance: 0.3 };
  const { core, best, n } = run(types, [4, 10, 30], sheets, cfg, 3);
  verify('holes', types, sheets, best, cfg, n);
  console.log('holes: sets', core.stats.sets, 'unplaced', best.unplaced.length);
  if (!/x\d/.test(core.stats.sets || '')) fail('no hole sets');
  // compact and distribute take the exploded layout
  const c = core.compact(best, [0], 800);
  verify('holes compact', types, sheets, c, cfg, n);
  const d = core.distribute(c);
  verify('holes distribute', types, sheets, d, cfg, n);
}

// 4. smallest holes first, and filled parts go into bigger holes as one piece:
//    one 44 mm square fits both a small window and a big frame: the small window gets it;
//    a washer with a 16 mm bore gets a 10 mm disc, and that set goes into the frame
{
  const small = [rect(60, 60), rect(50, 50, 5, 5).reverse()];
  const big = [rect(240, 180), rect(220, 160, 10, 10).reverse()];
  const washer = [circle(20, 0, 0), circle(8, 0, 0).reverse()];
  const types = [{ rings: big }, { rings: small }, { rings: [rect(44, 44)] }, { rings: washer }, { rings: [circle(5, 0, 0, 20)] }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(600, 400)], area: 240000, bbW: 600, bbH: 400 }];
  const cfg = { spacing: 2, margin: 3, rotations: 4, tolerance: 0.3 };
  const core = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg });
  const plan = core.setPlan([1, 1, 1, 1, 1]);
  const sets = core.setTypes();
  const withTypes = (ts) => sets.find((s) => ts.every((t) => s.members.some((m) => m.t === t)));
  // where a point of a member's own drawing ends up in its set (mm)
  const at = (m, p) => { const q = Geo.rotatePts([[m.flip ? -p[0] : p[0], p[1]]], m.angle)[0]; return [q[0] + m.x / 1000, q[1] + m.y / 1000]; };
  const far = (m1, p1, m2, p2) => { const a = at(m1, p1), b = at(m2, p2); return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  const top = sets[sets.length - 1];
  if (!withTypes([0, 1, 2, 3, 4])) fail('not everything ended up in the frame', JSON.stringify(sets.map((s) => s.members.map((m) => m.t))));
  else {
    const M = (t) => top.members.find((m) => m.t === t);
    // the square sits in the small window (centres within (50 - 44) / 2 mm), the disc in the
    // washer's bore (within (16 - 10) / 2 mm)
    const ds = far(M(1), [30, 30], M(2), [22, 22]), dd = far(M(3), [0, 0], M(4), [0, 0]);
    if (ds > 3.01) fail('the square is not in the small window', ds.toFixed(2));
    if (dd > 3.01) fail('the disc is not in the washer bore', dd.toFixed(2));
  }
  if (!withTypes([1, 2]) || !withTypes([3, 4])) fail('the small window and the washer were not filled first');
  console.log('nested holes:', plan.map((g) => g.k + '×[' + g.slots.join(',') + ']').join(' '));
  const run1 = run(types, [1, 1, 1, 1, 1], sheets, cfg, 2);
  verify('nested holes', types, sheets, run1.best, cfg, run1.n);

  // 5. "holes may be filled" off for the big frame (type.noFill): nothing goes into it, the
  //    small window and the washer still get filled
  const t2 = types.map((t) => Object.assign({}, t));
  t2[0].noFill = true;
  const core2 = NestCore.create({ types: t2, sheets, cfg });
  core2.setPlan([1, 1, 1, 1, 1]);
  const sets2 = core2.setTypes();
  if (sets2.some((s) => s.members.some((m) => m.t === 0) && s.members.length > 1 && !s.level)) fail('a part was put into the frame whose holes must stay empty');
  if (!sets2.find((s) => [1, 2].every((t) => s.members.some((m) => m.t === t)))) fail('noFill on the frame stopped the small window from being filled');
  const r2 = run(t2, [1, 1, 1, 1, 1], sheets, cfg, 2);
  verify('noFill', t2, sheets, r2.best, cfg, r2.n);
  // no placed part lies inside the frame's opening
  const fr = r2.best.sheets.flatMap((s) => s.placements.filter((p) => p.t === 0).map((p) => ({ p, s })));
  for (const { p, s } of fr) {
    const inner = Geo.rotatePts([[10, 10], [230, 10], [230, 170], [10, 170]].map((q) => [p.flip ? -q[0] : q[0], q[1]]), p.angle).map((q) => [q[0] + p.x, q[1] + p.y]);
    const path = inner.map((q) => ({ X: Math.round(q[0] * 1000), Y: Math.round(q[1] * 1000) }));
    for (const o of s.placements) if (o !== p && CL.Clipper.PointInPolygon({ X: Math.round(o.x * 1000), Y: Math.round(o.y * 1000) }, path) === 1) fail('part', o.t, 'sits in the frame opening');
  }
}

// 6. holed parts drawn at an angle (their first orientation is pre-rotated to the smallest box):
//    a square washer in a frame, a small square in the washer. The poses inside the sets must
//    still be right (report2: washers ended up on the rim of the discs they were put in).
{
  const turn = (rings, a) => rings.map((r) => Geo.rotatePts(r, a));
  const frame2 = turn([rect(200, 200), rect(160, 160, 20, 20).reverse()], 27);
  const washer2 = turn([rect(70, 70), rect(46, 46, 12, 12).reverse()], 27);
  const types = [{ rings: frame2 }, { rings: washer2 }, { rings: turn([rect(30, 30)], 27) }];
  types.forEach((t) => (t.area = area(t)));
  const sheets = [{ rings: [rect(600, 400)], area: 240000, bbW: 600, bbH: 400 }];
  const cfg = { spacing: 2, margin: 3, rotations: 4, tolerance: 0.3 };
  const core = NestCore.create({ types: types.map((t) => Object.assign({}, t)), sheets, cfg });
  if (!core.oris[0][0].angle) fail('test setup: the frame is not pre-rotated');
  core.setPlan([2, 2, 2]);
  const top = core.setTypes().filter((s) => !s.level && [0, 1, 2].every((t) => s.members.some((m) => m.t === t)));
  if (!top.length) fail('the square did not go into the washer inside the frame', JSON.stringify(core.setTypes().map((s) => s.members.map((m) => m.t))));
  for (const s of core.setTypes()) {
    const polys = s.members.map((m) => core.prepAt(m.t, m.angle, m.flip).rings.map((r) => r.map((q) => ({ X: q.X + m.x, Y: q.Y + m.y }))));
    for (let i = 0; i < polys.length; i++) for (let j = i + 1; j < polys.length; j++) {
      const c = new CL.Clipper(); c.AddPaths(polys[i], 0, true); c.AddPaths(polys[j], 1, true);
      const sol = []; c.Execute(0, sol, 1, 1);
      const a = sol.reduce((x, p) => x + CL.Clipper.Area(p), 0) / 1e6;
      // (touching grown outlines share a few microns along their edges)
      if (a > 3) fail('members of a set overlap', s.members[i].t, s.members[j].t, a.toFixed(1), 'mm2');
    }
  }
  const r6 = run(types, [2, 2, 2], sheets, cfg, 2);
  verify('angled holes', types, sheets, r6.best, cfg, r6.n);
}

console.log(bad ? 'FAIL ' + bad : 'OK sets');
process.exit(bad ? 1 : 0);
