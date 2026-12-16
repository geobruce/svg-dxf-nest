// Pattern candidates (core.patterns, evaluate(..., pat), the GA's pat gene):
// 1) 12 copies of a 50 x 30 rectangle on a 200 x 100 sheet: a rectangular lattice with the exact
//    pitch is found and evaluate(pat) puts all 12 parts on it;
// 2) patterns() is deterministic (two cores, same candidates) and cached;
// 3) the circle job (test/fixtures/pattern-circle-job.json): the circle + star lattice is found, and
//    the layout of evaluate(pat) has no overlaps (true outlines: grown outlines shrunk by 90% of the
//    spacing halo, pairwise Clipper intersection) and every part inside the sheet;
// 4) cfg.patterns false (or no type with 4 copies, or no true shape) gives no candidates;
// 5) the GA: one individual per pattern right after the reference, pat survives clone / promote.
const fs = require('fs');
const path = require('path');
const CL = require('../lib/clipper.js');
const NestCore = require('../js/nest-core.js');
const GA = require('../js/ga.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const tr = (r, x, y) => r.map((p) => ({ X: p.X + x, Y: p.Y + y }));
function clipArea(A, B, op) {
  const c = new CL.Clipper(); c.AddPaths(A, 0, true); c.AddPaths(B, 1, true);
  const o = new CL.Paths(); c.Execute(op, o, CL.PolyFillType.pftEvenOdd, CL.PolyFillType.pftEvenOdd);
  return Math.abs(o.reduce((s, p) => s + CL.Clipper.Area(p), 0));
}
function shrink(P, d) {
  const co = new CL.ClipperOffset(); co.AddPaths(P, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
  const o = new CL.Paths(); co.Execute(o, -d); return o;
}
// overlaps among the placements of a result, and parts outside the sheet (mm2)
function overlaps(core, res, spacing) {
  const halo = (spacing / 2) * 1000 * 0.9;
  let worst = 0, outside = 0;
  for (const s of res.sheets) {
    const S = core.prepSheet(s.si);
    const P = s.placements.map((p) => { const B = core.prepOf(p); return { R: B.rings.map((r) => tr(r, p.xi, p.yi)), bb: { minX: B.bb.minX + p.xi, maxX: B.bb.maxX + p.xi, minY: B.bb.minY + p.yi, maxY: B.bb.maxY + p.yi } }; });
    for (let i = 0; i < P.length; i++) {
      for (let j = i + 1; j < P.length; j++) {
        const a = P[i].bb, b = P[j].bb;
        if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY) continue;
        const ov = clipArea(shrink(P[i].R, halo), shrink(P[j].R, halo), CL.ClipType.ctIntersection) / 1e6;
        if (ov > worst) worst = ov;
      }
      const out = clipArea([P[i].R[0]], S.rings, CL.ClipType.ctDifference) / 1e6;
      if (out > outside) outside = out;
    }
  }
  return { worst, outside };
}
// true gaps (the true outlines of the job's types at the placements' poses, not the engine's grown ones): pairs of
// parts closer than spacing - slack, parts closer than margin - slack to the sheet edge (Clipper offsets, round joins)
function trueGaps(J, res, slack) {
  const sl = (slack === undefined ? 0.02 : slack) * 1000, OV = 100; // microns, square microns
  const grow = (P, d) => { if (d <= 0) return P; const co = new CL.ClipperOffset(2, 2); co.AddPaths(P, CL.JoinType.jtRound, CL.EndType.etClosedPolygon); const o = new CL.Paths(); co.Execute(o, d); return o; };
  const ring = (r, x, y, a, f) => { const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180); return r.map((q) => { const u = (f ? -q[0] : q[0]) * 1000, v = q[1] * 1000; return { X: Math.round(u * c - v * s + x), Y: Math.round(u * s + v * c + y) }; }); };
  let pairs = 0, edge = 0;
  for (const sh of res.sheets) {
    const S = J.sheets[sh.si].rings.map((r) => ring(r, 0, 0, 0, false));
    // outer ring positive, holes negative (the offset direction follows the orientation)
    const P = sh.placements.map((p) => { const R = J.types[p.t].rings.map((r, i) => { const q = ring(r, p.xi, p.yi, p.angle, p.flip); return CL.Clipper.Orientation(q) === (i === 0) ? q : q.reverse(); }); return { R, G: grow(R, (J.cfg.spacing / 2) * 1000 - sl) }; });
    for (let i = 0; i < P.length; i++) {
      if (clipArea(grow(P[i].R, J.cfg.margin * 1000 - sl), S, CL.ClipType.ctDifference) > OV) edge++;
      for (let j = i + 1; j < P.length; j++) if (clipArea(P[i].G, P[j].G, CL.ClipType.ctIntersection) > OV) pairs++;
    }
  }
  return { pairs, edge };
}

