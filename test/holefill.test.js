// Filling holes completely (holeStage + top-up of nest-core.js): nothing loose still fits a free hole,
// several parts in one hole, parts in parts in parts, turned parts, blocks that survive split genes,
// spacing inside holes, determinism, and the screening numbers never rejecting a fit.
// Usage: node test/holefill.test.js [--quick] (quick: skip the slow brute-force on the big jobs)
const fs = require('fs');
const path = require('path');
const NestCore = require('../js/nest-core.js');
const CL = require('../lib/clipper.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const quick = process.argv.includes('--quick');
const load = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));
const countsOf = (J) => { const c = new Array(J.types.length).fill(0); for (const i of J.instances) c[i.t]++; return c; };
const mk = (J, over, counts) => NestCore.create({ types: J.types, sheets: J.sheets, cfg: Object.assign({}, J.cfg, over || {}), seeds: [], counts: counts || countsOf(J) });
const ar = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return Math.abs(a) / 2; };
const T = (rings) => ({ rings, area: ar(rings[0]) - rings.slice(1).reduce((s, r) => s + ar(r), 0) });
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const rev = (r) => r.slice().reverse();
const sheet = (w, h) => ({ rings: [sq(0, 0, w, h)], area: w * h });
const SC = NestCore.SCALE;

/* ---------- independent brute force ---------- */
// geometry only through Clipper and core.prepAt (the grown outlines the engine nests with); no NFP, no fitIn.
const tr = (r, x, y) => r.map((q) => ({ X: q.X + x, Y: q.Y + y }));
const cl = (a, b, type) => { const c = new CL.Clipper(), o = new CL.Paths(); c.AddPaths(a, CL.PolyType.ptSubject, true); if (b && b.length) c.AddPaths(b, CL.PolyType.ptClip, true); c.Execute(type, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero); return o; };
const shrink = (paths, d) => { const co = new CL.ClipperOffset(), o = new CL.Paths(); co.AddPaths(paths, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); co.Execute(o, d); return o; };
// is the outline P (outer ring, any orientation) inside the region of the hole ring (up to touching: 1% of its area)?
const inRing = (P, hole) => { const a = Math.abs(CL.Clipper.Area(P)), o = cl([P], [hole], CL.ClipType.ctIntersection); return o.reduce((s, r) => s + Math.abs(CL.Clipper.Area(r)), 0) >= 0.99 * a; };
const bbox = (paths) => { let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18; for (const r of paths) for (const q of r) { x0 = Math.min(x0, q.X); y0 = Math.min(y0, q.Y); x1 = Math.max(x1, q.X); y1 = Math.max(y1, q.Y); } return { x0, y0, x1, y1 }; };
// blocks: [{members: [{t, angle, flip, x, y}]}] (first member = the outer part); loose: [{t}]. Returns the fits found.
function bruteFits(core, blocks, loose, over) {
  const out = [], seen = new Set();
  for (const blk of blocks) {
    const key = JSON.stringify(blk.members);
    if (seen.has(key)) continue;
    seen.add(key);
    const M = blk.members.map((m) => ({ m, rings: core.prepAt(m.t, m.angle, m.flip).rings.map((r) => tr(r, m.x, m.y)) }));
    M.forEach((host, hi) => {
      for (let ri = 1; ri < host.rings.length; ri++) {
        const hole = rev(host.rings[ri]);
        const inner = M.filter((o, oi) => oi !== hi && inRing(o.rings[0], hole)).map((o) => o.rings[0]);
        const free = inner.length ? cl([hole], inner, CL.ClipType.ctDifference) : [hole];
        const fb = bbox(free), fa = free.reduce((s, r) => s + CL.Clipper.Area(r), 0);
        if (fa <= 0) continue;
        for (const t of loose) {
          for (const ori of core.oris[t]) {
            if (ori.edge) continue;
            const P = core.prepAt(t, ori.angle, ori.flip).rings[0], pb = bbox([P]);
            if (pb.x1 - pb.x0 > fb.x1 - fb.x0 + 8 || pb.y1 - pb.y0 > fb.y1 - fb.y0 + 8 || Math.abs(CL.Clipper.Area(P)) > fa + 8e3) continue;
            const cands = [];
            const pv = P.filter((_, i) => i % Math.max(1, Math.floor(P.length / 12)) === 0);
            for (const r of free) { const st = Math.max(1, Math.floor(r.length / 40)); for (let i = 0; i < r.length; i += st) for (const q of pv) cands.push([r[i].X - q.X, r[i].Y - q.Y]); }
            const G = 8;
            for (let i = 0; i <= G; i++) for (let j = 0; j <= G; j++) cands.push([fb.x0 - pb.x0 + (fb.x1 - fb.x0 - (pb.x1 - pb.x0)) * i / G, fb.y0 - pb.y0 + (fb.y1 - fb.y0 - (pb.y1 - pb.y0)) * j / G]);
            let found = null;
            for (const [x, y] of cands) {
              if (pb.x0 + x < fb.x0 - 8 || pb.x1 + x > fb.x1 + 8 || pb.y0 + y < fb.y0 - 8 || pb.y1 + y > fb.y1 + 8) continue;
              const over2 = cl([tr(P, x, y)], free, CL.ClipType.ctDifference);
              if (!over2.length || !shrink(over2, -20).length) { found = [Math.round(x), Math.round(y)]; break; }
            }
            if (found) { out.push({ host: blk.members[hi].t, hole: ri, piece: t, angle: ori.angle, at: found }); break; }
          }
        }
      }
    });
  }
  return out;
}
// the blocks (level-0 sets and untouched hosts) and the loose part types after a plan
function afterPlan(core, plan, counts, types) {
  const S = core.setTypes(), used = counts.map(() => 0), blocks = [];
  for (const g of plan) {
    const ty = S.find((s) => s.t === g.t);
    for (const m of ty.members) used[m.t] += g.k;
    if (!ty.level) for (let i = 0; i < g.k; i++) blocks.push({ members: ty.members });
  }
  const loose = [];
  counts.forEach((n, t) => { if (n - used[t] > 0) { loose.push(t); if (types[t].rings.length > 1) for (let i = 0; i < n - used[t]; i++) blocks.push({ members: [{ t, angle: 0, flip: false, x: 0, y: 0 }] }); } });
  return { blocks, loose, used };
}
const partsIn = (plan, core, types) => { const S = core.setTypes(); let n = 0, a = 0; for (const g of plan) { const ty = S.find((s) => s.t === g.t); if (!ty.level) ty.members.forEach((m, i) => { if (i) { n += g.k; a += g.k * types[m.t].area; } }); } return { n, a }; };

