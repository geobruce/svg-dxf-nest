/* Parts locked in place: no-cut zones for the engine, parts like all others in the layout people see. */
'use strict';
const assert = require('assert'), Core = require('../js/nest-core'), Locks = require('../js/locks');
const box = (w, h, x, y) => { x = x || 0; y = y || 0; return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; }, area = (r) => Math.abs(r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
const near = (a, b, t, m) => assert.ok(Math.abs(a - b) <= t, `${m}: ${a} ${b}`);
const sum = (z) => z.reduce((s, r) => s + area(r), 0);
{ // zones: a part with a hole in pieces without holes, that leave the hole open
  const z = Locks.sheetZones([], [[box(100, 100, 50, 50), box(40, 40, 80, 80)]], 0, 0).keepouts;
  near(sum(z), 10000 - 1600, 6, 'area'); assert.ok(z.length >= 2);
  // parts 10 apart, zones 25: the engine gets 10, the zone is 15 larger; and the other way around
  const at = [box(10, 10, 100, 100)], lk = [[box(50, 50, 300, 200)]], a = Locks.sheetZones(at, lk, 10, 25), b = Locks.sheetZones(at, lk, 10, 4);
  assert.strictEqual(a.gap, 10); near(sum(a.keepouts), 100 + 600 + Math.PI * 225 + 2500, 3, 'zone');
  assert.strictEqual(b.gap, 5); near(sum(b.keepouts), 100 + 2500 + 1000 + Math.PI * 25, 1, 'locked part');
}
/* a job as buildJob makes it, with these locks */
const PARTS = [{ id: 11, outer: box(200, 200), holes: [box(120, 120, 40, 40)], qty: 1 }, { id: 12, outer: box(90, 60), holes: [], qty: 14 }, { id: 13, outer: [[0, 0], [150, 0], [0, 110]], holes: [], qty: 6 }];
function jobOf(locks, spacing, zoneGap) {
  const sheetDefs = [], groups = [...new Set(locks.map((l) => l.n))], count = new Map(), qty = 3;
  for (const l of locks) count.set(l.item, (count.get(l.item) || 0) + 1);
  for (const n of groups) sheetDefs.push({ holder: 'r1', n, locked: locks.filter((l) => l.n === n), qty: 1 });
  if (qty > groups.length) sheetDefs.push({ holder: 'r1', qty: qty - groups.length });
  const types = PARTS.map((p) => ({ rings: [p.outer].concat(p.holes), area: area(p.outer) - p.holes.reduce((s, h) => s + area(h), 0), orient: { rotations: null, flip: false, grain: null } })), instances = [];
  PARTS.forEach((p, t) => { for (let k = count.get(p.id) || 0; k < p.qty; k++) instances.push({ id: instances.length, t }); });
  let id = instances.length, gap = zoneGap;
  const free = id;
  for (const s of sheetDefs) {
    const l = (s.locked || []).map((p) => Object.assign({ t: PARTS.findIndex((q) => q.id === p.item) }, p)), z = Locks.sheetZones([], l.map((p) => Locks.place(types[p.t].rings, p)), spacing, zoneGap);
    s.zones = z.keepouts; if (locks.length) gap = z.gap;
    if (l.length) { s.lockedBox = Locks.box(l.map((p) => Locks.place([PARTS[p.t].outer], p)[0])); s.locked = l.map((p) => ({ id: id++, t: p.t, angle: p.angle, flip: p.flip, x: p.xi / 1000, y: p.yi / 1000, xi: p.xi, yi: p.yi, locked: true })); }
  }
  const sheets = sheetDefs.map((s) => ({ rings: [box(500, 400)], area: 200000, bbW: 500, bbH: 400, keepouts: s.zones.length ? s.zones : undefined })), queue = [].concat(...sheetDefs.map((s, i) => Array(s.qty).fill(i)));
  const counts = types.map((_, t) => instances.filter((i) => i.t === t).length), cfg = { spacing, margin: 10, keepoutGap: gap, rotations: 4, trueShape: true, tolerance: 0.1, placement: 'gravity', sets: false, patterns: false };
  return { types, sheets, queue, instances, counts, cfg, sheetDefs, partItems: PARTS, free, total: id };
}
const mic = (sheets) => sheets.map((s) => ({ si: s.si, placements: s.placements.map((p) => Object.assign({}, p, { x: p.xi, y: p.yi })) })); // (the engine takes microns)
const nest = (job) => { const core = Core.create(job); return { core, layout: core.evaluate(job.instances.map((i) => ({ id: i.id, t: i.t, r: 0 })), job.queue) }; };
const pose = (l) => l.sheets.map((s) => s.placements.map((p) => [p.t, p.angle, p.xi, p.yi].join(' ')).sort());
for (const [spacing, zoneGap] of [[6, 6], [6, 20], [10, 2], [0, 0]]) {
  const job = jobOf([], spacing, zoneGap), { layout } = nest(job), name = spacing + '/' + zoneGap;
  assert.strictEqual(Locks.full(layout, job), layout); assert.strictEqual(Locks.bare(layout, job), layout);
  assert.strictEqual(layout.unplaced.length, 0);
  // lock some parts of the first sheet: the same layout passes the engine's check as a layout of the new job
  const some = new Set(layout.sheets[0].placements.filter((_, i) => i % 3 === 0).map((p) => p.id)), pick = (p) => some.has(p.id);
  const locks = Locks.from(layout, job, pick), next = jobOf(locks, spacing, zoneGap), start = Locks.carry(layout, job, next, pick), core = Core.create(next);
  assert.strictEqual(locks.length, some.size); assert.strictEqual(next.free, job.total - some.size); assert.strictEqual(next.total, job.total);
  const res = core.adoptLayout(mic(start.sheets), start.unplaced, next.queue, { checkMode: 'keep' });
  assert.ok(res, name + ' the layout stays: ' + core.adoptWhy());
  const seen = Locks.full(res, next);
  assert.deepStrictEqual(pose(seen), pose(layout), name + ' same layout'); assert.strictEqual(seen.sheets[0].placements.filter((p) => p.locked).length, some.size);
  assert.deepStrictEqual(pose(Locks.bare(seen, next)), pose(res)); assert.strictEqual(Locks.full(seen, next), seen);
  // a new search leaves them where they are, and what it makes is a valid layout with them as parts
  const again = Locks.full(nest(next).layout, next), check = Core.create(job), ids = job.counts.map((c, t) => job.counts.slice(0, t).reduce((a, b) => a + b, 0));
  const plain = check.adoptLayout(again.sheets.map((s) => ({ si: 0, placements: s.placements.map((p) => ({ id: ids[p.t]++, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi })) })), again.unplaced, job.queue, { checkMode: 'keep' });
  assert.ok(plain, name + ' no overlap with the locked parts: ' + check.adoptWhy());
  // unlock all: back to the first job
  const none = () => false, back = Locks.carry(seen, next, job, none);
  assert.deepStrictEqual(Locks.from(seen, next, none), []); assert.ok(check.adoptLayout(mic(back.sheets), back.unplaced, job.queue, { checkMode: 'keep' }), name + ' unlocked');
  // a sheet with locked parts only stays part of the layout; the search starts without it
  const all = (p, k) => k === 0, j3 = jobOf(Locks.from(layout, job, all), spacing, zoneGap), s3 = Locks.carry(layout, job, j3, all), f3 = Locks.full({ sheets: s3.sheets, unplaced: s3.unplaced }, j3);
  assert.strictEqual(f3.sheets.length, layout.sheets.length); assert.strictEqual(f3.sheets[0].placements.length, layout.sheets[0].placements.length); assert.deepStrictEqual(f3.at, s3.sheets.map((_, i) => i + 1));
}
{ // the hole of a locked part takes other parts
  const one = [{ item: 11, holder: 'r1', n: 0, angle: 0, flip: false, xi: 20000, yi: 20000 }], job = jobOf(one, 5, 5), f = Locks.full(nest(job).layout, job);
  assert.ok(f.sheets[0].placements.some((p) => { if (p.locked) return false; const b = Locks.box(Locks.place([PARTS[p.t].outer], p)); return b.x0 >= 65 - 0.01 && b.y0 >= 65 - 0.01 && b.x1 <= 175.01 && b.y1 <= 175.01; }), 'a part in the hole');
}
{ // a lone "free" region over a no-cut zone (the convolution folding back) and zones closer than half the spacing: nothing over a zone
  let x = 7;
  const rnd = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296, hits = (a, b) => a[0] < b[2] - 0.06 && b[0] < a[2] - 0.06 && a[1] < b[3] - 0.06 && b[1] < a[3] - 0.06, bb = (r) => { const q = Locks.box([r]); return [q.x0, q.y0, q.x1, q.y1]; };
  for (let n = 0; n < 60; n++) {
    const kos = Array.from({ length: 6 }, () => box(30 + rnd() * 120, 30 + rnd() * 90, rnd() * 400, rnd() * 300)), T = [box(90, 60), box(40, 130)];
    const core = Core.create({ types: T.map((r) => ({ rings: [r], area: area(r), orient: { rotations: null, flip: false, grain: null } })), counts: [8, 6], sheets: [{ rings: [box(500, 400)], area: 200000, bbW: 500, bbH: 400, keepouts: kos }], cfg: { spacing: [2, 6, 10][n % 3], margin: 10, keepoutGap: [0, 4, 10][(n / 3 | 0) % 3], rotations: 4, trueShape: true, tolerance: 0.1, placement: 'gravity', sets: false, patterns: false } });
    const L = core.evaluate(Array.from({ length: 14 }, (_, id) => ({ id, t: id < 8 ? 0 : 1, r: 0 })), [0, 0, 0]);
    for (const s of L.sheets) for (const p of s.placements) for (const z of kos) assert.ok(!hits(bb(Locks.place([T[p.t]], p)[0]), bb(z)), 'a part over a no-cut zone, job ' + n);
  }
}
console.log('locks: ok');
