const assert = require('node:assert/strict');
const Core = require('../js/nest-core');
const Geo = require('../js/geometry');
const { validate } = require('../tools/sparrow-bench');
const { load } = require('../tools/compare-pairs');

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const options = { spacing: 2, margin: 2, tolerance: 0.3, rotations: 4, trueShape: true,
  sets: true, setLevels: 1, setBudget: 1, pairSingles: true, pocketAssembly: true };

function fixture(fillerWidth) {
  const host = [[0, 0], [180, 0], [180, 110], [150, 110], [150, 30], [105, 30],
    [105, 110], [75, 110], [75, 30], [30, 30], [30, 110], [0, 110]];
  const types = [host, rect(fillerWidth, 140)].map(ring => ({
    rings: [ring], area: Math.abs(Geo.area(ring)), orient: { flip: true }
  }));
  return {
    cfg: { ...options }, types, counts: [1, 2],
    instances: [0, 1, 1].map((t, id) => ({ id, t, area: types[t].area, r: 0 })),
    queue: [0], sheets: [{ rings: [rect(350, 220)], bbW: 350, bbH: 220, area: 350 * 220 }]
  };
}

async function main() {
  const job = fixture(35);
  const assembly = Core.create(structuredClone(job));
  assert.deepEqual(assembly.setPlan(job.counts).map(p => p.slots), [[0, 1, 1]]);
  const layout = assembly.evaluate(job.instances, job.queue);
  assert.equal(layout.unplaced.length, 0);
  assert.deepEqual(validate(job, layout, 0).errors, []);
  const placements = layout.sheets[0].placements;
  assert.ok(placements.every(p => p.gs === placements[0].gs && p.g === placements[0].g));

  const receivingCore = Core.create(structuredClone(job));
  const adopted = receivingCore.adopt(placements.map(p => ({ ...p, x: p.xi, y: p.yi })),
    job.queue, { prev: layout });
  assert.ok(adopted, receivingCore.adoptWhy());
  assert.ok(adopted.sheets[0].placements.every(p => p.gs === placements[0].gs));
  assert.deepEqual(validate(job, adopted, 0).errors, []);

  const tooWide = fixture(42);
  assert.deepEqual(Core.create(tooWide).setPlan(tooWide.counts), []);
  const disabled = fixture(35);
  disabled.cfg.pocketAssembly = false;
  assert.deepEqual(Core.create(disabled).setPlan(disabled.counts), []);

  // The public paired path must also try the ordinary eight-vertex U after
  // the rectangle search has already delivered a multi-sheet incumbent.
  const simple = fixture(35);
  const u = [[0,0],[100,0],[100,110],[75,110],[75,30],[25,30],[25,110],[0,110]];
  simple.types[0] = {rings:[u],area:Math.abs(Geo.area(u))};
  simple.counts = [2,1];
  simple.instances = [0,0,1].map((t,id)=>({id,t,r:0,area:simple.types[t].area}));
  simple.sheets = [{rings:[rect(115,190)],bbW:115,bbH:190,area:115*190}];
  simple.queue = [0,0,0];
  Object.assign(simple.cfg, {sets:false,geometrySeed:true,preRotate:true,placement:'gravity'});
  delete simple.cfg.pocketAssembly;
  const engines = [];
  const observed = { create(data) { const core=Core.create(data); engines.push(core); return core; } };
  const lab = await require('../js/search-lab').evaluator(observed,simple,Core.create(simple));
  const result = lab.evaluate(simple.instances,simple.queue,null,false,null,false,true);
  assert.ok(engines.some(e=>e.stats.pocketAssemblies));
  assert.equal(result.unplaced.length,0);
  assert.ok(validate(simple,result,0).ok);
  console.log('OK pocket assembly, strict clearance and adoption');
  if (!process.argv.includes('--stairs')) return;
  const staircase = await load('stairs');
  Object.assign(staircase.cfg, options, { preRotate: true });
  const core = Core.create(staircase);
  const sets = core.setPlan(staircase.counts);
  assert.ok(sets.some(set => set.slots[0] === 6 && set.slots.length >= 2));
  console.log('OK rounded staircase pockets');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
