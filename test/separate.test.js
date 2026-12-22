// overlap and separate (js/separate.js): the step of our own engine that lets parts overlap and pushes them apart again. Tasks on hand-made
// layouts (so the result must be shorter / must have room): no overlaps in the result (the independent check of the benchmark, true outlines,
// not the engine's own), units with parts in their holes stay together, a no-cut zone in the middle of the sheet, a sheet that is no
// rectangle, gravity along y, grain, a fill task with extras on a 2-sheet job, the plan (pure, stops after failures, unplaced parts first,
// not on the sheets sparrow works on), and the scheduling (driver) with a fake host.
const assert = require('assert');
const NestCore = require('../js/nest-core.js');
const SB = require('../js/sparrow-bridge.js');
const Sep = require('../js/separate.js');
const Geo = require('../js/geometry.js');
const BENCH = require('../tools/sparrow-bench.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const check = (ok, ...a) => { if (!ok) fail(...a); return ok; };
const same = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const Lshape = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 50], [0, 50]];
const circle = (x, y, r) => Array.from({ length: 48 }, (_, i) => [x + r * Math.cos(i * Math.PI / 24), y + r * Math.sin(i * Math.PI / 24)]);
const net = (rings) => Math.abs(Geo.area(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
const type = (rings, orient) => { const t = { rings, area: net(rings) }; if (orient) t.orient = orient; return t; };
const frame = (o, i) => [rect(o, o), rect(o - 2 * i, o - 2 * i, i, i).reverse()];

const BASE_CFG = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: true, sepSets: true, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5, fillHoles: true };
function mkJob(types, counts, sheetDefs, queue, cfgOver) {
  const cfg = Object.assign({}, BASE_CFG, cfgOver || {});
  const sheets = sheetDefs.map((s) => {
    const rings = s.rings || [rect(s.w, s.h)];
    const b = rings[0].reduce((m, p) => ({ w: Math.max(m.w, p[0]), h: Math.max(m.h, p[1]) }), { w: 0, h: 0 });
    return Object.assign({ rings, area: s.area || b.w * b.h, bbW: b.w, bbH: b.h }, s.grain !== undefined ? { grain: s.grain } : {}, s.keepouts ? { keepouts: s.keepouts } : {});
  });
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  const core = NestCore.create({ types, sheets, cfg, counts, seeds: [] });
  return { types, sheets, queue, instances, cfg, counts, core };
}
const bridgeJob = (j) => ({ types: j.types, sheets: j.sheets, queue: j.queue, instances: j.instances, cfg: j.cfg });
const pl = (id, t, x, y, angle = 0, flip = false) => ({ id, t, angle, flip, r: -1, x, y, xi: Math.round(x * 1000), yi: Math.round(y * 1000) });
const zeroBB = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
const sheetOf = (si, placements) => ({ si, bb: Object.assign({}, zeroBB), bbMM: Object.assign({}, zeroBB), placements });
const layoutOf = (sheets, unplaced) => ({ sheets, unplaced: (unplaced || []).map((u) => u.id), unplacedItems: (unplaced || []).map((u) => ({ id: u.id, t: u.t, r: 0 })), fitness: 1e12 });
{
  const J = mkJob([type([rect(34, 34)])], [4], [{ w: 100, h: 100 }], [0,0,0,0,0], { sets: false, globalRepair: true });
  const job = bridgeJob(J), pair = (a,b) => sheetOf(0,[pl(a,0,6,6),pl(b,0,50,6)]);
  const single = id => sheetOf(0,[pl(id,0,6,6)]);
  const layout = layoutOf([pair(0,1), single(2), single(3)]);
  const before = JSON.stringify(layout), messages = [];
  const driver = Sep.createDriver(job, { best: () => ({ layout }), cap: () => 1,
    post: (_,m) => messages.push(m), seed: () => 99 });
  driver.observe(layoutOf([pair(2,3), single(0), single(1)]));
  driver.pump([{ busy:false }]);
  const msg = messages[0];
  assert.strictEqual(msg.task.kind,'global');
  assert.strictEqual(msg.task.cover.length,2);
  for (const useCover of [true,false]) {
    const results = [];
    const info = Sep.run(J.core, job, { ...msg, task:{ ...msg.task, cover: useCover ? msg.task.cover : null } },
      m => results.push(m.result));
    assert(info.ok, info.error);
    assert.strictEqual(results[0].sheets.length,2);
    assert.deepStrictEqual(results[0].sheets.flatMap(s=>s.placements.map(p=>p.id)).sort(),[0,1,2,3]);
    assert.strictEqual(info.tried === 0, useCover);
  }
  const rejected = Sep.run({ ...J.core, adoptLayout: () => null },job,msg,()=>assert.fail('unvalidated result'));
  assert(!rejected.ok && !rejected.error);
  assert.strictEqual(JSON.stringify(layout),before);
}
const flatten = (layout) => [].concat(...layout.sheets.map((s) => s.placements));
{
  // The wide piece needs a whole sheet. Move the blocker beside the
  // narrower piece, leaving two occupied sheets and no missing IDs.
  const J = mkJob([50, 30, 80].map(w => type([rect(w, 80)])), [1, 1, 1],
    [{ w: 100, h: 100 }], [0, 0, 0], { sets: false, rotations: 1 });
  const layout = layoutOf([0, 1, 2].map(id => sheetOf(0, [pl(id, id, 6, 6)])));
  const before = JSON.stringify(layout);
  const result = J.core.transferChain(layout, [{ id: 2, k: 0 }, { id: 0, k: 1 }], J.queue);
  assert(result && result.sheets.length === 2);
  assert.deepStrictEqual(flatten(result).map(p => p.id).sort(), [0, 1, 2]);
  assert.strictEqual(J.core.transferChain(layout, [{ id: 2, k: 0 }, { id: 0, k: 0 }], J.queue), null);
  assert.strictEqual(JSON.stringify(layout), before);
}
{
  // The second blocker cannot share its sheet with the first. Moving it
  // to a third destination lets the complete chain eliminate sheet four.
  const J = mkJob([60, 45, 30, 80].map(w => type([rect(w, 80)])), [1, 1, 1, 1],
    [{ w: 100, h: 100 }], [0, 0, 0, 0], { sets: false, rotations: 1 });
  const layout = layoutOf([0, 1, 2, 3].map(id => sheetOf(0, [pl(id, id, 6, 6)])));
  const moves = [{ id: 3, k: 0 }, { id: 0, k: 1 }, { id: 1, k: 2 }];
  assert.strictEqual(J.core.transferChain(layout, moves.slice(0, 2), J.queue), null);
  const result = J.core.transferChain(layout, moves, J.queue);
  assert(result && result.sheets.length === 3);
  assert.deepStrictEqual(flatten(result).map(p => p.id).sort(), [0, 1, 2, 3]);
}
{
  // A central strip fragments sheet zero. Sheet one has less free area,
  // but a continuous 45 mm gap beside its 40 mm strip.
  const J = mkJob([20, 40, 42].map(w => type([rect(w, 80)])).concat(type([rect(42, 34)])), [1, 1, 2, 4],
    [{ w: 100, h: 100 }], [0, 0, 0, 0, 0], { sets: false, rotations: 1 });
  const sheets = [sheetOf(0, [pl(0, 0, 40, 6)]), sheetOf(0, [pl(1, 1, 6, 6)])];
  sheets.push(sheetOf(0, [pl(2, 2, 28, 6)]), sheetOf(0, [pl(3, 2, 28, 6)]));
  const job = bridgeJob(J);
  sheets.push(sheetOf(0, [4, 5, 6, 7].map((id, i) => pl(id, 3, 6 + 45*(i%2), 6 + 40*(i>>1)))));
  assert.strictEqual(Sep.plan(layoutOf(sheets), Sep.newMemory(), job).k, 1);
}
{
  // Two 30 mm strips per sheet. Rebuilding the three sheets together
  // fits all six strips on two sheets without changing the source layout.
  const J = mkJob([type([rect(30, 55)])], [6], [{ w: 110, h: 100 }], [0, 0, 0], { sets: false });
  const job = bridgeJob(J);
  const layout = layoutOf([0, 2, 4].map(id => sheetOf(0, [pl(id, 0, 6, 6), pl(id + 1, 0, 40, 6)])));
  const before = JSON.stringify(layout), messages = [], results = [];
  const driver = Sep.createDriver(job, { best: () => ({ layout }), cap: () => 1,
    post: (_, m) => messages.push(m), seed: () => 123 });
  driver.pump([{ busy: false }]);
  assert.strictEqual(messages[0].task.kind, 'repack');
  const info = Sep.run(J.core, job, messages[0], m => results.push(m.result));
  assert(info.ok, info.error);
  assert.strictEqual(results[0].sheets.length, 2);
  assert.deepStrictEqual(flatten(results[0]).map(p => p.id).sort(), [0, 1, 2, 3, 4, 5]);
  assert.strictEqual(JSON.stringify(layout), before);
  const reject = Sep.run({ ...J.core, adoptLayout: () => null }, job, messages[0], () => assert.fail('unchecked layout'));
  assert(!reject.ok && !reject.error);
}
{
  // Both preferred groups have failed. The next ranked pair can still repack.
  const J = mkJob([type([rect(30, 55)])], [4], [{ w: 110, h: 100 }], [0, 0, 0, 0], { sets: false });
  const job = bridgeJob(J);
  const layout = layoutOf([0, 1, 2, 3].map(id => sheetOf(0, [pl(id, 0, 6, 6)])));
  const messages = [];
  const driver = Sep.createDriver(job, { best: () => ({ layout }), cap: () => 2,
    post: (_, message) => messages.push(message), seed: () => 123 });
  Sep.report(driver.memory, { key: 'repack:0,1,3' }, false);
  Sep.report(driver.memory, { key: 'repack:0,1,2,3' }, false);
  driver.pump([{ busy: false }, { busy: false }]);
  assert.deepStrictEqual(messages.filter(({ task }) => task.kind === 'repack').map(({ task }) => task.indices),
    [[0, 2, 3]]);
}
{
  const J = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [4, 4], [{ w: 300, h: 200 }], [0, 0, 0, 0, 0]);
  const sheets = [0, 1, 2, 3].map(id => sheetOf(0, [pl(id, 0, 5, 5)]));
  sheets.push(sheetOf(0, [4, 5, 6, 7].map(id => pl(id, 1, 5 + (id - 4) * 50, 5))));
  const lay = layoutOf(sheets), mem = Sep.newMemory(), job = bridgeJob(J);
  const first = Sep.plan(lay, mem, job);
  const second = Sep.plan(lay, mem, job, { running: [first] });
  assert(first.quick && second.quick && first.ms <= 500);
  assert.notStrictEqual(first.k, second.k);
  assert.strictEqual(first.extras.length, 2);
  assert(!first.extras.some(id => second.extras.includes(id)));
  // Two workers finish on the same base. Retain the second destination
  // only if its original part IDs are still intact.
  const posts = [];
  function mergeInto(layout, task) {
    const sh = lay.sheets[task.k], ids = sh.placements.map(p => p.id);
    const placements = [{ id: ids[0], t: 0, angle: 0, x: 6000, y: 6000 },
      ...task.extras.map((id, i) => ({ id, t: 1, angle: 0, x: 120000 + i * 50000, y: 6000 }))];
    return Sep.run(J.core, job, { layout, task, sheetQueue: J.queue,
      merge: { k: task.k, si: 0, ids, placements } }, m => posts.push(m));
  }
  assert(mergeInto(lay, first).ok);
  assert(mergeInto(posts[0].result, second).ok);
  assert.strictEqual(posts[1].result.by, 'separate');
  assert.strictEqual(posts[1].result.sheets[4].placements.length, 1);
  assert(!mergeInto(posts[1].result, first).ok);
  Sep.report(mem, first, false);
  assert.notStrictEqual(Sep.plan(lay, mem, job).key, first.key);
  const partial = layoutOf(sheets.slice(0, 4).concat(sheetOf(0, sheets[4].placements.slice(1))), [{ id: 4, t: 1 }]);
  assert(Sep.plan(partial, mem, job).extras.includes(4));
}
const ids = (layout) => flatten(layout).map((p) => p.id).concat(layout.unplaced).sort((a, b) => a - b);

