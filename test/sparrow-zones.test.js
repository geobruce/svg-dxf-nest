// sparrow on sheets with no-cut zones near the two ends of the strip (js/sparrow-bridge.js: zonesOf, buildKey, the key item, the unrolling in
// fromSolution): the zones the key can stand for, its geometry (both directions), what is refused, the unrolling of a synthetic answer, the
// modes, and two real 10 s runs of the wasm solver (one strip, and one task on a job with several sheets) whose adopted layouts are checked
// again here on the true outlines, against the real zones.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const NestCore = require('../js/nest-core.js');
const SB = require('../js/sparrow-bridge.js');
const Geo = require('../js/geometry.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const check = (ok, ...a) => { if (!ok) fail(...a); return ok; };
const near = (a, b, e) => Math.abs(a - b) <= e;

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const ellipse = (rx, ry, cx, cy, n = 48) => { const p = []; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; p.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); } return p; };
const circle = (r, cx = 0, cy = 0, n = 48) => ellipse(r, r, cx, cy, n);
const Lshape = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 50], [0, 50]];
const net = (rings) => Math.abs(Geo.area(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
const type = (rings, orient) => { const t = { rings, area: net(rings) }; if (orient) t.orient = orient; return t; };
const FIXED = { rotations: 1, flip: false, grain: null };

const BASE_CFG = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: true, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5, fillHoles: true };
// sheetDefs: [{w, h, keepouts?}], queue: sheet index per sheet of the job
function mkJob(types, counts, sheetDefs, queue, cfgOver) {
  const cfg = Object.assign({}, BASE_CFG, cfgOver || {});
  const sheets = sheetDefs.map((s) => Object.assign({ rings: [rect(s.w, s.h)], area: s.w * s.h, bbW: s.w, bbH: s.h }, s.keepouts ? { keepouts: s.keepouts } : {}));
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  const core = NestCore.create({ types, sheets, cfg, counts, seeds: [] });
  return { types, sheets, queue, instances, cfg, counts, core };
}
const bridgeJob = (j) => ({ types: j.types, sheets: j.sheets, queue: j.queue, instances: j.instances, cfg: j.cfg });
const pl = (id, t, x, y, angle = 0, flip = false) => ({ id, t, angle, flip, r: -1, x, y, xi: Math.round(x * 1000), yi: Math.round(y * 1000) });
const raw = (p) => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi });
const zeroBB = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
const sheetOf = (si, placements) => ({ si, placements, bbMM: zeroBB });
const layoutOf = (sheets, unplaced) => ({ sheets, unplaced: unplaced || [], unplacedItems: [] });

// ---- independent geometry (plain, no clipper): world outlines, distances ----
const world = (types, p) => {
  const a = (p.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), x = p.xi / 1000, y = p.yi / 1000;
  return types[p.t].rings[0].map(([qx, qy]) => { const fx = p.flip ? -qx : qx; return [c * fx - s * qy + x, s * fx + c * qy + y]; });
};
const inside = (pt, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const segD = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy; let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy); };
const crosses = (a, b, c, d) => { const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b); };
function dist(A, B) { // 0 when the outlines touch or overlap
  for (let i = 0; i < A.length; i++) for (let j = 0; j < B.length; j++) if (crosses(A[i], A[(i + 1) % A.length], B[j], B[(j + 1) % B.length])) return 0;
  if (inside(A[0], B) || inside(B[0], A)) return 0;
  let d = Infinity;
  for (const p of A) for (let j = 0; j < B.length; j++) d = Math.min(d, segD(p, B[j], B[(j + 1) % B.length]));
  for (const p of B) for (let j = 0; j < A.length; j++) d = Math.min(d, segD(p, A[j], A[(j + 1) % A.length]));
  return d;
}
/* A layout checked on its own: every part once (and none unplaced), inside the sheet by the margin, parts spacing apart, zones kGap away
 * (0.03 mm is the engine's tolerance). Returns the list of problems. */