/* ---------- (a) nothing loose fits a free hole: frames, the real rings job, a small synthetic job ---------- */
{
  const small = (() => { // plate with 2 holes, washers, discs, squares: a few things to place in a few holes
    const disc = (cx, cy, r, n) => Array.from({ length: n || 24 }, (_, i) => [cx + r * Math.cos(2 * Math.PI * i / (n || 24)), cy + r * Math.sin(2 * Math.PI * i / (n || 24))]);
    const types = [T([sq(0, 0, 300, 200), rev(sq(20, 20, 140, 180)), rev(sq(160, 20, 280, 180))]), T([sq(0, 0, 70, 70), rev(sq(20, 20, 50, 50))]), T([disc(0, 0, 25)]), T([sq(0, 0, 40, 40)]), T([sq(0, 0, 12, 12)])];
    return { types, sheets: [sheet(1000, 600)], cfg: { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true }, queue: [0], instances: [] };
  })();
  const jobs = [['small synthetic', small, [2, 4, 5, 3, 6]]];
  if (!quick) jobs.push(['frames-tall', load('frames-tall-job.json'), null], ['rings (real job)', load('holes-rings-job.json'), null]);
  for (const [name, J, cnt] of jobs) {
    const counts = cnt || countsOf(J);
    for (const fill of [true, undefined]) {
      const core = NestCore.create({ types: J.types, sheets: J.sheets, cfg: Object.assign({}, J.cfg, { setBudget: 1, fillHoles: fill }), seeds: [], counts });
      const t0 = Date.now();
      const plan = core.setPlan(counts);
      const ms = Date.now() - t0;
      const { blocks, loose, used } = afterPlan(core, plan, counts, J.types);
      const looseN = counts.map((n, t) => n - used[t]);
      // the loose parts that fit the free space of some hole (fillHoles: none; without it only reported, a limit may have been hit)
      const check = fill === true || name === 'small synthetic';
      const fits = check ? bruteFits(core, blocks, loose) : [];
      console.log(name, fill ? '(fillHoles)' : '(default)', ms, 'ms; blocks', blocks.length, '; loose per type', looseN.join(','), '; holesDone', core.stats.holesDone, '; stats.holeFill', JSON.stringify(core.stats.holeFill), '; brute-force fits', check ? fits.length : '-');
      if (fits.length) fail(name, 'a loose part still fits a hole', JSON.stringify(fits[0]));
      if (fill === true && core.stats.holesDone !== true) fail(name, 'fillHoles: stats.holesDone is', core.stats.holesDone);
      if (name === 'rings (real job)' && fill === true) {
        // every ring, frame, plate and wheel sector has something in its main holes; all hosts planned
        for (const t of [0, 1, 2, 3]) if (looseN[t] > 0) fail('rings: host type', t, 'left empty', looseN[t]);
        const main = new Map();
        for (const b of blocks) {
          const host = b.members[0];
          const H = core.prepAt(host.t, host.angle, host.flip).rings.map((r) => tr(r, host.x, host.y));
          for (let ri = 1; ri < H.length; ri++) {
            const bb = bbox([H[ri]]);
            if (host.t === 2 || bb.x1 - bb.x0 < 60 * SC && bb.y1 - bb.y0 < 60 * SC) continue; // the 10 mm holes of the plate and the small slots are no main holes
            const hole = rev(H[ri]);
            const n = b.members.filter((m, i) => i && inRing(tr(core.prepAt(m.t, m.angle, m.flip).rings[0], m.x, m.y), hole)).length;
            if (!n) fail('rings: an empty main hole of type', host.t, 'hole', ri);
            main.set(host.t, (main.get(host.t) || 0) + 1);
          }
        }
        // (the plates are checked as a whole: each holds something in its big hole)
        for (const b of blocks) if (b.members[0].t === 2 && b.members.length < 2) fail('rings: a plate without contents');
        const pi = partsIn(plan, core, J.types);
        console.log('  rings: parts in holes', pi.n, 'area', Math.round(pi.a), 'mm2');
        if (pi.a < 300000) fail('rings: area in holes', Math.round(pi.a), '< 300000 (was 106541 before, 285023 in the layout of the report)');
        if (ms > 15000) fail('rings: fillHoles planning took', ms, 'ms');
      }
      if (name === 'rings (real job)' && fill === undefined && ms > 4000) fail('rings: default planning took', ms, 'ms');
    }
  }
}

