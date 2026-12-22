const assert = require('node:assert/strict');
const NestCore = require('../js/nest-core');
const rect = (x,y,w,h) => [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const sheet = { rings:[rect(0,0,120,120)], area:14400, bbW:120, bbH:120 };
const frame = { rings:[rect(0,0,100,100),rect(20,20,60,60).reverse()], area:6400 };
const corner = { rings:[[[0,0],[100,0],[100,20],[20,20],[20,100],[0,100]]], area:3600 };
const insert = { rings:[rect(0,0,40,40)], area:1600 };
const placements = [10000,40000].map((x,id) => ({ id, t:id, x, y:x, angle:0, flip:false }));
function reuse(host, changes) {
  const cfg = { trueShape:true, partInPart:true, rotations:4, margin:2, spacing:2, ...changes };
  const core = NestCore.create({ types:[host,insert], sheets:[sheet], counts:[1,1], cfg });
  return core.adoptLayout([{ si:0, placements }], [], [0], { checkMode:true });
}
assert.ok(reuse(frame, {}));
assert.equal(reuse(frame, { partInPart:false }), null);
assert.equal(reuse(frame, { spacing:12 }), null);
assert.equal(reuse(frame, { margin:12 }), null);
assert.ok(reuse(corner, { partInPart:false }));
assert.equal(reuse(corner, { trueShape:false }), null);
console.log('OK restart validation');
