// Blocks (filled holes) travel between workers by name, not by type number: a layout of one core is compacted by a core that
// made its set types in another order, and by one that made none; the contents stay in their hosts, every part once.
const path = require('path');
const NestCore = require('../js/nest-core.js');
const J = require(path.join(__dirname, 'fixtures', 'holes-rings-job.json'));
let bad = 0;
const fail = (...a) => { bad++; console.log('FAIL', ...a); };
const counts = J.types.map(() => 0);
for (const i of J.instances) counts[i.t]++;
const mk = () => NestCore.create({ types: J.types, sheets: J.sheets, cfg: Object.assign({}, J.cfg, { fillHoles: true }), seeds: [], counts });
const A = mk(), B = mk(), C = mk();
B.setPlan(counts.map((n) => Math.ceil(n / 2))); // other set types first: the numbers differ from A's
const order = J.instances.map((i) => ({ id: i.id, t: i.t, r: 0 })).sort((a, b) => J.types[b.t].area - J.types[a.t].area);
const L = A.evaluate(order, J.queue);
if (L.unplaced.length) fail('not all placed');
// contents of each block: the members' ids by the first member
const blocks = (lay) => { const m = new Map(); for (const s of lay.sheets) for (const p of s.placements) if (p.gs) { if (!m.has(p.g)) m.set(p.g, []); m.get(p.g).push(p.id); } return [...m.values()].map((v) => v.sort((a, b) => a - b).join(',')).sort().join(' '); };
const before = blocks(L);
if (!before) fail('no blocks');
for (const [name, core] of [['other numbers', B], ['no sets yet', C]]) {
  const copy = JSON.parse(JSON.stringify(L));
  const R = core.compact(copy, J.queue, 2500);
  const ids = new Set();
  for (const s of R.sheets) for (const p of s.placements) ids.add(p.id);
  if (ids.size !== J.instances.length) fail(name, 'parts', ids.size);
  if (R.fitness > L.fitness) fail(name, 'worse after compact');
  if (blocks(R) !== before) fail(name, 'blocks changed');
  // the true outlines are checked by adopt
  const ad = A.adopt(R.sheets[0].placements.map((p) => ({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi, member: p.gi > 0 })), J.queue, {});
  if (R.sheets.length !== 1 || !ad) fail(name, 'not valid:', A.adoptWhy());
  console.log(name, 'fitness', Math.round(L.fitness), '->', Math.round(R.fitness), 'valid', !!ad);
}
console.log(bad ? bad + ' failure(s)' : 'OK blocks');
process.exit(bad ? 1 : 0);
