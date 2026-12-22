// The speed-ups of the push step (pair NFP memo + box skip, unit-box grid, overlap flags) must not change what it decides: the cost on the same
// states, and a whole separate() run with the same seed, against the old code path (cfg._sepLegacy, hidden option for this test).
const NestCore = require('../js/nest-core.js');
const Sep = require('../js/separate.js');
let bad = 0;
const check = (ok, ...a) => { if (!ok) { bad++; console.log('FAIL', ...a); } };
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const types = [{ rings: [rect(60, 40)], area: 2400 }, { rings: [[[0, 0], [70, 0], [0, 50]]], area: 1750 }, { rings: [rect(30, 30)], area: 900 }];
const counts = [8, 8, 8];
const cfg = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: false, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5, fillHoles: true };
const sheets = [{ rings: [rect(400, 220)], area: 400 * 220, bbW: 400, bbH: 220 }];
function build(legacy) {
  const c = Object.assign({}, cfg); if (legacy) c._sepLegacy = true;
  const core = NestCore.create({ types, sheets, cfg: c, counts, seeds: [] });
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
  let tick = 0; const now = () => ++tick;
  const search = Sep.search(core, 0, 0, rnd, now, Sep.flagsOf(Object.assign({}, c, { sepSets: false })), null);
  const U = []; let r2 = 3; const rr = () => (r2 = (r2 * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
  let id = 0;
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) { const B = core.prepAt(t, 0, false); U.push({ id: id, t, B, x: Math.round(rr() * 340000), y: Math.round(rr() * 170000), ids: [id++], kids: [], list: null }); } });
  return { core, search, U, now: () => tick };
}
const A = build(true), N = build(false), n = A.U.length, W = new Float64Array(n * n).fill(1);
// Exercise the compiled path explicitly. The small test rectangles often
// have too few edges to cross the indexing threshold.
{
  const ring = Array.from({length:128}, (_,i) => ({
    X:Math.round(90000*Math.cos(i*Math.PI/64)), Y:Math.round(70000*Math.sin(i*Math.PI/64))
  }));
  const E = N.search.flat([ring]);
  N.core.cfg.wasmNearest = false;
  const js = Sep.search(N.core,0,0,Math.random,Date.now,Sep.flagsOf(cfg),null);
  for (let i=0; i<2000; i++) {
    const x = (i*1777)%240000-120000, y = (i*9239)%200000-100000;
    const v = N.search.depthG(E,x,y,i%2);
    check(v === js.depthG(E,x,y,i%2), 'WASM distance', i);
    if (v !== -Infinity && v !== Sep.GAP) check(N.search.nearest().every((q,k) => q === js.nearest()[k]), 'WASM closest point', i);
  }
  check(E._ix.offset > 0, 'WASM never ran');
}
let worst = 0;
for (let i = 0; i < n; i++) {
  const a = A.search.cost(A.U, i, A.U[i].B, A.U[i].x, A.U[i].y, Infinity, W, Infinity), b = N.search.cost(N.U, i, N.U[i].B, N.U[i].x, N.U[i].y, Infinity, W, Infinity);
  worst = Math.max(worst, Math.abs(a - b) / Math.max(1, Math.abs(a)));
}
check(worst < 1e-6, 'cost differs from the old code, relative', worst);
const ra = A.search.separate(A.U, Infinity, 20000, 30), rb = N.search.separate(N.U, Infinity, 20000, 30);
check(ra === rb, 'separate result differs', ra, rb);
let dpos = 0;
for (let i = 0; i < n; i++) dpos = Math.max(dpos, Math.abs(A.U[i].x - N.U[i].x), Math.abs(A.U[i].y - N.U[i].y), A.U[i].B === N.U[i].B || A.U[i].B.angle === N.U[i].B.angle ? 0 : 1e9);
check(dpos <= 1, 'positions differ after separate (um)', dpos);
// depth with the index against the plain one, on random points around real NFPs (and the sheet region)
{
  const G = Sep.GAP, S = N.search;
  let r = 12345; const rr = () => (r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
  let checked = 0, exactN = 0;
  const pairs = [];
  for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) for (const ang of [0, 90, 180, 270]) pairs.push([N.core.prepAt(a, 0, false), N.core.prepAt(b, ang, false)]);
  for (const [A, B] of pairs) {
    const E = S.flat(N.core.nfp(A, B));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < E.length; k += 2) { x0 = Math.min(x0, E[k]); x1 = Math.max(x1, E[k]); y0 = Math.min(y0, E[k + 1]); y1 = Math.max(y1, E[k + 1]); }
    for (let t = 0; t < 400; t++) {
      const x = x0 - 60000 + rr() * (x1 - x0 + 120000), y = y0 - 60000 + rr() * (y1 - y0 + 120000);
      const o = S.depth(E, x, y), ox = S.nearest()[0], oy = S.nearest()[1];
      for (const mode of [0, 1]) {
        const v = S.depthG(E, x, y, mode); checked++;
        const used = mode === 0 ? o > -G : o < G;
        if (used) { exactN++; if (Math.abs(v - o) > 1e-6 * Math.max(1, Math.abs(o)) || Math.hypot(S.nearest()[0] - ox, S.nearest()[1] - oy) > 1e-3 && Math.abs(Math.hypot(S.nearest()[0] - x, S.nearest()[1] - y) - Math.abs(o)) > 1e-3) check(false, 'depth value or nearest point differs', mode, o, v); }
        else if (mode === 0 ? !(v <= -G) : !(v >= G)) check(false, 'depth of a clear point is not clear', mode, o, v);
      }
    }
  }
  console.log('depth: ' + checked + ' points checked, ' + exactN + ' exact');
}
console.log(bad ? 'separate-speed: ' + bad + ' FAILED' : 'separate-speed: ok (cost diff ' + worst.toExponential(1) + ', separate ' + ra + ', pos diff ' + dpos + ')');
process.exit(bad ? 1 : 0);
