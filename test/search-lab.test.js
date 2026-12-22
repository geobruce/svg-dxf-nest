const assert = require('node:assert/strict');
const Lab = require('../js/search-lab');
const Core = require('../js/nest-core');
const Sep = require('../js/separate');
const Bench = require('../tools/sparrow-bench');
const rect = (w,h) => [[0,0],[w,0],[w,h],[0,h]];
const poly = r => r.map(([X,Y])=>({X,Y}));
async function main() {
  // A proposal can graze one edge and be translated, but cannot violate both.
  const proposal = (width, angle = 0) => {
    const data = { cfg:{margin:2}, types:[{rings:[rect(width,10)]}],
      sheets:[{bbW:100,bbH:100,rings:[rect(100,100)]}] };
    const placement = {id:0,t:0,angle,flip:false,xi:1996,yi:2000};
    return Lab.verify({adoptLayout: ss => ss[0].placements[0]},
      {sheets:[{si:0,placements:[placement]}]}, [0], data);
  };
  assert.equal(proposal(96.008), null);
  assert.equal(proposal(96).x, 2000);
  assert.equal(proposal(96,90).y, 2000);
  const clip = await Lab.clipper();
  const a = poly(rect(90,80)), b = poly(rect(50,80));
  const area = paths => paths.reduce((acc,p)=>acc+p.reduce((s,q,i)=>{
    const next = p[(i+1)%p.length];
    return s+(q.X*next.Y-q.Y*next.X)/2;
  },0),0);
  for (const [op,expected] of [4000,7200,3200,3200].entries())
    assert.equal(area(clip([a],[b],op)),expected);
  assert.equal(area(clip([a,b.slice().reverse()],[],1,2)),3200);

  const buffer = Lab.allocate(), first = Lab.cache(buffer), second = Lab.cache(buffer);
  const A = {t:1}, B = {t:2,angle:90,flip:false};
  first.entry(A,B,1).write([a]);
  assert.deepEqual(second.entry(A,B,1).read(),[a]);
  assert.equal(second.entry(A,B,3).read(),undefined);
  assert.equal(second.entry(A,{...B,flip:true},1).read(),undefined);
  first.entry(A,B,1).write([b]);
  assert.deepEqual(second.entry(A,B,1).read(),[a]);
  const peer = Lab.cache(null);
  Lab.cache(null,m=>peer.receive(m)).entry(A,B,1).write([b]);
  assert.deepEqual(peer.entry(A,B,1).read(),[b]);

  const J = { types:[{rings:[rect(30,40)], area:1200}], counts:[4],
    sheets:[{rings:[rect(100,100)],bbW:100,bbH:100,area:10000}],queue:[0,0,0,0,0],
    cfg:{trueShape:true,sets:false,margin:2,spacing:2,rotations:4,patterns:false,
      progressive:true,clipper2:true,shareNfp:true,persistentRepair:true},
    instances:Array.from({length:4},(_,id)=>({id,t:0,area:1200})) };
  const sharedNfp = Lab.allocate();
  const boxes = structuredClone(J);
  boxes.types = [{rings:[rect(96,47)],area:4512}];
  boxes.cfg = {spacing:2,margin:2,geometrySeed:true,rotations:4,sets:false,
    trueShape:true,preRotate:true,placement:'gravity',pairTimeMs:100};
  boxes.queue = [0,0];
  const boxSearch = await Lab.evaluator(Core,boxes,Core.create(boxes));
  const packed = boxSearch.evaluate(boxes.instances,boxes.queue,null,false,null,false,true);
  assert.equal(packed.sheets.length,2);
  assert.equal(packed.unplaced.length,0);
  assert(Bench.validate(boxes,packed,0).ok);
  const pocket = structuredClone(boxes);
  pocket.types = [
    {rings:[[[0,0],[96,0],[96,96],[76,96],[76,20],[20,20],[20,96],[0,96]]],area:4960},
    {rings:[rect(52,74)],area:3848}
  ];
  pocket.counts=[1,1];
  pocket.queue=[0];
  pocket.instances=[{id:0,t:0,r:0},{id:1,t:1,r:0}];
  const notchSearch = await Lab.evaluator(Core,pocket,Core.create(pocket));
  const nested = notchSearch.evaluate(pocket.instances,pocket.queue,null,false,null,false,true);
  assert.equal(nested.unplaced.length,0);
  assert(Bench.validate(pocket,nested,0).ok);
  // Matching tooth pitches can make useful pairs across different lengths.
  const rails = structuredClone(J);
  const lengths = [8,8,7,7];
  rails.types = lengths.map((n,i)=>{
    const base=132+i*6, w=n*307;
    const ring=[[0,0],[w,0],[w,base]];
    for(let k=n;k>0;k--) ring.push([(k-0.55)*307,base+178],[(k-1)*307,base]);
    return {rings:[ring],area:w*(base+89),orient:{flip:true}};
  });
  rails.cfg = {trueShape:true,spacing:2,margin:2,rotations:4,preRotate:true,
    sets:true,pairSingles:true,pitchPairs:true,setLevels:1,snug:false};
  rails.counts = lengths.map(()=>1);
  rails.instances = lengths.map((n,id)=>({id,t:id,r:0}));
  rails.sheets = [{rings:[rect(3050,600)],bbW:3050,bbH:600,area:1830000}];
  const plan = Core.create(structuredClone(rails)).setPlan(rails.counts);
  assert.equal(plan.length,2);
  for (const {slots:[a,b]} of plan) assert.notEqual(lengths[a],lengths[b]);
  Object.assign(rails.cfg,{sets:false,geometrySeed:true,pairTimeMs:1500});
  const portfolio = await Lab.evaluator(Core,rails,Core.create(rails));
  const offers = [];
  const winner = portfolio.evaluate(rails.instances,rails.queue,null,false,null,false,true,v=>offers.push(v));
  assert.equal(winner.sheets.length,2);
  assert(Bench.validate(rails,winner,0.01).ok);
  assert(offers.length && offers.every((v,i)=>!i || v.fitness<offers[i-1].fitness));
  const locking = structuredClone(rails);
  Object.assign(locking.cfg,{sets:true,pairSingles:true,pitchPairs:false,interlock:true});
  const locks = Core.create(locking).setPlan(rails.counts);
  assert.deepEqual(locks.flatMap(g=>g.slots).sort(),[0,1,2,3]);
  // Release two inserts on separate sheets and refill from the same pool.
  const refillJob=structuredClone(boxes);
  refillJob.types=[{rings:[rect(30,40)],area:1200}];
  const plannerCore=Core.create(refillJob);
  const startLayout=plannerCore.adoptLayout([[0,1],[2,3]].map(ids=>({si:0,
    placements:ids.map((id,i)=>({id,t:0,x:3000+i*33000,y:3000,angle:0,flip:false}))})),[],[0,0]);
  const refill=plannerCore.refillPlan(startLayout,new Set([2,3]),[0,0]);
  for (const ids of [[2,3],[3,2]]) {
    const v=refill(ids.map(id=>({id,t:0,r:0})),startLayout);
    assert.equal(v.sheets.length,1);
    assert(Bench.validate(refillJob,v,0).ok);
  }
  assert.equal(startLayout.sheets.length,2);
  // Two distinct one-offs can make a narrow rectangular block. A grain
  // restriction removes the corresponding member from the pairing pool.
  const triangles = {
    ...structuredClone(J), counts:[1,1],
    types:[60,59].map(w=>({rings:[[[0,0],[w,0],[0,20]]],area:w*10})),
    instances:[0,1].map(id=>({t:id,id,r:1})),
    cfg:{trueShape:true,sets:false,geometrySeed:true,preRotate:true,rotations:4,margin:2,spacing:2}
  };
  const planner = structuredClone(triangles);
  Object.assign(planner.cfg,{sets:true,pairSingles:true,setLevels:1});
  assert.equal(Core.create(structuredClone(planner)).setPlan([1,1]).length,1);
  planner.types[0].orient = {grain:0};
  assert.equal(Core.create(planner).setPlan([1,1]).length,0);
  const original = Core.create(triangles);
  const paired = await Lab.evaluator(Core,triangles,original);
  const result = paired.evaluate(triangles.instances,triangles.queue,null,false,null,false,true);
  assert.equal(result.sheets.length,1);
  assert(Bench.validate(triangles,result,0.01).ok);
  assert.equal(triangles.types.length,2);
  const cachedJob = structuredClone(triangles);
  Object.assign(cachedJob.cfg,{sets:true,pairSingles:true,setLevels:1,snug:false});
  const cachedCore = Core.create(cachedJob);
  for (const rotation of [0,1,0]) {
    const sequence = triangles.instances.map(p=>({...p,r:rotation}));
    const fresh = Core.create(structuredClone({...triangles,cfg:cachedJob.cfg}));
    assert.deepEqual(cachedCore.evaluate(sequence,triangles.queue),fresh.evaluate(sequence,triangles.queue));
  }
  for (let i=0;i<2;i++) {
    const data = {...structuredClone(J),sharedNfp};
    const core = Core.create(data), lab = await Lab.evaluator(Core,data,core);
    const layout = lab.evaluate(J.instances.map(p=>({...p,r:0})),J.queue);
    assert.equal(layout.unplaced.length,0);
    assert(Bench.validate(J,layout,0.01).ok);
    if (i) assert(lab.shared.counters.hits>0);
  }
  const pl = (id,x) => ({id,t:0,angle:0,flip:false,r:0,xi:x*1000,yi:5000,x,y:5});
  const layout = {fitness:1e10,unplaced:[],sheets:[[pl(0,5),pl(1,45)],[pl(2,5)],[pl(3,5)]].map(placements=>({si:0,placements}))};
  // Rebuild only the two trailing sheets. The validated result must
  // preserve the first sheet and every instance, even with corner details.
  {
    const job = structuredClone(J);
    job.cfg.placement = 'gravity';
    job.types[0].rings = [[[0,0],[30,0],[30,39],[29,40],[0,40]]];
    job.types[0].area = 1199.5;
    const exact = Core.create(job);
    const combined = Lab.packEnvelope(exact,job,layout,job.queue,2,Date.now()+150);
    assert(combined);
    assert.equal(combined.sheets.length,2);
    assert.deepEqual(combined.sheets[0].placements.map(p=>[p.id,p.xi,p.yi]),[[0,5000,5000],[1,45000,5000]]);
    assert(Bench.validate(job,combined,0).ok);
    assert.deepEqual(combined.sheets.flatMap(s=>s.placements.map(p=>p.id)).sort(),[0,1,2,3]);
    const invalid = structuredClone(layout);
    invalid.sheets[2].placements[0].id = 2;
    assert(!Lab.packEnvelope(exact,job,invalid,job.queue,2,Date.now()+50));
    invalid.sheets[2].si = 1;
    assert(!Lab.packEnvelope(exact,job,invalid,job.queue,2,Date.now()+50));
    assert(!Lab.packEnvelope(exact,job,layout,job.queue,2,Date.now()-1));
  }
  const task = {kind:'global',k:2}, core = Core.create(J);
  const msg = {task,layout,ms:200,seed:1,sheetQueue:J.queue};
  let time=0;
  const paused = Sep.run(core,J,msg,()=>assert.fail('premature result'),()=>time+=300);
  assert.equal(paused.state.pending.length,1);
  task.state = structuredClone(paused.state);
  const results = [];
  const resumed = Sep.run(core,J,{...msg,ms:1500},m=>results.push(m.result));
  assert(resumed.ok,resumed.error);
  assert.equal(results.at(-1).sheets.length,2);
  assert(Bench.validate(J,results.at(-1),0.01).ok);
  console.log('Search lab: clipping, shared and transferred cache, tiers and resumed repair passed');
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