/* ---------- (b) several parts in one hole, parts in parts in parts ---------- */
{
  const types = [T([sq(0, 0, 220, 120), rev(sq(10, 10, 210, 110))]), T([sq(0, 0, 90, 90), rev(sq(15, 15, 75, 75))]), T([sq(0, 0, 52, 52), rev(sq(16, 16, 36, 36))]), T([sq(0, 0, 14, 14)])];
  const cfg = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1 };
  const core = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg, seeds: [], counts: [1, 2, 2, 2] });
  const plan = core.setPlan([1, 2, 2, 2]);
  const S = core.setTypes();
  const g = plan.find((p) => S.find((s) => s.t === p.t).members.length > 5);
  const mem = g && S.find((s) => s.t === g.t).members.map((m) => m.t).sort().join('');
  if (!g || mem !== '0112233') fail('b: frame > two washers > rings > squares expected, plan:', JSON.stringify(plan.map((p) => S.find((s) => s.t === p.t).members.map((m) => m.t))));
  else console.log('b: one block of', S.find((s) => s.t === g.t).members.length, 'parts, three levels deep');
}

/* ---------- (c) a bar that fits a hole only diagonally ---------- */
{
  const types = [T([sq(0, 0, 130, 130), rev(sq(15, 15, 115, 115))]), T([sq(0, 0, 115, 10)])];
  const run = (rot, extra) => {
    const cfg = Object.assign({ spacing: 2, margin: 5, rotations: rot, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1, fillHoles: true }, extra);
    const core = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg, seeds: [], counts: [1, 1] });
    const plan = core.setPlan([1, 1]);
    const S = core.setTypes();
    return plan.length ? S.find((s) => s.t === plan[0].t).members : null;
  };
  const m4 = run(4), m1 = run(1);
  if (!m4 || m4.length !== 2) fail('c: the bar is not in the hole with free turning');
  else {
    const a = ((m4[1].angle % 90) + 90) % 90;
    if (Math.abs(a - 45) > 1) fail('c: bar angle', m4[1].angle);
    else console.log('c: bar placed at', m4[1].angle.toFixed(1), 'degrees with rotations 4');
    // the core accepts the angle everywhere: explode as placements, distribute, adopt-style checks go through evaluate
    const core = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg: { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1, fillHoles: true }, seeds: [], counts: [1, 1] });
    const res = core.evaluate([{ id: 0, t: 0, r: 0 }, { id: 1, t: 1, r: 0 }], [0]);
    const pl = res.sheets[0].placements;
    if (res.unplaced.length || pl.length !== 2) fail('c: evaluate lost a part', JSON.stringify(res.unplaced));
    const d = core.distribute(res);
    if (d.sheets[0].placements.length !== 2) fail('c: distribute');
  }
  if (m1) fail('c: rotations 1: the bar was put in the hole');
  // a part with its own rotation count never turns freely
  const t2 = [types[0], Object.assign({}, types[1], { orient: { rotations: 2 } })];
  const core = NestCore.create({ types: t2, sheets: [sheet(1000, 600)], cfg: { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1, fillHoles: true }, seeds: [], counts: [1, 1] });
  if (core.setPlan([1, 1]).length) fail('c: a bar with its own rotation limit was set in the hole');
}

