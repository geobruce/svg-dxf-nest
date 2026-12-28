// Ring pattern (pinwheel) for rotationally symmetric sheets: js/ring-pattern.js
const fs = require('fs');
const path = require('path');
const CL = require('../lib/clipper.js');
const RingPattern = require('../js/ring-pattern.js');

const load = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8'));
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const S = 1000;

function placedPath(job, p) {
  const c = Math.cos(p.angle * Math.PI / 180), s = Math.sin(p.angle * Math.PI / 180);
  return job.types[p.t].rings[0].map((q) => {
    const x = p.flip ? -q[0] : q[0], y = q[1];
    return { X: Math.round((x * c - y * s) * S) + p.x, Y: Math.round((x * s + y * c) * S) + p.y };
  });
}
function offs(paths, d) { const co = new CL.ClipperOffset(2, 1), o = new CL.Paths(); co.AddPaths(paths, CL.JoinType.jtRound, CL.EndType.etClosedPolygon); co.Execute(o, d); return o; }
function areaOp(a, b, type) {
  const c = new CL.Clipper(), o = new CL.Paths();
  c.AddPaths(a, CL.PolyType.ptSubject, true); c.AddPaths(b, CL.PolyType.ptClip, true);
  c.Execute(type, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
  let s = 0; for (const p of o) s += CL.Clipper.Area(p); return Math.abs(s);
}
// returns {worstOverlap, outside} in um^2
function check(job, res, label) {
  const cfg = job.cfg;
  const sheet = job.sheets[0].rings[0].map((q) => ({ X: Math.round(q[0] * S), Y: Math.round(q[1] * S) }));
  const inset = offs([sheet], -Math.round((cfg.margin - 0.01) * S));
  const parts = res.place.map((p) => placedPath(job, p));
  const grown = parts.map((p) => offs([p], Math.round((cfg.spacing / 2 - 0.01) * S)));
  let worst = 0, outside = 0;
  for (let i = 0; i < parts.length; i++) {
    outside = Math.max(outside, areaOp([parts[i]], inset, CL.ClipType.ctDifference));
    for (let j = i + 1; j < parts.length; j++) worst = Math.max(worst, areaOp(grown[i], grown[j], CL.ClipType.ctIntersection));
  }
  if (worst > 1) fail(label, 'overlap area', worst);
  if (outside > 1) fail(label, 'outside sheet inset, area', outside);
  const ids = new Set(res.place.map((p) => p.id));
  if (ids.size !== res.place.length) fail(label, 'duplicate instance ids');
  return { worst, outside };
}

// ---- octagon
{
  const job = load('pattern-octagon-job.json');
  const t0 = Date.now();
  const res = RingPattern.solve(job, { budgetMs: 2000, sheetIndex: 0 });
  const ms = Date.now() - t0;
  if (!res) fail('octagon: null');
  else {
    console.log('octagon: placed', res.place.length, 'n', res.n, 'm', res.m, 'ms', ms, 'angles', res.angles.map((a) => a.toFixed(2)).join(','));
    if (res.place.length !== 8) fail('octagon: placed', res.place.length, '!= 8');
    if (res.n !== 8) fail('octagon: n', res.n);
    const r = check(job, res, 'octagon');
    console.log('octagon: worst overlap', r.worst, 'um2, outside', r.outside, 'um2');
    if (ms > 2000) fail('octagon: too slow', ms);
    if (process.env.RING_SVG) {
      let svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-5 -5 430 430" width="1000" height="1000">';
      svg += '<path fill="#eee" stroke="#000" d="M' + job.sheets[0].rings[0].map((q) => q.join(',')).join('L') + 'Z"/>';
      res.place.forEach((p, i) => { svg += '<path fill="hsl(' + (i * 45) + ',70%,70%)" stroke="#333" stroke-width="0.5" d="M' + placedPath(job, p).map((q) => (q.X / S) + ',' + (q.Y / S)).join('L') + 'Z"/>'; });
      fs.writeFileSync(process.env.RING_SVG, svg + '</svg>');
    }
  }
}

// ---- square sheet with four right triangles
{
  const sq = (a) => [[0, 0], [a, 0], [a, a], [0, a]];
  const job = {
    types: [{ rings: [[[0, 0], [100, 0], [0, 100]]] }],
    sheets: [{ rings: [sq(260)] }],
    instances: [0, 1, 2, 3].map((id) => ({ id, t: 0 })),
    cfg: { spacing: 2, margin: 2, rotations: 4, allowMirror: false },
  };
  const t0 = Date.now();
  const res = RingPattern.solve(job, { budgetMs: 2000 });
  const ms = Date.now() - t0;
  if (!res) fail('square: null');
  else {
    console.log('square: n', res.n, 'm', res.m, 'placed', res.place.length, 'ms', ms, 'angles', res.angles.map((a) => a.toFixed(2)).join(','));
    if (res.n !== 4) fail('square: n', res.n);
    if (res.place.length !== 4) fail('square: placed', res.place.length);
    check(job, res, 'square');
  }
}

// ---- circle fixture: valid result or null, fast
{
  const job = load('pattern-circle-job.json');
  const t0 = Date.now();
  const res = RingPattern.solve(job, { budgetMs: 2000 });
  const ms = Date.now() - t0;
  console.log('circle fixture:', res ? 'placed ' + res.place.length + ' (n ' + res.n + ', m ' + res.m + ')' : 'null', ms, 'ms');
  if (res) check(job, res, 'circle');
  if (ms > 2500) fail('circle: too slow', ms);
}

// ---- non-symmetric sheet
{
  const job = {
    types: [{ rings: [[[0, 0], [50, 0], [0, 50]]] }],
    sheets: [{ rings: [[[0, 0], [300, 0], [300, 120], [150, 200], [0, 200]]] }],
    instances: [0, 1, 2, 3].map((id) => ({ id, t: 0 })),
    cfg: { spacing: 2, margin: 2 },
  };
  const t0 = Date.now();
  const res = RingPattern.solve(job, {});
  const ms = Date.now() - t0;
  console.log('non-symmetric:', res === null ? 'null' : 'NOT null', ms, 'ms');
  if (res !== null) fail('non-symmetric sheet should give null');
  if (ms > 200) fail('non-symmetric: slow', ms);
}

// ---- in the engine: a part with its own rotations (fabric: 0 and 180 degrees) never joins a ring, nor does any part when the job allows fewer than 4
{
  const NestCore = require('../js/nest-core.js'), L = [[0, 0], [260, 0], [260, 60], [90, 60], [90, 130], [0, 130]];
  const rings = (orient, rotations) => {
    const core = NestCore.create({ types: [{ rings: [L], area: 21900, orient }], sheets: [{ rings: [[[0, 0], [420, 0], [420, 420], [0, 420]]], area: 176400 }], counts: [8], cfg: { spacing: 0, margin: 0, rotations, trueShape: true, partInPart: true, tolerance: 0.1, sets: true, patterns: true } });
    return (core.patterns(3000) || []).filter((p) => p.name === 'ring');
  };
  const free = rings(undefined, 4), own = rings({ rotations: 2 }, 4), two = rings(undefined, 2);
  console.log('ring in the engine: free', free.length, 'own rotations', own.length, 'two rotations', two.length);
  if (!free.length) fail('a free part should still make a ring');
  if (own.length || two.length) fail('a ring turned a part to an angle that is not allowed');
}

console.log(bad ? 'FAIL ' + bad : 'OK ring');
process.exit(bad ? 1 : 0);
