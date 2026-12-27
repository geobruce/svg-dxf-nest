/* All sheets at once (SparrowBridge.solveAll, our own sparrow in lib/sparrow): node --no-warnings test/sparrow-all.test.js
 * the start layout goes in and comes back unchanged, parts move between sheets, mirrored parts, along y, holes keep their contents, fewer sheets; every result checked on the true outlines. */
'use strict';
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const Core = require('../js/nest-core'), SB = require('../js/sparrow-bridge'), { validate } = require('../tools/sparrow-bench');
let bad = 0, n = 0;
const check = (ok, what, ...more) => { n++; if (!ok) { bad++; console.log('FAILED', what, ...more); } return ok; };
const box = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const hook = [[0, 0], [70, 0], [70, 18], [22, 18], [22, 60], [0, 60]]; // an L: not the same when mirrored
function job(types, counts, w, h, cfg, flip, sheets) {
  const T = types.map((rings) => ({ rings, area: 1, orient: { rotations: null, flip, grain: null } })), instances = [];
  counts.forEach((c, t) => { for (let k = 0; k < c; k++) instances.push({ id: instances.length, t, area: 1 }); });
  const j = { types: T, counts, instances, sheets: [{ bbW: w, bbH: h, area: w * h, rings: [box(w, h)] }], queue: Array(sheets).fill(0),
    cfg: Object.assign({ spacing: 2, margin: 3, rotations: 4, trueShape: true, tolerance: 0.1, placement: 'gravity', sparrow: true, sets: false, patterns: false }, cfg) };
  j.core = Core.create(j);
  return j;
}
(async () => {
  globalThis.postMessage = () => {};
  const L = path.join(__dirname, '../lib/sparrow/'), mod = await import(pathToFileURL(L + 'sparrow_web.js').href);
  await mod.default({ module_or_path: fs.readFileSync(L + 'sparrow_web_bg.wasm') });
  const run = (j, msg) => { const out = []; const i = SB.solveAll(j, j.core, mod, Object.assign({ seconds: 5, seed: '1', sheetQueue: j.queue }, msg), (m) => out.push(m.result)); return { i, out, last: out[out.length - 1] }; };
  const good = (j, l, what) => { const v = validate(j, l, 0.01); check(v.ok && !l.unplaced.length, what, v.errors); };
  for (const [name, placement, w, h] of [['along x', 'gravity', 300, 200], ['along y', 'gravity-y', 200, 300]]) {
    const j = job([[hook], [box(45, 30)]], [16, 10], w, h, { placement }, true, 6);
    // a wasteful start, made here: 6 hooks (every other one mirrored) or 9 boxes on a sheet
    const place = (ids, dx, dy, cols) => ids.map((id, i) => { const t = j.instances[id].t, flip = t === 0 && i % 2 === 1; return { id, t, angle: 0, flip, x: (5 + (i % cols) * dx + (flip ? 70 : 0)) * 1000, y: (5 + Math.floor(i / cols) * dy) * 1000 }; });
    const ids = j.instances.map((i) => i.id), S = [ids.slice(0, 4), ids.slice(4, 8), ids.slice(8, 12), ids.slice(12, 16), ids.slice(16)];
    const start = j.core.adoptLayout(S.map((l, k) => ({ si: 0, placements: place(l, k < 4 ? 80 : 50, k < 4 ? 70 : 35, 2) })), [], j.queue, {});
    if (!check(start, name + ': the start', j.core.adoptWhy())) continue;
    const T = SB.allInput(j, j.core.oris, start, {}), back = SB.fromSolution({ strip_width: T.input.start.strip_width, layout: { placed_items: T.input.start.placed.map((p) => ({ item_id: p.id, transformation: { rotation: p.rotation, translation: [p.x, p.y] } })) } }, T.ctx);
    check(back && back.length === 26, name + ': the start comes back whole');
    const seenAt = new Map(back.map((p) => [p.t + '|' + p.k + '|' + p.x + '|' + p.y + '|' + p.angle + '|' + p.flip, 1]));
    check(start.sheets.every((s, k) => s.placements.every((p) => seenAt.has(p.t + '|' + k + '|' + p.xi + '|' + p.yi + '|' + p.angle + '|' + !!p.flip))), name + ': the start comes back unchanged, on the same sheets');
    const r = run(j, { layout: start, bestFitness: start.fitness, seconds: 6 });
    check(r.out.length > 0 && !r.i.error, name + ': better layouts', JSON.stringify(r.i));
    check(!Object.keys(r.i.rejected).some((k) => k !== 'not better'), name + ': nothing refused by the engine', JSON.stringify(r.i.rejected));
    r.out.forEach((l) => good(j, l, name + ': valid'));
    check(r.i.ms < 7500, name + ': ends on time', r.i.ms);
    const s = run(j, { layout: null, seconds: 6 });
    if (check(s.last, name + ': from nothing', JSON.stringify(s.i))) { good(j, s.last, name + ': from nothing, valid'); check(s.last.sheets.length <= 2, name + ': two sheets are enough', s.last.sheets.length); }
    check(s.last && s.last.sheets.some((x) => x.placements.some((p) => p.flip)), name + ': it mirrors parts by itself');
  }
  { // without mirroring no part is mirrored
    const j = job([[hook]], [12], 300, 200, {}, false, 4), r = run(j, { layout: null, seconds: 4 });
    if (check(r.last, 'no mirroring: a layout', JSON.stringify(r.i))) { good(j, r.last, 'no mirroring: valid'); check(r.last.sheets.every((s) => s.placements.every((p) => !p.flip)), 'no mirroring: none mirrored'); }
  }
  { // a frame with a part in its hole: they travel together
    const j = job([[box(120, 90), box(90, 60, 15, 15).reverse()], [box(40, 30)]], [3, 3], 300, 200, { partInPart: true }, true, 4);
    const at = (id, t, x, y) => ({ id, t, angle: 0, flip: false, x: x * 1000, y: y * 1000 });
    const start = j.core.adoptLayout([0, 1, 2].map((k) => ({ si: 0, placements: [at(k, 0, 5, 5), at(3 + k, 1, 30, 30)] })), [], j.queue, {});
    if (check(start, 'hole: the start', j.core.adoptWhy())) {
      const r = run(j, { layout: start, bestFitness: start.fitness, drop: true, seconds: 5 });
      if (check(r.last, 'hole: a better layout', JSON.stringify(r.i))) { good(j, r.last, 'hole: valid'); check(r.last.sheets.length === 1, 'hole: one sheet', r.last.sheets.length); }
    }
  }
  check(SB.reasonAll({ queue: [0, 1], cfg: {}, sheets: [{ rings: [box(100, 50)], bbW: 100, bbH: 50 }, { rings: [box(90, 50)], bbW: 90, bbH: 50 }] }) === 'different sheets', 'different sheets: not used');
  console.log(bad ? bad + ' of ' + n + ' checks FAILED' : 'sparrow-all: ' + n + ' checks ok');
  process.exit(bad ? 1 : 0);
})();
