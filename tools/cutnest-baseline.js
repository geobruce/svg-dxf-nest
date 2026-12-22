// node tools/cutnest-baseline.js [01,02,...] [timeout per trial in ms] [--portfolio]
const { spawnSync } = require('node:child_process');
const Core = require('../js/nest-core');
const { load } = require('./compare-pairs');
const { validate } = require('./sparrow-bench');
const portfolio = process.argv.includes('--portfolio');

async function trial(id) {
  const start = Date.now();
  const job = await load(id);
  if (portfolio) Object.assign(job.cfg, { pairPortfolio: true, pairTimeMs: 2000 });
  const core = Core.create(job);
  const order = job.instances.map(p => ({ ...p, r: core.nOri[p.t] > 1 ? 1 : 0 }))
    .sort((a, b) => b.area - a.area || a.id - b.id);
  const lab = portfolio ? await require('../js/search-lab').evaluator(Core, job, core) : null;
  const layout = lab ? lab.evaluate(order, job.queue, null, false, null, false, true) :
    core.evaluate(order, job.queue);
  const check = validate(job, layout, 0);
  const placements = layout.sheets.flatMap(sheet => sheet.placements);
  const ids = [...placements.map(p => p.id), ...layout.unplaced];
  if (ids.length !== job.instances.length || new Set(ids).size !== job.instances.length ||
      ids.some(id => !job.instances[id]) ||
      placements.some(p => job.instances[p.id]?.t !== p.t)) {
    check.ok = false;
    check.errors.push('Placement IDs and types do not match the input');
  }
  return {
    id, status: 'evaluated', parts: job.instances.length, placed: placements.length,
    unplaced: layout.unplaced.length, sheets: layout.sheets.length,
    lastRight: check.perSheet.at(-1)?.used ?? null, strict: check.ok,
    minDistance: check.minDistance, errors: check.errors, ms: Date.now() - start
  };
}

if (process.argv[2] === '--trial') {
  const id = process.argv[3];
  trial(id).then(row => console.log(JSON.stringify(row))).catch(error => {
    const status = error.message.startsWith(`Missing trial ${id} in `) ? 'missing' : 'error';
    console.log(JSON.stringify({ id, status, error: error.message }));
    process.exitCode = 1;
  });
} else {
  const args = process.argv.slice(2).filter(arg => arg !== '--portfolio');
  const ids = args[0]?.split(',') ??
    Array.from({ length: 19 }, (_, i) => String(i + 1).padStart(2, '0'));
  const timeout = Number(args[1] ?? (portfolio ? 12000 : 5000));
  if (!Number.isSafeInteger(timeout) || timeout <= 0) throw Error('Expected a positive timeout in milliseconds');
  for (const id of ids) {
    const childArgs = [__filename, '--trial', id];
    if (portfolio) childArgs.push('--portfolio');
    const child = spawnSync(process.execPath, childArgs, { encoding: 'utf8', timeout });
    const output = child.stdout?.trim();
    const row = output ? JSON.parse(output) : {
      id, status: child.error?.code === 'ETIMEDOUT' ? 'timeout' : 'error',
      error: child.error?.code === 'ETIMEDOUT' ? `Trial exceeded ${timeout} ms` :
        child.error?.message ?? (child.stderr?.trim() || 'Trial produced no result')
    };
    console.log(JSON.stringify(row));
    if (row.error || !row.strict || row.unplaced) process.exitCode = 1;
  }
}
