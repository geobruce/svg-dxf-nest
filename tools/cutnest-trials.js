// Generate independent ASCII DXF inputs. No customer drawings or solutions.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const parse = require('../js/import-dxf');
const Shapes = require('../js/shapes');
const Zip = require('../js/zip');
// Requires Python with ezdxf. Run once per format, e.g. node tools/cutnest-trials.js R2018
const version = process.argv[2] || 'R12';
assert(['R12','R2018'].includes(version));
const second = process.argv[3]==='batch2';
const dir = 'debug/cutnest-trials'+(second?'-2':'')+(version==='R12'?'':'-R2018');
fs.mkdirSync(dir,{recursive:true});
const rect = (w,h)=>[[0,0],[w,0],[w,h],[0,h]];
function rail(n,pitch,depth,base) {
  const points = [[0,0],[n*pitch,0],[n*pitch,base]];
  for(let i=n;i>0;i--) points.push([(i-0.55)*pitch,base+depth],[(i-1)*pitch,base]);
  return points;
}
const parts = [];
for(const [n,p,d,b] of [[8,307,178,132],[7,307,178,145],[9,282,191,126],
  [8,282,191,142],[6,340,205,158],[7,340,205,124]]) {
  parts.push(rail(n,p,d,b),rail(n,p,d,b+19));
}
for(const [w,h] of [[1220,390],[1380,420],[960,340],[1540,370]]) {
  parts.push([[0,0],[w,0],[0,h]],[[0,0],[w,0],[w,h]]);
}
for(const [w,h] of [[1290,980],[1170,870],[1070,920],[920,890]]) {
  parts.push([[0,0],[w,0],[w,320],[420,320],[420,h],[0,h]]);
}
const fillers = Array.from({length:24},(_,i)=>rect([940,720,590,465,360,240][i%6],115+35*Math.floor(i/6)));
const mixed = parts.concat(fillers);
const jobs = [
  ['01-mixed',mixed],
  ['02-no-fillers',parts],
  ['03-tilted',mixed.map((ring,i)=>{
    const a = (i<parts.length ? [17,-23,31,-12][i%4] : 0)*Math.PI/180;
    return ring.map(([x,y])=>[x*Math.cos(a)-y*Math.sin(a),x*Math.sin(a)+y*Math.cos(a)]);
  })],
  ['04-reversed',mixed.slice().reverse()],
  ['05-rectangles',Array.from({length:36},(_,i)=>rect([1519,1012,758,607,502,374][i%6], [502,375,301,245,191,147][Math.floor(i/6)]))]
];
if (second) {
  // Keep the irregular pieces unchanged while varying the way the same
  // amount of rectangular material is divided between fillers.
  const strips = fillers.flatMap(r=>[rect(r[1][0]/2,r[2][1]),rect(r[1][0]/2,r[2][1])]);
  const blocks = fillers.slice(0,12).map((r,i)=>rect(r[1][0],r[2][1]+fillers[i+12][2][1]));
  // Moving tooth tips horizontally preserves base, height, area and envelope.
  const irregular = parts.map((ring,i)=>i>=12 ? ring : ring.map(([x,y],j)=>
    [j>=3 && j%2 ? x+((j*13+i*29)%81)-40 : x,y]));
  const pockets = [], plugs = [];
  for(let i=0;i<12;i++) {
    const w=540+60*(i%4), h=440+80*Math.floor(i/4), wall=116+i*2;
    pockets.push([[0,0],[w,0],[w,h],[w-wall,h],[w-wall,wall],[wall,wall],[wall,h],[0,h]]);
    plugs.push(rect(w-2*wall-4,h-wall-2));
  }
  const near = plugs.map(r=>rect(r[1][0]+1,r[2][1]));
  const rotate = (r,d)=>{
    const a=d*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
    return r.map(([x,y])=>[x*c-y*s,x*s+y*c]);
  };
  const rails=parts.slice(0,12);
  const rectangles=jobs[4][1];
  jobs.splice(0,jobs.length,
    ['06-SmallFill',parts.concat(strips)],
    ['07-LargeFill',parts.concat(blocks)],
    ['08-OffsetTeeth',irregular.concat(fillers)],
    ['09-Repeat',mixed],
    ['10-Pockets',pockets.concat(plugs)],
    ['11-Plus1mm',pockets.concat(near)],
    ['12-Rails',rails],
    ['13-RailsFill',rails.concat(fillers)],
    ['14-Rotated',mixed.map((r,i)=>rotate(r,[13.7,28.2,-37.4,6.3][i%4]))],
    ['15-RectLimit',rectangles.map(r=>rect(r[1][0]===1519?1521:r[1][0],r[2][1]))],
    ['16-RectOver',rectangles.map(r=>rect(r[1][0]===1519?1522:r[1][0],r[2][1]))],
    ['17-Double',mixed.concat(mixed)]);
}
function drawing(rings) {
  const paths = [];
  let x=0,y=0,height=0;
  for(const ring of rings) {
    const xs=ring.map(p=>p[0]), ys=ring.map(p=>p[1]);
    const l=Math.min(...xs), b=Math.min(...ys), w=Math.max(...xs)-l,h=Math.max(...ys)-b;
    if(x+w>8000){x=0;y+=height+80;height=0;}
    paths.push(ring.map(([u,v])=>[+(x+u-l).toFixed(6),+(y+v-b).toFixed(6)]));
    x+=w+80;height=Math.max(height,h);
  }
  return paths;
}
const writer = require('node:child_process').spawnSync('python',['-c',`
import sys,json,io,ezdxf
version, drawings = json.load(sys.stdin)
out = []
for paths in drawings:
    doc = ezdxf.new(version, units=4)
    doc.header['$MEASUREMENT'] = 1
    m = doc.modelspace()
    for points in paths:
        m.add_polyline2d(points,close=True)
    m.dxf.extmin = (0,0,0)
    m.dxf.extmax = tuple(max(pt[i] for ring in paths for pt in ring) for i in [0,1]) + (0,)
    stream = io.StringIO()
    doc.write(stream)
    data = stream.getvalue()
    check = ezdxf.read(io.StringIO(data))
    audit = check.audit()
    assert not audit.errors and not audit.fixes
    assert len(check.modelspace()) == len(paths)
    for entity, points in zip(check.modelspace(),paths):
        assert entity.dxftype() == 'POLYLINE' and entity.is_closed
        assert [[p.x,p.y] for p in entity.points()] == points
    out.append(data)
json.dump(out,sys.stdout)
`],{input:JSON.stringify([version,jobs.map(([,rings])=>drawing(rings))]),encoding:'utf8',maxBuffer:8000000});
if(writer.status!==0) throw writer.error || Error(writer.stderr);
const drawings=JSON.parse(writer.stdout);
const files = [], areas = [];
for(const [i,[name,rings]] of jobs.entries()) {
  const data=drawings[i].replace(/\r?\n/g,'\r\n');
  const {parts:read}=Shapes.buildParts(parse(data,{tolerance:0.05}).contours,{joinTolerance:0.05});
  assert.equal(read.length,rings.length);
  assert(read.every(p=>!p.holes.length && p.area>0));
  const a=read.map(p=>p.area).sort((a,b)=>a-b);
  if(name==='03-tilted'||name==='04-reversed') assert(a.every((v,i)=>Math.abs(v-areas[0][i])<0.01));
  areas.push(a);
  console.log(name,read.length,(a.reduce((s,v)=>s+v,0)/(3050*1525)).toFixed(3),'sheets by area');
  files.push({name:name+(version==='R12'?'':'-R2018')+'.dxf',data});
}
files.push({name:'README.txt',data:`CutNest comparison jobs | synthetic geometry only | millimetres

Run each DXF as a separate job. Import all closed outlines once, retaining
repeats. Do not use the outermost part as stock or keep the drawn layout.
Use fresh 3050 x 1525 sheets, 2 mm between parts and 2 mm edge clearance.
Allow enough sheets to finish. Use the same quality and time limit throughout.
For the main runs allow free rotation and mirroring, with grain off. If any
option is unavailable, record what CutNest actually allows.

Start with 01 and 02. If possible also repeat 01 with mirroring off, then
repeat 01 with mirroring on but only 90-degree rotation steps.

01-mixed       48 parts   stair rails, wedges, L shapes and rectangles
02-no-fillers  24 parts   identical irregular parts without the rectangles
03-tilted      48 parts   same as 01 with irregular parts rotated at input
04-reversed    48 parts   same as 01 with the drawing order reversed
05-rectangles  36 parts   rectangle-only comparison near stock subdivisions

Return all sheet DXFs per run in separate folders, including offcut and stock
outlines if available. Include sheet quantities if repeated sheets are combined.
Record elapsed time, imported part count, settings and reported utilization.
Please omit account information from any screenshots. These are digital tests
only. No cutting is needed.
`});
if (second) {
  const total=a=>a.reduce((s,v)=>s+v,0);
  for(const i of [0,1,2,8,11]) assert(Math.abs(total(areas[i])/(i===11?2:1)-total(areas[3]))<0.1);
  files.at(-1).data=`CutNest comparison jobs, batch 2 | synthetic DXFs in millimetres

Run one DXF per job. Use the same settings as tests 01 to 05, including
rotation and mirroring. Stock 3050 x 1525 mm, spacing 2 mm, margin 2 mm.
Use fresh stock, highest quality, 300 seconds. Keep all copies.

Start with 06 to 09. Each group of four takes about 20 minutes of solver time.
The number in parentheses is the expected part count including repeats.

${jobs.map(([name,rings])=>name+' ('+rings.length+')').join('\r\n')}

06 and 07 change filler size while preserving total material area.
08 shifts individual tooth tips while preserving material area.
09 repeats the original mixed geometry to estimate run-to-run variation.
10 and 11 test an exact-width pocket fit and a 1 mm wider insert.
12 and 13 compare rails alone with rails plus rectangular fillers.
14 rotates all original shapes, including fillers, by fractional angles.
15 and 16 compare pieces at the usable stock height and 1 mm beyond.
17 repeats the original job twice in a single nest.

Return each exported ZIP under its test number, including all sheets and
offcut lines. If import fails, note the test number and continue. If available,
include one screenshot of the settings with any account information cropped.
Digital comparisons only. No machining needed.
`;
}
for(const f of files) fs.writeFileSync(dir+'/'+f.name,f.data);
fs.writeFileSync(dir+'.zip',Zip.bytes(files));
