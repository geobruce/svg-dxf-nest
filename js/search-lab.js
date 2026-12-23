/* Run-scoped accelerators. Every cache is tied to one immutable input job. */
(function (root) {
  'use strict';
  const slots = 65536, words = 8192;
  // Decisions are made in steps (evaluations, attempts) and seeded by cfg.seed, so the same job and seed give the same
  // layout on a fast or a loaded machine. The clock only stops a search that runs SAFE times longer than planned.
  const SAFE = 3, RECT_PER_MS = 30;
  const stats = { rectSteps:0, refineSteps:0, rectMs:0 };
  // Planned cost of one evaluation in ms, from the job only (never the clock): about 0.0003 ms per outline vertex and part plus 0.5 ms per part.
  const evalMs = data => {
    const n = data.counts || data.types.map(() => 1);
    const verts = data.types.reduce((s,t,i) => s + t.rings[0].length*(n[i] ?? 1), 0);
    const parts = n.reduce((a,b) => a+b, 0);
    return Math.max(1, 0.0003*verts*parts + 0.5*parts);
  };
  const seedOf = (cfg, base) => base + 7919 * ((cfg && cfg.seed) | 0);
  function allocate() {
    if (typeof SharedArrayBuffer !== 'function') return null;
    const buffer = new SharedArrayBuffer(32 * 1024 * 1024);
    new Int32Array(buffer)[0] = slots + 1;
    return buffer;
  }
  function cache(buffer, send) {
    const counters = { hits:0, writes:0, races:0 };
    const raw = buffer && new Int32Array(buffer);
    const states = raw && Atomics.load(raw,0) > slots ? raw : null;
    const local = new Map();
    function receive(data) {
      if (local.size < 1024) local.set(data.key, new Int32Array(data.bytes));
    }
    function entry(a, b, level) {
      const key = [a.t, b.t, b.angle, +b.flip, level].join('/');
      let h = 0;
      for (let i=0; i<key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
      const start = 1 + (h & (slots-1));
      function read() {
        let v = local.get(key), i = 0;
        if (states) {
          i = Atomics.load(states,start);
          if (i <= 0 || states[i++] !== key.length) return;
          for (let j=0; j<key.length; j++) if (states[i++] !== key.charCodeAt(j)) return;
          v = states;
        }
        if (!v) return;
        counters.hits++;
        const paths = [], n = v[i++];
        for (let j=0; j<n; j++) {
          const path = [], len = v[i++];
          for (let k=0; k<len; k++) path.push({ X:v[i++], Y:v[i++] });
          paths.push(path);
        }
        return paths;
      }
      function write(paths) {
        const size = 1 + paths.reduce((s,p) => s+1+2*p.length, 0);
        if (size+2+key.length > words || (!states && (!send || counters.writes >= 256))) return;
        for (const p of paths) for (const q of p) if ((q.X|0)!==q.X || (q.Y|0)!==q.Y) return;
        let i = 0, offset;
        const v = states || new Int32Array(size);
        if (states) {
          // No overwrites. Readers only see an immutable, fully published slot.
          if (Atomics.compareExchange(states,start,0,-1) !== 0) { counters.races++; return; }
          const length = size + 1 + key.length;
          offset = Atomics.add(states,0,length);
          if (offset+length > states.length) return;
          i = offset;
          v[i++] = key.length;
          for (let j=0; j<key.length; j++) v[i++] = key.charCodeAt(j);
        }
        v[i++] = paths.length;
        for (const p of paths) {
          v[i++] = p.length;
          for (const q of p) { v[i++] = q.X; v[i++] = q.Y; }
        }
        if (states) Atomics.store(states,start,offset);
        else send({ type:'geometry', key, bytes:v.buffer }, [v.buffer]);
        counters.writes++;
      }
      return { read, write };
    }
    return { entry, receive, counters };
  }

  async function clipper() {
    let m;
    if (typeof require === 'function') m = await require('../lib/clipper2/clipper2z.js')();
    else {
      importScripts('../lib/clipper2/clipper2z.js');
      m = await root.Clipper2ZFactory({ locateFile: name => '../lib/clipper2/'+name });
    }
    const ops = [m.ClipType.Intersection,m.ClipType.Union,m.ClipType.Difference,m.ClipType.Xor];
    const rules = [m.FillRule.EvenOdd,m.FillRule.NonZero,m.FillRule.Positive,m.FillRule.Negative];
    function put(paths, out) {
      for (const ring of paths || []) {
        const coords = new Float64Array(3*ring.length);
        for (let i=0; i<ring.length; i++) { coords[3*i] = ring[i].X; coords[3*i+1] = ring[i].Y; }
        const path = new m.PathD();
        try { path.assign(coords); out.push_back(path); } finally { path.delete(); }
      }
    }
    return (a,b,op,fill=1) => {
      const s = new m.PathsD(), c = new m.PathsD(), result = [];
      let out;
      try {
        put(a,s); put(b,c);
        out = m.BooleanOpD(ops[op],rules[fill],s,c,0);
        for (let j=0; j<out.size(); j++) {
          const path = out.get(j);
          try {
            const v = path.view(), ring = [];
            for (let i=0; i<v.length; i+=3) ring.push({ X:v[i], Y:v[i+1] });
            result.push(ring);
          } finally { path.delete(); }
        }
        return result;
      } finally { if (out) out.delete(); c.delete(); s.delete(); }
    };
  }

  function verify(exact,layout,queue,data) {
    const sheets = layout.sheets.map(s => ({ si:s.si, placements:s.placements.map(p =>
      ({id:p.id,t:p.t,angle:p.angle,flip:p.flip,x:p.xi,y:p.yi})) }));
    // Micron rounding of a rotated outline can graze a margin. Translate
    // the whole nest on rectangular stock to preserve all relative gaps.
    if (data) for (const {si,placements} of sheets) {
      const sh = data.sheets[si];
      if (sh.keepouts?.length || sh.rings.length!==1 || sh.rings[0].length!==4 ||
          sh.rings[0].some(([x,y])=>(x!==0 && x!==sh.bbW)||(y!==0 && y!==sh.bbH))) continue;
      let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
      for (const p of placements) {
        const a=p.angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a);
        for (const [px,y] of data.types[p.t].rings[0]) {
          const x=p.flip?-px:px, X=p.x+1000*(x*c-y*s), Y=p.y+1000*(x*s+y*c);
          left=Math.min(left,X); right=Math.max(right,X);
          top=Math.min(top,Y); bottom=Math.max(bottom,Y);
        }
      }
      const m = data.cfg.margin*1000;
      const shift = (lo,hi,size) => {
        // Ignore only floating point noise from exact quarter turns (in microns).
        const min=Math.ceil(m-lo-1e-6), max=Math.floor(size*1000-m-hi+1e-6);
        return min<=max ? Math.max(min,Math.min(0,max)) : null;
      };
      const dx=shift(left,right,sh.bbW), dy=shift(top,bottom,sh.bbH);
      if (dx === null || dy === null) return null;
      for (const p of placements) { p.x+=dx; p.y+=dy; }
    }
    return exact.adoptLayout(sheets, [], queue);
  }

  // Swap groups between sheets, then let placement reflow around them.
  // Use the unexpanded search order so both members keep their orientation genes.
  function exchangeGroups(layout,order,random) {
    const groups = layout.sheets.map(s=>{
      const byId = new Map();
      for (const p of s.placements) {
        const key = p.g ?? p.id;
        if (!byId.has(key)) byId.set(key,[]);
        byId.get(key).push(p.id);
      }
      return [...byId.values()];
    });
    const pick = a=>a[Math.floor(random()*a.length)];
    const a = pick(groups), b = pick(groups.filter(g=>g!==a));
    const left = new Set(pick(a)), right = new Set(pick(b));
    const l = order.filter(p=>left.has(p.id)), r = order.filter(p=>right.has(p.id));
    const out = [];
    for (const p of order) {
      if (left.has(p.id)) { if (p===l[0]) out.push(...r); }
      else if (right.has(p.id)) { if (p===r[0]) out.push(...l); }
      else out.push(p);
    }
    return out;
  }

  // Decompose an orthogonal outline into solid horizontal bands. Leave
  // notches open so later inserts can straddle the mouth of a pocket.
  function bands(points,gap) {
    const ys=[...new Set(points.map(p=>p[1]))].sort((a,b)=>a-b), blocks=[];
    for(let i=1;i<ys.length;i++) {
      const mid=(ys[i-1]+ys[i])/2, xs=[];
      for(let j=0;j<points.length;j++) {
        const [x,y]=points[j], next=points[(j+1)%points.length];
        if ((y>mid)!==(next[1]>mid)) xs.push(x);
      }
      xs.sort((a,b)=>a-b);
      for(let j=1;j<xs.length;j+=2) blocks.push([Math.floor(xs[j-1]),Math.floor(ys[i-1]),
        Math.ceil(xs[j])+gap,Math.ceil(ys[i])+gap]);
    }
    return blocks;
  }

  // Maximal empty rectangles, in microns. Pad each box on its positive
  // sides by one gap, and extend the stock by the same amount at its edges.
  function packingBlocks(Core,data,order) {
    const input=structuredClone({types:data.types,sheets:data.sheets,counts:data.counts,cfg:data.cfg});
    Object.assign(input.cfg,{sets:true,setLevels:1,pairSingles:true,setBudget:600});
    input.cfg.spacing+=0.01;
    for(const t of input.types) delete t._base;
    const c=Core.create(input),plan=input.types.every(t=>t.rings[0].length<=8)?[]:c.setPlan(input.counts),byType=new Map();
    for(const p of order) {
      if(!byType.has(p.t)) byType.set(p.t,[]);
      byType.get(p.t).push(p.id);
    }
    const units=[], map=new Map(c.setTypes().map(s=>[s.t,s]));
    for(const g of plan) for(let k=0;k<g.k;k++) {
      units.push(map.get(g.t).members.map(m=>({...m,id:byType.get(m.t).pop()})));
    }
    for(const [t,ids] of byType) for(const id of ids)
      units.push([{t,id,x:0,y:0,angle:c.oris[t][0].angle,flip:false}]);
    const gap=Math.ceil(data.cfg.spacing*1000), groups=[];
    for(const u of units) {
      const poses=[],pocket=u.length===1 && [6,8].includes(data.types[u[0].t].rings[0].length);
      for(let key=0;key<(pocket?720:180);key+=90) {
        const angle=key%360;
        const members=u.map(m=>({...m,flip:key>=360 || m.flip,angle:(m.angle+angle)%360,x:[m.x,-m.y,-m.x,m.y][angle/90],
          y:[m.y,m.x,-m.y,-m.x][angle/90]}));
        const pts=members.flatMap(m=>{
          const a=m.angle*Math.PI/180,cos=Math.cos(a),sin=Math.sin(a);
          return data.types[m.t].rings[0].map(([x,y])=>{
            if(m.flip)x=-x;
            return [m.x+1000*(x*cos-y*sin),m.y+1000*(x*sin+y*cos)];
          });
        });
        const X=pts.map(p=>p[0]),Y=pts.map(p=>p[1]),x=Math.floor(Math.min(...X)+1e-6),y=Math.floor(Math.min(...Y)+1e-6);
        for(const m of members){m.x-=x;m.y-=y;}
        poses.push({angle:key,members,dx:0,dy:0,w:Math.ceil(Math.max(...X)-1e-6)-x+gap,h:Math.ceil(Math.max(...Y)-1e-6)-y+gap,
          blocks:pocket && bands(pts.map(([a,b])=>[Math.round(a-x),Math.round(b-y)]),gap)});
      }
      groups.push({id:groups.length,t:u[0].t,w:poses[0].w,h:poses[0].h,pocket,poses});
    }
    return groups;
  }
  function blockSearch(Core,data,exact,order,queue,deadline,improve) {
    return rectangleSearch(exact,data,order,queue,deadline,improve,packingBlocks(Core,data,order));
  }
  // Save a narrow column of complementary triangles for the final sheet.
  // Earlier sheets can then take the wide parts that cannot fit that column.
  function reserveColumn(Core,data,exact,order,queue,deadline,improve,count,variant=0){
    const groups=packingBlocks(Core,data,order);
    const pairs=groups.filter(g=>g.poses[0].members.length===2 &&
      g.poses[0].members.every(m=>data.types[m.t].rings[0].length===3) &&
      g.h<g.w && g.w/1000<=data.sheets[queue[0]].bbH-2*data.cfg.margin+data.cfg.spacing)
      .sort((a,b)=>b.w-a.w);
    if(!pairs.length || count<2)return;
    const selected=[pairs[variant%pairs.length]];
    if(variant>=pairs.length && pairs.length>1)selected.push(pairs.at(-1));
    for(const g of selected)g.reserve=count-1;
    return rectangleSearch(exact,{...data,cfg:{...data.cfg,anneal:true}},order,queue,deadline,improve,groups);
  }
  // Repack one or two trailing sheets into one. Small corner details can
  // defeat the orthogonal packer, so use enclosing rectangles to propose
  // poses, then check every original outline and instance in adoptLayout.
  function packEnvelope(exact, data, layout, queue, count, deadline, improve, steps) {
    if (layout.unplaced?.length || layout.sheets.length < count || ![1, 2].includes(count) ||
        data.cfg.sets !== false || data.cfg.placement !== 'gravity' || Date.now() >= deadline) return;
    const tail = layout.sheets.slice(-count), si = tail[0].si;
    if (tail.some(s => s.si !== si)) return;
    const order = tail.flatMap(s => s.placements);
    if (order.length < 2 || order.length > 80) return;
    const types = data.types.slice(), stock = data.sheets[si];
    let area = 0;
    for (const {t} of order) {
      const ring = data.types[t].rings[0];
      if (ring.length > 512 || ring.some(([x,y]) => x < 0 || y < 0)) return;
      const w = Math.max(...ring.map(p => p[0])), h = Math.max(...ring.map(p => p[1]));
      if (w*h <= 0 || data.types[t].area < 0.9*w*h) return;
      area += w*h;
      types[t] = {rings:[[[0,0],[w,0],[w,h],[0,h]]]};
    }
    // Leave room for kerf and fragmentation. Keep difficult cases on the
    // main search instead of spending the opening budget on dense guesses.
    if (area > 0.95 * stock.area) return;
    const fixed = layout.sheets.slice(0,-count).map(s => ({si:s.si,
      placements:s.placements.map(p => ({...p,x:p.xi,y:p.yi}))}));
    const adapter = {oris:exact.oris, adoptLayout(sheets) {
      const v = exact.adoptLayout([...fixed,...sheets], [], queue, {maxFitness:layout.fitness});
      if (v && (count === 2 || v.sheets.at(-1).bb.maxX < layout.sheets.at(-1).bb.maxX)) return v;
    }};
    return rectangleSearch(adapter, {...data,types}, order, [si], deadline, improve, undefined, steps);
  }

  function packEnd(exact,data,layout,queue,deadline,improve){
    const last=layout.sheets.at(-1);
    if(!last || last.placements.some(p=>data.types[p.t].rings[0].length!==4))return;
    const fixed=layout.sheets.slice(0,-1).map(s=>({si:s.si,placements:s.placements.map(p=>({...p,x:p.xi,y:p.yi}))}));
    const adapter={oris:exact.oris,adoptLayout:ss=>ss.length===1 && exact.adoptLayout([...fixed,...ss],[],queue)};
    return rectangleSearch(adapter,data,last.placements,[last.si],deadline,improve);
  }
  function rectangleSearch(exact,data,order,queue,deadline,improve,groups,steps) {
    const si=queue[0], stock=data.sheets[si], cfg=data.cfg;
    if (!stock || !queue.every(x=>x===si) || stock.keepouts?.length || stock.grain!=null ||
        stock.rings.length!==1 || stock.rings[0].length!==4 ||
        stock.rings[0].some(([x,y])=>(x!==0 && x!==stock.bbW)||(y!==0 && y!==stock.bbH))) return;
    const gap=Math.ceil(cfg.spacing*1000), margin=Math.ceil(cfg.margin*1000);
    const W=Math.floor(stock.bbW*1000)-2*margin+gap, H=Math.floor(stock.bbH*1000)-2*margin+gap;
    const items=groups||[];
    for (const {id,t} of groups?[]:order) {
      const {rings}=data.types[t], ring=rings[0];
      if (rings.length!==1 || ring.length>12) return;
      const w=Math.max(...ring.map(p=>p[0])), h=Math.max(...ring.map(p=>p[1]));
      if (ring.some(([x,y],j)=>{
        const q=ring[(j+1)%ring.length];
        return x<0 || y<0 || (x!==q[0] && y!==q[1]);
      })) return;
      const pocket=ring.length>4;
      const poses=[];
      for (const {angle,flip} of exact.oris[t]) {
        if (flip || angle%90 || (!pocket && angle>=180)) continue;
        const a=Math.ceil(w*1000), b=Math.ceil(h*1000);
        const dx=angle===90?b:angle===180?a:0, dy=angle===180?b:angle===270?a:0;
        const blocks=pocket && bands(ring.map(([x,y])=>{
          const [u,v]=[[x,y],[-y,x],[-x,-y],[y,-x]][angle/90];
          return [u*1000+dx,v*1000+dy];
        }),gap);
        poses.push({angle,dx,dy,blocks,w:(angle%180?b:a)+gap,h:(angle%180?a:b)+gap});
      }
      if (!poses.length) return;
      items.push({id,t,poses,w,h,pocket});
    }
    function split(free,x,y,r,b) {
      const next=[];
      for (const f of free) {
        if (f.x>=r || f.y>=b || f.r<=x || f.b<=y) { next.push(f); continue; }
        if (x>f.x) next.push({...f,r:x});
        if (y>f.y) next.push({...f,b:y});
        if (r<f.r) next.push({...f,x:r});
        if (b<f.b) next.push({...f,y:b});
      }
      return next.filter((p,i)=>!next.some((q,j)=>i!==j && q.x<=p.x && q.y<=p.y &&
        q.r>=p.r && q.b>=p.b && (j<i || q.x<p.x || q.y<p.y || q.r>p.r || q.b>p.b)));
    }
    const pockets=items.some(p=>p.pocket);
    const t0=Date.now();
    let best, seed=seedOf(cfg,cfg.rectSeed??(pockets?2:13)), record=Infinity, elite, walk, walkScore=Infinity;
    const random=()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    let iters=0;
    for(let i=0;i<Math.min(cfg.anneal?500000:pockets?150000:80000,steps??Infinity) && Date.now()<deadline;i++) {
      iters++;
      const sheets=[], left=items.slice(), jitter=random();
      for (const p of left) p.key=(i%2?p.w*p.h:Math.max(p.w,p.h))*(1+jitter*random())*
        (groups && p.pocket ? 10 : 1);
      left.sort((a,b)=>b.key-a.key);
      let rule=i%3;
      const turns=pockets || cfg.anneal ? new Map() : null;
      if (elite && (cfg.anneal||i%4!==0)) {
        const parent=cfg.anneal ? (i%10000 && walk || elite) : (pockets || i>=30000) && i%10 && walk ? walk : elite;
        left.splice(0,left.length,...parent.order);
        rule=parent.rule;
        if (turns) for (const [id,r] of parent.turns) turns.set(id,r);
        const changes=cfg.anneal ? 1 : 1+Math.floor(random()*4);
        for(let k=0;k<changes;k++) {
          const j=Math.floor(random()*left.length), dest=Math.floor(random()*left.length);
          left.splice(dest,0,...left.splice(j,1));
        }
      }
      if (cfg.anneal && random()<0.45) {
        const p=items[Math.floor(random()*items.length)];
        turns.set(p.id,Math.floor(random()*p.poses.length));
      }
      if (pockets) for (const p of items) if (p.pocket && (!turns.has(p.id) || random()<(cfg.anneal?0.02:0.12)))
        turns.set(p.id,Math.floor(random()*p.poses.length));
      const candidate=left.slice();
      if(groups)left.sort((a,b)=>(b.reserve||0)-(a.reserve||0));
      let right=0;
      while(left.length && sheets.length<queue.length) {
        const placements=[];
        let free=[{x:0,y:0,r:W,b:H}];
        right=0;
        for(let j=0;j<left.length;j++) {
          const p=left[j];
          if(p.reserve>sheets.length)continue;
          let pick, score=Infinity;
          if (p.pocket && groups) {
            // Intersect feasible translations for each solid band.
            const pose=p.poses[turns.get(p.id)];
            let ranges=[{x:0,y:0,r:W-pose.w,b:H-pose.h}];
            for(const [a,b,c,d] of pose.blocks) {
              const next=[];
              for(const g of ranges) for(const f of free) {
                const x=Math.max(g.x,f.x-a),y=Math.max(g.y,f.y-b);
                const r=Math.min(g.r,f.r-c),bottom=Math.min(g.b,f.b-d);
                if(x<=r && y<=bottom) next.push({x,y,r,b:bottom});
              }
              ranges=next;
            }
            for(const f of ranges) {
              const cost=rule===1?f.y+f.x*0.01:f.x+f.y*0.01;
              if(cost<score) { score=cost; pick={f,pose}; }
            }
          }
          if (!pick)
          for(const f of free) for(const pose of p.poses) {
            if(p.reserve && pose.w>pose.h)continue;
            const dx=f.r-f.x-pose.w, dy=f.b-f.y-pose.h;
            if(dx<0 || dy<0) continue;
            const tight=Math.min(dx,dy);
            let cost=(sheets.length || rule===0) ? f.x+pose.w+tight*0.05 :
              rule===1 ? tight+Math.max(dx,dy)*0.01 : f.x+tight*2;
            if ((p.pocket || cfg.anneal && turns.has(p.id)) && pose.angle!==turns.get(p.id)*90) cost+=W*4;
            if(cost<score) { score=cost; pick={f,pose}; }
          }
          if(!pick) continue;
          const {f}=pick;
          const {pose}=pick;
          placements.push({id:p.id,t:p.t,angle:pose.angle,flip:false,
            x:f.x+margin+pose.dx,y:f.y+margin+pose.dy});
          right=Math.max(right,f.x+pose.w);
          if (pose.blocks) {
            for (const [x,y,r,b] of pose.blocks) free=split(free,f.x+x,f.y+y,f.x+r,f.y+b);
          } else free=split(free,f.x,f.y,f.x+pose.w,f.y+pose.h);
          left.splice(j--,1);
        }
        if(!placements.length) break;
        sheets.push({si,placements});
      }
      if(left.length)continue;
      const rank=sheets.length*(W+1)+(groups ? right*0.35+sheets.at(-1).placements.reduce((n,p)=>
        n+items[p.id].poses[0].members.reduce((a,m)=>a+data.types[m.t].area*1e6/H,0),0)*0.65 :
        pockets && sheets.length>1 ? sheets.at(-1).placements.reduce((n,p)=>n+data.types[p.t].area*1e6/H,0) : right);
      if (!left.length && (cfg.anneal ? (rank<=walkScore || random()<Math.exp((walkScore-rank)/(W*0.035*Math.pow(.035,(i%10000)/10000)))) :
          (rank<=record || (i>=30000 && rank<=record+W*0.005)))) {
        walk={order:candidate,rule,turns};
        walkScore=rank;
      }
      if(left.length || rank>=record) continue;
      if(groups) for(const s of sheets) s.placements=s.placements.flatMap(p=>
        items[p.id].poses.find(o=>o.angle===p.angle).members.map(m=>({...m,x:p.x+m.x,y:p.y+m.y})));
      const v=exact.adoptLayout(sheets,[],queue);
      if(!v) continue;
      record=rank;
      elite={order:candidate,rule,turns};
      if(!best || v.fitness<best.fitness) { best=v; if(improve) improve(v); }
    }
    stats.rectSteps+=iters; stats.rectMs+=Date.now()-t0;
    return best;
  }

  // Once the sheet count is settled: empty the sheet whose parts are easiest to move into the gaps of the others, so the
  // largest offcut grows (any sheet may end up last). Kept only if the checked layout scores better.
  function polishOffcut(exact,data,layout,queue,improve) {
    if (!layout || layout.unplaced?.length || layout.sheets.length<2 || !exact.emptyOffcut || data.cfg.offcutPolish===false) return layout;
    const moved=exact.emptyOffcut(layout,queue,SAFE*2000,data.cfg.offcutTries??8);
    const v=moved && verify(exact,moved,queue,data);
    if (v && v.fitness<layout.fitness) { if (improve) improve(v); return v; }
    return layout;
  }

  // Keep the earlier sheets fixed. Try new placement orders on the last
  // sheet, then recheck the complete inventory before publishing a change.
  function repackTail(exact,data,layout,queue,deadline,improve,ms=600) {
    const tail = layout.sheets.at(-1);
    if (!tail || tail.placements.length<2 || data.cfg.placement!=='gravity') return layout;
    let best = layout, seed = seedOf(data.cfg,123);
    const random = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    // Planned number of tries: the window divided by the cost of evaluating just the last sheet.
    const total = layout.sheets.reduce((n,s) => n+s.placements.length, 0) || 1;
    const tries = Math.min(512, Math.max(8, Math.round(ms/Math.max(0.5, evalMs(data)*tail.placements.length/total))));
    for (let i=0; i<tries && Date.now()<deadline; i++) {
      const order = tail.placements.map(({id,t,r})=>({
        id,t,r:i<256 ? 1%exact.nOri[t] : Math.max(0,r),key:random()
      })).sort((a,b)=>a.key-b.key);
      const result = exact.evaluate(order,[tail.si]);
      if (result.unplaced.length || result.sheets.length!==1) continue;
      const sheet = result.sheets[0];
      if (sheet.bb.maxX >= best.sheets.at(-1).bb.maxX) continue;
      const checked = verify(exact,{sheets:[...layout.sheets.slice(0,-1),sheet]},queue,data);
      if (checked && checked.fitness<best.fitness) {
        best = checked;
        if (improve) improve(best);
      }
    }
    return best;
  }

  // Local search on one worker. Move the difficult pieces earlier or later,
  // keep equal-area changes to escape plateaus, and stream verified improvements.
  function refinePairs(core,exact,data,order,queue,improve,meter) {
    // Budget: iterations (meter.left is shared by the phases of one search), the clock only stops it SAFE times later.
    const start = Date.now(), limit = (data.cfg.pairTimeMs ?? 19000)*SAFE;
    const maxSteps = Math.min(256, meter ? meter.left : Math.round((data.cfg.pairTimeMs ?? 19000)/evalMs(data)));
    let seed = seedOf(data.cfg,341), used = 0, lateSet = false;
    const random = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    const weights = order.map(p => {
      const {bb} = core.prep(p.t,0);
      const box = (bb.maxX-bb.minX)*(bb.maxY-bb.minY)/1e6;
      const priority=data.cfg.interlock && data.types[p.t].rings[0].length>=10 ? 3 : 1;
      return {p, weight:priority*box**0.7 * data.types[p.t].area**0.3};
    });
    let current = weights.sort((a,b)=>b.weight-a.weight).map(x=>x.p);
    const focus = Math.max(1,Math.round(current.length*0.44));
    let sheets = Infinity, area = Infinity, best, incumbent;
    const offer = v => {
      if (!best || v.fitness < best.fitness) {
        best = v;
        if (improve) improve(v);
      }
    };
    for (let i=0; i<maxSteps && (!i || Date.now()-start<limit); i++) {
      used++;
      const late = data.cfg.offcutObjective!==false && i >= Math.round(maxSteps*0.5);
      if (late && !lateSet) { lateSet = true; if (incumbent) area = incumbent.fitness; }
      const exchange = data.cfg.exchangeGroups && incumbent?.sheets.length>1 && i%4===0;
      const trial = exchange ? exchangeGroups(incumbent,current,random) : current.slice();
      if (i && !exchange) {
        const j = Math.floor(random()*focus);
        if (i%2) {
          const k = Math.min(trial.length-1,Math.max(0,j+Math.floor(random()*18)-9));
          trial.splice(k,0,...trial.splice(j,1));
        } else {
          trial[j] = {...trial[j],r:Math.floor(random()*8)%core.nOri[trial[j].t]};
        }
      }
      const l = core.evaluate(trial,queue);
      if (l.unplaced.length || !l.sheets.length || l.sheets.length>sheets) continue;
      // Same sheet count: first half of the steps the part area on the last sheet decides (it finds the sheet count), then the
      // fitness does (largest offcut on any sheet first). Ties keep walking.
      const tail = late ? l.fitness : l.sheets.at(-1).placements.reduce((n,p)=>n+data.types[p.t].area,0);
      if (l.sheets.length===sheets && tail>area) continue;
      if (l.sheets.length<sheets || tail<area) {
        const v = verify(exact,l,queue,data);
        if (!v) continue;
        // A later order may reach the same sheet count with fewer parts
        // on the final sheet, but with those parts spread over its width.
        // Try compacting that alternative before discarding it.
        const caughtUp = best && l.sheets.length < sheets && l.sheets.length === best.sheets.length;
        sheets = l.sheets.length;
        area = tail;
        offer(v);
        if (caughtUp && data.cfg.pairPortfolio !== false && v !== best)
          packEnvelope(exact,data,v,queue,1,start+limit,offer,Math.round(900*RECT_PER_MS));
        // Keep the paired walk intact. A successful merge can already be
        // displayed while the walk continues looking for a larger remnant.
        if (data.cfg.pairPortfolio !== false && sheets > 1 && sheets <= best.sheets.length &&
            v.sheets.at(-1).placements.length <= 8) {
          packEnvelope(exact,data,v,queue,2,start+limit,offer,Math.round(1100*RECT_PER_MS));
        }
        if (sheets===1) break;
      }
      current = trial;
      incumbent = l;
    }
    stats.refineSteps += used;
    if (meter) meter.left = Math.max(0, meter.left - used);
    return best;
  }

  // When every quantity is even, solve half the job, repeat its dense
  // sheets and pool both remainders. Revalidate using the original ids.
  function repeatDense(Core,data,exact,order,queue,deadline,accept) {
    if (queue.some(si=>si!==queue[0])) return;
    const groups=new Map();
    for (const p of order) {
      const t=data.types[p.t], key=JSON.stringify([t.rings,t.orient,t.noFill],
        (_,n)=>typeof n==='number'?Math.round(n*1e6):n);
      if(!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(p);
    }
    if([...groups.values()].some(g=>g.length%2)) return;
    const pairs=[];
    for(const g of groups.values()) for(let i=0;i<g.length;i+=2) pairs.push([g[i],g[i+1]]);
    const half=structuredClone({types:pairs.map(([p])=>data.types[p.t]),sheets:data.sheets,
      counts:pairs.map(()=>1),cfg:data.cfg});
    Object.assign(half.cfg,{interlock:false,exchangeGroups:false,pairTimeMs:3500});
    const engine=Core.create(structuredClone({...half,cfg:{...half.cfg,sets:true,setLevels:1,
      pairSingles:true,setBudget:240,placement:'box'}}));
    const seq=pairs.map(([p],id)=>({id,t:id,r:p.r}));
    const sub=refinePairs(engine,Core.create(half),half,seq,queue);
    if (!sub || sub.sheets.length<2) return;
    const fixed=[], rest=[];
    for(let k=0;k<2;k++) {
      for(const s of sub.sheets.slice(0,-1)) fixed.push({si:s.si,placements:s.placements.map(p=>{
        const {id,t}=pairs[p.id][k];
        return {...p,id,t};
      })});
      for(const p of sub.sheets.at(-1).placements) rest.push(pairs[p.id][k]);
    }
    if(fixed.length>=queue.length) return;
    const tail=exact.evaluate(rest,queue.slice(fixed.length));
    if (tail.unplaced.length) return;
    const full=verify(exact,{sheets:fixed.concat(tail.sheets)},queue,data);
    if (full) {
      accept(full);
      repackTail(exact,data,full,queue,deadline,accept,500);
    }
  }

  function pocketJob(data) {
    return data.cfg.pocketAssembly !== false && data.types.some(t=>t.rings[0].length>=8) &&
      data.types.some(t=>{
        const r=t.rings[0];
        if (r.length!==4 || t.rings.length!==1) return false;
        const side=i=>Math.hypot(r[i][0]-r[1][0],r[i][1]-r[1][1]);
        const a=side(0), b=side(2);
        return Math.max(a,b)>=1.8*Math.min(a,b);
      });
  }
  function extend(Core,data,exact,layout,order,queue,deadline,improve) {
    let best=layout;
    const accept=v=>{
      if(v && v.fitness<best.fitness && (v.sheets.length<best.sheets.length ||
          v.sheets.at(-1).bb.maxX<=best.sheets.at(-1).bb.maxX)) {
        best=v;
        if(improve) improve(v);
      }
    };
    const rails=data.types.filter(t=>t.rings[0].length>=10);
    // A protruding filler needs room beyond the mouth of a U. Try these
    // assemblies after streaming the original seed, within the extension budget.
    if (data.cfg.pocketAssembly && pocketJob(data) && data.counts && Date.now()<deadline) {
      const input=structuredClone({types:data.types,sheets:data.sheets,counts:data.counts,cfg:data.cfg});
      Object.assign(input.cfg,{sets:true,setLevels:1,pairSingles:true,setBudget:240,placement:'box'});
      for (const t of input.types) delete t._base;
      const engine=Core.create({...input,pairProposals:true});
      engine.setPlan(input.counts);
      if (engine.stats.pocketAssemblies && Date.now()<deadline) {
        const trial={...data,cfg:{...data.cfg,pairTimeMs:2500}};
        refinePairs(engine,exact,trial,order,queue,accept);
      }
    }
    if(data.cfg.interlock && rails.length>=2 && Date.now()<deadline) {
      const input=structuredClone({types:data.types,sheets:data.sheets,counts:data.counts,cfg:data.cfg});
      Object.assign(input.cfg,{sets:true,setLevels:1,pairSingles:true,pocketAssembly:false,setBudget:360,placement:'box'});
      input.cfg.spacing+=0.012;
      input.cfg.margin+=0.01;
      for (const t of input.types) delete t._base;
      const engine=Core.create(input);
      input.cfg.pairTimeMs=4500;
      refinePairs(engine,exact,input,order,queue,accept);
    }
    if(data.cfg.redistribute && best.sheets.length>1) {
      if(Date.now()<deadline) repeatDense(Core,data,exact,order,queue,deadline,accept);
      let seed=seedOf(data.cfg,217);
      const random=()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
      for (const triangles of [false,true]) {
        if(Date.now()>=deadline) break;
        const parts=best.sheets.flatMap(s=>s.placements).filter(p=>{
          const n=data.types[p.t].rings[0].length;
          return n===4 || (triangles && n===3);
        });
        if(!parts.length || parts.length===order.length ||
           (triangles && !parts.some(p=>data.types[p.t].rings[0].length===3))) continue;
        const refill=exact.refillPlan(best,new Set(parts.map(p=>p.id)),queue);
        for(let i=0;i<400 && Date.now()<deadline;i++) {
          const trial=parts.map(p=>({id:p.id,t:p.t,r:i<2 ? i : Math.floor(random()*2),
            key:data.types[p.t].area*(i<2?1:0.2+random())})).sort((a,b)=>b.key-a.key);
          accept(refill(trial,best));
        }
      }
    }
    return best;
  }

  async function evaluator(Core, data, exact, send) {
    const cfg = data.cfg;
    const shared = cfg.shareNfp && cache(data.sharedNfp, send);
    if (shared) data.labCache = shared;
    const explore = !data.workerCount || data.workerCount === 1 || data.workerIndex % 4 === 1;
    const clip = explore && cfg.clipper2 && await clipper();
    const tiers = [];
    let best = Infinity;
    if (explore && (clip || cfg.progressive) && cfg.trueShape && cfg.sets === false) {
      for (const scale of cfg.progressive ? [12,3] : [1]) {
        const input = structuredClone({ types:data.types, sheets:data.sheets, cfg, counts:data.counts });
        input.cfg.tolerance = (cfg.tolerance ?? 0.3)*scale;
        for (const t of input.types) delete t._base;
        tiers.push(Core.create({ ...input, labClip:clip, labCache:shared, labLevel:scale }));
      }
    }
    function evaluate(order, queue, partial, seed, pat, neighbors, pair, improve) {
      const standard = () => exact.evaluate(order,queue,partial,seed,pat,neighbors);
      if (seed || pat != null) return standard();
      let candidate;
      if (pair && cfg.geometrySeed && cfg.trueShape && cfg.sets === false && cfg.preRotate && cfg.rotations === 4) {
        // Only this seed groups one-offs. Build it on demand, leaving all other workers free.
        const input = structuredClone({ types:data.types, sheets:data.sheets, cfg, counts:data.counts });
        Object.assign(input.cfg, { sets:true, setLevels:1, pairSingles:true, setBudget:240, placement:'box' });
        const paired = Core.create({ ...input, labCache:shared, pairProposals:true });
        const deadline = Date.now()+(cfg.pairTimeMs ?? 19000)*SAFE, meter = {left:Math.round((cfg.pairTimeMs ?? 19000)/evalMs(data))};
        if (cfg.pairPortfolio!==false && cfg.placement==='gravity') {
          const pockets=data.types.some(t=>t.rings[0].length>4);
          const stop=Math.min(deadline,Date.now()+(pockets?16000:9000)*SAFE);
          let boxes, rectLeft=Math.round(Math.min(cfg.pairTimeMs ?? 19000,pockets?16000:9000)*RECT_PER_MS);
          for (const rectSeed of pockets?[2,29]:[21,3,13]) {
            const trial={...data,cfg:{...cfg,rectSeed}};
            const before=stats.rectSteps;
            const result=rectangleSearch(exact,trial,order,queue,stop,v=>{
              if (improve && (!boxes || v.fitness<boxes.fitness)) improve(v);
            },undefined,rectLeft);
            rectLeft-=stats.rectSteps-before;
            if (!result) break;
            if (!boxes || result.fitness<boxes.fitness) boxes=result;
            if (rectLeft<=0 || Date.now()>=stop) break;
          }
          if (boxes) {
            if (boxes.sheets.length>1 && pocketJob(data) && Date.now()<deadline) {
              const trial={...data,cfg:{...cfg,pocketAssembly:true,interlock:false,redistribute:false}};
              return extend(Core,trial,exact,boxes,order,queue,deadline,improve);
            }
            return polishOffcut(exact,data,boxes,queue,improve);
          }
        }
        let bestPair = refinePairs(paired,exact,data,order,queue,improve,meter);
        if (cfg.pairPortfolio !== false && bestPair && Date.now()<deadline) {
          packEnvelope(exact,data,bestPair,queue,1,deadline,v=>{
            if (v.fitness < bestPair.fitness) {
              bestPair = v;
              if (improve) improve(v);
            }
          },Math.round(650*RECT_PER_MS));
          const polish = () => {
            bestPair = repackTail(exact,data,bestPair,queue,deadline,improve);
          };
          const offer = v => {
            if (v.fitness>=bestPair.fitness) return;
            bestPair = v;
            if (improve) improve(v);
          };
          polish();
          let pitched;
          for (const [pitchPairs,exchangeGroups] of [[false,true],[true,true],[true,false]]) {
            if (meter.left<7 || Date.now()>=deadline) break;
            const trial = {...data,cfg:{...cfg,pitchPairs,exchangeGroups}};
            if (pitchPairs && !pitched) {
              const input = structuredClone({types:data.types,sheets:data.sheets,counts:data.counts,cfg:paired.cfg});
              input.cfg.pitchPairs = true;
              pitched = Core.create({...input,labCache:shared,pairProposals:true});
            }
            const previous = bestPair;
            refinePairs(pitchPairs ? pitched : paired,exact,trial,order,queue,offer,meter);
            if (previous!==bestPair) polish();
          }
        }
        if (bestPair && cfg.pairPortfolio===undefined && cfg.placement==='gravity' &&
            bestPair.sheets.length>1 && (pocketJob(data) || data.types.some(t=>t.rings[0].length>=10))) {
          // Stream the primary result first. Extra work is limited to this
          // experimental seed and cannot replace it with a wider last sheet.
          const extra={...data,cfg:{...cfg,interlock:true,redistribute:true,pocketAssembly:pocketJob(data)}};
          return extend(Core,extra,exact,bestPair,order,queue,Date.now()+9000*SAFE,improve);
        }
        return bestPair ? polishOffcut(exact,data,bestPair,queue,improve) : standard();
      } else if (partial || !tiers.length) return standard();
      else for (const tier of tiers) {
        const layout = tier.evaluate(order,queue,null,false,undefined,neighbors);
        if (!layout.unplaced.length && (!candidate || layout.fitness < candidate.fitness)) candidate = layout;
        if (candidate && candidate.fitness >= best) break;
      }
      if (!candidate) return standard();
      const verified = verify(exact,candidate,queue);
      if (!verified) return standard();
      best = Math.min(best,verified.fitness);
      return verified;
    }
    /* Sheet-by-sheet filling (cfg.sheetFill) on this one thread, after the paired search and with its result as the layout
     * to beat. The app's workers do not come here: with several of them SheetFill.createDriver gives it slices of its own. */
    const fillClip = cfg.sheetFill && !data.workerCount && cfg.sheetFillClipper2 !== false ? await clipper().catch(() => undefined) : undefined;
    function filled(order, queue, partial, seed, pat, neighbors, pair, improve) {
      const first = evaluate(order, queue, partial, seed, pat, neighbors, pair, improve);
      const Fill = root.SheetFill || (typeof require === 'function' ? require('./sheet-fill') : null);
      if (!pair || !cfg.sheetFill || data.workerCount || !Fill) return first;
      const search = Fill.create(Core, data, exact, queue, { incumbent: first, cache: shared, clip: fillClip });
      if (!search) return first;
      search.run(Infinity, v => { v.by = 'fill'; if (improve) improve(v); });
      return search.best;
    }
    return { evaluate: filled, shared };
  }
  root.SearchLab = { stats, allocate, cache, clipper, evaluator, verify, extend, rectangleSearch, blockSearch, packingBlocks, reserveColumn, packEnd, packEnvelope };
  if (typeof module !== 'undefined') module.exports = root.SearchLab;
})(globalThis);
