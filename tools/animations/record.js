/* The nestings the animations show, made by the app itself in headless Chrome and kept in debug/animations/<name>.json (not in the
 * repository: some come from drawings that are not public). A recording: {parts: [{rings, lines}], sheets: [{w, h, rings, zones}],
 * frames: [{ms, left, sheets: [{si, times, at: [[id, part, x, y, angle, mirrored, locked]]}]}], cuts, extra}. */
'use strict';
const fs = require('fs'), path = require('path');
const { sl } = require('./chrome');

// in the page
const HELP = `
  const A = NestApp, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const thin = (r, tol) => { // fewer points: a drawing of a few hundred pixels does not show 0.05 mm
    if (r.length < 8) return r;
    const keep = new Uint8Array(r.length), st = [[0, r.length - 1]]; keep[0] = keep[r.length - 1] = 1;
    while (st.length) { const [a, b] = st.pop(); let m = 0, k = -1; const [ax, ay] = r[a], dx = r[b][0] - ax, dy = r[b][1] - ay, l = Math.hypot(dx, dy);
      for (let i = a + 1; i < b; i++) { const d = l < 1e-9 ? Math.hypot(r[i][0] - ax, r[i][1] - ay) : Math.abs((r[i][0] - ax) * dy - (r[i][1] - ay) * dx) / l; if (d > m) { m = d; k = i; } }
      if (m > tol) { keep[k] = 1; st.push([a, k], [k, b]); } }
    return r.filter((_, i) => keep[i]);
  };
  const R2 = (r) => r.map((p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]);
  const Rec = {
    frames: [], t0: 0, last: null,
    parts: [], sheets: [], seenP: new Map(), seenS: new Map(),
    part(look, t) { const p = look.part(t); if (!this.seenP.has(p.outer)) { const X = p.outer.map((q) => q[0]), Y = p.outer.map((q) => q[1]), tol = Math.max(Math.max(...X) - Math.min(...X), Math.max(...Y) - Math.min(...Y)) / 1500;
      this.seenP.set(p.outer, this.parts.length); this.parts.push({ rings: [p.outer].concat(p.holes || []).map((r) => R2(thin(r, tol))), lines: (p.extras || []).map((e) => ({ closed: !!e.closed, pts: R2(thin(e.pts, tol)) })) }); } return this.seenP.get(p.outer); },
    sheet(look, si) { const s = look.sheet(si), k = JSON.stringify([s.w, s.h, s.rings.map((r) => r.length), s.rings[0][0], (s.keepouts || []).length]); if (!this.seenS.has(k)) { this.seenS.set(k, this.sheets.length); this.sheets.push({ w: s.w, h: s.h, rings: s.rings.map(R2), zones: s.keepouts && !s.locked ? s.keepouts.map(R2) : [] }); } return this.seenS.get(k); },
    take(b, ms) { const L = b.layout, F = { ms, left: (L.unplaced || []).length, sheets: Series.fold(L).layout.sheets.map((s) => ({ si: this.sheet(b.lookup, s.si), times: s.times || 1, at: s.placements.map((p) => [p.id, this.part(b.lookup, p.t), +p.x.toFixed(2), +p.y.toFixed(2), +(p.angle || 0).toFixed(3), p.flip ? 1 : 0, p.locked ? 1 : 0]) })) }; this.frames.push(F); return F; },
    out(extra) { return { parts: this.parts, sheets: this.sheets, frames: this.frames, extra: extra || {} }; },
  };
  // nests until ms have passed (or quiet ms went by without a better layout) and keeps every better layout
  const nest = async (ms, quiet) => { const t0 = Date.now(); let t1 = t0; A.start(); while (Date.now() - t0 < ms && !(quiet && A.best && Date.now() - t1 > quiet)) { await sleep(60); const b = A.best; if (b && !b.layout.start && b.layout !== Rec.last) { Rec.last = b.layout; Rec.take(b, Date.now() - t0); t1 = Date.now(); } if (!A.run && Date.now() - t0 > 1500) break; } if (A.run) A.pause(); await sleep(400); if (A.best && A.best.layout !== Rec.last) { Rec.last = A.best.layout; Rec.take(A.best, Date.now() - t0); } };
  const load = async (key, set, sheets) => { await A.loadExample(key); Object.assign(A.settings, set || {}); if (sheets) A.setSheets(sheets); A.renderLists(); await sleep(150); };
  const shape = (kind, p, qty) => { const o = SheetShapes.rings(kind, p); return { w: o.w, h: o.h, qty: qty || 1, shape: { kind, p, rings: o.rings } }; };
  const cuts = (o) => { const b = A.best, c = Cuts.compute(b.layout, b.lookup, Object.assign({ mode: 'off', gap: 2, grid: 0, maxPiece: 0, skelGap: 1, axis: 'x', thin: false, thinTarget: 150 }, o)); return c.sheets.map((s, i) => ({ sheet: i, rem: s.rem ? { cut: (s.rem.cutSegments || [s.rem.cut]).map(R2), area: s.rem.remnant && s.rem.remnant[0] ? R2(s.rem.remnant[0]) : null } : null, skel: (s.skel || []).map(R2) })); };
  const kitchen = async (re) => { const names = (await (await fetch('/kitchen/list.json')).json()).filter((n) => re.test(n)); for (const n of names) A.importText(n, await (await fetch('/kitchen/' + n)).text(), { opts: { outerAsSheet: true } }); const d = []; for (const it of A.items()) if (it.isSheet) it.qty = 0; await sleep(100); return names; };
`;
const K = { spacing: 8, margin: 10, allowMirror: false };
const S18 = '[{w:2500,h:1250,qty:12}]';

