const assert = require('node:assert/strict');
const NestCore = require('../js/nest-core');
const rect = (w,h) => [[0,0],[w,0],[w,h],[0,h]];
const shape = (w,h) => ({ rings:[rect(w,h)], area:w*h, bbW:w, bbH:h });
const cfg = { spacing:1, margin:1, rotations:1, tolerance:0.1 };
const part = (id,x,y) => ({ id, t:id, r:0, xi:x*1000, yi:y*1000 });

{
  const types = [shape(20,90),shape(85,90)];
  const core = NestCore.create({ types, sheets:[shape(100,100)], cfg });
  const sheets = [0,1].map(id => ({ si:0, placements:[part(id,1,1)] }));
  const r = core.compact({ sheets }, [0,0], 0);
  assert.equal(r.sheets.at(-1).placements[0].id,0);
  assert.equal(sheets[0].placements[0].id,0);
}

// A centred plate leaves two strips too thin for the bar. A no-cut
// zone near one corner can rule out the usual left or top alignment.
for (const vertical of [false,true]) for (const reverse of [false,true]) {
  const box = (w,h) => vertical ? shape(h,w) : shape(w,h);
  const types = [box(70,95), box(25,80)];
  const sheets = [shape(100,100),shape(100,100)];
  if (reverse) sheets[0].keepouts = [rect(5,5).map(([x,y]) =>
    vertical ? [y+88,x+2] : [x+2,y+88])];
  const core = NestCore.create({ types, sheets, cfg });
  const plate = vertical ? part(0,1,15) : part(0,15,1);
  const layout = { sheets:[{ si:0, placements:[plate] },{ si:1, placements:[vertical ? part(1,19,74) : part(1,74,19)] }] };
  layout.fitness = core.compact(layout,[0,1],0).fitness;
  const improvements = [];
  const result = core.compact(layout,[0,1],1000,r => improvements.push(r));
  assert.equal(improvements[0].sheets.length,1);
  assert.equal(result.sheets.length,1);
  const ps = result.sheets[0].placements.slice().sort((a,b) => a.id-b.id);
  assert.deepEqual(ps.map(p => p.id),[0,1]);
  const axis = vertical ? 'y' : 'x';
  assert.ok(reverse ? ps[0][axis] >= 27 : Math.abs(ps[0][axis] - 1) < 0.1);
  assert.ok(Math.abs(ps[1][axis] - (reverse ? 1 : 72)) < 0.1);
  assert.equal(plate[axis+'i'],15000);
}

// Neither strip fits directly. Exchanging a 43 mm strip for a 35 mm
// strip reduces the used width of the final sheet by 8 mm.
{
  const types = [53,35,20,43].map(w => shape(w,95));
  const core = NestCore.create({ types, sheets:[shape(100,100)], cfg });
  const layout = { sheets:[
    { si:0, placements:[part(0,1,1),part(1,55.1,1)] },
    { si:0, placements:[part(2,1,1),part(3,22.1,1)] }
  ] };
  const initial = JSON.stringify(layout);
  const baseline = core.compact(layout,[0,0],0);
  const result = core.compact(layout,[0,0],1000);
  assert.ok(result.exchanges > 0);
  assert.ok(result.fitness < baseline.fitness);
  assert.equal(JSON.stringify(layout),initial);
  assert.deepEqual(result.sheets.map(s => s.placements.map(p => p.id).sort()),[[0,3],[1,2]]);
}
console.log('OK four-way compaction and exchanges');