// ---------- 1. a lattice of rectangles ----------
{
  const types = [{ rings: [[[0, 0], [50, 0], [50, 30], [0, 30]]], area: 1500 }];
  const sheets = [{ rings: [[[0, 0], [200, 0], [200, 100], [0, 100]]], area: 20000, bbW: 200, bbH: 100 }];
  const cfg = { spacing: 0, margin: 0, rotations: 4, tolerance: 0.3, partInPart: true, trueShape: true, snug: true, sets: true, placement: 'gravity' };
  const core = NestCore.create({ types, sheets, cfg, seeds: [], counts: [12] });
  const P = core.patterns();
  if (core.stats.patternErr) fail('patterns() threw', core.stats.patternErr);
  if (!P.length) fail('no pattern for 12 rectangles');
  else {
    const p = P[0];
    const xs = [...new Set(p.place.map((q) => q.x))].sort((a, b) => a - b), ys = [...new Set(p.place.map((q) => q.y))].sort((a, b) => a - b);
    const dx = xs.slice(1).map((v, i) => v - xs[i]), dy = ys.slice(1).map((v, i) => v - ys[i]);
    // a rectangular pitch: the cell is 50 x 30 (or 30 x 50 turned), every step is that (within the 4 micron NFP tolerance)
    const w = p.info.v1[0] || p.info.v1[1], h = p.info.v2[1] || p.info.v2[0];
    if (!p.info.rect) fail('lattice is not rectangular', JSON.stringify(p.info.v1), JSON.stringify(p.info.v2));
    if (!((near(Math.abs(w), 50, 0.02) && near(Math.abs(h), 30, 0.02)) || (near(Math.abs(w), 30, 0.02) && near(Math.abs(h), 50, 0.02)))) fail('pitch', w, h, 'expected 50 x 30');
    if (!dx.every((d) => near(d / 1000, Math.abs(w), 0.02) || near(d / 1000, Math.abs(h), 0.02))) fail('x steps', dx);
    if (!dy.every((d) => near(d / 1000, Math.abs(w), 0.02) || near(d / 1000, Math.abs(h), 0.02))) fail('y steps', dy);
    if (p.density < 0.95) fail('density', p.density);
    if (p.place.length !== 12) fail('pattern should hold all 12 rectangles, has', p.place.length);
    const order = Array.from({ length: 12 }, (_, i) => ({ id: i, t: 0, r: 0 }));
    const res = core.evaluate(order, [0], null, false, 0);
    if (res.unplaced.length || res.sheets.length !== 1) fail('evaluate(pat) left', res.unplaced.length, 'parts on', res.sheets.length, 'sheets');
    if (core.stats.patPlaced !== 12) fail('pattern placed', core.stats.patPlaced);
    // 8 copies only: entries without a copy are skipped
    const res8 = core.evaluate(order.slice(0, 8), [0], null, false, 0);
    if (res8.unplaced.length || core.stats.patPlaced !== 8) fail('8 copies: placed', core.stats.patPlaced, 'unplaced', res8.unplaced.length);
    // a pat index that does not exist: plain nesting
    const resX = core.evaluate(order, [0], null, false, 7), resP = core.evaluate(order, [0]);
    if (resX.fitness !== resP.fitness) fail('unknown pat index should nest normally');
    // (plain greedy nesting loses a part here: the pattern is what places all 12)
    if (!(res.fitness < resP.fitness)) fail('the pattern should beat plain nesting for 12 rectangles', res.fitness, resP.fitness);
  }
  // 2. deterministic and cached
  const core2 = NestCore.create({ types, sheets, cfg, seeds: [], counts: [12] });
  if (JSON.stringify(core2.patterns()) !== JSON.stringify(P)) fail('patterns() differs between two cores');
  if (core.patterns() !== P) fail('patterns() is not cached');
  // candidates handed over (the app's workers use the first worker's list): used as they are, not searched again
  const given = [{ name: 'given', density: 1, place: [{ t: 0, angle: 0, flip: false, x: 0, y: 0 }], info: {} }];
  const core3 = NestCore.create({ types, sheets, cfg, seeds: [], counts: [12], patterns: { si: 0, list: given } });
  if (core3.patterns() !== given) fail('data.patterns should be the candidates of sheet 0');
  core3.setPatterns(0, P);
  if (core3.patterns() !== P) fail('setPatterns should replace the candidates');
  // 4. off
  const off = NestCore.create({ types, sheets, cfg: Object.assign({}, cfg, { patterns: false }), seeds: [], counts: [12] });
  if (off.patterns().length !== 0) fail('patterns() should be empty with cfg.patterns false');
  const few = NestCore.create({ types, sheets, cfg, seeds: [], counts: [3] });
  if (few.patterns().some((q) => /lattice/.test(q.name))) fail('3 copies: no lattice expected'); // (the exact grid finder may still answer)
  const noShape = NestCore.create({ types, sheets, cfg: Object.assign({}, cfg, { trueShape: false }), seeds: [], counts: [12] });
  if (noShape.patterns().length !== 0) fail('no pattern expected without true shape');
  // pat wins over seed: the drawn layout is never used
  const seeds = [{ members: Array.from({ length: 12 }, (_, i) => ({ id: i, t: 0, x: (i % 4) * 60, y: Math.floor(i / 4) * 40, a: 0 })) }];
  const cs = NestCore.create({ types, sheets, cfg, seeds, counts: [12] });
  cs.evaluate(Array.from({ length: 12 }, (_, i) => ({ id: i, t: 0, r: 0 })), [0], null, true, 0);
  if (cs.stats.seeded) fail('seed was used although pat was given');
}

