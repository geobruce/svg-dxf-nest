/* Clipper2 next to clipper.js: the same areas, no points in the middle of straight edges, small calculations left to clipper.js, and only for parts where it pays. */
'use strict';
const assert = require('assert'), CL = require('../lib/clipper'), Core = require('../js/nest-core'), Lab = require('../js/search-lab');
const area = (ps) => ps.reduce((s, p) => s + CL.Clipper.Area(p), 0), P = (l) => l.map(([X, Y]) => ({ X, Y }));
const disc = (x, y, r, n) => Array.from({ length: n }, (_, i) => ({ X: Math.round(x + r * Math.cos(2 * Math.PI * i / n)), Y: Math.round(y + r * Math.sin(2 * Math.PI * i / n)) }));
const old = (a, b, op, f) => { const c = new CL.Clipper(), o = new CL.Paths(); c.AddPaths(a, 0, true); c.AddPaths(b, 1, true); c.Execute(op, o, f === undefined ? 1 : f, f === undefined ? 1 : f); return o; };
(async () => {
  let calls = 0;
  const raw = await Lab.clipper(), quick = Core.quickClip((...a) => { calls++; return raw(...a); }), D = CL.ClipType.ctDifference;
  const sheet = [P([[0, 0], [600000, 0], [600000, 400000], [0, 400000]])];
  quick(sheet, [P([[0, 0], [1000, 0], [1000, 1000], [0, 1000]])], D); assert.strictEqual(calls, 0, 'a small one stays with clipper.js');
  let a = sheet, b = sheet;
  for (let k = 0; k < 25; k++) { // cut on and on from what is left, as the engine does
    const cut = [disc(40000 + (k * 97000) % 560000, 30000 + (k * 61000) % 340000, 30000 + 900 * k, 90)];
    a = old(a, cut, D); b = quick(b, cut, D);
    assert.ok(Math.abs(area(a) - area(b)) < 2e-5 * area(a), k + ': ' + area(a) + ' ' + area(b));
  }
  assert.ok(calls > 20);
  for (const r of b) r.forEach((q, i) => { const p = r[(i + r.length - 1) % r.length], n = r[(i + 1) % r.length]; if (i) assert.ok(!(p.X === q.X && q.X === n.X && (q.Y - p.Y) * (n.Y - q.Y) > 0), 'no point in the middle of an edge'); });
  const box = [[0, 0], [90, 0], [90, 50], [0, 50]], round = Array.from({ length: 40 }, (_, i) => [50 * Math.cos(i / 40 * 2 * Math.PI), 50 * Math.sin(i / 40 * 2 * Math.PI)]);
  const comb = [[0, 0]]; for (let i = 0; i < 10; i++) comb.push([i * 10, 5], [i * 10 + 5, 5], [i * 10 + 5, 0], [i * 10 + 10, 0]); comb.push([100, 50], [0, 50]);
  assert.ok(Core.quickPays([{ rings: [round] }], [3]) && !Core.quickPays([{ rings: [box] }], [3]) && !Core.quickPays([{ rings: [comb] }], [3]));
  assert.ok(!Core.quickPays([{ rings: [round] }, { rings: [box] }], [1, 50]) && Core.quickPays([{ rings: [round] }, { rings: [box] }], [50, 1]), 'by the number of copies');
  console.log('quick-clip: ok');
})().catch((e) => { console.error(e); process.exit(1); });