// name -> {private: from drawings that are not public, js} or {steps(c)} (with the mouse)
const RECORDINGS = {
  meccano: { js: `await load('rounded',{},[{w:400,h:300,qty:4}]); await nest(25000,9000); return Rec.out({remnant:cuts({mode:'straight'}),stepped:cuts({mode:'stepped'}),skeleton:cuts({thin:true,thinTarget:60})});` },
  clock: { js: `await load('clock',{},[{w:860,h:450,qty:3}]); await nest(25000,9000); return Rec.out();` },
  clockFlat: { js: `await load('clock',{partInPart:false,fillHoles:false,sets:false},[{w:860,h:450,qty:3}]); await nest(16000,7000); return Rec.out();` },
  tightGap: { js: `await load('rounded',{spacing:1,margin:2},[{w:400,h:300,qty:4}]); await nest(12000,5000); return Rec.out();` },
  wideGap: { js: `await load('rounded',{spacing:7,margin:20},[{w:400,h:300,qty:6}]); await nest(12000,5000); return Rec.out();` },
  shapes: { js: `await load('rounded',{},[shape('L',{W:420,H:300,leg:170,foot:130,corner:'tr'}),shape('U',{W:420,H:300,lenL:300,lenR:210,left:120,right:130,base:110,open:'top'}),shape('round',{d:300}),{w:400,h:300,qty:2}]); await nest(25000,9000); return Rec.out();` },
  offcutSheet: { js: `await load('rounded',{},[{w:400,h:300,qty:4}]); A.importText('offcut.svg','<svg xmlns="http://www.w3.org/2000/svg" width="430mm" height="300mm" viewBox="0 0 430 300"><path d="M12 60C40 8 120 22 190 10S330 0 380 34S436 120 418 190S380 292 300 288S190 262 120 284S14 270 8 200S-4 100 12 60Z"/></svg>'); const it=A.items()[A.items().length-1]; it.isSheet=true; it.qty=1; A.setSheets([]); await sleep(200); await nest(14000,6000); return Rec.out();` },
  turn1: { js: `await load('rounded',{rotations:1,freeRotation:false,preRotate:false,edgeAlign:false,fillAngles:false,sets:false,patterns:false},[{w:400,h:300,qty:5}]); await nest(12000,5000); return Rec.out();` },
  turn4: { js: `await load('rounded',{rotations:4},[{w:400,h:300,qty:5}]); await nest(12000,5000); return Rec.out();` },
  turnFree: { js: `await load('rounded',{freeRotation:true},[{w:400,h:300,qty:5}]); await nest(25000,9000); return Rec.out();` },
  series: { js: `await load('rounded',{},[{w:400,h:300,qty:100}]); const L=A.items().filter(i=>!i.isSheet); L.forEach((it,i)=>{ it.qty = i===11 ? 1000 : 0; }); A.renderLists(); await nest(45000,14000); return Rec.out();` },
  filler: { js: `await load('rounded',{},[{w:400,h:300,qty:4}]); const L=A.items().filter(i=>!i.isSheet).sort((a,b)=>a.area-b.area); L[0].filler=true; L[0].qty=0; L[1].filler=true; L[1].qty=0; L.forEach((it,i)=>{ if(i>1) it.qty=Math.ceil(it.qty*0.7); }); A.renderLists(); await nest(110000); return Rec.out();` },
  stairs: { private: true, js: `await load('staircase'); await nest(60000,20000); return Rec.out({remnant:cuts({mode:'straight',gap:5})});` },
  stairsMirrorOff: { private: true, js: `await load('staircase',{allowMirror:false}); await nest(25000,9000); return Rec.out();` },
  kitchen: { private: true, js: `await kitchen(/birch-ply-18mm/); Object.assign(A.settings,${JSON.stringify(K)}); A.setSheets(${S18}); await nest(30000,10000); return Rec.out({skeleton:cuts({maxPiece:600,skelGap:6}),remnant:cuts({mode:'straight',gap:8})});` },
  kitchenCheap: { private: true, js: `await kitchen(/cheap-ply-15mm/); Object.assign(A.settings,${JSON.stringify(K)}); A.setSheets(${S18}); await nest(20000,8000); return Rec.out();` },
  kitchenThin: { private: true, js: `await kitchen(/cheap-ply-6mm/); Object.assign(A.settings,${JSON.stringify(K)}); A.setSheets(${S18}); await nest(20000,8000); return Rec.out();` },
  clamps: { private: true, js: `await kitchen(/birch-ply-18mm/); Object.assign(A.settings,${JSON.stringify(K)}); const s={w:2500,h:1250,qty:12,koMode:'auto',fixtures:{pos:['tl','tc','tr','bl','bc','br'],dia:140,inset:60}}; SheetEditor.syncFixtures(s,2500,1250); A.setSheets([s]); await nest(30000,10000); return Rec.out();` },
  grain: { private: true, js: `await kitchen(/birch-ply-18mm/); Object.assign(A.settings,${JSON.stringify(K)}); A.items().filter(i=>!i.isSheet).forEach(it=>{it.orient={rotations:null,flip:null,grain:it.w>=it.h?0:90};}); A.setSheets([{w:2500,h:1250,qty:12,grain:'x'}]); await nest(25000,9000); return Rec.out();` },
  // the quick start with the real buttons and the clock running: 3 seconds to look before every click, 10 seconds of nesting
  quick: { steps: async (c) => {
    await c.run(HELP + `window.Rec=Rec; window.dl=0; const cl=HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click=function(){ if(this.download) window.dl++; else cl.call(this); }; return 1;`);
    return c.run(HELP + `Object.assign(Rec, window.Rec); const $=(i)=>document.getElementById(i), T0=Date.now(); let first=0;
      await sleep(3000); $('btnExampleMeccano').click(); await sleep(3000); $('btnToNest').click(); await sleep(3000); $('btnStart2').click(); const t1=Date.now();
      while(Date.now()-t1<(first?first+10000:60000)){ await sleep(50); const b=A.best; if(b&&!b.layout.start&&b.layout!==Rec.last){ Rec.last=b.layout; Rec.take(b,Date.now()-t1); if(!first) first=Date.now()-t1; } }
      $('btnToExport').click(); await sleep(3000); $('btnDXF').click(); await sleep(300); if(!window.dl) throw new Error('nothing was exported');
      return Rec.out({seconds:Math.round((Date.now()-T0)/1000),first});`);
  } },
  // a part dragged with the mouse: the layout before and after
  hand: { steps: async (c) => {
    await c.run(HELP + `await load('rounded',{},[{w:400,h:300,qty:4}]); document.getElementById('sn3').click(); await nest(14000,6000); window.Rec=Rec; return 1;`);
    const at = (x, y) => c.run(`const v=document.getElementById('view'),r=v.getBoundingClientRect(),b=v.viewBox.baseVal;return [r.left+(${x}-b.x)/b.width*r.width,r.top+(${y}-b.y)/b.height*r.height]`);
    // the largest part near the left of the first sheet goes to its middle
    const p = await c.run(`const F=Rec.frames[Rec.frames.length-1].sheets[0].at.map(q=>({q,r:Rec.parts[q[1]].rings[0]})).map(({q,r})=>{const a=q[4]*Math.PI/180,P=r.map(([x,y])=>{x=q[5]?-x:x;return [x*Math.cos(a)-y*Math.sin(a)+q[2],x*Math.sin(a)+y*Math.cos(a)+q[3]]});let A=0,X=0,Y=0;for(let i=0;i<P.length;i++){const u=P[i],v=P[(i+1)%P.length],k=u[0]*v[1]-v[0]*u[1];A+=k;X+=(u[0]+v[0])*k;Y+=(u[1]+v[1])*k}return {id:q[0],a:Math.abs(A/2),x:X/3/A,y:Y/3/A,n:Rec.parts[q[1]].rings.length}}).filter(o=>o.x<130&&o.a>700&&o.a<3500).sort((a,b)=>b.a-a.a);return F.slice(0,6)`);
    for (const o of p) {
      for (const [tx, ty] of [[230, 150], [260, 190], [200, 110]]) {
        const a = await at(o.x, o.y), b = await at(tx, ty);
        await c.mouse('mouseMoved', a[0], a[1], { buttons: 0, button: 'none' }); await c.mouse('mousePressed', a[0], a[1]);
        for (let i = 1; i <= 12; i++) { await c.mouse('mouseMoved', a[0] + (b[0] - a[0]) * i / 12, a[1] + (b[1] - a[1]) * i / 12); await sl(60); }
        await sl(1200); await c.mouse('mouseReleased', b[0], b[1]); await sl(6500);
        if (await c.run(`if(NestApp.best.layout===Rec.last)return false;Rec.last=NestApp.best.layout;Rec.take(NestApp.best,0);return true`)) return c.run(`return Object.assign(Rec.out({id:${o.id},to:[${tx},${ty}]}))`);
      }
    }
    throw new Error('no part could be moved');
  } },
  // the first sheet locked, then new parts arrive and the rest is nested again
  lock: { private: true, steps: async (c) => {
    await c.run(HELP + `await kitchen(/birch-ply-18mm/); Object.assign(A.settings,${JSON.stringify(K)}); A.setSheets(${S18}); document.getElementById('sn3').click(); await nest(12000,6000); window.Rec=Rec; return 1;`);
    const p = await c.run(`const q=Rec.frames[Rec.frames.length-1].sheets[0].at.map(q=>({q,r:Rec.parts[q[1]].rings[0]})).sort((a,b)=>b.r.length-a.r.length);const v=document.getElementById('view'),r=v.getBoundingClientRect(),b=v.viewBox.baseVal;const o=[];for(let x=100;x<2400;x+=170)for(let y=100;y<1200;y+=170)o.push([r.left+(x-b.x)/b.width*r.width,r.top+(y-b.y)/b.height*r.height]);return o`);
    for (const [x, y] of p) {
      await c.mouse('mouseMoved', x, y, { buttons: 0, button: 'none' }); await c.mouse('mousePressed', x, y); await c.mouse('mouseReleased', x, y); await sl(350);
      if (await c.run(`const b=[...document.querySelectorAll('.hand-bar button')].find(e=>e.textContent===I18n.t('lock.sheet'));if(!b)return false;b.click();return true`)) break;
    }
    await sl(600);
    return c.run(`${HELP} Object.assign(Rec,window.Rec); if(!NestApp.best.layout.sheets.some(s=>s.placements.some(p=>p.locked)))throw new Error('nothing locked'); Rec.last=NestApp.best.layout; Rec.take(NestApp.best,0); const n0=Rec.frames.length; await kitchen(/cheap-ply-15mm/); A.setSheets(NestApp.sheets()); await sleep(1000); await nest(16000,7000); if(Rec.frames.length===n0)throw new Error('nothing nested after the lock: record it again'); return Rec.out();`);
  } },
};

async function record(c, name) {
  const r = RECORDINGS[name];
  await c.go('/index.html?' + name + Date.now(), 'window.NestApp');
  await c.run("localStorage.setItem('svgdxfnest.tourSeen','1');const t=document.getElementById('tourBack');if(t)t.hidden=true;return 1");
  return r.steps ? r.steps(c) : c.run(HELP + r.js);
}
module.exports = { RECORDINGS, record };
