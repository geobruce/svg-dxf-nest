const fs=require('node:fs'),{load}=require('./compare-pairs'),live=require('./nest-live');
const Core=require('../js/nest-core'),Lab=require('../js/search-lab');
async function run(){
 const jobs=await live.initial();
 for(const id of process.argv.slice(2)){
  const start=Date.now(),j=jobs.find(j=>j.id===id),data=await load(id),exact=Core.create(data);
  const base=JSON.parse(fs.readFileSync('benchmark/protected-layouts/'+j.best.key)).l;
  let record=j.best;
  function offer(l){
    const m=live.measure(data,l);
    if(!m || !live.better(m,record))return;
    record=m;
    fs.writeFileSync('benchmark/column-'+id+'.json',JSON.stringify({l,ms:Date.now()-start}));
    console.log(id,'new best',m,Date.now()-start);
  }
  Lab.packEnd(exact,data,base,data.queue,start+4000,offer);
  for(let i=0;i<6 && Date.now()<start+65000;i++){
    data.cfg.rectSeed=123+i;
    data.cfg.pitchPairs=true;
    const l=Lab.reserveColumn(Core,data,exact,data.instances,data.queue,Date.now()+8500,offer,record.sheets,i);
    console.log(id,i,l&&live.measure(data,l),Date.now()-start);
    if(!l)break;
  }
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});