// one task on a layout: {result (the last better layout or null), posts, info}; the best layout starts as the one given (fitness 1e12, so anything counts)
function runTask(J, layout, task, ms, seed) {
  const posts = [];
  const t0 = Date.now();
  const info = Sep.run(J.core, bridgeJob(J), { type: 'separate', job: 7, layout, task, sheetQueue: J.queue, ms, seed: seed || 1, bestFitness: layout.fitness }, (m) => posts.push(m));
  const used = Date.now() - t0;
  return { info, posts, result: posts.length ? posts[posts.length - 1].result : null, used };
}
const valid = (J, layout, what) => { const v = BENCH.validate(J, layout); check(v.ok, what + ': the independent check (true outlines) says invalid:', v.errors.slice(0, 3)); return v; };
const lengthOf = (layout, k, alongY) => Math.max(...layout.sheets[k].placements.map((p) => (alongY ? p.y : p.x)));

const t0 = Date.now();
{
  // ---------- 1. squeeze: six loose rectangles in a row get closer; no overlap, every part once ----------
  const J = mkJob([type([rect(40, 30)])], [6], [{ w: 400, h: 100 }], [0]);
  const lay = layoutOf([sheetOf(0, [0, 1, 2, 3, 4, 5].map((i) => pl(i, 0, 5 + 62 * i, 5)))]);
  const R = runTask(J, lay, { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'a' }, 3000);
  if (check(R.result, 'squeeze: a shorter layout is found', JSON.stringify(R.info))) {
    check(R.info.ok && R.result.by === 'separate' && R.posts.every((m) => m.type === 'improve' && m.job === 7 && m.result.by === 'separate'), 'squeeze: posted as improve, by separate');
    check(R.result.fitness < lay.fitness && lengthOf(R.result, 0) < lengthOf(lay, 0) - 30, 'squeeze: shorter', lengthOf(R.result, 0), lengthOf(lay, 0));
    check(same(ids(R.result), [0, 1, 2, 3, 4, 5]), 'squeeze: every part exactly once', ids(R.result));
    const v = valid(J, R.result, 'squeeze');
    check(v.overlaps === 0 && v.minDistance >= 2 - 0.03, 'squeeze: no overlaps, spacing kept', v.minDistance);
    for (let i = 1; i < R.posts.length; i++) check(R.posts[i].result.fitness < R.posts[i - 1].result.fitness, 'squeeze: every post is better than the one before');
  }
  check(R.used < 3000 + 1500, 'squeeze: stops at the time limit', R.used);
}
{
  // ---------- 2. units with parts in their holes stay together ----------
  const types = [type(frame(70, 15), { rotations: null, flip: false, grain: null }), type([rect(30, 30)]), type([rect(50, 20)])];
  const J = mkJob(types, [2, 2, 3], [{ w: 500, h: 110 }], [0]);
  // frames (ids 0, 1) with a 30 x 30 part (ids 2, 3) in the hole, three loose bars (4-6)
  const lay = layoutOf([sheetOf(0, [pl(0, 0, 5, 20), pl(2, 1, 5 + 20, 20 + 20), pl(1, 0, 160, 20), pl(3, 1, 160 + 20, 20 + 20), pl(4, 2, 250, 5), pl(5, 2, 320, 40), pl(6, 2, 400, 5)])]);
  const U = SB.layoutUnits(bridgeJob(J), lay);
  check(U.sheets[0].length === 5 && U.sheets[0].filter((u) => u.ids.length === 2).length === 2, 'holes: two units with a part inside, three single parts', JSON.stringify(U.sheets[0]));
  const R = runTask(J, lay, { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'b' }, 4000);
  if (check(R.result, 'holes: a shorter layout is found', JSON.stringify(R.info))) {
    // each frame still holds its part, as one unit; the part sits in the hole at the pose the host's pose and the first relative pose give
    const U2 = SB.layoutUnits(bridgeJob(J), R.result);
    check(U2.sheets[0].length === 5 && U2.sheets[0].filter((u) => u.ids.length === 2).length === 2, 'holes: the two frames still hold their part', JSON.stringify(U2.sheets[0].map((u) => u.ids)));
    const rel0 = SB.rootsOf(bridgeJob(J), lay), rel1 = SB.rootsOf(bridgeJob(J), R.result);
    for (const id of [0, 1]) check(rel0.get(id).members.length === 1 && rel1.get(id).members.length === 1 && rel0.get(id).members[0].rel.every((v, i) => Math.abs(v - rel1.get(id).members[0].rel[i]) < 1e-6), 'holes: the relative pose of the part in its frame is unchanged', id);
    check(lengthOf(R.result, 0) < lengthOf(lay, 0) - 30, 'holes: shorter', lengthOf(R.result, 0));
    const v = valid(J, R.result, 'holes');
    check(v.overlaps === 0, 'holes: no overlaps');
  }
}
{
  // ---------- 2b. a frame with a part inside turns as one group: 90, 180 and 270 degrees; a mixed rotation list limits the angles ----------
  const F2 = [rect(100, 70), rect(50, 40, 25, 15).reverse()]; // (a frame that is not square: turning it changes the group)
  const types = [type(F2), type([rect(30, 20)]), type([rect(50, 20)])];
  const J = mkJob(types, [1, 1, 2], [{ w: 400, h: 140 }], [0]);
  const lay = layoutOf([sheetOf(0, [pl(0, 0, 5, 20), pl(1, 1, 40, 45), pl(2, 2, 150, 5), pl(3, 2, 250, 60)])]);
  const bj = bridgeJob(J), T = Sep._units(J.core, bj, lay, 0, { extras: [] }), host = T.units.find((u) => u.id === 0);
  check(host && host.kids.length === 1 && host.kids[0].rel, 'turn: the frame is a unit with one part inside', JSON.stringify(T.units.map((u) => u.ids)));
  const S0 = J.core.prepSheet(0).bb;
  for (const ang of [90, 180, 270, 0]) {
    const u = Object.assign({}, host, { B0: host.B, B: J.core.prepAt(0, ang, false) });
    u.x = Math.round(20000 - u.B.bb.minX); u.y = Math.round(20000 - u.B.bb.minY);
    const placements = Sep._placements([u].concat(T.units.filter((q) => q !== host)));
    const res = J.core.adoptSheet(lay, 0, placements, J.queue, { prev: lay });
    if (check(res, 'turn: the engine accepts the frame turned by ' + ang, J.core.adoptWhy())) {
      const m = placements.find((p) => p.id === 1);
      check(Math.abs(((m.angle - (host.kids[0].angle + ang)) % 360 + 360) % 360) < 1e-6 || Math.abs(((m.angle - (host.kids[0].angle + ang)) % 360 + 360) % 360 - 360) < 1e-6, 'turn: the part turns with its frame', ang, m.angle);
      const v = valid(J, res, 'turn ' + ang);
      check(v.overlaps === 0 && (v.minDistance === null || v.minDistance >= 2 - 0.03), 'turn: the part is in the hole with the spacing', ang, v.minDistance);
      check(same(ids(res), [0, 1, 2, 3]), 'turn: every part once');
    }
  }
  const base = Sep.search(J.core, 0, 0, () => 0.5, Date.now).anglesOf(0);
  const all = Sep._hostList(J.core, bj, 0, host, base, true).map((B) => B.angle).sort((a, b) => a - b);
  check(same(all, [0, 90]), 'turn: both angles of the list when the part may turn', all.join(','));
  // a part that may only take 0 and 180 inside: the frame may only take those too
  const types2 = [type(F2), type([Lshape.map((q) => [q[0] / 2, q[1] / 2])], { rotations: 2 }), type([rect(50, 20)])];
  const J2 = mkJob(types2, [1, 1, 2], [{ w: 400, h: 140 }], [0]);
  const T2 = Sep._units(J2.core, bridgeJob(J2), lay, 0, { extras: [] }), h2 = T2.units.find((u) => u.id === 0);
  const l2 = Sep._hostList(J2.core, bridgeJob(J2), 0, h2, Sep.search(J2.core, 0, 0, () => 0.5, Date.now).anglesOf(0), true).map((B) => B.angle).sort((a, b) => a - b);
  check(same(l2, [0]), 'turn: a part that may only take 0 and 180 inside keeps the frame at 0 (90 would turn it to 90)', l2.join(','));
}
{
  // ---------- 3. a no-cut zone in the middle of the sheet (sparrow cannot work there) ----------
  const J = mkJob([type([rect(30, 30)])], [7], [{ w: 400, h: 100, keepouts: [circle(200, 50, 15)] }], [0]);
  const xs = [10, 55, 100, 145, 250, 300, 345];
  const lay = layoutOf([sheetOf(0, xs.map((x, i) => pl(i, 0, x, 20)))]);
  check(SB.sheetRect(bridgeJob(J), 0) === null, 'zone: sparrow cannot take this sheet');
  const R = runTask(J, lay, { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'c' }, 4000);
  if (check(R.result, 'zone: a shorter layout is found', JSON.stringify(R.info))) {
    check(lengthOf(R.result, 0) < lengthOf(lay, 0) - 20, 'zone: shorter', lengthOf(R.result, 0));
    const v = valid(J, R.result, 'zone'); // (the check measures the distance to the zone too)
    check(v.overlaps === 0, 'zone: no overlaps');
    check(same(ids(R.result), [0, 1, 2, 3, 4, 5, 6]), 'zone: every part once');
  }
}
{
  // ---------- 4. a sheet that is not a rectangle (an L) ----------
  const L = [[0, 0], [300, 0], [300, 60], [120, 60], [120, 160], [0, 160]];
  const J = mkJob([type([rect(30, 30)])], [8], [{ rings: [L], area: 300 * 60 + 120 * 100 }], [0]);
  const pos = [[10, 10], [55, 10], [100, 10], [145, 10], [190, 10], [10, 70], [55, 70], [10, 120]];
  const lay = layoutOf([sheetOf(0, pos.map((p, i) => pl(i, 0, p[0], p[1])))]);
  const R = runTask(J, lay, { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'd' }, 4000);
  if (check(R.result, 'L sheet: a shorter layout is found', JSON.stringify(R.info))) {
    const inL = (q) => Geo.pointInPolygon ? Geo.pointInPolygon(q, L) : (() => { let c = false; for (let i = 0, j = L.length - 1; i < L.length; j = i++) { const a = L[i], b = L[j]; if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < (b[0] - a[0]) * (q[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; })();
    // every corner of every part lies inside the L, 2 mm from its edge at least (the margin is 5, only the corners are tested here)
    const inside = flatten(R.result).every((p) => rect(30, 30).every((q) => inL([q[0] + p.xi / 1000, q[1] + p.yi / 1000])));
    check(inside, 'L sheet: every part lies inside the L');
    const v = BENCH.validate(J, R.result);
    check(v.overlaps === 0 && v.minDistance >= 2 - 0.03, 'L sheet: no overlaps, spacing kept', v.overlaps, v.minDistance);
    check(same(ids(R.result), [0, 1, 2, 3, 4, 5, 6, 7]), 'L sheet: every part once');
    check(lengthOf(R.result, 0) < lengthOf(lay, 0), 'L sheet: shorter', lengthOf(R.result, 0), lengthOf(lay, 0));
  }
}
{
  // ---------- 5. gravity along y ----------
  const J = mkJob([type([rect(40, 30)])], [6], [{ w: 100, h: 400 }], [0], { placement: 'gravity-y' });
  const lay = layoutOf([sheetOf(0, [0, 1, 2, 3, 4, 5].map((i) => pl(i, 0, 5, 5 + 62 * i)))]);
  const R = runTask(J, lay, { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'e' }, 3000);
  if (check(R.result, 'gravity-y: a shorter layout is found', JSON.stringify(R.info))) {
    check(lengthOf(R.result, 0, true) < lengthOf(lay, 0, true) - 30, 'gravity-y: shorter along y', lengthOf(R.result, 0, true));
    const v = valid(J, R.result, 'gravity-y');
    check(v.overlaps === 0 && v.used < 5 + 62 * 5 + 30, 'gravity-y: used length along y is shorter', v.used);
  }
}
{
  // ---------- 6. grain: only the angles the sheet allows ----------
  const types = [type([Lshape], { rotations: null, flip: false, grain: 0 })];
  const J = mkJob(types, [5], [{ w: 400, h: 120, grain: 0 }], [0], { partInPart: false });
  const lay = layoutOf([sheetOf(0, [0, 1, 2, 3, 4].map((i) => pl(i, 0, 5 + 80 * i, 5)))]);
  const R = runTask(J, lay, { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'f' }, 3000);
  if (check(R.result, 'grain: a shorter layout is found', JSON.stringify(R.info))) {
    check(flatten(R.result).every((p) => p.angle % 180 === 0), 'grain: every part keeps an angle along the grain', flatten(R.result).map((p) => p.angle).join(','));
    valid(J, R.result, 'grain');
  }
}
{
  // ---------- 7. fill with extras on a 2-sheet job; the plan picks the task ----------
  const J = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [2, 5], [{ w: 300, h: 200 }], [0, 0]);
  const lay = layoutOf([
    sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 130, 5), pl(2, 1, 5, 150), pl(3, 1, 80, 150)]),
    sheetOf(0, [pl(4, 1, 5, 5), pl(5, 1, 60, 5), pl(6, 1, 115, 5)]),
  ]);
  const mem = Sep.newMemory(), bj = bridgeJob(J);
  const task = Sep.plan(lay, mem, bj);
  if (check(task && task.kind === 'fill' && task.k === 0, 'fill: the plan picks a fill task on sheet 1', JSON.stringify(task))) {
    const R = runTask(J, lay, task, 5000);
    if (check(R.result, 'fill: the extras go onto sheet 1', JSON.stringify(R.info))) {
      check(R.result.sheets.length < 2 || R.result.sheets[0].placements.length > 4, 'fill: sheet 1 holds more parts', R.result.sheets.map((s) => s.placements.length));
      check(same(ids(R.result), [0, 1, 2, 3, 4, 5, 6]), 'fill: every part exactly once', ids(R.result));
      valid(J, R.result, 'fill');
    }
  }
  // the whole last sheet at once: "empty" (the biggest win) is in the list when it fits by area
  const all = Sep.tasks(bj, lay, mem);
  check(all.some((t) => t.kind === 'fill' && t.variant === 'empty' && t.k === 0 && same(t.extras, [4, 5, 6])), 'plan: the whole last sheet at once is a task', all.map((t) => t.variant + t.k).join(' '));
  check(all.length && all[all.length - 1].kind === 'squeeze' && all[all.length - 1].k === 1, 'plan: the squeeze of the last sheet is last', all.map((t) => t.kind + t.k).join(' '));
}
{
  // ---------- 8. the plan: pure, unplaced parts first, stops after failures ----------
  const J = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [3, 4], [{ w: 300, h: 200 }], [0, 0, 0]);
  const lay = layoutOf([
    sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 130, 5), pl(3, 1, 5, 150)]),
    sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 130, 5)]),
  ], [{ id: 5, t: 1 }, { id: 6, t: 1 }]);
  const bj = bridgeJob(J), mem = Sep.newMemory();
  const before = JSON.stringify(lay), memBefore = JSON.stringify([...mem.fails]);
  const a = Sep.tasks(bj, lay, mem), b = Sep.tasks(bj, lay, mem);
  check(same(a, b) && JSON.stringify(lay) === before && JSON.stringify([...mem.fails]) === memBefore, 'plan: pure (the same answer, nothing changed)');
  check(a.length && a[0].kind === 'fill' && a[0].extras.some((id) => id === 5 || id === 6), 'plan: with unplaced parts the first task is a fill with them', JSON.stringify(a[0]));
  check(a.some((t) => t.kind === 'fill' && t.k === 1 && t.extras.every((id) => id === 5 || id === 6)), 'plan: the last sheet is filled with the unplaced parts too');
  check(Sep.plan(lay, mem, bj, { skip: () => true }) === null, 'plan: skip every sheet, no task');
  const none = Sep.plan(lay, mem, bj, { skip: (k) => k === 0 });
  check(none && none.k === 1, 'plan: skip a sheet, the other one', JSON.stringify(none));
  const run1 = Sep.plan(lay, mem, bj), p2 = Sep.plan(lay, mem, bj, { running: [run1] });
  check(run1 && p2 && p2.key !== run1.key && p2.k !== run1.k || (p2 && p2.key !== run1.key), 'plan: not the task that runs now');
  // failures: a task that failed MAX_FAILS times is not dropped, it goes back (further with every failure); there is always a task
  const t1 = Sep.plan(lay, mem, bj);
  for (let i = 0; i < Sep.MAX_FAILS + 2; i++) Sep.report(mem, t1, false);
  const after = Sep.tasks(bj, lay, mem), idx = after.findIndex((x) => x.key === t1.key);
  check(idx === after.length - 1 || after.slice(idx + 1).every((x) => (mem.fails.get(x.key) || 0) >= Sep.MAX_FAILS), 'plan: a task that failed often goes to the back', idx, after.length);
  let n = 0, t;
  while ((t = Sep.plan(lay, mem, bj)) && n < 60) { Sep.report(mem, t, false); n++; }
  check(t !== null && n === 60, 'plan: after any number of failures there is still a task', n);
  const p0 = Sep.tasks(bj, lay, Sep.newMemory());
  check(p0.every((x) => { const m = Sep.newMemory(); for (let i = 0; i < 2; i++) Sep.report(m, x, false); return Sep.tasks(bj, lay, m).some((y) => y.key === x.key); }), 'plan: two failures are not enough to give up');
  // a success clears the count
  const m2 = Sep.newMemory(); Sep.report(m2, p0[0], false); Sep.report(m2, p0[0], false); Sep.report(m2, p0[0], true);
  check(!m2.fails.has(p0[0].key) && m2.ok === 1, 'plan: a success clears the failures');
}
{
  // ---------- 8b. B: an unfinished attempt is handed back and goes on; C: swap ----------
  const J = mkJob([type([rect(70, 70)])], [3], [{ w: 200, h: 110 }], [0, 0]); // (by area the third part fits, by shape it cannot)
  const lay = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 77, 5)])], [{ id: 2, t: 0 }]);
  const bj = bridgeJob(J), task = Sep.plan(lay, Sep.newMemory(), bj);
  const R1 = runTask(J, lay, task, 1500, 5);
  check(!R1.info.ok && R1.info.attempt && R1.info.attempt.poses.length === 3 && Array.isArray(R1.info.attempt.weights), 'attempt: a task that fails hands back its best unfinished attempt', JSON.stringify(R1.info).slice(0, 200));
  const mem = Sep.newMemory();
  Sep.report(mem, task, false, R1.info);
  check(mem.attempts.has(task.key), 'attempt: the memory keeps it per task key');
  for (let i = 0; i < 20; i++) { const t = Object.assign({}, task, { key: 'k' + i }); Sep.report(mem, t, false, R1.info); }
  check(mem.attempts.size <= 8, 'attempt: the memory is bounded', mem.attempts.size);
  const R2 = (() => { const posts = []; const info = Sep.run(J.core, bj, { type: 'separate', job: 8, layout: lay, task, sheetQueue: J.queue, ms: 600, seed: 6, bestFitness: lay.fitness, resume: R1.info.attempt }, (m) => posts.push(m)); return { info, posts }; })();
  check(R2.info.resumed === true, 'attempt: the next try goes on from it', JSON.stringify(R2.info).slice(0, 200));
  const R3 = (() => { const info = Sep.run(J.core, bj, { type: 'separate', job: 9, layout: lay, task, sheetQueue: J.queue, ms: 600, seed: 6, bestFitness: lay.fitness, resume: { poses: [{ id: 0, angle: 33, flip: false, x: 0, y: 0 }, { id: 1, angle: 0, flip: false, x: 0, y: 0 }], weights: [], target: null } }, () => {}); return info; })();
  check(!R3.resumed && !R3.error, 'attempt: one that does not fit the units any more is ignored', JSON.stringify(R3).slice(0, 160));
  // the driver passes it on about every second try, and report() with ok clears it
  Sep.report(mem, task, true);
  check(!mem.attempts.has(task.key), 'attempt: a success drops it');
}
{
  // C: swap: a bigger unit of the last sheet goes into sheet 1, a smaller single part leaves it; the net area on sheet 1 rises
  const J = mkJob([type([rect(100, 100)]), type([rect(60, 60)]), type([rect(140, 100)])], [2, 3, 1], [{ w: 420, h: 115 }], [0, 0, 0]);
  const lay = layoutOf([
    sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5), pl(2, 1, 209, 5), pl(3, 1, 271, 5)]),
    sheetOf(0, [pl(4, 1, 5, 5), pl(5, 2, 77, 5)]),
  ]);
  for (const sh of lay.sheets) for (const q of sh.placements) q.r = 0; // (the engine places the part that leaves by its orientation index)
  const bj = bridgeJob(J), all = Sep.tasks(bj, lay, Sep.newMemory()), sw = all.find((t) => t.variant === 'swap');
  if (check(sw && sw.kind === 'swap' && sw.k === 0 && same(sw.extras, [5]) && sw.outs.length >= 1 && sw.outs.every((id) => id === 2 || id === 3), 'swap: planned (a bigger unit in, a smaller single part out; the sheet it leaves keeps a part)', JSON.stringify(sw))) {
    const R = runTask(J, lay, sw, 8000, 3);
    if (check(R.result, 'swap: the exchange is found', JSON.stringify(R.info))) {
      const on0 = R.result.sheets[0].placements.map((p) => p.id);
      check(on0.includes(5) && !sw.outs.some((id) => on0.includes(id)), 'swap: the big part is in, the small one is out', on0.join(','));
      check(same(ids(R.result), [0, 1, 2, 3, 4, 5]), 'swap: every part once', ids(R.result));
      valid(J, R.result, 'swap');
    }
  }
  const small = Sep.tasks(bj, lay, Sep.newMemory()).filter((t) => t.variant === 'small');
  check(small.every((t) => t.extras.length <= 12), 'small fill: at most 12 parts');
}
{
  // ---------- 9. the scheduling with a fake host ----------
  const J = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [3, 3], [{ w: 300, h: 200 }], [0, 0]);
  const bj = bridgeJob(J);
  const lay = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 130, 5), pl(3, 1, 5, 150)]), sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 130, 5), pl(5, 1, 200, 5)])]);
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ index: i, busy: false, sep: null }));
  const host = (o) => {
    const h = { posted: [], offered: [], events: [], quiet: 5000, comp: false, sp: false, pumps: 0 };
    h.hooks = Object.assign({ best: () => ({ layout: lay }), offer: (l) => { h.offered.push(l); return true; }, post: (w, m) => h.posted.push([w.index, m]), pump: () => { h.pumps++; }, now: () => 0, seed: () => 5, quietFor: () => h.quiet, compacting: () => h.comp, sparrowActive: () => h.sp, event: (e) => h.events.push(e.type + e.worker) }, o || {});
    return h;
  };
  let h = host(), D = Sep.createDriver(bj, h.hooks), ws = mk(4);
  h.quiet = 3000; D.pump(ws);
  check(h.posted.length === 0, 'driver: nothing while the search was improving 3 s ago');
  h.quiet = 5000; h.comp = true; D.pump(ws);
  check(h.posted.length === 0, 'driver: nothing while the compaction runs');
  h.comp = false; D.pump(ws);
  check(h.posted.length === 2 && ws.filter((w) => w.sep).length === 2 && h.posted.every(([i, m]) => m.type === 'separate' && m.ms >= 5000 && m.ms <= 8000 && m.bestFitness === lay.fitness && m.layout === lay), 'driver: half of 4 workers get a task (5 to 8 s)', h.posted.length);
  check(h.posted[0][1].task.key !== h.posted[1][1].task.key, 'driver: different tasks');
  D.pump(ws);
  check(h.posted.length === 2, 'driver: no more than half');
  D.onMessage(ws, ws[0], { type: 'improve', job: 1, result: Object.assign({}, lay, { by: 'separate' }) });
  check(h.offered.length === 1 && ws[0].improved, 'driver: an improvement is offered');
  const w0 = ws[0]; D.onMessage(ws, w0, { type: 'separated', job: 1, ok: true });
  check(!w0.busy && !w0.sep && h.pumps === 1 && D.memory.ok === 1, 'driver: a finished task frees the worker and counts');
  D.onMessage(ws, ws[1], { type: 'separated', job: 2, ok: false });
  check(D.memory.failed === 1, 'driver: a failure is remembered');
  h = host(); D = Sep.createDriver(bj, h.hooks); ws = mk(2); D.pump(ws);
  check(h.posted.length === 1, 'driver: one of 2 workers');
  h = host(); D = Sep.createDriver(bj, h.hooks); ws = mk(1); D.pump(ws);
  check(h.posted.length === 0, 'driver: a single worker keeps the search');
  h = host(); h.sp = true; D = Sep.createDriver(bj, h.hooks); ws = mk(6); D.pump(ws);
  check(h.posted.length === 0, 'driver: sparrow works on these rectangles: nothing for us');
  // a sheet with a zone in the middle (sparrow cannot take it): one worker even when sparrow works
  const Jz = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [3, 3], [{ w: 300, h: 200, keepouts: [circle(150, 100, 10)] }], [0, 0]);
  const layz = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 190, 5), pl(3, 1, 5, 150)]), sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 130, 5), pl(5, 1, 200, 5)])]);
  h = host(); h.sp = true; h.hooks.best = () => ({ layout: layz }); D = Sep.createDriver(bridgeJob(Jz), h.hooks); ws = mk(6); D.pump(ws);
  check(h.posted.length === 1, 'driver: with sparrow, one worker on a sheet it cannot take', h.posted.length);
  // adaptive threads: the cap comes from the allocator, no quiet time, no compaction gate, and sparrow's sheets are ours too
  h = host(); h.sp = true; h.quiet = 0; h.comp = true; let cap = 3; h.hooks.cap = () => cap; D = Sep.createDriver(bj, h.hooks); ws = mk(8); D.pump(ws);
  check(h.posted.length === 3, 'driver (adaptive): as many tasks as the cap says, whatever sparrow and the search do', h.posted.length);
  cap = 1; D.pump(ws);
  check(h.posted.length === 3 && D.active(ws) === 3, 'driver (adaptive): a smaller cap stops nothing, starts nothing');
  D.onMessage(ws, ws[0], { type: 'separated', job: 1, ok: false }); D.onMessage(ws, ws[1], { type: 'separated', job: 2, ok: false }); D.pump(ws);
  check(D.active(ws) <= 1 && D.hasWork(ws), 'driver (adaptive): below the cap again after tasks end; there is work');
  // off: cfg.separate === false, no true shapes, fewer than 2 units
  check(Sep.usable(Object.assign({}, bj, { cfg: Object.assign({}, bj.cfg, { separate: false }) })) === 'switched off', 'usable: switched off');
  check(Sep.usable(Object.assign({}, bj, { cfg: Object.assign({}, bj.cfg, { trueShape: false }) })), 'usable: not without true shapes');
  check(Sep.usable(Object.assign({}, bj, { instances: bj.instances.slice(0, 1) })), 'usable: not for one part');
  check(Sep.usable(bj) === null, 'usable: yes');
  h = host(); D = Sep.createDriver(Object.assign({}, bj, { cfg: Object.assign({}, bj.cfg, { separate: false }) }), h.hooks); ws = mk(4); D.pump(ws);
  check(h.posted.length === 0, 'driver: switched off, nothing');
}
console.log((bad ? bad + ' FAILED' : 'separate: all ok') + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
process.exit(bad ? 1 : 0);
