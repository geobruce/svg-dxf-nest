/* Sheets of any shape, all at once (SparrowBridge.solveAll): node --no-warnings test/sparrow-shapes.test.js [part/of, e.g. 1/2]
 * L, U, round, a free outline, a hole, no-cut zones in the middle, sheets of different sizes, parts without a place. Nothing the solver calls clear
 * may be refused by the engine (true outlines, edge margin, distance to the zones), and a layout of the engine must fit the blocks. */
'use strict';
const fs = require('fs'), path = require('path'), { pathToFileURL } = require('url');
const Core = require('../js/nest-core'), SB = require('../js/sparrow-bridge');
let bad = 0, n = 0;
const check = (ok, what, ...more) => { n++; if (!ok) { bad++; console.log('FAILED', what, ...more); } return ok; };
const box = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const round = (r, k, x, y) => Array.from({ length: k }, (_, i) => [x + r * Math.cos(2 * Math.PI * i / k), y + r * Math.sin(2 * Math.PI * i / k)]);
const wavy = Array.from({ length: 60 }, (_, i) => { const a = 2 * Math.PI * i / 60, r = 1 + 0.18 * Math.sin(3 * a) + 0.05 * Math.cos(7 * a); return [200 + 160 * r * Math.cos(a), 160 + 120 * r * Math.sin(a)]; });
const sheet = (rings, keepouts) => { const x = rings[0].map((p) => p[0]), y = rings[0].map((p) => p[1]), a = (r) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2); const s = { rings, area: a(rings[0]) - rings.slice(1).reduce((t, r) => t + a(r), 0), bbW: Math.max(...x) - Math.min(...x), bbH: Math.max(...y) - Math.min(...y) }; if (keepouts) s.keepouts = keepouts; return s; };
const SHEETS = {
  L: sheet([[[0, 0], [400, 0], [400, 140], [170, 140], [170, 300], [0, 300]]]),
  U: sheet([[[0, 0], [400, 0], [400, 300], [280, 300], [280, 110], [130, 110], [130, 220], [0, 220]]]),
  round: sheet([round(170, 90, 170, 170)]),
  wavy: sheet([wavy]),
  slanted: sheet([[[0, 0], [380, 40], [330, 290], [60, 250]]]),
  hole: sheet([box(400, 300), round(50, 40, 210, 140).reverse()]),
  zones: sheet([box(400, 300)], [round(30, 40, 150, 150), box(40, 25, 280, 100), round(4, 16, 60, 220), box(50, 50, 0, 250)]),
  small: sheet([box(260, 180)]), big: sheet([box(420, 310)]),
};
const parts = [[[0, 0], [70, 0], [70, 18], [22, 18], [22, 60], [0, 60]], box(60, 28), [[0, 0], [66, 0], [14, 52]], round(17, 24, 17, 17), box(34, 34)];
(async () => {
  globalThis.postMessage = () => {};
  const L = path.join(__dirname, '../lib/sparrow/'), mod = await import(pathToFileURL(L + 'sparrow_web.js').href);
  await mod.default({ module_or_path: fs.readFileSync(L + 'sparrow_web_bg.wasm') });
  const cases = [];
  for (const s of ['L', 'U', 'round', 'wavy', 'slanted', 'hole', 'zones']) for (const [spacing, margin, placement] of [[2, 2, 'gravity'], [6, 0, 'gravity-y'], [3, 12, 'gravity']]) cases.push([s + ' ' + spacing + '/' + margin + ' ' + placement, [s, s, s, s], spacing, margin, placement, 5]);
  cases.push(['mixed', ['L', 'small', 'round', 'big', 'big', 'U'], 2, 2, 'gravity', 9], ['mixed along y', ['round', 'small', 'zones', 'big', 'wavy'], 4, 6, 'gravity-y', 7], ['too little sheet', ['L', 'small'], 2, 2, 'gravity', 24]);
  const [a, of] = (process.argv[2] || '1/1').split('/').map(Number);
  let better = 0, runs = 0;
  for (const [name, sh, spacing, margin, placement, copies] of cases.filter((_, i) => i % of === a - 1)) {
    const names = [...new Set(sh)], types = parts.map((r) => ({ rings: [r], area: 1500, orient: { rotations: null, flip: true, grain: null } })), instances = [];
    types.forEach((_, t) => { for (let k = 0; k < copies; k++) instances.push({ id: instances.length, t, area: 1500 }); });
    const cfg = { spacing, margin, rotations: 4, trueShape: true, tolerance: 0.1, placement, sparrow: true, sets: false, patterns: false }, job = { types, instances, counts: types.map(() => copies), sheets: names.map((k) => SHEETS[k]), queue: sh.map((k) => names.indexOf(k)), cfg };
    const core = Core.create(job), start = core.evaluate(instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), job.queue);
    check(SB.modeOf(job).mode === 'multi', name + ': sparrow is used', JSON.stringify(SB.modeOf(job)));
    for (const msg of [{ layout: start, bestFitness: start.fitness, seconds: 2.5 }, { layout: null, seconds: 2.5 }]) {
      const out = [], i = SB.solveAll(job, core, mod, Object.assign({ seed: '3', sheetQueue: job.queue }, msg), (m) => out.push(m.result)), what = name + (msg.layout ? ' from the layout' : ' from nothing');
      runs++;
      check(!i.error && i.seen > 0, what + ': it runs', JSON.stringify(i));
      check(!Object.keys(i.rejected).some((k) => k !== 'not better'), what + ': nothing refused', JSON.stringify(i.rejected), i.tried);
      if (msg.layout && out.length) better++;
      for (const l of out) check(l.sheets.reduce((s, x) => s + x.placements.length, 0) + l.unplaced.length === instances.length, what + ': every part once');
      if (name === 'too little sheet' && msg.layout) check(start.unplaced.length > 0 && (!out.length || out.at(-1).unplaced.length <= start.unplaced.length), what + ': no more parts without a place', start.unplaced.length, out.length && out.at(-1).unplaced.length);
      if (process.env.LOG) console.log(what.padEnd(40), 'start', start.sheets.length + '/' + start.unplaced.length, start.fitness.toFixed(3), 'now', out.length ? out.at(-1).sheets.length + '/' + out.at(-1).unplaced.length + ' ' + out.at(-1).fitness.toFixed(3) : '-', 'seen', i.seen, JSON.stringify(i.rejected));
    }
  }
  console.log(bad ? bad + ' of ' + n + ' checks FAILED' : 'sparrow-shapes: ' + n + ' checks ok, ' + better + ' of ' + runs / 2 + ' layouts made better');
  process.exit(bad ? 1 : 0);
})();
