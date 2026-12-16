// The layout as drawn (data.seeds): examples/tetris test.dxf holds 17 tetris pieces packed 2 mm
// apart. 1) merging identical parts keeps different shapes apart (a T and an S have the same area,
// perimeter, box and point count; mirror images are different parts) and knows the angle of each
// copy; 2) seeded, every piece gets its drawn place (one sheet); 3) with more spacing than the
// drawing has, the seeded layout is still valid (parts that do not fit as drawn are nested as usual);
// 4) a sheet the drawing only fits turned: the block is turned by 90 degrees.
const fs = require('fs');
const path = require('path');
const CL = require('../lib/clipper.js');
const parseDXF = require('../js/import-dxf.js');
const Shapes = require('../js/shapes.js');
const Geo = require('../js/geometry.js');
const NestCore = require('../js/nest-core.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const raw = parseDXF(fs.readFileSync(path.join(__dirname, '../examples/tetris test.dxf'), 'utf8'), { tolerance: 0.05 });
const pieces = Shapes.buildParts(raw.contours, { joinTolerance: 0.05 }).parts;

// 1. merging
const cls = Shapes.classify(pieces);
const nTypes = new Set(cls.map((c) => c.k)).size;
if (nTypes !== 13) fail('expected 13 different pieces, got', nTypes);
if (cls[1].k === cls[4].k) fail('the T (piece 1) and the S (piece 4) were merged');
if (cls[10].k !== cls[2].k || cls[10].a !== 180) fail('piece 10 is piece 2 turned 180 degrees, got', JSON.stringify(cls[10]));
const parts = Shapes.mergeIdentical(pieces.map((p) => Object.assign({}, p)));
const total = parts.reduce((s, p) => s + p.qty, 0);
if (total !== 17) fail('17 pieces expected after merging, got', total);
if (parts.some((p) => !p.drawn || p.drawn.length !== p.qty || p.drawn.some((d) => !d))) fail('every copy should know where it was drawn');

function setup(W, H, spacing) {
  const types = parts.map((p) => ({ rings: [p.outer].concat(p.holes), area: p.area }));
  const sheets = [{ rings: [[[0, 0], [W, 0], [W, H], [0, H]]], area: W * H, bbW: W, bbH: H }];
  const cfg = { spacing, margin: 5, rotations: 4, tolerance: 0.3, partInPart: true, trueShape: true, snug: true, sets: true, placement: 'box' };
  const seeds = [{ members: [] }], order = [];
  let id = 0;
  parts.forEach((p, t) => { for (let k = 0; k < p.qty; k++) { seeds[0].members.push({ id, t, x: p.drawn[k][0], y: p.drawn[k][1], a: p.drawn[k][2] }); order.push({ id, t, r: 0 }); id++; } });
  const core = NestCore.create({ types, sheets, cfg, seeds });
  return { types, sheets, cfg, core, order, seeds };
}
// the true outlines of a result, in mm
const outline = (types, p) => types[p.t].rings[0].map((q) => { const r = Geo.rotatePts([[p.flip ? -q[0] : q[0], q[1]]], p.angle)[0]; return [r[0] + p.x, r[1] + p.y]; });
// the true parts, grown by (spacing - slack) / 2 with round corners (the true spacing), must not
// overlap: the spacing is kept (slack: rounding)
function checkGaps(name, types, res, spacing, slack) {
  const g = (spacing - slack) / 2 * 1000;
  for (const sh of res.sheets) {
    const polys = sh.placements.map((p) => {
      const path = outline(types, p).map((q) => ({ X: Math.round(q[0] * 1000), Y: Math.round(q[1] * 1000) }));
      if (!CL.Clipper.Orientation(path)) path.reverse();
      const co = new CL.ClipperOffset(2, 5); co.AddPath(path, CL.JoinType.jtRound, CL.EndType.etClosedPolygon); const out = []; co.Execute(out, g); return out;
    });
    for (let i = 0; i < polys.length; i++) for (let j = i + 1; j < polys.length; j++) {
      const c = new CL.Clipper(); c.AddPaths(polys[i], 0, true); c.AddPaths(polys[j], 1, true);
      const sol = []; c.Execute(0, sol, 1, 1);
      const a = sol.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / 1e6;
      if (a > 0.01) fail(name, 'parts', sh.placements[i].id, sh.placements[j].id, 'closer than the spacing, overlap', a.toFixed(3), 'mm2');
    }
  }
}

// 2. seeded: one sheet, every piece where it was drawn (relative to piece 0)
{
  const S = setup(600, 400, 2);
  const res = S.core.evaluate(S.order, [0, 0], null, true);
  console.log('seeded:', res.sheets.length, 'sheet(s),', S.core.stats.seeded, 'pieces as drawn, unplaced', res.unplaced.length);
  if (res.sheets.length !== 1 || res.unplaced.length) fail('the drawn layout should fit one 600 x 400 sheet');
  if (S.core.stats.seeded !== 17) fail('all 17 pieces should keep their drawn place, got', S.core.stats.seeded);
  const at = new Map();
  for (const p of res.sheets[0].placements) at.set(p.id, outline(S.types, p));
  const ref = at.get(0), m0 = S.seeds[0].members[0];
  for (const m of S.seeds[0].members) {
    const o = at.get(m.id); if (!o) continue;
    // box of the placed outline vs the box drawn (the drawing: each piece's origin is its box corner)
    const bx = Math.min(...o.map((q) => q[0])) - Math.min(...ref.map((q) => q[0])), by = Math.min(...o.map((q) => q[1])) - Math.min(...ref.map((q) => q[1]));
    const piece = pieces.filter((p, i) => cls[i].k === m.t)[S.seeds[0].members.filter((x) => x.t === m.t).indexOf(m)];
    const ref0 = pieces.find((p, i) => cls[i].k === m0.t);
    const dx = piece.origin[0] - ref0.origin[0], dy = piece.origin[1] - ref0.origin[1];
    if (Math.abs(bx - dx) > 0.05 || Math.abs(by - dy) > 0.05) fail('piece', m.id, 'is not where it was drawn', bx.toFixed(2), by.toFixed(2), 'vs', dx.toFixed(2), dy.toFixed(2));
  }
  checkGaps('seeded', S.types, res, 2, 0.15);
  const plain = S.core.evaluate(S.order, [0, 0], null, false);
  console.log('same order without the seed:', plain.sheets.length, 'sheet(s)');
}

// 3. more spacing than drawn: still a valid layout, everything placed
{
  const S = setup(600, 400, 3);
  const res = S.core.evaluate(S.order, [0, 0, 0], null, true);
  console.log('spacing 3:', res.sheets.length, 'sheet(s),', S.core.stats.seeded, 'as drawn, unplaced', res.unplaced.length);
  if (res.unplaced.length) fail('spacing 3: parts left unplaced');
  checkGaps('spacing 3', S.types, res, 3, 0.15);
}

// 4. a sheet the drawing (498 x 348) only fits turned
{
  const S = setup(370, 520, 2);
  const res = S.core.evaluate(S.order, [0, 0], null, true);
  console.log('turned sheet:', res.sheets.length, 'sheet(s),', S.core.stats.seeded, 'as drawn');
  if (S.core.stats.seeded !== 17 || res.sheets.length !== 1) fail('the block should go on the 370 x 520 sheet turned');
  checkGaps('turned', S.types, res, 2, 0.15);
}

console.log(bad ? 'FAIL ' + bad : 'OK seed');
process.exit(bad ? 1 : 0);
