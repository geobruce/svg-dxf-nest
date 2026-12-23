// the contact-scored beam filler (js/tight-fill.js, cfg.tightFill): node test/tight-fill.test.js
const assert = require('node:assert');
const Core = require('../js/nest-core');
const Tight = require('../js/tight-fill');
const Fill = require('../js/sheet-fill');
const Bench = require('../tools/sparrow-bench');

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const SHEET = { bbW: 600, bbH: 400, area: 240000, rings: [rect(600, 400)] };
const area = (r) => Math.abs(r.reduce((s, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return s + x * v - u * y; }, 0)) / 2;
function job(cfg, extra) {
  // L shapes, triangles and rectangles: a little under three sheets
  const shapes = [[[0, 0], [300, 0], [300, 90], [90, 90], [90, 260], [0, 260]], [[0, 0], [280, 0], [0, 200]], rect(190, 150), rect(120, 80)];
  const counts = [4, 6, 4, 8];
  const types = shapes.map((r) => ({ rings: [r], area: area(r), orient: { flip: false } }));
  const instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t, area: types[t].area }); });
  return Object.assign({ cfg: Object.assign({ spacing: 2, margin: 2, rotations: 4, tolerance: 0.3, placement: 'gravity', trueShape: true, sets: false, partInPart: false, patterns: false, snug: false }, cfg),
    types, counts, instances, queue: Array(8).fill(0), sheets: [SHEET] }, extra);
}
function random(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; }
function oneSheet(data, si, pool, opts) {
  const core = Core.create(structuredClone(data)), filler = Tight.create(Core, data, core);
  const gen = filler.fill(pool || data.instances, si, Object.assign({ rnd: random(1) }, opts));
  let r;
  do r = gen.next(); while (!r.done);
  return { core, filler, found: r.value };
}
const text = (found) => found.map((f) => f.placed.map((p) => [p.id, p.x, p.y, p.angle, +p.flip].join(',')).join(';')).join('|');

// one sheet: every candidate is valid on the true outlines and holds no part twice
{
  const data = job();
  const { core, filler, found } = oneSheet(data, 0);
  assert.ok(found.length && filler.calls > 0);
  for (const f of found) {
    assert.strictEqual(new Set(f.placed.map((p) => p.id)).size, f.placed.length);
    for (const p of f.placed) assert.strictEqual(data.instances[p.id].t, p.t);
    assert.ok(core.fitSheet(f.placed, 0, { counts: data.counts }), core.adoptWhy());
  }
  assert.ok(found.every((f, i) => !i || f.value <= found[i - 1].value), 'best first');
  const used = found[0].placed.reduce((n, p) => n + data.types[p.t].area, 0) / SHEET.area;
  assert.ok(used > 0.7, 'sheet filled ' + used);
  assert.strictEqual(text(oneSheet(data, 0).found), text(found));
  console.log('one sheet: valid, repeatable,', (100 * used).toFixed(0) + '% full');
}

// limits: a grain, a part that may not turn, mirrored parts, a no-cut zone, holes
{
  const data = job({ partInPart: true }, { sheets: [{ bbW: 700, bbH: 420, area: 294000, rings: [rect(700, 420)], keepouts: [[[300, 0], [340, 0], [340, 120], [300, 120]]], grain: 0 }], queue: [0, 0, 0, 0, 0] });
  data.types[1].orient = { grain: 0, flip: false };
  data.types[0].orient = { rotations: 1, flip: false };
  data.types[3].orient = { flip: true };
  data.types[2] = { rings: [rect(190, 150), [[25, 25], [25, 125], [165, 125], [165, 25]]], area: 190 * 150 - 140 * 100, orient: { flip: false } };
  data.instances = data.instances.map((p) => ({ ...p, area: data.types[p.t].area }));
  const { core, found } = oneSheet(data, 0);
  for (const f of found) {
    assert.ok(core.fitSheet(f.placed, 0, { counts: data.counts }), core.adoptWhy());
    for (const p of f.placed) {
      if (p.t === 0) assert.strictEqual(p.angle, 0, 'does not turn');
      if (p.t === 1) assert.ok(p.angle % 180 === 0, 'grain kept');
      if (p.t !== 3) assert.ok(!p.flip, 'not mirrored');
    }
  }
  console.log('grain, fixed part, mirrored parts, no-cut zone, holes: kept');
}

// jobs it is not for
assert.strictEqual(Tight.create(Core, job({ trueShape: false }), Core.create(job({ trueShape: false }))), null);
assert.strictEqual(Fill.create(Core, job({ tightFill: true }, { queue: [0] }), Core.create(job()), [0], {}), null);
console.log('declines unsupported jobs');

// inside the sheet-by-sheet filling, in the first pass too: valid, every part once, same seed same layout
for (const mode of ['all', 'back']) {
  const data = job({ tightFill: true, tightMode: mode });
  const solve = () => {
    const search = Fill.create(Core, data, Core.create(structuredClone(data)), data.queue, { seed: 1, evals: 200 });
    while (!search.run(7));
    return search;
  };
  const s = solve(), l = s.best;
  assert.strictEqual(l.unplaced.length, 0);
  assert.deepStrictEqual(l.sheets.flatMap((x) => x.placements.map((p) => p.id)).sort((a, b) => a - b), data.instances.map((p) => p.id));
  const strict = Bench.validate(data, l, 0.01);
  assert.ok(strict.ok, strict.errors.join('; '));
  if (mode === 'all') assert.ok(s.stats.tight > 0, 'the beam was used');
  const poses = (v) => v.sheets.map((x) => x.placements.map((p) => [p.id, p.xi, p.yi, p.angle, +p.flip].join(',')).join(';')).join('|');
  assert.strictEqual(poses(solve().best), poses(l));
  console.log('in the sheet filling (' + mode + '): valid, repeatable,', l.sheets.length, 'sheets');
}
console.log('tight-fill: ok');
