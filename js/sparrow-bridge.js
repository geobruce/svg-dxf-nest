/* Bridge to the sparrow strip packing solver (lib/sparrow, WebAssembly; see js/sparrow-worker.js).
 *
 * sparrow packs polygons (outlines without holes, rotations from a list, never mirrored) into a strip of a given
 * height and makes it as short as it can. A plain rectangular sheet is such a strip, so this bridge turns the job of the
 * nesting engine into sparrow's input and sparrow's answer back into placements of the engine (which the engine then
 * checks and adopts: NestCore adopt). Pure functions, no DOM; works in Node and in workers.
 *
 *   reason(job)                  null when sparrow may be used, else why not (a short text)
 *   toInput(job, oris, layout)   {input, ctx, clearance, length, ...}: input is sparrow's JSON (an object), ctx is what
 *                                fromSolution needs. oris: the engine's orientation lists (core.oris). layout: the best
 *                                layout so far (an engine result) or null.
 *   fromSolution(solution, ctx)  sparrow's solution -> [{id, t, angle, flip, x, y}] in the pose of the engine (x, y in
 *                                integer microns, see NestCore adopt), or null when it does not match the input
 *   modeOf(job)                  'single' (all parts fit one rectangular sheet by area: the whole job is one strip), 'multi' (they
 *                                need several sheets: one sheet at a time) or null, with the reason
 *   solve / solveSheet / mergeSheet   one run of the solver in a worker (single mode, multi mode), and the merge of a finished
 *                                sheet into a layout that has changed meanwhile
 *   planTasks, newPlan, reportTask, createDriver   what multi mode works on, and the scheduling that the app (js/app.js) and the
 *                                benchmark (tools/sparrow-bench.js) share: pure functions, the host only sends messages
 * job = {types, sheets, queue, instances, cfg}: the engine's input (buildJob in js/app.js).
 *
 * The strip runs in the gravity direction of the job: 'gravity' along x, 'gravity-y' along y, 'box' along the long side
 * of the sheet. Its height is the usable height of the sheet (margin taken off both sides), plus twice the clearance:
 * sparrow keeps its outlines `clearance` from the strip edges as well as from each other, so the strip is wider by that and
 * the parts may sit exactly on the margin line. Along y the whole frame is turned by 90 degrees (a rotation, never a
 * mirror), so allowed angles and poses shift by that turn and come back exactly.
 *
 * What sparrow gets: one item per (part type, mirrored or not, allowed angles); the outline is the true outer outline
 * (mirrored when the part is mirrored in `layout`: sparrow cannot mirror, so a part that is mirrored there stays mirrored),
 * simplified outwards (it always contains the true outline) when it has many points.
 *
 * No-cut zones near the two ends of the strip (corners, short sides) are handled by one extra item, the key: a thin full-height spine
 * with a bump on each side per zone (the zone grown by its gap, swept sideways to the spine). sparrow may put the key anywhere; afterwards
 * the strip is unrolled at the spine: what lies right of it goes to the start of the sheet, what lies left of it to the end, so the bumps
 * sit exactly where the zones are (see zonesOf, buildKey, fromSolution). Zones elsewhere (their swept area is more than 3% of the sheet, or
 * the two ends overlap) are not supported: such a sheet is left to the nesting search. The engine checks every layout on the true outlines
 * and the real zones anyway (NestCore adopt: trueClear). Parts that lie in a hole of another part
 * in `layout` travel with the outermost such part ("contents") and keep their place relative to it, so the holes stay used;
 * their orientation must stay allowed whatever angle the host takes (grain, own rotation limits), which restricts the host's
 * angles, or gives that host an item of its own. Everything else, placed or not, is a loose part of its type. */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
  const GAh = root.GA || (typeof require !== 'undefined' ? require('./ga.js') : null);

  const MAX_ITEMS = 500;        // sparrow's limit: items, and demand in total
  const EXTRA = 0.004;          // mm on top of the spacing: the engine rounds to whole microns
  const SIMPLIFY_ABOVE = 60;    // outlines with more points than this are simplified
  const SIMPLIFY_TOL = 0.05;    // mm
  const SC = 1e4;               // clipper grid while simplifying: 0.1 micron
  // the key item for no-cut zones: spine thickness, how much shorter than the strip it is (it cannot move in y then), extra growth of a
  // zone, rings with more points are simplified, the swept area that may be wasted (share of the sheet), the reach of the zones at both ends
  const KEY = { spine: 0.2, slack: 0.02, extra: 0.03, simplify: 24, maxWaste: 0.03, maxReach: 0.8 };

  // ---------- affine maps [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f (as the engine's pose: mirror, turn, move) ----------
  const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const inv = (M) => { const det = M[0] * M[3] - M[2] * M[1]; const a = M[3] / det, b = -M[1] / det, c = -M[2] / det, d = M[0] / det; return [a, b, c, d, -(a * M[4] + c * M[5]), -(b * M[4] + d * M[5])]; };
  const app = (M, p) => [M[0] * p[0] + M[2] * p[1] + M[4], M[1] * p[0] + M[3] * p[1] + M[5]];
  const norm360 = (a) => { a = ((a % 360) + 360) % 360; return a >= 360 ? 0 : a; };
  const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
  // the pose of the engine: mirror x when flip, turn by angle, move by (x, y) mm
  function poseOf(angle, flip, x, y) {
    const r = angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return flip ? [-c, -s, -s, c, x, y] : [c, s, -s, c, x, y];
  }
  function decompose(M) {
    const flip = M[0] * M[3] - M[2] * M[1] < 0;
    return { flip, angle: norm360((flip ? Math.atan2(-M[1], -M[0]) : Math.atan2(M[1], M[0])) * 180 / Math.PI) };
  }
  const round3 = (v) => Math.round(v * 1000) / 1000;

  // ---------- geometry ----------
  const ringArea = (ring) => { let s = 0; for (let i = 0, n = ring.length; i < n; i++) { const a = ring[i], b = ring[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
  const netArea = (rings) => Math.abs(ringArea(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(ringArea(h)), 0);
  const bboxOf = (ring) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of ring) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; } return { x0, y0, x1, y1 }; };
  function inRing(pt, ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  function ptSeg(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy;
    let t = l2 > 0 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  /* The sheet as an axis-aligned rectangle {x0, y0, x1, y1}: 4 corners (any start, any direction, a closing point
   * repeated is fine), no holes; null otherwise. */
  function rectOf(sh) {
    if (!sh || !sh.rings || sh.rings.length !== 1) return null;
    const r = sh.rings[0].slice();
    if (r.length === 5 && r[0][0] === r[4][0] && r[0][1] === r[4][1]) r.pop();
    if (r.length !== 4) return null;
    const b = bboxOf(r), eps = 1e-6 * Math.max(1, b.x1 - b.x0, b.y1 - b.y0);
    if (!(b.x1 - b.x0 > 0 && b.y1 - b.y0 > 0)) return null;
    const hit = new Set();
    for (const p of r) {
      const ix = Math.abs(p[0] - b.x0) <= eps ? 0 : Math.abs(p[0] - b.x1) <= eps ? 1 : -1;
      const iy = Math.abs(p[1] - b.y0) <= eps ? 0 : Math.abs(p[1] - b.y1) <= eps ? 1 : -1;
      if (ix < 0 || iy < 0) return null;
      hit.add(ix * 2 + iy);
    }
    return hit.size === 4 ? b : null;
  }
  const clearanceOf = (cfg) => Math.max(0, +(cfg && cfg.spacing) || 0) + EXTRA + ((cfg && cfg.sparrowExtra) || 0);

  /* null when sparrow may be used on this job, else a short reason. Needs the setting, true shapes, a first sheet that is a
   * rectangle (no holes; no-cut zones only near its two ends, see zonesOf: sparrow packs a strip), room for the parts' material on it
   * (what the zones sweep is not counted), and 2 to 500 parts (sparrow's limit). The first sheet is where sparrow's layouts go: the best
   * layout of the job stays what it is otherwise. */
  function reason(job) {
    const cfg = job.cfg || {};
    if (cfg.sparrow === false) return 'switched off';
    if (cfg.trueShape === false) return 'bounding boxes only';
    if (!job.queue || !job.queue.length) return 'no sheet';
    const sh = job.sheets[job.queue[0]];
    const rc = rectOf(sh);
    if (!rc) return 'the first sheet is not a plain rectangle';
    const Z = zonesOf(job, job.queue[0]);
    if (Z && !Z.ok) return Z.why;
    const n = job.instances.length;
    if (n < 2) return 'fewer than 2 parts';
    if (n > MAX_ITEMS) return 'more than ' + MAX_ITEMS + ' parts';
    const m = Math.max(0, +cfg.margin || 0), W = rc.x1 - rc.x0 - 2 * m, H = rc.y1 - rc.y0 - 2 * m;
    if (!(W > 0 && H > 0)) return 'no usable area on the sheet';
    let total = 0;
    for (const t of job.types) if (!t.rings || !t.rings[0] || t.rings[0].length < 3) return 'a part has no outline';
    for (const i of job.instances) total += netArea(job.types[i.t].rings);
    if (total > W * H - (Z ? Z.area : 0)) return 'the parts need more than one sheet';
    return null;
  }
  /* Which way sparrow works on this job: {mode: 'single'} when reason(job) is null; {mode: 'multi'} when the parts need more than the
   * first sheet (by area: its usable area when it is a rectangle) and some sheet of the job is a rectangle sparrow can work on; else {mode: null, why}.
   * In multi mode the best layout of the job is improved one sheet at a time (see planTasks), so the job has no limit on parts, only
   * every sheet it works on (500 units). */
  function modeOf(job) {
    const why = reason(job);
    if (!why) return { mode: 'single' };
    const cfg = job.cfg || {};
    if (cfg.sparrow === false || cfg.trueShape === false || !job.queue || !job.queue.length || job.instances.length < 2) return { mode: null, why };
    if (job.types.some((t) => !t.rings || !t.rings[0] || t.rings[0].length < 3)) return { mode: null, why: 'a part has no outline' };
    const sh = job.sheets[job.queue[0]], m = Math.max(0, +cfg.margin || 0), rc = sheetRect(job, job.queue[0]);
    const cap = rc ? (rc.x1 - rc.x0 - 2 * m) * (rc.y1 - rc.y0 - 2 * m) - zoneArea(job, job.queue[0]) : +sh.area || Math.abs(ringArea(sh.rings[0]));
    let total = 0;
    for (const i of job.instances) total += netArea(job.types[i.t].rings);
    const all = !reasonAll(job); // (sheets of any shape: all sheets at once, also when there is only one)
    if (!(total > cap)) return all && (!sheetRect(job, job.queue[0]) || job.instances.length > MAX_ITEMS) ? { mode: 'multi' } : { mode: null, why };
    if (!all && !job.queue.some((si) => sheetRect(job, si))) return { mode: null, why: 'no sheet is a rectangle sparrow can work on' };
    return { mode: 'multi' };
  }
  /* The rectangle of a sheet sparrow can work on (a rectangle, room inside the margin, no-cut zones none or near its ends only), else null. */
  function sheetRect(job, si) {
    const sh = job.sheets[si], rc = sh && rectOf(sh), m = Math.max(0, +(job.cfg && job.cfg.margin) || 0);
    if (!rc || rc.x1 - rc.x0 - 2 * m <= 0 || rc.y1 - rc.y0 - 2 * m <= 0) return null;
    const Z = zonesOf(job, si);
    return Z && !Z.ok ? null : rc;
  }
  // as sheetRect, and no active no-cut zone at all: the sheets of the strip method (one long strip cut per sheet) and its rectQueue
  function plainRect(job, si) {
    const rc = sheetRect(job, si);
    return rc && !zonesOf(job, si) ? rc : null;
  }
  // the area (mm2) of sheet si that its no-cut zones take away from sparrow (what they sweep, see zonesOf); 0 without zones
  function zoneArea(job, si) {
    const Z = zonesOf(job, si);
    return Z && Z.ok ? Z.area : 0;
  }
  // as reason, for the units of one sheet (queue[0]) of a job that needs several: no area test
  function reasonSub(job) {
    const cfg = job.cfg || {};
    if (cfg.sparrow === false) return 'switched off';
    if (cfg.trueShape === false) return 'bounding boxes only';
    if (!job.queue || !job.queue.length) return 'no sheet';
    if (!sheetRect(job, job.queue[0])) return 'the sheet is not a rectangle sparrow can work on';
    if (!job.instances.length) return 'no parts';
    if (job.instances.length > MAX_ITEMS) return 'more than ' + MAX_ITEMS + ' parts on the sheet';
    for (const t of job.types) if (!t.rings || !t.rings[0] || t.rings[0].length < 3) return 'a part has no outline';
    return null;
  }

  // the strip: its direction, size and the map from the sheet's frame (mm) into the strip's
  function frameOf(job) { return frameFor(job, job.queue[0]); }
  function frameFor(job, si) {
    const cfg = job.cfg || {}, rc = rectOf(job.sheets[si]);
    const m = Math.max(0, +cfg.margin || 0), c = clearanceOf(cfg);
    const Wu = rc.x1 - rc.x0 - 2 * m, Hu = rc.y1 - rc.y0 - 2 * m;
    const alongY = cfg.placement === 'gravity-y' || (cfg.placement === 'box' && Hu > Wu);
    // along y: a turn by -90 degrees, (x, y) -> (y, -x): the strip's x is the sheet's y, the sheet's x runs across the strip
    const G = alongY ? [0, -1, 1, 0, -(rc.y0 + m - c), rc.x1 - m + c] : [1, 0, 0, 1, -(rc.x0 + m - c), -(rc.y0 + m - c)];
    return { alongY, qa: alongY ? -90 : 0, G, height: alongY ? Wu : Hu, length: alongY ? Hu : Wu, clearance: c, margin: m, rect: rc };
  }

  // ---------- outlines ----------
  function dpClosed(pts, tol) { // Douglas-Peucker on a closed ring (split at vertex 0 and the farthest one)
    const n = pts.length;
    let far = 0, fd = -1;
    for (let i = 1; i < n; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
    const keep = new Array(n).fill(false); keep[0] = keep[far] = true;
    const stack = [[0, far], [far, n]];
    while (stack.length) {
      const [s, e] = stack.pop();
      if (e - s < 2) continue;
      const A = pts[s], B = pts[e % n];
      let md = -1, mi = -1;
      for (let i = s + 1; i < e; i++) { const d = ptSeg(pts[i][0], pts[i][1], A[0], A[1], B[0], B[1]); if (d > md) { md = d; mi = i; } }
      if (md > tol) { keep[mi] = true; stack.push([s, mi], [mi, e]); }
    }
    return pts.filter((_, i) => keep[i]);
  }
  const toPath = (pts) => pts.map((p) => ({ X: Math.round(p[0] * SC), Y: Math.round(p[1] * SC) }));
  const pathsArea = (ps) => ps.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / (SC * SC);
  function growPath(path, d) {
    const o = new CL.ClipperOffset(3, 0.005 * SC);
    o.AddPath(path, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon);
    const r = new CL.Paths(); o.Execute(r, d * SC);
    r.sort((a, b) => Math.abs(CL.Clipper.Area(b)) - Math.abs(CL.Clipper.Area(a)));
    return r[0] ? [r[0]] : [];
  }
  function uncovered(origPath, polyPaths) { // area (mm2) of the original outline that the polygons do not cover
    const c = new CL.Clipper();
    c.AddPath(origPath, CL.PolyType.ptSubject, true);
    c.AddPaths(polyPaths, CL.PolyType.ptClip, true);
    const sol = new CL.Paths();
    c.Execute(CL.ClipType.ctDifference, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return pathsArea(sol);
  }
  function cleanRound(path) { // clipper path -> mm points on the 0.1 micron grid, no repeated points
    const out = [];
    for (const q of path) { const p = [q.X / SC, q.Y / SC]; const l = out[out.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push(p); }
    while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    return out;
  }
  /* A simpler polygon (within about SIMPLIFY_TOL) that contains the ring: Douglas-Peucker, then grown by the least amount
   * that covers the original again (bisection), checked on the rounded result; the ring itself when that leaves no point out, the convex hull when the ring crosses itself.
   * ring: counter-clockwise, no repeated points. */
  function simplifyOutward(ring) {
    let orig = toPath(ring);
    if (CL.Clipper.Area(orig) < 0) orig = orig.slice().reverse();
    const S = dpClosed(ring, SIMPLIFY_TOL);
    if (S.length < 3) return GAh.hull(ring);
    let sp = toPath(S); if (CL.Clipper.Area(sp) < 0) sp = sp.slice().reverse();
    const tolA = 1e-6;
    const ok = (d) => uncovered(orig, d > 0 ? growPath(sp, d) : [sp]) <= tolA;
    try {
      let hi = SIMPLIFY_TOL;
      while (!ok(hi) && hi < 5) hi *= 1.5;
      let lo = 0;
      if (ok(0)) hi = 0; else for (let i = 0; i < 14; i++) { const mid = (lo + hi) / 2; if (ok(mid)) hi = mid; else lo = mid; }
      let d = hi + 0.001;
      for (let k = 0; k < 20; k++) {
        const g = growPath(sp, d);
        const pts = g.length ? cleanRound(g[0]) : [];
        if (pts.length >= 3 && pts.length < ring.length && uncovered(orig, [toPath(pts)]) <= 1e-5) return pts;
        d += 0.002;
      }
    } catch (e) { /* the ring itself, or the hull, below */ }
    // nothing to leave out (a drawing of true corners only): the ring as it is; its hull would fill every notch
    const own = ring.map((p) => [Math.round(p[0] * SC) / SC, Math.round(p[1] * SC) / SC]);
    try { if (CL.Clipper.SimplifyPolygon(toPath(own), CL.PolyFillType.pftNonZero).length === 1) return own; } catch (e) { /* the hull */ }
    return GAh.hull(ring);
  }
  /* The outline sparrow gets for a part type: the true outer outline (x -> -x when flip), counter-clockwise, no repeated
   * points, simplified outwards when long, moved so that its box starts at (0, 0). {pts, min}: min is where the box started
   * (in the part's own coordinates, mirrored when flip), so a point q of the part (mirrored) lies at q - min in the item. */
  function outline(type, flip) {
    let ring = type.rings[0].map((p) => [flip ? -p[0] : p[0], p[1]]);
    const out = [];
    for (const p of ring) { const l = out[out.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) out.push(p); }
    while (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
    ring = out;
    if (ringArea(ring) < 0) ring.reverse();
    let pts = ring.length > SIMPLIFY_ABOVE ? simplifyOutward(ring) : ring.map((p) => [Math.round(p[0] * SC) / SC, Math.round(p[1] * SC) / SC]);
    if (ringArea(pts) < 0) pts = pts.slice().reverse();
    const b = bboxOf(pts);
    return { pts: pts.map((p) => [Math.round((p[0] - b.x0) * SC) / SC, Math.round((p[1] - b.y0) * SC) / SC]), min: [b.x0, b.y0] };
  }

  // ---------- no-cut zones near the ends: the key item ----------
  const orientCCW = (p) => (CL.Clipper.Orientation(p) ? p : p.slice().reverse());
  function clipPaths(subj, clip, type) {
    const c = new CL.Clipper();
    c.AddPaths(subj, CL.PolyType.ptSubject, true);
    if (clip.length) c.AddPaths(clip, CL.PolyType.ptClip, true);
    const sol = new CL.Paths();
    c.Execute(type, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    return sol;
  }
  const unionArea = (paths) => (paths.length ? pathsArea(clipPaths(paths, [], CL.ClipType.ctUnion)) : 0);
  /* The no-cut zones of sheet si for the strip, in the strip's frame (after F.G; u = x - clearance, so the usable area is [0, L] x [0, H]):
   * each zone grown by (keepout gap - clearance + 0.03) (the parts keep the clearance from the key; the 0.03 covers the key's play of
   * 0.02 in y), cut to u in [0, L], y in [0, H - 0.02]; a zone that is gone then (it lies in the margin) is ignored. A zone belongs to the end
   * it is nearer to; its bump is the convex hull of the zone and its projection on the spine (the key is the spine with the bumps of the
   * start zones on its right and of the end zones on its left). Cached per sheet object and the settings it depends on.
   *   null: no zones (or none that matters, or no usable sheet);
   *   {ok: false, why}: zones the key cannot stand for: what the bumps sweep without zones in it is more than 3% of the sheet, or the
   *      reaches of the start and the end zones together are 0.8 of the length or more;
   *   {ok: true, start, end (bump rings, spine = x from 0 to the spine thickness, counter-clockwise), area (swept by all bumps, mm2),
   *      areaStart (swept by the start bumps), endFrom (smallest u of the end zones, Infinity when there are none), nStart, nEnd, L, H}. */
  const zonesCache = new WeakMap();
  function zonesOf(job, si) {
    const sh = job.sheets[si];
    if (!sh || !sh.keepouts || !sh.keepouts.length) return null;
    const cfg = job.cfg || {}, key = [cfg.margin, cfg.spacing, cfg.keepoutGap, cfg.placement, sh.keepouts.length].join('|');
    let e = zonesCache.get(sh);
    if (!e || e.ko !== sh.keepouts || e.rings !== sh.rings) zonesCache.set(sh, (e = { ko: sh.keepouts, rings: sh.rings, by: new Map() }));
    if (!e.by.has(key)) e.by.set(key, computeZones(job, si));
    return e.by.get(key);
  }
  function computeZones(job, si) {
    const sh = job.sheets[si], cfg = job.cfg || {};
    const rings = sh.keepouts.filter((r) => r && r.length >= 3);
    if (!rectOf(sh) || !rings.length) return null;
    const F = frameFor(job, si), c = F.clearance, L = F.length, H = F.height, HH = H - KEY.slack, sp = KEY.spine;
    if (!(L > 0 && H > KEY.slack * 10)) return null;
    const kGap = cfg.keepoutGap != null && isFinite(cfg.keepoutGap) ? Math.max(0, +cfg.keepoutGap) : Math.max(+cfg.spacing || 0, +cfg.margin || 0);
    const grow = kGap - c + KEY.extra;
    const box = toPath([[0, 0], [L, 0], [L, HH], [0, HH]]);
    const zones = [];
    for (const r of rings) {
      let p = orientCCW(toPath(r.map((q) => { const t = app(F.G, q); return [t[0] - c, t[1] - c]; })));
      if (Math.abs(CL.Clipper.Area(p)) === 0) continue;
      if (grow !== 0) {
        const o = new CL.ClipperOffset(2, 0.005 * SC);
        o.AddPath(p, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
        const g = new CL.Paths(); o.Execute(g, grow * SC);
        g.sort((a, b) => Math.abs(CL.Clipper.Area(b)) - Math.abs(CL.Clipper.Area(a)));
        if (!g[0]) continue;
        p = orientCCW(g[0]);
      }
      const cut = clipPaths([p], [box], CL.ClipType.ctIntersection);
      cut.sort((a, b) => Math.abs(CL.Clipper.Area(b)) - Math.abs(CL.Clipper.Area(a)));
      if (!cut[0] || Math.abs(CL.Clipper.Area(cut[0])) / (SC * SC) < 1e-4) continue;
      const ring = cleanRound(orientCCW(cut[0]));
      if (ring.length >= 3) zones.push(ring);
    }
    if (!zones.length) return null;
    const start = [], end = [], startZ = [], endZ = [];
    let reachS = 0, reachE = 0, endFrom = Infinity;
    for (const z of zones) {
      const b = bboxOf(z), toStart = b.x0 <= L - b.x1, off = toStart ? sp + c : -c - L;
      const pts = [];
      for (const q of z) { pts.push([Math.round((q[0] + off) * SC) / SC, q[1]]); pts.push([sp / 2, q[1]]); }
      (toStart ? start : end).push(GAh.hull(pts));
      (toStart ? startZ : endZ).push(z);
      if (toStart) reachS = Math.max(reachS, b.x1); else { reachE = Math.max(reachE, L - b.x0); endFrom = Math.min(endFrom, b.x0); }
    }
    const bumps = start.concat(end).map((r) => toPath(r));
    const swept = unionArea(bumps), own = unionArea(startZ.concat(endZ).map((r) => toPath(r)));
    if (swept - own > KEY.maxWaste * L * H) return { ok: false, why: 'the sheet has no-cut zones away from its ends' };
    if (reachS + reachE >= KEY.maxReach * L) return { ok: false, why: 'the no-cut zones at the two ends of the sheet reach too far along it' };
    return { ok: true, start, end, area: swept, areaStart: unionArea(start.map((r) => toPath(r))), endFrom, nStart: startZ.length, nEnd: endZ.length, L, H, HH, c };
  }
  /* The key item for zones Z: the spine (sp thick, as high as the strip less the play) with the bumps of the start zones (useStart) and of the
   * end zones (useEnd), as one counter-clockwise ring that starts at (0, 0); null when that is not one simple ring. {pts, sL}: sL is where the
   * spine's left face lies in the item (the end bumps are left of it), its right face is at sL + spine. Rings with many points are simplified outwards. */
  function buildKey(Z, useStart, useEnd) {
    const k = (useStart ? 's' : '') + (useEnd ? 'e' : '');
    Z.keys = Z.keys || {};
    if (k in Z.keys) return Z.keys[k];
    const sp = KEY.spine, paths = [toPath([[0, 0], [sp, 0], [sp, Z.HH], [0, Z.HH]])];
    for (const r of (useStart ? Z.start : []).concat(useEnd ? Z.end : [])) paths.push(orientCCW(toPath(r.length > KEY.simplify ? simplifyOutward(r) : r)));
    const slab = toPath([[-1e5, 0], [1e5, 0], [1e5, Z.HH], [-1e5, Z.HH]]); // (simplifying grows a ring a little: not beyond the spine's height)
    const res = clipPaths(clipPaths(paths, [], CL.ClipType.ctUnion), [slab], CL.ClipType.ctIntersection);
    let out = null;
    if (res.length === 1 && CL.Clipper.Orientation(res[0])) {
      const x0 = Math.min(...res[0].map((q) => q.X)), y0 = Math.min(...res[0].map((q) => q.Y));
      const pts = cleanRound(res[0].map((q) => ({ X: q.X - x0, Y: q.Y - y0 })));
      if (pts.length >= 3 && y0 === 0 && ringArea(pts) > 0) out = { pts, sL: -x0 / SC };
    }
    Z.keys[k] = out;
    return out;
  }

  // ---------- the layout: which parts travel together ----------
  const grainOf = (v) => (v === null || v === undefined || v === '' || !isFinite(+v) ? null : +v);
  const mod180 = (a) => ((a % 180) + 180) % 180;
  function grainOkFor(job, t, angle, flip) { // as the engine's grainOk, for the first sheet
    const sh = job.sheets[job.queue[0]], gp = grainOf(job.types[t].orient && job.types[t].orient.grain), gs = grainOf(sh.grain);
    if (gp === null || gs === null) return true;
    const d = mod180(angle + (flip ? -gp : +gp) - gs);
    return Math.min(d, 180 - d) <= 0.5;
  }
  function poseOfPlacement(p) {
    return poseOf(p.angle || 0, !!p.flip, p.xi !== undefined ? p.xi / 1000 : p.x, p.yi !== undefined ? p.yi / 1000 : p.y);
  }
  /* The parts of a layout as roots: every part that does not lie in a hole of another one, with the parts inside its holes
   * (also holes of those parts: all go to the outermost one) as members, each with its pose relative to the root.
   * Returns Map(id -> {id, t, flip, angle, members: [{id, t, rel}]}) of the roots; roots only. */
  const rootsCache = new WeakMap(); // layout -> {types, roots}: layouts are not changed once made, and planning asks again and again
  function rootsOf(job, layout) {
    const hit = layout && rootsCache.get(layout);
    if (hit && hit.types === job.types) return hit.roots;
    const roots = rootsOfLayout(job, layout);
    if (layout) rootsCache.set(layout, { types: job.types, roots });
    return roots;
  }
  function rootsOfLayout(job, layout) {
    const roots = new Map();
    if (!layout) return roots;
    for (const sheet of layout.sheets || []) {
      const P = (sheet.placements || []).map((p) => {
        const M = poseOfPlacement(p), rings = job.types[p.t].rings.map((r) => r.map((q) => app(M, q)));
        return { id: p.id, t: p.t, M, flip: !!p.flip, angle: p.angle || 0, rings, bb: bboxOf(rings[0]), a0: Math.abs(ringArea(rings[0])) };
      });
      const parent = new Array(P.length).fill(-1);
      for (let i = 0; i < P.length; i++) {
        let bestHole = Infinity;
        for (let j = 0; j < P.length; j++) {
          if (i === j || P[j].rings.length < 2) continue;
          const a = P[i].bb, b = P[j].bb;
          if (a.x0 < b.x0 || a.x1 > b.x1 || a.y0 < b.y0 || a.y1 > b.y1) continue;
          for (let h = 1; h < P[j].rings.length; h++) {
            const ha = Math.abs(ringArea(P[j].rings[h]));
            if (ha <= P[i].a0 || ha >= bestHole) continue;
            if (P[i].rings[0].every((q) => inRing(q, P[j].rings[h]))) { bestHole = ha; parent[i] = j; }
          }
        }
      }
      const rootOf = (i) => { let k = 0; while (parent[i] >= 0 && k++ < 64) i = parent[i]; return parent[i] >= 0 ? -1 : i; };
      for (let i = 0; i < P.length; i++) {
        if (parent[i] >= 0) continue;
        roots.set(P[i].id, { id: P[i].id, t: P[i].t, flip: P[i].flip, angle: P[i].angle, members: [] });
      }
      for (let i = 0; i < P.length; i++) {
        if (parent[i] < 0) continue;
        const r = rootOf(i);
        if (r < 0) { roots.set(P[i].id, { id: P[i].id, t: P[i].t, flip: P[i].flip, angle: P[i].angle, members: [] }); continue; } // (a cycle of holes: loose)
        roots.get(P[r].id).members.push({ id: P[i].id, t: P[i].t, rel: mul(inv(P[r].M), P[i].M).map((v) => Math.round(v * 1e9) / 1e9) });
      }
    }
    return roots;
  }

  // the item's angles in the engine's frame (degrees): the orientation list entries with this mirroring, grain applied, no near duplicates
  // The engine's extra angles (fine ones for small parts with many copies, symmetry steps) only with `extra`: with dozens of angles
  // per part sparrow spreads its search thin and ends clearly worse in the same time.
  function listAngles(job, oris, t, flip, extra) {
    const out = [];
    for (const o of oris[t]) {
      if (!!o.flip !== !!flip || (o.extra && !extra) || !grainOkFor(job, t, o.angle, !!flip)) continue;
      if (!out.some((a) => angDiff(a, o.angle) < 0.005)) out.push(o.angle);
    }
    return out.length || extra ? out : listAngles(job, oris, t, flip, true);
  }

  /* sub: the job holds only some of the parts (the units of one sheet, see subJob): reasonSub instead of reason, and only the roots of
   * the layout that are among job.instances count.
   * purpose: what the run is for, when the first sheet has no-cut zones (see zonesOf): 'fill' (extras go onto the sheet: the key has the
   * bumps of the zones at both ends); anything else ('single', 'squeeze', 'compress'; the default): only the bumps of the zones at the start,
   * or no key at all when there are none, so that the strip can get short; both when the parts' outer area is more than 85% of what is
   * free before the first end zone. T.lenOf(solution) is the used length of a solution of this input (the key takes spine + clearance). */
  function toInput(job, oris, layout, extra, sub, purpose) {
    const why = sub ? reasonSub(job) : reason(job);
    if (why) throw new Error('sparrow cannot be used: ' + why);
    const cfg = job.cfg || {}, F = frameOf(job), Ginv = inv(F.G);
    const symOpts = GAh.symmetryOpts(cfg);
    let roots = rootsOf(job, layout);
    if (sub) { const have = new Set(job.instances.map((i) => i.id)); roots = new Map([...roots].filter(([id]) => have.has(id))); }
    const inGroup = new Set();
    for (const r of roots.values()) for (const m of r.members) inGroup.add(m.id);
    // one slot per root instance: placed roots with their pose and contents, then the parts that are not in the layout
    const slots = [];
    for (const r of roots.values()) slots.push(r);
    for (const inst of job.instances) if (!roots.has(inst.id) && !inGroup.has(inst.id)) slots.push({ id: inst.id, t: inst.t, flip: false, angle: null, members: [] });
    if (slots.reduce((s, r) => s + 1 + r.members.length, 0) !== job.instances.length) throw new Error('the layout does not hold every part exactly once');
    // the host angles that keep every one of its contents in an allowed orientation
    const baseCache = new Map();
    const base = (t, flip) => { const k = t + '|' + (flip ? 1 : 0); let L = baseCache.get(k); if (!L) baseCache.set(k, (L = listAngles(job, oris, t, flip, extra))); return L; };
    for (const s of slots) {
      let list = base(s.t, s.flip);
      if (s.members.length) {
        list = list.filter((a) => {
          const Mh = poseOf(a, s.flip, 0, 0);
          return s.members.every((m) => {
            const d = decompose(mul(Mh, m.rel)), ty = job.types[m.t];
            if (!grainOkFor(job, m.t, d.angle, d.flip)) return false;
            if (GAh.orientAllowed(oris[m.t], ty.rings, ty.orient, symOpts, d.angle, d.flip)) return true;
            // a part that turns freely may sit at any angle in a hole, as in a set of the engine (mirrored only when it may be)
            return cfg.sets !== false && GAh.freeTurn(ty.orient) && (!d.flip || !!(ty.orient && ty.orient.flip));
          });
        });
      }
      if (!list.length) list = s.angle !== null && s.angle !== undefined ? [s.angle] : []; // cannot be expressed: the host keeps its angle
      if (!list.length) throw new Error('part type ' + s.t + ' has no orientation that fits the sheet');
      s.list = list;
    }
    // items: equal type, mirroring and angle list
    const groups = new Map();
    const order = slots.slice().sort((a, b) => a.t - b.t || (a.flip ? 1 : 0) - (b.flip ? 1 : 0) || a.id - b.id);
    for (const s of order) {
      const key = s.t + '|' + (s.flip ? 1 : 0) + '|' + s.list.map((a) => a.toFixed(4)).join(',');
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { t: s.t, flip: s.flip, list: s.list, slots: [] }));
      g.slots.push(s);
    }
    if (groups.size > MAX_ITEMS) throw new Error('more than ' + MAX_ITEMS + ' items');
    const outlines = new Map(), items = [], info = [];
    let id = 0;
    for (const g of groups.values()) {
      const ok = g.t + '|' + (g.flip ? 1 : 0);
      let o = outlines.get(ok);
      if (!o) outlines.set(ok, (o = outline(job.types[g.t], g.flip)));
      // strip frame angles, each remembering the engine's angle it comes from
      const angles = [];
      for (const a of g.list) { const th = norm360(a + F.qa); if (!angles.some((x) => angDiff(x.theta, th) < 0.005)) angles.push({ theta: th, a }); }
      items.push({ id, demand: g.slots.length, allowed_orientations: angles.map((x) => x.theta), shape: { type: 'simple_polygon', data: o.pts } });
      info.push({ t: g.t, flip: g.flip, min: o.min, angles, slots: g.slots.map((s) => ({ id: s.id, members: s.members })) });
      id++;
    }
    // the key item of the no-cut zones at the ends
    let key = null;
    const Z = zonesOf(job, job.queue[0]);
    if (Z && Z.ok) {
      let outer = 0;
      for (const i of job.instances) outer += outerArea(job, i.t);
      const useEnd = Z.nEnd > 0 && (purpose === 'fill' || outer > 0.85 * (F.height * Z.endFrom - Z.areaStart)), useStart = Z.nStart > 0;
      if (useStart || useEnd) {
        const K = buildKey(Z, useStart, useEnd);
        if (!K) throw new Error('sparrow cannot be used: the no-cut zones make no key');
        key = { id: items.length, sL: K.sL, sp: KEY.spine, hasEnd: useEnd, L: F.length, c: F.clearance, itemPts: items.map((it) => it.shape.data) };
        items.push({ id: key.id, demand: 1, allowed_orientations: [0], shape: { type: 'simple_polygon', data: K.pts } });
      }
    }
    const lenCut = key ? KEY.spine + F.clearance : 0;
    return {
      input: { name: 'nest', strip_height: round3(F.height + 2 * F.clearance), items },
      clearance: F.clearance, length: F.length, height: F.height, alongY: F.alongY, key: !!key,
      lenOf: (sol) => sol.strip_width - 2 * F.clearance - lenCut, // used length: the outlines start and end a clearance inside the strip
      ctx: Object.assign({ items: info, Ginv, qa: F.qa, clearance: F.clearance, length: F.length, total: job.instances.length, roots: slots.length, oris: oris.map((l) => l.map((o) => ({ angle: o.angle, flip: !!o.flip }))) }, key ? { key } : {}),
    };
  }

  /* sparrow's solution ({strip_width, layout: {placed_items: [{item_id, transformation: {rotation, translation}}]}}) as
   * placements of the engine. A copy of an item takes the next slot of that item (its instance id and its contents).
   * The pose of an item: turn by rotation about the origin, then move by translation, the outline as it was sent (box at
   * (0, 0)); the engine's pose then follows by undoing the strip's frame. */
  function fromSolution(solution, ctx) {
    const placed = solution && solution.layout && solution.layout.placed_items;
    const K = ctx.key || null;
    if (!Array.isArray(placed) || placed.length !== ctx.roots + (K ? 1 : 0)) return null;
    const next = new Array(ctx.items.length).fill(0), out = [], seen = new Set();
    const put = (id, t, angle, flip, M, member) => {
      if (seen.has(id)) return false;
      seen.add(id);
      const x = Math.round(M[4] * 1000), y = Math.round(M[5] * 1000);
      if (!isFinite(x) || !isFinite(y)) return false;
      const p = { id, t, angle, flip, x, y };
      if (member) p.member = true; // (in a hole of the part before it: its angle follows the host's, see NestCore adopt)
      out.push(p);
      return true;
    };
    // first every item's pose in the strip (and, with a key, how far it reaches along the strip)
    const rows = [];
    let kp = null;
    for (const pl of placed) {
      if (K && pl.item_id === K.id) { if (kp) return null; kp = pl; continue; }
      const it = ctx.items[pl.item_id];
      if (!it || !pl.transformation) return null;
      const slot = it.slots[next[pl.item_id]++];
      if (!slot) return null;
      const mirrored = !!pl.transformation.reflected; // (y becomes -y before the turn: the engine's mirror x -> -x and half a turn)
      const th = norm360(+pl.transformation.rotation - (mirrored ? 180 : 0)), tr = pl.transformation.translation;
      let ent = null;
      for (const e of (mirrored ? it.mirrored || [] : it.angles)) if (angDiff(e.theta, th) < 0.02 && (!ent || angDiff(e.theta, th) < angDiff(ent.theta, th))) ent = e;
      if (!ent && it.free) ent = { theta: th, a: norm360(th - ctx.qa) }; // (turned freely: any angle)
      if (!ent || !tr || !isFinite(tr[0]) || !isFinite(tr[1])) return null;
      // (item point q of the part, mirrored when flip) -> strip: R(theta)(q - min) + translation, with theta the listed value
      const Ms = mul(poseOf(ent.theta, mirrored, tr[0], tr[1]), mul([1, 0, 0, 1, -it.min[0], -it.min[1]], [it.flip ? -1 : 1, 0, 0, 1, 0, 0]));
      const row = { it, slot, ent, Ms, dx: 0, flip: it.flip !== mirrored };
      if (ctx.segs) { const x = app(poseOf(ent.theta, mirrored, tr[0], tr[1]), it.probe)[0]; row.k = ctx.segs.findIndex((s) => x < s.x1); if (row.k < 0) row.k = ctx.segs.length; else row.dx = -ctx.segs[row.k].x0; } // (sheets in a row, see solveAll; behind the last one: no place)
      if (K) { // the item's outline in the strip: x from x0 to x1
        const Mi = poseOf(ent.theta, false, tr[0], tr[1]);
        let x0 = Infinity, x1 = -Infinity;
        for (const q of K.itemPts[pl.item_id]) { const x = app(Mi, q)[0]; if (x < x0) x0 = x; if (x > x1) x1 = x; }
        row.x0 = x0; row.x1 = x1;
      }
      rows.push(row);
    }
    if (K) {
      // unroll the strip at the spine: what is right of it goes to the start of the sheet, what is left of it to the end (or behind the right part)
      if (!kp || !kp.transformation || !kp.transformation.translation || angDiff(norm360(+kp.transformation.rotation), 0) > 0.02) return null;
      const tx = kp.transformation.translation[0], ty = kp.transformation.translation[1];
      if (!isFinite(tx) || !isFinite(ty) || ty < K.c - 1e-3 || ty > K.c + KEY.slack + 1e-3) return null; // (it is as high as the strip less 0.02)
      const spL = tx + K.sL, spR = spL + K.sp, tol = 1e-3;
      let rEnd = 0, lMin = Infinity;
      for (const r of rows) {
        r.right = (r.x0 + r.x1) / 2 > (spL + spR) / 2;
        if (r.right ? r.x0 < spR - tol : r.x1 > spL + tol) return null; // (across the spine)
        if (r.right) { r.dx = -spR; rEnd = Math.max(rEnd, r.x1 + r.dx); } else lMin = Math.min(lMin, r.x0);
      }
      for (const r of rows) if (!r.right) r.dx = K.hasEnd ? -spL + 2 * K.c + K.L : rEnd + K.c - lMin; // (spL - c is the end of the sheet / what is left of the spine follows the right part)
    }
    for (const r of rows) {
      const { it, slot, ent } = r;
      const Me = mul(ctx.segs && ctx.segs[r.k] ? ctx.segs[r.k].Ginv : ctx.Ginv, r.dx ? mul([1, 0, 0, 1, r.dx, 0], r.Ms) : r.Ms);
      const Mhost = poseOf(ent.a, r.flip, Me[4], Me[5]); // the linear part is that of angle a (the exact value of the list)
      if (!put(slot.id, it.t, ent.a, r.flip, Mhost)) return null;
      if (ctx.segs) out[out.length - 1].k = r.k;
      for (const m of slot.members) {
        const Mm = mul(Mhost, m.rel), d = decompose(Mm);
        let angle = d.angle;
        for (const o of ctx.oris[m.t]) if (o.flip === d.flip && angDiff(o.angle, angle) < 0.011) { angle = o.angle; break; }
        angle = Math.round(angle * 1e9) / 1e9;
        if (!put(m.id, m.t, angle >= 360 ? 0 : angle, d.flip, Mm, true)) return null;
        if (ctx.segs) out[out.length - 1].k = r.k;
      }
    }
    return out.length === ctx.total ? out : null;
  }

  /* One run of the solver on the job (synchronous: it returns when sparrow has finished, `seconds` at most; the callbacks
   * below come from inside it). msg: {layout (the best so far, for the groups, or null), seconds (10, 30, 60, 120, 300 or
   * 600), seed, extra (also the engine's extra angles), bestFitness (what a layout must beat), sheetQueue}. wasm: the sparrow module (run). core: NestCore.create of
   * the job, it checks and adopts. Every feasible layout that fits the sheet and beats bestFitness is posted as
   * post({type: 'improve', result}); sparrow reports hundreds of them early on, so a layout that is no shorter than the
   * last one tried is skipped, and adopt refuses the rest before its slow checks. Returns what happened:
   * {seen (feasible reports), fits (short enough for the sheet), tried, adopted, rejected: {reason: count}, width (used
   * length of the last one adopted), items, ms}. */
  function solve(job, core, wasm, msg, post) {
    const t0 = Date.now();
    const j2 = Object.assign({}, job, { queue: msg.sheetQueue });
    const T = toInput(j2, core.oris, msg.layout || null, !!msg.extra, false, 'single');
    const info = { seen: 0, fits: 0, tried: 0, adopted: 0, rejected: {}, width: null, items: T.input.items.length, ms: 0 };
    if (msg.free) freeItems(j2, T);
    let best = msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness, shortest = Infinity;
    const reject = (why) => { why = String(why).replace(/[0-9.]+/g, '#'); info.rejected[why] = (info.rejected[why] || 0) + 1; };
    wasm.run(JSON.stringify(T.input), msg.seconds, String(msg.seed), T.clearance, 'standard', (text) => {
      const m = JSON.parse(text);
      if (m.type !== 'candidate') return;
      info.seen++;
      const len = T.lenOf(m.solution); // used length: the outlines start and end a clearance inside the strip (the key, if any, is not counted)
      if (!(len <= T.length + 1e-6)) return;
      info.fits++;
      if (!(len < shortest - 1e-6)) return;
      shortest = len; info.tried++;
      const pl = fromSolution(m.solution, T.ctx);
      if (!pl) { reject('does not match the input'); return; }
      const res = core.adopt(pl, msg.sheetQueue, { maxFitness: best, prev: msg.layout });
      if (!res) { reject(core.adoptWhy()); return; }
      best = res.fitness; res.by = 'sparrow';
      info.adopted++; info.width = len;
      post({ type: 'improve', result: res });
    }, undefined);
    info.ms = Date.now() - t0;
    return info;
  }

  // ---------- several sheets: one sheet of the best layout at a time ----------
  /* A job that needs several sheets is not one strip. What sparrow can do there: take the units of one sheet k of the best layout, add
   * a few units (extras) from the last sheet or from the unplaced parts, and pack them as a strip as high as that sheet. When the
   * strip comes out no longer than the sheet, the extras have moved to sheet k (the last sheet gets shorter, or disappears): the run
   * stops at once. The last sheet itself can also be squeezed (no extras: the same as single mode on its own parts). A unit is a part
   * with everything that lies in its holes (rootsOf), so a block of the engine (a part with others in its holes) is never opened.
   * The result is a whole layout again (NestCore adoptSheet): the other sheets keep their placements as they are. */
  const PLAN = {
    step0: 0.03,          // density above the sheet's own that the first extras aim at (share of its usable area)
    stepMin: 0.004, stepMax: 0.08, maxDens: 0.97,
    fails: 5,             // failed tries on one sheet (with these units on it) before it is left alone
    keyTries: 2,          // tries of the same units + extras
    seconds: [10, 10, 10, 30, 30], // run length of the n-th try on a sheet (sparrow takes 10, 30, 60, 120, 300 or 600): short tries, see README
    squeezeSeconds: [30, 60, 120], squeezeFails: 3,
    schedule: 'fill',     // 'fill' or 'worst' (worst sheet first, see below): the one the app uses
    idleMs: 60000,        // no task for so long: the threads go back to the nesting search
    noWinMs: 90000,       // no method has improved the best for so long: the same
    stripWorkers: 1,      // sparrow workers that start with the strip method (2 from four workers on); the rest fill and squeeze
    stripFails: 2,        // failed strip tasks (in a row) after which it is not repeated (when the other method is on too)
    allSeconds: 30,       // one run on all sheets at once
    stripSeconds: 10,     // the long strip of every sheet
  };
  const typeOfId = (job, id) => { const i = job.instances[id]; return i && i.id === id ? i.t : (job.instances.find((x) => x.id === id) || {}).t; };
  const outerArea = (job, t) => Math.abs(ringArea(job.types[t].rings[0]));
  const layoutUnitsCache = new WeakMap();
  /* The units of a layout: {sheets: [[unit]] per sheet in order, unplaced: [unit]}, unit = {id (of the outermost part), t, area (of its
   * outer outline: what the strip sees), ids (the part and everything in its holes)}; each list sorted by id. */
  function layoutUnits(job, layout) {
    const hit = layoutUnitsCache.get(layout);
    if (hit && hit.types === job.types) return hit.U;
    const roots = rootsOf(job, layout), where = new Map(), sheets = layout.sheets.map(() => []);
    layout.sheets.forEach((s, j) => { for (const p of s.placements) where.set(p.id, j); });
    for (const r of roots.values()) sheets[where.get(r.id)].push({ id: r.id, t: r.t, area: outerArea(job, r.t), ids: [r.id].concat(r.members.map((m) => m.id)) });
    for (const l of sheets) l.sort((a, b) => a.id - b.id);
    const unplaced = (layout.unplaced || []).map((id) => { const t = typeOfId(job, id); return { id, t, area: outerArea(job, t), ids: [id] }; }).sort((a, b) => a.id - b.id);
    const U = { sheets, unplaced };
    layoutUnitsCache.set(layout, { types: job.types, U });
    return U;
  }
  const sigOf = (si, units) => si + ':' + units.map((u) => u.id).join(',');
  const byArea = (a, b) => b.area - a.area || a.id - b.id;

  const newPlan = () => ({ step: PLAN.step0, fails: new Map(), tries: new Map(), version: 0, ok: 0, failed: 0, memo: null, rec: new Map(), work: new Map(), stripDone: false, byLast: false });
  /* What multi mode could work on now, best first: [{kind: 'fill' | 'squeeze', k, si, extras (ids of the units to add), key (units on the
   * sheet + extras), sig (units on the sheet), density (of the sheet now), target (of the sheet with the extras), seconds, rank, nf}].
   * plan: newPlan(), the memory: failures per sheet (by its units) and per key, and how far above its own density the extras aim (up
   * after a success, down after a failure). Pure: the same layout and plan give the same list. */
  function planTasks(job, layout, plan) {
    if (plan.memo && plan.memo.layout === layout && plan.memo.version === plan.version) return plan.memo.tasks;
    const U = layoutUnits(job, layout), n = layout.sheets.length, last = n - 1, m = Math.max(0, +(job.cfg && job.cfg.margin) || 0), tasks = [];
    const heap = U.unplaced.slice().sort(byArea), tail = n > 1 ? U.sheets[last].slice().sort(byArea) : [];
    const take = (list, free, max) => { const out = []; let a = 0; for (const u of list) if (a + u.area <= free) { out.push(u); a += u.area; if (out.length >= max) break; } return out; };
    for (let k = 0; k < n; k++) {
      const sh = layout.sheets[k], rc = sheetRect(job, sh.si), units = U.sheets[k];
      if (!rc || !units.length || units.length > MAX_ITEMS) continue;
      const A = (rc.x1 - rc.x0 - 2 * m) * (rc.y1 - rc.y0 - 2 * m) - zoneArea(job, sh.si), used = units.reduce((s, u) => s + u.area, 0), d0 = used / A, sig = sigOf(sh.si, units) + (plan.byLast ? '@' + lastSigOf(U) : '');
      const nf = plan.fails.get(sig) || 0;
      const cand = k === last ? heap : heap.concat(tail); // (the unplaced parts first: they cost most)
      if (cand.length && nf < PLAN.fails && d0 < PLAN.maxDens) {
        const step = Math.max(PLAN.stepMin, plan.step * Math.pow(0.7, nf)), target = Math.min(PLAN.maxDens, d0 + step), free = target * A - used;
        const room = PLAN.maxDens * A - used, seen = new Set();
        const add = (variant, rank, list) => {
          if (!list.length || units.length + list.length > MAX_ITEMS) return;
          const extras = list.map((u) => u.id).sort((a, b) => a - b), key = sig + '>' + extras.join(',');
          if (seen.has(key) || (plan.tries.get(key) || 0) >= PLAN.keyTries) return;
          seen.add(key);
          tasks.push({ kind: 'fill', variant, k, si: sh.si, extras, key, sig, density: d0, target, seconds: PLAN.seconds[Math.min(nf, PLAN.seconds.length - 1)], rank, nf, area: list.reduce((s, u) => s + u.area, 0) });
        };
        // the last sheet (and what is unplaced) in one go, when it all fits on this sheet by area: that sheet is gone then
        if (k !== last && cand.reduce((s, u) => s + u.area, 0) <= room) add('empty', 0, cand);
        const first = cand.find((u) => u.area <= free);
        if (first) add('big', heap.length && heap[0].area <= free ? 0 : 2, [first]);
        add('greedy', heap.length ? 0 : 1, take(cand, free, 12));
        add('medium', 3, take(cand.slice().sort((a, b) => Math.abs(a.area - free / 3) - Math.abs(b.area - free / 3) || a.id - b.id), free, 6));
      }
      if (k === last && units.length >= 2) {
        const sq = plan.fails.get(sig + '|sq') || 0;
        if (sq < PLAN.squeezeFails) tasks.push({ kind: 'squeeze', k, si: sh.si, extras: [], key: sig + '|sq', sig, density: d0, target: d0, seconds: PLAN.squeezeSeconds[Math.min(sq, PLAN.squeezeSeconds.length - 1)], rank: 5, nf: sq, area: 0 });
      }
    }
    tasks.sort((a, b) => a.rank - b.rank || a.nf - b.nf || b.area - a.area || a.k - b.k);
    plan.memo = { layout, version: plan.version, tasks };
    return tasks;
  }
  // a finished task: ok = the extras moved (fill) or the last sheet got shorter (squeeze)
  function reportTask(plan, task, ok) {
    if (ok) { if (task.kind === 'fill') plan.step = Math.min(PLAN.stepMax, plan.step * 1.5); plan.ok++; }
    else {
      plan.tries.set(task.key, (plan.tries.get(task.key) || 0) + 1);
      const f = task.kind === 'squeeze' ? task.sig + '|sq' : task.sig;
      plan.fails.set(f, (plan.fails.get(f) || 0) + 1);
      if (task.kind === 'fill') plan.step = Math.max(PLAN.stepMin, plan.step * 0.85);
      plan.failed++;
    }
    plan.version++;
  }
  // the next task for a free worker: not one that runs now, and a sheet that nobody works on if there is one (running: the tasks of the busy workers)
  function nextTask(job, layout, plan, running) {
    const tasks = planTasks(job, layout, plan).filter((t) => !running.some((r) => r.key === t.key));
    return tasks.find((t) => !running.some((r) => r.k === t.k)) || tasks[0] || null;
  }

  /* The job of one task for toInput: the units of sheet k of the layout and the extras, as a job of their own (queue: just that sheet).
   * {job, ids: ids of the parts on sheet k now, units}. */
  function subJob(job, layout, task) {
    const U = layoutUnits(job, layout), gone = new Set(task.out || []), want = new Set([].concat(U.sheets[task.k].map((u) => u.id).filter((id) => !gone.has(id)), task.extras));
    const all = U.sheets.reduce((a, l) => a.concat(l), []).concat(U.unplaced), ids = new Set();
    for (const u of all) if (want.has(u.id)) for (const i of u.ids) ids.add(i);
    return { job: Object.assign({}, job, { instances: job.instances.filter((i) => ids.has(i.id)), queue: [layout.sheets[task.k].si] }), ids: layout.sheets[task.k].placements.map((p) => p.id) };
  }
  // length of what sheet k holds now in the strip's direction, from the margin line: the true outlines
  function usedLength(job, F, placements) {
    let L = -Infinity;
    for (const p of placements) {
      const M = mul(F.G, poseOfPlacement(p));
      for (const q of job.types[p.t].rings[0]) L = Math.max(L, app(M, q)[0]);
    }
    return L - F.clearance;
  }

  /* One try of a task of planTasks (synchronous, `msg.seconds` at most). msg: {layout (the base: the best layout when the task was made),
   * task, seconds, seed, extra, sheetQueue, bestFitness (of the base)}. fill: the first strip no longer than the sheet that the engine
   * takes (NestCore adoptSheet) is posted as post({type: 'sheet', result (the whole layout), merge: what mergeSheet needs}) and the run is
   * stopped at once; squeeze: every strip shorter than the sheet is now that the engine takes is posted as 'sheet' too and the run goes
   * on. Returns {ok, seen, fits, tried, adopted, rejected, width, items, ms, error}; a task that cannot be made into an input (or that
   * sparrow refuses) is a failure with `error` set, never an exception. */
  const rawOf = (placements) => placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi, member: typeof p.gs === 'string' && p.gi > 0 }));
  const idsKey = (placements) => placements.map((p) => p.id).sort((a, b) => a - b).join(',');
  // the compressed arrangement of a sheet (a 'work' result) put into the layout, or null when no sheet of it holds the same parts
  function applyWork(core, cur, work, sheetQueue) {
    for (let j = 0; j < cur.sheets.length; j++) {
      const sh = cur.sheets[j];
      if (sh.si === work.si && idsKey(sh.placements) === work.ids) return core.adoptSheet(cur, j, work.placements, sheetQueue, { prev: cur });
    }
    return null;
  }
  /* The cheap fill: the engine puts the single parts of task.orders (ids, three orders) into the gaps of sheet k; the best result is posted. */
  function solveGaps(job, core, msg, layout, info, post) {
    const task = msg.task, at = new Map();
    for (const s of layout.sheets) for (const p of s.placements) at.set(p.id, p);
    let best = null, fit = msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness;
    for (const order of task.orders) {
      const cands = order.map((id) => ({ id, t: typeOfId(job, id), r: at.has(id) ? at.get(id).r : 0 }));
      const res = core.fillGaps(layout, task.k, cands, msg.sheetQueue, { maxFitness: fit, prev: layout });
      info.tried++;
      if (res) { best = res; fit = res.fitness; } else { const why = String(core.adoptWhy()).replace(/[0-9.]+/g, '#'); info.rejected[why] = (info.rejected[why] || 0) + 1; }
    }
    if (!best) return;
    best.by = 'sparrow'; info.ok = true; info.adopted = 1;
    post({ type: 'sheet', result: best, merge: { k: task.k, si: task.si, ids: layout.sheets[task.k].placements.map((p) => p.id), placements: rawOf(best.sheets[best.adoptedSheet].placements), sheetQueue: msg.sheetQueue, out: [] } });
  }
  // the items that may turn to any angle (parts without grain or limits of their own, nothing in their holes) lose their angle list
  function freeItems(job, T) {
    if (((job.cfg && job.cfg.rotations) | 0) < 4) return;
    T.ctx.items.forEach((it, i) => {
      if (!GAh.freeTurn(job.types[it.t].orient) || it.slots.some((x) => x.members.length)) return;
      delete T.input.items[i].allowed_orientations; it.free = true;
    });
  }
  function solveSheet(job, core, wasm, msg, post, clock) {
    const now = clock || Date.now, t0 = now(), task = msg.task, squeeze = task.kind === 'squeeze', compress = task.kind === 'compress';
    let layout = msg.layout;
    const info = { kind: task.kind, ok: false, seen: 0, fits: 0, tried: 0, adopted: 0, rejected: {}, width: null, items: 0, ms: 0, error: '' };
    const reject = (why) => { why = String(why).replace(/[0-9.]+/g, '#'); info.rejected[why] = (info.rejected[why] || 0) + 1; };
    try {
      if (msg.work) { const W = applyWork(core, layout, msg.work, msg.sheetQueue); if (W) layout = W; } // (the compressed state of the sheet)
      if (task.kind === 'gaps') { solveGaps(job, core, msg, layout, info, post); info.ms = now() - t0; return info; }
      const S = subJob(job, layout, task), T = toInput(S.job, core.oris, layout, !!msg.extra, true, squeeze || compress ? task.kind : 'fill');
      info.items = T.input.items.length;
      // every item must fit the strip's height at one of its angles, else sparrow cannot even start
      const room = T.input.strip_height - 2 * T.clearance + 1e-6;
      for (const it of T.input.items) {
        const fits = it.allowed_orientations.some((th) => {
          const c = Math.cos(th * Math.PI / 180), s = Math.sin(th * Math.PI / 180);
          let lo = Infinity, hi = -Infinity;
          for (const p of it.shape.data) { const y = s * p[0] + c * p[1]; if (y < lo) lo = y; if (y > hi) hi = y; }
          return hi - lo <= room;
        });
        if (!fits) { info.error = 'a unit does not fit the height of the sheet'; info.ms = now() - t0; return info; }
      }
      if (msg.free) freeItems(S.job, T);
      const F = frameOf(S.job), cur = usedLength(S.job, F, layout.sheets[task.k].placements);
      let best = task.pour || msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness, near = Infinity, shortest = Infinity, stop = false, sol = null;
      const stall = makeStall(msg.stallMs || PLAN.stallS * 1000, now); // (no shorter strip for that long: the try is over)
      wasm.run(JSON.stringify(T.input), msg.seconds, String(msg.seed), T.clearance, 'standard', (text) => {
        if (stop) return;
        const m = JSON.parse(text);
        if (m.type !== 'candidate') return;
        info.seen++;
        const len = T.lenOf(m.solution);
        stall.see(len); if (len < near) near = len;
        if (compress) { if (len < shortest - 1e-6) { shortest = len; sol = m.solution; } return; }
        if (!(len <= (squeeze ? Math.min(T.length, cur) : T.length) + 1e-6)) return;
        info.fits++;
        if (!(len < shortest - 1e-6)) return;
        shortest = len; info.tried++;
        const pl = fromSolution(m.solution, T.ctx);
        if (!pl) { reject('does not match the input'); return; }
        const res = core.adoptSheet(layout, task.k, pl, msg.sheetQueue, { maxFitness: best, prev: layout, out: task.out, anyAngle: !!msg.free });
        if (!res) { reject(core.adoptWhy()); return; }
        best = res.fitness; res.by = 'sparrow';
        info.adopted++; info.width = len;
        post({ type: 'sheet', result: res, merge: { k: task.k, si: task.si, ids: S.ids, placements: pl, sheetQueue: msg.sheetQueue, out: task.out || [], pour: !!task.pour, free: !!msg.free } });
        if (!squeeze) { info.ok = true; stop = true; }
      }, (reset) => { if (reset === true) { stall.reset(); return undefined; } if (!stop && (stall.stalled() || (task.pour && !squeeze && hopeless(now() - t0, near, T.length)))) stop = true; return stop; }); // (true: a phase starts, no answer; false: stop now? once set it stays true, so the later phases end at once too)
      if (squeeze) info.ok = info.adopted > 0;
      if (compress && sol && shortest < cur - 1e-6) { // a shorter arrangement: the working state of this sheet, not a better layout by itself
        const pl = fromSolution(sol, T.ctx), res = pl && core.adoptSheet(layout, task.k, pl, msg.sheetQueue, { prev: layout });
        if (res) { info.compressed = true; info.width = shortest; info.cur = cur; post({ type: 'work', work: { si: task.si, ids: idsKey(layout.sheets[task.k].placements), placements: pl, len: shortest } }); }
        else if (pl) reject(core.adoptWhy());
      }
      if (compress) info.ok = !!info.compressed;
    } catch (e) { info.error = String(e && e.message || e); }
    info.ms = now() - t0;
    return info;
  }

  /* The result of a task for a layout that has changed since (the best moved on while the run took its time): sheet k of `msg.cur` that
   * holds the same units as the base's did (same sheet, same parts, other positions maybe) is replaced by the content the run found,
   * the extras leave where they are in `cur` now. msg: {cur, merge (as posted by solveSheet), sheetQueue}. The merged layout, or null:
   * no such sheet, an extra that is now on it, the engine refuses it, or it is no better than cur. */
  // a try that is still far too long after some seconds never got there (262 tries on the staircase, 23 of them fitted): over
  const hopeless = (ms, len, L) => PLAN.pourCut.some(([t, x]) => ms > t && len > x * L);
  function mergeSheet(core, msg) {
    const cur = msg.cur, M = msg.merge, want = M.ids.slice().sort((a, b) => a - b).join(',');
    const order = [M.k].concat(cur.sheets.map((_, j) => j).filter((j) => j !== M.k));
    for (const j of order) {
      const sh = cur.sheets[j];
      if (!sh || sh.si !== M.si || sh.placements.map((p) => p.id).sort((a, b) => a - b).join(',') !== want) continue;
      const res = core.adoptSheet(cur, j, M.placements, msg.sheetQueue || M.sheetQueue, { maxFitness: M.pour ? undefined : cur.fitness, prev: cur, out: M.out, anyAngle: !!M.free });
      if (res) res.by = 'sparrow';
      return res;
    }
    return null;
  }

  // ---------- several sheets, schedule "worst sheet first" ----------
  /* The least efficient sheet (net area of its parts, holes' contents included, over the sheet's area) is worked on as long as that
   * improves; every sheet but the last goes through three stages: (1) compress: sparrow pushes its units together (no extras); the
   * shorter arrangement is kept as the working state for stage 2 (it is no better layout by itself: not offered); (2) fill: the engine puts
   * units of the last sheet into the gaps and the free strip (fillGaps), then sparrow tasks with the sheet's units plus extras; (3) swaps: a
   * bigger unit of the last sheet in, one or two smaller single parts out (the engine places those on other sheets), only when the net area
   * on the sheet rises. A try ends when its progress (the shortest strip so far) has not improved for STALL_S seconds. A sheet that got
   * nowhere is done; it is worked on again when its units or the last sheet's units change. When every sheet is done: squeeze the last one,
   * then one strip method try, then nothing is left (the threads go back). Pure: the memory is in plan (newPlan). */
  Object.assign(PLAN, { stallS: 15, compressSeconds: 30, fillSeconds: [10, 10, 10, 30], focusFills: 3, swapMax: 4, gapsMax: 40 });
  const netOf = new WeakMap();
  function instNet(job, id) {
    let m = netOf.get(job.instances);
    if (!m) { m = new Map(job.instances.map((i) => [i.id, i.area])); netOf.set(job.instances, m); }
    return m.get(id) || 0;
  }
  const unitNet = (job, u) => u.ids.reduce((s, id) => s + instNet(job, id), 0);
  // a try that runs out of progress: ms without a better value (smaller is better) ends it; now() is the clock
  function makeStall(ms, now) {
    let best = Infinity, at = now();
    return { see(v) { if (v < best - 1e-6) { best = v; at = now(); return true; } return false; }, reset() { at = now(); }, stalled() { return now() - at > ms; }, best: () => best };
  }
  function sheetEff(job, layout, k) {
    const sh = layout.sheets[k], rc = sh && sheetRect(job, sh.si);
    if (!rc) return null;
    return sh.placements.reduce((s, p) => s + instNet(job, p.id), 0) / ((rc.x1 - rc.x0) * (rc.y1 - rc.y0) - zoneArea(job, sh.si));
  }
  // the sheets but the last one that can be worked on, least efficient first: [{k, eff}]
  function rankSheets(job, layout) {
    const U = layoutUnits(job, layout), out = [];
    for (let k = 0; k < layout.sheets.length - 1; k++) {
      const eff = sheetEff(job, layout, k);
      if (eff === null || !U.sheets[k].length || U.sheets[k].length > MAX_ITEMS) continue;
      out.push({ k, eff });
    }
    return out.sort((a, b) => a.eff - b.eff || a.k - b.k);
  }
  const lastSigOf = (U) => 'L' + U.sheets[U.sheets.length - 1].concat(U.unplaced).map((u) => u.id).join(',');
  // the memory of sheet k: {sig, lastSig, units, compressed, gaps, swaps, done}; a new one when its units changed (compressed stays when units were only added)
  function recFor(job, layout, plan, k) {
    const U = layoutUnits(job, layout), sig = sigOf(layout.sheets[k].si, U.sheets[k]), lastSig = lastSigOf(U);
    let r = plan.rec.get(k);
    if (!r || r.sig !== sig) { // (units were only added: the sheet stays compressed; any other change starts over)
      const ids = new Set(U.sheets[k].map((u) => u.id));
      r = { sig, lastSig, units: ids, compressed: !!(r && r.compressed && [...r.units].every((id) => ids.has(id))), gaps: false, swaps: 0, done: false }; plan.rec.set(k, r);
    }
    else if (r.lastSig !== lastSig) { r.lastSig = lastSig; r.gaps = false; r.swaps = 0; r.done = false; }
    return r;
  }
  const workKey = (layout, k) => layout.sheets[k].si + ':' + idsKey(layout.sheets[k].placements);
  /* Swap tasks for sheet k: a unit of the last sheet (or unplaced) in, one or two single parts of the sheet out, so that the net area on
   * the sheet rises and the outer outlines still fit the target density. */
  function swapTasks(job, layout, plan, k) {
    const U = layoutUnits(job, layout), n = layout.sheets.length, last = n - 1, sh = layout.sheets[k], rc = sheetRect(job, sh.si);
    if (!rc || k >= last) return [];
    const m = Math.max(0, +(job.cfg && job.cfg.margin) || 0), A = (rc.x1 - rc.x0 - 2 * m) * (rc.y1 - rc.y0 - 2 * m) - zoneArea(job, sh.si);
    const units = U.sheets[k], used = units.reduce((s, u) => s + u.area, 0), loose = new Set(sh.placements.filter((p) => typeof p.gs !== 'string').map((p) => p.id));
    const sig = sigOf(sh.si, units) + '@' + lastSigOf(U), cap = Math.min(PLAN.maxDens, used / A + Math.max(PLAN.stepMin, plan.step)) * A;
    const outs = units.filter((u) => u.ids.length === 1 && loose.has(u.id)).map((u) => ({ u, net: unitNet(job, u) })).sort((a, b) => a.net - b.net).slice(0, 8);
    const ins = U.unplaced.concat(U.sheets[last]).map((u) => ({ u, net: unitNet(job, u) })).sort((a, b) => b.net - a.net).slice(0, 6);
    const tasks = [];
    for (const c of ins) {
      let best = null;
      for (let i = 0; i < outs.length; i++) {
        const a = outs[i];
        if (used - a.u.area + c.u.area <= cap && c.net > a.net && (!best || c.net - a.net > best.gain)) best = { out: [a], gain: c.net - a.net };
        for (let j = i + 1; j < outs.length; j++) {
          const b = outs[j], g = c.net - a.net - b.net;
          if (used - a.u.area - b.u.area + c.u.area <= cap && g > 0 && (!best || g > best.gain + 1e-9)) best = { out: [a, b], gain: g };
        }
      }
      if (!best) continue;
      const out = best.out.map((o) => o.u.id).sort((x, y) => x - y), key = sig + '>' + c.u.id + '<' + out.join(',');
      if ((plan.tries.get(key) || 0) >= PLAN.keyTries) continue;
      tasks.push({ kind: 'swap', k, si: sh.si, extras: [c.u.id], out, key, sig: sigOf(sh.si, units), density: used / A, target: Math.min(PLAN.maxDens, (used - out.reduce((s, id) => s + (units.find((u) => u.id === id).area), 0) + c.u.area) / A), seconds: PLAN.fillSeconds[Math.min(plan.rec.get(k) ? plan.rec.get(k).swaps : 0, PLAN.fillSeconds.length - 1)], rank: 6, nf: 0, area: best.gain });
    }
    return tasks.sort((a, b) => b.area - a.area).slice(0, 3);
  }
  // the cheap fill of sheet k: the engine tries the single parts of the last sheet and the unplaced ones, in three orders
  function gapsTask(job, layout, plan, k) {
    const U = layoutUnits(job, layout), last = layout.sheets.length - 1, sh = layout.sheets[k];
    const loose = new Set(layout.sheets[last].placements.filter((p) => typeof p.gs !== 'string').map((p) => p.id));
    const list = U.unplaced.concat(U.sheets[last].filter((u) => u.ids.length === 1 && loose.has(u.id))).slice(0, PLAN.gapsMax);
    if (!list.length) return null;
    const desc = list.slice().sort(byArea), asc = desc.slice().reverse(), mix = [];
    for (let i = 0, j = desc.length - 1; i <= j; i++, j--) { mix.push(desc[i]); if (i !== j) mix.push(desc[j]); }
    const orders = [desc, asc, mix].map((o) => o.map((u) => u.id));
    return { kind: 'gaps', k, si: sh.si, extras: [], orders, key: 'g' + sigOf(sh.si, U.sheets[k]) + '@' + lastSigOf(U), sig: sigOf(sh.si, U.sheets[k]), seconds: 0, rank: 1, nf: 0, area: 0 };
  }
  /* The tasks for sheet k in the order they are tried: compress, the cheap fill, sparrow fills, swaps. */
  function focusTasks(job, layout, plan, k) {
    const sh = layout.sheets[k], rec = recFor(job, layout, plan, k), U = layoutUnits(job, layout), out = [];
    if (!rec.compressed) out.push({ kind: 'compress', k, si: sh.si, extras: [], key: 'c' + rec.sig, sig: rec.sig, seconds: PLAN.compressSeconds, rank: 0, nf: 0, area: 0 });
    else if (!rec.gaps) { const g = gapsTask(job, layout, plan, k); if (g) out.push(g); }
    const fills = planTasks(job, layout, plan).filter((t) => t.k === k && t.kind === 'fill' && t.nf < PLAN.focusFills);
    for (const t of fills) out.push(Object.assign({}, t, { seconds: PLAN.fillSeconds[Math.min(t.nf, PLAN.fillSeconds.length - 1)] }));
    if (!fills.length && rec.compressed && rec.swaps < PLAN.swapMax) out.push(...swapTasks(job, layout, plan, k));
    return out;
  }
  /* The next task for a free worker: the least efficient sheet that has a task that nobody runs; a sheet without one (and nobody working
   * on it) is marked done. After all sheets: squeeze the last sheet, then one strip try; null when there is nothing left. */
  function nextWork(job, layout, plan, running, opts) {
    for (const { k } of rankSheets(job, layout)) {
      const rec = recFor(job, layout, plan, k);
      if (rec.done) continue;
      const list = focusTasks(job, layout, plan, k).filter((t) => !running.some((r) => r.key === t.key));
      if (list.length) return list[0];
      if (!running.some((r) => r.k === k)) rec.done = true;
    }
    if (running.some((r) => r.kind === 'compress' || r.kind === 'gaps' || r.kind === 'fill' || r.kind === 'swap')) return null; // (they may still change what the last sheet is)
    const sq = planTasks(job, layout, plan).find((t) => t.kind === 'squeeze' && !running.some((r) => r.key === t.key));
    if (sq) return sq;
    if (opts && opts.strip && !plan.stripDone && !running.length) return { kind: 'strip', k: -1, key: 'strip', extras: [] };
    return null;
  }
  // a finished task (ok: it made a better layout); the memory of the sheet follows
  function reportWork(plan, task, ok) {
    const r = plan.rec.get(task.k);
    if (task.kind === 'compress') { if (r) r.compressed = true; plan.version++; return; }
    if (task.kind === 'gaps') { if (r) r.gaps = true; }
    else if (task.kind === 'swap') { plan.tries.set(task.key, (plan.tries.get(task.key) || 0) + 1); if (r) r.swaps++; }
    else if (task.kind === 'strip') plan.stripDone = true;
    else reportTask(plan, task, ok);
    plan.version++;
  }

  // ---------- several sheets, second method: one long strip, cut off per sheet ----------
  /* All units that have no sheet yet go into ONE strip as high as the next sheet of the queue (that sheet's own height, margin, grain) and
   * without a length limit; sparrow minimises its length. The strip is cut at the usable length L of the sheet: A = the units that end
   * before L are a valid sheet by themselves (the fallback), B = those that end before 1.10 L (the ones that cross the cut too) are
   * packed again with the target L (stop at once when it works). When that fails, the unit that sticks out most is dropped and it is tried
   * again (twice), then with a smaller overshoot (1.05); after a success a larger one (1.15, 1.20); the valid set with the most area wins.
   * The sheet is done, what is left goes into a new strip as high as the next sheet, until nothing is left (the last strip is the last sheet:
   * it is as short as sparrow made it) or the sheets are used up (the rest is unplaced). The result is a whole layout (NestCore adoptLayout),
   * independent of how the best layout divides the parts over the sheets. Every sheet of the queue must be a plain rectangle without no-cut zones (else the
   * method is not used on that job; the engine's own search is not affected). */
  const STRIP = { overshoot: [1.10, 1.15, 1.20], small: 1.05, drops: 2, fillArea: 1.8 };
  // at most MAX_ITEMS units: about fillArea sheets of area, biggest ones first mixed with small ones (two big, one small, ...)
  function pickUnits(units, A) {
    if (units.length <= MAX_ITEMS) return units;
    const s = units.slice().sort(byArea), out = [];
    let lo = 0, hi = s.length - 1, area = 0, k = 0;
    while (lo <= hi && out.length < MAX_ITEMS && area < STRIP.fillArea * A) { const u = k++ % 3 === 2 ? s[hi--] : s[lo++]; out.push(u); area += u.area; }
    return out;
  }
  const idsOf = (units) => { const s = new Set(); for (const u of units) for (const i of u.ids) s.add(i); return s; };
  function fitsStrip(T) { // every item has an angle at which it is no higher than the strip: else sparrow cannot even start
    const room = T.input.strip_height - 2 * T.clearance + 1e-6;
    return T.input.items.every((it) => it.allowed_orientations.some((th) => {
      const c = Math.cos(th * Math.PI / 180), s = Math.sin(th * Math.PI / 180);
      let lo = Infinity, hi = -Infinity;
      for (const p of it.shape.data) { const y = s * p[0] + c * p[1]; if (y < lo) lo = y; if (y > hi) hi = y; }
      return hi - lo <= room;
    }));
  }
  /* sparrow on some units as a strip as high as sheet si: {len (length from the margin line), pl (placements of the engine), F (the frame)}
   * of the shortest strip, or of the first one no longer than o.stopLen (then the run stops at once); null when nothing came out. */
  function stripRun(job, core, wasm, layout, units, si, o) {
    const ids = idsOf(units), sub = Object.assign({}, job, { instances: job.instances.filter((i) => ids.has(i.id)), queue: [si] });
    const T = toInput(sub, core.oris, layout, !!o.extra, true);
    if (!fitsStrip(T)) throw new Error('a unit does not fit the height of the sheet');
    if (o.free) freeItems(sub, T);
    let stop = false, got = null;
    wasm.run(JSON.stringify(T.input), o.seconds, String(o.seed), T.clearance, 'standard', (text) => {
      if (stop) return;
      const m = JSON.parse(text);
      if (m.type !== 'candidate') return;
      const len = m.solution.strip_width - 2 * T.clearance;
      if (!got || len < got.len) got = { len, sol: m.solution };
      if (o.stopLen !== undefined && len <= o.stopLen + 1e-6) stop = true;
    }, (reset) => (reset === true ? undefined : stop));
    if (!got) return null;
    const pl = fromSolution(got.sol, T.ctx);
    return pl ? { len: got.len, pl, F: frameOf(sub) } : null;
  }
  // how far each unit reaches along the strip, from the margin line (its outer outline in the pose of the placements)
  function unitReach(job, F, pl, units) {
    const by = new Map(pl.map((p) => [p.id, p]));
    return units.map((u) => {
      const p = by.get(u.id), M = mul(F.G, poseOf(p.angle, !!p.flip, p.x / 1000, p.y / 1000));
      let r = -Infinity;
      for (const q of job.types[p.t].rings[0]) r = Math.max(r, app(M, q)[0]);
      return r - F.clearance;
    });
  }
  /* One task of the strip method (synchronous). msg: {layout (the best: units and blocks come from it), seconds (of the long strip of
   * every sheet, 10, 30...), tries (cut attempts per sheet, 0: only A), seed, extra, sheetQueue, bestFitness}. Posts
   * post({type: 'layout', result}) when the whole layout is complete and better than bestFitness. Returns {ok, sheets: [units per sheet],
   * ms, error}. */
  function solveStrip(job, core, wasm, msg, post) {
    const t0 = Date.now(), base = msg.layout, queue = msg.sheetQueue, tries = msg.tries | 0;
    const info = { kind: 'strip', ok: false, sheets: [], adopted: 0, rejected: {}, error: '', ms: 0 };
    let seed = +msg.seed;
    const nextSeed = () => String(seed++);
    try {
      if (!queue.every((si) => plainRect(job, si))) throw new Error('a sheet is not a plain rectangle');
      const U = layoutUnits(job, base), m = Math.max(0, +(job.cfg && job.cfg.margin) || 0);
      let rest = U.sheets.reduce((a, l) => a.concat(l), []).concat(U.unplaced);
      const done = [];
      for (let q = 0; q < queue.length && rest.length; q++) {
        const si = queue[q], rc = plainRect(job, si), A = (rc.x1 - rc.x0 - 2 * m) * (rc.y1 - rc.y0 - 2 * m);
        const pick = pickUnits(rest, A);
        const first = stripRun(job, core, wasm, base, pick, si, { seconds: msg.seconds, seed: nextSeed(), extra: msg.extra, free: msg.free });
        if (!first) throw new Error('no strip');
        const L = first.F.length, take = (units, pl) => { const ids = idsOf(units); return pl.filter((p) => ids.has(p.id)); };
        let chosen, content;
        if (first.len <= L + 1e-6 && pick.length === rest.length) { chosen = pick; content = core.fitSheet(first.pl, si); } // all that is left: the last sheet
        else {
          const reach = unitReach(job, first.F, first.pl, pick), at = new Map(pick.map((u, i) => [u.id, reach[i]]));
          const inA = pick.filter((u) => at.get(u.id) <= L + 1e-6);
          if (!inA.length) throw new Error('no unit ends before the cut');
          chosen = inA; content = core.fitSheet(take(inA, first.pl), si);
          if (!content) throw new Error('the part before the cut is not valid: ' + core.adoptWhy());
          let over = STRIP.overshoot[0], overIdx = 0, drops = 0, shrunk = false;
          const out = new Set();
          for (let a = 0; a < tries; a++) {
            const B = pick.filter((u) => !out.has(u.id) && at.get(u.id) < over * L);
            if (B.length <= chosen.length) break;
            const run = stripRun(job, core, wasm, base, B, si, { seconds: 10, seed: nextSeed(), extra: msg.extra, free: msg.free, stopLen: L });
            const fit = run && run.len <= L + 1e-6 ? core.fitSheet(run.pl, si) : null;
            if (fit) {
              if (B.reduce((s, u) => s + u.area, 0) > chosen.reduce((s, u) => s + u.area, 0)) { chosen = B; content = fit; }
              if (!shrunk && overIdx + 1 < STRIP.overshoot.length) over = STRIP.overshoot[++overIdx]; else break;
            } else {
              const stick = B.filter((u) => !inA.includes(u)).sort((x, y) => at.get(y.id) - at.get(x.id))[0];
              if (drops < STRIP.drops && stick) { out.add(stick.id); drops++; }
              else if (!shrunk && over > STRIP.small) { over = STRIP.small; shrunk = true; drops = 0; }
              else break;
            }
          }
        }
        if (!content) throw new Error('the last sheet is not valid: ' + core.adoptWhy());
        done.push({ si, placements: content });
        info.sheets.push(chosen.length);
        const gone = new Set(chosen.map((u) => u.id));
        rest = rest.filter((u) => !gone.has(u.id));
      }
      const unplaced = [].concat(...rest.map((u) => u.ids));
      const res = core.adoptLayout(done, unplaced, queue, { maxFitness: msg.bestFitness, prev: base });
      if (!res) { const why = String(core.adoptWhy()).replace(/[0-9.]+/g, '#'); info.rejected[why] = 1; }
      else { res.by = 'sparrow'; info.ok = true; info.adopted = 1; post({ type: 'layout', result: res }); }
    } catch (e) { info.error = String(e && e.message || e); }
    info.ms = Date.now() - t0;
    return info;
  }

  // ---------- several sheets, all of them at once (our own sparrow, engine/) ----------
  /* The sheets lie one after the other in one strip, with a bar between them; parts move from sheet to sheet while they are packed and may be
   * mirrored. Only the last sheet gets shorter, and when nothing fits in what is left of it, it goes. A sheet may have any shape: it takes the
   * rectangle around it, and what is not sheet in there (a missing corner, the space between two legs, outside a circle, a hole, a no-cut zone,
   * the room above a lower sheet) is filled with fixed blocks. Parts that have no place yet wait behind the last sheet. */
  const ALL = { gap: 300, extra: 0.008, slack: 0.004, wait: 20, spare: 2 }; // mm between two sheets (a thin bar takes the solver seconds to prepare); mm on top of the spacing: the strip is long, positions are 32-bit numbers; mm the blocks are larger; parts that wait at most; sheets more than the best layout has, for a run from nothing
  const usableBox = (job, si) => { const sh = job.sheets[si], m = Math.max(0, +(job.cfg && job.cfg.margin) || 0); if (!sh || !sh.rings || !sh.rings[0] || sh.rings[0].length < 3) return null; const b = bboxOf(sh.rings[0]); return b.x1 - b.x0 > 2 * m && b.y1 - b.y0 > 2 * m ? b : null; };
  function reasonAll(job) {
    const cfg = job.cfg || {};
    if (cfg.sparrow === false) return 'switched off';
    if (cfg.trueShape === false) return 'bounding boxes only';
    if (!job.queue || !job.queue.length) return 'no sheet';
    const g = (si) => { const v = job.sheets[si].grain; return v === undefined ? null : v; };
    for (const si of new Set(job.queue)) {
      if (!usableBox(job, si)) return 'a sheet without usable area';
      if (g(si) !== g(job.queue[0])) return 'sheets with different grain';
    }
    return '';
  }
  /* Solid paths (scaled, outer counterclockwise, holes clockwise) as the solver has to see them so that parts (which keep the clearance c from
   * them) end up at least `dist` away: grown by dist - c, round. When that is negative they shrink; at a sharp corner the parts, which are grown
   * round, would then come too close, so the corner gets a needle that reaches further into it. */
  function blockPaths(paths, by) {
    if (Math.abs(by) < 1e-6) return paths;
    const off = (g) => { const o = new CL.ClipperOffset(2, 0.004 * SC), r = new CL.Paths(); for (const p of paths) o.AddPath(p, g > 0 ? CL.JoinType.jtRound : CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); o.Execute(r, g * SC); return r; };
    if (by > 0) return off(by);
    const e = -by, tips = [];
    for (const p of paths) for (let i = 0, n = p.length; i < n; i++) {
      const a = p[(i + n - 1) % n], v = p[i], b = p[(i + 1) % n], l1 = Math.hypot(v.X - a.X, v.Y - a.Y), l2 = Math.hypot(b.X - v.X, b.Y - v.Y);
      if (!l1 || !l2) continue;
      const u = [(v.X - a.X) / l1, (v.Y - a.Y) / l1], w = [(b.X - v.X) / l2, (b.Y - v.Y) / l2], cross = u[0] * w[1] - u[1] * w[0];
      if (!(cross > 1e-9)) continue; // (not a corner that sticks out)
      const d = [w[0] - u[0], w[1] - u[1]], dl = Math.hypot(d[0], d[1]), s = Math.sqrt(Math.max(0, (1 + u[0] * w[0] + u[1] * w[1]) / 2)); // s: sine of half the angle of the corner
      if (e * (1 / Math.max(s, 1e-3) - 1) < 0.001) continue;
      // a needle on the bisector: from e to where the shrunk corner is (every point of both sides near the corner is within e of it)
      const at = (k, side) => ({ X: Math.round(v.X + (d[0] * k - d[1] * side) / dl * SC), Y: Math.round(v.Y + (d[1] * k + d[0] * side) / dl * SC) }), far = e / Math.max(s, 1e-3) + 0.05, w2 = Math.max(0.02, Math.min(0.2, e * 0.1));
      tips.push([at(e, 0.02), at(far, w2), at(far, -w2), at(e, -0.02)]); // (blunt: a sharp point would not survive `apart`)
    }
    const small = off(by);
    return tips.length ? clipPaths(small.concat(tips.map((t) => (CL.Clipper.Orientation(t) ? t : t.reverse()))), [], CL.ClipType.ctUnion) : small;
  }
  // sheet si in its own piece of the strip: {F: its frame, seg: its length there, blocks: [[[x, y], ...]]} for a strip H high
  function sheetInStrip(job, si, alongY, H) {
    const cfg = job.cfg, m = Math.max(0, +cfg.margin || 0), c = clearanceOf(cfg), b = usableBox(job, si), sh = job.sheets[si];
    const Wu = b.x1 - b.x0 - 2 * m, Hu = b.y1 - b.y0 - 2 * m;
    const G = alongY ? [0, -1, 1, 0, -(b.y0 + m - c), b.x1 - m + c] : [1, 0, 0, 1, -(b.x0 + m - c), -(b.y0 + m - c)];
    const seg = (alongY ? Hu : Wu) + 2 * c, height = (alongY ? Wu : Hu) + 2 * c, S = { G, Ginv: inv(G), seg, height, blocks: [] };
    if (rectOf(sh) && !(sh.keepouts && sh.keepouts.length) && height > H - 1e-6) return S;
    const path = (r) => orientCCW(toPath(r.map((q) => app(G, q)))), P = 5 * (m + c) + 100;
    const area = toPath([[0, 0], [seg, 0], [seg, H], [0, H]]), around = toPath([[-P, -P], [seg + P, -P], [seg + P, H + P], [-P, H + P]]);
    let solid = blockPaths(clipPaths([around], [path(sh.rings[0])], CL.ClipType.ctDifference), m - c + ALL.slack);
    const holes = sh.rings.slice(1).filter((r) => r.length >= 3).map((r) => [path(r), m]), kGap = cfg.keepoutGap != null && isFinite(cfg.keepoutGap) ? Math.max(0, +cfg.keepoutGap) : Math.max(+cfg.spacing || 0, m);
    for (const r of sh.keepouts || []) if (r && r.length >= 3) holes.push([path(r), kGap]);
    for (const [p, dist] of holes) {
      if (!Math.abs(CL.Clipper.Area(p))) continue;
      let q = [];
      for (const by of [dist - c + ALL.slack, (dist - c) / 2, 0]) { q = blockPaths([p], by); if (by >= 0 || q.length) break; } // (a small one would vanish: it shrinks less)
      solid = solid.concat(q);
    }
    // the solver wants no block that touches itself (a circle against the edge of the strip): narrower than 0.006 mm is cut through there
    const grown = (p, by) => { const o = new CL.ClipperOffset(4, 0.004 * SC), g = new CL.Paths(); o.AddPath(p, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); o.Execute(g, by * SC); return g; };
    const apart = (p) => [].concat(...grown(p, -0.003).filter((q) => CL.Clipper.Orientation(q)).map((q) => grown(q, 0.002).filter((g) => CL.Clipper.Orientation(g) && CL.Clipper.Area(g) > 0.02 * SC * SC)))
      .map((q) => CL.Clipper.CleanPolygon(q, 0.0005 * SC).map((v) => [v.X / SC, v.Y / SC])).filter((q) => q.length >= 3);
    const out = [], cut = (paths, depth) => { // blocks without holes: a ring is cut in two through its hole
      const tree = new CL.PolyTree(), cp = new CL.Clipper();
      cp.AddPaths(paths, CL.PolyType.ptSubject, true);
      cp.Execute(CL.ClipType.ctUnion, tree, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      for (const ex of CL.JS.PolyTreeToExPolygons(tree)) {
        const bb = bboxOf(ex.outer.map((v) => [v.X, v.Y]));
        if (Math.min(bb.x1 - bb.x0, bb.y1 - bb.y0) < 0.01 * SC || Math.abs(CL.Clipper.Area(ex.outer)) < 0.02 * SC * SC) continue;
        if (!ex.holes.length || depth > 60) { out.push(...apart(ex.outer)); continue; }
        const h = bboxOf(ex.holes[0].map((v) => [v.X, v.Y])), x = Math.round((h.x0 + h.x1) / 2), pad = SC, rc = (a, z) => [{ X: a, Y: bb.y0 - pad }, { X: z, Y: bb.y0 - pad }, { X: z, Y: bb.y1 + pad }, { X: a, Y: bb.y1 + pad }];
        const all = [ex.outer].concat(ex.holes);
        cut(clipPaths(all, [rc(bb.x0 - pad, x)], CL.ClipType.ctIntersection), depth + 1); cut(clipPaths(all, [rc(x, bb.x1 + pad)], CL.ClipType.ctIntersection), depth + 1);
      }
    };
    cut(clipPaths(clipPaths(solid, [], CL.ClipType.ctUnion), [area], CL.ClipType.ctIntersection), 0);
    S.blocks = out;
    return S;
  }
  function allInput(job, oris, layout, opts) {
    opts = opts || {};
    const cfg0 = job.cfg || {}, b0 = usableBox(job, job.queue[0]), m = Math.max(0, +cfg0.margin || 0);
    const alongY = cfg0.placement === 'gravity-y' || (cfg0.placement === 'box' && b0.y1 - b0.y0 > b0.x1 - b0.x0);
    const cfg = Object.assign({}, cfg0, { sparrowExtra: ALL.extra, placement: alongY ? 'gravity-y' : 'gravity' }), jc = Object.assign({}, job, { cfg }), c = clearanceOf(cfg);
    const warm = !!layout && !opts.scratch, left = job.queue.slice(), order = [];
    if (layout) for (const s of layout.sheets) { const i = left.indexOf(s.si); if (i >= 0) { order.push(s.si); left.splice(i, 1); } }
    if (opts.scratch || !layout) order.splice(0, order.length, ...job.queue.slice(0, layout ? layout.sheets.length + ALL.spare : job.queue.length)); // (from nothing: in the order of the queue)
    let H = 0;
    for (const si of order) H = Math.max(H, sheetInStrip(jc, si, alongY, 0).height); // (blocks are made below, for the real height)
    // the parts: with sheets that are full, some of those without a place
    const no = new Set(layout ? layout.unplaced || [] : []), later = [];
    let instances = job.instances;
    if (no.size) {
      const rnd = mulberry(+opts.seed || 1), l = [...no].sort((a, b) => a - b).map((id) => [rnd(), id]).sort((a, b) => a[0] - b[0]).map((x) => x[1]), take = new Set(opts.wait === false ? [] : l.slice(0, ALL.wait));
      for (const id of no) if (!take.has(id)) later.push(id);
      instances = instances.filter((i) => !no.has(i.id) || take.has(i.id));
    }
    // one plain sheet, as high as the strip, stands for all when the parts are described
    const W = 1000 + 2 * m, HH = H - 2 * c + 2 * m, box = alongY ? [HH, W] : [W, HH];
    const flat = { bbW: box[0], bbH: box[1], area: box[0] * box[1], rings: [[[0, 0], [box[0], 0], [box[0], box[1]], [0, box[1]]]] };
    if (job.sheets[order[0]].grain != null) flat.grain = job.sheets[order[0]].grain;
    const j2 = Object.assign({}, jc, { sheets: [flat], queue: [0], instances });
    const T = toInput(j2, oris, layout, false, true), qa = frameOf(j2).qa;
    if (!fitsStrip(T)) throw new Error('a unit does not fit the height of the sheet');
    const made = new Map(), segs = [];
    let x = 0;
    for (const si of order) {
      let S = made.get(si);
      if (!S) made.set(si, (S = sheetInStrip(jc, si, alongY, H)));
      segs.push({ si, x0: x, x1: x + S.seg, G: S.G, Ginv: S.Ginv, blocks: S.blocks });
      x += S.seg + ALL.gap;
    }
    T.ctx.segs = segs; T.later = later;
    T.input.segments = segs.map((s) => [s.x0, s.x1]);
    T.input.zones = [].concat(...segs.map((s) => s.blocks.map((r) => r.map((p) => [p[0] + s.x0, p[1]]))));
    T.ctx.items.forEach((it, i) => {
      const item = T.input.items[i];
      it.probe = item.shape.data[0];
      if (it.slots.some((s) => s.members.length) || !oris[it.t].some((o) => !!o.flip !== it.flip)) return;
      const list = listAngles(j2, oris, it.t, !it.flip, false);
      it.mirrored = list.map((a) => ({ theta: norm360(a + qa), a }));
      item.mirrored_orientations = it.mirrored.map((v) => norm360(v.theta + 180));
    });
    if (opts.free) { freeItems(j2, T); T.ctx.items.forEach((it, i) => { if (it.free) { delete T.input.items[i].mirrored_orientations; if (it.mirrored) T.input.items[i].mirror = true; } }); }
    if (warm) { // begin with this layout
      const slot = new Map(), placed = [];
      T.ctx.items.forEach((it, i) => it.slots.forEach((s) => slot.set(s.id, { it, i })));
      let end = 0;
      layout.sheets.forEach((s, k) => { for (const p of s.placements) {
        const e = slot.get(p.id);
        if (!e) continue;
        const M = mul([1, 0, 0, 1, segs[k].x0, 0], mul(segs[k].G, poseOf(p.angle, !!p.flip, p.x, p.y))), th = norm360(p.angle + qa), R = poseOf(th, false, 0, 0), q0 = app(R, e.it.min);
        const at = poseOf(th, false, M[4] + q0[0], M[5] + q0[1]);
        for (const q of T.input.items[e.i].shape.data) end = Math.max(end, app(at, q)[0]);
        placed.push({ id: e.i, rotation: th, x: at[4], y: at[5] });
      } });
      let width = Math.min(end + c, segs[layout.sheets.length - 1].x1);
      if (later.length < no.size) { // the waiting parts in columns behind the last sheet
        const x0 = x + c;
        let cx = x0, cy = c, wide = 0;
        T.ctx.items.forEach((it, i) => it.slots.forEach((s) => {
          if (!no.has(s.id)) return;
          const item = T.input.items[i], top = H - 2 * c + 1e-6, boxes = (item.allowed_orientations || it.angles.map((a) => a.theta)).map((th) => ({ th, b: bboxOf(item.shape.data.map((q) => app(poseOf(th, false, 0, 0), q))) })).filter((v) => v.b.y1 - v.b.y0 <= top);
          const v = boxes.sort((a, b) => (a.b.x1 - a.b.x0) - (b.b.x1 - b.b.x0))[0], w = v.b.x1 - v.b.x0, h = v.b.y1 - v.b.y0;
          if (cy + h > H - c + 1e-6) { cx += wide + c; cy = c; wide = 0; }
          placed.push({ id: i, rotation: v.th, x: cx - v.b.x0, y: cy - v.b.y0 });
          cy += h + c; wide = Math.max(wide, w);
        }));
        width = cx + wide + c;
        T.input.segments.push([x, width + 1]);
      }
      T.input.start = { strip_width: width, placed };
    }
    return T;
  }
  /* One run (synchronous). msg: {layout (the best so far, or null), seconds, seed, drop (give up its last sheet at once), scratch (do not begin with it), wait (false: the parts without a place stay out, so that the last sheet can get shorter: some fit nowhere), free, samples, explore,
   * bestFitness, sheetQueue}. Posts {type: 'improve', result} for every better layout. */
  function solveAll(job, core, wasm, msg, post) {
    const t0 = Date.now(), info = { kind: 'all', ok: false, seen: 0, tried: 0, adopted: 0, rejected: {}, error: '', width: null, sheets: null, ms: 0 };
    try {
      const j2 = Object.assign({}, job, { queue: msg.sheetQueue }), why = reasonAll(j2);
      if (why) throw new Error(why);
      const T = allInput(j2, core.oris, msg.layout || null, msg), segs = T.ctx.segs, end = T.input.segments[T.input.segments.length - 1][1];
      for (const k of ['samples', 'explore', 'simplify', 'concavities']) if (msg[k] !== undefined) T.input[k] = msg[k];
      if (msg.drop) T.input.drop = true;
      if (T.input.start && !msg.drop && msg.explore === undefined) T.input.explore = T.input.segments.length > segs.length ? 0.5 : 0; // (small steps on the last sheet: far better than larger ones here; not for parts that wait)
      let best = msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness, shortest = Infinity, next = 0;
      const take = (m) => {
        info.tried++;
        const pl = fromSolution(m.solution, T.ctx);
        if (!pl) { info.rejected['does not match the input'] = (info.rejected['does not match the input'] || 0) + 1; return; }
        const list = segs.map((s) => ({ si: s.si, placements: [] })), unplaced = T.later.slice();
        for (const p of pl) if (p.k < segs.length) list[p.k].placements.push(p); else unplaced.push(p.id);
        const used = list.filter((s) => s.placements.length);
        const res = core.adoptLayout(used, unplaced, msg.sheetQueue, { maxFitness: best, prev: msg.layout || undefined, anyAngle: !!msg.free });
        if (!res) { const w = String(core.adoptWhy()).replace(/[0-9.]+/g, '#'); info.rejected[w] = (info.rejected[w] || 0) + 1; return; }
        best = res.fitness; res.by = 'sparrow'; info.ok = true; info.adopted++; info.sheets = used.length;
        post({ type: 'improve', result: res });
      };
      let held = null; // (small steps follow each other quickly: the full checks get a tenth of the time, and always the last one)
      wasm.run(JSON.stringify(T.input), msg.seconds, String(msg.seed), T.clearance, 'standard', (text) => {
        const m = JSON.parse(text);
        if (m.type !== 'candidate') return;
        info.seen++;
        if (!(m.solution.strip_width < shortest - 1e-3) || m.solution.strip_width > end + 1e-3) return; // (longer than the sheets there are: parts beyond the last one)
        shortest = info.width = m.solution.strip_width; held = m;
        const t = Date.now();
        if (t >= next) { held = null; take(m); next = Date.now() + 9 * (Date.now() - t); }
      });
      if (held) take(held);
    } catch (e) { info.error = String(e && e.message || e); }
    info.ms = Date.now() - t0;
    return info;
  }

  /* How the app (js/app.js) and the benchmark (tools/sparrow-bench.js) schedule it: of `total` threads a quarter (1 to 4) run
   * sparrow and the rest the nesting search; only one thread: no sparrow. The first worker starts with a quick run of 30 s, the others with
   * 60 s (30 s is often too short to beat the nesting search), every later run lasts 120 s (sparrow takes 10, 30, 60, 120, 300 or 600 s), each with a seed of its own: base + 7919 * n for the n-th run started. */
  const QUICK_RUN = 30, FIRST_RUN = 60, NEXT_RUN = 120;
  /* ---- One sheet, solved once and used many times ----
   * A job with several sheets full of the same part does not need every sheet solved apart: how many copies fit on ONE sheet is a small
   * question, answered in seconds, and the answer goes on as many sheets as there are copies for. The rest is nested as usual. */
  const REPEAT = {
    seconds: 30,     // one try of a number of copies
    budget: 40000,   // ms a task goes on to higher numbers
    max: 400,        // copies on one sheet: more is left to the patterns
    close: 1.012,    // a try that came this close to the length of the sheet (ratio) is worth more tries
    fails: 3, closeFails: 16,
  };
  // the parts `ids` on one sheet of kind si: {pl, len, L} (pl null: they did not fit in the time given)
  // why sparrow cannot pack this one sheet as a strip ('' = it can)
  const sheetReason = (job) => reasonSub(job);
  function fitOne(job, core, wasm, layout, units, si, o) {
    const L = frameFor(job, si).length;
    const run = stripRun(job, core, wasm, layout, units, si, { seconds: o.seconds, seed: o.seed, extra: !!o.extra, free: !!o.free, stopLen: L });
    const pl = run && run.len <= L + 1e-6 ? core.fitSheet(run.pl, si, { counts: o.counts, anyAngle: !!o.free }) : null;
    return { pl, len: run ? run.len : null, L };
  }
  // [{t, si, count}]: part types with copies for about a sheet or more, on the first sheet of the queue; biggest share of the job first
  function repeatTypes(job) {
    const si = job.queue[0];
    if (job.queue.filter((q) => q === si).length < 2 || !plainRect(job, si) || reasonSub(Object.assign({}, job, { queue: [si] }))) return [];
    const F = frameFor(job, si), counts = new Map();
    for (const i of job.instances) counts.set(i.t, (counts.get(i.t) || 0) + 1);
    return [...counts].map(([t, count]) => ({ t, si, count, need: count * minBox(job.types[t]) }))
      .filter((r) => r.count >= 2 && r.need > 0.9 * F.length * F.height).sort((a, b) => b.need - a.need);
  }
  // copies of type t on the sheets that hold nothing else: the fullest one
  function fullestOf(layout, t, si) {
    let best = null;
    for (const s of (layout && layout.sheets) || []) if (s.si === si && s.placements.every((p) => p.t === t) && (!best || s.placements.length > best.length)) best = s.placements;
    return best;
  }
  /* Sheets with nothing but part t, on sheet kind si: {most, least, uneven}. least: copies on the emptiest one (that one may have fewer);
   * uneven: another one has fewer than the fullest too, although the fullest can simply be copied. */
  function fullness(layout, t, si) {
    const n = ((layout && layout.sheets) || []).filter((s) => s.si === si && s.placements.every((p) => p.t === t)).map((s) => s.placements.length).sort((a, b) => a - b);
    return n.length ? { most: n[n.length - 1], least: n[0], uneven: n.length > 2 && n[1] < n[n.length - 1] } : null;
  }
  // all sheets of a layout as full as its fullest one (null: nothing gained)
  function level(job, core, msg) {
    const have = fullestOf(msg.layout, msg.t, msg.si);
    const res = have && repeatSheet(job, core, rawOf(have), msg.si, msg.sheetQueue, { maxFitness: msg.layout.fitness, from: msg.layout, anyAngle: !!(job.cfg && job.cfg.freeRotation) });
    if (res) res.by = msg.layout.by;
    return res;
  }
  // the whole job with the placements `one` (all of one type) on as many sheets as there are copies for; null when that is less than two sheets
  function repeatSheet(job, core, one, si, queue, opts) {
    const t = one[0].t, ids = job.instances.filter((i) => i.t === t).map((i) => i.id), n = one.length;
    const k = Math.min(Math.floor(ids.length / n), queue.filter((q) => q === si).length);
    if (k < 2) return null;
    const sheets = [], left = queue.slice();
    for (let s = 0; s < k; s++) {
      sheets.push({ si, placements: one.map((p, i) => Object.assign({}, p, { id: ids[s * n + i] })) });
      left.splice(left.indexOf(si), 1);
    }
    const used = new Set(ids.slice(0, k * n)), rest = job.instances.filter((i) => !used.has(i.id));
    let unplaced = [];
    // what is left over goes where the emptiest sheet of the layout so far (opts.from) had its parts: that one was packed well already
    const tail = opts && opts.from && rest.length && left.length && rest.every((i) => i.t === t)
      && opts.from.sheets.filter((s) => s.si === si && s.placements.length >= rest.length && s.placements.every((p) => p.t === t)).sort((a, b) => a.placements.length - b.placements.length)[0];
    if (tail && tail.placements.length < n) {
      const along = job.cfg && job.cfg.placement === 'gravity-y' ? 'y' : 'x';
      sheets.push({ si, placements: rawOf(tail.placements).sort((a, b) => a[along] - b[along]).slice(0, rest.length).map((p, i) => Object.assign(p, { id: rest[i].id })) });
    } else if (rest.length && !left.length) unplaced = rest.map((i) => i.id);
    else if (rest.length) {
      const r = core.evaluate(rest.map((i) => ({ id: i.id, t: i.t, r: 0 })), left, null, false);
      for (const s of r.sheets) sheets.push({ si: s.si, placements: rawOf(s.placements) });
      unplaced = r.unplaced.slice();
    }
    return core.adoptLayout(sheets, unplaced, queue, opts);
  }
  // more copies than this cannot be on the sheet: the parts, each half the spacing larger, as if they were liquid
  function mostOf(job, t, si) {
    const F = frameFor(job, si), g = Math.max(0, +(job.cfg && job.cfg.spacing) || 0), out = growPath(toPath(orientedRing(job.types[t].rings[0])), g / 2);
    return Math.floor((F.length + g) * (F.height + g) / Math.max(1, pathsArea(out)) + 1e-6);
  }
  const orientedRing = (r) => (ringArea(r) < 0 ? r.slice().reverse() : r);
  /* One task: msg {layout, t, si, n (copies to try first; 0: one more than the layout has), seconds, seed, bestFitness, sheetQueue}.
   * Posts layout {result} for every better whole layout. info: {n: most copies that fitted, tried: the number that did not, ratio: how
   * long that one was (1 = the sheet)}. */
  function solveRepeat(job, core, wasm, msg, post) {
    const t0 = Date.now(), info = { kind: 'repeat', ok: false, n: 0, tried: 0, ratio: null, error: '', ms: 0 };
    try {
      const { t, si } = msg, all = job.instances.filter((i) => i.t === t);
      let best = msg.bestFitness === undefined || msg.bestFitness === null ? Infinity : msg.bestFitness;
      const offer = (one) => {
        const res = repeatSheet(job, core, one, si, msg.sheetQueue, { maxFitness: best, anyAngle: !!msg.free || !!(job.cfg && job.cfg.freeRotation), from: msg.layout });
        if (!res) return;
        best = res.fitness; res.by = 'sparrow'; info.ok = true;
        post({ type: 'layout', result: res });
      };
      let have = fullestOf(msg.layout, t, si);
      if (!have) { const r = core.evaluate(all.map((i) => ({ id: i.id, t, r: 0 })), [si], null, false); have = r.sheets.length ? r.sheets[0].placements : []; }
      if (!have.length) throw new Error('it does not fit the sheet');
      info.n = have.length;
      have = rawOf(have); // (microns, as fitOne gives them)
      if (have.length * 2 <= all.length) offer(have);
      const most = Math.min(REPEAT.max, mostOf(job, t, si));
      let step = 1, n = Math.max(msg.n | 0, have.length + 1);
      while (n * 2 <= all.length && n <= most) {
        post({ type: 'repeat', n: info.n, trying: n });
        const units = all.slice(0, n).map((i) => ({ id: i.id, ids: [i.id], t }));
        const f = fitOne(job, core, wasm, null, units, si, { seconds: msg.seconds, seed: String(+msg.seed + n), extra: msg.extra, free: msg.free });
        if (f.pl) { info.n = n; info.tried = 0; info.ratio = null; offer(f.pl); step = Math.min(step * 2, Math.max(1, Math.round(n / 20))); } else {
          info.tried = n; info.ratio = f.len === null ? null : f.len / f.L;
          if (step === 1) break;
          step = 1;
        }
        n = info.n + step;
        if (Date.now() - t0 > REPEAT.budget) break;
      }
      if ((info.n + 1) * 2 > all.length || info.n >= most) info.full = true;
    } catch (e) { info.error = String(e && e.message || e); info.full = true; }
    info.ms = Date.now() - t0;
    return info;
  }

  const runSeconds = (done, index) => (done > 0 ? NEXT_RUN : index ? FIRST_RUN : QUICK_RUN);
  // ---------- several sheets, emptying the emptiest sheet ----------
  /* Next to the best layout the driver keeps a working layout (D.line) in which only one thing counts: less on the emptiest sheet (the
   * donor; see unitCost). A step brings a part of the donor (or an unplaced one) onto another sheet, in most tries for one or two easier parts
   * that leave;
   * sparrow has a few seconds to fit them. Such a step seldom gives a better layout at once (the fitness looks at the offcut), so after
   * every step the donor is squeezed to one side and offered as the best. Tries are drawn at random and never repeated. */
  Object.assign(PLAN, { pourCut: [[2000, 1.2], [3000, 1.13], [5000, 1.1]], pourDens: 0.95, pourMix: 4, pourGain: 0.045 });
  function mulberry(a) { return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  /* What a part takes from the offcut: awkward parts keep a large rectangle busy however little is left on the sheet, plain ones lie in a
   * neat block. So a part counts half by its net area (holes' contents by theirs) and half by its smallest box. */
  const boxOf = new WeakMap();
  function minBox(type) {
    let v = boxOf.get(type);
    if (v !== undefined) return v;
    const H = GAh.hull(type.rings[0]);
    v = Infinity;
    for (let i = 0; i < H.length; i++) {
      const a = H[i], b = H[(i + 1) % H.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l < 1e-9) continue;
      const cx = (b[0] - a[0]) / l, cy = (b[1] - a[1]) / l;
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of H) { const x = p[0] * cx + p[1] * cy, y = p[1] * cx - p[0] * cy; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      v = Math.min(v, (x1 - x0) * (y1 - y0));
    }
    if (!isFinite(v)) v = 0;
    boxOf.set(type, v);
    return v;
  }
  const unitCost = (job, u) => 0.5 * unitNet(job, u) + 0.5 * minBox(job.types[u.t]);
  // the sheet that is easiest to empty: {k, eff (share of the sheet), area (its parts by unitCost, mm2)}, or null when no sheet can give or take
  function donorOf(job, layout) {
    let d = null;
    if (layout.sheets.length < 2) return null;
    const U = layoutUnits(job, layout);
    layout.sheets.forEach((sh, k) => {
      const rc = sheetRect(job, sh.si);
      if (!rc) return;
      const area = U.sheets[k].reduce((s, u) => s + unitCost(job, u), 0), eff = area / ((rc.x1 - rc.x0) * (rc.y1 - rc.y0) - zoneArea(job, sh.si));
      if (!d || eff < d.eff) d = { k, eff, area };
    });
    return d;
  }
  // is a a step on from b: fewer parts without a place, fewer sheets, less on the emptiest sheet; then the better fitness
  function pourBetter(job, a, b) {
    if (!b) return true;
    const u = (a.unplaced || []).length - (b.unplaced || []).length || a.sheets.length - b.sheets.length;
    if (u) return u < 0;
    const x = donorOf(job, a), y = donorOf(job, b), d = (x ? x.area : 0) - (y ? y.area : 0);
    return Math.abs(d) > 1 ? d < 0 : a.fitness < b.fitness - 1e-9;
  }
  function pourTask(job, layout, mem, rnd, running) {
    const d = donorOf(job, layout);
    if (!d) return null;
    const U = layoutUnits(job, layout), m = Math.max(0, +(job.cfg && job.cfg.margin) || 0), pool = U.unplaced.length ? U.unplaced : U.sheets[d.k];
    const sq = 'psq' + sigOf(layout.sheets[d.k].si, U.sheets[d.k]);
    if (!mem.has(sq) && U.sheets[d.k].length > 1 && U.sheets[d.k].length <= MAX_ITEMS) { mem.add(sq); return { kind: 'squeeze', pour: true, k: d.k, si: layout.sheets[d.k].si, extras: [], key: sq, sig: sq, seconds: 10 }; }
    const to = layout.sheets.map((_, k) => k).filter((k) => k !== d.k && sheetRect(job, layout.sheets[k].si) && U.sheets[k].length && U.sheets[k].length < MAX_ITEMS);
    if (!to.length || !pool.length) return null;
    for (let g = 0; g < 400; g++) {
      const k = to[Math.floor(rnd() * to.length)], sh = layout.sheets[k], rc = sheetRect(job, sh.si), units = U.sheets[k], u = pool[Math.floor(rnd() * pool.length)];
      const A = (rc.x1 - rc.x0 - 2 * m) * (rc.y1 - rc.y0 - 2 * m) - zoneArea(job, sh.si), used = units.reduce((s, x) => s + x.area, 0);
      let out = [];
      if (rnd() < 0.6 || used + u.area > 0.93 * A) {
        const loose = new Set(sh.placements.filter((p) => typeof p.gs !== 'string').map((p) => p.id)), cost = unitCost(job, u);
        let c = units.filter((x) => x.ids.length === 1 && loose.has(x.id) && unitCost(job, x) < 0.95 * cost);
        if (c.length) out = [c[Math.floor(rnd() * c.length)]];
        if (out.length && rnd() < 0.35) { // (two easy ones for one awkward one)
          c = c.filter((x) => x !== out[0] && unitCost(job, x) + unitCost(job, out[0]) < 0.95 * cost);
          if (c.length) out.push(c[Math.floor(rnd() * c.length)]);
        }
      }
      const more = u.area - out.reduce((s, x) => s + x.area, 0);
      if (used + more > PLAN.pourDens * A || (g < 300 && more > PLAN.pourGain * A)) continue; // (small steps: larger ones hardly ever fit)
      const free = rnd() < 0.5 && !!(job.cfg && job.cfg.freeRotation), key = 'p' + sh.si + ':' + units.filter((x) => !out.includes(x)).concat(u).map((x) => x.t).sort((a, b) => a - b).join(',') + (free ? 'f' : '');
      if (mem.has(key) || running.some((r) => r.key === key)) continue;
      mem.add(key);
      return { kind: 'swap', pour: true, free, k, si: sh.si, extras: [u.id], out: out.map((x) => x.id), key, sig: key, seconds: 10 };
    }
    return null;
  }

  // all angles (see listAngles): the fourth worker always, the others every third run
  const extraAngles = (done, index) => index === 3 || done % 3 === 2;
  const seedFor = (base, n) => String(base + 7919 * n);
  function threadSplit(total) {
    total = Math.max(1, total | 0);
    if (total < 2) return { sparrow: 0, nest: total };
    const k = Math.max(1, Math.min(4, Math.floor(total / 4)));
    return { sparrow: k, nest: Math.max(1, total - k) };
  }

  /* The scheduling of the sparrow workers, the same in the app and in the benchmark (they only send and receive messages): single mode as
   * above, multi mode with the tasks of planTasks, one per free worker (different sheets first). hooks: {best() -> {layout} of the best
   * layout that sparrow may start from, or null; offer(layout) -> true when it became the best; post(w, msg); pump() (the host's own
   * pump, it ends up in driver.pump); stop(why, quiet) (sparrow is off for this run, its threads go back to the nesting search);
   * progress(area), optional (the working layout moved so many mm2 off the emptiest sheet); compact() (a layout of sparrow became the best: compact it); seed() -> the seed of the next run; trivial() (the search has nothing
   * more to try by itself); now() -> ms; event(e), optional and for display only (the activity panel): {type: 'start', worker, kind,
   * k, parts, task} when a worker starts a task (kind 'single' for a one-sheet run, k the sheet index or -1, parts the number of units
   * it adds), {type: 'end', worker, kind, k, parts, ok, improved} when it is over}. Workers (the host's objects) carry busy, ready, index, runs, noFit, improved, task, base, pending. */
  function createDriver(job, hooks, opts) {
    // schedules: 'fill' (fill and squeeze tasks on every sheet, the default: see README for the measurements) or 'worst' (worst sheet first)
    const given = opts && opts.methods, methods = Object.assign(PLAN.schedule === 'worst' ? { fill: false, strip: true, worst: true } : { fill: true, strip: false, worst: false, all: !(given && given.fill !== undefined) }, given); // all: every sheet at once (solveAll), next to the others
    if (given && given.fill && given.worst === undefined) methods.worst = false;
    const emit = (type, w, extra) => { // (display only: never read back)
      if (typeof hooks.event !== 'function') return;
      const t = w.task;
      try { hooks.event(Object.assign({ type, worker: w.index, kind: t ? t.kind : 'single', k: t && t.k !== undefined ? t.k : -1, parts: t && t.extras ? t.extras.length : 0, task: t || null }, extra)); } catch (e) { /* a broken listener must not stop the search */ }
    };
    // adaptive threads (js/allocator.js): hooks.maxRun() -> seconds, the longest a run may take while other techniques compete for the threads (else no limit)
    const capSec = (sec) => { const m = typeof hooks.maxRun === 'function' ? hooks.maxRun() : 0; return m > 0 ? Math.min(sec, m) : sec; };
    // "Free rotations": every other run of a worker without a list of angles (far more to search: in the same time often less tight than the good angles of the list)
    const freeRun = (w) => !!(job.cfg && job.cfg.freeRotation) && (w.index + w.runs) % 2 === 1;
    const D = { mode: modeOf(job).mode, plan: newPlan(), focus: null, idleSince: null, methods, strip: { runs: 0, wins: 0, fails: 0 }, lastWin: null };
    D.plan.byLast = !!methods.worst;
    const pourOn = !!(job.cfg && job.cfg.pour) && !methods.worst, pourMem = new Set(), pourRnd = mulberry(((job.cfg && job.cfg.seed) | 0) + 1);
    let pourNext = null; // (a task drawn by waiting() and not started yet, for the layout it was drawn for)
    D.line = null; D.pours = { tries: 0, ok: 0 };
    const syncLine = (b) => { if (pourBetter(job, b.layout, D.line)) D.line = b.layout; };
    const drawPour = (b) => {
      if (!pourOn || D.mode !== 'multi') return null;
      syncLine(b);
      if (!pourNext || pourNext.line !== D.line) { const task = pourTask(job, D.line, pourMem, pourRnd, running(wsAll)); pourNext = task ? { line: D.line, task } : null; }
      return pourNext && pourNext.task;
    };
    // a step of the working layout: kept when it is one, and offered as the best
    const takeLine = (w, layout) => {
      const old = D.line;
      if (hooks.offer(layout)) { w.improved = true; D.lastWin = hooks.now(); }
      if (!pourBetter(job, layout, old)) return false;
      D.line = layout;
      const x = donorOf(job, layout), y = old && donorOf(job, old), gain = (y ? y.area : 0) - (x ? x.area : 0);
      if (gain > 1 && old.sheets.length === layout.sheets.length) { D.pours.ok++; D.lastWin = hooks.now(); if (typeof hooks.progress === 'function') hooks.progress(gain); }
      return true;
    };
    const rectQueue = () => job.queue.every((si) => plainRect(job, si));
    const work = (b) => nextWork(job, b.layout, D.plan, running(wsAll), { strip: methods.strip && rectQueue() });
    let wsAll = [];
    const stripOk = () => methods.strip && !methods.worst && D.mode === 'multi' && job.queue.every((si) => plainRect(job, si)) && (!methods.fill || D.strip.fails < PLAN.stripFails);
    const stripWorker = (w, ws) => (!methods.fill ? true : w.index < (ws.length >= 4 ? 2 : PLAN.stripWorkers));
    // all sheets at once (solveAll): every other worker, the first one too
    D.all = { runs: 0 };
    let allWhy = null;
    const allOk = () => { if (!methods.all || D.mode !== 'multi') return false; if (allWhy === null) allWhy = reasonAll(job); return !allWhy; };
    const allWorker = (w) => !methods.fill || w.index % 2 === 0;
    // the same part on several sheets: how many fit on one, and that sheet repeated (solveRepeat)
    D.rep = null;
    const nextRepeat = () => {
      if (!methods.all || D.mode !== 'multi') return null;
      if (!D.rep) D.rep = repeatTypes(job).map((r) => Object.assign(r, { n: 0, tries: 0, near: Infinity, done: false }));
      const b = hooks.best();
      if (b && b.layout !== D.repSeen) { // a fuller sheet, whoever found it: it goes on all sheets (solveRepeat begins with that)
        D.repSeen = b.layout;
        for (const r of D.rep) { const h = fullestOf(b.layout, r.t, r.si); if (r.n && h && h.length > r.n) { r.n = h.length; r.done = false; r.tries = 0; r.near = Infinity; } }
      }
      return D.rep.find((r) => !r.done) || null;
    };
    const repeatDone = (r, info) => {
      if (info.full && info.n >= r.n) { r.done = true; r.n = info.n; return; }
      if (info.n > r.n) { r.n = info.n; r.tries = 0; r.near = Infinity; }
      if (info.tried !== r.n + 1) return; // (another run is further by now)
      r.tries++; if (info.ratio) r.near = Math.min(r.near, info.ratio);
      if (r.tries >= (r.near <= REPEAT.close ? REPEAT.closeFails : REPEAT.fails)) r.done = true;
    };
    // how many copies go on one sheet, for the host: {t, n (so far), trying, done}; first: nothing else matters yet, all threads may help
    D.perSheet = () => { const r = D.rep && D.rep[0]; return r ? { t: r.t, n: r.n, trying: Math.max(r.trying || 0, r.n + 1), done: r.done, first: !r.done && r.tries < REPEAT.fails && !job.instances.some((i) => i.t !== r.t) } : null; };
    const running = (ws) => ws.filter((x) => x.busy && x.task).map((x) => x.task);
    D.pump = (ws) => {
      wsAll = ws;
      const b = hooks.best();
      if (!b) return;
      for (const w of ws) {
        if (w.busy || !w.ready) continue;
        if (D.mode === 'single') {
          if (hooks.trivial() && w.runs > 0) continue; // (a trivial search ends after sparrow's first run)
          w.busy = true; w.improved = false; w.kind = 'single';
          emit('start', w);
          hooks.post(w, { type: 'solve', layout: b.layout, seconds: capSec(runSeconds(w.runs, w.index)), extra: extraAngles(w.runs, w.index), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
        } else if (methods.worst) {
          const task = work(b);
          if (!task) continue;
          w.busy = true; w.improved = false; w.kind = 'multi'; w.task = task; w.base = b.layout; w.pending = null; D.idleSince = null;
          emit('start', w);
          if (task.kind === 'strip') {
            D.plan.stripDone = true; D.strip.runs++;
            hooks.post(w, { type: 'solveStrip', layout: b.layout, seconds: capSec(PLAN.stripSeconds), tries: 1, extra: extraAngles(w.runs, w.index), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
            continue;
          }
          const kept = task.k >= 0 && b.layout.sheets[task.k] ? D.plan.work.get(workKey(b.layout, task.k)) : null;
          const top = rankSheets(job, b.layout).find((r) => !recFor(job, b.layout, D.plan, r.k).done); // (what the status line names: the worst sheet that is not done)
          D.focus = top ? { k: top.k, eff: top.eff, kind: task.kind } : null;
          hooks.post(w, { type: 'solveSheet', layout: b.layout, task, work: kept || null, seconds: capSec(task.seconds || 10), stallMs: PLAN.stallS * 1000, extra: extraAngles(w.runs, w.index), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
        } else {
          const goAll = () => {
            const n = D.all.runs++;
            w.busy = true; w.improved = false; w.kind = 'multi'; w.task = { kind: 'all', key: 'all' + n, k: -1 }; w.base = b.layout; w.pending = null; D.idleSince = null;
            emit('start', w);
            hooks.post(w, { type: 'solveAll', layout: b.layout, scratch: n % 4 === 3 && !(b.layout.unplaced || []).length, wait: n % 2 === 0, seconds: capSec(PLAN.allSeconds), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
          };
          const rep = nextRepeat();
          // (other parts in the job: how many of one part fit is only a side question, every other run, and never the first of the first worker)
          const only = rep && !job.instances.some((i) => i.t !== rep.t);
          if (rep && (only ? rep.tries < REPEAT.fails || (w.index + w.runs) % 2 === 0 : !allOk() || (w.index + w.runs) % 2 === 1)) {
            w.busy = true; w.improved = false; w.kind = 'multi'; w.task = { kind: 'repeat', key: 'repeat' + rep.t, k: -1, rep }; w.base = b.layout; w.pending = null; D.idleSince = null;
            emit('start', w);
            hooks.post(w, { type: 'solveRepeat', layout: b.layout, t: rep.t, si: rep.si, n: rep.n ? rep.n + 1 : 0, seconds: REPEAT.seconds, extra: extraAngles(w.runs, w.index), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
            continue;
          }
          if (allOk() && allWorker(w)) { goAll(); continue; }
          if (stripOk() && stripWorker(w, ws)) {
            D.strip.runs++;
            w.busy = true; w.improved = false; w.kind = 'multi'; w.task = { kind: 'strip', key: 'strip' + D.strip.runs, k: -1 }; w.base = b.layout; w.pending = null; D.idleSince = null;
            emit('start', w);
            hooks.post(w, { type: 'solveStrip', layout: b.layout, seconds: capSec(PLAN.stripSeconds), tries: D.strip.runs === 1 ? 0 : 1, extra: extraAngles(w.runs, w.index), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
            continue;
          }
          const pour = (w.index + w.runs) % PLAN.pourMix !== 0 || !methods.fill || !nextTask(job, b.layout, D.plan, running(ws)) ? drawPour(b) : null;
          if (pour) {
            pourNext = null; D.pours.tries++;
            w.busy = true; w.improved = false; w.kind = 'multi'; w.task = pour; w.base = D.line; w.pending = null; D.idleSince = null;
            emit('start', w);
            hooks.post(w, { type: 'solveSheet', layout: D.line, task: pour, seconds: 10, stallMs: pour.kind === 'squeeze' ? 3000 : 0, free: !!pour.free, extra: true, seed: hooks.seed(), bestFitness: null, sheetQueue: job.queue });
            continue;
          }
          if (!methods.fill) continue;
          const task = nextTask(job, b.layout, D.plan, running(ws));
          if (!task) { if (allOk()) goAll(); continue; } // (sheets the other methods cannot work on, or nothing left to try there)
          w.busy = true; w.improved = false; w.kind = 'multi'; w.task = task; w.base = b.layout; w.pending = null; D.idleSince = null;
          emit('start', w);
          hooks.post(w, { type: 'solveSheet', layout: b.layout, task, seconds: capSec(task.seconds), extra: extraAngles(w.runs, w.index), free: freeRun(w), seed: hooks.seed(), bestFitness: b.layout.fitness, sheetQueue: job.queue });
        }
      }
      if (D.mode === 'multi' && ws.length) { // nothing to try for a while, or nothing won for a while: the threads go back to the nesting search
        if (D.lastWin === null) D.lastWin = hooks.now();
        if (D.lastWin !== null && hooks.now() - D.lastWin > PLAN.noWinMs && !drawPour(b)) { hooks.stop('no improvement for a while', true); return; }
        if (ws.some((w) => w.busy) || (methods.worst ? !!nextWork(job, b.layout, D.plan, [], { strip: methods.strip && rectQueue() }) : (methods.fill && nextTask(job, b.layout, D.plan, [])) || stripOk() || allOk() || !!nextRepeat() || !!drawPour(b))) D.idleSince = null;
        else if (D.idleSince === null) D.idleSince = hooks.now();
        else if (hooks.now() - D.idleSince > PLAN.idleMs) hooks.stop('nothing left to try', true);
      }
    };
    // there is something to try on the working layout (the host gives it more threads when the other techniques are quiet)
    D.pouring = () => { const b = hooks.best(); return !!b && !!drawPour(b); };
    // a trivial search waits while sparrow has work: a run going, or (single) its first run still to come, or (multi) a task to start
    D.waiting = (ws) => {
      if (ws.some((w) => w.busy)) return true;
      const b = hooks.best();
      if (!b) return false;
      return D.mode === 'single' ? ws.some((w) => w.runs < 1) : methods.worst ? !!nextWork(job, b.layout, D.plan, [], { strip: methods.strip && rectQueue() }) : (methods.fill && !!nextTask(job, b.layout, D.plan, [])) || stripOk() || (allOk() && D.all.runs < 1) || !!(nextRepeat() && nextRepeat().tries < 1) || !!drawPour(b);
    };
    const end = (w, ok) => { // a task is over
      emit('end', w, { ok: !!ok, improved: !!w.improved });
      if (methods.worst && w.task) { if (w.task.kind === 'strip') { if (ok) D.strip.wins++; else D.strip.fails++; } reportWork(D.plan, w.task, ok); }
      else if (w.task && w.task.rep) repeatDone(w.task.rep, w.info || {});
      else if (w.task && w.task.pour) { /* (its own memory) */ } else if (w.task && w.task.kind === 'all') { /* (never used up) */ } else if (w.task && w.task.kind === 'strip') { if (ok) { D.strip.wins++; D.strip.fails = 0; } else D.strip.fails++; } else if (w.task) reportTask(D.plan, w.task, ok);
      w.busy = false; w.task = null; w.base = null; w.pending = null;
      if (w.improved) hooks.compact();
      hooks.pump();
    };
    D.onMessage = (ws, w, m) => {
      if (m.type === 'ready') { w.ready = true; hooks.pump(); }
      else if (m.type === 'repeat') { const r = w.task && w.task.rep; if (r) { if (m.n > r.n) { r.n = m.n; r.tries = 0; r.near = Infinity; } r.trying = m.trying; } }
      else if (m.type === 'improve') { if (m.result && hooks.offer(m.result)) { w.improved = true; D.lastWin = hooks.now(); } }
      else if (m.type === 'work') { const sh = m.work; D.plan.work.set(sh.si + ':' + sh.ids, sh); D.lastWin = hooks.now(); } // (kept as the working state of that sheet; not offered)
      else if (m.type === 'layout') { if (hooks.offer(m.result)) { w.improved = true; D.lastWin = hooks.now(); } } // (a whole layout: no base to merge into)
      else if (m.type === 'sheet') {
        const b = hooks.best();
        if (w.task && w.task.pour) { if (D.line === w.base) { if (takeLine(w, m.result)) w.base = D.line; } else w.pending = m; return; } // (the working layout)
        if (b && b.layout === w.base) { if (hooks.offer(m.result)) { w.improved = true; w.base = m.result; D.lastWin = hooks.now(); } } else w.pending = m; // (the best moved on: merged when the run is over)
      } else if (m.type === 'solved') {
        w.runs++;
        if (w.kind === 'multi') {
          const b = hooks.best();
          w.info = m.info;
          if (w.pending && b) { hooks.post(w, { type: 'merge', cur: w.task && w.task.pour ? D.line : b.layout, merge: w.pending.merge, sheetQueue: job.queue }); return; }
          end(w, !!(m.info && m.info.ok));
          return;
        }
        emit('end', w, { ok: !!w.improved, improved: !!w.improved });
        w.busy = false;
        w.noFit = m.info && m.info.fits ? 0 : w.noFit + 1;
        if (w.noFit >= 2) { // it cannot beat the nesting search on one strip: several sheets are still worth a try
          const b = hooks.best();
          if (b && (b.layout.sheets.length > 1 || (b.layout.unplaced || []).length) && job.queue.some((si) => sheetRect(job, si))) {
            D.mode = 'multi';
            for (const x of ws) x.noFit = 0;
            hooks.pump();
          } else hooks.stop('no layout short enough for the sheet', true);
          return;
        }
        if (w.improved) hooks.compact();
        hooks.pump();
      } else if (m.type === 'merged') { // the result of a task that was made for an older best layout
        const p = w.pending;
        if (w.task && w.task.pour) { if (m.result) takeLine(w, m.result); end(w, !!m.result); return; }
        if (m.result) { if (hooks.offer(m.result)) { w.improved = true; D.lastWin = hooks.now(); } } else if (p && hooks.offer(p.result)) { w.improved = true; D.lastWin = hooks.now(); }
        end(w, !!(w.info && w.info.ok));
      } else if (m.type === 'failed') hooks.stop(m.message);
    };
    return D;
  }

  /* Debug mode (js/profiler.js): the main functions are replaced by timed copies (call once, with the profiler enabled; the time inside the solver is
   * measured by the worker around wasm.run). */
  function _profile(P) {
    if (!P || !P.enabled || !P.enabled() || _profile.done) return;
    _profile.done = true;
    toInput = P.fn('bridge.toInput', toInput); fromSolution = P.fn('bridge.fromSolution', fromSolution); solve = P.fn('bridge.solve', solve);
    solveSheet = P.fn('bridge.solveSheet', solveSheet); solveStrip = P.fn('bridge.solveStrip', solveStrip); mergeSheet = P.fn('bridge.mergeSheet', mergeSheet);
    rootsOf = P.fn('bridge.rootsOf', rootsOf); layoutUnits = P.fn('bridge.layoutUnits', layoutUnits); outline = P.fn('bridge.outline', outline);
    Object.assign(SparrowBridge, { toInput, fromSolution, solve, solveSheet, solveStrip, mergeSheet, rootsOf, layoutUnits, outline });
  }
  const SparrowBridge = { _profile, poseOf, decompose, mul, angDiff, solve, solveSheet, solveAll, solveRepeat, repeatTypes, mostOf, repeatSheet, fullness, level, fitOne, sheetReason, REPEAT, ALL, allInput, reasonAll, solveGaps, applyWork, makeStall, sheetEff, rankSheets, focusTasks, swapTasks, gapsTask, nextWork, reportWork, recFor, solveStrip, pickUnits, unitReach, mergeSheet, runSeconds, extraAngles, seedFor, threadSplit, reason, modeOf, sheetRect, plainRect, zonesOf, zoneArea, buildKey, toInput, fromSolution, rectOf, frameOf, clearanceOf, outline, simplifyOutward, rootsOf, layoutUnits, newPlan, planTasks, reportTask, nextTask, createDriver, PLAN, MAX_ITEMS, donorOf, pourBetter, pourTask, mulberry };
  root.SparrowBridge = SparrowBridge;
  if (typeof module !== 'undefined' && module.exports) module.exports = SparrowBridge;
})(typeof self !== 'undefined' ? self : globalThis);
