/* Parts that are locked in place: nothing moves them any more and the others are nested around them (also parts that were cut already).
 * The search does not know them: to every technique a locked part is a no-cut zone of its sheet, which becomes a sheet kind of its own.
 * On screen, in the export and in the reports they are parts like all others: `full` puts them back into a layout, `bare` takes them out.
 *
 * A lock: {item, holder, n, angle, flip, xi, yi}: a copy of part `item` on the n-th sheet with locked parts of the sheet entry `holder`,
 * posed as the engine does (microns). A job with locks: job.free = parts that may move (instances 0 .. free - 1); job.total = all;
 * sheetDefs[si].locked = the placements there, ids from `free` on. */
(function (root) {
  'use strict';
  const CL = typeof ClipperLib !== 'undefined' ? ClipperLib : require('../lib/clipper.js'), SC = 1000;
  const at = (p) => { const a = p.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), f = p.flip ? -1 : 1, x = p.xi / SC, y = p.yi / SC; return (q) => [c * f * q[0] - s * q[1] + x, s * f * q[0] + c * q[1] + y]; };
  const place = (rings, p) => rings.map((r) => r.map(at(p)));
  function box(rings) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const r of rings) for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; } return { x0, y0, x1, y1 }; }
  const toP = (r) => { const p = r.map((q) => ({ X: Math.round(q[0] * SC), Y: Math.round(q[1] * SC) })); return CL.Clipper.Orientation(p) ? p : p.reverse(); };

  const run = (subj, clip, type) => { const c = new CL.Clipper(), tree = new CL.PolyTree(); c.AddPaths(subj, CL.PolyType.ptSubject, true); if (clip && clip.length) c.AddPaths(clip, CL.PolyType.ptClip, true); c.Execute(type, tree, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero); return tree; };
  const flat = (tree) => CL.Clipper.PolyTreeToPaths(tree), U = CL.ClipType.ctUnion;
  function offset(paths, by, round) { const o = new CL.ClipperOffset(4, 0.002 * SC), g = new CL.Paths(); o.AddPaths(paths, round ? CL.JoinType.jtRound : CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); o.Execute(g, by * SC); return g; }
  // solid paths of placed rings [outer, holes...], `by` mm larger
  function solid(rings, by) {
    const p = flat(run([toP(rings[0])], rings.slice(1).filter((r) => r.length >= 3).map(toP), CL.ClipType.ctDifference));
    return by ? offset(p, by, by > 0) : p;
  }
  // paths as outlines without holes: a shape with a hole is cut in two through it, so that the hole stays open for other parts
  function pieces(paths) {
    const out = [], cut = (e, depth) => {
      if (!e.holes.length || depth > 60) { if (e.outer.length >= 3 && Math.abs(CL.Clipper.Area(e.outer)) > 100) out.push(e.outer.map((v) => [v.X / SC, v.Y / SC])); return; }
      const X = e.holes[0].map((v) => v.X), Xo = e.outer.map((v) => v.X), Y = e.outer.map((v) => v.Y), mid = Math.round((Math.min(...X) + Math.max(...X)) / 2);
      const x0 = Math.min(...Xo) - SC, x1 = Math.max(...Xo) + SC, y0 = Math.min(...Y) - SC, y1 = Math.max(...Y) + SC;
      for (const [a, b] of [[x0, mid], [mid, x1]]) for (const q of CL.JS.PolyTreeToExPolygons(run([e.outer].concat(e.holes), [[{ X: a, Y: y0 }, { X: b, Y: y0 }, { X: b, Y: y1 }, { X: a, Y: y1 }]], CL.ClipType.ctIntersection))) cut(q, depth + 1);
    };
    for (const e of CL.JS.PolyTreeToExPolygons(run(paths, null, U))) cut(e, 0);
    return out;
  }

  /* What the engine gets for a sheet with locked parts: {keepouts, gap}. Locked parts keep the part spacing, no-cut zones their own
   * distance (zoneGap, at least half the spacing); the engine knows one distance, so the ones that need more are made larger here.
   * Without any distance they are 0.01 mm smaller: parts that touch overlap by some microns once their places are rounded. */
  function sheetZones(keepouts, locked, spacing, zoneGap) {
    const gap = Math.max(Math.min(spacing, zoneGap), spacing / 2);
    return { gap, keepouts: [].concat(...(keepouts || []).map((r) => (zoneGap > gap ? pieces(solid([r], zoneGap - gap)) : [r])), ...locked.map((r) => pieces(solid(r, gap ? spacing - gap : -0.01)))) };
  }

  // ---------- layouts with and without the locked parts ----------
  const made = new WeakMap();
  // the layout as people see it: the locked parts on their sheets, a sheet with nothing else on it too. at[k]: where sheet k of the given one is
  function full(layout, job) {
    if (job && job.series) return root.Series.full(layout, job); // (a large series, js/series.js: no locked parts there)
    if (!layout || layout.locked || !job || !(job.total > job.free)) return layout;
    const hit = made.get(layout);
    if (hit && hit.of === job) return hit.full;
    const seen = new Set(), withThem = (s) => {
      const d = job.sheetDefs[s.si];
      if (!d.locked || seen.has(s.si)) return s;
      seen.add(s.si);
      const b = s.placements.length && s.bbMM ? { x0: s.bbMM.minX, y0: s.bbMM.minY, x1: s.bbMM.maxX, y1: s.bbMM.maxY } : { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }, l = d.lockedBox;
      const bbMM = { minX: Math.min(b.x0, l.x0), minY: Math.min(b.y0, l.y0), maxX: Math.max(b.x1, l.x1), maxY: Math.max(b.y1, l.y1) };
      return Object.assign({}, s, { bbMM, bb: { minX: bbMM.minX * SC, minY: bbMM.minY * SC, maxX: bbMM.maxX * SC, maxY: bbMM.maxY * SC }, placements: d.locked.concat(s.placements) });
    };
    const sheets = layout.sheets.map(withThem), alone = [];
    job.sheetDefs.forEach((d, si) => { if (d.locked && !seen.has(si)) alone.push(withThem({ si, placements: [] })); });
    const f = Object.assign({}, layout, { sheets: alone.concat(sheets), at: sheets.map((s, k) => k + alone.length), locked: true });
    made.set(layout, { of: job, full: f });
    return f;
  }
  // the layout as the engine knows it; keep: this sheet stays, also without any part that may move
  function bare(layout, job, keep) {
    if (layout && layout.series) return layout.base;
    if (!layout || !job || !(job.total > job.free || layout.filled)) return layout; // (filler parts, js/filler.js, have ids from job.total on)
    const b = Object.assign({}, layout, { sheets: layout.sheets.map((s) => Object.assign({}, s, { placements: s.placements.filter((p) => p.id < job.free) })).filter((s, k) => s.placements.length || k === keep) });
    delete b.locked; delete b.at; delete b.filled;
    return b;
  }

  /* The locks for a layout: every part for which pick(placement, sheet number) says so. */
  function from(layout, job, pick) {
    const list = [], next = new Map();
    layout.sheets.forEach((s, k) => {
      const l = s.placements.filter((p) => pick(p, k)), d = job.sheetDefs[s.si];
      if (!l.length) return;
      const n = next.get(d.holder) || 0; next.set(d.holder, n + 1);
      for (const p of l) list.push({ item: job.partItems[p.t].id, holder: d.holder, n, angle: p.angle, flip: !!p.flip, xi: p.xi, yi: p.yi });
    });
    return list;
  }
  /* The same layout for a job made with other locks (same parts and sheets), for the engine to check; null when it does not match.
   * pick as in `from`, the function the new locks were made with. */
  function carry(layout, job, to, pick) {
    const start = [], used = to.types.map(() => 0), next = new Map();
    { const c = to.types.map(() => 0); for (const i of to.instances) c[i.t]++; let n = 0; c.forEach((v, t) => { start.push(n); n += v; }); start.push(n); }
    const type = new Map(to.partItems.map((it, t) => [it.id, t])), sheets = [];
    let ok = true;
    layout.sheets.forEach((s, k) => {
      const h = job.sheetDefs[s.si].holder, some = s.placements.some((p) => pick(p, k)), n = some ? next.get(h) || 0 : null;
      if (some) next.set(h, n + 1);
      const si = to.sheetDefs.findIndex((d) => d.holder === h && (some ? d.n === n : !d.locked)), list = [];
      if (si < 0) { ok = false; return; }
      for (const p of s.placements) if (!pick(p, k)) {
        const t = type.get(job.partItems[p.t].id), id = t === undefined ? -1 : start[t] + used[t]++;
        if (t === undefined || id >= start[t + 1]) { ok = false; return; }
        list.push({ id, t, angle: p.angle, flip: !!p.flip, r: p.r, x: p.xi / SC, y: p.yi / SC, xi: p.xi, yi: p.yi });
      }
      if (list.length) sheets.push({ si, placements: list });
    });
    if (!ok) return null;
    const unplaced = [];
    to.types.forEach((_, t) => { for (let id = start[t] + used[t]; id < start[t + 1]; id++) unplaced.push(id); });
    return { sheets, unplaced };
  }

  root.Locks = { place, box, solid, sheetZones, full, bare, from, carry };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Locks;
})(typeof self !== 'undefined' ? self : globalThis);
