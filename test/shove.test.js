// parts put down by hand (js/shove.js): the part stays where it is put, the others make room, nothing is lost and nothing overlaps
const assert = require('assert');
const NestCore = require('../js/nest-core.js');
const Shove = require('../js/shove.js');
const rect = (w, h, x = 0, y = 0) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const type = (rings) => ({ rings, area: rings.reduce((s, r, i) => { let a = 0; r.forEach((p, j) => { const q = r[(j + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; }); return s + (i ? -1 : 1) * Math.abs(a / 2); }, 0) });
const cfg = { spacing: 2, margin: 5, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: false, sets: false, snug: false, preRotate: false };
function make(types, counts, w, h, nSheets, extra) {
  const sheets = [Object.assign({ rings: [rect(w, h)], area: w * h, bbW: w, bbH: h }, extra || {})], queue = new Array(nSheets).fill(0), instances = [];
  counts.forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
  const core = NestCore.create({ types, sheets, cfg, counts, seeds: [] });
  return { core, queue, instances, job: { types, sheets, cfg, instances, queue }, layout: core.evaluate(instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), queue) };
}
const all = (L) => L.sheets.flatMap((s) => s.placements.map((p) => p.id)).concat(L.unplaced).sort((a, b) => a - b);
const box = (J, p) => { const a = p.angle * Math.PI / 180, q = J.job.types[p.t].rings[0].map(([x, y]) => [(p.flip ? -x : x) * Math.cos(a) - y * Math.sin(a) + p.x, (p.flip ? -x : x) * Math.sin(a) + y * Math.cos(a) + p.y]); return [Math.min(...q.map((v) => v[0])), Math.min(...q.map((v) => v[1])), Math.max(...q.map((v) => v[0])), Math.max(...q.map((v) => v[1]))]; };
// rectangles only: the gap between every two parts, measured here and not by the engine
function clear(J, L) {
  for (const s of L.sheets) { const B = s.placements.map((p) => box(J, p)); for (let i = 0; i < B.length; i++) for (let j = 0; j < i; j++) { const g = Math.max(B[i][0] - B[j][2], B[j][0] - B[i][2], B[i][1] - B[j][3], B[j][1] - B[i][3]); assert(g > 1.98, 'gap ' + g); } }
}

// 1. a part of another sheet in the middle of a sheet with room: it stays there, the others move, all parts are kept
{
  const J = make([type([rect(60, 40)]), type([rect(50, 50)])], [9, 1], 300, 200, 3);
  const before = JSON.stringify(J.layout), id = J.layout.sheets[0].placements[4].id, t = J.layout.sheets[0].placements[4].t;
  const pose = { angle: 0, flip: false, x: 70000, y: 60000 };
  const r = Shove.insert(J.core, J.job, { layout: J.layout, sheetQueue: J.queue, k: 0, id, pose, ms: 3000, final: true });
  assert(r.ok, JSON.stringify(r.why));
  const p = r.layout.sheets[r.k].placements.find((q) => q.id === id);
  assert(Math.abs(p.xi - 70000) < 2 && Math.abs(p.yi - 60000) < 2 && p.t === t, 'it stays where it was put');
  assert.deepStrictEqual(all(r.layout), all(J.layout)); clear(J, r.layout);
  assert(r.moved.length > 0 && !r.moved.includes(id));
  assert.strictEqual(JSON.stringify(J.layout), before, 'the layout given is not changed');
  // half off the sheet: the nearest place inside the margin
  const e = Shove.insert(J.core, J.job, { layout: J.layout, sheetQueue: J.queue, k: 0, id, pose: { angle: 0, flip: false, x: 280000, y: 150000 }, ms: 3000, final: true });
  assert(e.ok); const b = box(J, e.layout.sheets[e.k].placements.find((q) => q.id === id));
  assert(b[2] <= 295.01 && b[3] <= 195.01 && b[2] > 290, 'moved inside: ' + b); clear(J, e.layout);
}
// 2. a full sheet: a small part gives way to the bigger one from the last sheet, and takes a place there
{
  const J = make([type([rect(43.5, 43.5)])], [5], 100, 100, 3);
  assert.strictEqual(J.layout.sheets.length, 2);
  const id = J.layout.sheets[1].placements[0].id;
  const live = Shove.insert(J.core, J.job, { layout: J.layout, sheetQueue: J.queue, k: 0, id, pose: { angle: 0, flip: false, x: 5000, y: 5000 }, ms: 300 });
  assert(!live.ok && live.why === 'full', 'no room without sending one away');
  const r = Shove.insert(J.core, J.job, { layout: J.layout, sheetQueue: J.queue, k: 0, id, pose: { angle: 0, flip: false, x: 5000, y: 5000 }, ms: 3000, final: true });
  // (the last sheet held only this part, so it is gone and there is nowhere to go: refused, nothing lost)
  assert(!r.ok && r.why === 'full');
  const K = make([type([rect(43.5, 43.5)])], [6], 100, 100, 3), id2 = K.layout.sheets[1].placements[0].id;
  const s = Shove.insert(K.core, K.job, { layout: K.layout, sheetQueue: K.queue, k: 0, id: id2, pose: { angle: 0, flip: false, x: 5000, y: 5000 }, ms: 3000, final: true });
  assert(s.ok && s.out.length === 1, 'one part changes places'); assert.deepStrictEqual(all(s.layout), all(K.layout)); clear(K, s.layout);
}
// 3. the queue: into a gap; into a sheet that has to be rearranged first; not at all
{
  // three strips spread out, so that no gap is wide enough for a fourth one
  const K = make([type([rect(40, 90)])], [4], 200, 100, 2);
  const P = (id, x) => ({ id, t: 0, angle: 0, flip: false, r: 0, x, y: 5, xi: x * 1000, yi: 5000 });
  const spread = K.core.adoptLayout([{ si: 0, placements: [P(0, 20), P(1, 80), P(2, 140)].map((p) => Object.assign(p, { x: p.xi, y: p.yi })) }, { si: 0, placements: [Object.assign(P(3, 10), { x: 10000, y: 5000 })] }], [], K.queue);
  assert(spread, K.core.adoptWhy());
  const r = Shove.queue(K.core, K.job, { layout: spread, sheetQueue: K.queue, k: 0, ids: [3], ms: 5000 });
  assert(r.ok && r.done[0] === 3 && r.layout.sheets.length === 1, 'rearranged: ' + r.why); assert.deepStrictEqual(all(r.layout), [0, 1, 2, 3]); clear(K, r.layout);
  const F = make([type([rect(43.5, 43.5)])], [5], 100, 100, 3);
  const n = Shove.queue(F.core, F.job, { layout: F.layout, sheetQueue: F.queue, k: 0, ids: [F.layout.sheets[1].placements[0].id], ms: 400 });
  assert(!n.ok && n.left.length === 1 && n.layout === F.layout);
}
// 4. a part that found no place (unplaced), and a frame with a part in its hole that moves as one piece
{
  const frame = type([rect(89, 89), rect(60, 60, 15, 15).reverse()]);
  const K = make([frame, type([rect(40, 40)]), type([rect(70, 88)])], [1, 1, 1], 300, 100, 2);
  const start = K.core.adoptLayout([{ si: 0, placements: [{ id: 0, t: 0, angle: 0, flip: false, x: 5000, y: 5000 }, { id: 1, t: 1, angle: 0, flip: false, x: 30000, y: 30000, member: true }] }], [2], K.queue);
  assert(start, K.core.adoptWhy());
  const r = Shove.insert(K.core, K.job, { layout: start, sheetQueue: K.queue, k: 0, id: 0, pose: { angle: 0, flip: false, x: 105000, y: 5000 }, ms: 3000, final: true });
  assert(r.ok, r.why);
  const g = r.layout.sheets[r.k].placements.find((p) => p.t === 0), d = r.layout.sheets[r.k].placements.find((p) => p.t === 1);
  assert(Math.abs(g.xi - 105000) < 60 && Math.abs(d.xi - g.xi - 25000) < 3, 'the part in the hole comes along');
  // the part that had no place yet
  const u = Shove.insert(K.core, K.job, { layout: r.layout, sheetQueue: K.queue, k: r.k, id: 2, pose: { angle: 0, flip: false, x: 90000, y: 5000 }, ms: 3000, final: true });
  assert(u.ok && !u.layout.unplaced.length, 'unplaced part put down'); assert.deepStrictEqual(all(u.layout), [0, 1, 2]);
}
const an = (() => { const J = make([type([rect(60, 40)])], [1], 300, 200, 1); return Shove.angles(J.core, J.job, { t: 0, si: 0 }).angles; })();
assert.deepStrictEqual(an.map((a) => a.angle), [0, 90]);
console.log('shove ok');
