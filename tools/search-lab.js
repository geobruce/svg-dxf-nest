// node tools/search-lab.js job.zip [seconds] [workers] [seeds] [variants] [controls]
const fs = require('node:fs');
const Zip = require('../js/zip');
const Bench = require('./sparrow-bench');
const GA = require('../js/ga');
const flags = ['progressive','clipper2','shareNfp','persistentRepair'];
const variants = { baseline:[], ...Object.fromEntries(flags.map(f => [f,[f]])), all:flags };
Object.assign(variants, { aligned:[], edges:['geometrySeed','shareNfp'], pairs:['geometrySeed'], combined:[...flags,'geometrySeed'] });
async function main() {
  const [file, seconds='20', threads='8', count='1', names='*', controls='m-gussets,m-brackets'] = process.argv.slice(2);
  if (!file || ![seconds,threads,count].every(x=>Number.isSafeInteger(+x) && +x>0) || threads>64) throw Error('Expected job.zip, seconds, workers, seed count');
  const files = await Zip.read(fs.readFileSync(file));
  const source = JSON.parse(new TextDecoder().decode(files.find(f=>f.name==='job.json').data));
  if (source.cfg.seedDrawn && source.seeds?.length) throw Error('Remove the drawn seed before benchmarking');
  const race = names === 'race';
  const selected = race || names === '*' ? Object.keys(variants) : names.split(',');
  if (selected.some(n=>!variants[n])) throw Error('Unknown variant');
  const jobs = [['primary',source], ...controls.split(',').filter(n=>n && n!=='-').map(n=>[n,Bench.jobOf(n)])];
  const log = 'benchmark/lab-' + Date.now() + '.jsonl';
  console.log(log);
  let finalists = selected;
  for (const [name,sourceJob] of jobs) {
    if (sourceJob.sheets.some(s=>s.keepouts?.length || s.rings.length!==1 || s.rings[0].length!==4 ||
      s.rings[0].some(([x,y])=>(x!==0 && x!==s.bbW)||(y!==0 && y!==s.bbH)))) throw Error('Validator requires rectangular stock at the origin');
    const rows = [];
    const trials = name==='primary' || !race ? +count : 1;
    for (let i=0; i<trials; i++) {
      const current = i%2 ? finalists.slice().reverse() : finalists;
      for (const variant of current) {
        const job = structuredClone(sourceJob), seed = 1000+i, timings = [], caches = new Map();
        // Same loose-part setting for every variant. No stored layouts.
        Object.assign(job.cfg,{ sets:false, trueShape:true, largestFirst:false, seedDrawn:false });
        for (const f of [...flags,'geometrySeed']) job.cfg[f] = variants[variant].includes(f);
        if (['aligned','pairs','combined','edges'].includes(variant)) {
          const cfg = job.cfg;
          cfg.preRotate = true;
          if (variant==='edges') cfg.edgeAlign = true;
          for (const p of job.instances) {
            const {rings,orient} = job.types[p.t];
            p.nOri = GA.orientationCount(orient,cfg.rotations,rings,cfg.edgeAlign,GA.symmetryOpts(cfg));
            p.nBase = GA.baseCount(rings,orient,cfg.rotations,cfg.edgeAlign,GA.symmetryOpts(cfg));
          }
        }
        const r = await Bench.runOne(job,{ timeMs:+seconds*1000, threads:+threads, seed,
          adaptive:true, sparrow:true, separate:true, strictTime:true, onCache:(k,c)=>caches.set(k,c),
          onBest:(l,ms)=>{ if (!l.unplaced.length && ms<seconds*1000) timings.push([l,ms]); } });
        const l = r.layout, check = l && Bench.validate(job,l,0.01);
        const valid = !!check?.ok && !l.unplaced.length && !r.sp.failed;
        const hit = name==='primary' && timings.find(([x])=>x.sheets.length<=9 && Bench.validate(job,x,0.01).ok);
        const save = log.replace('.jsonl','-'+variant+'.json');
        if (hit && valid && !fs.existsSync(save))
          fs.writeFileSync(save,JSON.stringify({layout:hit[0],cfg:job.cfg,ms:hit[1],seed}));
        const total = field => [...caches.values()].reduce((s,c)=>s+c[field],0);
        const row = { name, variant, seed, seconds:+seconds, threads:+threads, valid,
          lastArea:l?.sheets.at(-1)?.placements.reduce((n,p)=>n+job.types[p.t].area,0),
          sheets:l?.sheets.length, missing:l?.unplaced.length, hitMs:hit?.[1]??null,
          minGap:check?.minDistance, strictValid:valid && Bench.validate(job,l,0).ok,
          errors:check?.errors, solverError:r.sp.failed, fitness:l?.fitness, evals:r.evals,
          firstMs:timings[0]?.[1], hits:total('hits'), writes:total('writes'), conflicts:total('races') };
        rows.push(row);
        fs.appendFileSync(log,JSON.stringify(row)+'\n');
        console.log(name, variant, seed, valid, row.sheets, row.missing, row.hitMs, row.evals, row.hits);
      }
      const rank = finalists.map(variant=>{
        const group = rows.filter(r=>r.variant===variant);
        return {variant,invalid:group.filter(r=>!r.valid).length, hits:group.filter(r=>r.hitMs!==null).length,
          sheets:group.reduce((s,r)=>s+(r.sheets??Infinity),0), fitness:group.reduce((s,r)=>s+(r.fitness??Infinity),0)};
      }).sort((a,b)=>a.invalid-b.invalid || b.hits-a.hits || a.sheets-b.sheets || a.fitness-b.fitness);
      console.log(name,'ranking',rank.map(r=>r.variant).join(' '));
      if (race && i===0 && name==='primary') {
        const winner = rank.find(r=>r.variant!=='baseline' && !r.invalid);
        if (!winner) throw Error('No valid challenger');
        finalists = ['baseline',winner.variant];
      }
    }
    if (name==='primary') for (const v of finalists) {
      const sample = rows.filter(r=>r.variant===v);
      const hits = sample.filter(r=>r.valid && r.hitMs!==null).length;
      console.log(v, hits+'/'+sample.length,'nine-sheet hits',sample.length>=10 && hits/sample.length>=0.8 ? 'target met' : 'target not established');
    }
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
