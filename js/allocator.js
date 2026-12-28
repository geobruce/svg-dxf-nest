/* Adaptive threads: which technique gets how many of the threads. Pure logic (no DOM, no workers), the same code in the app
 * (js/app.js) and in the benchmark (tools/sparrow-bench.js).
 *
 * The techniques are 'search' (genetic search and its compaction), 'separate' (js/separate.js, overlap and separate), 'sparrow'
 * (the strip packing solver) and 'fill' (js/sheet-fill.js, sheet-by-sheet filling); only those that can be used on the job are given. The rule: measure which one makes the fastest progress and
 * give it more threads; when it stalls, give more to the others.
 *
 *   const A = Allocator.create({techs: ['search', 'separate', 'sparrow'], total: 8, now: ms})
 *   A.start(now, layout)             begin measuring when the first layout exists (layout optional on resume)
 *   A.credit(tech, gain, ref, now)   the best fitness got better by `gain` (a positive number, ref: the best fitness before) and tech
 *                                    found it (layout.by; a compaction counts for the one whose layout it compacted)
 *   A.sample(now, busy)              thread time spent: busy = {tech: threads working right now}; call it every second or so
 *   A.update(now, work)              the targets {tech: threads}; work = {tech: false} for a technique that has nothing to try (it gets
 *                                    none, the others share its threads). Recomputed at most once a second.
 *   A.setTechs(list), A.setTotal(n)  a technique that is gone / more or fewer threads
 *   A.average(now)                   {tech: average number of busy threads since the start}
 *   A.rate(tech)                     the score: decayed gain per decayed thread-second
 *
 * Score = fitness gain (relative to the best fitness, one gain at most CAP of it) per thread-second, both decaying with a half-life of 15 s.
 * Choices (documented here because they decide the outcome):
 *  - Measuring starts with the first layout, and a single gain counts at most 10% of the best fitness: placing a part that had no place is a
 *    big gain and wins on its own, but the first seconds of the search (a first layout, then 20 better ones in a row) cannot hold the lead
 *    for minutes; after 30 s only a quarter of them is left, after a minute a sixteenth.
 *  - Every technique that has something to try keeps at least one thread (with fewer threads than techniques the best one keeps one and the
 *    others take turns, every 6 s; with a single thread all take turns); the rest is shared in proportion to the score. A technique that has found nothing for 12 s counts as
 *    stalled: its share goes down by a quarter of the threads per step (a step is a second), to the others. A technique that has not been
 *    stalled gets at least a tenth of the leader's score as its weight, so it is not starved by one good minute of another. When every
 *    technique has stalled (or none has found anything yet) the shares are equal and the odd thread goes round, so each one gets turns.
 *  - The search normally keeps all threads for the first 2 s. With at least five sheets and four parts on the last one,
 *    a complete layout can start all three techniques together for the first 12 s on four or more threads.
 *  - After startup, targets move by at most a quarter of the threads per step. Running work is never stopped for a change: the host only starts new work
 *    where the technique is below its target. */
