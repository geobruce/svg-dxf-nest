/* The animations of the manual. seconds: length; data: the recordings it shows (record.js); poster: the moment of the still picture.
 * No words in the pictures (the manual is there in more than one place and the text belongs next to it), only numbers and signs. */
'use strict';
const FULL = { x: 40, y: 40, w: 880, h: 460 };
const at = (rec, f, b, o) => arrange(rec, f, b, o);
const sheetsOf = (A, o) => A.spots.forEach((s) => D.sheet(s, o));
const ids = (f) => f.sheets.flatMap((s) => s.at.map((q) => q[0]));
const pct = (v) => (v * 100).toFixed(1) + '%';
const placed = (p, r) => { const a = p.a * Math.PI / 180, c = Math.cos(a), n = Math.sin(a); return r.map(([x, y]) => { x *= p.f; return [p.x + (x * c - y * n) * p.s, p.y + (x * n + y * c) * p.s]; }); };
const onSheet = (sp, pts) => pts.map((q) => [sp.x + q[0] * sp.s, sp.y + q[1] * sp.s]);

/* parts fly in from the right and the layout gets better; percentage in the corner */
function improving(o) {
  return {
    init(rec) { let top = 0, few = 99; const up = rec.frames.filter((f, i) => { const u = used(rec, f), n = f.sheets.length; if (i && !(n < few || (n === few && u > top + 1e-6))) return false; top = u; few = n; return true; }); const F = steps({ frames: up }, o.steps || 5), B = o.box || { x: 30, y: 84, w: 900, h: 436 }, L = F.map((f) => at(rec, f, B, o)), I = L[0]; return { F, L, U: F.map((f) => used(rec, f)), start: loose(rec, ids(F[0]), { x: 40, y: 90, w: 880, h: 420 }, I.s), n: Math.max(...F.map((f) => f.sheets.length)) }; },
    draw(t, S, rec) {
      const end = o.seconds - 2, p = through(rec, S.start, S.L.map((l) => l.at), t, 0.5, end), A = S.L[p.i], B = S.L[Math.min(p.i + 1, S.L.length - 1)], show = seg(t, 0.3, 1.2);
      const spots = A.spots.length >= B.spots.length ? A.spots : B.spots;
      spots.forEach((s, i) => { const u = A.spots[i], v = B.spots[i], q = u && v ? { x: mix(u.x, v.x, p.k), y: mix(u.y, v.y, p.k), s: mix(u.s, v.s, p.k), d: s.d } : s; D.sheet(q, { alpha: show * (u && v ? 1 : u ? 1 - p.k : p.k), grain: o.grain }); });
      D.parts(rec, p.at);
      if (t > 1.6) { const v = mix(S.U[p.i], S.U[Math.min(p.i + 1, S.U.length - 1)], p.k), x0 = 330, w = 420; X.fillStyle = '#ddd2bf'; X.beginPath(); X.roundRect(x0, 34, w, 16, 8); X.fill(); X.fillStyle = COL.accent; X.beginPath(); X.roundRect(x0, 34, Math.max(16, w * v), 16, 8); X.fill(); D.text(pct(v), x0 + w + 62, 42, { size: 28 }); D.text('▦ ' + (p.k > 0.5 ? B : A).spots.length, x0 - 60, 42, { size: 28, fill: COL.soft }); }
      if (t > end) D.tick(905, 42, 1, lin(t, end, end + 0.3));
    },
  };
}
/* two or three results of the same parts, one changing into the other; sign(t, k) draws what differs */
function versus(o) {
  return {
    init(...R) { const A = R.map((r) => at(r, r.last, o.box || { x: 30, y: 96, w: 900, h: 424 })); return { A, U: R.map((r) => used(r, r.last)) }; },
    draw(t, S, ...R) {
      const n = R.length, hold = (o.seconds) / n, i = Math.min(n - 1, Math.floor(t / hold)), k = i < n - 1 ? seg(t - i * hold, hold - 1.3, hold) : seg(t - i * hold, hold - 1.3, hold), j = (i + 1) % n, a = S.A[i], b = S.A[j];
      const m = Math.max(a.spots.length, b.spots.length);
      for (let q = 0; q < m; q++) { const u = a.spots[q], v = b.spots[q]; D.sheet(u && v ? { x: mix(u.x, v.x, k), y: mix(u.y, v.y, k), s: mix(u.s, v.s, k), d: u.d } : u || v, { alpha: u && v ? 1 : u ? 1 - k : k }); }
      const swap = {}; for (const id in b.at) swap[id] = Object.assign({}, b.at[id], { t: R[0].type[id] }); const from = {}; for (const id in a.at) from[id] = Object.assign({}, a.at[id], { t: R[0].type[id] });
      const mv = move(R[0], from, swap, k); D.parts(R[0], mv, o.look ? (id, p) => o.look(id, p, i, j, k) : undefined);
      o.sign(k < 0.5 ? i : j, S, R, t, { mv, a, b, k });
    },
  };
}
const dial = (x, y, r, dirs, free) => { X.save(); X.strokeStyle = COL.soft; X.lineWidth = 3; X.fillStyle = COL.white; X.beginPath(); X.arc(x, y, r, 0, 7); X.fill(); X.stroke(); if (free) { X.fillStyle = COL.accent; X.globalAlpha = 0.5; X.beginPath(); X.arc(x, y, r - 5, 0, 7); X.fill(); X.globalAlpha = 1; } else { X.strokeStyle = COL.accent; X.lineWidth = 5; X.lineCap = 'round'; for (let i = 0; i < dirs; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / dirs; X.beginPath(); X.moveTo(x, y); X.lineTo(x + Math.cos(a) * (r - 8), y + Math.sin(a) * (r - 8)); X.stroke(); } } X.restore(); };
const chips = (list, on, y = 48) => { const w = 150, x0 = W / 2 - (list.length - 1) * w / 2; list.forEach((s, i) => D.pill(s, x0 + i * w, y, { bg: i === on ? COL.accent : '#d9cdb8', fill: i === on ? '#fff' : COL.soft, size: 21 })); };

