const Geo = require('../js/geometry.js');
const NestCore = require('../js/nest-core.js');
const CL = require('../lib/clipper.js');
function rect(w,h){return [[0,0],[w,0],[w,h],[0,h]];}
function circle(r,n=48,cx=0,cy=0){const p=[];for(let i=0;i<n;i++){const a=2*Math.PI*i/n;p.push([cx+r*Math.cos(a),cy+r*Math.sin(a)]);}return p;}
const types=[
 {rings:[rect(100,50)]},
 {rings:[[[0,0],[80,0],[80,20],[20,20],[20,80],[0,80]]]},
 {rings:[circle(60), circle(45).reverse()]},  // ring with hole
 {rings:[circle(20)]},
];
types.forEach(t=>t.area=Math.abs(Geo.area(t.rings[0])));
const sheets=[{rings:[rect(500,300)], area:150000, bbW:500,bbH:300}];
const core=NestCore.create({types,sheets,cfg:{spacing:2,margin:5,rotations:4,tolerance:0.3,allRotations:process.env.ALL==='1'}});
const order=[];let id=0;
const qty=[6,6,3,6];
qty.forEach((q,t)=>{for(let i=0;i<q;i++)order.push({id:id++,t,r:0});});
let t0=Date.now();
const res=core.evaluate(order,[0,0,0]);
console.log('time',Date.now()-t0,'ms sheets',res.sheets.length,'unplaced',res.unplaced.length,'fitness',res.fitness.toFixed(0), core.stats);
// verify no overlaps: rebuild real shapes and check pairwise intersections
const S=1000;
function placedPaths(p){const pts=types[p.t].rings.map(r=>Geo.rotatePts(r,p.angle).map(q=>({X:Math.round((q[0]+p.x)*S),Y:Math.round((q[1]+p.y)*S)})));return pts;}
let bad=0;
for(const sh of res.sheets){
  const ps=sh.placements;
  for(let i=0;i<ps.length;i++){
    const A=placedPaths(ps[i]);
    // inside sheet with margin
    const b=Geo.bboxOf(A.map(r=>r.map(q=>[q.X/S,q.Y/S])));
    if(b.minX<4.99||b.minY<4.99||b.maxX>495.01||b.maxY>295.01){bad++;console.log('out of sheet',ps[i],b);}
    for(let j=i+1;j<ps.length;j++){
      const B=placedPaths(ps[j]);
      const c=new CL.Clipper();c.AddPaths(A,0,true);c.AddPaths(B,1,true);const o=[];c.Execute(0,o,1,1);// intersection evenodd
      const a=o.reduce((s,p)=>s+Math.abs(CL.Clipper.Area(p)),0)/S/S;
      if(a>0.01){bad++;console.log('overlap',ps[i].t,ps[j].t,a);}
    }
  }
  console.log('sheet',sh.si,'parts',ps.length, ps.map(p=>`${p.t}@${p.x.toFixed(1)},${p.y.toFixed(1)}r${p.angle}`).join(' '));
}
console.log(bad?'FAIL '+bad:'OK no overlaps');
if(bad)process.exitCode=1;
