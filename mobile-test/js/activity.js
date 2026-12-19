/* What the search is doing right now, for the "What is happening now" panel. Pure logic (no DOM): the app feeds it what the
 * engine really reports (phases, sparrow tasks, new best layouts) and draws what it holds.
 *
 *   const A = Activity.create({cap: 200})
 *   A.set(lane, {key, params})   a lane's current activity (lanes: 'prepare', 'search', 'compact', 'sp0', 'sp1', ...);
 *                                setting the same activity again changes nothing
 *   A.clear(lane) / A.clearLanes() / A.reset()   (reset also empties the log: a new start)
 *   A.now()  -> [{key, params, n}]  the activities, equal ones (same key and params) merged: n lanes do it
 *   A.add(t, key, params, kind, by)  a log line (t: run time in s; kind 'info' | 'ok' | 'fail'; by: who found it);
 *                                a 'fail' equal to the one before it is collapsed into it (count + 1); so are 'log.better' lines
 *                                one after the other (the first one's from, the last one's to), and so are 'log.compacted' lines of one sheet
 *   A.log() -> [{t, key, params, kind, by, count}]  oldest first, at most cap lines
 *   A.rev   counts every change, so a drawing only has to happen when it moved
 * Entries hold a key and parameters, never text, so a language switch can draw them again.
 *
 *   Activity.diff(oldLayout, newLayout, ctx) -> [{key, params, kind}]   what a new best layout changed, per sheet, for the log.
 *     ctx: {cover(sheet, isLast) -> % of the sheet used (the number the sheet label shows), used(sheet) -> mm used along the
 *     gravity direction, util(layout) -> % material use}. Sheets are matched by position (the number in the drawing).
 *   Activity.fmtTime(s) -> 'm:ss' */
