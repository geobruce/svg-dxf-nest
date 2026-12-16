// "What is happening now" (js/activity.js and the reports it lives on): lanes, merged lines, collapsed failures, the cap, the diff between two
// layouts (per sheet, the last sheet's used length, swaps, a wholly different layout), plans and layouts that are the same with and without
// onPhase, the phases themselves, and the sparrow driver's start / end events (and that it works without that hook).
const assert = require('assert');
const Activity = require('../js/activity.js');
const NestCore = require('../js/nest-core.js');
const SB = require('../js/sparrow-bridge.js');
const Geo = require('../js/geometry.js');

let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const check = (ok, ...a) => { if (!ok) fail(...a); return ok; };
const same = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };

/* ---------- lanes and lines ---------- */
{
  const A = Activity.create({ cap: 200 });
  A.set('sp1', { key: 'act.fill', params: { sheet: 2 } });
  A.set('sp0', { key: 'act.fill', params: { sheet: 2 } });
  A.set('sp2', { key: 'act.fill', params: { sheet: 3 } });
  A.set('search', { key: 'act.search', params: { round: 1, tried: 5 } });
  A.set('prepare', { key: 'act.sets', params: {} });
  let now = A.now();
  check(now.length === 4, 'equal activities are merged', JSON.stringify(now));
  check(now[0].key === 'act.sets' && now[1].key === 'act.search', 'order: prepare, search, ...', now.map((x) => x.key));
  const fill2 = now.find((x) => x.key === 'act.fill' && x.params.sheet === 2);
  check(fill2 && fill2.n === 2, 'two threads on sheet 2 are one line with n = 2', JSON.stringify(now));
  const rev = A.rev;
  A.set('sp0', { key: 'act.fill', params: { sheet: 2 } });
  check(A.rev === rev, 'setting the same activity again changes nothing');
  A.clear('sp0');
  check(A.rev > rev && A.now().find((x) => x.key === 'act.fill' && x.params.sheet === 2).n === 1, 'clear one lane');
  A.clearLanes();
  check(A.now().length === 0, 'clearLanes');
  // failures
  const log = (k, p, kind) => A.add(1, k, p, kind);
  log('log.noFit', { sheet: 2 }, 'fail'); log('log.noFit', { sheet: 2 }, 'fail'); log('log.noFit', { sheet: 2 }, 'fail'); log('log.noFit', { sheet: 2 }, 'fail');
  check(A.log().length === 1 && A.log()[0].count === 4, 'equal failures one after the other are one line with a count', JSON.stringify(A.log()));
  log('log.noFit', { sheet: 3 }, 'fail');
  log('log.noFit', { sheet: 2 }, 'fail');
  check(A.log().length === 3 && A.log()[2].count === 1, 'another sheet or an interruption: a new line');
  log('log.added', { sheet: 1 }, 'ok'); log('log.added', { sheet: 1 }, 'ok');
  check(A.log().length === 5, 'successes are never collapsed');
  // rolling "better layout" lines
  A.reset();
  A.add(1, 'log.better', { from: 4, to: 4, utilFrom: 50, utilTo: 55 }, 'ok');
  A.add(2, 'log.better', { from: 4, to: 3, utilFrom: 55, utilTo: 61 }, 'ok');
  const L = A.log();
  check(L.length === 1 && L[0].count === 2 && L[0].params.from === 4 && L[0].params.utilFrom === 50 && L[0].params.to === 3 && L[0].params.utilTo === 61 && L[0].t === 2, 'better layouts one after the other: from the first, to the last', JSON.stringify(L));
  A.add(3, 'log.better', { from: 3, to: 3, utilFrom: 61, utilTo: 62 }, 'ok', 'sparrow');
  check(A.log().length === 2, 'not merged across who found it');
  // a sheet squeezed again and again
  A.reset();
  A.add(1, 'log.compacted', { sheet: 2, n: 0, fromMm: 500, toMm: 480 }, 'ok');
  A.add(2, 'log.compacted', { sheet: 2, n: 0, fromMm: 480, toMm: 470 }, 'ok');
  A.add(3, 'log.compacted', { sheet: 3, n: 0, fromMm: 300, toMm: 290 }, 'ok');
  check(A.log().length === 2 && A.log()[0].count === 2 && A.log()[0].params.fromMm === 500 && A.log()[0].params.toMm === 470, 'a sheet compacted again and again: one line, first length to last', JSON.stringify(A.log()));
  // the two alternate (sparrow: a shorter sheet, a better layout, a shorter sheet...): still one line each
  A.reset();
  for (let i = 0; i < 6; i++) {
    A.add(i, 'log.compacted', { sheet: 1, n: 0, fromMm: 500 - 10 * i, toMm: 490 - 10 * i }, 'ok', 'sparrow');
    A.add(i, 'log.better', { from: 1, to: 1, utilFrom: 60 + i, utilTo: 61 + i }, 'ok', 'sparrow');
  }
  check(A.log().length === 2 && A.log().every((e) => e.count === 6) && A.log().find((e) => e.key === 'log.compacted').params.fromMm === 500 && A.log().find((e) => e.key === 'log.compacted').params.toMm === 440, 'alternating compacted / better lines: one line each', JSON.stringify(A.log()));
  A.add(7, 'log.added', { sheet: 1, n: 1, from: 1, to: 2 }, 'ok', 'sparrow');
  A.add(8, 'log.better', { from: 1, to: 1, utilFrom: 66, utilTo: 67 }, 'ok', 'sparrow');
  check(A.log().length === 4, 'another success in between ends the rolling');
  // cap
  A.reset();
  for (let i = 0; i < 350; i++) A.add(i, 'log.added', { sheet: 1, n: i }, 'ok');
  check(A.log().length === 200 && A.log()[0].params.n === 150 && A.log()[199].params.n === 349, 'the log is capped at 200 lines (the oldest go)', A.log().length);
  A.set('search', { key: 'act.search', params: {} });
  A.reset();
  check(A.log().length === 0 && A.now().length === 0, 'reset empties everything (a new start)');
  check(Activity.fmtTime(0) === '0:00' && Activity.fmtTime(65.9) === '1:05' && Activity.fmtTime(3600) === '60:00', 'run time as m:ss');
}

