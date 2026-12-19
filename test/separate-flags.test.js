// The five switches of the overlap-and-separate step (js/separate.js flagsOf): sepHoles, sepSmartSwap, sepFine, sepSets, sepGoal. Each one on and off:
// no overlaps (independent check), every part once, and what the switch is for (a part in the room of a hole, a smarter swap, the fine angles
// with the grain kept, the tags of a set kept through adoptSheet, the box goal).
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
const tri = [[0, 0], [80, 0], [0, 50]];
const net = (rings) => Math.abs(Geo.area(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
const type = (rings, orient) => { const t = { rings, area: net(rings) }; if (orient) t.orient = orient; return t; };
const frame = (o, i) => [rect(o, o), rect(o - 2 * i, o - 2 * i, i, i).reverse()];
const BASE = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: true, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5, fillHoles: true };
const ALL = ['sepHoles', 'sepSmartSwap', 'sepFine', 'sepSets', 'sepGoal'];
const flagCfg = (on) => { const o = {}; for (const f of ALL) o[f] = !!(on && on.includes(f)); return o; }; // on: the list of switches that are on
function mkJob(types, counts, sheetDefs, queue, cfgOver) {
  const cfg = Object.assign({}, BASE, cfgOver || {});
  const sheets = sheetDefs.map((s) => Object.assign({ rings: [rect(s.w, s.h)], area: s.w * s.h, bbW: s.w, bbH: s.h }, s.grain !== undefined ? { grain: s.grain } : {}));
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  const core = NestCore.create({ types, sheets, cfg, counts, seeds: [] });
  return { types, sheets, queue, instances, cfg, counts, core };
}
const bj = (j) => ({ types: j.types, sheets: j.sheets, queue: j.queue, instances: j.instances, cfg: j.cfg });
const pl = (id, t, x, y, angle = 0) => ({ id, t, angle, flip: false, r: -1, x, y, xi: Math.round(x * 1000), yi: Math.round(y * 1000) });
const z = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
const sheetOf = (si, placements) => ({ si, bb: Object.assign({}, z), bbMM: Object.assign({}, z), placements });
const layoutOf = (sheets) => ({ sheets, unplaced: [], unplacedItems: [], fitness: 1e12 });
const ids = (layout) => [].concat(...layout.sheets.map((s) => s.placements)).map((p) => p.id).concat(layout.unplaced).sort((a, b) => a - b);
function runTask(J, layout, task, ms, seed) {
  const posts = [];
  const info = Sep.run(J.core, bj(J), { type: 'separate', job: 1, layout, task, sheetQueue: J.queue, ms, seed: seed || 1, bestFitness: layout.fitness }, (m) => posts.push(m));
  return { info, posts, result: posts.length ? posts[posts.length - 1].result : null };
}
const SQ = { kind: 'squeeze', k: 0, si: 0, extras: [], key: 'q' };
const lengthOf = (layout) => Math.max(...layout.sheets[0].placements.map((p) => p.x));
const t0 = Date.now();

// ---------- the switches read from the cfg ----------
{
  const a = Sep.flagsOf({ sepSets: true }), b = Sep.flagsOf(flagCfg([]));
  check(Object.values(a).every((v) => v === true), 'flags: all on by default', JSON.stringify(a));
  check(Object.values(b).every((v) => v === false), 'flags: all off when false', JSON.stringify(b));
  check(Sep.flagsOf({ sepSets: true, sets: false }).sets === false, 'flags: no set moves when the engine makes no sets');
}

// ---------- 4 sepHoles: room inside an empty hole is free; contents stay attached; parts can be taken out ----------
for (const on of [true, false]) {
  const types = [type(frame(100, 10)), type([rect(30, 30)])];
  const J = mkJob(types, [1, 4], [{ w: 420, h: 110 }], [0], flagCfg(on ? ['sepHoles'] : []));
  const lay = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 1, 130, 5), pl(2, 1, 170, 5), pl(3, 1, 210, 5), pl(4, 1, 250, 5)])]);
  const R = runTask(J, lay, SQ, 3000);
  const name = 'holes ' + (on ? 'on' : 'off');
  if (R.result) {
    const v = BENCH.validate(J, R.result);
    check(v.ok && v.overlaps === 0, name + ': no overlaps', v.errors.slice(0, 2));
    check(same(ids(R.result), [0, 1, 2, 3, 4]), name + ': every part once');
    const inside = (SB.rootsOf(bj(J), R.result).get(0) || { members: [] }).members.length;
    if (on) check(inside >= 1, name + ': a loose square went into the empty hole', inside);
    else check(inside === 0, name + ': holes closed: nothing goes in', inside);
  } else check(!on ? true : false, name + ': a shorter layout is found', JSON.stringify(R.info));
  // contents stay attached: a frame with a part in the hole, the cost of a loose part in the hole depends on the part inside
  if (on) {
    const T2 = [type(frame(100, 10)), type([rect(30, 30)]), type([rect(20, 20)])];
    const J2 = mkJob(T2, [1, 1, 1], [{ w: 420, h: 110 }], [0], flagCfg(['sepHoles']));
    const lay2 = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 1, 20, 20), pl(2, 2, 300, 5)])]);
    const T = Sep._units(J2.core, bj(J2), lay2, 0, { extras: [] }, Sep.flagsOf(J2.cfg));
    const sp = Sep.search(J2.core, 0, 0, Math.random, Date.now, Sep.flagsOf(J2.cfg), bj(J2)), U = T.units;
    for (const u of U) u.B0 = u.B;
    const W = new Float64Array(U.length * U.length).fill(1), i = U.findIndex((u) => u.id === 2), B = U[i].B;
    check(U.find((u) => u.id === 0).kids.length === 1, 'holes: the frame holds its part');
    check(sp.cost(U, i, B, 35000, 35000, Infinity, W, Infinity) > 0, 'holes: a loose part on the part inside the frame costs');
    check(sp.cost(U, i, B, 70000, 20000, Infinity, W, Infinity) === 0, 'holes: a loose part in the free room of the hole is free', sp.cost(U, i, B, 70000, 20000, Infinity, W, Infinity));
    const J3 = mkJob(T2, [1, 1, 1], [{ w: 420, h: 110 }], [0], flagCfg([]));
    const sp3 = Sep.search(J3.core, 0, 0, Math.random, Date.now, Sep.flagsOf(J3.cfg), bj(J3));
    check(sp3.cost(U, i, B, 70000, 20000, Infinity, W, Infinity) > 0, 'holes off: the same place costs (the hole is closed)');
  }
}