(function (root) {
  'use strict';
  const LANE_ORDER = { prepare: 0, search: 1, compact: 2 };
  const laneRank = (l) => (l in LANE_ORDER ? LANE_ORDER[l] : 3 + (parseInt(String(l).replace(/\D/g, ''), 10) || 0));
  const sig = (key, params) => key + '|' + JSON.stringify(params || {});

  function create(opts) {
    const cap = opts && opts.cap > 0 ? opts.cap | 0 : 200;
    const lanes = new Map(); // lane -> {key, params}
    let log = [];
    const A = { rev: 0 };
    A.set = (lane, act) => {
      const old = lanes.get(lane);
      if (!act) { if (old) { lanes.delete(lane); A.rev++; } return; }
      if (old && sig(old.key, old.params) === sig(act.key, act.params)) return;
      lanes.set(lane, { key: act.key, params: act.params || {} });
      A.rev++;
    };
    A.clear = (lane) => A.set(lane, null);
    A.clearLanes = () => { if (lanes.size) { lanes.clear(); A.rev++; } };
    A.reset = () => { lanes.clear(); log = []; A.rev++; };
    A.has = (lane) => lanes.has(lane);
    A.now = () => {
      const out = [], at = new Map();
      for (const [lane, a] of [...lanes].sort((x, y) => laneRank(x[0]) - laneRank(y[0]) || (x[0] < y[0] ? -1 : 1))) {
        const s = sig(a.key, a.params), i = at.get(s);
        if (i === undefined) { at.set(s, out.length); out.push({ key: a.key, params: a.params, n: 1 }); } else out[i].n++;
      }
      return out;
    };
    A.add = (t, key, params, kind, by) => {
      kind = kind || 'info';
      const last = log[log.length - 1];
      // layouts that are better one after the other (the search at its start) are one line: from the first to the latest; so is a sheet
      // that gets a little shorter again and again (sparrow squeezing it): from the first length to the last. The two kinds may alternate.
      if (key === 'log.better' || key === 'log.compacted') {
        const same = (e) => e.key === key && (key === 'log.better' || e.params.sheet === params.sheet);
        let hit = null;
        for (let i = log.length - 1; i >= 0 && i > log.length - 5; i--) {
          const e = log[i];
          if (e.by !== (by || null) || (e.key !== 'log.better' && e.key !== 'log.compacted')) break;
          if (same(e)) { hit = e; break; }
        }
        if (hit) {
          hit.params = key === 'log.better' ? { from: hit.params.from, utilFrom: hit.params.utilFrom, to: params.to, utilTo: params.utilTo } : { sheet: params.sheet, n: params.n, fromMm: hit.params.fromMm, toMm: params.toMm };
          hit.count++; hit.t = t; A.rev++;
          return;
        }
      }
      if (kind === 'fail' && last && last.kind === 'fail' && sig(last.key, last.params) === sig(key, params)) { last.count++; last.t = t; A.rev++; return; }
      log.push({ t, key, params: params || {}, kind, by: by || null, count: 1 });
      if (log.length > cap) log.splice(0, log.length - cap);
      A.rev++;
    };
    A.log = () => log;
    return A;
  }

  const fmtTime = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  /* What a new best layout changed compared to the one before. A layout that is wholly different (the search found another way,
   * most parts on another sheet) gets one line. Otherwise per sheet: parts added, parts exchanged, a sheet that got shorter,
   * and for the layout as a whole: sheets less, parts that could be placed now. Coverage and used length come from ctx, i.e. the
   * numbers the drawing shows. Parts moving away from the last sheet are not a loss: its used length is what counts there. */
  function diff(a, b, ctx) {
    const ids = (s) => new Set(s.placements.map((p) => p.id));
    const out = [];
    if (!a) {
      out.push({ key: 'log.first', params: { sheets: b.sheets.length, util: ctx.util(b) }, kind: 'info' });
      return out;
    }
    const nA = a.sheets.length, nB = b.sheets.length, n = Math.min(nA, nB);
    const setA = a.sheets.map(ids), setB = b.sheets.map(ids);
    const where = new Map(); // part id -> sheet index in the old layout
    setA.forEach((s, i) => { for (const id of s) where.set(id, i); });
    let moved = 0, placed = 0;
    setB.forEach((s, i) => { for (const id of s) { placed++; if (where.get(id) !== i) moved++; } });
    if (moved > Math.max(8, 0.35 * placed)) {
      out.push({ key: 'log.better', params: { from: nA, to: nB, utilFrom: ctx.util(a), utilTo: ctx.util(b) }, kind: 'ok' });
      return out;
    }
    const lines = [], better = { key: 'log.better', params: { from: nA, to: nB, utilFrom: ctx.util(a), utilTo: ctx.util(b) }, kind: 'ok' };
    // the last sheet is to be emptied: there the used length counts, not the coverage (unless sheets or parts came in)
    const same = nA === nB && (a.unplaced || []).length === (b.unplaced || []).length;
    for (let i = 0; i < n; i++) {
      let add = 0, gone = 0;
      for (const id of setB[i]) if (!setA[i].has(id)) add++;
      for (const id of setA[i]) if (!setB[i].has(id)) gone++;
      const sheet = i + 1;
      if (same && i === nB - 1) {
        if (add > gone) return [better]; // (parts went to the last sheet: a rearrangement, not a step forward per sheet)
        const u0 = ctx.used(a.sheets[i]), u1 = ctx.used(b.sheets[i]);
        if (u1 < u0 - 0.5) lines.push({ key: gone > add ? 'log.emptied' : 'log.compacted', params: { sheet, n: gone - add, gone: gone - add, fromMm: u0, toMm: u1 }, kind: 'ok' });
      } else if (add > 0) {
        const from = ctx.cover(a.sheets[i], i === nA - 1), to = ctx.cover(b.sheets[i], i === nB - 1);
        if (to > from) lines.push({ key: gone > 0 ? 'log.exchanged' : 'log.added', params: { sheet, n: add, gone, from, to }, kind: 'ok' });
      }
    }
    if (nB < nA) lines.push({ key: 'log.sheetsLess', params: { n: nA - nB, from: nA, to: nB }, kind: 'ok' });
    const unA = new Set(a.unplaced || []);
    let now = 0;
    for (const id of unA) if (!(b.unplaced || []).includes(id)) now++;
    if (now > 0) lines.push({ key: 'log.nowPlaced', params: { n: now }, kind: 'ok' });
    if (!lines.length) lines.push(better);
    return lines;
  }

  const Activity = { create, diff, fmtTime };
  if (typeof module !== 'undefined' && module.exports) module.exports = Activity;
  else root.Activity = Activity;
})(typeof self !== 'undefined' ? self : this);
