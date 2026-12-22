const assert = require('node:assert/strict');
const Sep = require('../js/separate');
const rect = (w,h) => [[0,0],[w,0],[w,h],[0,h]];
const notch = [[0,0],[100,0],[100,20],[20,20],[20,80],[100,80],[100,100],[0,100]];
const pose = (id,t,x,y) => ({id,t,xi:x*1000,yi:y*1000,angle:0,flip:false});
function score(ring, blocker, options={}) {
  const job = {
    cfg:{rotations:options.turns || 1,margin:0,partInPart:!!options.holes},
    sheets:[{rings:[rect(100,100)],grain:0}], instances:[{},{}],
    types:[{rings:[ring],orient:options.grain ? {grain:0} : {}},
      {rings:[rect(60,40)]}]
  };
  if (options.hole) job.types[0].rings.push(rect(80,60).map(([x,y])=>[x+10,y+20]).reverse());
  const layout={sheets:[{si:0,placements:[blocker]}]};
  const map=Sep._gapMaps(job,layout)[0];
  const p=pose(0,0,0,0);
  assert.equal(map(p),map(p));
  return map(p);
}
const block=pose(1,1,30,30);
assert.equal(score(notch,block).cost,0);
assert.deepEqual(score(rect(100,100),block).blockers,[1]);
assert.deepEqual(score(notch,pose(1,1,0,30)).blockers,[1]);
assert.equal(score(rect(100,100),block,{hole:true,holes:true}).cost,0);
assert.ok(score(rect(100,100),block,{hole:true}).cost>0);
const wall=pose(1,1,20,0);
assert.equal(score(rect(15,100),wall,{turns:4}).cost,0);
const bar=rect(100,35);
assert.equal(score(bar,pose(1,1,0,30),{turns:4}).angle,90);
assert.ok(score(bar,pose(1,1,0,30),{turns:4,grain:true}).cost>0);
assert.equal(score(rect(101,10),wall).cost,1);
console.log('OK outline gap maps');