// ---------- 5 sepSmartSwap ----------
for (const on of [true, false]) {
  const types = [type([rect(40, 30)]), type([rect(25, 25)])];
  const J = mkJob(types, [5, 6], [{ w: 330, h: 70 }], [0], flagCfg(on ? ['sepSmartSwap'] : []));
  const xs = [0, 1, 2, 3, 4].map((i) => pl(i, 0, 5 + 44 * i, 5)).concat([0, 1, 2, 3, 4, 5].map((i) => pl(5 + i, 1, 5 + 44 * i, 38)));
  const lay = layoutOf([sheetOf(0, xs)]);
  const R = runTask(J, lay, SQ, 3500, 3);
  const name = 'swap ' + (on ? 'on' : 'off');
  if (R.result) { const v = BENCH.validate(J, R.result); check(v.ok && v.overlaps === 0, name + ': no overlaps', v.errors.slice(0, 2)); check(same(ids(R.result), [...Array(11).keys()]), name + ': every part once'); }
  const tries = R.info.moves ? Object.values(R.info.moves.swaps).reduce((s, a) => s + a[0], 0) : 0, kinds = R.info.moves ? Object.keys(R.info.moves.swaps).filter((k) => R.info.moves.swaps[k][0] > 0 && k !== 'random').length : 0;
  if (on) check(tries > 0 && kinds >= 1, name + ': smart swaps were tried', JSON.stringify(R.info.moves));
  else check(!R.info.moves, name + ': no counts when everything is off', JSON.stringify(R.info.moves));
}

