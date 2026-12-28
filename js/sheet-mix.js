/* Sheets of several sizes: which of them to use (cfg.sheetAuto, on until the user puts the sheets in an order of their own). A mix is a
 * number of sheets of every kind. The search tries the mixes with less sheet area than the best layout so far, the nearest first: each try
 * is one quick nesting with those sheets first and all others behind them, so that a mix that is too small still gives a whole layout.
 * The mix of a better layout becomes the queue of the job, which every technique then works with. */
(function (root) {
  'use strict';
  const CAP = 4000, TRIES = 6, QUIET = 150;
  function mulberry(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const usable = (job) => !!(job.cfg && job.cfg.sheetAuto) && new Set(job.queue).size > 1;

  function create(job, seed) {
    const rnd = mulberry((seed | 0) + 1), base = job.queue.slice(), kinds = [];
    for (const si of base) { const k = kinds.find((x) => x.si === si); if (k) k.n++; else kinds.push({ si, n: 1, area: job.sheets[si].area }); }
    const big = kinds.slice().sort((a, b) => b.area - a.area), need = job.instances.reduce((s, i) => s + (job.types[i.t].area || 0), 0);
    const areaOf = (list) => list.reduce((s, si) => s + job.sheets[si].area, 0);
    // the mix first, then what is left: small sheets first, a part that did not fit costs the least that way
    const queueOf = (first) => { const left = base.slice(), out = []; for (const si of first) { const i = left.indexOf(si); if (i >= 0) { left.splice(i, 1); out.push(si); } } return out.concat(left.sort((a, b) => job.sheets[a].area - job.sheets[b].area)); };
    // whole lists to begin with: the largest first, the smallest first, every kind first
    const openers = [];
    for (const l of [big, big.slice().reverse()].concat(big.map((k) => [k].concat(big.filter((x) => x !== k))))) {
      const q = [].concat(...l.map((k) => Array(k.n).fill(k.si)));
      if (String(q) !== String(base) && !openers.some((o) => String(o) === String(q))) openers.push(q);
    }
    let list = null, limit = Infinity, since = 0;
    const tried = new Map();
    // every mix between the area of the parts and that of the best layout (only the CAP nearest to the best are kept)
    function mixes(max) {
      const out = []; let steps = 0;
      const walk = (i, area, n) => {
        if (++steps > 200000) return;
        if (i === big.length) { if (area >= need && area < max - 1e-6 * max) out.push({ area, key: n.join(), n: n.slice() }); return; }
        const most = Math.min(big[i].n, Math.floor((max - area) / big[i].area + 1e-9));
        for (let c = most; c >= 0; c--) { n[i] = c; walk(i + 1, area + c * big[i].area, n); }
        n[i] = 0;
      };
      walk(0, 0, big.map(() => 0));
      return out.sort((a, b) => b.area - a.area).slice(0, CAP);
    }
    const M = {
      // the next queue to try, or null (nothing cheaper left, or tried often enough)
      next(layout) {
        if (openers.length) return openers.shift();
        const area = areaOf(layout.sheets.map((s) => s.si));
        if (layout.unplaced && layout.unplaced.length) return null;
        if (!list || area < limit - 1e-6 * limit) { limit = area; list = mixes(area); since = 0; }
        if (!list.length || since >= QUIET) return null;
        let pick = null, low = Infinity;
        list.forEach((m, i) => { const t = tried.get(m.key) || 0, v = i + 3 * t; if (t < TRIES && v < low) { low = v; pick = m; } });
        if (!pick) return null;
        since++;
        const t = tried.get(pick.key) || 0;
        tried.set(pick.key, t + 1);
        const q = [].concat(...pick.n.map((c, i) => Array(c).fill(big[i].si)));
        if (t === 1) q.reverse();
        else if (t > 1) for (let i = q.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [q[i], q[j]] = [q[j], q[i]]; }
        return queueOf(q);
      },
      // a better layout: its sheets come first from now on (the queue changes in place, everything holds the same list)
      adopt(layout) { const q = queueOf(layout.sheets.map((s) => s.si)); if (q.length !== job.queue.length) return false; const other = String(q) !== String(job.queue); job.queue.splice(0, job.queue.length, ...q); return other; },
      base,
    };
    return M;
  }
  const SheetMix = { create, usable };
  root.SheetMix = SheetMix;
  if (typeof module !== 'undefined' && module.exports) module.exports = SheetMix;
})(typeof self !== 'undefined' ? self : globalThis);
