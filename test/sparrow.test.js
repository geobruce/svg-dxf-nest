// sparrow (strip packing solver, lib/sparrow) next to the engine: the bridge (js/sparrow-bridge.js) both ways, NestCore adopt (a layout made
// elsewhere is checked on the true outlines before the engine takes it), and one real 10 s run of the wasm solver on a small job with holes.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const NestCore = require('../js/nest-core.js');
const SB = require('../js/sparrow-bridge.js');
const Geo = require('../js/geometry.js');
const BENCH = require('../tools/sparrow-bench.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const check = (ok, ...a) => { if (!ok) fail(...a); return ok; };
const near = (a, b, e) => Math.abs(a - b) <= e;
const angEq = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d) < 1e-6; };

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const circle = (r, n = 48) => { const p = []; for (let i = 0; i < n; i++) { const a = 2 * Math.PI * i / n; p.push([r * Math.cos(a), r * Math.sin(a)]); } return p; };
const Lshape = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 50], [0, 50]]; // not mirror symmetric
const net = (rings) => Math.abs(Geo.area(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
const type = (rings, orient) => { const t = { rings, area: net(rings) }; if (orient) t.orient = orient; return t; };
const frame = (o, i) => [rect(o, o), rect(o - 2 * i, o - 2 * i, i, i).reverse()]; // o x o with a hole, inner margin i

function mkJob(types, counts, sheetW, sheetH, cfgOver, sheetOver) {
  const cfg = Object.assign({ spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: true, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5 }, cfgOver || {});
  const sheets = [Object.assign({ rings: [rect(sheetW, sheetH)], area: sheetW * sheetH, bbW: sheetW, bbH: sheetH }, sheetOver || {})];
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  const core = NestCore.create({ types, sheets, cfg, counts, seeds: [] });
  return { types, sheets, queue: [0], instances, cfg, counts, core };
}
const bridgeJob = (j) => ({ types: j.types, sheets: j.sheets, queue: j.queue, instances: j.instances, cfg: j.cfg });
const flatten = (layout) => [].concat(...layout.sheets.map((s) => s.placements));
const asPlacements = (layout) => flatten(layout).map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi }));

// ---- affine maps, to put parts in a layout by hand ----
const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
const poseM = (angle, flip, x, y) => { const r = angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return flip ? [-c, -s, -s, c, x, y] : [c, s, -s, c, x, y]; };
const asPlacement = (id, t, M) => {
  const flip = M[0] * M[3] - M[2] * M[1] < 0;
  let a = (flip ? Math.atan2(-M[1], -M[0]) : Math.atan2(M[1], M[0])) * 180 / Math.PI; a = Math.round((((a % 360) + 360) % 360) * 1e6) / 1e6; if (a >= 360) a = 0;
  return { id, t, angle: a, flip, r: -1, x: M[4], y: M[5], xi: Math.round(M[4] * 1000), yi: Math.round(M[5] * 1000) };
};
const layoutOf = (placements, si) => ({ sheets: [{ si: si || 0, placements }], unplaced: [], unplacedItems: [] });

/* A solution as sparrow would answer, made from the layout the input came from: every slot of every item is put where the layout has it
 * (strip frame: item point -> R(theta)(point - min) + translation). The bridge has to bring back exactly the layout. */
