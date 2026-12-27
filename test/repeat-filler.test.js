/* One full sheet used for all sheets (SparrowBridge.solveRepeat), and filler parts (js/filler.js). */
'use strict';
const path = require('path'), fs = require('fs'), { pathToFileURL } = require('url');
const R = path.join(__dirname, '..');
globalThis.postMessage = () => {};
const NC = require('../js/nest-core.js'), SB = require('../js/sparrow-bridge.js'), Filler = require('../js/filler.js'), Locks = require('../js/locks.js');
let bad = 0;
const ok = (c, name) => { console.log((c ? 'ok   ' : 'FAIL ') + name); if (!c) bad++; };
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]], sheet = (w, h) => ({ rings: [rect(w, h)], area: w * h, bbW: w, bbH: h });
// a cross: does not fill a sheet by itself, and fits better turned and shifted than in rows
const cross = [[40, 0], [80, 0], [80, 40], [120, 40], [120, 80], [80, 80], [80, 120], [40, 120], [40, 80], [0, 80], [0, 40], [40, 40]];
const cfg = { spacing: 4, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: true, fillHoles: true, patterns: false, edgeAlign: true, keepoutGap: 5 };
(async () => {
  const wasm = await import(pathToFileURL(path.join(R, 'lib/sparrow/sparrow_web.js')).href);
  await wasm.default({ module_or_path: fs.readFileSync(path.join(R, 'lib/sparrow/sparrow_web_bg.wasm')) });
  const types = [{ rings: [cross], area: 8000 }], N = 90, sheets = [sheet(600, 400)], queue = new Array(12).fill(0);
  const instances = Array.from({ length: N }, (_, id) => ({ id, t: 0 })), job = { types, sheets, cfg, instances, queue };
  const core = NC.create({ types, sheets, cfg, counts: [N] });
  const lay = core.evaluate(instances.map((i) => ({ id: i.id, t: 0, r: 0 })), queue, null, false), n0 = lay.sheets[0].placements.length;
  const rep = SB.repeatTypes(job);
  ok(rep.length === 1 && rep[0].count === N, 'a job with several sheets of one part is recognised');
  ok(!SB.repeatTypes(Object.assign({}, job, { instances: instances.slice(0, 5) })).length, 'a few copies are not');
  let last = null;
  const info = SB.solveRepeat(job, core, wasm, { layout: lay, t: 0, si: 0, n: 0, seconds: 3, seed: '5', bestFitness: lay.fitness, sheetQueue: queue }, (m) => { last = m.result; });
  ok(!info.error && info.n >= n0, `most on one sheet: ${info.n} (the engine had ${n0}) ${info.error}`);
  const L = last || lay, per = L.sheets.map((s) => s.placements.length), ids = new Set([].concat(...L.sheets.map((s) => s.placements.map((p) => p.id))));
  ok(ids.size === N && !L.unplaced.length, 'every part once');
  if (last) {
    ok(per.slice(0, Math.floor(N / info.n)).every((n) => n === info.n), 'every full sheet has that many: ' + per.join(' '));
    const pose = (s) => s.placements.map((p) => [p.xi, p.yi, p.angle].join()).sort().join(' ');
    ok(pose(L.sheets[0]) === pose(L.sheets[1]), 'and they are the same');
  }
  // one sheet that is fuller than the others (someone added a part): it replaces them
  const few = lay.sheets[0].placements.slice(0, n0 - 1).map((p) => Object.assign({}, p, { x: p.xi, y: p.yi }));
  const poor = SB.repeatSheet(job, core, few, 0, queue, {});
  const rich = SB.repeatSheet(job, core, lay.sheets[0].placements.map((p) => Object.assign({}, p, { x: p.xi, y: p.yi })), 0, queue, { maxFitness: poor.fitness });
  ok(poor.sheets[0].placements.length === n0 - 1 && rich && rich.sheets[1].placements.length === n0, 'a fuller sheet replaces the emptier ones');

  // fillers: a triangle and a small plate around the crosses
  const all = types.concat([{ rings: [rect(30, 20)], area: 600 }, { rings: [[[0, 0], [18, 0], [0, 18]]], area: 162 }]);
  const F = Filler.create({ types: all, sheets, cfg }, wasm), had = lay.sheets[0].placements.map((p) => ({ t: 0, angle: p.angle, flip: p.flip, xi: p.xi, yi: p.yi }));
  const g = F.gaps(0, had, [1, 2]);
  ok(g.length > had.length && had.every((p, i) => g[i] === p), `fillers in the open space: ${g.length - had.length}, the parts stay`);
  ok(!!F.good(0, g), 'spacing and margin are kept');
  ok(F.canPack(0), 'a plain sheet can be packed again');
  const more = F.more(0, had, 1, 1, { seed: '3', seconds: 3 });
  ok(!more.list || (more.list.length === had.length + 1 && more.list.filter((p) => p.t === 0).length === had.length && F.good(0, more.list)), 'one more: the sheet keeps its parts');
  ok(Filler.fewest({ types, sheets, cfg, instances, queue }) <= L.sheets.length, 'fewest sheets is a lower limit');
  // the stage, with workers that answer at once
  const jobF = Object.assign({}, job, { fillTypes: all, fillers: [1, 2], total: N, free: N, sheetDefs: [{}] });
  let got = null, done = false;
  await new Promise((res) => {
    Filler.stage({ job: jobF, layout: L, workers: 2, make: () => { const w = { terminate() {}, postMessage(m) { if (m.type === 'init') return; setTimeout(() => w.onmessage({ data: m.type === 'gaps' ? { type: 'filled', kind: 'gaps', list: F.gaps(m.si, m.list, m.fillers, 500), pack: false, ver: m.ver } : { type: 'failed', message: 'x' } }), 0); } }; return w; }, best: (l, n) => { got = { l, n }; }, done: () => { done = true; res(); } });
  });
  ok(done && got && got.l.sheets.length === L.sheets.length && got.l.filled === got.n && got.n > 0, 'the stage fills every sheet and adds none: ' + (got && got.n));
  const fids = [].concat(...got.l.sheets.map((s) => s.placements.map((p) => p.id)));
  ok(new Set(fids).size === fids.length && fids.length === N + got.n, 'every id once');
  const bare = Locks.bare(got.l, jobF);
  ok(!bare.filled && bare.sheets.every((s, k) => s.placements.length === L.sheets[k].placements.length), 'without the fillers it is the layout from before');
  console.log(bad ? bad + ' FAILED' : 'repeat-filler: ok');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });
