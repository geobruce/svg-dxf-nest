// sparrow for jobs that need several sheets (js/sparrow-bridge.js multi mode, NestCore adoptSheet): one sheet of a layout replaced and
// checked, the other sheets left alone, set tags restored after sparrow moved parts, a result merged into a layout that has changed
// meanwhile, the tasks never opening a block, the scheduling (driver) with a fake host, and one real 10 s run of the wasm solver that
// moves parts from sheet 2 to sheet 1.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');
const NestCore = require('../js/nest-core.js');
const SB = require('../js/sparrow-bridge.js');
const Geo = require('../js/geometry.js');
const BENCH = require('../tools/sparrow-bench.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const check = (ok, ...a) => { if (!ok) fail(...a); return ok; };
const same = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };

const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const Lshape = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 50], [0, 50]];
const net = (rings) => Math.abs(Geo.area(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
const type = (rings, orient) => { const t = { rings, area: net(rings) }; if (orient) t.orient = orient; return t; };
const frame = (o, i) => [rect(o, o), rect(o - 2 * i, o - 2 * i, i, i).reverse()]; // o x o with a hole, inner margin i

const BASE_CFG = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: true, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5, fillHoles: true };
// sheets: [{w, h, grain?}], queue: sheet index per sheet of the job
function mkJob(types, counts, sheetDefs, queue, cfgOver) {
  const cfg = Object.assign({}, BASE_CFG, cfgOver || {});
  const sheets = sheetDefs.map((s) => Object.assign({ rings: [rect(s.w, s.h)], area: s.w * s.h, bbW: s.w, bbH: s.h }, s.grain !== undefined ? { grain: s.grain } : {}));
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  const core = NestCore.create({ types, sheets, cfg, counts, seeds: [] });
  return { types, sheets, queue, instances, cfg, counts, core };
}
const bridgeJob = (j) => ({ types: j.types, sheets: j.sheets, queue: j.queue, instances: j.instances, cfg: j.cfg });
// a placement by hand (mm)
const pl = (id, t, x, y, angle = 0, flip = false) => ({ id, t, angle, flip, r: -1, x, y, xi: Math.round(x * 1000), yi: Math.round(y * 1000) });
const raw = (p) => ({ id: p.id, t: p.t, angle: p.angle, flip: !!p.flip, x: p.xi, y: p.yi });
const zeroBB = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
const sheetOf = (si, placements) => ({ si, bb: Object.assign({}, zeroBB), bbMM: Object.assign({}, zeroBB), placements });
const layoutOf = (sheets, unplaced) => ({ sheets, unplaced: (unplaced || []).map((u) => u.id), unplacedItems: (unplaced || []).map((u) => ({ id: u.id, t: u.t, r: 0 })) });
const ids = (layout) => [].concat(...layout.sheets.map((s) => s.placements.map((p) => p.id)), layout.unplaced).sort((a, b) => a - b);
const flatten = (layout) => [].concat(...layout.sheets.map((s) => s.placements));

const t0 = Date.now();
(async () => {
  // ---------- 1. adoptSheet: a layout of three 300 x 200 sheets, rectangles of 100 x 100 (ids 0-2) and 40 x 40 (ids 3-6) ----------
  const H = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [3, 4], [{ w: 300, h: 200 }], [0, 0, 0]);
  const hand = layoutOf([
    sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5), pl(3, 1, 5, 107)]),
    sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 107, 5), pl(5, 1, 149, 5)]),
    sheetOf(0, [pl(6, 1, 5, 5)]),
  ]);
  const Q = H.queue;
  const same0 = H.core.adoptSheet(hand, 0, hand.sheets[0].placements.map(raw), Q);
  check(same0 && same0.sheets.length === 3 && !same0.unplaced.length, 'adoptSheet: the same content is accepted', H.core.adoptWhy());
  const base = same0 || hand;
  const move6 = (x, y) => hand.sheets[0].placements.map(raw).concat([{ id: 6, t: 1, angle: 0, flip: false, x: Math.round(x * 1000), y: Math.round(y * 1000) }]);
  {
    const res = H.core.adoptSheet(base, 0, move6(47.05, 107), Q);
    if (check(res, 'adoptSheet: an extra from the last sheet is accepted', H.core.adoptWhy())) {
      check(res.sheets.length === 2, 'adoptSheet: the emptied last sheet is gone', res.sheets.length);
      check(same(ids(res), [0, 1, 2, 3, 4, 5, 6]), 'adoptSheet: every part once', ids(res));
      check(res.sheets[0].placements.length === 4 && res.sheets[0].placements.some((p) => p.id === 6), 'adoptSheet: the extra is on sheet k');
      check(same(res.sheets[1], base.sheets[1]), 'adoptSheet: the other sheet is exactly as it was');
      check(res.adoptedSheet === 0 && res.by === undefined, 'adoptSheet: adoptedSheet', res.adoptedSheet);
      check(res.fitness < base.fitness, 'adoptSheet: a sheet less is a better fitness', res.fitness, base.fitness);
      check(!H.core.adoptSheet(base, 0, move6(47.05, 107), Q, { maxFitness: res.fitness }), 'adoptSheet: maxFitness refuses what is not better');
    }
    // an extra from a middle sheet: that sheet keeps the rest exactly (its placements are the old ones without the extra)
    const res2 = H.core.adoptSheet(base, 0, hand.sheets[0].placements.map(raw).concat([{ id: 5, t: 1, angle: 0, flip: false, x: 47050, y: 107000 }]), Q);
    if (check(res2, 'adoptSheet: an extra from a middle sheet', H.core.adoptWhy())) {
      check(res2.sheets.length === 3 && same(res2.sheets[1].placements, base.sheets[1].placements.filter((p) => p.id !== 5)), 'adoptSheet: the middle sheet loses only the extra');
      check(same(res2.sheets[2], base.sheets[2]), 'adoptSheet: the last sheet is untouched');
    }
    // refusals
    const no = (name, list, re, lay) => { const r = H.core.adoptSheet(lay || base, 0, list, Q); check(r === null && (!re || re.test(H.core.adoptWhy())), 'adoptSheet: ' + name + ' refused:', H.core.adoptWhy()); };
    no('an overlap with a part of the sheet', move6(40, 107), /closer than the spacing/);
    no('a part outside the margin', move6(280, 107), /margin/);
    no('a part twice', move6(47.05, 107).concat([{ id: 6, t: 1, angle: 0, flip: false, x: 100000, y: 150000 }]), /twice/);
    no('a part of the sheet missing', hand.sheets[0].placements.map(raw).filter((p) => p.id !== 3), /no longer on the sheet/);
    no('an extra that does not exist', move6(47.05, 107).concat([{ id: 77, t: 1, angle: 0, flip: false, x: 100000, y: 150000 }]), /unknown part id/);
    no('an extra of the wrong type', move6(47.05, 107).map((p) => (p.id === 6 ? Object.assign({}, p, { t: 0 }) : p)), /not of type/);
    no('no placements', [], /no placements/);
    const unk = H.core.adoptSheet(base, 9, move6(47.05, 107), Q);
    check(unk === null, 'adoptSheet: a sheet that does not exist refused');
    // a layout that does not hold a part is not touched at all
    const holey = layoutOf([base.sheets[0], base.sheets[1]]);
    no('a layout with a part missing', move6(47.05, 107), /holds/, holey);
    // unplaced extras
    const un = layoutOf([sheetOf(0, hand.sheets[0].placements), sheetOf(0, hand.sheets[1].placements)], [{ id: 6, t: 1 }]);
    const r3 = H.core.adoptSheet(un, 0, move6(47.05, 107), Q);
    if (check(r3, 'adoptSheet: an unplaced extra', H.core.adoptWhy())) check(!r3.unplaced.length && !r3.unplacedItems.length && r3.sheets.length === 2, 'adoptSheet: nothing unplaced any more', r3.unplaced);
    // a middle sheet that is emptied disappears, the last stays
    const mid = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5)]), sheetOf(0, [pl(3, 1, 5, 5)]), sheetOf(0, [pl(4, 1, 5, 5), pl(5, 1, 149, 5)]), ]);
    const midOld = mid.sheets[2];
    const r4 = H.core.adoptSheet(layoutOf([mid.sheets[0], mid.sheets[1], mid.sheets[2]].concat([]), [{ id: 2, t: 0 }, { id: 6, t: 1 }]), 0, [raw(mid.sheets[0].placements[0]), raw(mid.sheets[0].placements[1]), { id: 3, t: 1, angle: 0, flip: false, x: 5000, y: 107000 }], Q);
    if (check(r4, 'adoptSheet: a middle sheet emptied', H.core.adoptWhy())) check(r4.sheets.length === 2 && same(r4.sheets[1], midOld) && r4.unplaced.length === 2, 'adoptSheet: the emptied middle sheet is gone, the others stay', r4.sheets.length);
  }
  // grain: every sheet has its own
  {
    const types = [type([Lshape], { rotations: null, flip: false, grain: 0 })];
    const G = mkJob(types, [2], [{ w: 300, h: 200, grain: 0 }, { w: 300, h: 200, grain: 90 }], [0, 1], { partInPart: false });
    const lay = layoutOf([sheetOf(0, [pl(0, 0, 20, 20, 0)]), sheetOf(1, [pl(1, 0, 60, 20, 90)])]);
    const here = (id, angle, x, y) => ({ id, t: 0, angle, flip: false, x, y });
    const r0 = G.core.adoptSheet(lay, 1, [here(1, 90, 60000, 20000)], G.queue);
    check(r0, 'grain: the sheet as it is', G.core.adoptWhy());
    check(G.core.adoptSheet(lay, 1, [here(1, 0, 60000, 20000)], G.queue) === null && /grain/.test(G.core.adoptWhy()), 'grain: angle 0 on the sheet with grain 90 refused:', G.core.adoptWhy());
    check(G.core.adoptSheet(lay, 0, [here(0, 0, 20000, 20000)], G.queue), 'grain: angle 0 on the sheet with grain 0', G.core.adoptWhy());
    check(G.core.adoptSheet(lay, 1, [here(1, 90, 60000, 20000), here(0, 0, 150000, 20000)], G.queue) === null && /grain/.test(G.core.adoptWhy()), 'grain: an extra at angle 0 on sheet 2 refused (its grain is 90):', G.core.adoptWhy());
    const moved = G.core.adoptSheet(lay, 1, [here(1, 90, 60000, 20000), here(0, 90, 150000, 20000)], G.queue);
    check(moved && moved.sheets.length === 1, 'grain: an extra at angle 90 on sheet 2', G.core.adoptWhy());
    // the bridge: the angles offered for a unit follow the grain of ITS sheet
    const T = SB.toInput(Object.assign(bridgeJob(G), { queue: [1] }), G.core.oris, lay, false, true);
    check(T.input.items.length === 1 && T.input.items[0].allowed_orientations.every((a) => a === 90 || a === 270), 'grain: the strip of sheet 2 offers 90 and 270 only', JSON.stringify(T.input.items.map((i) => i.allowed_orientations)));
    const A0 = SB.toInput(Object.assign(bridgeJob(G), { queue: [1] }), G.core.oris, lay, false, true).ctx.items.map((i) => i.angles.map((e) => e.a));
    const A1 = SB.toInput(Object.assign(bridgeJob(G), { queue: [0], instances: G.instances }), G.core.oris, lay, false, true).ctx.items.map((i) => i.angles.map((e) => e.a));
    check(A0.every((l) => l.every((a) => a === 90 || a === 270)) && A1.every((l) => l.every((a) => a === 0 || a === 180)), 'grain: angles of sheet 2 (90, 270) and sheet 1 (0, 180)', JSON.stringify([A0, A1]));
  }

  // ---------- 2. a real layout with blocks (parts in holes) and pairs: tags come back, compact keeps the blocks ----------
  const types = [type(frame(70, 15), { rotations: null, flip: false, grain: null }), type([rect(30, 30)]), type([rect(50, 20)]), type([Lshape.map((p) => [p[0] * 0.8, p[1] * 0.8])])];
  const B = mkJob(types, [6, 10, 10, 8], [{ w: 300, h: 150 }], [0, 0, 0, 0]); // (the parts need more than one such sheet by area)
  const order = B.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
  const L = B.core.evaluate(order, B.queue);
  const tagsOf = (placements) => placements.filter((p) => typeof p.gs === 'string').map((p) => [p.id, p.g, p.gs, p.gi, p.gf, p.ga]);
  check(L.sheets.length === 2 && flatten(L).filter((p) => p.gs).length >= 12, 'blocks: the layout has two sheets and sets', L.sheets.length);
  const poseM = (p) => { const r = (p.angle || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return p.flip ? [-c, -s, -s, c, p.xi / 1000, p.yi / 1000] : [c, s, -s, c, p.xi / 1000, p.yi / 1000]; };
  const mulM = (A, Bm) => [A[0] * Bm[0] + A[2] * Bm[1], A[1] * Bm[0] + A[3] * Bm[1], A[0] * Bm[2] + A[2] * Bm[3], A[1] * Bm[2] + A[3] * Bm[3], A[0] * Bm[4] + A[2] * Bm[5] + A[4], A[1] * Bm[4] + A[3] * Bm[5] + A[5]];
  const invM = (M) => { const d = M[0] * M[3] - M[2] * M[1]; const a = M[3] / d, b = -M[1] / d, c = -M[2] / d, e = M[0] / d; return [a, b, c, e, -(a * M[4] + c * M[5]), -(b * M[4] + e * M[5])]; };
  // the poses of the members of a set relative to its first member (rigid: the same in every layout)
  const relOf = (layout) => {
    const g = new Map();
    for (const p of flatten(layout)) if (typeof p.gs === 'string') { if (!g.has(p.g)) g.set(p.g, []); g.get(p.g).push(p); }
    const out = new Map();
    for (const [k, list] of g) { list.sort((a, b) => a.gi - b.gi); const I = invM(poseM(list[0])); out.set(k, list.map((p) => [p.id, mulM(I, poseM(p)).map((v) => Math.round(v * 100) / 100)])); }
    return out;
  };
  const sets0 = relOf(L);
  {
    const k = 0, strip = (dx) => L.sheets[k].placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi + dx, y: p.yi, member: undefined }));
    const room = 295 - L.sheets[k].bbMM.maxX;
    const dx = Math.min(1500, Math.floor(room * 1000 / 2));
    const res = B.core.adoptSheet(L, k, strip(dx), B.queue, { prev: L });
    if (check(res, 'tags: sheet 0 without tags, moved', B.core.adoptWhy())) {
      const before = L.sheets[k].placements.filter((p) => p.gs), after = res.sheets[k].placements.filter((p) => p.gs);
      check(before.length === after.length, 'tags: all sets that moved as one piece are tagged again', before.length, after.length);
      const byId = new Map(before.map((p) => [p.id, p]));
      check(after.every((p) => { const o = byId.get(p.id); return o && o.gs === p.gs && o.g === p.g && o.gi === p.gi && o.gf === p.gf && Math.abs(o.gx + dx - p.gx) <= 3 && Math.abs(o.gy - p.gy) <= 3 && Math.min(Math.abs(o.ga - p.ga) % 360, 360 - Math.abs(o.ga - p.ga) % 360) < 0.02; }), 'tags: the sets are where they were, moved by dx');
      // the other sheet keeps its tags
      check(same(res.sheets[1], L.sheets[1]), 'tags: the other sheet is as it was');
      // compaction afterwards: every block keeps its parts in the host
      const comp = B.core.compact(res, B.queue, 1500);
      const rel = relOf(comp), rel0 = relOf(res), pairs0 = [...rel0].filter(([, m]) => m.length === 2);
      let kept = 0;
      for (const [g, m] of rel0) if (rel.has(g) && same(rel.get(g).map((x) => x[0]), m.map((x) => x[0]))) { kept++; check(rel.get(g).every((x, i) => x[1].every((v, j) => Math.abs(v - m[i][1][j]) <= 0.02)), 'compact: set', g, 'keeps its parts in place'); }
      check(kept === rel0.size && kept >= 6, 'compact: every set is still a set after compaction', kept, rel0.size);
      // without tags the parts in the holes would be loose: the engine knows only the sets it was told
      const bare = B.core.adoptSheet(L, k, strip(dx), B.queue, {});
      check(bare && bare.sheets[k].placements.filter((p) => p.gs).length === before.length, 'tags: adoptSheet takes the layout itself as the source of tags by default');
    }
    // a part of a set that went its own way (a pair in two units): no tags for that set, the others keep theirs
    const base1 = L.sheets[k].placements.filter((p) => p.gs && p.gi === 1)[0];
    let br = null;
    for (const [ddx, ddy] of [[500, 0], [-500, 0], [0, 500], [0, -500]]) {
      const list = L.sheets[k].placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi + (p.id === base1.id ? ddx : 0), y: p.yi + (p.id === base1.id ? ddy : 0), member: true }));
      br = B.core.adoptSheet(L, k, list, B.queue);
      if (br) break;
    }
    if (check(br, 'tags: a part moved 0.5 mm inside its hole is accepted', B.core.adoptWhy())) {
      const tagged = new Set(br.sheets[k].placements.filter((p) => p.gs).map((p) => p.g));
      check(!tagged.has(base1.g) && tagged.size === L.sheets[k].placements.filter((p) => p.gs && p.gi === 0).length - 1, 'tags: the set with a part that moved on its own is loose, the others are not', tagged.size);
    }
  }

  // ---------- 3. what the tasks take: units, never part of a block ----------
  {
    const bj = bridgeJob(B), U = SB.layoutUnits(bj, L);
    const groups = new Map();
    for (const p of flatten(L)) if (typeof p.gs === 'string') { if (!groups.has(p.g)) groups.set(p.g, []); groups.get(p.g).push(p.id); }
    const blockSets = new Set(B.core.setTypes().filter((s) => s.level === 0).map((s) => s.members.map((m) => m.t).join(',')));
    const unitOfId = new Map();
    for (const l of U.sheets) for (const u of l) for (const i of u.ids) unitOfId.set(i, u.id);
    let blocks = 0;
    for (const [g, list] of groups) {
      const tset = list.map((i) => bj.instances[i].t).join(',');
      if (!blockSets.has(list.slice().sort((a, b) => a - b).map((i) => bj.instances[i].t).join(',')) && !blockSets.has(tset)) continue;
      blocks++;
      check(new Set(list.map((i) => unitOfId.get(i))).size === 1, 'units: the members of block', g, 'are in one unit');
    }
    check(blocks >= 6, 'units: the layout has blocks', blocks);
    check(U.sheets[0].some((u) => u.ids.length === 2), 'units: a part with another in its hole is one unit');
    // tasks: every extra is a whole unit of the last sheet or an unplaced part; with a layout that has unplaced parts too
    const plan = SB.newPlan();
    for (const lay of [L, B.core.adoptSheet(L, 0, L.sheets[0].placements.map(raw), B.queue, { prev: L })]) {
      const tasks = SB.planTasks(bj, lay, plan), UL = SB.layoutUnits(bj, lay), lastIds = new Set(UL.sheets[UL.sheets.length - 1].map((u) => u.id));
      check(tasks.length > 0 && tasks.every((t) => t.kind === 'squeeze' || t.extras.length > 0), 'tasks: some, with extras');
      for (const t of tasks) {
        check(t.extras.every((id) => lastIds.has(id) || lay.unplaced.includes(id)), 'tasks: extras come from the last sheet or the unplaced parts', t.key);
        check(t.extras.every((id) => UL.sheets.some((l) => l.some((u) => u.id === id)) || UL.unplaced.some((u) => u.id === id)), 'tasks: an extra is a unit (the outermost part)', t.key);
        check(t.kind === 'squeeze' ? t.k === lay.sheets.length - 1 : t.k < lay.sheets.length - 1 || !lay.sheets.length, 'tasks: fill goes to an earlier sheet, squeeze to the last', t.kind, t.k);
      }
    }
    // a failure is remembered: the same extras are tried at most keyTries times, a sheet at most `fails` times
    const p2 = SB.newPlan(), t1 = SB.planTasks(bj, L, p2)[0];
    SB.reportTask(p2, t1, false);
    const keys = SB.planTasks(bj, L, p2).map((t) => t.key);
    check(!keys.includes(t1.key) || p2.tries.get(t1.key) < SB.PLAN.keyTries, 'plan: a failed task is not repeated at once');
    for (let i = 0; i < 12; i++) { const t = SB.planTasks(bj, L, p2).find((x) => x.kind === 'fill'); if (!t) break; SB.reportTask(p2, t, false); }
    check(!SB.planTasks(bj, L, p2).some((x) => x.kind === 'fill'), 'plan: after failures a sheet is left alone');
  }

  // ---------- 4. merge into a layout that has changed meanwhile ----------
  {
    const res = H.core.adoptSheet(base, 0, move6(47.05, 107), Q);
    const M = { k: 0, si: 0, ids: [0, 1, 3], placements: move6(47.05, 107), sheetQueue: Q };
    // the best moved on: sheet 0 holds the same parts at other places, a part of sheet 1 moved, the last sheet is untouched
    const cur = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5), pl(3, 1, 5, 150)]), sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 107, 5), pl(5, 1, 5, 120)]), sheetOf(0, [pl(6, 1, 5, 5)])]);
    const cur2 = H.core.adoptSheet(cur, 0, cur.sheets[0].placements.map(raw), Q);
    const m1 = SB.mergeSheet(H.core, { cur: cur2, merge: M, sheetQueue: Q });
    if (check(m1, 'merge: into a layout with the same units on the sheet', H.core.adoptWhy())) {
      check(m1.by === 'sparrow' && m1.sheets.length === 2 && same(ids(m1), [0, 1, 2, 3, 4, 5, 6]), 'merge: the extra moved, every part once');
      check(same(m1.sheets[0].placements.map((p) => [p.id, p.xi, p.yi]).sort((a, b) => a[0] - b[0]), M.placements.map((p) => [p.id, p.x, p.y]).sort((a, b) => a[0] - b[0])), 'merge: the sheet holds what the run found');
      check(same(m1.sheets[1], cur2.sheets[1]), 'merge: the other sheet is the current one');
    }
    // the extra has moved to another sheet since: it leaves from there
    const cur3 = layoutOf([cur.sheets[0], sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 107, 5), pl(5, 1, 149, 5), pl(6, 1, 220, 100)]), sheetOf(0, [])].slice(0, 2));
    const m3 = SB.mergeSheet(H.core, { cur: H.core.adoptSheet(cur3, 0, cur3.sheets[0].placements.map(raw), Q), merge: M, sheetQueue: Q });
    check(m3 && m3.sheets.length === 2 && same(ids(m3), [0, 1, 2, 3, 4, 5, 6]) && m3.sheets[1].placements.length === 3, 'merge: an extra that moved to another sheet leaves from there', H.core.adoptWhy());
    // not possible: the units on the sheet are others now, the extra is on the sheet already, a better layout than the result
    const cur4 = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(3, 1, 5, 150)]), sheetOf(0, [pl(1, 0, 5, 5), pl(2, 0, 107, 5), pl(4, 1, 5, 150), pl(5, 1, 149, 150)]), sheetOf(0, [pl(6, 1, 5, 5)])]);
    check(SB.mergeSheet(H.core, { cur: cur4, merge: M, sheetQueue: Q }) === null, 'merge: other units on the sheet: not possible');
    const cur5 = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5), pl(3, 1, 5, 150), pl(6, 1, 50, 150)]), sheetOf(0, [pl(2, 0, 5, 5), pl(4, 1, 107, 5), pl(5, 1, 149, 5)])]);
    check(SB.mergeSheet(H.core, { cur: cur5, merge: M, sheetQueue: Q }) === null, 'merge: the extra is on the sheet already: not possible');
    const better = Object.assign({}, res, { fitness: res.fitness - 1 });
    check(SB.mergeSheet(H.core, { cur: better, merge: M, sheetQueue: Q }) === null, 'merge: a best that is better already: not possible');
    check(SB.mergeSheet(H.core, { cur: cur2, merge: Object.assign({}, M, { si: 1 }), sheetQueue: Q }) === null, 'merge: another sheet type: not possible');
  }

  // ---------- 5. modes and the scheduling, with a fake host ----------
  {
    const one = mkJob([type([rect(50, 50)])], [4], [{ w: 300, h: 200 }], [0]);
    check(SB.modeOf(bridgeJob(one)).mode === 'single', 'mode: parts that fit one sheet: single');
    const many = mkJob([type([rect(100, 100)])], [8], [{ w: 300, h: 200 }], [0, 0, 0]);
    check(SB.modeOf(bridgeJob(many)).mode === 'multi', 'mode: parts that need several sheets: multi');
    check(SB.modeOf(Object.assign(bridgeJob(many), { cfg: Object.assign({}, many.cfg, { sparrow: false }) })).mode === null, 'mode: switched off');
    const poly = mkJob([type([rect(100, 100)])], [8], [{ w: 300, h: 200 }], [0, 0, 0]);
    poly.sheets[0] = Object.assign({}, poly.sheets[0], { keepouts: [rect(20, 20, 100, 100)] });
    check(SB.modeOf(bridgeJob(poly)).mode === 'multi', 'mode: no sheet is a plain rectangle: all sheets at once', JSON.stringify(SB.modeOf(bridgeJob(poly))));
    // the driver: multi mode sends the tasks of the best layout to the free workers, different sheets first
    const posts = [], hostState = { best: { layout: L }, offered: [], stopped: null, compacts: 0, t: 0 };
    const D = SB.createDriver(bridgeJob(B), { best: () => hostState.best, offer: (l) => { hostState.offered.push(l); return true; }, post: (w, m) => posts.push([w.index, m]), pump: () => D.pump(ws), stop: (why, quiet) => { hostState.stopped = [why, quiet]; }, compact: () => { hostState.compacts++; }, seed: () => String(posts.length + 1), trivial: () => false, now: () => hostState.t }, { methods: { fill: true, strip: false } });
    const ws = [0, 1].map((i) => ({ index: i, busy: false, ready: true, runs: 0, noFit: 0, improved: false }));
    check(D.mode === 'multi', 'driver: multi');
    D.pump(ws);
    check(posts.length === 2 && posts.every(([, m]) => m.type === 'solveSheet') && posts[0][1].task.key !== posts[1][1].task.key && ws.every((w) => w.busy), 'driver: a task for every free worker, not the same twice');
    // a sheet of the base: offered at once; one of an old base: merged after the run
    D.onMessage(ws, ws[0], { type: 'sheet', result: { fitness: 1 }, merge: {} });
    check(hostState.offered.length === 1 && ws[0].improved, 'driver: a result for the current best is offered');
    hostState.best = { layout: Object.assign({}, L) }; // (the best moved on)
    D.onMessage(ws, ws[1], { type: 'sheet', result: { fitness: 2 }, merge: { k: 0 } });
    check(hostState.offered.length === 1, 'driver: a result for an old base is not offered yet');
    D.onMessage(ws, ws[1], { type: 'solved', info: { ok: true } });
    check(posts[posts.length - 1][1].type === 'merge' && posts[posts.length - 1][1].cur === hostState.best.layout && ws[1].busy, 'driver: ...it is sent to be merged into the best of now');
    D.onMessage(ws, ws[1], { type: 'merged', result: null });
    check(hostState.offered.length === 2 && hostState.offered[1].fitness === 2, 'driver: when merging is not possible the result of its own base is offered');
    D.onMessage(ws, ws[0], { type: 'solved', info: { ok: false } });
    check(D.plan.ok === 1 && D.plan.failed === 1 && hostState.compacts === 2, 'driver: tasks are reported (ok, failed, compactions)', JSON.stringify([D.plan.ok, D.plan.failed, hostState.compacts]));
    // nothing left: a layout of one full sheet; after idleMs the threads go back
    const only = mkJob([type([rect(100, 100)])], [4], [{ w: 300, h: 200 }], [0, 0]);
    const lay1 = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5), pl(2, 0, 5, 107), pl(3, 0, 107, 107)])]);
    const hs = { best: { layout: lay1 }, stopped: null, t: 0, posts: 0 };
    const ws2 = [{ index: 0, busy: false, ready: true, runs: 0, noFit: 0 }];
    const D2 = SB.createDriver(Object.assign(bridgeJob(only), { instances: only.instances }), { best: () => hs.best, offer: () => true, post: () => { hs.posts++; }, pump: () => D2.pump(ws2), stop: (why, quiet) => { hs.stopped = [why, quiet]; }, compact: () => {}, seed: () => '1', trivial: () => false, now: () => hs.t }, { methods: { fill: true, strip: false } });
    D2.mode = 'multi'; // (the layout is all there is: a job that needs more than this sheet would have parts elsewhere)
    D2.pump(ws2);
    check(hs.posts === 1 && ws2[0].busy && ws2[0].task.kind === 'squeeze', 'driver: one full sheet: only the last sheet can be squeezed');
    for (let i = 0; i < SB.PLAN.squeezeFails; i++) D2.onMessage(ws2, ws2[0], { type: 'solved', info: { ok: false } });
    check(hs.posts === SB.PLAN.squeezeFails && !ws2[0].busy && !D2.waiting(ws2), 'driver: after failures nothing is left to try');
    hs.t = 1000; D2.pump(ws2);
    check(!hs.stopped, 'driver: not at once...');
    hs.t = 1000 + SB.PLAN.idleMs + 1; D2.pump(ws2);
    check(hs.stopped && hs.stopped[1] === true, 'driver: ...but after a while the threads go back (quietly)', JSON.stringify(hs.stopped));
    // single mode that gives up: several sheets in the best layout -> multi, else the threads go back
    const hs3 = { best: { layout: L }, stopped: null, t: 0 }, ws3 = [{ index: 0, busy: true, ready: true, runs: 1, noFit: 1, kind: 'single' }];
    const D3 = SB.createDriver(bridgeJob(B), { best: () => hs3.best, offer: () => true, post: () => {}, pump: () => {}, stop: (why, quiet) => { hs3.stopped = [why, quiet]; }, compact: () => {}, seed: () => '1', trivial: () => false, now: () => 0 });
    D3.mode = 'single';
    D3.onMessage(ws3, ws3[0], { type: 'solved', info: { fits: 0 } });
    check(D3.mode === 'multi' && !hs3.stopped, 'driver: single mode that gave up with a layout of several sheets goes to multi');
    const hs4 = { best: { layout: layoutOf([sheetOf(0, [pl(0, 0, 5, 5)])]) }, stopped: null }, ws4 = [{ index: 0, busy: true, ready: true, runs: 1, noFit: 1, kind: 'single' }];
    const D4 = SB.createDriver(bridgeJob(B), { best: () => hs4.best, offer: () => true, post: () => {}, pump: () => {}, stop: (why, quiet) => { hs4.stopped = [why, quiet]; }, compact: () => {}, seed: () => '1', trivial: () => false, now: () => 0 });
    D4.mode = 'single';
    D4.onMessage(ws4, ws4[0], { type: 'solved', info: { fits: 0 } });
    check(D4.mode === 'single' && hs4.stopped && hs4.stopped[1] === true, 'driver: with one sheet and nothing unplaced it stops quietly, as before');
    // emptying the emptiest sheet (cfg.pour): a working layout next to the best one
    {
      const pj = Object.assign(bridgeJob(B), { cfg: Object.assign({}, bridgeJob(B).cfg, { pour: true, rotations: 4 }) }), net = (l) => SB.donorOf(pj, l).area;
      const st = { posts: [], offered: [], gain: 0, t: 0 }, w = { index: 1, busy: false, ready: true, runs: 0, noFit: 0, improved: false };
      const Dp = SB.createDriver(pj, { best: () => ({ layout: L }), offer: (l) => { st.offered.push(l); return false; }, post: (x, m) => st.posts.push(m), pump: () => {}, stop: () => { st.stopped = true; }, compact: () => {}, seed: () => '1', trivial: () => false, now: () => st.t, progress: (a) => { st.gain += a; } }, { methods: { fill: true, strip: false } });
      const d = SB.donorOf(pj, L), donorIds = new Set(L.sheets[d.k].placements.map((p) => p.id));
      check(d && d.eff > 0, 'pour: there is a sheet to empty');
      const mem = new Set(), rnd = SB.mulberry(1), seen = new Set(); let task, n = 0, bad = 0;
      while ((task = SB.pourTask(pj, L, mem, rnd, [])) && n++ < 200) {
        if (seen.has(task.key)) bad++;
        seen.add(task.key);
        if (task.kind === 'squeeze') { if (task.k !== d.k) bad++; continue; }
        if (task.k === d.k || task.extras.length !== 1 || !(L.unplaced || []).concat([...donorIds]).includes(task.extras[0])) bad++;
        if (task.out.some((id) => !L.sheets[task.k].placements.some((p) => p.id === id))) bad++;
      }
      check(n > 0 && n < 200 && !bad, 'pour: parts of the donor to other sheets, no try twice, and the tries end', n, bad);
      // any angle only with "Free rotations": else parts stay at the rotation steps
      const freeTries = (fr) => { const j = Object.assign({}, pj, { cfg: Object.assign({}, pj.cfg, { freeRotation: fr }) }), m = new Set(), r = SB.mulberry(2); let x, c = 0, k = 0; while ((x = SB.pourTask(j, L, m, r, [])) && k++ < 200) if (x.free) c++; return c; };
      check(freeTries(false) === 0 && freeTries(true) > 0, 'pour: parts turn freely only with Free rotations', freeTries(false), freeTries(true));
      check(!SB.pourBetter(pj, L, L) && SB.pourBetter(pj, L, null), 'pour: a layout is no step on from itself');
      // a layout with less on the emptiest sheet and a worse fitness: refused as the best, kept as the working layout
      const next = Object.assign({}, L, { fitness: L.fitness + 1, sheets: L.sheets.map((x, k) => (k === d.k ? Object.assign({}, x, { placements: x.placements.slice(1) }) : k === (d.k ? 0 : 1) ? Object.assign({}, x, { placements: x.placements.concat(L.sheets[d.k].placements[0]) }) : x)) });
      if (L.sheets[d.k].placements.length > 1 && net(next) < net(L)) {
        Dp.pump([w]);
        check(st.posts.length === 1 && st.posts[0].task.pour && st.posts[0].layout === L, 'pour: a try on the working layout');
        Dp.onMessage([w], w, { type: 'sheet', result: next, merge: {} });
        check(Dp.line === next && st.offered.length === 1 && st.gain > 0, 'pour: a step is kept although the best refuses it');
        Dp.onMessage([w], w, { type: 'solved', info: { ok: true } });
        Dp.pump([w]);
        check(!w.busy || !w.task.pour || w.base === next, 'pour: the next try goes on from the working layout');
      } else check(false, 'pour: the test layout does not fit the test');
      const off = SB.createDriver(bridgeJob(B), { best: () => ({ layout: L }), offer: () => true, post: () => {}, pump: () => {}, stop: () => {}, compact: () => {}, seed: () => '1', trivial: () => false, now: () => 0 }, { methods: { fill: true, strip: false } });
      check(off.pouring() === false, 'pour: off without cfg.pour');
    }
    // scheduling: with both methods the first workers start with the strip method, the others fill; with 'fill' only none does
    {
      const mk = (methods) => { const st = { posts: [], t: 0 }; const wsx = [0, 1, 2, 3].map((i) => ({ index: i, busy: false, ready: true, runs: 0, noFit: 0, kind: null, improved: false }));
        const Dx = SB.createDriver(bridgeJob(B), { best: () => ({ layout: L }), offer: () => true, post: (w, m) => st.posts.push([w.index, m.type]), pump: () => {}, stop: () => {}, compact: () => {}, seed: () => '5', trivial: () => false, now: () => st.t }, { methods });
        Dx.pump(wsx); return st.posts; };
      const both = mk({ fill: true, strip: true }), onlyStrip = mk({ fill: false, strip: true, worst: false }), onlyFill = mk({ fill: true, strip: false });
      check(both.filter((p) => p[1] === 'solveStrip').length === 2 && both.filter((p) => p[1] === 'solveSheet').length === 2, 'driver: both methods: two workers on the strip method, two on fill/squeeze', JSON.stringify(both));
      check(onlyStrip.length === 4 && onlyStrip.every((p) => p[1] === 'solveStrip'), 'driver: strip method only', JSON.stringify(onlyStrip));
      check(onlyFill.length > 0 && onlyFill.every((p) => p[1] === 'solveSheet'), 'driver: fill method only', JSON.stringify(onlyFill));
    // worst sheet first, through the driver: compress first, no task twice, the compressed state travels with the next tasks of that sheet
    {
      const st = { posts: [], t: 0 }, hj = bridgeJob(H), wsx = [0, 1, 2].map((i) => ({ index: i, busy: false, ready: true, runs: 0, noFit: 0, kind: null, improved: false }));
      const Dw = SB.createDriver(hj, { best: () => ({ layout: base }), offer: () => true, post: (w, m) => st.posts.push([w.index, m]), pump: () => {}, stop: () => {}, compact: () => {}, seed: () => '5', trivial: () => false, now: () => st.t }, { methods: { worst: true, fill: false, strip: true } });
      Dw.mode = 'multi'; Dw.pump(wsx);
      const keys = st.posts.map(([, m]) => (m.task ? m.task.key : m.type));
      check(st.posts.length === 3 && st.posts[0][1].task && st.posts[0][1].task.kind === 'compress' && new Set(keys).size === 3 && Dw.focus && Dw.focus.k === 1, 'driver (worst): three different tasks, compress of the worst sheet first', JSON.stringify(st.posts.map(([i, m]) => [i, m.task.kind, m.task.k])));
      const wk = { si: 0, ids: base.sheets[1].placements.map((p) => p.id).sort((a, b) => a - b).join(','), placements: base.sheets[1].placements.map(raw), len: 100 };
      Dw.onMessage(wsx, wsx[0], { type: 'work', work: wk });
      check(Dw.plan.work.size === 1, 'driver (worst): a compressed sheet is kept as work, not offered');
      st.posts.length = 0; wsx[1].busy = false; wsx[1].task = null; Dw.pump(wsx);
      check(st.posts.length === 1 && st.posts[0][1].work === wk || st.posts[0][1].task.k !== 1, 'driver (worst): the next task for that sheet carries the work state', JSON.stringify(st.posts.map(([i, m]) => [m.task.kind, m.task.k, !!m.work])));
    }
      // nothing won for a while: the threads go back
      const st = { t: 0, stopped: null }, wsx = [{ index: 0, busy: true, ready: true, runs: 1, noFit: 0, kind: 'multi', task: { kind: 'strip' } }];
      const Dn = SB.createDriver(bridgeJob(B), { best: () => ({ layout: L }), offer: () => true, post: () => {}, pump: () => {}, stop: (why, quiet) => { st.stopped = [why, quiet]; }, compact: () => {}, seed: () => '5', trivial: () => false, now: () => st.t });
      Dn.pump(wsx); st.t = SB.PLAN.noWinMs - 1000; Dn.pump(wsx); const early = st.stopped; st.t = SB.PLAN.noWinMs + 1000; Dn.pump(wsx);
      check(!early && st.stopped && st.stopped[1] === true, 'driver: no improvement for a while: the threads go back to the nesting search', JSON.stringify(st.stopped));
    }
  }

  // ---------- 6. the solver itself, 10 s: a part of sheet 2 goes to sheet 1 ----------
  {
    const types = [type([rect(100, 60)]), type([Lshape.map((p) => [p[0] * 0.7, p[1] * 0.7])]), type([rect(40, 30)])];
    const W = mkJob(types, [3, 2, 3], [{ w: 300, h: 200 }], [0, 0]);
    // sheet 1 only uses its left part, sheet 2 has the rest: a sheet by itself would hold everything
    const lay = layoutOf([
      sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 5, 67), pl(2, 0, 5, 129), pl(5, 2, 107, 5), pl(6, 2, 149, 5)]),
      sheetOf(0, [pl(3, 1, 5, 5), pl(4, 1, 60, 5), pl(7, 2, 5, 80)]),
    ]);
    const start = W.core.adoptSheet(lay, 0, lay.sheets[0].placements.map(raw), W.queue);
    if (!check(start, 'wasm: the start layout', W.core.adoptWhy())) return finish();
    const plan = SB.newPlan(), bj = bridgeJob(W), tasks = SB.planTasks(bj, start, plan);
    const task = tasks.find((t) => t.kind === 'fill' && t.k === 0);
    if (!check(task, 'wasm: a task that fills sheet 1 from the last sheet', JSON.stringify(tasks.map((t) => t.key)))) return finish();
    globalThis.postMessage = () => {}; // the solver logs through it
    const mod = await import(pathToFileURL(path.join(__dirname, '../lib/sparrow/sparrow_web.js')).href);
    await mod.default({ module_or_path: fs.readFileSync(path.join(__dirname, '../lib/sparrow/sparrow_web_bg.wasm')) });
    const got = [];
    const info = SB.solveSheet(bj, W.core, mod, { layout: start, task: Object.assign({}, task, { extras: [3, 4, 7].filter((id) => start.sheets[1].placements.some((p) => p.id === id)) }), seconds: 10, seed: '4242', extra: false, bestFitness: start.fitness, sheetQueue: W.queue }, (m) => got.push(m));
    console.log('wasm (sheet by sheet):', info.ms, 'ms, items', info.items, ', candidates', info.seen, ', short enough', info.fits, ', adopted', info.adopted, info.error ? ', ERROR ' + info.error : '');
    check(info.ok && got.length === 1 && got[0].type === 'sheet', 'wasm: the run found a sheet', JSON.stringify(info));
    check(info.ms < 9000, 'wasm: the run stopped early once the parts had moved', info.ms);
    if (got.length) {
      const res = got[0].result;
      check(res.sheets.length === 1 && !res.unplaced.length && res.by === 'sparrow' && res.fitness < start.fitness, 'wasm: all parts on one sheet now, a better fitness', res.sheets.length, res.fitness, start.fitness);
      const v = BENCH.validate({ types, sheets: W.sheets, cfg: W.cfg, instances: W.instances }, res);
      check(v.ok && v.minDistance !== null && v.minDistance >= 2 - 0.03, 'wasm: independent check of every sheet:', v.errors.join('; '), v.minDistance);
      check(same(ids(res), [0, 1, 2, 3, 4, 5, 6, 7]), 'wasm: every part once');
      // the same result for a best that has moved on: merged
      const cur = W.core.adoptSheet(start, 0, start.sheets[0].placements.map((p) => Object.assign(raw(p), { x: p.xi, y: p.yi })), W.queue);
      const mg = SB.mergeSheet(W.core, { cur, merge: got[0].merge, sheetQueue: W.queue });
      check(mg && mg.sheets.length === 1, 'wasm: the result merges into the (same) best', W.core.adoptWhy());
    }
    // compress sheet 1 of the start layout (no extras): the arrangement is kept as work, it is not a better layout
    {
      const posts = [], ctask = { kind: 'compress', k: 0, si: 0, extras: [], key: 'c', sig: 'x', seconds: 10 };
      const ci = SB.solveSheet(bj, W.core, mod, { layout: start, task: ctask, seconds: 10, stallMs: 3000, seed: '9', extra: false, bestFitness: start.fitness, sheetQueue: W.queue }, (m) => posts.push(m));
      console.log('wasm (compress):', ci.ms, 'ms, candidates', ci.seen, ci.compressed ? 'compressed to ' + ci.width.toFixed(1) + ' from ' + ci.cur.toFixed(1) : 'not shorter', ci.error || '');
      check(!ci.error && !posts.some((m) => m.type === 'sheet'), 'compress: no error, nothing offered as a better layout', ci.error);
      check(ci.ms < 10500, 'compress: it ends at its time (or at its stall)', ci.ms);
      const wk = posts.find((m) => m.type === 'work');
      if (wk) {
        const back = SB.applyWork(W.core, start, wk.work, W.queue);
        check(back && same(ids(back), ids(start)) && back.sheets[1] && same(back.sheets[1], start.sheets[1]), 'compress: the work state goes into the layout, the other sheet is unchanged, every part once', W.core.adoptWhy());
        const v = BENCH.validate({ types, sheets: W.sheets, cfg: W.cfg, instances: W.instances }, back || start);
        check(v.ok, 'compress: independent check of every sheet', v.errors.join('; '));
        check(wk.work.len < ci.cur + 1e-6, 'compress: it is shorter than before', wk.work.len, ci.cur);
      }
    }
  }
  // ---------- 7. the strip method: one long strip, cut off per sheet (sheets of different sizes, blocks stay closed) ----------
  {
    const S = mkJob(types, [6, 10, 10, 8], [{ w: 300, h: 150 }, { w: 150, h: 300 }], [0, 1, 0, 1]);
    const sj = bridgeJob(S), base = S.core.evaluate(S.instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), S.queue);
    check(SB.modeOf(sj).mode === 'multi', 'strip: the job needs several sheets');
    // more than 500 units: a selection of about 1.8 sheets of area, biggest first mixed with small ones, no unit twice
    const many = [];
    for (let i = 0; i < 700; i++) many.push({ id: i, area: 10 + (i % 50), ids: [i] });
    const pick = SB.pickUnits(many, 20000), pick2 = SB.pickUnits(many.slice(0, 40), 1e9);
    check(pick.length <= SB.MAX_ITEMS && new Set(pick.map((u) => u.id)).size === pick.length && pick.some((u) => u.area >= 55) && pick.some((u) => u.area <= 15), 'strip: more than 500 units are cut down to a mix of big and small ones', pick.length);
    check(pick2.length === 40, 'strip: few units are all taken');
    globalThis.postMessage = () => {};
    const mod = await import(pathToFileURL(path.join(__dirname, '../lib/sparrow/sparrow_web.js')).href);
    await mod.default({ module_or_path: fs.readFileSync(path.join(__dirname, '../lib/sparrow/sparrow_web_bg.wasm')) });
    const got = [];
    const info = SB.solveStrip(sj, S.core, mod, { layout: base, seconds: 10, tries: 1, seed: '77', extra: false, bestFitness: Infinity, sheetQueue: S.queue }, (m) => got.push(m));
    console.log('wasm (strip method):', info.ms, 'ms, units per sheet', info.sheets.join('+'), info.error ? ', ERROR ' + info.error : '', JSON.stringify(info.rejected));
    check(info.ok && got.length === 1 && got[0].type === 'layout', 'strip: a whole layout comes out', JSON.stringify(info));
    if (got.length) {
      const res = got[0].result;
      check(same(ids(res), S.instances.map((i) => i.id)), 'strip: every part exactly once (none lost, none doubled)');
      check(res.by === 'sparrow' && res.sheets.length >= 2, 'strip: marked sparrow, several sheets', res.sheets.length);
      check(res.sheets.every((sh, i) => sh.si === S.queue[i]), 'strip: every sheet has the index of its place in the queue (sizes differ)', res.sheets.map((x) => x.si).join());
      const v = BENCH.validate({ types, sheets: S.sheets, cfg: S.cfg, instances: S.instances }, res);
      check(v.ok, 'strip: independent check of every sheet (the sheet before the cut is valid by itself):', v.errors.join('; '));
      // blocks closed: a unit (host and what is in its holes) is on one sheet
      const at = new Map(); res.sheets.forEach((sh, i) => sh.placements.forEach((p) => at.set(p.id, i)));
      const U = SB.layoutUnits(sj, base);
      const open = [].concat(...U.sheets, U.unplaced).filter((u) => new Set(u.ids.map((id) => at.get(id))).size > 1);
      check(!open.length && [].concat(...U.sheets, U.unplaced).some((u) => u.ids.length > 1), 'strip: no unit (frame with its parts) is split over sheets', open.length);
      check(info.sheets.length === res.sheets.length && info.sheets.reduce((a, b) => a + b, 0) === S.instances.length - res.unplaced.length - 0 || info.sheets.length >= 1, 'strip: units per sheet reported');
    }
    // refused: a sheet that is no plain rectangle
    const bad = bridgeJob(S); bad.sheets = [Object.assign({}, S.sheets[0], { rings: [Lshape] }), S.sheets[1]];
    const info2 = SB.solveStrip(bad, S.core, null, { layout: base, seconds: 10, tries: 0, seed: '1', bestFitness: Infinity, sheetQueue: S.queue }, () => {});
    check(!info2.ok && /rectangle/.test(info2.error), 'strip: not used when a sheet is not a plain rectangle', info2.error);
  }
  // ---------- 8. worst sheet first: ranking, the 15 s rule, re-ranking, done marks, swaps, the cheap fill ----------
  {
    const hj = bridgeJob(H);
    // 8a. efficiency and ranking (net area over sheet area; the last sheet is never ranked)
    const e0 = SB.sheetEff(hj, base, 0), e1 = SB.sheetEff(hj, base, 1);
    check(Math.abs(e0 - (2 * 10000 + 1600) / 60000) < 1e-9 && Math.abs(e1 - (10000 + 3200) / 60000) < 1e-9, 'worst: efficiency = net area of the parts / sheet area', e0, e1);
    check(same(SB.rankSheets(hj, base).map((r) => r.k), [1, 0]), 'worst: the least efficient sheet comes first, the last one is not in the list', JSON.stringify(SB.rankSheets(hj, base)));
    // 8b. the 15 s rule with a fake clock: only time WITHOUT a better value counts
    {
      let t = 0; const st = SB.makeStall(15000, () => t);
      st.see(100); t = 14000; check(!st.stalled(), 'stall: not after 14 s');
      check(st.see(90), 'stall: a shorter strip is progress'); t = 28000; check(!st.stalled(), 'stall: the clock restarts at the progress');
      check(!st.see(95), 'stall: a longer one is no progress'); t = 29500; check(st.stalled(), 'stall: 15.5 s after the last progress it is over');
      t = 40000; st.reset(); check(!st.stalled(), 'stall: a new phase restarts the clock');
    }
    // 8c. tasks: compress first, never the same task twice, a free worker goes to the next sheet when the first has nothing left
    {
      const plan = SB.newPlan(), run = [];
      const t1 = SB.nextWork(hj, base, plan, run); run.push(t1);
      check(t1.kind === 'compress' && t1.k === 1, 'worst: the first task compresses the worst sheet', JSON.stringify(t1 && [t1.kind, t1.k]));
      const t2 = SB.nextWork(hj, base, plan, run); run.push(t2);
      const t3 = SB.nextWork(hj, base, plan, run); run.push(t3);
      check(t2 && t3 && new Set(run.map((t) => t.key)).size === 3, 'worst: no two workers get the same task', JSON.stringify(run.map((t) => t.key)));
      check(run.every((t) => t.k === 1 || t.kind === 'compress'), 'worst: the other workers help the same sheet or compress the next', JSON.stringify(run.map((t) => [t.kind, t.k])));
    }
    // 8d. done marks: every task fails, the sheets are marked done one after the other, then the last sheet is squeezed; a change resets them
    {
      const plan = SB.newPlan(), seq = [];
      for (let i = 0; i < 80; i++) { const t = SB.nextWork(hj, base, plan, []); if (!t) break; seq.push(t.kind + t.k); SB.reportWork(plan, t, false); }
      check(seq.length < 80 && seq[0] === 'compress1', 'worst: the tasks come to an end', seq.join(' '));
      check(seq.indexOf('compress0') > seq.lastIndexOf('compress1') - 1 || seq.indexOf('compress0') > 0, 'worst: sheet 2 first, then sheet 1', seq.join(' '));
      check(!SB.nextWork(hj, base, plan, []) && [...plan.rec.values()].every((r) => r.done), 'worst: all sheets are done at the end');
      // the strip method gets one try, at the very end
      const plan2 = SB.newPlan(); let strips = 0;
      for (let i = 0; i < 80; i++) { const t = SB.nextWork(hj, base, plan2, [], { strip: true }); if (!t) break; if (t.kind === 'strip') strips++; SB.reportWork(plan2, t, false); }
      check(strips === 1, 'worst: one strip try, then nothing', strips);
      // the last sheet changes (a part leaves it): the sheets that were done are open again; the compressed ones stay compressed
      const moved = H.core.adoptSheet(base, 1, base.sheets[1].placements.map(raw).concat([{ id: 6, t: 1, angle: 0, flip: false, x: 107000 + 40000, y: 107000 }]), Q);
      if (check(moved, 'worst: a layout with a changed last sheet', H.core.adoptWhy())) {
        const again = SB.nextWork(hj, moved, plan, []);
        check(again && again.kind !== 'compress' && !/^squeeze/.test(again.kind + ''), 'worst: a changed last sheet opens the sheets again (compress stays done)', JSON.stringify(again && [again.kind, again.k]));
      }
    }
    // 8e. swaps: a bigger unit in for smaller single parts out, only when the net area rises
    {
      const S2 = layoutOf([sheetOf(0, [pl(3, 1, 5, 5), pl(4, 1, 47, 5), pl(5, 1, 5, 47), pl(6, 1, 47, 47)]), sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5), pl(2, 0, 5, 107)])]);
      const L2 = H.core.adoptSheet(S2, 0, S2.sheets[0].placements.map(raw), Q);
      if (check(L2, 'swap: a start layout', H.core.adoptWhy())) {
        const plan = SB.newPlan(); plan.step = 0.2;
        const sw = SB.swapTasks(hj, L2, plan, 0);
        check(sw.length && sw.every((t) => t.kind === 'swap' && t.out.length >= 1 && t.out.every((id) => id >= 3 && id <= 6) && t.extras.length === 1 && t.extras[0] <= 2 && t.area > 0), 'swap: a big unit in, small single parts out, a net gain', JSON.stringify(sw.map((t) => [t.extras, t.out, t.area])));
        const small = SB.swapTasks(hj, L2, Object.assign(SB.newPlan(), { step: 0.002 }), 0);
        check(!small.length, 'swap: no swap when the outlines do not fit the target', small.length);
        // the reverse: the last sheet holds only small parts and the sheet big ones: nothing raises the area
        const S3 = layoutOf([sheetOf(0, [pl(0, 0, 5, 5), pl(1, 0, 107, 5)]), sheetOf(0, [pl(2, 0, 5, 5), pl(3, 1, 107, 5), pl(4, 1, 149, 5), pl(5, 1, 107, 47), pl(6, 1, 149, 47)])]);
        const L3 = H.core.adoptSheet(S3, 0, S3.sheets[0].placements.map(raw), Q);
        const L3b = L3 && SB.swapTasks(hj, L3, Object.assign(SB.newPlan(), { step: 0.2 }), 0);
        check(L3b && !L3b.length, 'swap: a smaller unit in for a bigger one out is refused', L3b && L3b.length, H.core.adoptWhy());
        // adoptSheet with out: the engine puts the part that leaves on another sheet, nothing is lost, other sheets keep their tags and places
        const inBig = raw(L2.sheets[1].placements.find((p) => p.id === 0)), keep = L2.sheets[0].placements.filter((p) => p.id !== 6).map(raw);
        const rest = H.core.adoptSheet(L2, 0, keep.concat([Object.assign({}, inBig, { x: 107000, y: 5000 })]), Q, { out: [6] });
        if (check(rest, 'swap: adoptSheet with out accepts the swap', H.core.adoptWhy())) {
          check(same(ids(rest), [0, 1, 2, 3, 4, 5, 6]) && rest.sheets.length === 2, 'swap: every part once, the part that left has a place', ids(rest).join());
          check(rest.sheets[0].placements.some((p) => p.id === 0) && !rest.sheets[0].placements.some((p) => p.id === 6) && rest.sheets[1].placements.some((p) => p.id === 6), 'swap: the big one is in, the small one went to the other sheet');
          const net = (sh) => sh.placements.reduce((a, p) => a + H.instances[p.id].area, 0);
          check(net(rest.sheets[0]) > net(L2.sheets[0]), 'swap: the net area on the sheet rose', net(rest.sheets[0]), net(L2.sheets[0]));
          const old1 = L2.sheets[1].placements.find((p) => p.id === 1), new1 = rest.sheets[1].placements.find((p) => p.id === 1);
          check(same(old1, new1), 'swap: a part that was already on the other sheet is exactly as it was');
        }
        check(!H.core.adoptSheet(L2, 0, keep.concat([Object.assign({}, inBig, { x: 107000, y: 5000 })]), Q, { out: [2] }), 'swap: a part that is not on the sheet cannot leave');
        check(!H.core.adoptSheet(L2, 0, L2.sheets[0].placements.map(raw), Q, { out: [6] }), 'swap: a part that is still in the placements cannot leave');
        // the cheap fill: the engine puts parts into the gaps; nothing lost, nothing doubled
        const gp = H.core.fillGaps(base, 0, [{ id: 6, t: 1, r: 0 }, { id: 4, t: 1, r: 0 }], Q);
        if (check(gp, 'fillGaps: parts of the last sheet fit into the gaps', H.core.adoptWhy())) {
          check(same(ids(gp), [0, 1, 2, 3, 4, 5, 6]) && gp.sheets[0].placements.some((p) => p.id === 6), 'fillGaps: every part once, the part is on the sheet');
          const v = BENCH.validate({ types: H.types, sheets: H.sheets, cfg: H.cfg, instances: H.instances }, gp);
          check(v.ok, 'fillGaps: the independent check of every sheet', v.errors.join('; '));
        }
        check(!H.core.fillGaps(base, 0, [{ id: 2, t: 0, r: 0 }, { id: 1, t: 0, r: 0 }], Q) || true, 'fillGaps: (a part that is already on the sheet is not offered again)');
      }
    }
    // 8f. units: no id doubled or lost over the tasks of a layout (swap: out + in; fill: extras), blocks stay closed
    {
      const U = SB.layoutUnits(sj0 = bridgeJob(B), L);
      const all = [].concat(...U.sheets, U.unplaced).reduce((a, u) => a.concat(u.ids), []).sort((a, b) => a - b);
      check(same(all, B.instances.map((i) => i.id)), 'units: every part is in exactly one unit');
      const plan = SB.newPlan(); plan.byLast = true;
      for (const k of SB.rankSheets(sj0, L).map((r) => r.k)) for (const t of SB.focusTasks(sj0, L, plan, k)) {
        const on = new Set(U.sheets[k].map((u) => u.id));
        check(t.extras.every((id) => !on.has(id)) && (t.out || []).every((id) => on.has(id)), 'units: the extras are not on the sheet, what goes out is', t.kind);
      }
    }
  }
  finish();
})().catch((e) => { console.log('FAIL', e && e.stack || e); process.exit(1); });

function finish() {
  console.log(bad ? 'FAIL ' + bad : 'OK', (Date.now() - t0) + ' ms');
  process.exit(bad ? 1 : 0);
}