const SCENES = {
  quickstart: { data: ['quick'], seconds: 12, poster: 9.4,
    init(rec) { const F = steps({ frames: rec.frames.filter((f) => f.sheets.length === rec.last.sheets.length && !f.left) }, 4), B = { x: 30, y: 90, w: 780, h: 420 }, L = F.map((f) => at(rec, f, B)); return { F, L, U: F.map((f) => used(rec, f)), start: loose(rec, ids(F[0]), { x: 50, y: 110, w: 740, h: 390 }, L[0].s) }; },
    draw(t, S, rec) {
      const drop = seg(t, 0.2, 1), spread = lin(t, 1.1, 2.4), out = seg(t, 9.6, 10.6), A = S.L[S.L.length - 1];
      if (t < 1.4) { const x = mix(900, 420, drop), y = mix(60, 300, drop); D.file(x, y, 1.9, 'DXF', { alpha: 1 - lin(t, 1.1, 1.4) }); D.cursor(x + 20, y + 24, t > 0.95 && t < 1.25); }
      if (t >= 1.1) {
        const heap = {}; for (const id in S.start) heap[id] = Object.assign({}, S.start[id], { x: 420, y: 300, s: 0.02 });
        const p = t < 3.4 ? { at: move(rec, heap, S.start, spread, { stagger: 0.6 }), i: 0, k: 0 } : through(rec, S.start, S.L.map((l) => l.at), t, 3.4, 8.6);
        A.spots.forEach((s, i) => D.sheet(s, { alpha: lin(t, 2.4, 3) }));
        D.parts(rec, p.at);
        if (t > 4.6) D.text(pct(mix(S.U[p.i], S.U[Math.min(p.i + 1, S.U.length - 1)], p.k)), 878, 250, { size: 28, fill: COL.green });
      }
      if (t > 2.4 && t < 9) { D.button(878, 170, 36, t < 3.4 || t > 8.7 ? 'play' : 'pause', t > 3.1 && t < 3.4); if (t < 4) D.cursor(mix(920, 884, seg(t, 2.4, 3.1)), mix(330, 176, seg(t, 2.4, 3.1)), t > 3.1 && t < 3.4); }
      const k = clamp(t / 9.6);
      D.watch(878, 62, 40, k, Math.round(rec.extra.seconds * k) + 's');
      if (t > 9) { D.file(878, mix(330, 400, out), 1.7, 'DXF', { alpha: lin(t, 9, 9.5) }); D.tick(908, mix(330, 400, out) + 48, 0.9, lin(t, 10.2, 10.6)); }
    } },

  import: { data: ['clock'], seconds: 9, poster: 5,
    init(rec) { const A = at(rec, rec.last, { x: 30, y: 30, w: 900, h: 480 }), by = {}; ids(rec.last).forEach((id) => (by[rec.type[id]] = by[rec.type[id]] || []).push(id)); const kinds = Object.keys(by).map(Number).sort((a, b) => rec.parts[b].area - rec.parts[a].area), one = kinds.map((k) => by[k][0]), G = {}; const cols = 9, cw = 100, rows = Math.ceil(kinds.length / cols), rh = 500 / rows; kinds.forEach((k, i) => { const b = rec.parts[k].box, s = Math.min(82 / b.w, (rh - 22) / b.h, 0.55); G[k] = { t: k, s, a: 0, f: 1, x: 30 + cw * (i % cols + 0.5) - b.cx * s, y: 20 + rh * (Math.floor(i / cols) + 0.42) - b.cy * s, cx: 30 + cw * (i % cols + 0.5), cy: 20 + rh * (Math.floor(i / cols) + 1) - 12 }; }); const B = {}; for (const k of kinds) for (const id of by[k]) B[id] = G[k]; return { A, B, G, by, kinds }; },
    draw(t, S, rec) { const sweep = lin(t, 1, 3), k = lin(t, 3.6, 6), mv = move(rec, S.A.at, S.B, k, { stagger: 0.7 }); D.parts(rec, mv, (id, p) => { const on = clamp((sweep * 1.15 - (S.A.at[id].x / W)) * 8); return { fill: on > 0 ? colour(p.t, on) : null, lines: true }; }); if (t > 1 && t < 3) { X.fillStyle = COL.accent; X.globalAlpha = 0.6; X.fillRect(sweep * 1.1 * W - 3, 10, 5, 520); X.globalAlpha = 1; } const a = lin(t, 6, 6.6); if (a) for (const q of S.kinds) D.text('× ' + S.by[q].length, S.G[q].cx, S.G[q].cy, { size: 15, fill: COL.soft, alpha: a }); } },

  layers: { data: ['clock'], seconds: 9, poster: 5,
    init(rec) { const list = rec.parts.map((p, i) => ({ i, p })).filter((o) => o.p.lines.length > 2).sort((a, b) => (b.p.rings.length + b.p.lines.length) - (a.p.rings.length + a.p.lines.length)); const o = list[0], b = o.p.box, lie = b.h > b.w, s = Math.min(840 / Math.max(b.w, b.h), 350 / Math.min(b.w, b.h)), a = lie ? 90 : 0; const m = middle({ x: 0, y: 0, a, f: 1, s }, o.p); return { p: { t: o.i, s, a, f: 1, x: 480 - m[0], y: 258 - m[1] } }; },
    draw(t, S, rec) {
      const q = rec.parts[S.p.t], p = S.p, a1 = seg(t, 0.8, 1.6), a2 = seg(t, 2.8, 3.6), a3 = seg(t, 4.8, 5.6);
      X.save(); X.translate(p.x, p.y); X.rotate(p.a * Math.PI / 180); X.scale(p.s, p.s); X.lineWidth = 1.5 / p.s; X.strokeStyle = COL.soft; X.fillStyle = `rgba(180,132,95,${0.45 * a1})`; X.beginPath(); trace(q.rings[0]); X.fill(); X.stroke(); X.lineWidth = (1.5 + 3 * a1) / p.s; X.strokeStyle = a1 ? COL.accent : COL.soft; X.stroke();
      for (const h of q.rings.slice(1)) { X.beginPath(); trace(h); X.fillStyle = COL.bg; X.fill(); X.strokeStyle = a1 ? COL.accent : COL.soft; X.lineWidth = (1.5 + 2 * a1) / p.s; X.stroke(); }
      for (const l of q.lines) { X.beginPath(); trace(l.pts, l.closed); if (l.closed) { X.fillStyle = `rgba(47,143,103,${0.4 * a2})`; X.fill(); } X.strokeStyle = a2 ? COL.green : COL.soft; X.lineWidth = (1.5 + 1.5 * a2) / p.s; X.stroke(); } X.restore();
      const b = placed(p, q.rings[0]), bb = box(b); X.save(); X.globalAlpha = 0.35 + 0.65 * a3; D.line([[bb.x0, bb.y0 - 18], [bb.x1, bb.y0 - 18]], { stroke: a3 ? '#5a78c8' : COL.soft, width: 2, alpha: 0.4 + 0.6 * a3 }); X.restore(); D.text('← ' + Math.round(bb.w / p.s) + ' →', bb.cx, bb.y0 - 34, { size: 18, fill: a3 ? '#5a78c8' : COL.soft, alpha: 0.5 + 0.5 * a3 });
      [['⬡', COL.accent, a1], ['◉', COL.green, a2], ['i', '#5a78c8', a3]].forEach(([s, c, a], i) => D.pill(s, 390 + i * 90, 500, { bg: a > 0.5 ? c : '#d9cdb8', fill: a > 0.5 ? '#fff' : COL.soft }));
    } },

  repair: { data: ['meccano'], seconds: 8, poster: 3.4,
    init(rec) { const i = rec.parts.map((p, i) => ({ i, n: p.area })).sort((a, b) => b.n - a.n)[0].i, p = rec.parts[i], s = Math.min(560 / p.box.w, 360 / p.box.h); return { i, s, x: 480 - p.box.cx * s, y: 270 - p.box.cy * s }; },
    draw(t, S, rec) {
      const r = rec.parts[S.i].rings, pts = r[0].map((q) => [S.x + q[0] * S.s, S.y + q[1] * S.s]), n = pts.length; let j = 0, L = 0; for (let i = 0; i < n; i++) { const d = Math.hypot(pts[i][0] - pts[(i + 1) % n][0], pts[i][1] - pts[(i + 1) % n][1]); if (d > L) { L = d; j = i; } }
      const a = pts[j], b = pts[(j + 1) % n], g = 34 / L * (1 - seg(t, 4.2, 4.8)), m = [mix(a[0], b[0], 0.6), mix(a[1], b[1], 0.6)], z = 1 + 0.9 * (seg(t, 1, 2.2) - seg(t, 5.2, 6.2));
      X.save(); X.translate(480, 270); X.scale(z, z); X.translate(-mix(480, m[0], (z - 1) / 0.9), -mix(270, m[1], (z - 1) / 0.9));
      const ok = seg(t, 5, 5.8); X.beginPath(); trace(pts); for (const h of r.slice(1)) trace(h.map((q) => [S.x + q[0] * S.s, S.y + q[1] * S.s])); X.fillStyle = colour(S.i, ok); X.fill('evenodd');
      const gapA = [mix(a[0], b[0], 0.6 - g / 2), mix(a[1], b[1], 0.6 - g / 2)], gapB = [mix(a[0], b[0], 0.6 + g / 2), mix(a[1], b[1], 0.6 + g / 2)], open = [gapB]; for (let i = 1; i <= n; i++) open.push(pts[(j + i) % n]); open.push(gapA); D.line(open, { stroke: COL.ink, width: 2.5 });
      for (const h of r.slice(1)) D.line(h.concat([h[0]]).map((q) => [S.x + q[0] * S.s, S.y + q[1] * S.s]), { stroke: COL.ink, width: 2 });
      const f = seg(t, 1.4, 2) * (1 - seg(t, 4.8, 5.2)); if (f) { X.strokeStyle = COL.red; X.globalAlpha = f; X.lineWidth = 3; X.beginPath(); X.arc(m[0], m[1], 30 + 3 * Math.sin(t * 6), 0, 7); X.stroke(); X.globalAlpha = 1; } X.restore();
      if (t > 2.8 && t < 4.6) D.cursor(mix(760, 486, seg(t, 2.8, 3.8)), mix(480, 276, seg(t, 2.8, 3.8)), t > 4 && t < 4.4); D.tick(480, 480, 1.4, lin(t, 5.8, 6.2));
    } },

  turning: { data: ['stairs'], seconds: 10, poster: 7,
    init(rec) { const p = rec.parts.map((p, i) => ({ i, k: p.area / (p.box.w * p.box.h), p })).filter((o) => o.p.area > 40000 && o.p.box.w / o.p.box.h < 6 && o.p.box.h / o.p.box.w < 6).sort((a, b) => a.k - b.k)[0]; return { i: p.i }; },
    draw(t, S, rec) {
      const N = [1, 2, 4, 8, 0], u = Math.min(4, Math.floor(t / 2)), n = N[u], k = (t - u * 2) / 2, p = rec.parts[S.i], b = p.box, s = 300 / Math.hypot(b.w, b.h);
      chips(['1', '2', '4', '8', '360°'], u); const put = (a, o) => { const r = a * Math.PI / 180, x = b.cx * s, y = b.cy * s; D.part(rec, { t: S.i, s, a, f: 1, x: 480 - (x * Math.cos(r) - y * Math.sin(r)), y: 305 - (x * Math.sin(r) + y * Math.cos(r)) }, o); };
      X.strokeStyle = '#d9cdb8'; X.lineWidth = 2; X.beginPath(); X.arc(480, 305, 170, 0, 7); X.stroke();
      if (n) { for (let i = 0; i < n; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / n; X.fillStyle = COL.accent; X.beginPath(); X.arc(480 + 170 * Math.cos(a), 305 + 170 * Math.sin(a), 7, 0, 7); X.fill(); if (n <= 4) put(i * 360 / n, { alpha: 0.12 }); } const v = k * n, i = Math.floor(v), q = i + (i < n - 1 ? ease(clamp((v - i) * 2.5 - 1.5)) : 0); put(q * 360 / n); } else { X.strokeStyle = COL.accent; X.lineWidth = 7; X.beginPath(); X.arc(480, 305, 170, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * clamp(k * 1.1)); X.stroke(); put(360 * clamp(k * 1.1)); }
    } },

  rotations: Object.assign({ data: ['turn1', 'turn4', 'turnFree'], seconds: 12, poster: 6 }, versus({ seconds: 12, sign(i, S) { dial(70, 50, 34, i ? 4 : 1, i === 2); D.text(pct(S.U[i]), 480, 50, { size: 32 }); } })),
  mirror: Object.assign({ data: ['stairsMirrorOff', 'stairs'], seconds: 10, poster: 6.5 }, versus({ seconds: 10, box: { x: 30, y: 80, w: 900, h: 440 }, look: (id, p) => ({ fill: p.f < 0 ? '#e8b04b' : '#c9cfc4' }), sign(i, S) { chips(['⇋ ✕', '⇋ ✓'], i, 42); D.text('▦ ' + S.A[i].spots.length, 880, 42, { size: 28, fill: COL.soft }); } })),
  spacing: Object.assign({ data: ['tightGap', 'wideGap'], seconds: 10, poster: 5 }, versus({ seconds: 10, sign(i) { const g = i ? 7 : 1; D.text('↔ ' + g + ' mm', 300, 50, { size: 28 }); D.text('⊡ ' + (i ? 20 : 2) + ' mm', 640, 50, { size: 28, fill: COL.accent }); } })),
  holes: Object.assign({ data: ['clockFlat', 'clock'], seconds: 10, poster: 6.5 }, versus({ seconds: 10, sign(i, S) { chips(['◎ ✕', '◉ ✓'], i, 46); D.text('▦ ' + S.A[i].spots.length, 850, 46, { size: 30, fill: i ? COL.green : COL.soft }); } })),

  improve: Object.assign({ data: ['stairs'], seconds: 12, poster: 10.8 }, improving({ seconds: 12, steps: 6 })),
  shapes: Object.assign({ data: ['shapes'], seconds: 10, poster: 9 }, improving({ seconds: 10, steps: 3 })),
  grain: Object.assign({ data: ['grain'], seconds: 9, poster: 8 }, improving({ seconds: 9, steps: 3, grain: true })),

  zones: { data: ['kitchen', 'clamps'], seconds: 9, poster: 7,
    init(K, Z) { const B = { x: 30, y: 30, w: 900, h: 480 }, a = at(K, K.last, B), b = at(Z, Z.last, B); return { a, b }; },
    draw(t, S, K, Z) { const k = lin(t, 3, 5.6), p = lin(t, 1, 2.4), mv = move(K, S.a.at, Object.fromEntries(Object.entries(S.b.at).map(([i, q]) => [i, Object.assign({}, q, { t: K.type[i] })])), k, { stagger: 0.5 }); const n = Math.max(S.a.spots.length, S.b.spots.length); for (let i = 0; i < n; i++) { const u = S.a.spots[i], v = S.b.spots[i]; const q = u && v ? { x: mix(u.x, v.x, ease(k)), y: mix(u.y, v.y, ease(k)), s: mix(u.s, v.s, ease(k)), d: v.d } : v ? v : u; D.sheet(q, { alpha: u && v ? 1 : v ? k : 1 - k }); } D.parts(K, mv, { alpha: 1 }); for (let i = 0; i < n; i++) { const u = S.a.spots[i], v = S.b.spots[i]; if (v) D.zones(u ? { x: mix(u.x, v.x, ease(k)), y: mix(u.y, v.y, ease(k)), s: mix(u.s, v.s, ease(k)), d: v.d } : v, u ? p : k); } } },

  together: { data: ['clock'], seconds: 8, poster: 4,
    init(rec) { const f = rec.last.sheets[0].at.filter((q) => rec.parts[q[1]].area > 150).sort((a, b) => rec.parts[b[1]].area - rec.parts[a[1]].area).slice(2, 5), at0 = loose(rec, f.map((q) => q[0]), { x: 250, y: 150, w: 460, h: 260 }, 1.3); return { at0 }; },
    draw(t, S, rec) { const pts = Object.values(S.at0).flatMap((p) => placed(p, rec.parts[p.t].rings[0])), b = box(pts), a = seg(t, 1, 1.8), turn = 90 * seg(t, 2.6, 4) * Math.PI / 180, dx = 180 * (seg(t, 4.2, 5.2) - seg(t, 5.6, 6.6)); X.save(); X.translate(480 + dx, 270); X.rotate(turn - 90 * seg(t, 5.6, 6.8) * Math.PI / 180); X.translate(-b.cx, -b.cy); D.parts(rec, S.at0, { lift: t > 2.4 && t < 6.8 }); X.globalAlpha = a; X.strokeStyle = COL.accent; X.lineWidth = 3; X.setLineDash([10, 7]); X.beginPath(); X.roundRect(b.x0 - 16, b.y0 - 16, b.w + 32, b.h + 32, 14); X.stroke(); X.restore(); } },

  filler: { data: ['filler'], seconds: 10, poster: 8.5,
    init(rec) { const F = rec.frames, n = (f) => ids(f).length, most = F.reduce((a, f) => (n(f) >= n(a) ? f : a), F[0]), min = Math.min(...F.map(n)), base = F.filter((f) => n(f) === min).pop(), B = { x: 30, y: 84, w: 900, h: 436 }; const a = at(rec, base, B), b = at(rec, most, B), old = new Set(ids(base)); return { a, b, start: loose(rec, ids(base), { x: 40, y: 90, w: 880, h: 420 }, a.s), extra: ids(most).filter((i) => !old.has(i)), old }; },
    draw(t, S, rec) { sheetsOf(S.a); const k = lin(t, 4, 5.2), base = t < 3 ? move(rec, S.start, S.a.at, lin(t, 0.6, 3), { stagger: 0.8 }) : move(rec, S.a.at, Object.fromEntries(Object.entries(S.b.at).filter(([i]) => S.old.has(+i))), k); D.parts(rec, base, { fill: '#c9cfc4' }); let n = 0; const u = lin(t, 5.2, 8.2) * S.extra.length; S.extra.forEach((id, i) => { const a = clamp(u - i); if (a > 0) { n++; const p = S.b.at[id], m = middle(p, rec.parts[p.t]); D.part(rec, Object.assign({}, p, { s: p.s * (0.3 + 0.7 * a), x: m[0] + (p.x - m[0]) * (0.3 + 0.7 * a), y: m[1] + (p.y - m[1]) * (0.3 + 0.7 * a) }), { fill: '#e8b04b' }); } }); D.pill('+∞', 400, 44, { bg: '#e8b04b', fill: COL.ink }); D.text('+ ' + n, 530, 44, { size: 30 }); } },

  photo: { data: ['offcutSheet'], seconds: 11, poster: 2.6,
    init(rec) { const f = Object.assign({}, rec.last, { sheets: rec.last.sheets.slice(0, 1) }), A = at(rec, f, { x: 90, y: 40, w: 780, h: 460 }); return { A, start: loose(rec, ids(f), { x: 40, y: 40, w: 880, h: 460 }, A.s) }; },
    draw(t, S, rec) {
      const sp = S.A.spots[0], k = seg(t, 4, 5.4), warp = (x, y) => { const u = (x - 480) / 480, v = (y - 270) / 270, d = 1 + 0.32 * v * (1 - k) + 0.12 * u * (1 - k); return [480 + (u * d + 0.12 * v * (1 - k)) * 480 * mix(0.82, 1, k), 270 + (v * d * mix(0.78, 1, k)) * 270 * mix(0.86, 1, k)]; };
      const poly = (pts) => { X.beginPath(); trace(pts.map((p) => warp(p[0], p[1]))); }, fine = (a, b, c, d) => { const o = [], L = [a, b, c, d]; for (let i = 0; i < 4; i++) for (let j = 0; j < 12; j++) o.push([mix(L[i][0], L[(i + 1) % 4][0], j / 12), mix(L[i][1], L[(i + 1) % 4][1], j / 12)]); return o; };
      const wall = 1 - seg(t, 5.2, 6); if (wall) { X.globalAlpha = wall; X.fillStyle = '#a9a39a'; X.fillRect(0, 0, W, H); X.strokeStyle = 'rgba(0,0,0,.09)'; X.lineWidth = 2; for (let i = -4; i < 16; i++) { X.beginPath(); trace([warp(i * 80, -300), warp(i * 80, 900)], false); X.stroke(); } X.globalAlpha = 1; }
      const out = onSheet(sp, rec.sheets[rec.last.sheets[0].si].rings[0]); poly(out); X.fillStyle = wall > 0.5 ? '#cfa574' : COL.sheet; X.fill(); X.strokeStyle = COL.edge; X.lineWidth = 1.5; X.stroke();
      const a4 = fine([420, 175], [420 + 297 * sp.s * 0.42, 175], [420 + 297 * sp.s * 0.42, 175 + 210 * sp.s * 0.42], [420, 175 + 210 * sp.s * 0.42]); X.globalAlpha = wall; poly(a4); X.fillStyle = '#fff'; X.fill(); if (t > 1.6) { X.strokeStyle = COL.accent; X.lineWidth = 4; X.stroke(); } X.globalAlpha = 1; if (wall > 0.3 && t > 1.4) { const c = warp(420 + 62 * sp.s, 175 + 44 * sp.s); D.text('A4', c[0], c[1], { size: 24, fill: COL.accent, alpha: wall }); }
      if (t > 2.4 && t < 6) { const w = out.concat([out[0]]).map((p) => warp(p[0], p[1])); D.line(w, { k: seg(t, 2.4, 3.7), stroke: COL.green, width: 5, alpha: 1 - lin(t, 5.4, 6) }); }
      if (t < 0.5) { X.fillStyle = '#fff'; X.globalAlpha = 1 - t / 0.5; X.fillRect(0, 0, W, H); X.globalAlpha = 1; }
      if (t > 6) D.parts(rec, move(rec, S.start, S.A.at, lin(t, 6.2, 9), { stagger: 0.8 }), { alpha: lin(t, 6, 6.4) });
    } },

  stock: { data: ['kitchen'], seconds: 8, poster: 5,
    init(rec) { const n = rec.last.sheets.length, A = at(rec, rec.last, { x: 400, y: 50, w: 530, h: 440 }); return { A, n }; },
    draw(t, S, rec) { const all = 8, k = seg(t, 1, 2.6), d = rec.sheets[0], s = 270 / d.w, y0 = 330; for (let i = 0; i < all - S.n; i++) D.sheet({ x: 40, y: y0 - i * 13, s, d }, { fill: i % 2 ? '#d9b98b' : '#e2c79d' }); for (let i = 0; i < S.n; i++) { const q = S.A.spots[i], kk = ease(clamp(k * 1.5 - i * 0.5 / S.n)); D.sheet({ x: mix(40, q.x, kk), y: mix(y0 - (all - S.n + i) * 13, q.y, kk), s: mix(s, q.s, kk), d }, { fill: '#e2c79d' }); } if (t > 2.8) D.parts(rec, S.A.at, { alpha: lin(t, 2.8, 3.6) }); D.pill('× ' + Math.round(mix(all, all - S.n, seg(t, 4.2, 5))), 175, 130, { size: 30, bg: t > 4.2 ? COL.accent : COL.soft }); } },

  hand: { data: ['hand'], seconds: 8, poster: 3,
    init(rec) { const F = rec.frames, A = at(rec, F[F.length - 2], FULL), B = at(rec, rec.last, FULL); return { A, B, id: rec.extra.id }; },
    draw(t, S, rec) { const k = seg(t, 1.2, 3.4), push = seg(t, 1.9, 3.9), P = S.A.at[S.id], Q = S.B.at[S.id], drop = seg(t, 3.8, 4.1), mv = move(rec, S.A.at, S.B.at, push), me = move(rec, { x: P }, { x: Q }, k).x; delete mv[S.id]; sheetsOf(S.A); D.part(rec, P, { alpha: 0.18 * (1 - drop) }); D.parts(rec, mv); if (P.f * Q.f < 0) me.f = Q.f; D.part(rec, me, { lift: t > 0.9 && t < 4, stroke: t > 0.9 && t < 4 ? COL.accent : undefined, width: t > 0.9 && t < 4 ? 2 : undefined }); const m = middle(me, rec.parts[P.t]); if (t < 5) D.cursor(t < 0.9 ? mix(m[0] + 200, m[0], seg(t, 0, 0.8)) : m[0], t < 0.9 ? mix(m[1] + 160, m[1], seg(t, 0, 0.8)) : m[1], t > 0.8 && t < 1.2); } },

  lock: { data: ['lock'], seconds: 10, poster: 5,
    init(rec) { const F = rec.frames, i = F.findIndex((f) => f.sheets.some((s) => s.at.some((q) => q[6]))), a = F[i], b = rec.last, B = { x: 30, y: 40, w: 900, h: 460 }, A = at(rec, a, B), Z = at(rec, b, B), key = (p) => [p.t, p.k].join(), isL = (p) => p.locked; const from = {}, pool = {}; for (const id in A.at) { const p = A.at[id]; if (!isL(p)) (pool[p.t] = pool[p.t] || []).push(p); } const lk = {}, to = {}; for (const id in Z.at) { const p = Z.at[id]; if (isL(p)) { lk[id] = p; continue; } to[id] = p; const c = pool[p.t]; if (c && c.length) from[id] = c.shift(); } const lockA = {}; for (const id in A.at) if (isL(A.at[id])) lockA[id] = A.at[id]; const fresh = Object.keys(to).filter((id) => !from[id]); return { A, Z, from, to, lk, lockA, fresh, side: loose(rec, fresh, { x: 960, y: 60, w: 500, h: 420 }, Z.s) }; },
    draw(t, S, rec) { const k = lin(t, 4, 7), z = seg(t, 3.2, 4), spots = S.Z.spots.map((v, i) => { const u = S.A.spots[i]; return u ? { x: mix(u.x, v.x, z), y: mix(u.y, v.y, z), s: mix(u.s, v.s, z), d: v.d, a: 1 } : Object.assign({ a: z }, v); }); spots.forEach((s) => D.sheet(s, { alpha: s.a })); const L = {}; for (const id in S.lockA) { const p = S.lockA[id]; const u = S.A.spots[p.k], v = spots[p.k]; L[id] = Object.assign({}, p, { x: v.x + (p.x - u.x) / u.s * v.s, y: v.y + (p.y - u.y) / u.s * v.s, s: v.s }); } const g = seg(t, 1.6, 2.2), first = Object.values(L)[0]; D.parts(rec, L, (id, p) => ({ fill: g > 0.5 ? '#c9cfc4' : colour(p.t) })); const from = {}; for (const id in S.from) { const q = S.from[id], u = S.A.spots[q.k], v = spots[q.k]; from[id] = Object.assign({}, q, { x: v.x + (q.x - u.x) / u.s * v.s, y: v.y + (q.y - u.y) / u.s * v.s, s: v.s }); } for (const id of S.fresh) from[id] = S.side[id]; D.parts(rec, move(rec, from, S.to, k, { stagger: 0.6 })); if (first) { const v = spots[first.k]; D.lock(v.x + v.d.w * v.s / 2, v.y + v.d.h * v.s / 2, 3 - g, g); } } },

  series: { data: ['series'], seconds: 10, poster: 8.6,
    init(rec) { const L = rec.frames.map((f) => ({ f, n: Math.max(...f.sheets.map((s) => s.at.length)), s: f.sheets.reduce((a, s) => (s.at.length > a.at.length ? s : a)) })), up = []; for (const x of L) if (!up.length || x.n > up[up.length - 1].n) up.push(x); const show = up.length > 5 ? up.slice(-5) : up, B = { x: 230, y: 90, w: 500, h: 400 }; return { S: show.map((x) => ({ n: x.n, A: at(rec, { sheets: [x.s] }, B) })), last: rec.last, E: at(rec, rec.last, { x: 60, y: 130, w: 840, h: 340 }) }; },
    draw(t, S, rec) { const m = S.S.length, u = Math.min(m - 1, Math.floor(t / 6 * m)); if (t < 6.4) { const o = S.S[u], n = Math.min(o.n, Math.ceil((t - u * 6 / m) * 1.8 * o.n)); sheetsOf(o.A); Object.values(o.A.at).slice(0, n).forEach((p) => D.part(rec, p, { alpha: 1 - lin(t, 6.1, 6.4) })); D.text(String(n), 480, 48, { size: 38, fill: u === m - 1 ? COL.green : COL.ink }); } else { const a = lin(t, 6.4, 7); S.E.spots.forEach((s, i) => { D.sheet(s, { alpha: a }); }); D.parts(rec, S.E.at, { alpha: a }); S.last.sheets.forEach((q, i) => { const s = S.E.spots[i]; D.pill('× ' + Math.max(1, Math.round(q.times * seg(t, 6.8, 8))), s.x + s.d.w * s.s / 2, s.y - 34, { size: 28, alpha: a }); D.text(String(q.at.length), s.x + s.d.w * s.s / 2, s.y + s.d.h * s.s + 26, { size: 22, fill: COL.soft, alpha: a }); }); } } },

  compare: { data: ['turn1', 'turn4', 'turnFree'], seconds: 8, poster: 6.5,
    init(...R) { return { A: R.map((r, i) => at(r, r.last, { x: 30 + i * 306, y: 70, w: 288, h: 390 })), U: R.map((r) => used(r, r.last)) }; },
    draw(t, S, ...R) { const best = S.U.indexOf(Math.max(...S.U)); R.forEach((r, i) => { const a = lin(t, 0.3 + i * 0.7, 1 + i * 0.7), A = S.A[i], x = 174 + i * 306; X.globalAlpha = 1; const w = seg(t, 3.6, 4.2); if (i === best && w) { X.globalAlpha = w; X.fillStyle = COL.mint; X.strokeStyle = COL.green; X.lineWidth = 3; X.beginPath(); X.roundRect(x - 150, 20, 300, 500, 16); X.fill(); X.stroke(); X.globalAlpha = 1; } A.spots.forEach((s) => D.sheet(s, { alpha: a })); D.parts(r, A.at, { alpha: a * (i === best ? 1 : 1 - 0.55 * w) }); D.text('ABC'[i], x, 44, { size: 26, alpha: a }); D.text(pct(S.U[i] * seg(t, 1.6, 3)), x, 494, { size: 26, alpha: a, fill: i === best && w ? COL.green : COL.ink }); }); D.tick(174 + best * 306 + 128, 40, 0.9, lin(t, 4.2, 4.6)); } },

  offcut: { data: ['stairs'], seconds: 9, poster: 4,
    init(rec) { const i = rec.last.sheets.length - 1, A = at(rec, { sheets: [rec.last.sheets[i]] }, { x: 60, y: 60, w: 840, h: 420 }); const c = (rec.extra.remnant.find((q) => q.sheet === i && q.rem) || {}).rem; return { A, c }; },
    draw(t, S, rec) { const sp = S.A.spots[0], out = seg(t, 3.6, 4.8); if (!S.c || !S.c.area) { sheetsOf(S.A); D.parts(rec, S.A.at); return; } D.sheet(sp, { alpha: 1 - out * 0.65 }); D.parts(rec, S.A.at, { alpha: 1 - out * 0.65 }); const a = onSheet(sp, S.c.area), b = box(a), z = mix(1, Math.min(1.35, 700 / b.w, 380 / b.h), out); X.save(); X.translate(mix(b.cx, 480, out), mix(b.cy, 270, out)); X.scale(z, z); X.translate(-b.cx, -b.cy); if (t > 2.4) { X.beginPath(); trace(a); X.globalAlpha = lin(t, 2.4, 3); if (out) { X.shadowColor = 'rgba(0,0,0,.35)'; X.shadowBlur = 18 * out; X.shadowOffsetY = 8 * out; } X.fillStyle = '#bfe3d1'; X.fill(); X.shadowColor = 'transparent'; X.strokeStyle = COL.green; X.lineWidth = 2; X.stroke(); } X.restore(); if (out < 0.02) for (const l of S.c.cut) D.line(onSheet(sp, l), { k: seg(t, 0.8, 2.2), width: 4 }); if (out > 0.9) { D.text('▦ +1', 480, 270, { size: 34, fill: COL.green, alpha: lin(t, 5, 5.6) }); } } },

  skeleton: { data: ['meccano'], seconds: 8, poster: 4.4,
    init(rec) { const i = rec.last.sheets.length - 1, A = at(rec, { sheets: [rec.last.sheets[i]] }, FULL); return { A, L: rec.extra.skeleton[i].skel }; },
    draw(t, S, rec) { sheetsOf(S.A); D.parts(rec, S.A.at, { alpha: 1 - 0.55 * seg(t, 4.6, 5.4) }); const u = lin(t, 0.8, 4.2) * S.L.length; S.L.forEach((l, i) => { const k = clamp(u - i); if (k) D.line(onSheet(S.A.spots[0], l), { k, width: 3.5, dash: undefined }); }); } },

  jobs: { data: ['kitchen', 'kitchenCheap', 'kitchenThin'], seconds: 11, poster: 9.5,
    init(...R) { const A = R.map((r, i) => at(r, r.last, { x: 24 + i * 308, y: 110, w: 296, h: 400 })), F = []; ['18', '15', '6'].forEach((n, j) => { for (let i = 0; i < 4; i++) F.push({ j, n, i }); }); F.forEach((f, i) => { const o = (i * 5) % 12; f.x = 160 + (o % 6) * 128; f.y = 190 + Math.floor(o / 6) * 150; }); return { A, F, L: R.map((r, i) => loose(r, ids(r.last), { x: 24 + i * 308, y: 120, w: 296, h: 380 }, A[i].s)) }; },
    draw(t, S, ...R) { const c = ['#c98f5b', '#7f9f6a', '#6f86b8'], k = lin(t, 1.4, 3.2); R.forEach((r, i) => { const a = lin(t, 1.6, 2.4); X.globalAlpha = a; X.fillStyle = '#fbf6ec'; X.strokeStyle = c[i]; X.lineWidth = 3; X.beginPath(); X.roundRect(16 + i * 312, 60, 304, 464, 14); X.fill(); X.stroke(); X.globalAlpha = 1; D.pill(['18', '15', '6'][i] + ' mm', 168 + i * 312, 60, { bg: c[i], alpha: a, size: 22 }); if (t > 3.4) { const b = 0.6 * i; S.A[i].spots.forEach((s) => D.sheet(s, { alpha: lin(t, 4, 4.6) })); D.parts(r, move(r, S.L[i], S.A[i].at, lin(t, 4.6 + b * 1.6, 7 + b * 1.6), { stagger: 0.7 }), { alpha: lin(t, 3.4, 4), lines: false }); D.tick(296 + i * 312, 84, 0.8, lin(t, 7.2 + b * 1.6, 7.5 + b * 1.6)); } }); S.F.forEach((f, i) => { const q = ease(clamp(k * 1.6 - i * 0.05)); D.file(mix(f.x, 168 + f.j * 312, q), mix(f.y, 290, q), mix(1.35, 0.6, q), f.n, { bg: q > 0 || t > 0.8 ? ['#f0d9bf', '#d5e2c9', '#cfd9ee'][f.j] : COL.white, alpha: 1 - lin(t, 3, 3.5) }); }); } },

  cutter: { data: [], seconds: 8, poster: 6.5,
    draw(t) {
      const bit = (x, y, R, c, f) => { X.save(); X.globalAlpha = 0.92; X.translate(x, y); X.rotate(t * 5); X.fillStyle = f; X.strokeStyle = c; X.lineWidth = 4; X.beginPath(); X.arc(0, 0, R, 0, 7); X.fill(); X.stroke(); X.beginPath(); X.moveTo(-R, 0); X.quadraticCurveTo(0, -R * 0.35, R, 0); X.moveTo(R, 0); X.quadraticCurveTo(0, R * 0.35, -R, 0); X.stroke(); X.restore(); };
      X.fillStyle = colour(4); X.strokeStyle = COL.ink; X.lineWidth = 2.5; X.beginPath(); X.roundRect(130, 130, 700, 330, 60); X.roundRect(330, 215, 400, 130, 65); X.moveTo(275, 280); X.arc(230, 280, 45, 0, 7); X.fill('evenodd'); X.beginPath(); X.roundRect(130, 130, 700, 330, 60); X.stroke(); X.beginPath(); X.roundRect(330, 215, 400, 130, 65); X.stroke(); X.beginPath(); X.arc(230, 280, 45, 0, 7); X.stroke();
      if (t < 4) { const y = mix(-90, 200, seg(t, 0.4, 1.6)) - 12 * Math.abs(Math.sin(t * 5)) * lin(t, 1.6, 1.8) * (1 - lin(t, 2.7, 2.9)) - 300 * seg(t, 3, 4); bit(530, y, 82, COL.red, '#e7b4ab'); if (t > 1.6 && t < 3.2) D.text('✕', 670, 150, { size: 54, fill: COL.red }); }
      else { const k = seg(t, 4.2, 5.2), u = seg(t, 5.4, 7); bit(mix(395, 665, u), mix(-80, 280, k), 60, COL.green, '#a9d8c1'); D.tick(530, 405, 1.5, lin(t, 5.4, 5.8)); }
    } },
};