/* ---------- diff between two layouts ---------- */
{
  const SHEET_AREA = 1000, PART = 100; // every part has area 100; sheet 1000 mm2; the last sheet counts its used length (bb.maxX / 400)
  const sheet = (ids, maxX) => ({ si: 0, bbMM: { minX: 0, minY: 0, maxX: maxX || 400, maxY: 50 }, placements: ids.map((id) => ({ id, t: 0 })) });
  const lay = (sheets, unplaced) => ({ sheets, unplaced: unplaced || [] });
  const ctx = {
    cover: (s, last) => (100 * s.placements.length * PART) / (last ? SHEET_AREA * Math.min(1, s.bbMM.maxX / 400) : SHEET_AREA),
    used: (s) => s.bbMM.maxX,
    util: (l) => l.sheets.length * 10,
  };
  const keys = (d) => d.map((x) => x.key);
  // the first layout
  check(same(keys(Activity.diff(null, lay([sheet([1, 2]), sheet([3])]), ctx)), ['log.first']), 'diff: first layout');
  const a = lay([sheet([1, 2, 3, 4], 400), sheet([5, 6, 7], 300)]);
  // parts added to sheet 1, from the last sheet; the last sheet shrinks: its coverage is not reported as a loss
  const b = lay([sheet([1, 2, 3, 4, 5], 400), sheet([6, 7], 200)]);
  let d = Activity.diff(a, b, ctx);
  check(d.length === 2 && d[0].key === 'log.added' && d[0].params.sheet === 1 && d[0].params.n === 1 && d[0].params.from === 40 && d[0].params.to === 50, 'diff: parts added to sheet 1, coverage from the sheet label rule', JSON.stringify(d));
  check(d[1].key === 'log.emptied' && d[1].params.sheet === 2 && d[1].params.n === 1 && d[1].params.fromMm === 300 && d[1].params.toMm === 200, 'diff: parts moved off the last sheet: its used length, no "loss"', JSON.stringify(d));
  check(!d.some((x) => x.params.sheet === 2 && x.key === 'log.added'), 'diff: nothing is "added" to the sheet that lost parts');
  // a part more on the last sheet
  const c = lay([sheet([1, 2, 3, 4], 400), sheet([5, 6, 7, 8], 300)]);
  d = Activity.diff(a, c, ctx);
  check(d.length === 1 && d[0].key === 'log.better', 'diff: parts that go to the last sheet are no step forward: one line for the layout', JSON.stringify(d));
  // a sheet that became the last one is counted by its length in the new layout, by its area in the old one
  const e = lay([sheet([1, 2, 3, 4], 400)]);
  d = Activity.diff(lay([sheet([1, 2, 3, 4], 400), sheet([9], 100)]), lay([sheet([1, 2, 3, 4, 9], 400)]), ctx);
  check(keys(d).join() === 'log.added,log.sheetsLess' && d[0].params.to === 100 * 5 * PART / SHEET_AREA && d[1].params.from === 2 && d[1].params.to === 1 && d[1].params.n === 1, 'diff: one sheet less, parts added to the one before it', JSON.stringify(d));
  // compacting: the same parts, a shorter sheet
  d = Activity.diff(lay([sheet([1, 2, 3, 4], 400), sheet([5, 6, 7], 300)]), lay([sheet([1, 2, 3, 4], 400), sheet([5, 6, 7], 250)]), ctx);
  check(d.length === 1 && d[0].key === 'log.compacted' && d[0].params.sheet === 2 && d[0].params.fromMm === 300 && d[0].params.toMm === 250, 'diff: a sheet compacted: used length', JSON.stringify(d));
  // a sheet that did not get shorter, or by dust, is not mentioned; the whole is then "better"
  d = Activity.diff(a, lay([sheet([1, 2, 3, 4], 400), sheet([5, 6, 7], 299.8)]), ctx);
  check(d.length === 1 && d[0].key === 'log.better', 'diff: nothing to say per sheet: one line for the layout', JSON.stringify(d));
  // a swap: one part out and another in on the same sheet
  d = Activity.diff(a, lay([sheet([1, 2, 3, 9], 400), sheet([5, 6, 7], 300)], []), ctx);
  check(d.length === 1 && d[0].key === 'log.better', 'diff: a swap without more coverage: one line for the layout', JSON.stringify(d));
  d = Activity.diff(a, lay([sheet([1, 2, 3, 5, 6], 400), sheet([4, 7], 250)]), ctx);
  check(d.length === 2 && d[0].key === 'log.exchanged' && d[0].params.n === 2 && d[0].params.gone === 1 && d[0].params.from === 40 && d[0].params.to === 50 && d[1].key === 'log.emptied' && d[1].params.n === 1 && d[1].params.toMm === 250, 'diff: a swap is not "added parts"; the last sheet tells what left on balance', JSON.stringify(d));
  // a swap of equal parts between two sheets
  d = Activity.diff(a, lay([sheet([1, 2, 3, 5], 400), sheet([4, 6, 7], 300)]), ctx);
  check(d.length === 1 && d[0].key === 'log.better', 'diff: equal parts swapped between two sheets: one line', JSON.stringify(d));
  // parts that could be placed now
  d = Activity.diff(lay([sheet([1, 2, 3, 4], 400)], [5, 6]), lay([sheet([1, 2, 3, 4, 5], 400)], [6]), ctx);
  check(keys(d).join() === 'log.added,log.nowPlaced' && d[1].params.n === 1, 'diff: a part that was not placed before', JSON.stringify(d));
  // a wholly different layout: one line
  const many = (off) => lay([sheet(Array.from({ length: 10 }, (_, i) => i + off), 400), sheet(Array.from({ length: 10 }, (_, i) => 10 + ((i + off) % 10)), 400)]);
  d = Activity.diff(many(0), lay([sheet([10, 11, 12, 13, 14, 15, 16, 17, 18, 19], 400), sheet([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 380)]), ctx);
  check(d.length === 1 && d[0].key === 'log.better' && d[0].params.from === 2 && d[0].params.to === 2, 'diff: wholly different: one line "better layout"', JSON.stringify(d));
  // several sheets less
  d = Activity.diff(lay([sheet([1], 400), sheet([2], 400), sheet([3], 100)]), lay([sheet([1, 2, 3], 400)]), ctx);
  check(d.some((x) => x.key === 'log.sheetsLess' && x.params.n === 2 && x.params.from === 3 && x.params.to === 1), 'diff: two sheets less', JSON.stringify(d));
}

/* ---------- the engine: the same with and without onPhase ---------- */
const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const net = (rings) => Math.abs(Geo.area(rings[0])) - rings.slice(1).reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
const type = (rings) => ({ rings, area: net(rings) });
const frame = (o, i) => [rect(o, o), rect(o - 2 * i, o - 2 * i, i, i).reverse()];
const BASE_CFG = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: true, snug: false, preRotate: false, edgeAlign: false, keepoutGap: 5, fillHoles: true };
function mkJob(types, counts, sheetDefs, queue, cfgOver) {
  const cfg = Object.assign({}, BASE_CFG, cfgOver || {});
  const sheets = sheetDefs.map((s) => ({ rings: [rect(s.w, s.h)], area: s.w * s.h, bbW: s.w, bbH: s.h }));
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  return { types, sheets, queue, instances, cfg, counts };
}
const seedRandom = () => { let s = 4242; Math.random = () => (s = (s * 16807) % 2147483647) / 2147483647; };
const strip = (x) => JSON.stringify(x, (k, v) => (k === 'ms' ? undefined : v));
{
  const realNow = Date.now, realRandom = Math.random;
  for (const fill of [true, false]) {
    const job = mkJob([type(frame(100, 10)), type([rect(30, 30)]), type([rect(60, 20)])], [4, 14, 6], [{ w: 300, h: 200 }], [0, 0, 0], { fillHoles: fill });
    const phases = [];
    const mk = (withPhase) => {
      const data = { types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts, seeds: [] };
      if (withPhase) { data.onPhase = (p) => phases.push(p); data.onHoleProgress = () => {}; }
      return NestCore.create(data);
    };
    const c0 = mk(false), c1 = mk(true);
    const p0 = c0.setPlan(job.counts), p1 = c1.setPlan(job.counts);
    check(same(p0, p1), 'plan is the same with onPhase (fillHoles ' + fill + ')');
    check(same(c0.setTypes().map((s) => s.members), c1.setTypes().map((s) => s.members)), 'set types are the same with onPhase');
    const order = job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 }));
    seedRandom(); const r0 = c0.evaluate(order, job.queue);
    seedRandom(); const r1 = c1.evaluate(order, job.queue);
    Math.random = realRandom;
    check(strip(r0) === strip(r1), 'evaluate gives the same layout with onPhase (fillHoles ' + fill + ')');
    // the phases: indexing (start, done with numbers), filling with progress per plan, the sets
    const idx = phases.filter((p) => p.phase === 'holeIndex'), holes = phases.filter((p) => p.phase === 'holes'), sets = phases.filter((p) => p.phase === 'sets');
    check(idx.length === (fill ? 4 : 2) && idx[0].done === undefined && idx[1].done === true && idx[1].hosts === 1 && idx[1].holes === 1, 'phases: holes indexed (1 host, 1 hole)', JSON.stringify(idx));
    check(holes.some((p) => p.plan === 1 && p.of === (fill ? 2 : 1) && p.total > 0) && (!fill || holes.some((p) => p.plan === 2 && p.of === 2)), 'phases: filling holes names the plan (' + (fill ? '1 of 2, 2 of 2' : 'one plan') + ')');
    for (const pl of fill ? [1, 2] : [1]) {
      const pr = holes.filter((p) => p.plan === pl && p.total);
      check(pr.length && pr.every((p, i) => i === 0 || p.done >= pr[i - 1].done) && pr[pr.length - 1].done === pr[pr.length - 1].total, 'phases: progress of plan ' + pl + ' only goes forward and ends at the total', JSON.stringify(pr));
    }
    const hd = holes.find((p) => p.done === true);
    check(hd && hd.blocks === c1.stats.holeFill.blocks && hd.parts === c1.stats.holeFill.parts && hd.blocks > 0, 'phases: holes filled: the numbers of the stage', JSON.stringify(hd) + JSON.stringify(c1.stats.holeFill));
    check(sets.length === 2 && sets[0].done === undefined && sets[1].done === true && sets[1].blocks === hd.blocks && sets[1].units === p1.reduce((s, g) => s + g.k, 0), 'phases: sets (start, end with the numbers)', JSON.stringify(sets));
    check(phases.findIndex((p) => p.phase === 'sets') > phases.findIndex((p) => p.phase === 'holes' && p.done === true), 'phases: sets after holes');
    // a plan that is cached reports nothing again
    const n0 = phases.length; c1.setPlan(job.counts);
    check(phases.length === n0, 'phases: a cached plan is not reported again');
  }
  // compaction: the same result with an onPhase, and the phases are the ones that ran
  {
    const job = mkJob([type([rect(100, 100)]), type([rect(40, 40)])], [7, 10], [{ w: 300, h: 200 }], [0, 0, 0, 0]);
    const core = NestCore.create({ types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts, seeds: [] });
    seedRandom();
    const lay = core.evaluate(job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), job.queue);
    const run = (withPhase) => {
      const out = [], ph = [];
      let clock = 0;
      Date.now = () => ++clock; // (the budget counts clock reads: the same on both runs, as long as onPhase reads no clock)
      seedRandom();
      const res = core.compact(lay, job.queue, 400, (r) => out.push(r), withPhase ? (p) => ph.push(p) : undefined);
      Date.now = realNow; Math.random = realRandom;
      return { res, out, ph };
    };
    const x0 = run(false), x1 = run(true);
    check(strip(x0.res) === strip(x1.res) && x0.out.length === x1.out.length, 'compact gives the same result with onPhase');
    check(x1.ph.length > 0 && x1.ph.every((p) => ['empty', 'room', 'squeeze'].includes(p.phase) && p.sheet >= 1), 'compact phases are empty / room / squeeze with a sheet number', JSON.stringify(x1.ph.slice(0, 4)));
    check(x1.ph[0].phase === 'empty' && x1.ph[0].sheet === lay.sheets.length && x1.ph[x1.ph.length - 1].phase === 'squeeze', 'compact phases: the last sheet is emptied first, then squeezed', JSON.stringify(x1.ph.map((p) => p.phase + p.sheet)));
  }
}