// ---------- 3. the circle job (circles, stars, half stars) ----------
const FIX = path.join(__dirname, 'fixtures/pattern-circle-job.json');
if (fs.existsSync(FIX)) {
  const J = JSON.parse(fs.readFileSync(FIX, 'utf8'));
  const counts = new Array(J.types.length).fill(0);
  for (const i of J.instances) counts[i.t]++;
  const core = NestCore.create({ types: J.types, sheets: J.sheets, cfg: J.cfg, seeds: [], counts });
  const t0 = Date.now();
  const P = core.patterns();
  const ms = Date.now() - t0;
  if (core.stats.patternErr) fail('circle: patterns() threw', core.stats.patternErr);
  if (!P.length) fail('circle: no pattern');
  else {
    const p = P[0];
    const hasCircle = p.info.cluster.some((m) => m.t === 0), hasStar = p.info.cluster.some((m) => m.t === 1);
    if (!hasCircle || !hasStar) fail('circle: best pattern should be circle + star, is', p.name);
    if (!near(Math.abs(p.info.v1[0] || p.info.v1[1]), 296, 2)) fail('circle: pitch about 296 mm expected, got', JSON.stringify(p.info.v1), JSON.stringify(p.info.v2));
    if (p.place.length < 41) fail('circle: the pattern should place 25 circles and 16 stars, places', p.place.length);
    if (ms > 4000) fail('circle: patterns() took', ms, 'ms');
    const order = J.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
    P.forEach((q, k) => {
      const res = core.evaluate(order, J.queue, null, false, k);
      const o = overlaps(core, res, J.cfg.spacing);
      if (o.worst > 0.01) fail('circle: pattern', k, 'overlaps', o.worst.toFixed(4), 'mm2');
      if (o.outside > 5) fail('circle: pattern', k, 'outside the sheet by', o.outside.toFixed(3), 'mm2 (the NFP tolerance alone allows about 3)');
      const g = trueGaps(J, res, 0.05);
      if (g.pairs || g.edge) fail('circle: pattern', k, 'true spacing broken:', g.pairs, 'pairs closer than spacing,', g.edge, 'parts closer than margin to the edge');
      const ids = new Set();
      for (const s of res.sheets) for (const pl of s.placements) ids.add(pl.id);
      for (const id of res.unplaced) ids.add(id);
      if (ids.size !== order.length) fail('circle: pattern', k, 'is not a permutation of the parts');
    });
    console.log(`circle: ${P.length} patterns in ${ms} ms: ${P.map((q) => q.name + ' (' + q.place.length + ' parts)').join('; ')}`);
  }
} else console.log('skipped the circle job: fixture missing');