// ---------- 6 sepFine: fine angles for parts that turn freely; the grain stays; fixed lists stay ----------
{
  const types = [type([tri], { fillAngles: [15, 30, 60] }), type([tri], { rotations: 2, fillAngles: [15, 30, 60] }), type([rect(60, 20)], { grain: 0 })];
  const mk = (on) => mkJob(types, [2, 2, 2], [{ w: 330, h: 160, grain: 0 }], [0], flagCfg(on ? ['sepFine'] : []));
  const angs = (J, t) => Sep.search(J.core, 0, 0, Math.random, Date.now, Sep.flagsOf(J.cfg), bj(J)).anglesOf(t).map((B) => B.angle);
  const Jo = mk(true), Jf = mk(false);
  const on0 = angs(Jo, 0), off0 = angs(Jf, 0);
  check(on0.some((a) => a % 90 !== 0) && off0.every((a) => a % 90 === 0), 'fine: a freely turning part gets extra angles only with the switch', on0.join(','), off0.join(','));
  check(angs(Jo, 1).every((a) => a % 90 === 0 || a === 0), 'fine: a part with its own rotation list stays on its list', angs(Jo, 1).join(','));
  check(angs(Jo, 2).every((a) => a % 180 === 0), 'fine: the grain is kept', angs(Jo, 2).join(','));
  // a small turn is only taken by the engine's check for parts that turn freely
  const lay = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 100, 5), pl(2, 1, 215, 5), pl(3, 1, 5, 90), pl(4, 2, 100, 90), pl(5, 2, 200, 90)])]);
  const mkP = (a0, a1, a2) => [pl(0, 0, 14, 14, a0), pl(1, 0, 125, 5), pl(2, 1, 215, 5, a1), pl(3, 1, 5, 90), pl(4, 2, 100, 90, a2), pl(5, 2, 200, 90)];
  const ok = (a0, a1, a2, any) => !!Jo.core.adoptSheet(lay, 0, mkP(a0, a1, a2).map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: false, x: p.xi, y: p.yi })), Jo.queue, { prev: lay, anyAngle: any });
  check(!ok(3, 0, 0, false) && ok(3, 0, 0, true), 'fine: a 3 degree turn of a free part: refused without anyAngle, accepted with it', Jo.core.adoptWhy());
  check(!ok(0, 3, 0, true), 'fine: a part with its own rotation list never takes a free angle');
  check(!ok(0, 0, 3, true), 'fine: a part with grain never takes a free angle');
  for (const on of [true, false]) {
    const J = mk(on), name = 'fine ' + (on ? 'on' : 'off');
    const R = runTask(J, lay, SQ, 3000, 5);
    if (R.result) {
      const v = BENCH.validate(J, R.result);
      check(v.ok && v.overlaps === 0, name + ': no overlaps', v.errors.slice(0, 2));
      check(same(ids(R.result), [0, 1, 2, 3, 4, 5]), name + ': every part once');
      const ps = R.result.sheets[0].placements;
      check(ps.filter((p) => p.t === 2).every((p) => p.angle % 180 === 0), name + ': the grain part stays at 0 / 180', ps.filter((p) => p.t === 2).map((p) => p.angle).join(','));
      check(ps.filter((p) => p.t === 1).every((p) => p.angle % 180 === 0), name + ': the part with a list of 2 stays on it', ps.filter((p) => p.t === 1).map((p) => p.angle).join(','));
    }
  }
}