function verify(job, layout) {
  const errs = [], seen = new Set(), sp = job.cfg.spacing, m = job.cfg.margin, kg = job.cfg.keepoutGap, tol = 0.03;
  if ((layout.unplaced || []).length) errs.push('unplaced parts ' + layout.unplaced.length);
  for (const s of layout.sheets) {
    const sh = job.sheets[s.si], P = s.placements.map((p) => ({ id: p.id, ring: world(job.types, p) }));
    for (const p of P) {
      if (seen.has(p.id)) errs.push('part ' + p.id + ' twice'); seen.add(p.id);
      for (const [x, y] of p.ring) if (x < m - tol || y < m - tol || x > sh.bbW - m + tol || y > sh.bbH - m + tol) { errs.push('part ' + p.id + ' outside the margin'); break; }
      for (const z of sh.keepouts || []) { const d = dist(p.ring, z); if (d < kg - tol) errs.push('part ' + p.id + ' is ' + d.toFixed(3) + ' from a zone (gap ' + kg + ')'); }
    }
    for (let i = 0; i < P.length; i++) for (let j = 0; j < i; j++) { const d = dist(P[i].ring, P[j].ring); if (d < sp - tol) errs.push('parts ' + P[i].id + ' and ' + P[j].id + ' are ' + d.toFixed(3) + ' apart'); }
  }
  if (seen.size !== job.instances.length) errs.push(seen.size + ' parts of ' + job.instances.length);
  return errs;
}
const bb = (ring) => ring.reduce((b, [x, y]) => ({ x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

// 400 x 200 sheet, usable 390 x 190 (margin 5): rectangles in the two left corners, circles in the right ones
const SW = 400, SH = 200;
const cornerZones = () => [rect(50, 50, 0, 0), rect(50, 50, 0, 150), circle(25, 390, 25), circle(25, 390, 175)];
const keyOf = (T) => T.input.items[T.input.items.length - 1];

(async function main() {
  const t0 = Date.now();
  const sq = type([rect(30, 20)], FIXED);
  const c = 2.004, g = 5 - c + 0.03; // the clearance; how much a zone grows (keepout gap 5)

  // ---------- 1. no zones: nothing changes ----------
  {
    const types = [type([rect(60, 40)]), type([Lshape]), type([rect(30, 30)])];
    const counts = [4, 3, 5];
    const plain = mkJob(types, counts, [{ w: SW, h: SH }], [0]);
    const margin = mkJob(types, counts, [{ w: SW, h: SH, keepouts: [rect(2, 2, 0, 0)] }], [0]); // (a zone in the margin only: nothing of it is left)
    check(SB.zonesOf(bridgeJob(margin), 0) === null, 'a zone in the margin is ignored', JSON.stringify(SB.zonesOf(bridgeJob(margin), 0)));
    check(SB.zonesOf(bridgeJob(plain), 0) === null, 'no zones: null');
    for (const purpose of [undefined, 'single', 'fill', 'squeeze', 'compress']) {
      const A = SB.toInput(bridgeJob(plain), plain.core.oris, null, false, false, purpose), B = SB.toInput(bridgeJob(margin), margin.core.oris, null, false, false, purpose);
      check(JSON.stringify(A.input) === JSON.stringify(B.input) && JSON.stringify(A.ctx) === JSON.stringify(B.ctx), 'a zone in the margin: the same input as without it', purpose);
      check(!A.key && !B.key && !A.ctx.key && A.input.items.length === 3, 'no key without zones', purpose);
      check(near(A.lenOf({ strip_width: 321.5 }), 321.5 - 2 * A.clearance, 1e-12), 'no key: the length is the old one');
    }
    check(SB.reason(bridgeJob(margin)) === null && SB.plainRect(bridgeJob(margin), 0) && SB.sheetRect(bridgeJob(margin), 0), 'a zone in the margin: a plain sheet');
    check(SB.zoneArea(bridgeJob(plain), 0) === 0, 'no zones: no swept area');
  }

  // ---------- 2. the key: geometry, gravity (x) ----------
  const types2 = [type([rect(60, 40)]), type([Lshape]), type([rect(30, 30)])];
  const job2 = mkJob(types2, [3, 2, 4], [{ w: SW, h: SH, keepouts: cornerZones() }], [0]);
  const bj2 = bridgeJob(job2);
  {
    const Z = SB.zonesOf(bj2, 0);
    if (check(Z && Z.ok && Z.nStart === 2 && Z.nEnd === 2, 'corner zones are supported', JSON.stringify(Z && { ok: Z.ok, why: Z.why, n: [Z.nStart, Z.nEnd] }))) {
      check(SB.zonesOf(bj2, 0) === Z, 'zonesOf is cached');
      const T = SB.toInput(bj2, job2.core.oris, null, true, false, 'fill'), K = keyOf(T), ring = K.shape.data;
      check(T.input.items.length === 4 && K.id === 3 && K.demand === 1 && K.allowed_orientations.length === 1 && K.allowed_orientations[0] === 0, 'key: one more item, demand 1, orientation 0', JSON.stringify(T.input.items.map((i) => [i.id, i.demand])));
      check(T.key && T.ctx.key && T.ctx.key.id === 3 && T.ctx.key.hasEnd, 'key in the context');
      const b = bb(ring);
      check(b.x0 === 0 && b.y0 === 0 && near(b.y1, 190 - 0.02, 1e-9), 'key: box at (0, 0), as high as the strip less 0.02', JSON.stringify(b));
      check(Geo.area(ring) > 0, 'key: counter-clockwise');
      const sL = T.ctx.key.sL;
      check(near(sL, 30 + g + c, 0.08), 'key: where the spine is (end bumps reach 30 + gap, then the clearance)', sL, 30 + g + c);
      check(near(b.x1, sL + 0.2 + c + 45 + g, 0.02), 'key: width', b.x1, sL + 0.2 + c + 45 + g);
      check(Math.abs(Geo.area(ring)) < 190 * (b.x1 - b.x0) - 5000, 'key: not a rectangle');
      const spine = sL + 0.1, kx = (u) => sL + 0.2 + c + u, ex = (u) => sL + u - 390 - c; // key x of the strip position u: at the start, at the end
      check(inside([kx(20), 20], ring) && inside([kx(20), 170], ring) && inside([ex(385), 25], ring) && inside([ex(385), 175], ring) && inside([spine, 100], ring) && inside([spine, 0.5], ring) && inside([spine, 189.4], ring), 'key: spine and the zones are in it');
      check(!inside([kx(20), 100], ring) && !inside([ex(385), 100], ring) && !inside([kx(60), 20], ring) && !inside([ex(330), 25], ring), 'key: nothing between the zones');
      check(Z.area > 4 * 1500 && Z.area < 20000 && Z.areaStart < Z.area && near(Z.endFrom, 360 - g, 0.02), 'swept area', Z.area, Z.areaStart, Z.endFrom);
      // the start-only key (a run for one strip): no end bumps
      const S = SB.toInput(bj2, job2.core.oris, null, true, false, 'single'), bs = bb(keyOf(S).shape.data);
      check(S.input.items.length === 4 && !S.ctx.key.hasEnd && S.ctx.key.sL === 0 && near(bs.x1, 0.2 + c + 45 + g, 0.02) && bs.x0 === 0, 'single: start bumps only', JSON.stringify(bs));
      check(near(S.lenOf({ strip_width: 300 }), 300 - 2 * c - 0.2 - c, 1e-9) && near(T.lenOf({ strip_width: 300 }), 300 - 2 * c - 0.2 - c, 1e-9), 'the key takes spine + clearance of the length');
      // a lot of material: both
      const big = mkJob([type([rect(100, 100)])], [6], [{ w: SW, h: SH, keepouts: cornerZones() }], [0]);
      const Bg = SB.toInput(bridgeJob(big), big.core.oris, null, true, false, 'single');
      check(SB.reason(bridgeJob(big)) === null && Bg.ctx.key.hasEnd, 'single: much material (over 85% of what is free before the end zones): both ends', SB.reason(bridgeJob(big)));
      const Sq = SB.toInput(bj2, job2.core.oris, null, true, false, 'squeeze'), Cm = SB.toInput(bj2, job2.core.oris, null, true, false, 'compress'), Df = SB.toInput(bj2, job2.core.oris, null, true);
      check(!Sq.ctx.key.hasEnd && !Cm.ctx.key.hasEnd && !Df.ctx.key.hasEnd, 'squeeze, compress and no purpose: start bumps only');
      // zones at the end only: no key unless there is a lot of material
      const endOnly = mkJob(types2, [3, 2, 4], [{ w: SW, h: SH, keepouts: [circle(25, 390, 25), circle(25, 390, 175)] }], [0]);
      const E1 = SB.toInput(bridgeJob(endOnly), endOnly.core.oris, null, true, false, 'single'), E2 = SB.toInput(bridgeJob(endOnly), endOnly.core.oris, null, true, false, 'fill');
      check(!E1.key && E1.input.items.length === 3 && E2.key && E2.ctx.key.hasEnd && E2.ctx.key.sL > 0, 'end zones only: no key to make the strip short, a key to fill the sheet');
      // an ellipse at the start, a rectangle that is half in the margin
      const mix = mkJob(types2, [3, 2, 4], [{ w: SW, h: SH, keepouts: [ellipse(30, 15, 20, 100), rect(60, 60, -30, -30)] }], [0]);
      const Zm = SB.zonesOf(bridgeJob(mix), 0);
      check(Zm && Zm.ok && Zm.nStart === 2, 'an ellipse and a rectangle half in the margin', JSON.stringify(Zm && Zm.why));
      const Km = keyOf(SB.toInput(bridgeJob(mix), mix.core.oris, null, true, false, 'single'));
      check(Geo.area(Km.shape.data) > 0 && Km.shape.data.length >= 8, 'key of the mix');
    }
  }

  // ---------- 3. the same in the other direction (gravity-y and box with a tall sheet) ----------
  {
    // the sheet turned: width H, height W, a point (X, Y) is at (H - Y, X); the strip along y has the same shape as the one along x of the original
    const mapped = cornerZones().map((r) => r.map(([X, Y]) => [SH - Y, X]));
    for (const cfg of [{ placement: 'gravity-y' }, { placement: 'box' }]) {
      const tall = mkJob(types2, [3, 2, 4], [{ w: SH, h: SW, keepouts: mapped }], [0], cfg);
      const Ta = SB.toInput(bridgeJob(tall), tall.core.oris, null, true, false, 'fill'), Tb = SB.toInput(bj2, job2.core.oris, null, true, false, 'fill');
      check(Ta.alongY && Ta.key && Ta.input.items.length === 4, 'alongY: a key too', cfg.placement);
      const norm = (r) => r.map((p) => p.map((v) => v.toFixed(2)).join(',')).sort().join(';');
      check(norm(keyOf(Ta).shape.data) === norm(keyOf(Tb).shape.data) && near(Ta.ctx.key.sL, Tb.ctx.key.sL, 1e-9), 'alongY: the same key as the sheet along x', cfg.placement);
    }
    // the sheet's bottom (y = 0) is the start along y
    const one = mkJob(types2, [3, 2, 4], [{ w: SH, h: SW, keepouts: [rect(50, 50, 0, 0)] }], [0], { placement: 'gravity-y' });
    const To = SB.toInput(bridgeJob(one), one.core.oris, null, true, false, 'single');
    check(To.key && !To.ctx.key.hasEnd, 'alongY: a zone at the bottom of the sheet is a start zone');
    const one2 = mkJob(types2, [3, 2, 4], [{ w: SH, h: SW, keepouts: [rect(50, 50, 0, SW - 50)] }], [0], { placement: 'gravity-y' });
    check(!SB.toInput(bridgeJob(one2), one2.core.oris, null, true, false, 'single').key && SB.toInput(bridgeJob(one2), one2.core.oris, null, true, false, 'fill').ctx.key.hasEnd, 'alongY: a zone at the top of the sheet is an end zone');
  }

  // ---------- 4. zones the key cannot stand for ----------
  {
    const mk = (z, cfg, w = SW, h = SH) => mkJob(types2, [3, 2, 4], [{ w, h, keepouts: z }], [0], cfg);
    const mid = mk([rect(60, 60, 170, 70)]);
    const r = SB.reason(bridgeJob(mid));
    check(r && /no-cut zones/.test(r) && SB.sheetRect(bridgeJob(mid), 0) === null && SB.plainRect(bridgeJob(mid), 0) === null, 'a zone in the middle: refused', r);
    check(SB.zonesOf(bridgeJob(mid), 0).ok === false, 'zonesOf: not ok');
    check(SB.modeOf(bridgeJob(mid)).mode === 'multi', 'a zone in the middle: all sheets at once');
    // a small zone that is nearer to one end is fine (3% of the sheet), a large one in the middle of a square sheet is not
    const near1 = mk([rect(10, 10, 100, 100)], null, 400, 400);
    check(SB.reason(bridgeJob(near1)) === null, 'a small zone 100 mm from the start: the swept area is below 3%', SB.reason(bridgeJob(near1)));
    check(SB.reason(bridgeJob(mk([rect(80, 80, 160, 160)], null, 400, 400))) !== null, 'a zone in the middle of a square sheet: refused');
    // the two ends reach into each other: together 0.8 of the length or more
    const long = mk([rect(200, 10, 0, 0), rect(200, 10, 200, 190)]);
    check(SB.zonesOf(bridgeJob(long), 0).ok === false, 'zones that reach along the sheet from both ends are refused', JSON.stringify(SB.zonesOf(bridgeJob(long), 0)));
    // a sheet that is not a rectangle keeps its zones out of it
    const nr = mkJob(types2, [3, 2, 4], [{ w: SW, h: SH, keepouts: [rect(50, 50)] }], [0]); nr.sheets[0].rings = [[[0, 0], [400, 0], [400, 200], [200, 300], [0, 200]]];
    check(SB.reason(bridgeJob(nr)) !== null && SB.zonesOf(bridgeJob(nr), 0) === null && SB.sheetRect(bridgeJob(nr), 0) === null, 'not a rectangle: refused as before');
    // the cache follows the settings: a larger gap sweeps more; another margin is another answer
    const a = SB.zonesOf(bj2, 0), j2 = Object.assign({}, bj2, { cfg: Object.assign({}, bj2.cfg, { keepoutGap: 15 }) }), b = SB.zonesOf(j2, 0);
    check(b && b !== a && b.area > a.area + 100 && SB.zonesOf(bj2, 0) === a, 'another keepout gap: another answer', a.area, b && b.area);
    const j3 = Object.assign({}, bj2, { cfg: Object.assign({}, bj2.cfg, { margin: 30 }) }), c3 = SB.zonesOf(j3, 0);
    check(c3 !== a && SB.zonesOf(bj2, 0) === a, 'another margin: another answer, the first one stays');
    // no gap at all: the zones shrink by the clearance, but are still there
    const j5 = Object.assign({}, bj2, { cfg: Object.assign({}, bj2.cfg, { keepoutGap: 0 }) }), z5 = SB.zonesOf(j5, 0);
    check(z5 && z5.ok && z5.area > 0 && z5.area < a.area, 'keepout gap 0: smaller zones, still a key', JSON.stringify(z5 && z5.why));
  }

  // ---------- 5. the unrolling of an answer of sparrow (synthetic) ----------
  {
    const m = 5;
    const mkSyn = (purpose) => {
      const job = mkJob([sq], [6], [{ w: SW, h: SH, keepouts: cornerZones() }], [0]);
      return { job, T: SB.toInput(bridgeJob(job), job.core.oris, null, false, false, purpose) };
    };
    const sheetBoxes = (T, sol) => {
      const back = SB.fromSolution(sol, T.ctx);
      return back && back.map((p) => world([sq], { angle: p.angle, flip: p.flip, xi: p.x, yi: p.y, t: 0 })).map((ring) => Object.assign({ ring }, bb(ring)));
    };
    for (const [purpose, hasEnd] of [['fill', true], ['single', false]]) {
      const { T } = mkSyn(purpose);
      const K = T.ctx.key, tx = 100, ty = c + 0.01, spL = tx + K.sL, spR = spL + K.sp;
      check(K.hasEnd === hasEnd, 'synthetic', purpose, 'hasEnd');
      const at = (x, y) => ({ item_id: 0, transformation: { rotation: 0, translation: [x, y] } });
      const key = (x, y) => ({ item_id: K.id, transformation: { rotation: 0, translation: [x, y] } });
      const rights = [[spR + c, c], [spR + c + 60, c + 50], [spR + c + 120, c + 100]], lefts = [[spL - c - 30, c + 100], [spL - c - 100, c], [spL - c - 60, c + 150]];
      const parts = rights.concat(lefts).map(([x, y]) => at(x, y)); // (the key somewhere in between)
      const mixed = [parts[3], parts[0], key(tx, ty), parts[4], parts[1], parts[5], parts[2]];
      const B = sheetBoxes(T, { strip_width: 0, layout: { placed_items: mixed } });
      if (!check(B && B.length === 6, 'synthetic', purpose, 'fromSolution gave', B && B.length)) continue;
      const rightExp = [[m, m], [m + 60, m + 50], [m + 120, m + 100]];
      const isRight = (o) => rightExp.some(([x, y]) => near(o.x0, x, 1e-3) && near(o.y0, y, 1e-3));
      // right of the spine: the first part is at the margin line, the others keep their distances
      check(B.filter(isRight).length === 3, 'synthetic', purpose, 'the parts right of the spine start at the margin line', JSON.stringify(B.map((o) => [o.x0, o.y0])));
      const leftB = B.filter((o) => !isRight(o));
      if (hasEnd) {
        // left of the spine: the first one ends at the end of the sheet (margin line), the others keep their distances
        check(leftB.length === 3 && leftB.some((o) => near(o.x1, SW - m, 1e-3) && near(o.y0, m + 100, 1e-3)) && leftB.some((o) => near(o.x1, SW - m - 70, 1e-3) && near(o.y0, m, 1e-3)) && leftB.some((o) => near(o.x1, SW - m - 30, 1e-3) && near(o.y0, m + 150, 1e-3)), 'synthetic fill: the left part goes to the end of the sheet', JSON.stringify(leftB.map((o) => [o.x1, o.y0])));
      } else {
        // no end bumps: the left part follows the right one, a clearance behind its furthest extent (m + 150)
        const lo = m + 150 + c;
        check(leftB.length === 3 && leftB.some((o) => near(o.x0, lo, 1e-3) && near(o.y0, m, 1e-3)) && leftB.some((o) => near(o.x0, lo + 70, 1e-3) && near(o.y0, m + 100, 1e-3)) && leftB.some((o) => near(o.x0, lo + 40, 1e-3) && near(o.y0, m + 150, 1e-3)), 'synthetic single: the left part follows the right part', JSON.stringify(leftB.map((o) => [o.x0, o.y0])), lo);
      }
      // refusals: key missing, the key off in y, a part across the spine
      check(SB.fromSolution({ layout: { placed_items: parts } }, T.ctx) === null, 'synthetic', purpose, 'no key: refused');
      check(SB.fromSolution({ layout: { placed_items: parts.concat([key(tx, ty + 0.05)]) } }, T.ctx) === null, 'synthetic', purpose, 'the key off in y: refused');
      check(SB.fromSolution({ layout: { placed_items: parts.concat([key(tx, c + 0.02)]) } }, T.ctx), 'synthetic', purpose, 'the key 0.02 up is fine');
      check(SB.fromSolution({ layout: { placed_items: parts.concat([key(tx, ty), key(tx, ty)]) } }, T.ctx) === null, 'synthetic', purpose, 'two keys: refused');
      check(SB.fromSolution({ layout: { placed_items: [at(spL - 5, c)].concat(parts.slice(1), [key(tx, ty)]) } }, T.ctx) === null, 'synthetic', purpose, 'a part across the spine: refused');
    }
    // parts on one side only
    {
      const { T } = mkSyn('fill'), K = T.ctx.key, tx = 50, spR = tx + K.sL + K.sp;
      const placed = [0, 1, 2, 3, 4, 5].map((i) => ({ item_id: 0, transformation: { rotation: 0, translation: [spR + c + 40 * i, c + 20 * (i % 2)] } })).concat([{ item_id: K.id, transformation: { rotation: 0, translation: [tx, c] } }]);
      const B = sheetBoxes(T, { layout: { placed_items: placed } });
      check(B && B.length === 6 && near(Math.min(...B.map((o) => o.x0)), m, 1e-3), 'synthetic: all parts right of the spine');
      const { T: T1 } = mkSyn('single');
      const left = [0, 1, 2, 3, 4, 5].map((i) => ({ item_id: 0, transformation: { rotation: 0, translation: [c + 40 * i, c] } })).concat([{ item_id: T1.ctx.key.id, transformation: { rotation: 0, translation: [400, c] } }]);
      const B1 = sheetBoxes(T1, { layout: { placed_items: left } });
      check(B1 && B1.length === 6 && near(Math.min(...B1.map((o) => o.x0)), m, 1e-3), 'synthetic single: all parts left of the spine: they start the sheet');
    }
  }

  // ---------- 6. modes ----------
  {
    const cap = (SW - 10) * (SH - 10), area = SB.zonesOf(bj2, 0).area;
    const part = type([rect(20, 10)], FIXED); // 200 mm2
    const nFit = Math.floor((cap - area) / 200) - 5, nOver = Math.floor((cap - area / 2) / 200); // fit the sheet less the zones' sweep / only the bare sheet
    const mk = (n, queue) => mkJob([part], [n], [{ w: SW, h: SH, keepouts: cornerZones() }], queue || [0]);
    const a = mk(nFit);
    check(nFit > 0 && SB.modeOf(bridgeJob(a)).mode === 'single' && SB.reason(bridgeJob(a)) === null, 'mode: parts that fit the sheet less the zones: single', JSON.stringify(SB.modeOf(bridgeJob(a))), nFit);
    const b = mk(nOver, [0, 0, 0]);
    check(nOver <= 500 && SB.modeOf(bridgeJob(b)).mode === 'multi' && SB.reason(bridgeJob(b)) !== null, 'mode: parts that fit the bare sheet but not what the zones leave: multi', JSON.stringify(SB.modeOf(bridgeJob(b))), nOver);
    const plainOver = mkJob([part], [nOver], [{ w: SW, h: SH }], [0]);
    check(SB.modeOf(bridgeJob(plainOver)).mode === 'single', 'mode: the same parts on a sheet without zones: single');
    // a first sheet with zones the key cannot stand for and a plain second one: the plain one is worked on
    const two = mkJob([part], [450], [{ w: SW, h: SH, keepouts: [rect(60, 60, 170, 70)] }, { w: SW, h: SH }], [0, 1]);
    check(SB.modeOf(bridgeJob(two)).mode === 'multi' && !SB.sheetRect(bridgeJob(two), 0) && SB.sheetRect(bridgeJob(two), 1), 'mode: first sheet unsupported, second plain: multi', JSON.stringify(SB.modeOf(bridgeJob(two))));
    const none = mkJob([part], [100], [{ w: SW, h: SH, keepouts: [rect(60, 60, 170, 70)] }], [0, 0]);
    check(SB.modeOf(bridgeJob(none)).mode === 'multi' && !SB.sheetRect(bridgeJob(none), 0), 'mode: only sheets with a zone in the middle: all sheets at once', JSON.stringify(SB.modeOf(bridgeJob(none))));
    // the strip method is not used where there are zones; the plan counts the free area
    check(SB.plainRect(bridgeJob(b), 0) === null && SB.sheetRect(bridgeJob(b), 0), 'strip method: not on a sheet with zones');
    const one = mkJob([part], [3], [{ w: SW, h: SH, keepouts: cornerZones() }], [0, 0]);
    const lay = one.core.adoptLayout([{ si: 0, placements: [pl(0, 0, 60, 10), pl(1, 0, 100, 10)].map(raw) }, { si: 0, placements: [pl(2, 0, 60, 10)].map(raw) }], [], one.queue, {});
    if (check(lay, 'plan: layout', one.core.adoptWhy())) {
      const tasks = SB.planTasks(bridgeJob(one), lay, SB.newPlan()), t = tasks.find((x) => x.kind === 'fill' && x.k === 0);
      const A = cap - SB.zoneArea(bridgeJob(one), 0);
      check(t && near(t.density, 400 / A, 1e-9), 'plan: the density counts the sheet without the swept area', t && t.density, 400 / A);
    }
  }

  globalThis.postMessage = () => {}; // the solver logs through it
  const mod = await import(pathToFileURL(path.join(__dirname, '../lib/sparrow/sparrow_web.js')).href);
  await mod.default({ module_or_path: fs.readFileSync(path.join(__dirname, '../lib/sparrow/sparrow_web_bg.wasm')) });

  // ---------- 7. the solver, 10 s: one strip on a sheet with a zone in each corner ----------
  {
    const types = [type([rect(60, 40)]), type([Lshape]), type([rect(30, 30)]), type([circle(14)])];
    const job = mkJob(types, [5, 4, 8, 4], [{ w: SW, h: SH, keepouts: cornerZones() }], [0]);
    const order = job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
    const start = job.core.evaluate(order, job.queue);
    check(!start.unplaced.length && verify(job, start).length === 0, 'wasm: the start layout is valid and complete', verify(job, start).join('; '));
    const got = [], bj = bridgeJob(job);
    check(SB.modeOf(bj).mode === 'single', 'wasm: single mode');
    const info = SB.solve(bj, job.core, mod, { layout: start, seconds: 10, seed: '4242', bestFitness: null, sheetQueue: job.queue }, (m) => got.push(m));
    console.log('wasm (zones, one strip):', info.ms, 'ms, items', info.items, ', feasible', info.seen, ', fit', info.fits, ', tried', info.tried, ', adopted', info.adopted, ', refused', JSON.stringify(info.rejected), info.width ? ', length ' + info.width.toFixed(1) : '');
    if (check(got.length > 0 && info.adopted === got.length && info.items === 5, 'wasm: layouts were adopted (4 items and the key)', JSON.stringify(info))) {
      const last = got[got.length - 1].result;
      const errs = verify(job, last);
      check(errs.length === 0 && last.sheets.length === 1 && last.by === 'sparrow', 'wasm: independent check of the adopted layout:', errs.slice(0, 5).join('; '));
      for (const m of got) { const e = verify(job, m.result); if (e.length) { fail('wasm: an adopted layout is not valid:', e.slice(0, 3).join('; ')); break; } }
      const used = Math.max(...last.sheets[0].placements.map((p) => bb(world(types, p)).x1));
      check(used < SW - 5 - 20, 'wasm: the strip got short, it reaches', used.toFixed(1), 'of', SW);
      console.log('wasm (zones, one strip): used length', used.toFixed(1), 'mm, fitness', last.fitness.toFixed(3), '(start', start.fitness.toFixed(3) + ')');
    }
  }

  // ---------- 8. the solver, 10 s: a task of a job with several sheets (the sheet has zones; the extras come from the last sheet) ----------
  {
    const types = [type([rect(100, 60)]), type([Lshape.map((p) => [p[0] * 0.7, p[1] * 0.7])]), type([rect(40, 30)])];
    const zs = [rect(40, 40, 0, 0), rect(40, 40, 0, 160), rect(40, 40, 360, 0), rect(40, 40, 360, 160)];
    const W = mkJob(types, [3, 2, 3], [{ w: SW, h: SH, keepouts: zs }], [0, 0]);
    const lay = layoutOf([
      sheetOf(0, [pl(0, 0, 50, 5), pl(1, 0, 50, 67), pl(2, 0, 50, 129), pl(5, 2, 160, 5), pl(6, 2, 202, 5)]),
      sheetOf(0, [pl(3, 1, 50, 5), pl(4, 1, 120, 5), pl(7, 2, 50, 80)]),
    ]);
    const start = W.core.adoptSheet(lay, 0, lay.sheets[0].placements.map(raw), W.queue);
    if (!check(start, 'wasm: the start layout', W.core.adoptWhy())) return finish();
    check(verify(W, start).length === 0 && start.sheets.length === 2, 'wasm: the start layout is valid', verify(W, start).join('; '));
    const bj = bridgeJob(W), tasks = SB.planTasks(bj, start, SB.newPlan());
    const task = tasks.find((t) => t.kind === 'fill' && t.k === 0);
    if (!check(task, 'wasm: a task that fills sheet 1 from the last sheet', JSON.stringify(tasks.map((t) => t.key)))) return finish();
    const got = [];
    const info = SB.solveSheet(bj, W.core, mod, { layout: start, task: Object.assign({}, task, { extras: [3, 4, 7] }), seconds: 10, seed: '4242', extra: false, bestFitness: start.fitness, sheetQueue: W.queue }, (m) => got.push(m));
    console.log('wasm (zones, sheet by sheet):', info.ms, 'ms, items', info.items, ', candidates', info.seen, ', short enough', info.fits, ', adopted', info.adopted, JSON.stringify(info.rejected), info.error ? ', ERROR ' + info.error : '');
    check(info.ok && got.length === 1 && got[0].type === 'sheet' && info.items === 4, 'wasm: the run found a sheet (3 items and the key)', JSON.stringify(info));
    if (got.length) {
      const res = got[0].result, errs = verify(W, res);
      check(res.sheets.length === 1 && !res.unplaced.length && res.by === 'sparrow' && res.fitness < start.fitness, 'wasm: all parts on one sheet, a better fitness', res.sheets.length, res.fitness, start.fitness);
      check(errs.length === 0, 'wasm: independent check of the adopted layout:', errs.slice(0, 5).join('; '));
      check(res.sheets[0].placements.map((p) => p.id).sort((a, b) => a - b).join() === '0,1,2,3,4,5,6,7', 'wasm: every part once');
    }
  }

  return finish();
  function finish() {
    console.log(bad ? 'FAIL ' + bad : 'OK', (Date.now() - t0) + ' ms');
    process.exit(bad ? 1 : 0);
  }
})().catch((e) => { console.log('FAIL', e && e.stack || e); process.exit(1); });
