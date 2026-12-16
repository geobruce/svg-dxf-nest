// Parts inside holes (holeStage of the set planner), on a real job: frames, rings, plates with
// many holes, coasters, tabs, stars, washers. Fixture = the engine input exported by the app.
const fs = require('fs');
const path = require('path');
const NestCore = require('../js/nest-core.js');

const J = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'frames-tall-job.json'), 'utf8'));
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const counts = new Array(J.types.length).fill(0);
for (const i of J.instances) counts[i.t]++;
// setBudget 1: no pair stage worth mentioning, so the level-0 sets are the hole fillings
const mk = () => NestCore.create({ types: J.types, sheets: J.sheets, cfg: Object.assign({}, J.cfg, { setBudget: 1 }), seeds: [] });

const core = mk();
const t0 = Date.now();
const plan = core.setPlan(counts);
const ms = Date.now() - t0;
const sets = core.setTypes();
let inHoles = 0;
const used = new Array(J.types.length).fill(0);
const RING = 1, ROUND = 5, SMALL = [6, 7, 8];
for (const g of plan) {
  const ty = sets.find((s) => s.t === g.t);
  if (ty.level) continue;
  ty.members.forEach((m, i) => { used[m.t] += g.k; if (i) inHoles += g.k * J.types[m.t].area; });
  // (a) every ring holds three round coasters, or something of at least that area
  if (ty.members[0].t === RING) {
    const rounds = ty.members.filter((m) => m.t === ROUND).length;
    const area = ty.members.slice(1).reduce((s, m) => s + J.types[m.t].area, 0);
    if (rounds < 3 && area < 3 * J.types[ROUND].area) fail('ring with only', rounds, 'round coasters, area', Math.round(area));
  }
}
const loose = counts.map((n, t) => n - used[t]);
const looseSmall = SMALL.reduce((s, t) => s + loose[t], 0);
// (b) the old planner (biggest part first into the smallest hole, per part) put 418739 mm2 into
// holes and left 126 tabs, stars and washers loose
console.log('holes: area in holes', Math.round(inHoles), 'mm2; loose small parts', looseSmall, '; loose per type', loose.join(','), '; setPlan', ms, 'ms; budget', core.stats.holeBudget);
if (inHoles < 640000) fail('area in holes', Math.round(inHoles), '< 640000');
if (looseSmall > 0) fail('small parts left loose', looseSmall);
// (d) time
if (ms > 15000) fail('setPlan took', ms, 'ms');
// (c) deterministic: a second engine makes the same plan
const core2 = mk();
const plan2 = core2.setPlan(counts);
const shape = (c, p) => JSON.stringify(p.map((g) => ({ k: g.k, slots: g.slots, members: c.setTypes().find((s) => s.t === g.t).members })));
if (shape(core, plan) !== shape(core2, plan2)) fail('two runs made different plans');

// (e) a filled part inside a bigger host: nothing goes into its hole on top of its own fillers.
// Frame H > plate K with an L-shaped hole holding two bars G; an L part B fits the empty L hole,
// and its box centre lies outside the hole (on K's material), so the centre test alone let it in.
{
  const CL = require('../lib/clipper.js');
  const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const ar = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return Math.abs(a) / 2; };
  const T = (rings) => ({ rings, area: ar(rings[0]) - rings.slice(1).reduce((s, r) => s + ar(r), 0) });
  const types = [T([sq(0, 0, 210, 210), sq(10, 10, 200, 200).reverse()]), T([sq(0, 0, 120, 120), [[10, 10], [110, 10], [110, 40], [40, 40], [40, 110], [10, 110]].reverse()]),
    T([sq(0, 0, 24, 60)]), T([[[0, 0], [90, 0], [90, 10], [10, 10], [10, 90], [0, 90]]])];
  const c = NestCore.create({ types, sheets: J.sheets, cfg: Object.assign({}, J.cfg, { setBudget: 1 }), seeds: [] });
  const p = c.setPlan([1, 1, 2, 1]);
  for (const g of p) {
    const mem = c.setTypes().find((s) => s.t === g.t).members;
    // grown outlines, shrunk by 15 microns (touching outlines overlap by rounding)
    const P = mem.map((m) => {
      const co = new CL.ClipperOffset(), o = new CL.Paths();
      co.AddPaths(c.prepAt(m.t, m.angle, m.flip).rings.map((r) => r.map((q) => ({ X: q.X + m.x, Y: q.Y + m.y }))), CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
      co.Execute(o, -15);
      return o;
    });
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const cl = new CL.Clipper(), o = new CL.Paths();
      cl.AddPaths(P[i], CL.PolyType.ptSubject, true); cl.AddPaths(P[j], CL.PolyType.ptClip, true);
      cl.Execute(CL.ClipType.ctIntersection, o, CL.PolyFillType.pftEvenOdd, CL.PolyFillType.pftEvenOdd);
      if (o.length) fail('L in L: members', mem[i].t, 'and', mem[j].t, 'overlap');
    }
  }
}

console.log(bad ? 'FAIL ' + bad : 'OK holes');
process.exit(bad ? 1 : 0);
