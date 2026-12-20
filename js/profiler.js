/* Profiler: how often a function is called and how long it takes (debug mode, see "Debug mode" in the advanced settings, ?debug=1).
 * Works in the page, in web workers and in Node. Off by default: nothing is wrapped while it is off, so normal runs cost nothing.
 *
 *   Profiler.enable() / disable() / enabled() / reset()
 *   Profiler.fn(name, f)          a timed copy of f (f itself when the profiler is off). Keeps `this`, arguments and the return value; a function that
 *                                 throws is counted and the exception goes on.
 *   Profiler.wrap(obj, key, name) obj[key] replaced by its timed copy (name defaults to key); returns obj
 *   Profiler.time(name, f)        runs f() once, timed (also when the profiler is off it just runs f)
 *   Profiler.add(name, ms)        a duration measured elsewhere (a phase of a function); it counts as a "phase": shown, but not part of the
 *                                 percentages (its time is already inside the function that contains it)
 *   Profiler.snapshot()           plain data {name: {calls, total, self, min, max, seen, samples, phase}}; sent between threads
 *   Profiler.merge([snapshot])    the numbers of several threads as one snapshot
 *   Profiler.rows(snapshot)       [{name, calls, total, self, pct, min, median, avg, max, phase}], most self time first
 *   Profiler.text(rows)           the rows as a fixed-width text table
 *
 * Numbers per function (ms): calls; total = time inside the function including what it calls (a recursive call inside the same function is not
 * counted twice); self = total less the time of the measured functions it calls (so the self times of all functions add up to the time that is
 * measured at all, and "% of time" is a share of that); min, max, average (total / calls) and median of the single calls (including recursive
 * calls). The median comes from a bounded random sample of 512 call times per function (reservoir sampling with its own small random generator,
 * so a seeded Math.random of the engine is not disturbed), exact up to 512 calls; merged snapshots keep at most 2048 samples. Timing a call
 * costs two clock reads; a function that is called millions of times per second will be seen slower than it is. */
(function (root) {
  'use strict';
  const RES = 512, MERGED = 2048;
  const clock = typeof performance !== 'undefined' && performance.now ? () => performance.now() : () => Date.now();
  let on = false, rs = 12345;
  const rand = () => { rs = (rs * 1103515245 + 12345) & 0x7fffffff; return rs / 0x80000000; };
  let stats = new Map();
  const kids = []; // child time of the running calls (the call stack, one number per call)
  let sp = 0;

  function get(name) {
    let S = stats.get(name);
    if (!S) stats.set(name, (S = { name, calls: 0, total: 0, self: 0, min: Infinity, max: 0, seen: 0, res: [], depth: 0, phase: false }));
    return S;
  }
  function sample(S, dt) {
    if (S.res.length < RES) S.res.push(dt);
    else { const j = Math.floor(rand() * (S.seen + 1)); if (j < RES) S.res[j] = dt; }
    S.seen++;
  }
  function record(S, dt, self, outer) {
    S.calls++;
    if (outer) S.total += dt;
    S.self += self;
    if (dt < S.min) S.min = dt;
    if (dt > S.max) S.max = dt;
    sample(S, dt);
  }
  function call(S, f, self, args) {
    S.depth++;
    kids[sp++] = 0;
    const t0 = clock();
    try { return f.apply(self, args); }
    finally {
      const dt = clock() - t0, c = kids[--sp];
      S.depth--;
      if (sp > 0) kids[sp - 1] += dt;
      record(S, dt, dt - c, S.depth === 0);
    }
  }
  function fn(name, f) {
    if (!on || typeof f !== 'function' || f.__profiled) return f;
    const S = get(name);
    const w = function () { return on ? call(S, f, this, arguments) : f.apply(this, arguments); }; // (off again: no measuring)
    w.__profiled = true;
    return w;
  }
  function wrap(obj, key, name) {
    if (!on || !obj || typeof obj[key] !== 'function') return obj;
    obj[key] = fn(name || key, obj[key]);
    return obj;
  }
  function time(name, f) {
    if (!on) return f();
    return call(get(name), f, undefined, []);
  }
  function add(name, ms) {
    if (!on) return;
    const S = get(name);
    S.phase = true;
    record(S, ms, ms, true);
  }

  function snapshot() {
    const out = {};
    for (const S of stats.values()) out[S.name] = { calls: S.calls, total: S.total, self: S.self, min: S.calls ? S.min : 0, max: S.max, seen: S.seen, samples: S.res.slice(), phase: S.phase };
    return out;
  }
  function merge(list) {
    const out = {};
    for (const snap of list) {
      if (!snap) continue;
      for (const name of Object.keys(snap)) {
        const s = snap[name], o = out[name];
        if (!o) { out[name] = { calls: s.calls, total: s.total, self: s.self, min: s.min, max: s.max, seen: s.seen, samples: s.samples.slice(), phase: !!s.phase }; continue; }
        o.calls += s.calls; o.total += s.total; o.self += s.self; o.seen += s.seen;
        if (s.calls && (!o.calls || s.min < o.min)) o.min = s.min;
        if (s.max > o.max) o.max = s.max;
        o.samples = o.samples.concat(s.samples);
        o.phase = o.phase || !!s.phase;
      }
    }
    for (const o of Object.values(out)) if (o.samples.length > MERGED) { const k = o.samples.length / MERGED; o.samples = Array.from({ length: MERGED }, (_, i) => o.samples[Math.floor(i * k)]); }
    return out;
  }
  function median(a) {
    if (!a.length) return 0;
    const s = a.slice().sort((x, y) => x - y), n = s.length;
    return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
  function rows(snap) {
    const names = Object.keys(snap || {});
    let sum = 0;
    for (const n of names) if (!snap[n].phase) sum += snap[n].self;
    return names.map((n) => {
      const s = snap[n];
      return { name: n, calls: s.calls, total: s.total, self: s.self, pct: sum > 0 ? 100 * s.self / sum : 0, min: s.calls ? s.min : 0, median: median(s.samples), avg: s.calls ? s.total / s.calls : 0, max: s.max, phase: !!s.phase };
    }).sort((a, b) => b.self - a.self || a.name.localeCompare(b.name));
  }
  const f3 = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toFixed(4));
  function text(list) {
    const head = ['function', 'calls', 'total ms', 'self ms', '% time', 'min', 'median', 'avg', 'max'];
    const body = list.map((r) => [r.name + (r.phase ? ' (phase)' : ''), String(r.calls), f3(r.total), f3(r.self), r.phase ? '-' : r.pct.toFixed(1), f3(r.min), f3(r.median), f3(r.avg), f3(r.max)]);
    const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
    const line = (c) => c.map((v, i) => (i === 0 ? v.padEnd(w[i]) : v.padStart(w[i]))).join('  ');
    return [line(head), line(w.map((n) => '-'.repeat(n)))].concat(body.map(line)).join('\n');
  }

  const Profiler = {
    enable() { on = true; }, disable() { on = false; }, enabled: () => on,
    reset() { stats = new Map(); sp = 0; },
    fn, wrap, time, add, snapshot, merge, rows, text, median,
  };
  root.Profiler = Profiler;
  if (typeof module !== 'undefined' && module.exports) module.exports = Profiler;
})(typeof self !== 'undefined' ? self : globalThis);