// ---------- exact constructions: grid solve (tetris pieces) and ring (octagon wedges) ----------
for (const [name, want] of [['tetris', 17], ['octagon', 8]]) {
  const f = path.join(__dirname, `fixtures/pattern-${name}-job.json`);
  if (!fs.existsSync(f)) continue;
  const J = JSON.parse(fs.readFileSync(f, 'utf8'));
  const counts = new Array(J.types.length).fill(0);
  for (const i of J.instances) counts[i.t]++;
  const core = NestCore.create({ types: J.types, sheets: J.sheets, cfg: J.cfg, seeds: [], counts });
  const P = core.patterns();
  if (core.stats.patternErr) fail(name + ': patterns() threw', core.stats.patternErr);
  const k = P.findIndex((q) => q.name === (name === 'tetris' ? 'grid-solve' : 'ring'));
  if (k < 0) { fail(name + ': exact pattern missing'); continue; }
  const order = J.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
  const res = core.evaluate(order, J.queue, null, false, k);
  const o = overlaps(core, res, J.cfg.spacing);
  if (res.unplaced.length || core.stats.patPlaced !== want) fail(name + ': pattern placed', core.stats.patPlaced, 'of', want, 'unplaced', res.unplaced.length);
  if (o.worst > 0.01) fail(name + ': overlap', o.worst.toFixed(4));
  // (exact spots: the grown outlines may stick out of the engine's usable area by a few tens of microns, tetris
  // 21 microns along the edges, ~6 mm2; the true outlines keep the margin, and the true check is the one that counts)
  if (o.outside > 10) fail(name + ': outside the sheet by', o.outside.toFixed(3));
  const g = trueGaps(J, res, 0.02);
  if (g.pairs || g.edge) fail(name + ': true spacing broken:', g.pairs, 'pairs closer than spacing,', g.edge, 'parts closer than margin to the edge');
  // arbitrary angles (r = -1): compaction and the result's poses must cope, as with edge-matched parts
  const cres = core.compact(res, J.queue, 600);
  const oc = overlaps(core, cres, J.cfg.spacing);
  if (cres.unplaced.length || oc.worst > 0.01) fail(name + ': compact of the pattern layout: unplaced', cres.unplaced.length, 'overlap', oc.worst.toFixed(4));
  const gc = trueGaps(J, cres, 0.05);
  if (gc.pairs || gc.edge) fail(name + ': compact: true spacing broken:', gc.pairs, 'pairs,', gc.edge, 'edge');
  if (name === 'octagon' && !res.sheets[0].placements.every((q) => q.r === -1)) fail('octagon: ring angles should be r = -1 placements');
  console.log(`${name}: ${P.map((q) => q.name).join(', ')}; pattern ${k} places ${core.stats.patPlaced}/${want}`);
}

// ---------- 5. the GA ----------
{
  const inst = Array.from({ length: 8 }, (_, i) => ({ id: i, t: 0, area: 100, nOri: 4 }));
  const ga = new GA(inst, { rotations: 4, population: 10, mutation: 20, patterns: 5, seedGene: true });
  const pats = ga.population.map((p) => p.pat);
  if (pats[0] !== undefined || pats[1] !== 0 || pats[2] !== 1 || pats[3] !== 2 || pats[4] !== undefined) fail('GA: pattern individuals should be right after the reference (3 at most), got', JSON.stringify(pats));
  if (!ga.population[4].seed) fail('GA: the seed individual should follow the pattern individuals');
  if (ga.clone(ga.population[2]).pat !== 1) fail('GA: clone should keep pat');
  let kept = 0, n = 300;
  for (let i = 0; i < n; i++) if (ga.mutate(ga.population[1], 0.1).pat === 0) kept++;
  if (kept < n * 0.65 || kept > n * 0.95) fail('GA: mutate should keep pat about 80% of the time, kept', kept, '/', n);
  let m = 0;
  for (let i = 0; i < n; i++) if (ga.mate(ga.population[1], ga.population[0])[0].pat === 0) m++;
  if (m < n * 0.65 || m > n * 0.95) fail('GA: mate should keep the pat of parent a about 80% of the time, kept', m, '/', n);
  ga.population.forEach((p, i) => { p.fitness = 10 + (i === 2 ? -5 : i); });
  if (!ga.promote(new Set([5, 6]))) fail('GA: promote did nothing');
  else if (ga.seeds[0].pat !== 1) fail('GA: promote should keep pat of the elite');
  // first generation: a pattern that is not better than the reference is dropped, a better one stays
  {
    const g = new GA(inst, { rotations: 4, population: 6, mutation: 20, patterns: 2 });
    g.population.forEach((p, i) => { p.fitness = i === 0 ? 100 : i === 1 ? 50 : 100; }); // [ref, pat 0 better, pat 1 not better, ...]
    g.next();
    const pats = g.population.map((p) => p.pat).filter((v) => v !== undefined);
    if (!g.population.some((p) => p.fitness === 50 && p.pat === 0)) fail('GA: the pattern that beat the reference should keep its gene');
    if (pats.length && pats.some((v) => v === 1 && g.population.some((p) => p.pat === 1 && p.fitness === 100))) fail('GA: a pattern that did not beat the reference should lose its gene');
  }
  const g0 = new GA(inst, { rotations: 4, population: 10, mutation: 20 });
  if (g0.population.some((p) => p.pat !== undefined)) fail('GA: no patterns, no pat');
}

console.log(bad ? `${bad} FAILED` : 'pattern tests passed');
process.exit(bad ? 1 : 0);
