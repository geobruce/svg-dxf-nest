#!/usr/bin/env node
/* The example of the film "How the nesting works": a small puzzle, really worked out with the methods of the engines, in their simplest form:
 * no-fit polygons (Clipper), placing one by one in an order, an order search, taking parts out and putting them back, and overlap and separate
 * with a weight per pair. Writes explain-data.json next to it. It stops on the clock, so another computer can end a little
 * differently; the file in the repository is the one in the film.   node tools/animations/explain-data.js [seed] */
'use strict';
const fs = require('fs'), path = require('path'), C = require('../../lib/clipper.js'), CL = C.ClipperLib || C;
const K = 1000, W = 186, H = 70, GAP = 1.2, EDGE = 1.2; // mm; grown parts may touch each other and the edge of the shrunken sheet
let seed = +(process.argv[2] || 104); const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const circle = (r, n = 40) => Array.from({ length: n }, (_, i) => [r + r * Math.cos(i * 2 * Math.PI / n), r + r * Math.sin(i * 2 * Math.PI / n)]);
const TYPES = [
  { name: 'L', r: [[0, 0], [46, 0], [46, 13], [13, 13], [13, 38], [0, 38]] },
  { name: 'wedge', r: [[0, 0], [40, 0], [0, 24]] },
  { name: 'U', r: [[0, 0], [36, 0], [36, 28], [27, 28], [27, 9], [9, 9], [9, 28], [0, 28]] },
  { name: 'disc', r: circle(9, 24) },
  { name: 'cross', r: [[8, 0], [16, 0], [16, 8], [24, 8], [24, 16], [16, 16], [16, 24], [8, 24], [8, 16], [0, 16], [0, 8], [8, 8]] },
  { name: 'T', r: [[0, 0], [30, 0], [30, 9], [20, 9], [20, 26], [10, 26], [10, 9], [0, 9]] },
  { name: 'strip', r: [[0, 0], [44, 0], [44, 8], [0, 8]] },
  { name: 'stairs', r: [[0, 0], [12, 0], [12, 9], [24, 9], [24, 18], [36, 18], [36, 27], [24, 27], [0, 9]] },
  { name: 'plate', r: [[7, 0], [33, 0], [26, 18], [0, 18]] },
  { name: 'washer', r: circle(6, 18) },
  { name: 'square', r: [[0, 0], [11, 0], [11, 11], [0, 11]] },
];
const COUNT = [1, 2, 1, 2, 1, 2, 2, 2, 2, 2, 2], ITEMS = COUNT.flatMap((n, t) => Array(n).fill(t)), ANG = [0, 90, 180, 270];
const toC = (r) => r.map(([x, y]) => ({ X: Math.round(x * K), Y: Math.round(y * K) })), fromC = (r) => r.map((p) => [p.X / K, p.Y / K]);
const orient = (p) => { if (!CL.Clipper.Orientation(p)) p.reverse(); return p; };
const union = (paths) => { const c = new CL.Clipper(), o = []; c.AddPaths(paths, CL.PolyType.ptSubject, true); c.Execute(CL.ClipType.ctUnion, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero); return o; };
// a part turned about its own origin and grown by half the gap
const turned = TYPES.map((T) => ANG.map((a) => {
  const c = Math.round(Math.cos(a * Math.PI / 180)), s = Math.round(Math.sin(a * Math.PI / 180)), real = T.r.map(([x, y]) => [x * c - y * s, x * s + y * c]);
  const off = new CL.ClipperOffset(2, 0.05 * K), o = []; off.AddPath(orient(toC(real)), CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); off.Execute(o, GAP / 2 * K);
  const big = orient(o[0]), X = big.map((p) => p.X), Y = big.map((p) => p.Y); return { real, big, x0: Math.min(...X), x1: Math.max(...X), y0: Math.min(...Y), y1: Math.max(...Y) };
}));
const area = TYPES.map((T) => Math.abs(T.r.reduce((s, p, i) => { const q = T.r[(i + 1) % T.r.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2));
// where the origin of B may not be when A stands at 0,0
const cache = new Map();
function nfp(ta, a, tb, b) {
  const k = [ta, a, tb, b].join(); if (cache.has(k)) return cache.get(k);
  const A = turned[ta][a].big, nB = orient(turned[tb][b].big.map((p) => ({ X: -p.X, Y: -p.Y }))), band = CL.Clipper.MinkowskiSum(nB, A, true).map((p) => orient(p.slice()));
  const at = (P, q) => P.map((p) => ({ X: p.X + q.X, Y: p.Y + q.Y }));
  const n = CL.Clipper.CleanPolygons(union(union(CL.Clipper.MinkowskiSum(nB, A, true)).concat([at(A, nB[0]), at(nB, A[0])])), 5).filter((p) => p.length > 2 && Math.abs(CL.Clipper.Area(p)) > 2e4); cache.set(k, n); return n;
}
const inner = (t, a) => { const o = turned[t][a], e = (EDGE - GAP / 2) * K; return { x0: e - o.x0, x1: W * K - e - o.x1, y0: e - o.y0, y1: H * K - e - o.y1 }; };
// the free places of a part: the inside of the sheet minus the no-go zones of what lies there; a hair smaller zones keep exact fits
const shrink = new Map();
function free(t, a, placed) {
  const i = inner(t, a); if (i.x1 < i.x0 || i.y1 < i.y0) return [];
  const c = new CL.Clipper(), o = [];
  c.AddPath([{ X: i.x0, Y: i.y0 }, { X: i.x1, Y: i.y0 }, { X: i.x1, Y: i.y1 }, { X: i.x0, Y: i.y1 }], CL.PolyType.ptSubject, true);
  for (const p of placed) { const k = [p.t, p.a, t, a].join(); if (!shrink.has(k)) { const f = new CL.ClipperOffset(), q = []; f.AddPaths(nfp(p.t, p.a, t, a), CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); f.Execute(q, -8); shrink.set(k, q); } c.AddPaths(shrink.get(k).map((r) => r.map((q) => ({ X: q.X + Math.round(p.x * K), Y: q.Y + Math.round(p.y * K) }))), CL.PolyType.ptClip, true); }
  c.Execute(CL.ClipType.ctDifference, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero); return o;
}
const right = (p) => p.x + turned[p.t][p.a].x1 / K, length = (L) => Math.max(...L.map(right));
function place(order, keep, want) { // order [{id, a}] (a: the direction asked for; undefined: the best of the four)
  const L = (keep || []).slice(), log = [];
  for (const o of order) {
    const t = ITEMS[o.id]; let best = null;
    for (const a of o.a === undefined ? [0, 1, 2, 3] : [o.a]) for (const r of free(t, a, L)) for (const v of r) { const p = { id: o.id, t, a, x: v.X / K, y: v.Y / K }, s = right(p) * 10 + (p.y + turned[t][a].y0 / K) * 0.5 + p.x; if (!best || s < best.s) best = { s, p }; }
    if (!best) return null;
    if (want) log.push({ free: free(t, best.p.a, L).map(fromC), p: best.p });
    L.push(best.p);
  }
  return want ? { L, log } : L;
}
const shuffle = (l) => { l = l.slice(); for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; } return l; };
const out = { W, H, gap: GAP, types: TYPES.map((T, t) => ({ name: T.name, r: T.r, big: fromC(turned[t][0].big) })), items: ITEMS };
const T0 = Date.now(), tick = (n) => console.log(n, ((Date.now() - T0) / 1000).toFixed(1) + ' s');
const pose = (L) => L.map((p) => [p.id, +p.x.toFixed(3), +p.y.toFixed(3), p.a]), total = ITEMS.reduce((s, t) => s + area[t], 0), ids = ITEMS.map((_, i) => i);

// 1. the no-fit polygon of one pair
out.nfp = { a: 0, b: 1, line: nfp(0, 0, 1, 0).map(fromC) };
// 2. orders: a careless one, then better and better ones (a population; children by crossover and small changes)
const ok = (o) => { const L = place(o); return L && { o, L, len: length(L) }; };
let pop = []; while (pop.length < 26) { const g = ok(shuffle(ids).map((id) => ({ id, a: Math.floor(rnd() * 4) }))); if (g) pop.push(g); }
pop.sort((a, b) => b.len - a.len); out.gens = [{ gen: 0, len: pop[0].len, order: pop[0].o.map((o) => [o.id, o.a]), L: pose(pop[0].L) }];
pop.sort((a, b) => a.len - b.len); const mark = (g) => { const l = out.gens[out.gens.length - 1]; if (pop[0].len < l.len - 0.5) out.gens.push({ gen: g, len: pop[0].len, order: pop[0].o.map((o) => [o.id, o.a]), L: pose(pop[0].L) }); }; mark(1);
for (let g = 2; g <= 26 && Date.now() - T0 < 25000; g++) {
  const next = pop.slice(0, 3);
  while (next.length < 26) {
    const pick = () => pop[Math.floor(rnd() * rnd() * pop.length)], m = pick().o, f = pick().o, cut = Math.floor(rnd() * m.length), head = m.slice(0, cut), child = head.concat(f.filter((o) => !head.some((h) => h.id === o.id))).map((o) => Object.assign({}, o));
    for (let i = 0; i < child.length; i++) { if (rnd() < 0.1) { const j = Math.min(child.length - 1, i + 1); [child[i], child[j]] = [child[j], child[i]]; } if (rnd() < 0.1) child[i].a = Math.floor(rnd() * 4); }
    const c = ok(child); if (c) next.push(c);
  }
  pop = next.sort((a, b) => a.len - b.len); mark(g);
}
let best = pop[0]; tick('orders');
// 3. one by one, with the free places at every step (the order of the best list)
out.one = place(best.o, null, true).log.map((s) => ({ free: s.free, p: pose([s.p])[0] }));
// 4. take some out, put them back
out.repair = []; let cur = best.L;
for (let i = 0; i < 1500 && Date.now() - T0 < 58000; i++) {
  const far = cur.slice().sort((a, b) => right(b) - right(a)), outs = new Set(far.slice(0, 1 + Math.floor(rnd() * 3)).map((p) => p.id)), many = 3 + Math.floor(rnd() * 5); const near = shuffle(cur); for (const p of near) if (outs.size < many) outs.add(p.id);
  const keep = cur.filter((p) => !outs.has(p.id)), L = place(shuffle([...outs]).map((id) => ({ id })), keep);
  if (!L || length(L) > length(cur) + 0.001) continue;
  if (length(L) < length(cur) - 0.15) { out.repair.push({ from: pose(cur), out: [...outs], L: pose(L), len: length(L) }); cur = L; } else if (i % 3 === 0) cur = L; // (equally good: a new start)
}
// 5. overlap and separate: a shorter sheet, parts pushed in, moved to where they overlap least; pairs that stay stuck count more and more
const seg2 = (px, py, a, b) => { const dx = b.X - a.X, dy = b.Y - a.Y, l = dx * dx + dy * dy, k = l ? Math.max(0, Math.min(1, ((px - a.X) * dx + (py - a.Y) * dy) / l)) : 0; return [a.X + k * dx, a.Y + k * dy]; };
function depth(q, p, near) { // how far p must move to get free of q
  const N = nfp(q.t, q.a, p.t, p.a), px = (p.x - q.x) * K, py = (p.y - q.y) * K; let inside = false, d = 1e18, b = null;
  for (const r of N) for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const u = r[i], v = r[j]; if (u.Y > py !== v.Y > py && px < (v.X - u.X) * (py - u.Y) / (v.Y - u.Y) + u.X) inside = !inside; const c = seg2(px, py, u, v), e = (c[0] - px) ** 2 + (c[1] - py) ** 2; if (e < d) { d = e; b = c; } }
  if (!inside) return 0; d = Math.sqrt(d) / K; if (near) { near[0] = p.x + (b[0] - px) / K; near[1] = p.y + (b[1] - py) / K; } return d < 0.03 ? 0 : d;
}
function separate(L, len, steps) {
  L = L.map((p) => Object.assign({}, p)); const w = new Map(), key = (a, b) => (a < b ? a * 100 + b : b * 100 + a), W1 = (a, b) => w.get(key(a, b)) || 1, frames = [];
  const room = (t, a) => { const i = inner(t, a); return { x0: i.x0 / K, x1: i.x1 / K - (W - len), y0: i.y0 / K, y1: i.y1 / K }; };
  const cost = (p) => L.reduce((s, q) => s + (q.id === p.id ? 0 : depth(q, p) * W1(p.id, q.id)), 0), clampIn = (p) => { const r = room(p.t, p.a); p.x = Math.max(r.x0, Math.min(r.x1, p.x)); p.y = Math.max(r.y0, Math.min(r.y1, p.y)); return p; };
  L.forEach(clampIn);
  const state = () => ({ L: pose(L), pairs: L.flatMap((p, i) => L.slice(i + 1).map((q) => [p.id, q.id, +depth(q, p).toFixed(2), W1(p.id, q.id)]).filter((x) => x[2] > 0)) });
  frames.push(state());
  for (let it = 0; it < steps; it++) {
    const bad = shuffle(L.filter((p) => cost(p) > 0)); if (!bad.length) return { L, frames };
    for (const p of bad) {
      let b = Object.assign({}, p), bc = cost(p); if (!bc) continue;
      for (let k = 0; k < 46; k++) { const a = rnd() < 0.6 ? p.a : Math.floor(rnd() * 4), r = room(p.t, a), c = clampIn({ id: p.id, t: p.t, a, x: k % 3 ? r.x0 + rnd() * (r.x1 - r.x0) : p.x + (rnd() - 0.5) * 16, y: k % 3 ? r.y0 + rnd() * (r.y1 - r.y0) : p.y + (rnd() - 0.5) * 16 }); let cc = cost(c);
        for (let m = 0; m < 6 && cc > 0; m++) { let worst = null, wd = 0; const n = [0, 0]; for (const q of L) if (q.id !== p.id) { const d = depth(q, c) * W1(p.id, q.id); if (d > wd) { wd = d; worst = q; } } if (!worst) break; depth(worst, c, n); const e = clampIn(Object.assign({}, c, { x: n[0], y: n[1] })), ec = cost(e); if (ec >= cc) break; Object.assign(c, e); cc = ec; }
        if (cc < bc - 1e-6) { b = c; bc = cc; } if (!bc) break; }
      Object.assign(p, b);
    }
    for (let i = 0; i < L.length; i++) for (let j = i + 1; j < L.length; j++) { const d = depth(L[j], L[i]), k = key(L[i].id, L[j].id); if (d) w.set(k, W1(L[i].id, L[j].id) * (1.2 + 0.6 * Math.min(1, d / 4))); else if (w.has(k)) w.set(k, Math.max(1, w.get(k) * 0.95)); }
    frames.push(state());
  }
  return null;
}
tick('repair'); out.push = []; let len = length(cur);
for (let tries = 0, cutBy = 0.045; tries < 40 && Date.now() - T0 < 100000;) { const to = len * (1 - cutBy) + EDGE - GAP / 2, r = separate(cur, to, 220); tries++; if (r) { cur = r.L; const now = length(cur); out.push.push({ from: len, len: now, frames: r.frames }); len = now; } else if (out.push.length || tries % 2 === 0) cutBy = Math.max(0.006, cutBy * 0.8); }
out.total = total; fs.writeFileSync(path.join(__dirname, process.argv[3] || 'explain-data.json'), JSON.stringify(out));
const pc = (l) => (100 * total / (l * H)).toFixed(1) + '%';
console.log('orders', out.gens.map((g) => g.gen + ':' + g.len.toFixed(1) + ' ' + pc(g.len)).join(' | ')); console.log('repair', out.repair.map((r) => r.len.toFixed(1) + ' ' + pc(r.len)).join(' | ')); console.log('push', out.push.map((r) => r.len.toFixed(1) + ' ' + pc(r.len) + ' (' + r.frames.length + ')').join(' | '), 'nfp rings', out.nfp.line.length, 'KB', fs.statSync(path.join(__dirname, 'explain-data.json')).size >> 10);
