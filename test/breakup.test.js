// compact(): a set (here a pair of triangles made by the set planner) that sits alone on the last
// sheet and does not fit whole into the gaps of an earlier sheet is taken apart when every one of
// its parts fits individually, so the last sheet disappears. Construction: sheet 0 is a "bow tie"
// of two right triangles (legs 95 x 58, joined by a 3 mm neck): a triangle part (80 x 50) fits
// into each pocket, the rectangle the pair makes (80 x 50) fits into neither. Sheet 1 is a plain
// rectangle holding the pair as one set (layout made by evaluate()). Sheet 0 starts empty.
const NestCore = require('../js/nest-core.js');
const CL = require('../lib/clipper.js');
const Geo = require('../js/geometry.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const S = 1000;
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const types = [{ rings: [[[0, 0], [80, 0], [0, 50]]], orient: { flip: true }, area: 2000 }];
const sheets = [
  { rings: [[[0, 0], [180, 0], [180, 58], [90, 3.05], [0, 58]]], area: 2 * 0.5 * 95 * 58 - 10, bbW: 180, bbH: 58 },
  { rings: [rect(200, 65)], area: 13000, bbW: 200, bbH: 65 },
];
const cfg = { spacing: 2, margin: 0, rotations: 4, tolerance: 0.3 };
const core = NestCore.create({ types, sheets, cfg });
core.setPlan([2]);
const r = core.evaluate([0, 1].map((id) => ({ id, t: 0, r: 0 })), [1]);
if (r.sheets.length !== 1 || r.sheets[0].placements.some((p) => p.gt === undefined)) fail('setup: the pair is not one set', JSON.stringify(r.sheets));
const layout = { sheets: [{ si: 0, placements: [] }, { si: 1, placements: r.sheets[0].placements }], unplacedItems: [] };
const res = core.compact(layout, [0, 1], 3000);

const toInt = (rings, p) => rings.map((q) => {
  const m = p.flip ? q.map((v) => [-v[0], v[1]]) : q;
  return Geo.rotatePts(m, p.angle).map((v) => ({ X: Math.round((v[0] + p.x) * S), Y: Math.round((v[1] + p.y) * S) }));
});
const area = (A, B, type) => { const c = new CL.Clipper(); c.AddPaths(A, 0, true); c.AddPaths(B, 1, true); const o = []; c.Execute(type, o, 1, 1); return o.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / S / S; };

if (res.sheets.length !== 1) fail('sheets', res.sheets.length, 'expected 1');
if (res.unplaced.length) fail('unplaced', res.unplaced);
if (!(res.brokenUp >= 1)) fail('brokenUp', res.brokenUp);
const ps = res.sheets.flatMap((s) => s.placements);
if (ps.length !== 2) fail('parts', ps.length);
const sp = sheets[0].rings[0].map((q) => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) }));
const shapes = ps.map((p) => toInt(types[p.t].rings, p));
shapes.forEach((s, i) => {
  if (area(s, [sp], 2) > 0.05) fail('part', i, 'sticks out of the sheet');
  for (let j = i + 1; j < shapes.length; j++) if (area(s, shapes[j], 0) > 0.05) fail('parts', i, j, 'overlap');
});
// GA.promote: the best individual again, the given parts first, queued once
{
  const GA = require('../js/ga.js');
  const inst = []; for (let i = 0; i < 8; i++) inst.push({ id: i, t: 0, area: 100 - i, nOri: 4 });
  const ga = new GA(inst, { rotations: 4, population: 6, mutation: 20 });
  if (ga.promote(new Set([5]))) fail('promote without evaluated individuals');
  ga.population.forEach((p, i) => { p.fitness = 10 + i; });
  const el = ga.population[0], seeds0 = ga.seeds.length;
  if (!ga.promote(new Set([6, 3]))) fail('promote did not queue');
  const q = ga.seeds[0]; // queued ahead of the orientation seeds
  if (ga.seeds.length !== seeds0 + 1) fail('promote queued', ga.seeds.length - seeds0);
  if (q.order[0] !== el.order.find((i) => i === 6 || i === 3) || q.order.slice(0, 2).sort().join() !== '3,6') fail('front', q.order);
  if (q.order.slice(2).join() !== el.order.filter((i) => i !== 3 && i !== 6).join()) fail('rest order changed');
  if (q.fitness !== undefined || [...q.order].sort().join() !== [0, 1, 2, 3, 4, 5, 6, 7].join()) fail('clone not a clean permutation');
  if (ga.promote(new Set([6, 3]))) fail('same promote queued twice');
}
// largest first: the order stays sorted by area, the ids go first among equal areas only
{
  const GA = require('../js/ga.js');
  const inst = []; for (let i = 0; i < 8; i++) inst.push({ id: i, t: i, area: i < 4 ? 100 : 50 });
  const ga = new GA(inst, { rotations: 4, population: 4, mutation: 20, largestFirst: true });
  ga.population.forEach((p, i) => { p.fitness = 10 + i; });
  const el = ga.population[0];
  if (!ga.promote(new Set([6, 2]))) fail('largest first: promote did not queue');
  const q = ga.seeds[0];
  for (let k = 0; k + 1 < q.order.length; k++) if (inst[q.order[k]].area < inst[q.order[k + 1]].area) fail('largest first: order not sorted', q.order);
  if (q.order[0] !== 2 || q.order[4] !== 6) fail('largest first: front', q.order, 'from', el.order);
}
console.log('breakup: sheets', res.sheets.length, 'brokenUp', res.brokenUp, 'fitness', res.fitness.toFixed(1));
console.log(bad ? 'FAIL ' + bad : 'OK breakup');
process.exit(bad ? 1 : 0);
