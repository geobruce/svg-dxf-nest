// Compare equal post-processing budgets on the same saved solver result.
const fs=require('node:fs');
const Core=require('../js/nest-core');
const Lab=require('../js/search-lab');
const {load}=require('./compare-pairs');
const {validate}=require('./sparrow-bench');
async function main() {
  for (const id of process.argv.slice(2)) {
    const job=await load(id);
    const {l}=JSON.parse(fs.readFileSync('benchmark/pair-'+id+'-portfolio.json'));
    const width=layout=>Math.max(...layout.sheets.at(-1).placements.flatMap(p=>{
      const a=p.angle*Math.PI/180;
      return job.types[p.t].rings[0].map(([x,y])=>p.x+(p.flip?-x:x)*Math.cos(a)-y*Math.sin(a));
    }));
    const rows=[];
    for (const mode of ['original','interlock','redistribute','combined']) {
      const data=structuredClone(job);
      data.cfg.interlock=['interlock','combined'].includes(mode);
      data.cfg.redistribute=['redistribute','combined'].includes(mode);
      const exact=Core.create(data);
      const order=data.instances.map(({id,t,area})=>({id,t,area,r:exact.nOri[t]>1?1:0})).sort((a,b)=>b.area-a.area);
      const start=Date.now();
      const v=Lab.extend(Core,data,exact,l,order,data.queue,start+9000);
      const ms=Date.now()-start, check=validate(job,v,0);
      if (!check.ok || v.unplaced.length) throw Error(id+' '+mode+' '+check.errors);
      rows.push({mode,ms,right:width(v),l:v});
    }
    console.log(id,rows.map(r=>r.l.sheets.length+'/'+Math.round(r.right)).join(' '));
    fs.writeFileSync('benchmark/extend-'+id+'.json',JSON.stringify(rows));
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
