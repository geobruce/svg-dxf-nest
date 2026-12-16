// The puzzle example (9 interlocking pieces, 3.98 mm cut gaps) with the example's settings:
// the assembled layout must be feasible for the engine, and the GA + snug fits must find a
// one-sheet layout. Math.random is seeded so the run is repeatable.
const fs = require('fs');
const path = require('path');
const CL = require('../lib/clipper.js');
const parseDXF = require('../js/import-dxf.js');
const Shapes = require('../js/shapes.js');
const NestCore = require('../js/nest-core.js');
const GA = require('../js/ga.js');

let seed = 12345; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

const parts = Shapes.buildParts(parseDXF(fs.readFileSync(path.join(__dirname, '../examples/puzzle.dxf'), 'utf8'), { tolerance: 0.05 }).contours, { joinTolerance: 0.05 }).parts;
const types = parts.map((p) => ({ rings: [p.outer].concat(p.holes), area: p.area }));
const W = 550;
const sheets = [{ rings: [[[0, 0], [W, 0], [W, W], [0, W]]], area: W * W, bbW: W, bbH: W }];
const cfg = { spacing: 3.9, margin: 5, rotations: 4, tolerance: 0.025, partInPart: true, trueShape: true, snug: true, placement: 'gravity', edgeAlign: process.env.EA === '1', edgeMatch: process.env.EM === '1' };
const core = NestCore.create({ types, sheets, cfg });
let bad = 0;

// 1. every pair of pieces at its drawn position is allowed, and neighbours lock into a pocket
let pockets = 0;
for (let i = 0; i < parts.length; i++) for (let j = 0; j < parts.length; j++) {
  if (i === j) continue;
  // the drawn orientation (angle 0, not mirrored): pre-rotated angles may come first in the list
  const o0 = (t) => Math.max(0, core.oris[t].findIndex((o) => !o.flip && Math.abs(o.angle) < 0.01));
  const n = core.nfp(core.prep(i, o0(i)), core.prep(j, o0(j)));
  const q = { X: Math.round((parts[j].origin[0] - parts[i].origin[0]) * 1000), Y: Math.round((parts[j].origin[1] - parts[i].origin[1]) * 1000) };
  let w = 0; for (const p of n) if (CL.Clipper.PointInPolygon(q, p) === 1) w += CL.Clipper.Orientation(p) ? 1 : -1;
  if (w > 0) { bad++; console.log('assembled position of', j, 'is blocked by', i); }
  if (n.some((p) => !CL.Clipper.Orientation(p) && CL.Clipper.PointInPolygon(q, p) !== 0)) pockets++;
}
console.log('neighbour pockets', pockets);
if (pockets < 24) { bad++; console.log('expected all 24 neighbour relations to lock in a pocket'); }

// 2. the search assembles it
const t0 = Date.now();
const instances = types.map((t, i) => ({ id: i, t: i, area: t.area, nOri: core.nOri[i] }));
const ga = new GA(instances, { rotations: 4, population: 10, mutation: 10 });
let best = null, gen = 0;
// up to 60 generations: how fast it assembles depends on the seed (over 6 seeds about 4 of 6
// assemble within 30, with earlier sheets scored by how full they are)
for (; gen < 60 && !(best && best.sheets.length === 1 && !best.unplaced.length); gen++) {
  for (const ind of ga.population) {
    if (ind.fitness !== undefined) continue;
    const r = core.evaluate(ind.order.map((id) => ({ id, t: id, r: ind.rot[id] || 0 })), [0, 0, 0]);
    ind.fitness = r.fitness;
    if (!best || r.fitness < best.fitness) best = r;
  }
  ga.next();
}
const s = best.sheets[0];
console.log(`best after ${gen} generation(s), ${((Date.now() - t0) / 1000).toFixed(1)} s: ${best.sheets.length} sheet(s), ${best.unplaced.length} unplaced, extent ${(s.bbMM.maxX - s.bbMM.minX).toFixed(1)} x ${(s.bbMM.maxY - s.bbMM.minY).toFixed(1)} mm`);
if (best.sheets.length !== 1 || best.unplaced.length) { bad++; console.log('puzzle not assembled on one sheet'); }
console.log(bad ? 'FAIL ' + bad : 'OK puzzle');
process.exit(bad ? 1 : 0);
