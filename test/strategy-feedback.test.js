const assert = require('node:assert/strict');
const Sep = require('../js/separate');
const rect=(w,h)=>[[0,0],[w,0],[w,h],[0,h]];
const job={
  cfg:{largestFirst:true,sets:false,margin:0,rotations:4,spacing:1,trueShape:true},
  types:[{rings:[rect(60,40)],area:2400},{rings:[rect(30,8)],area:240}],
  instances:Array.from({length:8},(_,id)=>({id,t:id<4?0:1})),
  sheets:[{rings:[rect(100,100)],area:10000,bbW:100,bbH:100}],
  queue:[0,0,0,0,0]
};
const sheet = ids=>({si:0,bb:{minX:0,minY:0,maxX:60000,maxY:40000},placements:
  ids.map((id,i)=>({...job.instances[id],angle:0,flip:false,xi:0,yi:i*10000}))});
const layout={sheets:[[0],[1],[2],[3],[4,5,6,7]].map(sheet),unplaced:[],fitness:50000};
let time=0, accepted=false;
const hooks={best:()=>({layout}),offer:()=>accepted,post:()=>{},pump:()=>{},
  cap:()=>1,now:()=>time,seed:()=>42,strategyHistory:new Map()};
const driver=Sep.createDriver(job,hooks);
const ws=[{index:0,busy:false}];
driver.pump(ws);
const task=ws[0].sep;
assert.ok(task.quick);
assert.equal(task.variant,'pair');
const key=Sep._strategyKey(job,task,true);
assert.equal(key,'quick/slender/pair');
assert.equal(Sep._strategyKey(job,{...task,extras:[0]},true),'quick/compact/pair');
const holed = structuredClone(job);
holed.types[1].rings.push(rect(1,1));
assert.equal(Sep._strategyKey(holed,task,true),'quick/slender/pair');
const frame = structuredClone(job);
frame.types[1].rings.push(rect(20,4));
assert.equal(Sep._strategyKey(frame,task,true),'quick/frame/pair');
driver.onMessage(ws,ws[0],{type:'improve',result:{fitness:49000}});
time=250;
driver.onMessage(ws,ws[0],{type:'separated',ok:true});
const history=hooks.strategyHistory;
assert.equal(history.get(key).wins,0); // a competing worker already beat this result
assert.equal(history.get(key).trials,1);
assert.ok(driver.hasWork(ws));
assert.equal(history.get(key).trials,1); // queries must not train the scheduler
driver.pump(ws);
assert.notEqual(ws[0].sep.variant,'pair');
const learned=Sep._strategyKey(job,ws[0].sep,true);
accepted=true;
driver.onMessage(ws,ws[0],{type:'improve',result:{fitness:49000}});
time=460;
driver.onMessage(ws,ws[0],{type:'separated',ok:true});
assert.equal(history.get(learned).wins,1);
const resumed=Sep.createDriver(job,hooks);
resumed.pump(ws);
assert.equal(Sep._strategyKey(job,ws[0].sep,true),learned);
assert.equal(Sep.createDriver(job,{...hooks,strategyHistory:undefined}).memory.history.size,0);
console.log('OK strategy feedback, stale outcomes, resume and isolation');