// ---------- 7 sepSets: the parts of a set move as one rigid group, the tags survive adoptSheet ----------
{
  const types = [type([tri], { flip: true })];
  const cfg = flagCfg(['sepSets']);
  const J = mkJob(types, [24], [{ w: 420, h: 300 }, { w: 420, h: 300 }], [0, 1], cfg);
  const order = []; for (let i = 0; i < 24; i++) order.push({ id: i, t: 0, r: 0 });
  const lay = J.core.evaluate(order, J.queue);
  const tagged = lay.sheets[0].placements.filter((p) => typeof p.gs === 'string');
  if (check(tagged.length >= 2, 'sets: the engine made sets', J.core.stats.sets)) {
    const T = Sep._units(J.core, bj(J), lay, 0, { extras: [] }, Sep.flagsOf(J.cfg));
    const sets = T.units.filter((u) => u.set);
    check(sets.length >= 1 && sets.every((u) => u.kids.length >= 1 && u.kids.every((q) => q.set && q.rel)), 'sets: a set is one unit with its other parts as set members', sets.length);
    check(T.units.reduce((s, u) => s + 1 + u.kids.length, 0) === lay.sheets[0].placements.length, 'sets: every part once in the units');
    const T0 = Sep._units(J.core, bj(J), lay, 0, { extras: [] }, Sep.flagsOf(flagCfg([])));
    check(!T0.units.some((u) => u.set) && T0.units.length === lay.sheets[0].placements.length, 'sets off: every part is a unit of its own');
    // shift every unit by 1 mm: the sets stay sets (rigid), the engine gives the tags back
    for (const u of T.units) { u.B0 = u.B; u.x += 1000; u.y += 1000; }
    const placements = Sep._placements(T.units);
    check(placements.filter((p) => p.member).length === 0, 'sets: the members of a set are no members of a hole');
    const res = J.core.adoptSheet(lay, 0, placements, J.queue, { prev: lay, anyAngle: true });
    if (check(res, 'sets: the engine accepts the shifted layout', J.core.adoptWhy())) {
      const after = res.sheets[res.adoptedSheet].placements.filter((p) => typeof p.gs === 'string').length;
      check(after === tagged.length, 'sets: the tags are kept through adoptSheet', after, tagged.length);
      check(BENCH.validate(J, res).ok, 'sets: the shifted layout is valid');
    }
    // a set turned as a group (an angle of its host list) keeps its tags too
    const host = T.units.find((u) => u.set), list = Sep._hostList(J.core, bj(J), 0, host, Sep.search(J.core, 0, 0, Math.random, Date.now, Sep.flagsOf(J.cfg), bj(J)).anglesOf(host.t), true);
    check(list.length >= 1, 'sets: a host list exists', list.length);
  }
  for (const on of [true, false]) {
    const J2 = mkJob(types, [24], [{ w: 420, h: 300 }, { w: 420, h: 300 }], [0, 1], flagCfg(on ? ['sepSets'] : []));
    const lay2 = J2.core.evaluate(order, J2.queue);
    const R = runTask(J2, lay2, SQ, 3500, 2), name = 'sets ' + (on ? 'on' : 'off');
    if (R.result) {
      const v = BENCH.validate(J2, R.result);
      check(v.ok && v.overlaps === 0, name + ': no overlaps', v.errors.slice(0, 2));
      check(same(ids(R.result), [...Array(24).keys()]), name + ': every part once');
    }
  }
}

// ---------- 8 sepGoal: the box shrinks (box), the squeeze needs a better fitness ----------
for (const on of [true, false]) {
  const types = [type([rect(40, 30)]), type([rect(25, 25)])];
  const J = mkJob(types, [4, 6], [{ w: 400, h: 200 }], [0], Object.assign({ placement: 'box' }, flagCfg(on ? ['sepGoal'] : [])));
  const ps = [0, 1, 2, 3].map((i) => pl(i, 0, 5 + 44 * i, 5)).concat([0, 1, 2, 3, 4, 5].map((i) => pl(4 + i, 1, 5 + 29 * i, 120)));
  const lay = layoutOf([sheetOf(0, ps)]);
  const R = runTask(J, lay, SQ, 3500, 4), name = 'goal ' + (on ? 'on' : 'off');
  if (check(R.result, name + ': a better layout', JSON.stringify(R.info))) {
    const v = BENCH.validate(J, R.result);
    check(v.ok && v.overlaps === 0, name + ': no overlaps', v.errors.slice(0, 2));
    check(same(ids(R.result), [...Array(10).keys()]), name + ': every part once');
    const box = (l) => { const p = l.sheets[0].placements; return (Math.max(...p.map((q) => q.x)) + 40) * (Math.max(...p.map((q) => q.y)) + 30); };
    check(R.result.fitness < lay.fitness, name + ': a better fitness');
    console.log('  goal ' + (on ? 'on ' : 'off') + ': box', Math.round(box(lay)), '->', Math.round(box(R.result)), 'fitness', R.result.fitness.toFixed(1));
    if (on) for (let i = 1; i < R.posts.length; i++) check(R.posts[i].result.fitness < R.posts[i - 1].result.fitness, name + ': every post has a better fitness');
  }
}

console.log((bad ? bad + ' FAILED' : 'separate flags: all ok') + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
process.exit(bad ? 1 : 0);
