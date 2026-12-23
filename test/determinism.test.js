// The paired search must give the same layout for the same job and seed, also on a loaded machine.
// node test/determinism.test.js   (child mode: node test/determinism.test.js --child gussets 3)
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');

if (process.argv[2] === '--child') {
  const Core = require('../js/nest-core'), Lab = require('../js/search-lab'), Bench = require('../tools/sparrow-bench');
  (async () => {
    const [name, seed] = process.argv.slice(3);
    const job = Bench.jobOf(name);
    Object.assign(job.cfg, { seed: +seed, pairPortfolio: true, pairTimeMs: 1500, sets: false, trueShape: true, geometrySeed: true, preRotate: true, rotations: 4, placement: 'gravity' });
    const core = Core.create(job), lab = await Lab.evaluator(Core, job, core);
    const order = job.instances.map(({ id, t, area }) => ({ id, t, area, r: core.nOri[t] > 1 ? 1 : 0 })).sort((a, b) => b.area - a.area || a.id - b.id);
    const l = lab.evaluate(order, job.queue, null, false, null, false, true);
    console.log(JSON.stringify({ sheets: l.sheets.length, fitness: l.fitness, off: Core.measureOffcut(job, l).area.toFixed(3),
      layout: l.sheets.map(s => s.placements.map(p => [p.id, p.xi, p.yi, p.angle, +p.flip].join(',')).join(';')).join('|') }));
  })().catch(e => { console.error(e); process.exit(1); });
} else {
  const run = (name, seed) => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [__filename, '--child', name, seed], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    c.stdout.on('data', d => out += d);
    c.on('exit', code => code ? reject(Error('child failed')) : resolve(JSON.parse(out.trim().split('\n').pop())));
  });
  (async () => {
    for (const name of ['gussets']) {
      const a = await run(name, 3);
      const burners = [0, 1, 2, 3, 4, 5].map(() => spawn(process.execPath, ['-e', 'for(;;){}'], { stdio: 'ignore' }));
      let b;
      try { b = await run(name, 3); } finally { burners.forEach(x => x.kill()); }
      assert.deepEqual(b, a, name + ': a loaded machine changed the layout');
      const c = await run(name, 4);
      console.log(name, 'same layout twice (one run under 6 CPU burners):', a.sheets, 'sheets, offcut', a.off, 'mm2; seed 4 gives', c.sheets, 'sheets', c.layout === a.layout ? '(same)' : '(different layout)');
    }
    console.log('determinism test passed');
  })().catch(e => { console.error(e); process.exit(1); });
}
