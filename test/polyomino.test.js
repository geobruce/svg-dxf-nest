// Polyomino exact-cover packer on the tetris job (17 tetrominoes of 50 mm cells on a 7 x 10 grid).
const fs = require('fs');
const path = require('path');
const CL = require('../lib/clipper.js');
const Polyomino = require('../js/polyomino.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8'));
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const ok = (c, ...a) => { if (!c) fail(...a); };

// part outline in sheet microns
function placed(job, pl) {
  const rings = job.types[pl.t].rings;
  const r = pl.angle * Math.PI / 180, c = Math.round(Math.cos(r) * 1e9) / 1e9, s = Math.round(Math.sin(r) * 1e9) / 1e9;
  return rings.map((ring) => ring.map((q) => {
    const x = pl.flip ? -q[0] : q[0], y = q[1];
    return { X: Math.round((x * c - y * s) * 1000 + pl.x), Y: Math.round((x * s + y * c) * 1000 + pl.y) };
  }));
}

const job = load('pattern-tetris-job.json');
const sp = job.cfg.spacing, mg = job.cfg.margin;
const t0 = Date.now();
const res = Polyomino.solve(job);
const ms = Date.now() - t0;
console.log('tetris: placed', res && res.place.length, 'of', job.instances.length, 'filled', res && res.filled, 'of', res && res.cells, 'in', ms, 'ms');
ok(res && res.place.length === job.instances.length, 'tetris not fully placed');
ok(ms < 2000, 'tetris too slow', ms);
if (res) {
  const ids = new Set(res.place.map((p) => p.id));
  ok(ids.size === job.instances.length, 'instance ids not unique');
  for (const pl of res.place) ok(job.instances.find((i) => i.id === pl.id).t === pl.t, 'type mismatch', pl.id);
  // overlap / spacing: grow each by spacing/2 - 0.005 mm, pairwise intersection area must be 0
  const polys = res.place.map((pl) => placed(job, pl));
  const grown = polys.map((pp) => {
    const co = new CL.ClipperOffset(2, 0.25 * 1000);
    co.AddPaths(pp, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon);
    const out = new CL.Paths();
    co.Execute(out, (sp / 2 - 0.005) * 1000);
    return out;
  });
  let overlaps = 0;
  for (let i = 0; i < grown.length; i++) for (let j = i + 1; j < grown.length; j++) {
    const c = new CL.Clipper(), sol = new CL.Paths();
    c.AddPaths(grown[i], CL.PolyType.ptSubject, true);
    c.AddPaths(grown[j], CL.PolyType.ptClip, true);
    c.Execute(CL.ClipType.ctIntersection, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    let a = 0;
    for (const q of sol) a += Math.abs(CL.Clipper.Area(q));
    if (a > 0) { overlaps++; fail('overlap / gap too small between', res.place[i].id, res.place[j].id, a); }
  }
  console.log('overlapping pairs:', overlaps);
  // inside the sheet inset by the margin
  const sr = job.sheets[0].rings[0], X = sr.map((q) => q[0]), Y = sr.map((q) => q[1]);
  const lo = [Math.min(...X) + mg - 0.01, Math.min(...Y) + mg - 0.01], hi = [Math.max(...X) - mg + 0.01, Math.max(...Y) - mg + 0.01];
  for (const [k, pp] of polys.entries()) for (const ring of pp) for (const q of ring) {
    if (q.X / 1000 < lo[0] || q.X / 1000 > hi[0] || q.Y / 1000 < lo[1] || q.Y / 1000 > hi[1]) { fail('outside margin', res.place[k].id, q.X, q.Y); break; }
  }
}

// non-rectilinear: null, fast
{
  const cj = load('pattern-circle-job.json');
  const t = Date.now();
  const r = Polyomino.solve(cj);
  const d = Date.now() - t;
  console.log('circle job:', r, d, 'ms');
  ok(r === null && d < 50, 'circle job should return null fast', d);
}

// impossible: 3 L-tetrominoes (20 mm cells, no spacing) cannot tile a 3 x 4 grid (slack 0); 5 do not fit 4 x 4
{
  const Ltet = [[0, 0], [40, 0], [40, 20], [20, 20], [20, 60], [0, 60]];
  const mk = (w, h, n) => ({
    types: [{ rings: [Ltet], orient: { rotations: 4, flip: true, grain: null } }],
    sheets: [{ rings: [[[0, 0], [w, 0], [w, h], [0, h]]] }],
    instances: Array.from({ length: n }, (_, i) => ({ id: i, t: 0 })),
    cfg: { spacing: 0, margin: 0, rotations: 4 }
  });
  const run = (name, w, h, n, want) => {
    const t = Date.now();
    const r = Polyomino.solve(mk(w, h, n), { budgetMs: 500 });
    const d = Date.now() - t;
    console.log(name + ':', r ? r.place.length + ' placed' : 'null', d, 'ms');
    ok(d < 600, name + ' over budget');
    ok(!!r === want, name + ' wrong result');
  };
  run('3 L in 3x4 (slack 0)', 60, 80, 3, false);
  run('3 L in 4x3 (slack 0)', 80, 60, 3, false);
  run('3 L in 3x3 (12 cells in 9)', 60, 60, 3, false);
  run('5 L in 4x4', 80, 80, 5, false);
  run('4 L in 4x4 (solvable)', 80, 80, 4, true);
}

console.log(bad ? bad + ' FAILED' : 'polyomino tests passed');
process.exit(bad ? 1 : 0);
