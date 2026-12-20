// node tools/order-beam.js [fu jakobs1 ...]
// Offline experiment inspired by PackingSolver's irregular tree search.
// Rank complete greedy rollouts, branching on the next distinct part type.
// No production settings or layouts are changed.
const path = require('path');
const C = require('./esicup-convert');
const { validate, verdict } = require('./esicup-bench');
const NestCore = require('../js/nest-core');
const GA = require('../js/ga');

// Match the benchmark runner's seeded GA, without compaction or patterns.
function genetic(job, cfg, counts, budget) {
  const original = Math.random;
  let seed = initialSeed, best = null;
  try {
    Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const core = NestCore.create({ ...job, types: structuredClone(job.types), cfg, counts });
    const ga = new GA(job.instances, { rotations: cfg.rotations, population: 10, mutation: 10 });
    for (let k = 0; k < budget; k++) {
      if (ga.population.every(p => p.fitness !== undefined)) {
        if (ga.trivial) break;
        ga.next();
      }
      const ind = ga.population.find(p => p.fitness === undefined);
      const order = ind.order.map(id => ({ id, t: job.instances[id].t, r: ind.rot[id] || 0 }));
      const layout = core.evaluate(order, job.queue);
      ind.fitness = layout.fitness;
      if (!best || layout.fitness < best.fitness) best = layout;
    }
    return best;
  } finally { Math.random = original; }
}

function compare(name, width = 3, depth = 4) {
  const src = C.loadSource(name);
  const job = C.jobFor(src, path.resolve(__dirname, '..'), { symmetry: false });
  if (job.problems.length) throw Error(job.problems.join('\n'));
  const counts = job.types.map(() => 0);
  for (const p of job.instances) counts[p.t]++;
  // Reserve 0.02 mm for rounding. Validate against the original zero-clearance polygons.
  const cfg = { ...job.cfg, spacing: 0.02, margin: 0.02, sets: false, patterns: false, largestFirst: false, snug: false };
  let start = performance.now();
  const core = NestCore.create({ ...job, types: structuredClone(job.types), cfg, counts });
  let evaluations = 0;
  function score(order) {
    evaluations++;
    const layout = core.evaluate(order, job.queue);
    return { order, layout, fitness: layout.fitness };
  }
  const initial = score(job.instances.map(p => ({ ...p, r: 0 })).sort((a, b) => b.area - a.area));
  let beam = [initial];
  for (let i = 0; i < Math.min(depth, initial.order.length); i++) {
    const next = [];
    for (const node of beam) {
      const seen = new Set();
      for (let j = i; j < node.order.length && seen.size < width; j++) {
        const t = node.order[j].t;
        if (seen.has(t)) continue;
        seen.add(t);
        if (i === j) next.push(node);
        else {
          const order = node.order.slice();
          order.splice(i, 0, order.splice(j, 1)[0]);
          next.push(score(order));
        }
      }
    }
    beam = next.sort((a, b) => a.fitness - b.fitness).slice(0, width);
  }
  const beamMs = performance.now() - start;
  // Same number of complete placements, including the area seed. Use a fresh cache.
  const budget = evaluations;
  start = performance.now();
  const control = NestCore.create({ ...job, types: structuredClone(job.types), cfg, counts });
  let seed = initialSeed - 1, best = null;
  for (let k = 0; k < budget; k++) {
    const order = initial.order.slice();
    if (k) for (let i = order.length - 1; i > 0; i--) {
      seed = seed * 16807 % 2147483647;
      const j = Math.floor(seed / 2147483647 * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const layout = control.evaluate(order, job.queue);
    if (!best || layout.fitness < best.fitness) best = layout;
  }
  console.log(name, budget, 'evaluations each, beam', Math.round(beamMs), 'ms, shuffle', Math.round(performance.now() - start), 'ms');
  const ga = genetic(job, cfg, counts, budget);
  for (const [label, node] of [['area', initial], ['shuffle', { layout: best }], ['GA', { layout: ga }], ['beam', beam[0]]]) {
    const v = validate(job, node.layout, src.sheetW, src.sheetH);
    if (!v.valid) process.exitCode = 1;
    console.log(label, v.placed + '/' + job.instances.length, v.length.toFixed(2), 'mm', verdict(v));
  }
}
const args = process.argv.slice(2);
const seedArg = args.find(a => a.startsWith('--seed='));
const initialSeed = seedArg ? Number(seedArg.slice(7)) : 1001;
if (!Number.isInteger(initialSeed) || initialSeed < 2 || initialSeed >= 2147483647) throw Error('Invalid seed');
const names = args.includes('all') ? C.NAMES : args.filter(a => a !== seedArg);
for (const name of names.length ? names : ['fu', 'jakobs1', 'albano']) compare(name);