/* ---------- sparrow driver events ---------- */
{
  const Lshape = [[0, 0], [60, 0], [60, 20], [20, 20], [20, 50], [0, 50]];
  const job = mkJob([type(frame(70, 15)), type([rect(30, 30)]), type([rect(50, 20)]), type([Lshape.map((p) => [p[0] * 0.8, p[1] * 0.8])])], [6, 10, 10, 8], [{ w: 300, h: 150 }], [0, 0, 0, 0]);
  const core = NestCore.create({ types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts, seeds: [] });
  const L = core.evaluate(job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), job.queue);
  const bj = { types: job.types, sheets: job.sheets, queue: job.queue, instances: job.instances, cfg: job.cfg };
  const mkWs = () => [0, 1].map((i) => ({ index: i, busy: false, ready: true, runs: 0, noFit: 0, improved: false }));
  const hooks = (events) => {
    const h = { best: () => ({ layout: L }), offer: () => true, post: () => {}, pump: () => {}, stop: () => {}, compact: () => {}, seed: () => '1', trivial: () => false, now: () => 0 };
    if (events) h.event = (e) => events.push(e);
    return h;
  };
  const ev = [];
  const D = SB.createDriver(bj, hooks(ev), { methods: { fill: true, strip: false } });
  const ws = mkWs();
  D.pump(ws);
  check(D.mode === 'multi' && ev.length === 2 && ev.every((e) => e.type === 'start' && (e.kind === 'fill' || e.kind === 'squeeze') && typeof e.k === 'number' && e.worker >= 0), 'driver: a start event per task', JSON.stringify(ev.map((e) => [e.type, e.worker, e.kind, e.k, e.parts])));
  const fillEv = ev.find((e) => e.kind === 'fill');
  check(!fillEv || (fillEv.k >= 0 && fillEv.parts === fillEv.task.extras.length && fillEv.parts > 0), 'driver: a fill task names its sheet and the parts it adds');
  const w0 = ws.find((w) => w.index === ev[0].worker);
  D.onMessage(ws, w0, { type: 'solved', info: { ok: false } });
  const endEv = ev.filter((e) => e.type === 'end');
  check(endEv.length === 1 && endEv[0].worker === w0.index && endEv[0].kind === ev[0].kind && endEv[0].k === ev[0].k && endEv[0].ok === false && endEv[0].improved === false, 'driver: an end event, not ok', JSON.stringify(endEv.map((e) => [e.worker, e.kind, e.ok, e.improved])));
  // a task that offered a better layout ends improved
  const w1 = ws.find((w) => w !== w0 && w.busy);
  if (w1) {
    D.onMessage(ws, w1, { type: 'sheet', result: { fitness: 1 }, merge: {} });
    D.onMessage(ws, w1, { type: 'solved', info: { ok: true } });
    const last = ev.filter((e) => e.type === 'end').pop();
    check(last.worker === w1.index && last.ok === true && last.improved === true, 'driver: an end event, improved', JSON.stringify(last && [last.worker, last.ok, last.improved]));
  }
  // without the hook: the same driver works as before
  const D2 = SB.createDriver(bj, hooks(null), { methods: { fill: true, strip: false } });
  const ws2 = mkWs();
  D2.pump(ws2);
  check(ws2.every((w) => w.busy), 'driver without the event hook: tasks are started');
  D2.onMessage(ws2, ws2[0], { type: 'solved', info: { ok: false } });
  check(!ws2[0].busy || ws2[0].task, 'driver without the event hook: a task ends');
  // a hook that throws does not stop the search
  const D3 = SB.createDriver(bj, Object.assign(hooks(null), { event: () => { throw new Error('display broke'); } }), { methods: { fill: true, strip: false } });
  const ws3 = mkWs();
  D3.pump(ws3);
  check(ws3.every((w) => w.busy), 'driver: a hook that throws changes nothing');
  // single mode: a one-sheet job
  const one = mkJob([type([rect(50, 50)])], [4], [{ w: 300, h: 200 }], [0]);
  const core1 = NestCore.create({ types: one.types, sheets: one.sheets, cfg: one.cfg, counts: one.counts, seeds: [] });
  const L1 = core1.evaluate(one.instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), one.queue);
  const ev1 = [];
  const D4 = SB.createDriver({ types: one.types, sheets: one.sheets, queue: one.queue, instances: one.instances, cfg: one.cfg }, Object.assign(hooks(ev1), { best: () => ({ layout: L1 }) }));
  const ws4 = [{ index: 0, busy: false, ready: true, runs: 0, noFit: 0, improved: false }];
  D4.pump(ws4);
  D4.onMessage(ws4, ws4[0], { type: 'solved', info: { fits: 1 } });
  check(D4.mode === 'single' && same(ev1.map((e) => [e.type, e.kind, e.k]), [['start', 'single', -1], ['end', 'single', -1]]), 'driver: single mode events', JSON.stringify(ev1.map((e) => [e.type, e.kind, e.k])));
}

if (bad) { console.log(bad + ' check(s) failed'); process.exit(1); }
console.log('activity: all checks passed');
