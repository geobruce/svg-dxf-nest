/* Drawing the animations of the manual: sheets, parts and a few signs, nothing of the app's own buttons and screens, so a change of
 * those needs no new animations. A scene is a function of the time t (seconds); Stage.frame(name, t) draws one picture. */
'use strict';
const C = document.getElementById('c'), X = C.getContext('2d', { willReadFrequently: true }), W = 960, H = 540;
const COL = { bg: '#f4ede1', sheet: '#e6dcc8', edge: '#8d8a7c', ink: '#2b3133', soft: '#626d71', accent: '#b4845f', green: '#2f8f67', mint: '#dff5ea', red: '#c0392b', white: '#fffdf8' };
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), mix = (a, b, k) => a + (b - a) * k;
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const seg = (t, a, b) => ease(clamp((t - a) / (b - a))), lin = (t, a, b) => clamp((t - a) / (b - a));
const colour = (i, a = 1) => `hsla(${(i * 137.508 + 20) % 360},52%,${66 + (i % 3) * 5}%,${a})`;
const box = (r) => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (const p of r) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); } return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 }; };
const areaOf = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return Math.abs(s / 2); };
const trace = (r, close = true) => { X.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) X.lineTo(r[i][0], r[i][1]); if (close) X.closePath(); };
const pathOf = (rings) => { const p = new Path2D(); for (const r of rings) { p.moveTo(r[0][0], r[0][1]); for (let i = 1; i < r.length; i++) p.lineTo(r[i][0], r[i][1]); p.closePath(); } return p; };

// ---------- recordings ----------
function ready(rec) {
  rec.parts.forEach((p) => { p.path = pathOf(p.rings); p.box = box(p.rings[0]); p.area = areaOf(p.rings[0]); p.net = p.rings.slice(1).reduce((s, r) => s - areaOf(r), p.area); });
  rec.sheets.forEach((s) => { s.path = pathOf(s.rings); s.area = areaOf(s.rings[0]); });
  rec.last = rec.frames[rec.frames.length - 1];
  rec.type = {}; for (const f of rec.frames) for (const s of f.sheets) for (const q of s.at) rec.type[q[0]] = q[1];
  return rec;
}
// where the parts of a frame are on the canvas: the sheets side by side (or in rows) inside the box b
function arrange(rec, f, b, o = {}) {
  const n = o.sheets || f.sheets.length, L = f.sheets.slice(0, n).map((s) => rec.sheets[s.si]);
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols), w = Math.max(...L.map((s) => s.w)), h = Math.max(...L.map((s) => s.h)), gap = o.gap === undefined ? 14 : o.gap, s = Math.min((b.w - gap * (cols - 1)) / (cols * w), (b.h - gap * (rows - 1)) / (rows * h));
    if (!best || s > best.s * 1.001) best = { s, cols, rows, w, h, gap };
  }
  const { s, cols, rows, w, h, gap } = best, tw = cols * w * s + gap * (cols - 1), th = rows * h * s + gap * (rows - 1);
  const spots = L.map((d, i) => { const c = i % cols, r = Math.floor(i / cols), inRow = Math.min(cols, n - r * cols), rw = inRow * w * s + gap * (inRow - 1); return { x: b.x + (b.w - rw) / 2 + c * (w * s + gap) + (w - d.w) * s / 2, y: b.y + (b.h - th) / 2 + r * (h * s + gap), s, d }; });
  const at = {};
  f.sheets.forEach((sh, i) => { if (i < n) for (const q of sh.at) at[q[0]] = { t: q[1], x: spots[i].x + q[2] * s, y: spots[i].y + q[3] * s, a: q[4], f: q[5] ? -1 : 1, s, k: i, locked: q[6] }; });
  return { spots, at, s, tw };
}
// parts laid loosely in rows inside a box (as the app shows them before the nesting)
function loose(rec, ids, b, s) {
  const list = ids.map((id) => ({ id, t: rec.type[id], p: rec.parts[rec.type[id]] })).sort((a, c) => Math.min(c.p.box.w, c.p.box.h) - Math.min(a.p.box.w, a.p.box.h)), at = {};
  let z = s || 1;
  for (let k = 0; k < 40; k++) {
    let x = 0, y = 0, rh = 0; const g = 5;
    for (const o of list) { const lie = o.p.box.h > o.p.box.w, w = (lie ? o.p.box.h : o.p.box.w) * z, h = (lie ? o.p.box.w : o.p.box.h) * z; if (x && x + w > b.w) { x = 0; y += rh + g; rh = 0; } const a = lie ? 90 : 0, c = lie ? [-o.p.box.cy, o.p.box.cx] : [o.p.box.cx, o.p.box.cy]; at[o.id] = { t: o.t, x: b.x + x + w / 2 - c[0] * z, y: b.y + y + h / 2 - c[1] * z, a, f: 1, s: z }; x += w + g; rh = Math.max(rh, h); }
    if (y + rh <= b.h) { for (const o of list) at[o.id].y += (b.h - y - rh) / 2; return at; }
    z *= 0.94;
  }
  return at;
}
const between = (p, q, k) => { if (!p) return q && Object.assign({}, q, { alpha: k }); if (!q) return Object.assign({}, p, { alpha: 1 - k }); let d = ((q.a - p.a) % 360 + 540) % 360 - 180; if (d < -179.99) d = 180; return { t: p.t, x: mix(p.x, q.x, k), y: mix(p.y, q.y, k), a: p.a + d * k, f: mix(p.f, q.f, k), s: mix(p.s, q.s, k), locked: q.locked, k: k < 0.5 ? p.k : q.k }; };
// (the middle of a part goes in a straight line, also when it turns)
const middle = (p, part) => { const b = part.box, r = p.a * Math.PI / 180, x = b.cx * p.f * p.s, y = b.cy * p.s; return [p.x + x * Math.cos(r) - y * Math.sin(r), p.y + x * Math.sin(r) + y * Math.cos(r)]; };
function move(rec, A, B, k, o = {}) {
  const out = {}, ids = [...new Set([...Object.keys(A), ...Object.keys(B)])], n = ids.length;
  ids.forEach((id, i) => {
    const kk = o.stagger ? ease(clamp((k * (1 + o.stagger) - o.stagger * (i / n)))) : k, p = between(A[id], B[id], kk);
    if (A[id] && B[id]) { const part = rec.parts[p.t], m = middle(A[id], part), q = middle(B[id], part), c = middle(p, part); p.x += mix(m[0], q[0], kk) - c[0]; p.y += mix(m[1], q[1], kk) - c[1]; }
    out[id] = p;
  });
  return out;
}