/* ---------- (d) split genes on: filled hosts keep their contents ---------- */
{
  const J = load('frames-tall-job.json');
  const core = mk(J, { fillHoles: true });
  const counts = countsOf(J);
  const plan = core.setPlan(counts);
  const S = core.setTypes();
  let planned = 0;
  for (const g of plan) { const ty = S.find((s) => s.t === g.t); for (const b of ty.blocks.length ? ty.blocks : ty.level ? [] : [{ from: 0, n: ty.members.length }]) planned += g.k * (b.n - 1); }
  const order = J.instances.map((i) => ({ id: i.id, t: i.t, r: 0, s: 1 }));
  const res = core.evaluate(order, J.queue);
  // parts that sit inside a hole of another placed part (true geometry of the grown outlines)
  let inside = 0;
  for (const sh of res.sheets) {
    const P = sh.placements.map((p) => ({ p, rings: core.prepAt(p.t, p.angle, p.flip).rings.map((r) => tr(r, p.xi, p.yi)) }));
    for (const c of P) if (P.some((h) => h !== c && h.rings.slice(1).some((r) => inRing(c.rings[0], rev(r))))) inside++;
  }
  console.log('d: all split genes on: parts in holes in the layout', inside, '; planned in blocks', planned, '; unplaced', res.unplaced.length);
  if (inside < planned) fail('d: with split genes the blocks lost parts', inside, '<', planned);
  if (res.unplaced.length) fail('d: unplaced', res.unplaced.length);
}

// a pair of filled hosts (level 1) broken up by the gene: its filled hosts come out as blocks, not as loose parts
{
  const L = [[0, 0], [120, 0], [120, 40], [40, 40], [40, 120], [0, 120]];
  const types = [T([L, rev(sq(10, 10, 30, 30))]), T([sq(0, 0, 14, 14)])];
  const cfg = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, fillHoles: true };
  const core = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg, seeds: [], counts: [4, 4] });
  const S0 = (core.setPlan([4, 4]), core.setTypes());
  if (!S0.some((s) => s.level === 1 && s.blocks.length === 2)) fail('d2: no pair of filled hosts was made (the test needs one)');
  const res = core.evaluate(Array.from({ length: 8 }, (_, i) => ({ id: i, t: i < 4 ? 0 : 1, r: 0, s: 1 })), [0]);
  const P = res.sheets[0].placements.map((p) => ({ p, rings: core.prepAt(p.t, p.angle, p.flip).rings.map((r) => tr(r, p.xi, p.yi)) }));
  const inH = P.filter((c) => P.some((h) => h !== c && h.rings.slice(1).some((r) => inRing(c.rings[0], rev(r))))).length;
  console.log('d2: pairs broken by the gene:', res.broken, '; squares still in their L holes:', inH, 'of 4');
  if (!res.broken) fail('d2: the split gene broke nothing');
  if (inH !== 4 || res.unplaced.length) fail('d2: filled hosts lost their contents', inH, res.unplaced.length);
}