(function (root) {
  'use strict';
  const HALF_LIFE = 15000, STALL = 12000, WARM = 2000, STEP_MS = 1000, ROTATE = 6000, CAP = 0.1, PRIOR = 2, FLOOR = 0.1;

  function create(opts) {
    let total = Math.max(1, opts.total | 0), techs = (opts.techs || ['search']).slice();
    const t0 = opts.now || 0;
    const S = new Map();
    const state = (t, now) => {
      let s = S.get(t);
      if (!s) S.set(t, (s = { gain: 0, ts: 0, spent: 0, lastGain: -Infinity, since: now, target: t === 'search' ? total : 0, on: false }));
      return s;
    };
    for (const t of techs) state(t, t0);
    let last = t0, startAt = null, lastUpdate = -Infinity, targets = {};
    const A = {};
    const decay = (now) => {
      const dt = now - last;
      if (dt <= 0) return;
      const f = Math.pow(0.5, dt / HALF_LIFE);
      for (const s of S.values()) { s.gain *= f; s.ts *= f; }
      last = now;
    };
    let spread = false;
    A.start = (now, layout) => {
      if (startAt !== null) return;
      startAt = last = now;
      for (const s of S.values()) s.since = now;
      // On a complete multi-sheet job with a substantial tail, try moving
      // several parts concurrently while the first generation finishes.
      spread = layout && !layout.unplaced.length && layout.sheets.length >= 5 &&
        layout.sheets[layout.sheets.length - 1].placements.length >= 4;
      if (spread) lastUpdate = -Infinity;
    };
    A.credit = (tech, gain, ref, now) => {
      if (startAt === null || !(gain > 0)) return;
      decay(now);
      const s = state(tech, now);
      s.gain += Math.min(CAP, gain / Math.max(1, Math.abs(ref)));
      s.lastGain = now;
    };
    A.sample = (now, busy) => {
      const dt = now - last;
      if (startAt !== null && dt > 0) for (const t of techs) { const s = state(t, now), b = (busy && busy[t]) || 0; s.ts += b * dt / 1000; s.spent += b * dt; }
      else if (dt > 0) for (const t of techs) { const s = state(t, now); s.spent += ((busy && busy[t]) || 0) * dt; }
      decay(now);
      last = now;
      spBusy = !!(busy && busy.sparrow); nestBusy = !!busy && (busy.search > 0 || busy.separate > 0 || busy.fill > 0);
    };
    A.rate = (t) => { const s = S.get(t); return s ? s.gain / (s.ts + PRIOR) : 0; };
    A.setTechs = (list) => { techs = list.slice(); for (const t of techs) state(t, last); };
    A.total = () => total;
    /* One thread: the techniques take turns, sparrow first (it finds most there). A turn is 6 s of work, or one run of sparrow; while a run
     * that was started goes on, the turn of the next one has not begun. The first run is short, the later ones have time to fit more. */
    let turn = 0, turnAt = null, runs = 0, spBusy = false, nestBusy = false;
    A.turnSeconds = () => (runs <= 1 ? 15 : 30);
    const oneTurn = (now, active) => {
      const seq = ['sparrow', 'search', 'separate', 'fill'].filter((t) => active.includes(t));
      if (turnAt === null) { turnAt = now; runs = 1; }
      const cur = seq[turn % seq.length];
      if (spBusy) { if (cur !== 'sparrow') { turnAt = now; return cur; } turn++; turnAt = now; return seq[turn % seq.length]; } // (its run has started: the next one is up when it ends)
      if (cur === 'sparrow' && nestBusy) turnAt = now; // (the nesting worker is still finishing something: its turn has not begun)
      if (now - turnAt >= ROTATE) { turn++; turnAt = now; if (seq[turn % seq.length] === 'sparrow') runs++; }
      return seq[turn % seq.length];
    };
    A.setTotal = (n) => { total = Math.max(1, n | 0); lastUpdate = -Infinity; };
    A.average = (now) => { const out = {}, el = Math.max(1, now - t0); for (const t of techs) out[t] = state(t, now).spent / el; return out; };
    A.targets = () => Object.assign({}, targets);
    A.update = (now, work) => {
      if (now - lastUpdate < STEP_MS && Object.keys(targets).length) return A.targets();
      lastUpdate = now;
      decay(now);
      const active = techs.filter((t) => !work || work[t] !== false || t === 'search');
      const out = {};
      for (const t of techs) out[t] = 0;
      if (spread && total >= 4 && now < startAt + STALL &&
          active.includes('search') && active.includes('separate') && active.includes('sparrow')) {
        out.separate = Math.floor(total / 2);
        out.sparrow = Math.floor(total / 4);
        out.search = total - out.separate - out.sparrow;
        if (active.includes('fill')) { // sheet filling takes its share from the other two that start wide
          out.fill = 1;
          if (out.separate > 1) out.separate--; else out.search--;
        }
        for (const t of techs) { const s = state(t, now); s.target = out[t]; s.on = out[t] > 0; }
        return (targets = out);
      }
      // the search has the threads alone while there is no layout and for the first moments after it
      if (startAt === null || now < startAt + WARM || active.length < 2) {
        out[active.includes('search') ? 'search' : active[0]] = total;
        for (const t of techs) { const s = state(t, now); s.target = out[t]; s.on = out[t] > 0; }
        return (targets = out);
      }
      for (const t of active) { const s = state(t, now); if (!s.on) { s.since = now; } }
      const rates = new Map(active.map((t) => [t, A.rate(t)])), leader = Math.max(...rates.values());
      const stalled = (t) => { const s = S.get(t); return now - Math.max(s.lastGain, s.since) > STALL; };
      const epoch = Math.floor((now - t0) / ROTATE);
      const order = active.slice().sort((a, b) => rates.get(b) - rates.get(a) || techs.indexOf(a) - techs.indexOf(b));
      if (total === 1) out[oneTurn(now, active)] = 1;
      else if (total < active.length) { // fewer threads than techniques: the best one keeps one, the others take turns
        const keep = total > 1 ? 1 : 0, rest = order.slice(keep), pick = order.slice(0, keep); // (one thread: all take turns)
        for (let i = 0; pick.length < total && i < rest.length; i++) pick.push(rest[(epoch + i) % rest.length]);
        for (const t of pick) out[t] = 1;
      } else {
        const n = active.length, surplus = total - n, want = new Map();
        const wt = new Map(active.map((t) => [t, stalled(t) || !(leader > 0) ? 0 : Math.max(rates.get(t), FLOOR * leader)]));
        const sum = [...wt.values()].reduce((a, b) => a + b, 0);
        if (sum > 0) { // in proportion to the scores, by largest remainder
          let given = 0;
          const parts = active.map((t) => { const x = surplus * wt.get(t) / sum; given += Math.floor(x); return { t, f: Math.floor(x), r: x - Math.floor(x) }; });
          parts.sort((a, b) => b.r - a.r || techs.indexOf(a.t) - techs.indexOf(b.t));
          for (let i = 0; given < surplus; i++, given++) parts[i % parts.length].f++;
          for (const p of parts) want.set(p.t, 1 + p.f);
        } else { // all stalled or nothing found yet: equal shares, the odd threads go round
          const base = Math.floor(surplus / n), odd = surplus - base * n;
          active.forEach((t) => want.set(t, 1 + base));
          for (let i = 0; i < odd; i++) { const t = active[(epoch + i) % n]; want.set(t, want.get(t) + 1); }
        }
        // smooth: at most a quarter of the threads per step
        const step = Math.max(1, Math.round(total / 4));
        for (const t of active) { const cur = S.get(t).target, w = want.get(t); out[t] = Math.max(1, cur + Math.max(-step, Math.min(step, w - cur))); }
        let sumT = active.reduce((a, t) => a + out[t], 0);
        while (sumT > total) { // take from the one that is furthest above what it should have
          const t = active.filter((x) => out[x] > 1).sort((a, b) => (out[b] - want.get(b)) - (out[a] - want.get(a)))[0];
          if (!t) break;
          out[t]--; sumT--;
        }
        while (sumT < total) { // give to the one that is furthest below
          const t = active.slice().sort((a, b) => (want.get(b) - out[b]) - (want.get(a) - out[a]))[0];
          out[t]++; sumT++;
        }
      }
      for (const t of techs) { const s = state(t, now); s.target = out[t]; s.on = out[t] > 0; }
      return (targets = out);
    };
    return A;
  }

  // the longest a sparrow run may take (seconds) while other techniques compete for the threads: 30, unless sparrow is clearly the leader (twice
  // the score of any other one that has threads) or alone; 0 = no limit. A single-mode run lasts 30 to 120 s, too slow to give way otherwise.
  function maxRun(A, targets) {
    const others = ['search', 'separate'].filter((t) => targets[t] > 0).map((t) => A.rate(t));
    if (!others.length) return A.total() === 1 ? A.turnSeconds() : 0; // (one thread: the others wait for their turn)
    const s = A.rate('sparrow');
    return s > 0 && s > 2 * Math.max(...others) ? 0 : 30;
  }

  /* sparrow has at most `max` workers: what its target has above that goes to the other two, so that no thread stands idle.
   * hasSep: overlap and separate has work. T: {search, separate, sparrow}; returns a new object. */
  function capSparrow(T, max, hasSep) {
    const over = Math.max(0, (T.sparrow || 0) - max);
    if (!over) return T;
    const sep = hasSep ? Math.ceil(over / 2) : 0;
    return Object.assign({}, T, { sparrow: max, separate: (T.separate || 0) + sep, search: (T.search || 0) + over - sep });
  }
  // sparrow gets `max` workers, taken from the technique that has most; every one that had a thread keeps one. Returns a new object.
  function leadSparrow(T, max) {
    const out = Object.assign({}, T);
    while (out.sparrow < max) {
      const t = ['search', 'separate', 'fill'].filter((k) => out[k] > 1).sort((a, b) => out[b] - out[a])[0];
      if (!t) break;
      out[t]--; out.sparrow++;
    }
    return out;
  }
  function phaseBudget(max, phase) {
    max = Math.max(1, max | 0);
    const p = phase || {};
    let target = p.preparing || p.paired ? 1 : p.stalled ? max : p.hasLayout ? Math.min(4, max) : Math.min(p.elapsedMs >= 4000 ? 4 : 2, max);
    if (p.previous != null && target > p.previous) target = p.previous + 1;
    return Math.max(1, Math.min(max, target));
  }
  /* The number of workers a visit starts with: half the logical cores, at most 8 (on a 32-thread PC the 102-part staircase took 22 s to
   * nine sheets with 8 and stayed at ten with 2; 16 only used more memory). memory: navigator.deviceMemory in GB, undefined where the
   * browser does not tell (Firefox, Safari): at most 4. Little memory or a touch device (phone, tablet): 2, as before. */
  function defaultWorkers(cores, memory, touch) {
    const most = touch || memory < 8 ? 2 : memory >= 8 ? 8 : 4;
    return Math.max(1, Math.min(most, Math.max(Math.min(2, cores - 1), Math.floor(cores / 2))));
  }
  const Allocator = { leadSparrow, capSparrow, create, defaultWorkers, maxRun, phaseBudget, HALF_LIFE, STALL, WARM, STEP_MS };
  root.Allocator = Allocator;
  if (typeof module !== 'undefined' && module.exports) module.exports = Allocator;
})(typeof self !== 'undefined' ? self : globalThis);
