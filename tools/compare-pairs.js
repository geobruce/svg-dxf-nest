// node tools/compare-pairs.js [01,02,03,04,stairs] [milliseconds]
const fs = require('node:fs');
const Zip = require('../js/zip');
const Shapes = require('../js/shapes');
const parse = require('../js/import-dxf');
const Core = require('../js/nest-core');
const Lab = require('../js/search-lab');
const Bench = require('./sparrow-bench');

async function load(name) {
  if (name==='stairs') {
    const files = await Zip.read(fs.readFileSync('debug/nest-debug-20261220-131302.zip'));
    const job = JSON.parse(new TextDecoder().decode(files.find(f=>f.name==='job.json').data));
    Object.assign(job.cfg,{sets:false,geometrySeed:true,preRotate:true,largestFirst:false});
    return job;
  }
  const dir = +name>=6 ? 'debug/cutnest-trials-2/' : 'debug/cutnest-trials/';
  const file = fs.readdirSync(dir).find(f=>f.startsWith(name+'-') && f.endsWith('.dxf'));
  if (!file) throw Error('Missing trial '+name+' in '+dir+' (quote comma-separated names in PowerShell)');
  const {parts} = Shapes.buildParts(parse(fs.readFileSync(dir+file,'utf8')).contours,{joinTolerance:0.05});
  const types = parts.map(p=>({rings:[p.outer],area:p.area,orient:{flip:true}}));
  const cfg = {spacing:2,margin:2,tolerance:0.3,rotations:4,preRotate:true,edgeAlign:true,
    placement:'gravity',trueShape:true,sets:false,partInPart:false,patterns:false,snug:false,
    largestFirst:false,geometrySeed:true};
  return {cfg,types,instances:types.map(({area},id)=>({id,t:id,area})),counts:types.map(()=>1),
    queue:Array(10).fill(0),sheets:[{bbW:3050,bbH:1525,area:3050*1525,rings:[[[0,0],[3050,0],[3050,1525],[0,1525]]]}]};
}

async function main() {
  const names = (process.argv[2]||'01,02,03,04,stairs').split(',');
  for (const name of names) {
    const job = await load(name);
    for (const mode of (process.argv[4]||'base,pitch,exchange,both,portfolio').split(',')) {
      if (!['base','pitch','exchange','both','portfolio'].includes(mode)) throw Error('Unknown mode '+mode);
      const data = structuredClone(job);
      Object.assign(data.cfg,{pairPortfolio:mode==='portfolio',pitchPairs:['pitch','both'].includes(mode),
        exchangeGroups:['exchange','both'].includes(mode),pairTimeMs:Number(process.argv[3]||19000)});
      const start = Date.now(), core = Core.create(data), lab = await Lab.evaluator(Core,data,core);
      const order = data.instances.map(({id,t,area})=>({id,t,area,r:core.nOri[t]>1?1:0})).sort((a,b)=>b.area-a.area);
      let hit;
      const l = lab.evaluate(order,data.queue,null,false,null,false,true,v=>{
        if (!hit && v.sheets.length<=9 && name==='stairs') hit=Date.now()-start;
      });
      const ms = Date.now()-start;
      const check = Bench.validate(job,l,0.01);
      if (!check.ok || l.unplaced.length) process.exitCode = 1;
      const right = Math.max(...l.sheets.at(-1).placements.flatMap(p=>{
        const a=p.angle*Math.PI/180;
        return job.types[p.t].rings[0].map(([x,y])=>p.x+(p.flip?-x:x)*Math.cos(a)-y*Math.sin(a));
      }));
      console.log(name,mode,l.sheets.length,right.toFixed(2),ms,hit||'-',check.ok && !l.unplaced.length,Bench.validate(job,l,0).ok);
      fs.writeFileSync('benchmark/pair-'+name+'-'+mode+'.json',JSON.stringify({l,ms,hit,right,check}));
    }
  }
}
if (require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});

module.exports = {load};
