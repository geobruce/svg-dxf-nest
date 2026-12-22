// Run from the project root. Only the dashboard and numerical results are served.
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {fork}=require('node:child_process');
const {labels,reference,polygons,width}=require('./read-cutnest');
const {load}=require('./compare-pairs');
const {validate}=require('./sparrow-bench');
const history='benchmark/live-nest.jsonl';
const archive='benchmark/protected-layouts';
function protect(id,row){
  fs.mkdirSync(archive,{recursive:true});
  const json=JSON.stringify(row);
  const key=id+'-'+require('node:crypto').createHash('sha256').update(json).digest('hex')+'.json';
  const file=path.join(archive,key);
  if(!fs.existsSync(file)) {
    const tmp=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,json);
    fs.renameSync(tmp,file);
  }
  return key;
}
function checked(job,best){
  const row=JSON.parse(fs.readFileSync(path.join(archive,best.key)));
  const m=measure(job,row.l);
  if(!m || m.sheets!==best.sheets || Math.abs(m.mm-best.mm)>0.001)
    throw Error('Protected layout failed verification '+best.key.slice(0,2));
  return row;
}
function measure(job,l) {
  if(!l?.sheets?.length || l.unplaced?.length) return;
  const ps=l.sheets.flatMap(s=>s.placements);
  if(ps.length!==job.instances.length || new Set(ps.map(p=>p.id)).size!==ps.length ||
    ps.some(p=>job.instances[p.id]?.t!==p.t) || !validate(job,l,0).ok) return;
  const mm=width(polygons(job,l));
  if(Number.isFinite(mm)) return {mm,sheets:l.sheets.length};
}
function better(a,b) {
  return !b || a.sheets<b.sheets || a.sheets===b.sheets && a.mm<b.mm-0.001;
}
async function initial(){
  const jobs=[];
  for(const dir of ['debug/cutnest-trials/','debug/cutnest-trials-2/finished/'])
  for(const name of fs.readdirSync(dir).filter(n=>/^\d\d_.*\.zip$|^\d\d_SHEET_.*\.dxf$/i.test(n)).sort()){
    const id=name.slice(0,2),job=await load(id),ref=await reference(dir,name,job);
    const j={id,label:labels[+id-1],target:{mm:width(ref),sheets:ref.length},points:[]};
    let champion,record;
    function consider(row,m){
      if(m && better(m,record)){champion=row;record=m}
    }
    const files=['pair-'+id+'-base','pair-'+id+'-pitch','pair-'+id+'-exchange','pair-'+id+'-both','extend-'+id,'pair-'+id+'-portfolio',
      ...['best','block','anneal','lock'].map(x=>x+id)];
    for(const key of files.filter(k=>fs.existsSync('benchmark/'+k+'.json')).sort((a,b)=>
      fs.statSync('benchmark/'+a+'.json').mtimeMs-fs.statSync('benchmark/'+b+'.json').mtimeMs)){
      const v=JSON.parse(fs.readFileSync('benchmark/'+key+'.json'));
      for(const row of Array.isArray(v)?v:[v]){
        const m=measure(job,row.l);
        consider(row,m);
        if(m) add(j,{...m,mode:row.mode||key,saved:true});
      }
    }
    const live='benchmark/live-best-'+id+'.json';
    const backups=fs.existsSync(archive)?fs.readdirSync(archive).filter(k=>k.startsWith(id+'-')&&k.endsWith('.json')).map(k=>path.join(archive,k)):[];
    if(fs.existsSync(live))backups.push(live);
    for(const file of backups){
      const row=JSON.parse(fs.readFileSync(file));
      consider(row,measure(job,row.l));
    }
    if(!champion)throw Error('Missing valid layout for '+id);
    j.best={...record,key:protect(id,champion),seed:champion.seed??champion.i};
    checked(job,j.best);
    jobs.push(j);
  }
  if(jobs.length!==17) throw Error('Expected 17 CutNest jobs');
  if(fs.existsSync(history)) for(const line of fs.readFileSync(history,'utf8').trim().split('\n').filter(Boolean)){
    const p=JSON.parse(line);
    const j=jobs.find(j=>j.id===p.id);
    if(better(p,j.best))throw Error('Missing record layout for '+p.id);
    j.points.push(p);
  }
  return jobs;
}
function add(j,p){j.points.push(p);if(better(p,j.best))j.best=p}
function scheduler(jobs){
  const last=new Map();
  let turn=0;
  return ()=>{
    const ranked=jobs.filter(j=>!better(j.best,j.target)).sort((a,b)=>
      (b.best.sheets-b.target.sheets)-(a.best.sheets-a.target.sheets) ||
      (b.best.mm-b.target.mm)-(a.best.mm-a.target.mm));
    const drift=j=>j.points.at(-1).mm-j.best.mm;
    const winners=jobs.filter(j=>better(j.best,j.target)).sort((a,b)=>drift(b)-drift(a));
    const pool=turn%5===0 && winners.length ? winners :
      turn%5===4 ? ranked : ranked.slice(0,3);
    const j=pool.sort((a,b)=>(last.get(a.id)||0)-(last.get(b.id)||0))[0];
    last.set(j.id,++turn);
    return j;
  };
}
async function serve(){
  const jobs=await initial();
  const state={jobs,status:'Ready',revision:0,started:Date.now()};
  const wins=()=>jobs.filter(j=>better(j.best,j.target)).length;
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    if(req.url==='/results'){
      res.setHeader('Content-Type','application/json');
      return res.end(JSON.stringify({...state,wins:wins()}));
    }
    if(req.url!=='/'){res.writeHead(404);return res.end()}
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end(fs.readFileSync(path.join(__dirname,'nest-live.html')));
  });
  server.listen(8790,'127.0.0.1',()=>{
    console.log('http://127.0.0.1:8790/');
    if(process.argv.includes('--view')) return;
    const worker=fork(__filename,['--worker']);
    const pick=scheduler(jobs);
    const attempts=new Map(jobs.map(j=>[j.id,j.points.filter(p=>!p.saved).length]));
    function next(){
      state.revision++;
      if(wins()>=9){state.status='Goal reached';worker.disconnect();return}
      const j=pick(),index=attempts.get(j.id);
      attempts.set(j.id,index+1);
      const won=better(j.best,j.target);
      state.status=(won?'Rechecking ':'Testing ')+j.id+' · '+j.label;
      state.active=j.id;
      worker.send({id:j.id,index,best:j.best,replay:won && j.points.filter(p=>p.recheck).length%2===0,won});
    }
    worker.on('message',p=>{
      if(p.error){console.error(p.error);state.error=p.error}
      else {
        const j=jobs.find(j=>j.id===p.id);
        fs.appendFileSync(history,JSON.stringify(p)+'\n');
        add(j,p);
        console.log(p.id,p.mode,p.mm.toFixed(2),wins()+'/17');
      }
      next();
    });
    worker.on('exit',()=>{state.active=null;state.revision++;if(wins()<9)state.status='Search stopped'});
    next();
  });
}
async function trial({id,index,best,replay,won}){
  const Core=require('../js/nest-core'),Lab=require('../js/search-lab');
  const job=await load(id),data=structuredClone(job),start=Date.now();
  const saved=checked(job,best);
  const seed=replay ? best.seed??2 : 100+index;
  const simple=data.types.every(t=>[4,8].includes(t.rings[0].length));
  Object.assign(data.cfg,{rectSeed:seed,pitchPairs:index%2===0,exchangeGroups:index%3!==0,
    pairPortfolio:false,pairTimeMs:11000});
  const c=Core.create(data);
  let candidate,score;
  function offer(v){
    const m=measure(job,v);
    if(m && better(m,score)){score=m;candidate=v}
  }
  let mode;
  if(!simple && index%2===0 && data.types.some(t=>t.rings[0].length===4)){
    mode='Partial refill';
    const base=saved.l;
    let rnd=seed;
    const random=()=>((rnd=(Math.imul(rnd,1664525)+1013904223)>>>0)/4294967296);
    let current=base;
    for(let k=0;k<12 && Date.now()<start+11000;k++){
      const parts=current.sheets.flatMap((s,i)=>s.placements.filter(p=>
        i===current.sheets.length-1 || data.types[p.t].rings[0].length===4 && random()<0.25));
      const refill=c.refillPlan(current,new Set(parts.map(p=>p.id)),data.queue);
      for(let i=0;i<60 && Date.now()<start+11000;i++){
        const order=parts.map(p=>({id:p.id,t:p.t,r:Math.floor(random()*c.nOri[p.t]),
          key:job.types[p.t].area*(0.2+random())})).sort((a,b)=>b.key-a.key);
        const v=refill(order,{fitness:Infinity});
        if(v && (!score || v.sheets.length<score.sheets || v.sheets.length===score.sheets &&
            width(polygons(job,v))<score.mm)) offer(v);
      }
      if(score && better(score,best))current=candidate;
    }
  } else if(simple){
    mode=replay?'Seed replay':'Rectangle search';
    offer(Lab.rectangleSearch(c,data,data.instances,data.queue,start+(replay?19000:12000),offer));
  } else if(index%3===0 && !['03','14','17'].includes(id)){
    mode='Interlocking blocks';
    data.cfg.anneal=true;
    offer(Lab.blockSearch(Core,data,c,data.instances,data.queue,start+11000,offer));
  }
  if(!candidate){
    mode='Paired search';
    let rnd=seed;
    const random=()=>((rnd=(Math.imul(rnd,1664525)+1013904223)>>>0)/4294967296);
    const order=data.instances.map(p=>({...p,r:Math.floor(random()*c.nOri[p.t]),key:p.area*(1+random()*0.32)})).sort((a,b)=>b.key-a.key);
    const lab=await Lab.evaluator(Core,data,c);
    offer(lab.evaluate(order,data.queue,null,false,null,false,true,offer));
  }
  if(!score)throw Error('No valid result for '+id+' seed '+seed);
  let key;
  if(better(score,best)){
    const row={l:candidate,seed,mode};
    key=protect(id,row);
    checked(job,{...score,key});
    const file='benchmark/live-best-'+id+'.json';
    fs.writeFileSync(file+'.tmp',JSON.stringify(row));
    fs.renameSync(file+'.tmp',file);
  }
  return {id,...score,mode,seed,key,recheck:!!won,at:Date.now(),ms:Date.now()-start};
}
if(process.argv.includes('--worker')){
  process.on('disconnect',()=>process.exit());
  process.on('message',async msg=>{
    try{process.send(await trial(msg))}catch(e){process.send({error:e.message})}
  });
}else if(require.main===module)serve().catch(e=>{console.error(e);process.exitCode=1});
module.exports={initial,measure,better,scheduler,trial};
