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
console.log(bad ? 'separate-speed: ' + bad + ' FAILED' : 'separate-speed: ok (cost diff ' + worst.toExponential(1) + ', separate ' + ra + ', pos diff ' + dpos + ')');
process.exit(bad ? 1 : 0);
