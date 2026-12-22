// Local reference measurements only. The solver never reads these DXFs.
const fs = require('node:fs');
const path = require('node:path');
const parse = require('../js/import-dxf');
const G = require('../js/geometry');
const GA = require('../js/ga');
const Shapes = require('../js/shapes');
const Zip = require('../js/zip');

function distance(a,b) {
  let d = Infinity;
  for (const [x,y] of a.outer) {
    const p = [x+a.origin[0]-b.origin[0],y+a.origin[1]-b.origin[1]];
    for (let i=0,k=b.outer.length-1;i<b.outer.length;k=i++)
      d = Math.min(d,G.segDist2(p,b.outer[i],b.outer[k]));
  }
  return Math.sqrt(d);
}

async function main() {
  const [file,dir='debug/cutnestfiles'] = process.argv.slice(2);
  const files = await Zip.read(fs.readFileSync(file));
  const job = JSON.parse(new TextDecoder().decode(files.find(f=>f.name==='job.json').data));
  const {bbW:w,bbH:h} = job.sheets[job.queue[0]];
  const parts = [];
  for (const name of fs.readdirSync(dir).filter(n=>/\.dxf$/i.test(n)).sort()) {
    const {contours} = parse(fs.readFileSync(path.join(dir,name),'utf8'),{tolerance:0.03});
    const {parts:sheet} = Shapes.buildParts(contours.filter(c=>!['Sheet','Offcut','CuttingLine'].includes(c.layer)),{joinTolerance:0.05});
    let gap = Infinity, edge = Infinity;
    for (const [i,p] of sheet.entries()) {
      for (const q of sheet.slice(i+1)) gap = Math.min(gap,distance(p,q),distance(q,p));
      edge = Math.min(edge,p.origin[0],-p.origin[1]-p.h,p.origin[1]+h,w-p.w-p.origin[0]);
    }
    const fill = 100*sheet.reduce((n,p)=>n+p.area,0)/(w*h);
    console.log(name,sheet.length,fill.toFixed(2)+'%',gap.toFixed(3),'mm sampled gap',edge.toFixed(3),'mm edge');
    parts.push(...sheet);
  }
  // Sorting by area is a heuristic. Equal areas and boxes do not prove congruence.
  if (parts.length !== job.instances.length) throw Error('Part count mismatch');
  const byArea = (a,b)=>b.area-a.area;
  parts.sort(byArea);
  job.instances.sort(byArea);
  console.log('Largest area difference (mm²)',Math.max(...parts.map((p,i)=>Math.abs(p.area-job.instances[i].area))));
  for (const [label,opts] of [['saved',{}],['aligned',{preRotate:true}],['edges',{preRotate:true,edgeAlign:true}]]) {
    const cfg = {...job.cfg,...opts};
    const matches = parts.filter((p,i)=>{
      const {rings,orient} = job.types[job.instances[i].t];
      const poses = GA.orientationList(rings,orient,cfg.rotations,cfg.edgeAlign,GA.symmetryOpts(cfg));
      return poses.some(({angle,flip})=>{
        const b = G.bbox(G.rotatePts(rings[0],flip?-angle:angle));
        return Math.hypot(b.maxX-b.minX-p.w,b.maxY-b.minY-p.h)<=1;
      });
    });
    console.log(label,matches.length,'of',parts.length,'boxes within 1 mm');
  }
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
