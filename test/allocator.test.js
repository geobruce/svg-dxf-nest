// adaptive threads (js/allocator.js): the leader gets more, a stall hands threads over, the minimum is kept, few threads, a technique removed.
// A fake clock: nothing here waits.
const Allocator = require('../js/allocator.js');
let bad = 0;
const check = (ok, ...a) => { if (!ok) { bad++; console.log('FAIL', ...a); } return ok; };
const sum = (t) => Object.values(t).reduce((a, b) => a + b, 0);
{
  const d = Allocator.defaultWorkers;
  for (const [cores, memory, touch, want] of [[32, 32, false, 8], [16, 8, false, 8], [12, 8, false, 6], [8, 8, false, 4], [4, 8, false, 2], [2, 8, false, 1], [1, 8, false, 1],
    [32, undefined, false, 4], [4, undefined, false, 2], [16, 4, false, 2], [8, 8, true, 2], [6, undefined, true, 2]]) {
    check(d(cores, memory, touch) === want, 'default workers', cores, memory, touch, d(cores, memory, touch), 'not', want);
  }
}
{
  const T = { search: 4, separate: 3, fill: 1, sparrow: 2 }, l = Allocator.leadSparrow(T, 7);
  check(l.sparrow === 7 && sum(l) === 10 && l.search === 1 && l.separate === 1 && l.fill === 1, 'the lead takes threads, every technique keeps one', JSON.stringify(l));
  check(T.sparrow === 2 && Allocator.leadSparrow({ search: 1, separate: 0, fill: 1, sparrow: 1 }, 5).sparrow === 1, 'nothing to take: unchanged, the input too');
}
{
  const budget = Allocator.phaseBudget;
  check(budget(8, { preparing: true, stalled: true }) === 1, 'preparing uses one worker');
  check(budget(8, { paired: true, stalled: true }) === 1, 'paired work uses one worker');
  check(budget(8, { elapsedMs: 0 }) === 2, 'before layout starts with at most two');
  check(budget(8, { elapsedMs: 4000 }) === 4, 'long preparation allows four');
  check(budget(8, { hasLayout: true }) === 4, 'layout phase allows four');
  check(budget(8, { stalled: true }) === 8, 'stalled phase may use maximum');
  check(budget(8, { stalled: true, previous: 3 }) === 4, 'grows by one per tick');
  check(budget(3, { stalled: true }) === 3, 'never exceeds maximum');
}
{
  const A = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 8, now: 0 });
  check(A.update(0).search === 8, 'search builds the first layout');
  A.start(100, { sheets: Array(5).fill({ placements: Array(4) }), unplaced: [] });
  const T = A.update(100);
  check(T.separate === 4 && T.sparrow === 2 && sum(T) === 8, 'parallel fills start with a complete layout');
  check(A.update(1100, { separate: false }).separate === 0, 'skip unavailable fill tasks');
  const end = simulate(A, 2100, 20, (_, t) => t === 'search' ? 1000 : 0);
  check(end.search > end.separate && sum(end) === 8, 'adaptive allocation resumes');
}
// runs the allocator for `secs` seconds; gain(t, tech) -> fitness gain of that second (0: nothing found)
function simulate(A, from, secs, gain, work) {
  let T = null, tg = A.targets();
  for (let t = from; t < from + secs * 1000; t += 1000) {
    const busy = Object.assign({}, tg);
    A.sample(t, busy);
    for (const tech of Object.keys(tg)) { const g = gain(t, tech, tg[tech]); if (g > 0) A.credit(tech, g, 1e6, t); }
    tg = T = A.update(t, work);
  }
  return T;
}
{
  // 8 threads, three techniques; the first layout at t = 0
  const A = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 8, now: 0 });
  check(A.update(0).search === 8, 'before the first layout: the search has every thread');
  A.start(1000);
  let T = A.update(1500);
  check(T.search === 8, 'the first 2 s: the search keeps all threads', JSON.stringify(T));
  // separate finds something every second, the search a little less often, sparrow nothing
  T = simulate(A, 3000, 20, (t, tech, n) => (tech === 'separate' ? 2000 : tech === 'search' && (t / 1000) % 4 === 0 ? 1000 : 0));
  check(sum(T) === 8, 'the threads are all given out', JSON.stringify(T));
  check(T.separate > T.search && T.separate >= 3, 'the leader (separate) has the most threads', JSON.stringify(T));
  check(T.search >= 1 && T.sparrow >= 1 && T.separate >= 1, 'everyone keeps one thread', JSON.stringify(T));
  // separate stalls (no more gains for a while), the search keeps finding: the threads move to it, step by step
  let prev = T.separate, steps = 0, T2 = T;
  for (let t = 23000; t < 60000; t += 1000) {
    A.sample(t, T2); if ((t / 1000) % 2 === 0) A.credit('search', 3000, 1e6, t);
    T2 = A.update(t);
    if (T2.separate < prev) steps++;
    check(prev - T2.separate <= 2, 'smooth: at most a quarter of the threads per step', prev, T2.separate);
    prev = T2.separate;
  }
  check(T2.search > T2.separate && T2.search >= 4 && steps >= 2, 'a stall hands the threads over (in steps)', JSON.stringify(T2), steps);
  check(sum(T2) === 8 && T2.separate >= 1 && T2.sparrow >= 1, 'minimum kept', JSON.stringify(T2));
}
{
  // all stall: equal shares, the odd thread goes round
  const A = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 8, now: 0 });
  A.start(0);
  const seen = new Set();
  let T;
  for (let t = 1000; t < 120000; t += 1000) { A.sample(t, T || { search: 8 }); T = A.update(t); if (t > 90000) seen.add(Object.keys(T).find((k) => T[k] === 3) || ''); }
  check(sum(T) === 8 && Math.max(...Object.values(T)) - Math.min(...Object.values(T)) <= 1, 'all stalled: equal shares', JSON.stringify(T));
  check(seen.size >= 2, 'all stalled: the odd thread goes round', [...seen].join(','));
}
{
  // few threads: fewer than techniques
  const A = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 2, now: 0 });
  A.start(0);
  const got = new Set();
  let T;
  for (let t = 1000; t < 80000; t += 1000) {
    A.sample(t, T || { search: 2 }); if (t % 5000 === 0) A.credit('search', 100, 1e6, t);
    T = A.update(t);
    check(sum(T) === 2, 'two threads are given out', JSON.stringify(T));
    if (t > 3000) for (const k of Object.keys(T)) if (T[k] > 0) got.add(k);
  }
  check(got.has('search') && got.has('separate') && got.has('sparrow'), 'with fewer threads than techniques everyone gets turns', [...got].join(','));
  const B = Allocator.create({ techs: ['search', 'separate'], total: 1, now: 0 });
  B.start(0);
  const g1 = new Set();
  for (let t = 1000; t < 40000; t += 1000) { B.sample(t, { search: 1 }); const x = B.update(t); g1.add(Object.keys(x).find((k) => x[k] === 1)); }
  check(g1.size === 2, 'one thread: the two techniques take turns', [...g1].join(','));
  // whatever the scores do, nobody is passed over for longer than a round and a turn (on a real job the search once won every turn for a minute)
  let worst = 0;
  for (let seed = 1; seed <= 300; seed++) {
    let x = seed * 7919;
    const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, C = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 1, now: 0 }), seen = { search: 0, separate: 0, sparrow: 0 };
    C.start(0);
    let now1 = 'search';
    for (let t = 1000; t <= 90000; t += 1000) {
      C.sample(t, { [now1]: 1 }); seen[now1] = t;
      if (rnd() < 0.2) C.credit(['search', 'separate', 'sparrow'][Math.floor(rnd() * 3)], 1000 * rnd(), 1e5, t);
      const T1 = C.update(t); now1 = Object.keys(T1).find((k) => T1[k] === 1);
      for (const k of Object.keys(seen)) worst = Math.max(worst, t - seen[k]);
    }
  }
  check(worst <= 31000, 'one thread: nobody waits much longer than a round', worst + ' ms');
}
{
  // a technique with nothing to try gets none, a removed one is gone; one technique alone has everything
  const A = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 6, now: 0 });
  A.start(0);
  let T;
  for (let t = 1000; t < 30000; t += 1000) { A.sample(t, T || { search: 6 }); T = A.update(t, { separate: false }); }
  check(T.separate === 0 && sum(T) === 6 && T.search >= 1 && T.sparrow >= 1, 'no work: no threads, the others share them', JSON.stringify(T));
  A.setTechs(['search']);
  for (let t = 30000; t < 40000; t += 1000) { A.sample(t, T); T = A.update(t); }
  check(T.search === 6 && !T.sparrow, 'only the search is left: all threads', JSON.stringify(T));
  const S = Allocator.create({ techs: ['search'], total: 4, now: 0 });
  S.start(0);
  check(S.update(10000).search === 4, 'one technique alone');
  // one big gain (unplaced part) wins; the first seconds do not hold the lead
  const C = Allocator.create({ techs: ['search', 'separate', 'sparrow'], total: 8, now: 0 });
  C.start(0);
  let U;
  for (let t = 1000; t < 10000; t += 1000) { C.sample(t, U || { search: 8 }); C.credit('search', 5e5, 1e6, t); U = C.update(t); }
  for (let t = 10000; t < 70000; t += 1000) { C.sample(t, U); if (t % 3000 === 0) C.credit('sparrow', 2e3, 1e6, t); U = C.update(t); }
  check(U.sparrow >= U.search, 'the early gains of the search have decayed after a minute', JSON.stringify(U));
  const avg = C.average(70000);
  check(Math.abs(avg.search + avg.separate + avg.sparrow - 8) < 0.5, 'average threads add up to the total', JSON.stringify(avg));
}
console.log(bad ? bad + ' FAILED' : 'allocator: all ok');
process.exit(bad ? 1 : 0);
