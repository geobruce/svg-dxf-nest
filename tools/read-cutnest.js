// Run after compare-pairs.js has produced the portfolio results.
const fs = require('node:fs');
const Zip = require('../js/zip');
const Shapes = require('../js/shapes');
const parse = require('../js/import-dxf');
const {load} = require('./compare-pairs');
const {validate} = require('./sparrow-bench');
const labels = ['Mixed','No fillers','Tilted','Reversed','Rectangles','Small fillers','Large fillers','Offset teeth','Repeat','Pockets','Wider inserts',
  'Rails','Rails and fillers','Rotated','Exact height','Over height','Double quantity'];

function fingerprint(r) {
  return r.map(([x,y],i)=>{
    const [u,v]=r[(i+1)%r.length];
    return Math.round(Math.hypot(u-x,v-y)*100);
  }).sort((a,b)=>a-b).join('/');
}

async function reference(dir,name,job) {
  const data=fs.readFileSync(dir+name);
  const files=name.endsWith('.zip') ? await Zip.read(data) : [{name,data}];
  const sheets=[];
  for(const f of files.filter(f=>f.name.endsWith('.dxf')).sort((a,b)=>a.name.localeCompare(b.name))) {
    const contours=parse(new TextDecoder().decode(f.data)).contours;
    const {parts}=Shapes.buildParts(contours.filter(x=>!['Sheet','Offcut','CuttingLine'].includes(x.layer)),{joinTolerance:0.05});
    for(let i=0;i<Number(f.name.match(/QTY_(\d+)/)?.[1]||1);i++) sheets.push(parts);
  }
  const keys=sheets.flat().map(p=>fingerprint(p.outer)).sort();
  if (JSON.stringify(keys)!==JSON.stringify(job.types.map(t=>fingerprint(t.rings[0])).sort()))
    throw Error('Edge lengths differ for '+name);
  return sheets.map(s=>s.map(p=>p.outer.map(([x,y])=>[x+p.origin[0],y+p.origin[1]+1525])));
}

function polygons(job,layout) {
  return layout.sheets.map(s=>s.placements.map(p=>{
    const a=p.angle*Math.PI/180,c=Math.cos(a),r=Math.sin(a);
    return job.types[p.t].rings[0].map(([x,y])=>{
      if(p.flip) x=-x;
      return [p.x+c*x-r*y,p.y+r*x+c*y];
    });
  }));
}

const width=sheets=>Math.max(...sheets.at(-1).flat().map(p=>p[0]));
function draw(sheets) {
  return sheets.map(s=>'<svg viewBox="0 0 3050 1525">'+s.map(r=>{
    const color=({3:'#f5be66',4:'#bca5ed',6:'#77d6bd',8:'#77d6bd'})[r.length]||'#7cb7f0';
    return '<polygon fill="'+color+'" stroke="#152336" stroke-width="6" points="'+
      r.map(p=>p.map(x=>x.toFixed(2)).join(',')).join(' ')+'"/>';
  }).join('')+'</svg>').join('');
}

async function main() {
  let rows='',panels='',wins=0,total=0;
  for(const dir of ['debug/cutnest-trials/','debug/cutnest-trials-2/finished/'])
  for(const name of fs.readdirSync(dir).filter(n=>/^\d\d_.*\.zip$|^\d\d_SHEET_.*\.dxf$/i.test(n)).sort()) {
    const id=name.slice(0,2), job=await load(id);
    const ref=await reference(dir,name,job);
    const runs=JSON.parse(fs.readFileSync('benchmark/extend-'+id+'.json'));
    let {l}=runs.at(-1);
    for(const name of ['pair-'+id+'-portfolio','best'+id,'lock'+id,'block'+id,'anneal'+id,'live-best-'+id,'cp'+id+'0','cp'+id+'1']) {
      const file='benchmark/'+name+'.json';
      if(!fs.existsSync(file)) continue;
      const v=JSON.parse(fs.readFileSync(file)).l;
      if(!v || v.unplaced.length || v.sheets.length>l.sheets.length ||
         v.sheets.length===l.sheets.length && width(polygons(job,v))>=width(polygons(job,l))) continue;
      const parts=v.sheets.flatMap(s=>s.placements);
      if(parts.length===job.instances.length && new Set(parts.map(p=>p.id)).size===parts.length &&
         parts.every(p=>job.instances[p.id]?.t===p.t) && validate(job,v,0).ok) l=v;
    }
    const ours=polygons(job,l), check=validate(job,l,0);
    if (!check.ok || l.unplaced.length) throw Error(id+' failed validation '+check.errors);
    const title=id+' - '+labels[Number(id)-1];
    const delta=width(ours)-width(ref);
    total++;
    if(ours.length<ref.length || ours.length===ref.length && delta < -0.001) wins++;
    console.log(id,ref.length,ours.length,Math.round(delta),check.ok);
    rows+='<tr><td><a href="#t'+id+'">'+title+'</a></td><td>'+job.instances.length+'</td><td>'+
      ref.length+' / '+ours.length+'</td><td>'+width(ref).toFixed(1)+'</td>'+runs.map(r=>'<td>'+width(polygons(job,r.l)).toFixed(1)+'</td>').join('')+'<td>'+width(ours).toFixed(1)+
      '</td><td>'+(delta>0?'+':'')+delta.toFixed(1)+'</td></tr>';
    panels+='<details id="t'+id+'"><summary>'+title+'</summary><section><div><h3>CutNest</h3>'+draw(ref)+
      '</div><div><h3>Paired search</h3>'+draw(ours)+'</div></section><a href="#top">Back to results</a></details>';
  }
  console.log(wins+" wins across "+total+" jobs");
  fs.writeFileSync('debug/cutnest-all.html',`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>CutNest comparison - Round 2</title><style>
body{background:#122031;color:#edf5ff;font:16px/1.5 system-ui;max-width:1100px;margin:3vw auto;padding:1rem}
a{color:#8edfff}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
td,th{text-align:right;border-bottom:1px solid #405269;padding:.5rem}td:first-child,th:first-child{text-align:left}
section{display:grid;grid-template-columns:1fr 1fr;gap:1rem}svg{width:100%;background:#34485d}
details{margin:1rem 0}summary{cursor:pointer;font-size:1.2rem}th{color:#a7c7da}</style>
<h1 id="top">CutNest comparison · Jobs 01–17</h1>
<p><b>${wins} wins across ${total} jobs.</b> These are the best validated results from experiments with different time budgets. Repeated inputs count separately.</p>
<p>Occupied width on the final sheet in mm, measured to the rightmost part. Smaller is better.
A positive difference means CutNest used less width. Sheets are listed as CutNest / paired search.</p>
<div style="overflow:auto"><table><tr><th>Job</th><th>Parts</th><th>Sheets</th><th>CutNest</th><th>Original</th><th>Interlock</th><th>Redistribute</th><th>Combined</th><th>Best</th><th>Difference</th></tr>${rows}</table></div>
<p>The difference compares the best result with CutNest. We checked the final layouts at zero clearance tolerance.
Reference counts and edge lengths were compared with the source drawings. Select a job to compare all sheets.</p>
${panels}<script>function show(){const el=document.querySelector('details:target');if(el)el.open=true}onhashchange=show;show()</script>`);
}
module.exports={labels,reference,polygons,width};
if(require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});