/* ---------- (e) contents keep the spacing (true outlines) ---------- */
{
  const J = load(quick ? 'frames-tall-job.json' : 'holes-rings-job.json');
  const counts = countsOf(J);
  const core = mk(J, { setBudget: 1, fillHoles: true });
  const plan = core.setPlan(counts);
  const S = core.setTypes();
  const spacing = J.cfg.spacing;
  let worst = Infinity, pairs = 0;
  const trueRings = (m) => {
    const a = m.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return J.types[m.t].rings.map((r) => { const o = r.map((q) => { const x = (m.flip ? -q[0] : q[0]) * SC, y = q[1] * SC; return { X: Math.round(x * c - y * s + m.x), Y: Math.round(x * s + y * c + m.y) }; }); return m.flip ? o.reverse() : o; });
  };
  const seenB = new Set();
  for (const g of plan) {
    const ty = S.find((s) => s.t === g.t);
    if (ty.level || seenB.has(JSON.stringify(ty.members))) continue;
    seenB.add(JSON.stringify(ty.members));
    const R = ty.members.map(trueRings);
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
      pairs++;
      // grow j by (spacing - 40 microns): it must not touch i's material (even-odd: holes are empty)
      const co = new CL.ClipperOffset(2, 5), grown = new CL.Paths();
      co.AddPaths([R[j][0]], CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
      co.Execute(grown, (spacing - 0.04) * SC);
      const A = new CL.Clipper(), o = new CL.Paths();
      A.AddPaths(R[i], CL.PolyType.ptSubject, true); A.AddPaths(grown, CL.PolyType.ptClip, true);
      A.Execute(CL.ClipType.ctIntersection, o, CL.PolyFillType.pftEvenOdd, CL.PolyFillType.pftNonZero);
      // overlapping area of the grown outline and the other part's material: zero when the gap is at least the spacing
      const a = o.reduce((s, r) => s + Math.abs(CL.Clipper.Area(r)), 0);
      worst = Math.min(worst, -a);
      if (a > 200) fail('e: parts', ty.members[i].t, 'and', ty.members[j].t, 'closer than the spacing, overlap', Math.round(a), 'microns2');
    }
  }
  console.log('e: spacing kept in', seenB.size, 'distinct blocks,', pairs, 'pairs');
}

/* ---------- (f) determinism ---------- */
{
  const J = load('frames-tall-job.json');
  const counts = countsOf(J);
  const shape = (c) => JSON.stringify(c.setPlan(counts).map((g) => ({ k: g.k, slots: g.slots, members: c.setTypes().find((s) => s.t === g.t).members })));
  const a = mk(J, { fillHoles: true }), b = mk(J, { fillHoles: true });
  if (shape(a) !== shape(b)) fail('f: two cores made different plans');
  const c = mk(J), d = mk(J);
  if (shape(c) !== shape(d)) fail('f: two cores made different plans (default)');
  console.log('f: identical plans', shape(a).length, 'bytes');
}

/* ---------- (g) screening never rejects what the NFP accepts ---------- */
{
  // seeded generator; random convex-ish pieces and holes; a piece the plan puts in the hole with screening on
  // must also be found with the screening numbers made harmless (area/width/circle all passed: cfg.noScreen)
  let seed = 12345;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let fitted = 0, total = 0;
  for (let k = 0; k < 30; k++) {
    const poly = (n, R, jit) => Array.from({ length: n }, (_, i) => { const r = R * (1 - jit * rnd()), a = 2 * Math.PI * i / n; return [r * Math.cos(a), r * Math.sin(a)]; });
    const hr = 30 + rnd() * 40, pr = 10 + rnd() * 50;
    const hole = poly(5 + Math.floor(rnd() * 5), hr, 0.3), part = poly(3 + Math.floor(rnd() * 6), pr, 0.4);
    const host = [poly(12, hr + 25, 0), rev(hole)];
    const types = [T(host), T([part])];
    const mkc = (noScreen) => NestCore.create({ types, sheets: [sheet(1000, 600)], cfg: { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1, fillHoles: true, noScreen }, seeds: [], counts: [1, 1] });
    const on = mkc(false).setPlan([1, 1]).length, off = mkc(true).setPlan([1, 1]).length;
    total++;
    if (off) fitted++;
    if (off && !on) fail('g: case', k, 'screening rejected a fit the NFP accepts');
  }
  console.log('g: screening on/off agree on', total, 'random cases,', fitted, 'of them fit');
}