// ---------- drawing ----------
const D = {
  clear() { const z = window.STAGE_SCALE || 1; X.setTransform(z, 0, 0, z, 0, 0); X.globalAlpha = 1; X.setLineDash([]); X.fillStyle = COL.bg; X.fillRect(0, 0, W, H); },
  sheet(sp, o = {}) {
    X.save(); X.globalAlpha = o.alpha === undefined ? 1 : o.alpha; X.translate(sp.x, sp.y); X.scale(sp.s, sp.s); X.fillStyle = o.fill || COL.sheet; X.fill(sp.d.path, 'evenodd');
    if (o.grain) { X.save(); X.clip(sp.d.path, 'evenodd'); X.strokeStyle = 'rgba(150,110,60,.28)'; X.lineWidth = 1.2 / sp.s; for (let i = 0; i < 26; i++) { const y = sp.d.h * (i + 0.5) / 26; X.beginPath(); for (let k = 0; k <= 40; k++) { const x = sp.d.w * k / 40, yy = y + Math.sin(k * 0.35 + i * 1.7) * sp.d.h * 0.007 + Math.sin(k * 0.11 + i) * sp.d.h * 0.01; k ? X.lineTo(x, yy) : X.moveTo(x, yy); } X.stroke(); } X.restore(); }
    X.strokeStyle = COL.edge; X.lineWidth = 1.4 / sp.s; X.stroke(sp.d.path); X.restore();
  },
  part(rec, p, o = {}) {
    const q = rec.parts[p.t]; X.save(); X.globalAlpha = (p.alpha === undefined ? 1 : p.alpha) * (o.alpha === undefined ? 1 : o.alpha);
    X.translate(p.x, p.y); X.rotate(p.a * Math.PI / 180); X.scale(p.s * p.f, p.s);
    if (o.lift) { X.shadowColor = 'rgba(0,0,0,.35)'; X.shadowBlur = 14; X.shadowOffsetY = 6; }
    if (o.fill !== null) { X.fillStyle = o.fill || colour(p.t); X.fill(q.path, 'evenodd'); }
    X.shadowColor = 'transparent'; X.strokeStyle = o.stroke || COL.ink; X.lineWidth = (o.width || 0.9) / p.s; X.stroke(q.path);
    if (o.lines !== false && q.lines.length) { X.strokeStyle = o.stroke || 'rgba(43,49,51,.55)'; X.lineWidth = 0.7 / p.s; X.beginPath(); for (const l of q.lines) trace(l.pts, l.closed); X.stroke(); }
    X.restore();
  },
  parts(rec, at, o) { for (const id in at) D.part(rec, at[id], typeof o === 'function' ? o(id, at[id]) : o); },
  text(s, x, y, o = {}) { X.save(); X.globalAlpha = o.alpha === undefined ? 1 : o.alpha; X.fillStyle = o.fill || COL.ink; X.font = `${o.weight || 700} ${o.size || 26}px "Segoe UI", system-ui, sans-serif`; X.textAlign = o.align || 'center'; X.textBaseline = 'middle'; X.fillText(s, x, y); X.restore(); },
  pill(s, x, y, o = {}) { X.save(); X.globalAlpha = o.alpha === undefined ? 1 : o.alpha; const z = o.size || 22; X.font = `700 ${z}px "Segoe UI", system-ui, sans-serif`; const w = X.measureText(s).width + z * 1.2; X.fillStyle = o.bg || COL.soft; X.beginPath(); X.roundRect(x - w / 2, y - z * 0.85, w, z * 1.7, z * 0.85); X.fill(); X.fillStyle = o.fill || '#fff'; X.textAlign = 'center'; X.textBaseline = 'middle'; X.fillText(s, x, y + 1); X.restore(); },
  zones(sp, alpha = 1) { X.save(); X.globalAlpha = alpha; X.translate(sp.x, sp.y); X.scale(sp.s, sp.s); X.beginPath(); trace(sp.d.rings[0]); X.clip(); for (const z of sp.d.zones) { X.beginPath(); trace(z); X.fillStyle = 'rgba(192,57,43,.22)'; X.fill(); X.strokeStyle = COL.red; X.lineWidth = 2 / sp.s; X.stroke(); X.save(); X.clip(); X.lineWidth = 1 / sp.s; const b = box(z); X.beginPath(); for (let d = -b.h; d < b.w; d += 9 / sp.s) { X.moveTo(b.x0 + d, b.y1); X.lineTo(b.x0 + d + b.h, b.y0); } X.stroke(); X.restore(); } X.restore(); },
  line(pts, o = {}) { // k: how much of it is drawn already
    X.save(); X.globalAlpha = o.alpha === undefined ? 1 : o.alpha; X.strokeStyle = o.stroke || COL.red; X.lineWidth = o.width || 3; X.lineJoin = X.lineCap = 'round'; if (o.dash) X.setLineDash(o.dash);
    let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); let left = L * (o.k === undefined ? 1 : o.k);
    X.beginPath(); X.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length && left > 0; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]), k = Math.min(1, left / (d || 1)); X.lineTo(mix(pts[i - 1][0], pts[i][0], k), mix(pts[i - 1][1], pts[i][1], k)); left -= d; } X.stroke(); X.restore();
  },
  cursor(x, y, down) { X.save(); if (down) { X.strokeStyle = COL.accent; X.globalAlpha = 0.8; X.lineWidth = 3; X.beginPath(); X.arc(x, y, 15, 0, 7); X.stroke(); X.globalAlpha = 1; } X.translate(x, y); X.scale(1.35, 1.35); X.beginPath(); trace([[0, 0], [0, 17], [4, 13.5], [7, 20], [10, 18.7], [7.1, 12.3], [12.5, 12]]); X.fillStyle = '#fff'; X.strokeStyle = '#111'; X.lineWidth = 1.3; X.fill(); X.stroke(); X.restore(); },
  file(x, y, s, label, o = {}) { X.save(); X.globalAlpha = o.alpha === undefined ? 1 : o.alpha; X.translate(x, y); X.scale(s, s); X.beginPath(); trace([[-24, -32], [10, -32], [24, -18], [24, 32], [-24, 32]]); X.fillStyle = o.bg || COL.white; X.fill(); X.strokeStyle = COL.soft; X.lineWidth = 2; X.stroke(); X.beginPath(); trace([[10, -32], [10, -18], [24, -18]], false); X.stroke(); X.restore(); D.text(label, x, y + 8 * s, { size: 14 * s, fill: COL.soft, alpha: o.alpha }); },
  lock(x, y, s, alpha = 1) { X.save(); X.globalAlpha = alpha; X.translate(x, y); X.scale(s, s); X.strokeStyle = COL.ink; X.lineWidth = 4; X.beginPath(); X.arc(0, -8, 8, Math.PI, 0); X.lineTo(8, 0); X.moveTo(-8, -8); X.lineTo(-8, 0); X.stroke(); X.fillStyle = '#e8b04b'; X.beginPath(); X.roundRect(-13, -2, 26, 20, 4); X.fill(); X.lineWidth = 2; X.stroke(); X.restore(); },
  tick(x, y, s, alpha = 1) { X.save(); X.globalAlpha = alpha; X.fillStyle = COL.green; X.beginPath(); X.arc(x, y, 16 * s, 0, 7); X.fill(); X.strokeStyle = '#fff'; X.lineWidth = 4 * s; X.lineCap = X.lineJoin = 'round'; X.beginPath(); trace([[x - 7 * s, y], [x - 2 * s, y + 6 * s], [x + 8 * s, y - 6 * s]], false); X.stroke(); X.restore(); },
  button(x, y, r, kind, down) { X.save(); X.fillStyle = down ? '#93663f' : COL.accent; X.beginPath(); X.arc(x, y, r * (down ? 0.93 : 1), 0, 7); X.fill(); X.fillStyle = '#fff'; X.beginPath(); if (kind === 'play') trace([[x - r * 0.28, y - r * 0.42], [x + r * 0.48, y], [x - r * 0.28, y + r * 0.42]]); else { X.rect(x - r * 0.36, y - r * 0.4, r * 0.25, r * 0.8); X.rect(x + r * 0.11, y - r * 0.4, r * 0.25, r * 0.8); } X.fill(); X.restore(); },
  watch(x, y, r, k, s) { X.save(); X.strokeStyle = COL.soft; X.lineWidth = 3; X.fillStyle = COL.white; X.beginPath(); X.arc(x, y, r, 0, 7); X.fill(); X.stroke(); X.fillStyle = COL.soft; X.fillRect(x - 4, y - r - 7, 8, 6); X.strokeStyle = COL.accent; X.lineWidth = 6; X.beginPath(); X.arc(x, y, r - 6, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * k); X.stroke(); X.restore(); D.text(s, x, y, { size: r * 0.62 }); },
};
// share of the material used: the last sheet counts up to the end of its parts
function used(rec, f) {
  let a = 0, b = 0;
  f.sheets.forEach((s, i) => { const d = rec.sheets[s.si]; let x1 = 0, y1 = 0; for (const q of s.at) { a += rec.parts[q[1]].net; const c = Math.cos(q[4] * Math.PI / 180), n = Math.sin(q[4] * Math.PI / 180); for (const r of rec.parts[q[1]].rings[0]) { const u = q[5] ? -r[0] : r[0]; x1 = Math.max(x1, u * c - r[1] * n + q[2]); y1 = Math.max(y1, u * n + r[1] * c + q[3]); } } b += i < f.sheets.length - 1 ? d.area : d.w >= d.h ? d.area * Math.min(1, x1 / d.w) : d.area * Math.min(1, y1 / d.h); });
  return a / b;
}
// a few frames of a recording that show the search getting better
const steps = (rec, n) => { const F = rec.frames; if (F.length <= n) return F; return Array.from({ length: n }, (_, i) => F[Math.round(i * (F.length - 1) / (n - 1))]); };
// parts from `start` through the layouts L, between the times a and b
function through(rec, start, L, t, a, b) {
  const n = L.length, first = start ? 1.3 : 0, unit = (b - a) / (n - 1 + first);
  if (start && t < a + first * unit) return { at: move(rec, start, L[0], lin(t, a, a + first * unit), { stagger: 0.8 }), i: 0, k: 0 };
  const u = clamp((t - a - first * unit) / unit, 0, n - 1 - 1e-6), i = Math.floor(u), k = ease(clamp((u - i) * 1.6 - 0.3));
  return n < 2 || t >= b ? { at: L[n - 1], i: n - 1, k: 0 } : { at: move(rec, L[i], L[i + 1], k), i, k };
}

const Stage = {
  data: {}, state: {},
  async load(names) { for (const n of names) if (!Stage.data[n]) { const r = await fetch('/data/' + n + '.json'); if (!r.ok) throw new Error('no recording ' + n); Stage.data[n] = ready(await r.json()); } },
  async open(name) { const s = SCENES[name]; await Stage.load(s.data || []); Stage.state[name] = s.init ? s.init(...(s.data || []).map((n) => Stage.data[n])) : {}; return s.seconds; },
  frame(name, t) { const s = SCENES[name]; D.clear(); s.draw(t, Stage.state[name], ...(s.data || []).map((n) => Stage.data[n])); },
  shot(name, t, q) { Stage.frame(name, t); return C.toDataURL('image/png').slice(22); },
  async play(name) { const T = await Stage.open(name), t0 = performance.now(); Stage.now = name; const go = () => { if (Stage.now !== name) return; Stage.frame(name, ((performance.now() - t0) / 1000) % T); requestAnimationFrame(go); }; go(); },
};