function synthSolution(T, placements, job) {
  const byId = new Map(placements.map((p) => [p.id, p]));
  const placed = [];
  const F = SB.frameOf(job);
  T.ctx.items.forEach((it, i) => {
    for (const slot of it.slots) {
      const p = byId.get(slot.id);
      const Me = poseM(p.angle, p.flip, p.x / 1000, p.y / 1000);
      const Ms = mul(F.G, Me);                                   // part (as drawn) -> strip
      const ent = it.angles.find((e) => angEq(e.a, p.angle));
      if (!ent) throw new Error('angle ' + p.angle + ' of part ' + p.id + ' (type ' + p.t + (p.flip ? ' mirrored' : '') + ') not offered: ' + it.t + ' ' + it.flip + ' ' + it.angles.map((e) => e.a));
      const q = [it.flip ? -it.min[0] : it.min[0], it.min[1]];   // the part's point that is at the item's (0, 0)
      const tr = [Ms[0] * q[0] + Ms[2] * q[1] + Ms[4], Ms[1] * q[0] + Ms[3] * q[1] + Ms[5]];
      placed.push({ item_id: i, transformation: { rotation: ent.theta > 180 ? ent.theta - 360 : ent.theta, translation: tr } });
    }
  });
  return { strip_width: 0, layout: { placed_items: placed } };
}
// round trip: layout -> input -> (sparrow's answer for it) -> placements; and the engine takes them
function roundTrip(name, job, layout, expect) {
  const bj = bridgeJob(job), placements = asPlacements(layout);
  let T;
  try { T = SB.toInput(bj, job.core.oris, layout, true); } catch (e) { fail(name, 'toInput threw', e.message); return null; }
  const { items } = T.input;
  const demand = items.reduce((s, i) => s + i.demand, 0), members = T.ctx.items.reduce((s, it) => s + it.slots.reduce((q, sl) => q + sl.members.length, 0), 0);
  check(demand + members === job.instances.length, name, 'items hold', demand, '+', members, 'contents for', job.instances.length, 'parts');
  check(items.every((it, k) => it.id === k), name, 'item ids are not 0..n-1');
  check(items.every((it) => it.shape.data.every((p) => isFinite(p[0]) && isFinite(p[1])) && Geo.area(it.shape.data) > 0), name, 'an outline is empty or clockwise');
  check(items.every((it) => { const d = it.shape.data; return d.every((p, i) => { const q = d[(i + 1) % d.length]; return p[0] !== q[0] || p[1] !== q[1]; }); }), name, 'duplicate points in an outline');
  check(items.every((it) => { const b = Geo.bboxOf([it.shape.data]); return Math.abs(b.minX) < 1e-9 && Math.abs(b.minY) < 1e-9; }), name, 'an outline is not moved to (0, 0)');
  check(near(T.clearance, job.cfg.spacing + 0.004, 1e-12), name, 'clearance', T.clearance);
  // the strip: outlines of the synthetic answer lie between clearance and strip_height - clearance across, from clearance along
  const sol = synthSolution(T, placements, bj);
  const c = T.clearance, H = T.input.strip_height;
  let minX = Infinity, minY = Infinity, maxY = -Infinity;
  for (const pl of sol.layout.placed_items) {
    const th = pl.transformation.rotation * Math.PI / 180, co = Math.cos(th), si = Math.sin(th), tr = pl.transformation.translation;
    for (const p of items[pl.item_id].shape.data) {
      const x = co * p[0] - si * p[1] + tr[0], y = si * p[0] + co * p[1] + tr[1];
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  check(minX >= c - 0.01 && minY >= c - 0.01 && maxY <= H - c + 0.01, name, 'strip frame wrong: x from', minX.toFixed(3), 'y', minY.toFixed(3), '-', maxY.toFixed(3), 'strip', H, 'clearance', c);
  check(T.alongY === !!expect.alongY, name, 'direction', T.alongY);
  const back = SB.fromSolution(sol, T.ctx);
  if (!check(back && back.length === job.instances.length, name, 'fromSolution gave', back && back.length)) return null;
  const orig = new Map(placements.map((p) => [p.id, p]));
  let worst = 0, wrong = 0;
  for (const b of back) {
    const o = orig.get(b.id);
    if (!o || o.t !== b.t || !!o.flip !== b.flip || !angEq(o.angle, b.angle)) { wrong++; continue; }
    worst = Math.max(worst, Math.abs(o.x - b.x), Math.abs(o.y - b.y));
  }
  check(!wrong && worst <= 1, name, 'round trip: wrong part/angle/flip', wrong, 'worst position error', worst, 'um');
  // the engine takes it, with the fitness of the layout
  const res = job.core.adopt(back, job.queue);
  if (check(res, name, 'adopt refused the round trip:', job.core.adoptWhy())) check(near(res.fitness, layout.fitness, 1e-6) || layout.fitness === undefined, name, 'fitness', res.fitness, 'vs', layout.fitness);
  return { T, back, res };
}

(async function main() {
  const t0 = Date.now();

  // ---------- 1. round trips: both gravity directions and box, mirrored parts, parts in holes ----------
  {
    const types = [type([Lshape], { rotations: null, flip: true, grain: null }), type([rect(70, 30)]), type([circle(14)]), type(frame(90, 12)), type([rect(30, 30)]), type([rect(40, 22)])];
    const counts = [6, 5, 4, 3, 5, 3];
    const mk = (w, h, cfg) => mkJob(types, counts, w, h, Object.assign({ sets: false }, cfg)); // (sets put parts at angles of their own: the bridge offers the list)
    const cases = [['gravity (x)', 520, 260, { placement: 'gravity' }, false], ['gravity-y', 260, 520, { placement: 'gravity-y' }, true], ['box, long side x', 520, 260, { placement: 'box' }, false], ['box, long side y', 260, 520, { placement: 'box' }, true]];
    for (const [name, w, h, cfg, alongY] of cases) {
      const job = mk(w, h, cfg);
      const flipIdx = job.core.oris[0].findIndex((o) => o.flip);
      check(flipIdx > 0, name, 'the L shape has no mirrored orientation');
      const order = job.instances.map((i) => ({ id: i.id, t: i.t, r: i.t === 0 && i.id % 2 ? flipIdx : 0 }));
      const layout = job.core.evaluate(order, job.queue);
      check(!layout.unplaced.length && layout.sheets.length === 1, name, 'the test layout does not hold everything on one sheet');
      const flips = flatten(layout).filter((p) => p.flip).length;
      check(flips > 0, name, 'no mirrored part in the test layout');
      const r = roundTrip(name, job, layout, { alongY });
      if (r) {
        const nested = r.T.ctx.items.reduce((s, it) => s + it.slots.reduce((q, sl) => q + sl.members.length, 0), 0);
        check(nested > 0, name, 'no part went into a hole in the test layout');
        check(r.T.input.items.length < job.instances.length, name, 'equal parts are not merged:', r.T.input.items.length, 'items');
        // a mirrored part is sent as its mirrored outline (sparrow cannot mirror)
        const mirrored = r.T.ctx.items.filter((it) => it.flip);
        check(mirrored.length > 0 && mirrored.every((it) => it.t === 0), name, 'flipped items', mirrored.length);
        // every item keeps its parts' orientations: angles come from the engine's list (mirrored entries for mirrored items)
        for (const it of r.T.ctx.items) check(it.angles.every((e) => job.core.oris[it.t].some((o) => !!o.flip === it.flip && angEq(o.angle, e.a))), name, 'angle not in the engine list for type', it.t);
        if (alongY) check(r.T.ctx.items.every((it) => it.angles.every((e) => angEq(e.theta, e.a - 90))), name, 'angles are not turned by 90 degrees in the y direction');
        else check(r.T.ctx.items.every((it) => it.angles.every((e) => angEq(e.theta, e.a))), name, 'angles changed in the x direction');
      }
      // no layout: every part loose, nothing mirrored
      const T0 = SB.toInput(bridgeJob(job), job.core.oris, null);
      check(T0.ctx.items.every((it) => !it.flip && it.slots.every((s) => !s.members.length)), name, 'without a layout parts are loose and not mirrored');
      check(T0.input.items.reduce((s, i) => s + i.demand, 0) === job.instances.length, name, 'without a layout: demand');
    }
  }

  // ---------- 2. parts inside holes of parts inside holes: one group, contents keep their pose ----------
  {
    const types = [type(frame(100, 10)), type(frame(60, 10)), type([rect(20, 20)]), type([rect(50, 20)])];
    const job = mkJob(types, [1, 1, 1, 2], 400, 300);
    // A turned by 45 degrees, B in its hole, C in the hole of B; two loose bars D
    const MA = poseM(45, false, 150, 20);
    const inA = mul(MA, poseM(0, false, 20, 20)); // (B in the frame of A, in A's own coordinates)
    const inB = mul(inA, poseM(0, false, 20, 20));
    const pl = [asPlacement(0, 0, MA), asPlacement(1, 1, inA), asPlacement(2, 2, inB), asPlacement(3, 3, poseM(0, false, 200, 20)), asPlacement(4, 3, poseM(0, false, 200, 60))];
    const layout = layoutOf(pl);
    const roots = SB.rootsOf(bridgeJob(job), layout);
    check(roots.size === 3 && roots.has(0) && roots.has(3) && roots.has(4), 'groups: roots', [...roots.keys()].join(','));
    check(roots.get(0) && roots.get(0).members.map((m) => m.id).sort().join() === '1,2', 'groups: contents of the outer frame', roots.get(0) && roots.get(0).members.map((m) => m.id));
    // (the chain: C is in the hole of B which is in the hole of A: all go with A)
    const T = SB.toInput(bridgeJob(job), job.core.oris, layout, true);
    check(T.input.items.length === 2, 'groups: items', T.input.items.length);
    const itA = T.ctx.items.find((it) => it.t === 0);
    check(itA && itA.slots.length === 1 && itA.slots[0].members.length === 2, 'groups: slot of the outer frame');
    // a layout where the pieces were not in holes: loose
    const loose = layoutOf([asPlacement(0, 0, MA), asPlacement(1, 1, poseM(0, false, 250, 150)), asPlacement(2, 2, poseM(0, false, 300, 20)), pl[3], pl[4]]);
    check(SB.rootsOf(bridgeJob(job), loose).size === 5, 'groups: parts outside holes are roots');
    // the answer for it: moved and turned host, contents follow with the angles of the engine
    const sol = synthSolution(T, pl.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi })), bridgeJob(job));
    const back = SB.fromSolution(sol, T.ctx);
    check(back && back.length === 5, 'groups: fromSolution', back && back.length);
    if (back) {
      const byId = new Map(back.map((b) => [b.id, b]));
      for (const p of pl) { const b = byId.get(p.id); check(b && b.t === p.t && angEq(b.angle, p.angle) && !b.flip && Math.abs(b.x - p.xi) <= 1 && Math.abs(b.y - p.yi) <= 1, 'groups: part', p.id, 'came back as', JSON.stringify(b), 'was', p.angle, p.xi, p.yi); }
      // a different answer: the host at 180 degrees somewhere else; contents keep their pose relative to it
      const hostSlot = sol.layout.placed_items.find((q) => T.ctx.items[q.item_id].t === 0);
      const it = T.ctx.items[hostSlot.item_id];
      hostSlot.transformation = { rotation: 0, translation: [100, 100] };
      const b2 = SB.fromSolution(sol, T.ctx), m2 = new Map(b2.map((b) => [b.id, b]));
      const h = m2.get(0), bb = m2.get(1), cc = m2.get(2);
      check(h && angEq(h.angle, it.angles.find((e) => angEq(e.theta, 0)).a), 'groups: host angle after moving');
      // relative pose kept: rotate A by -90 relative to before: B (angle 0 relative to A) is at the same angle as A
      check(bb && cc && angEq(bb.angle, h.angle) && angEq(cc.angle, h.angle), 'groups: contents angle follows the host', h.angle, bb && bb.angle, cc && cc.angle);
      // B is at (30, 20) in A's hole and C at (20, 20) in B's: in the new pose these are offsets turned with the host
      const a = h.angle * Math.PI / 180, off = (x, y) => [Math.round(h.x + 1000 * (Math.cos(a) * x - Math.sin(a) * y)), Math.round(h.y + 1000 * (Math.sin(a) * x + Math.cos(a) * y))];
      const eb = off(20, 20), ec = off(40, 40);
      check(bb && Math.abs(bb.x - eb[0]) <= 1 && Math.abs(bb.y - eb[1]) <= 1, 'groups: B at', bb && [bb.x, bb.y], 'expected', eb);
      check(cc && Math.abs(cc.x - ec[0]) <= 1 && Math.abs(cc.y - ec[1]) <= 1, 'groups: C at', cc && [cc.x, cc.y], 'expected', ec);
    }
  }

  // ---------- 3. grain and limited orientations restrict the host's angles ----------
  {
    // a frame with a rectangle in its hole that may not turn (orient.rotations 1: 0 degrees; the rectangle is the same at 180)
    const types = [type(frame(100, 20)), type([rect(50, 24)], { rotations: 1, flip: false, grain: null }), type([rect(40, 40)])];
    const job = mkJob(types, [2, 1, 1], 400, 300);
    const pl = [asPlacement(0, 0, poseM(0, false, 20, 20)), asPlacement(1, 0, poseM(0, false, 200, 20)), asPlacement(2, 1, mul(poseM(0, false, 20, 20), poseM(0, false, 25, 38))), asPlacement(3, 2, poseM(0, false, 20, 150))];
    const T = SB.toInput(bridgeJob(job), job.core.oris, layoutOf(pl), true);
    const hosts = T.ctx.items.filter((it) => it.t === 0);
    check(hosts.length === 2, 'limited: the two frames are two items (one with contents)', hosts.length);
    const withIn = hosts.find((it) => it.slots[0].members.length), without = hosts.find((it) => !it.slots[0].members.length);
    check(withIn && without, 'limited: items');
    if (withIn && without) {
      check(withIn.angles.length >= 1 && withIn.angles.every((e) => angEq(e.a, 0) || angEq(e.a, 180)), 'limited: host angles with contents', withIn.angles.map((e) => e.a));
      check(without.angles.length === 4, 'limited: host without contents keeps its 4 angles', without.angles.length);
      check(T.input.items.find((it) => it.allowed_orientations.length === withIn.angles.length && it.id === T.ctx.items.indexOf(withIn)), 'limited: allowed_orientations of the input');
    }
    // sheet grain 0 and a part with grain 0: only 0 and 180
    const gtypes = [type([rect(80, 30)], { rotations: null, flip: false, grain: 0 }), type([rect(50, 50)])];
    const gjob = mkJob(gtypes, [3, 2], 300, 200, null, { grain: 0 });
    const gT = SB.toInput(bridgeJob(gjob), gjob.core.oris, null);
    const git = gT.ctx.items.find((it) => it.t === 0);
    check(git && git.angles.length >= 1 && git.angles.every((e) => angEq(e.a, 0) || angEq(e.a, 180)), 'grain: angles', git && git.angles.map((e) => e.a));
    check(gT.ctx.items.find((it) => it.t === 1).angles.length >= 1, 'grain: a part without grain');
    // a part that cannot take any angle the grain allows: no input
    const g2 = mkJob([type([rect(80, 30)], { rotations: 1, flip: false, grain: 90 }), type([rect(50, 50)])], [1, 1], 300, 200, null, { grain: 0 });
    let threw = false; try { SB.toInput(bridgeJob(g2), g2.core.oris, null); } catch (e) { threw = true; }
    check(threw, 'grain: a part against the grain at every angle is refused');
  }

  // ---------- 4. limits and jobs sparrow cannot take ----------
  {
    const tiny = [type([rect(5, 5)])];
    const many = (n, over, sheetOver) => mkJob(tiny, [n], 400, 400, over, sheetOver);
    check(SB.reason(bridgeJob(many(500))) === null, 'limit: 500 parts are fine', SB.reason(bridgeJob(many(500))));
    const r501 = SB.reason(bridgeJob(many(501)));
    check(r501 && /500/.test(r501), 'limit: 501 parts', r501);
    check(SB.reason(bridgeJob(many(1))) !== null, 'limit: a single part');
    check(SB.reason(bridgeJob(many(2))) === null, 'limit: two parts');
    check(SB.reason(bridgeJob(many(10, { sparrow: false }))) !== null, 'setting off');
    check(SB.reason(bridgeJob(many(10, { sparrow: true }))) === null, 'setting on');
    check(SB.reason(bridgeJob(many(10, { trueShape: false }))) !== null, 'bounding boxes');
    check(SB.reason(bridgeJob(many(10, null, { keepouts: [rect(80, 80, 160, 160)] }))) !== null, 'no-cut zones away from the ends'); // (a small one 100 mm from the start is fine now: see sparrow-zones.test.js)
    check(SB.reason(bridgeJob(many(10, null, { rings: [rect(400, 400), rect(50, 50, 100, 100).reverse()] }))) !== null, 'a sheet with a hole');
    check(SB.reason(bridgeJob(many(10, null, { rings: [[[0, 0], [400, 0], [400, 200], [200, 400], [0, 400]]] }))) !== null, 'a sheet that is no rectangle');
    check(SB.reason(bridgeJob(many(10, null, { rings: [[[0, 0], [400, 0], [380, 400], [0, 400]]] }))) !== null, 'a sheet that is a trapezium');
    check(SB.reason(bridgeJob(many(10, null, { rings: [[[0, 0], [200, 200], [400, 0], [400, 400]]] }))) !== null, 'four corners that are no rectangle');
    check(SB.reason(bridgeJob(many(10, null, { rings: [[[400, 400], [0, 400], [0, 0], [400, 0]]] }))) === null, 'a rectangle clockwise, from another corner');
    check(SB.reason(bridgeJob(many(10, null, { rings: [[[10, 20], [410, 20], [410, 420], [10, 420], [10, 20]]] }))) === null, 'a rectangle away from the origin, closed ring');
    const big = mkJob([type([rect(150, 150)])], [6], 400, 400); // 6 x 22500 = 135000 < 152100 (390 x 390): fine; 8 x: too much
    check(SB.reason(bridgeJob(big)) === null, 'area: fits', SB.reason(bridgeJob(big)));
    const over = mkJob([type([rect(150, 150)])], [8], 400, 400);
    check(/one sheet/.test(SB.reason(bridgeJob(over)) || ''), 'area: more than one sheet', SB.reason(bridgeJob(over)));
    // holes count by their material only: 6 frames of 200 x 200 with 190 holes weigh little
    const hollow = mkJob([type(frame(200, 5))], [6], 400, 400);
    check(SB.reason(bridgeJob(hollow)) === null, 'area: hollow parts count by their material', SB.reason(bridgeJob(hollow)));
    // the queue: the first sheet decides
    const two = many(10); two.sheets.push({ rings: [[[0, 0], [100, 0], [50, 80]]], area: 4000, bbW: 100, bbH: 80 }); two.queue = [0, 1];
    check(SB.reason(bridgeJob(two)) === null, 'queue: the first sheet decides');
    two.queue = [1, 0];
    check(SB.reason(bridgeJob(two)) !== null, 'queue: first sheet not a rectangle');
    const split = [1, 2, 3, 4, 7, 8, 12, 16, 32].map((n) => n + ':' + SB.threadSplit(n).sparrow + '/' + SB.threadSplit(n).nest).join(' ');
    check(split === '1:0/1 2:1/1 3:1/2 4:1/3 7:1/6 8:2/6 12:3/9 16:4/12 32:4/28', 'thread split', split);
    { // the engine's extra angles (fillAngles) go to sparrow only when asked for; a part with only extra ones keeps them
      const sq = { rings: [[[0, 0], [30, 0], [30, 12], [0, 20]]], area: 480, orient: { fillAngles: [10, 20, 30] } };
      const oris = [[0, 90, 180, 270].map((angle) => ({ angle, flip: false })).concat([10, 20, 30].map((angle) => ({ angle, flip: false, extra: true })))];
      const j = { types: [sq], sheets: [{ rings: [[[0, 0], [200, 0], [200, 100], [0, 100]]] }], queue: [0], instances: [{ id: 0, t: 0 }, { id: 1, t: 0 }], cfg: { spacing: 2, margin: 5, rotations: 4, trueShape: true, placement: 'gravity' } };
      const n = (o, x) => SB.toInput(j, o, null, x).input.items[0].allowed_orientations.length;
      check(n(oris, false) === 4 && n(oris, true) === 7 && n([oris[0].slice(4)], false) === 3, 'extra angles', n(oris, false), n(oris, true));
      check(!SB.extraAngles(0, 0) && SB.extraAngles(0, 3) && SB.extraAngles(2, 0), 'extraAngles');
    }
    check(SB.runSeconds(0, 0) === 30 && SB.runSeconds(0, 1) === 60 && SB.runSeconds(1, 0) === 120 && SB.runSeconds(5, 2) === 120, 'run seconds');
  }

  // ---------- 5. outlines ----------
  {
    // a 400-point circle is simplified to a polygon that contains it
    const big = circle(40, 400);
    const o = SB.outline({ rings: [big] }, false);
    check(o.pts.length < 400 && o.pts.length >= 8, 'outline: simplified to', o.pts.length, 'points');
    check(Geo.area(o.pts) > 0, 'outline: counter-clockwise');
    // contains the original: every vertex of the circle, moved to the item's frame, is inside the item (or on it)
    const inside = (pt, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
    check(big.every((p) => inside([p[0] - o.min[0], p[1] - o.min[1]], o.pts)), 'outline: does not contain the original');
    const extra = Geo.area(o.pts) - Math.abs(Geo.area(big));
    check(extra >= -1e-3 && extra < 0.25 * Math.PI * 80 * 0.1, 'outline: extra area', extra.toFixed(2));
    // mirrored, clockwise input, repeated points
    const cw = [[0, 0], [0, 30], [50, 30], [50, 30], [50, 0], [0, 0]];
    const o2 = SB.outline({ rings: [cw] }, true);
    check(o2.pts.length === 4 && Geo.area(o2.pts) > 0 && Math.abs(Geo.area(o2.pts) - 1500) < 1e-6, 'outline: mirrored, clockwise, repeated points', JSON.stringify(o2.pts));
    check(o2.min[0] === -50 && o2.min[1] === 0, 'outline: min of the mirrored outline', o2.min);
    // a drawing of true corners only (nothing to leave out) keeps its notches: 40 teeth
    const notched = [[0, 0], [400, 0]];
    for (let i = 39; i >= 0; i--) notched.push([i * 10 + 8, 100], [i * 10 + 6, 100], [i * 10 + 6, 40], [i * 10 + 2, 40 + (i % 3)]);
    const o3 = SB.outline({ rings: [notched] }, false), a3 = Math.abs(Geo.area(notched));
    check(notched.length > 60 && Math.abs(Geo.area(o3.pts)) < 1.01 * a3, 'outline: notches of a many-cornered part are filled in', (Math.abs(Geo.area(o3.pts)) / a3).toFixed(3));
  }

  // ---------- 6. adopt ----------
  {
    const types = [type([rect(50, 50)]), type([Lshape]), type([rect(50, 30)])];
    const job = mkJob(types, [2, 1, 1], 300, 200);
    const core = job.core, q = job.queue;
    const order = job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
    const layout = core.evaluate(order, q);
    const ok = asPlacements(layout);
    const res = core.adopt(ok, q);
    if (check(res, 'adopt: a valid layout is refused:', core.adoptWhy())) {
      check(near(res.fitness, layout.fitness, 1e-9), 'adopt: fitness', res.fitness, 'vs', layout.fitness);
      check(res.sheets.length === 1 && res.sheets[0].si === 0 && !res.unplaced.length, 'adopt: shape of the result');
      const a = new Map(flatten(res).map((p) => [p.id, p])), b = new Map(flatten(layout).map((p) => [p.id, p]));
      check([...b.keys()].every((id) => a.get(id) && a.get(id).xi === b.get(id).xi && a.get(id).yi === b.get(id).yi && angEq(a.get(id).angle, b.get(id).angle) && a.get(id).r === b.get(id).r), 'adopt: placements differ from the layout');
      check(Math.abs(res.sheets[0].bbMM.maxX - layout.sheets[0].bbMM.maxX) < 1e-9, 'adopt: bounding box');
      // the result goes on through the engine: a compaction of it runs
      const c = core.compact(res, q, 300);
      check(c && c.sheets.length === 1 && !c.unplaced.length, 'adopt: the engine compacts the adopted layout');
    }
    // not better: refused before the slow checks
    check(core.adopt(ok, q, { maxFitness: layout.fitness }) === null && core.adoptWhy() === 'not better', 'adopt: maxFitness', core.adoptWhy());
    check(core.adopt(ok, q, { maxFitness: layout.fitness + 1 }) !== null, 'adopt: maxFitness above the fitness');
    // two plain rectangles to place by hand
    const two = mkJob([type([rect(50, 50)])], [2], 300, 200);
    const handed = (xs) => xs.map((x, i) => ({ id: i, t: 0, angle: 0, flip: false, x: Math.round(x * 1000), y: 10000 }));
    check(two.core.adopt(handed([10, 62]), two.queue), 'adopt: gap of exactly the spacing', two.core.adoptWhy());
    check(two.core.adopt(handed([10, 61]), two.queue) === null && /closer than the spacing/.test(two.core.adoptWhy()), 'adopt: 1 mm gap refused:', two.core.adoptWhy());
    check(two.core.adopt(handed([10, 55]), two.queue) === null, 'adopt: overlap refused');
    check(two.core.adopt(handed([10, 10]), two.queue) === null, 'adopt: the same place refused');
    check(two.core.adopt(handed([3, 62]), two.queue) === null && /margin/.test(two.core.adoptWhy()), 'adopt: outside the margin refused:', two.core.adoptWhy());
    const shifted = two.core.adopt(handed([4.98, 62.5]), two.queue);
    check(shifted && flatten(shifted).find((p) => p.id === 0).xi === 5000, 'adopt: 20 microns over the margin is shifted back', two.core.adoptWhy());
    check(two.core.adopt(handed([4.9, 62.5]), two.queue) === null, 'adopt: 100 microns over is not');
    check(shifted && !two.core.adopt(handed([4.98, 62.5]), two.queue, { maxFitness: shifted.fitness }), 'adopt: recheck score after shifting');
    check(!two.core.adopt(handed([10, 61.985]), two.queue), 'adopt: reject 15 micron spacing deficit');
    check(two.core.adopt(handed([10, 61.991]), two.queue), 'adopt: accept 9 micron rounding deficit');
    const split = handed([10, 10]).map(p => ({ si: 0, placements: [p] }));
    check(!two.core.adoptLayout(split, [], [0]) && /unavailable/.test(two.core.adoptWhy()), 'adopt: reject extra sheet');
    check(two.core.adoptLayout(split, [], [0, 0]), 'adopt: allow two available copies');
    const mirrored = [{ ...handed([100])[0], flip: true }];
    for (const flip of [true, false]) {
      const job = mkJob([type([Lshape], { flip })], [1], 300, 200, { edgeMatch: true });
      check(!!job.core.fitSheet(mirrored, 0) === flip, 'edge matching respects mirror permission', flip);
    }
    // the other edge
    const edge = two.core.adopt([{ id: 0, t: 0, angle: 0, flip: false, x: 10000, y: 10000 }, { id: 1, t: 0, angle: 0, flip: false, x: 245020, y: 10000 }], two.queue);
    check(edge && flatten(edge).find((p) => p.id === 1).xi === 245000, 'adopt: 20 microns over the far edge is shifted back', two.core.adoptWhy());
    // ids and angles
    const miss = handed([10, 62]).slice(0, 1);
    check(two.core.adopt(miss, two.queue) === null && /placements/.test(two.core.adoptWhy()), 'adopt: missing part refused:', two.core.adoptWhy());
    const dup = handed([10, 62]); dup[1].id = 0;
    check(two.core.adopt(dup, two.queue) === null && /twice/.test(two.core.adoptWhy()), 'adopt: duplicate id refused:', two.core.adoptWhy());
    const unknown = handed([10, 62]); unknown[1].id = 7;
    check(two.core.adopt(unknown, two.queue) === null, 'adopt: unknown id refused');
    const wrongT = handed([10, 62]); wrongT[1].t = 1;
    check(two.core.adopt(wrongT, two.queue) === null, 'adopt: wrong type refused');
    // (a square also turns in steps of 22.5 degrees: its symmetry period is 90, see GA.rotationPeriod; the L shape has 4 angles)
    const LL = mkJob([type([Lshape], { rotations: null, flip: true, grain: null })], [2], 300, 200);
    const ll = (a, flip, x, y) => [{ id: 0, t: 0, angle: 0, flip: false, x: 10000, y: 10000 }, { id: 1, t: 0, angle: a, flip, x: x * 1000, y: y * 1000 }];
    check(LL.core.adopt(ll(0, false, 100, 10), LL.queue), 'adopt: two L shapes', LL.core.adoptWhy());
    check(LL.core.adopt(ll(45, false, 120, 20), LL.queue) === null && /orientation/.test(LL.core.adoptWhy()), 'adopt: 45 degrees with 4 rotations refused:', LL.core.adoptWhy());
    check(LL.core.adopt(ll(90, false, 180, 20), LL.queue), 'adopt: 90 degrees', LL.core.adoptWhy());
    check(LL.core.adopt(ll(180, false, 200, 100), LL.queue), 'adopt: 180 degrees', LL.core.adoptWhy());
    check(LL.core.adopt(ll(0, true, 200, 20), LL.queue), 'adopt: mirrored, as the part may be', LL.core.adoptWhy());
    check(LL.core.adopt(ll(0.5, false, 100, 10), LL.queue) === null, 'adopt: half a degree refused');
    const ang180 = [{ id: 0, t: 0, angle: 180, flip: false, x: 60000, y: 60000 }, { id: 1, t: 0, angle: 0, flip: false, x: 130000, y: 10000 }];
    check(two.core.adopt(ang180, two.queue), 'adopt: 180 degrees of a square (the same shape as a listed angle):', two.core.adoptWhy());
    const flipped = handed([10, 112]); flipped[1].flip = true;
    check(two.core.adopt(flipped, two.queue), 'adopt: a square mirrored is the same shape:', two.core.adoptWhy());
    // a part that cannot be mirrored, and one that cannot turn at all
    const L2 = mkJob([type([Lshape]), type([rect(50, 30)], { rotations: 1, flip: false, grain: null })], [1, 1], 300, 200);
    const lp = (flip, a2) => [{ id: 0, t: 0, angle: 0, flip, x: 10000, y: 10000 }, { id: 1, t: 1, angle: a2, flip: false, x: 150000, y: 10000 }];
    check(L2.core.adopt(lp(false, 0), L2.queue), 'adopt: L shape as it is', L2.core.adoptWhy());
    check(L2.core.adopt(lp(true, 0), L2.queue) === null && /orientation/.test(L2.core.adoptWhy()), 'adopt: L shape mirrored refused:', L2.core.adoptWhy());
    check(L2.core.adopt(lp(false, 90), L2.queue) === null, 'adopt: a part with rotation off at 90 refused');
    // grain
    const G = mkJob([type([Lshape], { rotations: null, flip: false, grain: 0 })], [1], 300, 200, null, { grain: 0 });
    const gl = (a) => [{ id: 0, t: 0, angle: a, flip: false, x: 100000, y: 100000 }];
    check(G.core.adopt(gl(0), G.queue) && G.core.adopt(gl(180), G.queue), 'adopt: grain, 0 and 180', G.core.adoptWhy());
    check(G.core.adopt(gl(90), G.queue) === null && /grain|orientation/.test(G.core.adoptWhy()), 'adopt: grain, 90 refused:', G.core.adoptWhy());
    // parts in a hole: distances to the hole edge count
    const H = mkJob([type(frame(100, 20)), type([rect(50, 50)])], [1, 1], 300, 200);
    const inHole = (off) => [{ id: 0, t: 0, angle: 0, flip: false, x: 20000, y: 20000 }, { id: 1, t: 1, angle: 0, flip: false, x: (20 + 20 + off) * 1000, y: (20 + 25) * 1000 }];
    // hole is 60 x 60 from (40, 40) in the sheet; 50 wide with 2 mm each side needs 54: fits at off 5 +- 5 (x from 45 to 49)
    check(H.core.adopt(inHole(5), H.queue), 'adopt: a part in a hole', H.core.adoptWhy());
    const tight = inHole(5); tight[1].x = 41000; // 1 mm from the hole edge
    check(H.core.adopt(tight, H.queue) === null && /closer than the spacing/.test(H.core.adoptWhy()), 'adopt: a part 1 mm from the edge of the hole refused:', H.core.adoptWhy());
    const stuck = inHole(5); stuck[1].x = 20000 + 5000; stuck[1].y = 65000; // across the hole edge
    check(H.core.adopt(stuck, H.queue) === null, 'adopt: a part across the edge of a hole refused');
    // placements from a nesting engine without counts, an id of the wrong range
    const swapped = handed([10, 62]); swapped[0].id = 1; swapped[1].id = 0;
    check(two.core.adopt(swapped, two.queue), 'adopt: instances of one type are interchangeable', two.core.adoptWhy());
  }

  // ---------- 7. the solver itself, 10 s, on a small job with holes ----------
  {
    const types = [type(frame(70, 15), { rotations: null, flip: false, grain: null }), type([rect(30, 30)]), type([rect(50, 20)]), type([Lshape.map((p) => [p[0] * 0.8, p[1] * 0.8])])];
    const job = mkJob(types, [3, 5, 5, 4], 300, 200);
    const order = job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
    const layout = job.core.evaluate(order, job.queue);
    check(!layout.unplaced.length, 'wasm: the start layout holds everything');
    const nested = SB.toInput(bridgeJob(job), job.core.oris, layout).ctx.items.reduce((s, it) => s + it.slots.reduce((q, sl) => q + sl.members.length, 0), 0);
    check(nested > 0, 'wasm: the start layout has parts in holes (contents)');
    globalThis.postMessage = () => {}; // the solver logs through it
    const mod = await import(pathToFileURL(path.join(__dirname, '../lib/sparrow/sparrow_web.js')).href);
    await mod.default({ module_or_path: fs.readFileSync(path.join(__dirname, '../lib/sparrow/sparrow_web_bg.wasm')) });
    const got = [];
    const info = SB.solve(bridgeJob(job), job.core, mod, { layout, seconds: 10, seed: '4242', bestFitness: null, sheetQueue: job.queue }, (m) => got.push(m));
    console.log('wasm:', info.ms, 'ms, items', info.items, ', feasible layouts', info.seen, ', fit the sheet', info.fits, ', tried', info.tried, ', adopted', info.adopted, ', refused', JSON.stringify(info.rejected));
    if (check(got.length > 0 && info.adopted === got.length, 'wasm: nothing was adopted', JSON.stringify(info))) {
      check(got.every((m, i) => m.type === 'improve' && m.result.by === 'sparrow' && (!i || m.result.fitness < got[i - 1].result.fitness)), 'wasm: layouts are not better one after the other');
      const last = got[got.length - 1].result;
      check(last.sheets.length === 1 && !last.unplaced.length && flatten(last).length === job.instances.length, 'wasm: adopted layout holds every part once');
      // the independent check: true outlines, plain geometry
      const v = BENCH.validate({ types, sheets: job.sheets, cfg: job.cfg, instances: job.instances }, last);
      check(v.ok, 'wasm: independent check failed:', v.errors.join('; '));
      check(v.minDistance !== null && v.minDistance >= 2 - 0.03, 'wasm: smallest distance', v.minDistance);
      console.log('wasm: used length', v.used.toFixed(1), 'mm, smallest distance', v.minDistance && v.minDistance.toFixed(3), 'mm, fitness', last.fitness.toFixed(3), '(start layout', layout.fitness.toFixed(3) + ')');
      const inHoles = SB.toInput(bridgeJob(job), job.core.oris, last).ctx.items.reduce((s, it) => s + it.slots.reduce((q, sl) => q + sl.members.length, 0), 0);
      check(inHoles >= nested, 'wasm: parts in holes of the start layout stay in holes', inHoles, nested);
    }
  }

  console.log(bad ? 'FAIL ' + bad : 'OK', (Date.now() - t0) + ' ms');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e && e.stack || e); process.exit(1); });
