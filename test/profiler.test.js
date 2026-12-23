// js/profiler.js: statistics on known values, wrapping keeps results and `this`, exceptions are counted, self time, recursion, merging, off = no wrapping
const P = require('../js/profiler.js');
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const check = (ok, ...a) => { if (!ok) fail(...a); return ok; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const spin = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };

// off: nothing is wrapped
{
  const f = (x) => x + 1;
  check(P.fn('a', f) === f && !P.enabled(), 'off: fn returns the function itself');
  const o = { m() { return 1; } }, m0 = o.m;
  P.wrap(o, 'm');
  check(o.m === m0, 'off: wrap changes nothing');
  check(P.time('x', () => 7) === 7 && Object.keys(P.snapshot()).length === 0, 'off: time runs the function and records nothing');
}
P.enable();
P.reset();
// statistics on known values (add: a duration measured elsewhere)
{
  for (const v of [5, 1, 9, 3, 7]) P.add('known', v);
  const r = P.rows(P.snapshot()).find((x) => x.name === 'known');
  check(r.calls === 5 && r.total === 25 && r.min === 1 && r.max === 9 && r.avg === 5 && r.median === 5, 'stats: calls, total, min, max, average, median (odd)', JSON.stringify(r));
  P.add('even', 2); P.add('even', 4); P.add('even', 10); P.add('even', 20);
  check(P.rows(P.snapshot()).find((x) => x.name === 'even').median === 7, 'stats: median of an even count');
  check(P.rows(P.snapshot()).find((x) => x.name === 'known').phase === true, 'stats: add marks a phase');
}
// wrap: return value, this, arguments, exceptions
{
  P.reset();
  const obj = { k: 41, add(a, b) { return this.k + a + b; }, boom() { throw new Error('x'); } };
  P.wrap(obj, 'add', 'obj.add'); P.wrap(obj, 'boom', 'obj.boom');
  check(obj.add(1, 2) === 44, 'wrap: this, arguments and the return value are kept');
  let caught = null;
  try { obj.boom(); } catch (e) { caught = e; }
  check(caught && caught.message === 'x', 'wrap: the exception goes on');
  try { obj.boom(); } catch (e) { /* counted */ }
  const s = P.snapshot();
  check(s['obj.add'].calls === 1 && s['obj.boom'].calls === 2, 'wrap: calls counted, also the ones that throw', JSON.stringify(Object.keys(s).map((k) => [k, s[k].calls])));
  // the profile is balanced again after exceptions (self time still right)
  P.reset();
  const inner = P.fn('inner', () => { spin(5); });
  const outer = P.fn('outer', () => { spin(5); try { P.time('thrower', () => { spin(2); throw new Error('y'); }); } catch (e) { /* ok */ } inner(); });
  outer();
  const r = Object.fromEntries(P.rows(P.snapshot()).map((x) => [x.name, x]));
  check(near(r.outer.total, 12, 6) && near(r.outer.self, 5, 4) && near(r.inner.self, 5, 4) && near(r.thrower.total, 2, 2), 'self: the time of the functions it calls is not part of its own', JSON.stringify([r.outer, r.inner, r.thrower].map((x) => [x.name, +x.total.toFixed(1), +x.self.toFixed(1)])));
  check(near(r.outer.self + r.inner.self + r.thrower.self, r.outer.total, 0.5), 'self: the self times add up to the outer total');
  check(near(r.outer.pct + r.inner.pct + r.thrower.pct, 100, 0.01), '% of time: the shares add up to 100');
}
// recursion: total counted once, calls and per call numbers for every call
{
  P.reset();
  let fib;
  fib = P.fn('fib', (n) => { spin(0.2); return n < 2 ? n : fib(n - 1) + fib(n - 2); });
  check(fib(6) === 8, 'recursion: result kept');
  const r = P.rows(P.snapshot()).find((x) => x.name === 'fib');
  check(r.calls === 25, 'recursion: every call counted', r.calls);
  check(r.max >= r.median && r.median >= r.min && r.total <= r.max + 1e-6 + 0.001, 'recursion: total is the outermost call only', r.total, r.max);
}
// the sample is bounded, the median stays right
{
  P.reset();
  for (let i = 0; i < 5000; i++) P.add('many', i % 100);
  const s = P.snapshot().many, r = P.rows(P.snapshot()).find((x) => x.name === 'many');
  check(s.calls === 5000 && s.samples.length === 512, 'sample: bounded to 512', s.samples.length);
  check(near(r.median, 49.5, 12) && r.min === 0 && r.max === 99, 'sample: median close, min and max exact', r.median);
}
// merge of threads
{
  P.reset();
  const a = { f: { calls: 2, total: 10, self: 8, min: 3, max: 7, seen: 2, samples: [3, 7], phase: false } };
  const b = { f: { calls: 3, total: 30, self: 30, min: 1, max: 20, seen: 3, samples: [1, 9, 20], phase: false }, g: { calls: 1, total: 4, self: 4, min: 4, max: 4, seen: 1, samples: [4], phase: false } };
  const m = P.merge([a, null, b]);
  check(m.f.calls === 5 && m.f.total === 40 && m.f.self === 38 && m.f.min === 1 && m.f.max === 20 && m.f.samples.length === 5, 'merge: sums, min, max, samples', JSON.stringify(m.f));
  const r = P.rows(m);
  check(r[0].name === 'f' && near(r[0].pct, 100 * 38 / 42, 1e-9) && r[0].median === 7 && r[0].avg === 8, 'rows: sorted by self time, % of the merged self time, median of all samples', JSON.stringify(r[0]));
  const t = P.text(r);
  check(/function\s+calls/.test(t) && t.split('\n').length === 4, 'text: a header, a line and one row per function', t);
}
// the engine in debug mode (data.debug): its functions are measured, the layout is the same as without
{
  const NestCore = require('../js/nest-core.js');
  const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
  const data = (debug) => ({ types: [{ rings: [rect(40, 30)], area: 1200 }, { rings: [[[0, 0], [60, 0], [0, 40]]], area: 1200 }], sheets: [{ rings: [rect(200, 100)], area: 20000, bbW: 200, bbH: 100 }], cfg: { spacing: 2, margin: 3, rotations: 4, placement: 'gravity', sets: false }, counts: [4, 4], seeds: [], debug });
  const order = []; for (let i = 0; i < 8; i++) order.push({ id: i, t: i < 4 ? 0 : 1, r: 0 });
  P.reset();
  const a = NestCore.create(data(true)).evaluate(order, [0]);
  const snap = P.snapshot();
  for (const k of ['core.evaluate', 'core.placeOne', 'core.nfp', 'core.ifp', 'core.prepAt', 'core.finish', 'clipper.Execute']) check(snap[k] && snap[k].calls > 0, 'engine: ' + k + ' is measured', Object.keys(snap).join(' '));
  check(snap['core.evaluate'].calls === 1 && snap['core.nfp'].calls + snap['core.storedNfp'].calls >= snap['core.placeOne'].calls, 'engine: calls counted');
  P.disable();
  const b = NestCore.create(data(false)).evaluate(order, [0]);
  check(JSON.stringify(a.sheets.map((x) => x.placements.map((p) => [p.id, p.xi, p.yi, p.angle]))) === JSON.stringify(b.sheets.map((x) => x.placements.map((p) => [p.id, p.xi, p.yi, p.angle]))), 'engine: the same layout with and without the profiler');
  P.enable();
}
P.disable();
console.log(bad ? bad + ' FAILED' : 'profiler: all ok');
process.exit(bad ? 1 : 0);
