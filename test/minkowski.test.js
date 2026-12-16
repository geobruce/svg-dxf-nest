// The convolution Minkowski sums (full convolution and convex pieces) must match Clipper's
// own Minkowski on random star-shaped / concave polygons, including ones with parallel edges.
const CL = require('../lib/clipper.js');
const M = require('../js/minkowski.js');

let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// star-shaped random polygon; grid = snap to a coarse grid (many parallel / axis-aligned edges)
function blob(n, r0, grid) {
  for (;;) {
    const p = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n, r = r0 * (0.4 + rnd() * 0.6);
      let x = r * Math.cos(a), y = r * Math.sin(a);
      if (grid) { x = Math.round(x / 500) * 500; y = Math.round(y / 500) * 500; }
      p.push({ X: Math.round(x), Y: Math.round(y) });
    }
    const c = M.clean(p);
    if (!c) continue;
    const s = CL.Clipper.SimplifyPolygon(c, CL.PolyFillType.pftNonZero); // simple input only
    if (s.length === 1 && Math.abs(CL.Clipper.Area(s[0]) - CL.Clipper.Area(c)) < 1) return c;
  }
}
const rect = (w, h) => M.clean([{ X: 0, Y: 0 }, { X: w, Y: 0 }, { X: w, Y: h }, { X: 0, Y: h }]);
const area = (ps) => ps.reduce((s, p) => s + CL.Clipper.Area(p), 0);
function reference(A, B) { // A (+) B with Clipper: boundary sweep plus both fillings
  const c = new CL.Clipper();
  c.AddPaths(CL.Clipper.Minkowski(B, A, true, true), 0, true);
  c.AddPath(A.map((q) => ({ X: q.X + B[0].X, Y: q.Y + B[0].Y })), 0, true);
  c.AddPath(B.map((q) => ({ X: q.X + A[0].X, Y: q.Y + A[0].Y })), 0, true);
  const o = []; c.Execute(CL.ClipType.ctUnion, o, 1, 1); return o;
}
function xor(a, b) { const c = new CL.Clipper(); c.AddPaths(a, 0, true); c.AddPaths(b, 1, true); const o = []; c.Execute(CL.ClipType.ctXor, o, 1, 1); return Math.abs(area(o)); }

let bad = 0, n = 0;
const cases = [];
for (let k = 0; k < 25; k++) cases.push([blob(8 + (k % 7) * 4, 5000, k % 3 === 0), blob(6 + (k % 5) * 5, 3000, k % 4 === 0)]);
cases.push([rect(4000, 3000), rect(1000, 2000)], [rect(4000, 3000), blob(20, 2000, true)]);
for (const [A, B] of cases) {
  n++;
  const ref = reference(A, B);
  const conv = M.sumConv(A, B);
  const pcs = M.sum(A, B);
  const tolArea = 1e-5 * Math.abs(area(ref)) + 50; // rounding slivers
  if (!conv) { bad++; console.log('case', n, 'convolution gave up'); } else if (xor(ref, conv) > tolArea) { bad++; console.log('case', n, 'convolution differs by', xor(ref, conv)); }
  // convex pieces are only the fallback; cleaning near-collinear points costs it a few um2 more
  if (!pcs) { bad++; console.log('case', n, 'pieces gave up'); } else if (xor(ref, pcs) > 4 * tolArea) { bad++; console.log('case', n, 'pieces differ by', xor(ref, pcs)); }
}
console.log(bad ? `FAIL ${bad}` : `OK minkowski (${n} cases)`);
process.exit(bad ? 1 : 0);