/* ---------- (h) holes smaller than the smallest part + 2 x spacing are skipped; the extra plans' work limit ---------- */
{
  // a 20 mm square in a square hole: it fits from 24 mm on (2 mm spacing on both sides), not below
  for (const [hw, want] of [[23.8, 0], [24.3, 1]]) {
    const types = [T([sq(0, 0, hw + 20, hw + 20), rev(sq(10, 10, 10 + hw, 10 + hw))]), T([sq(0, 0, 20, 20)])];
    const core = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg: { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1, fillHoles: true }, seeds: [], counts: [1, 1] });
    core.setPlan([1, 1]);
    const got = core.stats.holeFill ? core.stats.holeFill.parts : 0;
    if (got !== want) fail('h: hole', hw, 'mm, part 20 mm, spacing 2: parts in the hole', got, 'expected', want);
  }
  // no room for the extra plans: the plain plan (topped up to the end) is used, still complete
  if (!quick) {
    const J = load('holes-rings-job.json'), counts = countsOf(J);
    const core = mk(J, { setBudget: 1, fillHoles: true, holeWork: 1 }, counts);
    const t0 = Date.now();
    core.setPlan(counts);
    console.log('h: rings with no work for the extra plans', Date.now() - t0, 'ms; holesDone', core.stats.holesDone, '; dropped', core.stats.holeVariantsDropped, '; stats.holeFill', JSON.stringify(core.stats.holeFill));
    if (core.stats.holesDone !== true) fail('h: plain plan not complete');
    if (!(core.stats.holeFill && core.stats.holeFill.parts >= 100)) fail('h: plain plan put too few parts in holes', JSON.stringify(core.stats.holeFill));
  }
  console.log('h: small holes skipped, work limit kept');
}

/* ---------- (i) identical part types are planned as one; a plan handed to another core is the same plan ---------- */
{
  // a plate with two holes, and the same small square as two types (one file imported twice), one of each
  const types = [T([sq(0, 0, 120, 60), rev(sq(5, 5, 55, 55)), rev(sq(65, 5, 115, 55))]), T([sq(0, 0, 40, 40)]), T([sq(0, 0, 40, 40)])];
  const cfg = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, setBudget: 1, fillHoles: true };
  const counts = [1, 1, 1];
  const a = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg, seeds: [], counts });
  const planA = a.setPlan(counts), trees = a.holeTrees(counts);
  const inHoles = trees ? trees.reduce((n, tr) => n + tr.length - 1, 0) : 0;
  const memberTypes = trees ? trees.flatMap((tr) => tr.slice(1).map((m) => m.t)).sort() : [];
  if (inHoles !== 2 || memberTypes.join() !== '1,2') fail('i: identical squares: in holes', inHoles, 'types', memberTypes.join());
  const b = NestCore.create({ types, sheets: [sheet(1000, 600)], cfg, seeds: [], counts });
  b.setHoleTrees(counts, JSON.parse(JSON.stringify(trees)));
  const planB = b.setPlan(counts);
  const sig = (core, plan) => JSON.stringify(plan.map((g) => [g.k, core.setTypes().find((s) => s.t === g.t).members]));
  if (!b.stats.holeShared) fail('i: the handed plan was not used');
  if (sig(a, planA) !== sig(b, planB)) fail('i: the handed plan differs');
  console.log('i: identical types planned once (in holes', inHoles, '), handed plan used and equal');
}

console.log(bad ? 'FAIL ' + bad : 'OK holefill');
process.exit(bad ? 1 : 0);
