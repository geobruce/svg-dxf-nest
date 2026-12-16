const Geo = require('../js/geometry.js');
const NestCore = require('../js/nest-core.js');
const CL = require('../lib/clipper.js');
let seed=+(process.env.SEED||1);function rnd(){seed=(seed*16807)%2147483647;return seed/2147483647;}
function star(r1,r2,n,cx=0,cy=0){const p=[];for(let i=0;i<2*n;i++){const r=i%2?r2:r1,a=Math.PI*i/n;p.push([cx+r*Math.cos(a),cy+r*Math.sin(a)]);}return p;}
function blob(r,n){const p=[];for(let i=0;i<n;i++){const a=2*Math.PI*i/n;const rr=r*(0.5+rnd()*0.5);p.push([rr*Math.cos(a),rr*Math.sin(a)]);}return p;}
const types=[];
for(let i=0;i<8;i++){
  const k=i%4;
  if(k===0)types.push({rings:[blob(20+rnd()*40,10+Math.floor(rnd()*20))]});
  if(k===1)types.push({rings:[star(50,20,5), star(30,15,5).reverse()]}); // star with star hole (nonconvex hole)
  if(k===2)types.push({rings:[[[0,0],[100,0],[100,100],[0,100]],[[10,10],[10,60],[60,60],[60,10]]]}); // square frame
  if(k===3)types.push({rings:[star(12,6,4)]});
}
types.forEach(t=>t.area=Math.abs(Geo.area(t.rings[0])));
const sheets=[{rings:[[[0,0],[400,0],[400,300],[200,380],[0,300]], [[150,100],[150,180],[250,180],[250,100]]], area:1, bbW:400,bbH:380}]; // pentagon sheet with a hole
sheets[0].area=Math.abs(Geo.area(sheets[0].rings[0]))-8000;
const sp=+(process.env.SP||3), mg=+(process.env.MG||4);
const core=NestCore.create({types,sheets,cfg:{snug:process.env.SNUG!=='0',spacing:sp,margin:mg,rotations:6,tolerance:0.3,allRotations:process.env.ALL==='1',edgeAlign:process.env.EA==='1',edgeMatch:process.env.EM==='1'}});
const order=[];let id=0;
types.forEach((t,ti)=>{for(let i=0;i<4;i++)order.push({id:id++,t:ti,r:Math.floor(rnd()*6)});});
order.sort((a,b)=>types[b.t].area-types[a.t].area);
let t0=Date.now();
const res=core.evaluate(order,[0,0,0,0]);
console.log('time',Date.now()-t0,'sheets',res.sheets.length,'unplaced',res.unplaced.length, core.stats);
const S=1000;
function P(rings,angle,x,y){return rings.map(r=>Geo.rotatePts(r,angle).map(q=>({X:Math.round((q[0]+x)*S),Y:Math.round((q[1]+y)*S)})));}
function inter(A,B){const c=new CL.Clipper();c.AddPaths(A,0,true);c.AddPaths(B,1,true);const o=[];c.Execute(0,o,0,0);return o.reduce((s,p)=>s+Math.abs(CL.Clipper.Area(p)),0)/S/S;}
// true offset (round joins, 5 micron arcs): square/miter joins overshoot at corners and would flag legal spacing
function offset(paths,d){const co=new CL.ClipperOffset(2,5);co.AddPaths(paths,CL.JoinType.jtRound,4);const o=[];co.Execute(o,d*S);return o;}
let bad=0, n=0;
const sheetP=P(sheets[0].rings,0,0,0);
// space outside sheet minus margin
const big=[[{X:-1e7,Y:-1e7},{X:1e7,Y:-1e7},{X:1e7,Y:1e7},{X:-1e7,Y:1e7}]];
const shrunk=offset(sheetP,-mg+0.01);
const outside=(()=>{const c=new CL.Clipper();c.AddPaths(big,0,true);c.AddPaths(shrunk,1,true);const o=[];c.Execute(2,o,1,1);return o;})();
for(const sh of res.sheets){const ps=sh.placements;
  for(let i=0;i<ps.length;i++){n++;const A=P(types[ps[i].t].rings,ps[i].angle,ps[i].x,ps[i].y);
    const out=inter(A,outside); if(out>0.05){bad++;console.log('outside sheet',ps[i].t,out.toFixed(2));}
    const Ag=offset(A,sp/2-0.01);
    for(let j=i+1;j<ps.length;j++){const B=P(types[ps[j].t].rings,ps[j].angle,ps[j].x,ps[j].y);
      const a=inter(Ag,offset(B,sp/2-0.01)); if(a>0.05){bad++;console.log('overlap/spacing',ps[i].t,ps[j].t,a.toFixed(3));}}}}
console.log('placed',n, bad?'FAIL '+bad:'OK');
if(bad)process.exitCode=1;
if(process.env.DBG){for(const sh of res.sheets)for(const p of sh.placements){const A=P(types[p.t].rings,p.angle,p.x,p.y);const o=inter(A,outside);if(o>0.05){const b=Geo.bboxOf(A.map(r=>r.map(q=>[q.X/S,q.Y/S])));console.log(sh.si,p,b);}}
 const Sx=core.prepSheet(0);console.log(Sx.isRect, Sx.rings.map(r=>[CL.Clipper.Orientation(r), r.length, JSON.stringify(r.slice(0,5).map(q=>[q.X/S,q.Y/S]))]));}
if(process.env.DBG){const B=core.prep(6,3);const f=core.ifp(0,B);console.log('B0',B.rings[0][0], 'ifp',f.length, f.map(p=>[CL.Clipper.Orientation(p),p.length,JSON.stringify(p.map(q=>[q.X/S,q.Y/S]))].join(' ')));}
// compaction budget: COMPACT=ms env var, or --compact=ms (works in npm scripts on Windows too)
const COMPACT=process.env.COMPACT||(process.argv.find(a=>a.startsWith('--compact='))||'').slice(10);
if(COMPACT){
  const t1=Date.now();
  const c=core.compact(res,[0,0,0,0],+COMPACT);
  console.log('compact',Date.now()-t1,'ms attempts',c.attempts,'fitness',res.fitness.toFixed(0),'->',c.fitness.toFixed(0),'sheets',res.sheets.length,'->',c.sheets.length,'lastExt',res.sheets.at(-1).bbMM.maxX.toFixed(1),'->',c.sheets.at(-1).bbMM.maxX.toFixed(1));
  let bad2=0;
  for(const sh of c.sheets){const ps=sh.placements;
   for(let i=0;i<ps.length;i++){const A=P(types[ps[i].t].rings,ps[i].angle,ps[i].x,ps[i].y);
    if(inter(A,outside)>0.05){bad2++;}
    const Ag=offset(A,sp/2-0.01);
    for(let j=i+1;j<ps.length;j++){const B=P(types[ps[j].t].rings,ps[j].angle,ps[j].x,ps[j].y);
      if(inter(Ag,offset(B,sp/2-0.01))>0.05)bad2++;}}}
  console.log('compact placed',c.sheets.reduce((s,x)=>s+x.placements.length,0), bad2?'FAIL '+bad2:'OK');
  if(bad2)process.exitCode=1;
}
