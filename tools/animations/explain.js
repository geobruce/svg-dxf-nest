/* The film "How the nesting works" (docs/media/how-it-works.mp4): what is drawn and said, chapter by chapter. The layouts come from
 * explain-data.json (explain-data.js works them out) and, for the last chapters, from the recording of the staircase. Times are seconds within a chapter. */
'use strict';
const E = {};
const S0 = { x: 66, y: 86, s: 4.45 }, RED = '#c0392b', GRN = '#2f8f67';
const pcent = (l) => Math.round(1000 * E.total / (l * E.H)) / 10;
const ring = (r, close = true) => { X.beginPath(); trace(r, close); };
const rings = (l) => { X.beginPath(); for (const r of l) trace(r); };
// a view: millimetres inside f
function view(v, f, alpha = 1) { X.save(); X.globalAlpha *= alpha; X.translate(v.x, v.y); X.scale(v.s, v.s); f(1 / v.s); X.restore(); }
const mid = (id) => E.types[E.items[id]].box;
// pose [id, x, y, quarter turns] -> the same with the middle of the part, which moves in a straight line
const turn = (x, y, a) => { const r = a * Math.PI / 2; return [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)]; };
const toMid = ([id, x, y, a]) => { const b = mid(id), m = turn(b.cx, b.cy, a); return { id, x: x + m[0], y: y + m[1], a }; };
const lerp = (p, q, k) => { let d = ((q.a - p.a) % 4 + 6) % 4 - 2; if (d === -2) d = 2; return { id: p.id, x: mix(p.x, q.x, k), y: mix(p.y, q.y, k), a: p.a + d * k }; };
const byId = (L) => Object.fromEntries(L.map((p) => [p[0], toMid(p)]));
function piece(m, u, o = {}) {
  const T = E.types[E.items[m.id]]; X.save(); X.globalAlpha *= o.alpha === undefined ? 1 : o.alpha; X.translate(m.x, m.y); X.scale(o.zoom || 1, o.zoom || 1); X.rotate(m.a * Math.PI / 2); X.translate(-T.box.cx, -T.box.cy);
  if (o.lift) { X.shadowColor = 'rgba(0,0,0,.35)'; X.shadowBlur = 16; X.shadowOffsetY = 6; }
  if (o.grown) { ring(T.big); X.fillStyle = colour(E.items[m.id], 0.35 * o.grown); X.fill(); X.setLineDash([5 * u, 4 * u]); X.strokeStyle = `rgba(98,109,113,${o.grown})`; X.lineWidth = 1.2 * u; X.stroke(); X.setLineDash([]); }
  ring(T.r); X.fillStyle = o.fill || colour(E.items[m.id]); X.fill(); X.shadowColor = 'transparent'; X.strokeStyle = o.stroke || COL.ink; X.lineWidth = (o.width || 1.2) * u; X.stroke(); X.restore();
}
function board(u, len) { X.fillStyle = COL.sheet; X.fillRect(0, 0, E.W, E.H); if (len) { X.fillStyle = 'rgba(244,237,225,.72)'; X.fillRect(len, 0, E.W - len, E.H); } X.strokeStyle = COL.edge; X.lineWidth = 1.5 * u; X.strokeRect(0, 0, E.W, E.H); }
// how long the used piece is: a line with the share of it that is parts
function measure(len, o = {}) { const x = S0.x + len * S0.s, y0 = S0.y - 8, y1 = S0.y + E.H * S0.s; D.line([[x, y0], [x, y1]], { stroke: o.stroke || COL.accent, width: 3, alpha: o.alpha }); D.pill(o.text || pcent(len).toFixed(1) + '%', Math.min(x + 46, 905), S0.y + 18, { size: 17, bg: o.stroke || COL.accent, alpha: o.alpha }); }
const wrap = (s, w, font) => { X.font = font; const out = ['']; for (const v of s.split(' ')) { const n = out[out.length - 1] + (out[out.length - 1] ? ' ' : '') + v; if (X.measureText(n).width > w && out[out.length - 1]) out.push(v); else out[out.length - 1] = n; } return out; };
// a note with a line to what it is about
function note(s, x, y, tx, ty, a, o = {}) {
  if (a <= 0) return; X.save(); X.globalAlpha = a; const font = '600 16px "Segoe UI", system-ui, sans-serif', L = wrap(s, o.w || 210, font); X.font = font; const w = Math.max(...L.map((l) => X.measureText(l).width)) + 20, h = L.length * 20 + 12;
  if (tx !== null) { X.strokeStyle = o.c || COL.ink; X.lineWidth = 2; X.beginPath(); X.moveTo(clamp(tx, x - w / 2, x + w / 2), clamp(ty, y - h / 2, y + h / 2)); X.lineTo(tx, ty); X.stroke(); X.fillStyle = o.c || COL.ink; X.beginPath(); X.arc(tx, ty, 4, 0, 7); X.fill(); }
  X.fillStyle = COL.white; X.strokeStyle = o.c || COL.ink; X.lineWidth = 1.6; X.beginPath(); X.roundRect(x - w / 2, y - h / 2, w, h, 8); X.fill(); X.stroke(); X.fillStyle = COL.ink; X.textAlign = 'center'; X.textBaseline = 'middle'; L.forEach((l, i) => X.fillText(l, x, y - h / 2 + 16 + i * 20)); X.restore();
}
const fade = (t, a, b) => Math.min(lin(t, a, a + 0.4), 1 - lin(t, b - 0.4, b));

const CHAPTERS = [
  { title: 'The puzzle', seconds: 9, say: [[0, () => `These ${E.items.length} parts have to be cut from as short a piece of the sheet as possible.`], [4.2, () => 'Laid down one by one, they can be put in more than 400 trillion different orders. And every part can be turned too. Trying everything is impossible, so the app has to search cleverly.']],
    draw(t) { const k = lin(t, 4.4, 8.6); view(S0, (u) => { board(u); E.items.forEach((_, id) => { const q = ease(clamp(k * 2.2 - id / E.items.length * 1.2)); piece(lerp(E.loose[id], E.first[id], q), u, { zoom: mix(E.looseZoom, 1, q) }); }); }); } },

  { title: 'Room for the cutter', seconds: 9, say: [[0, () => 'Your cutter needs room between the parts. So every outline first grows by half the spacing…'], [4.4, () => '…and the usable sheet gets a little smaller. From now on, grown parts may simply touch: the spacing is always right.']],
    draw(t) { const v = { x: 190, y: 92, s: 6.6 }, g = seg(t, 1, 2.6), k = seg(t, 5.6, 7), e = seg(t, 4.4, 5.2); view(v, (u) => { X.fillStyle = COL.sheet; X.fillRect(0, 0, 100, 53); X.strokeStyle = COL.edge; X.lineWidth = 1.6 * u; X.strokeRect(0, 0, 100, 53); if (e) { X.setLineDash([6 * u, 5 * u]); X.strokeStyle = `rgba(47,143,103,${e})`; X.lineWidth = 2 * u; X.strokeRect(0.6 * e, 0.6 * e, 100 - 1.2 * e, 53 - 1.2 * e); X.setLineDash([]); }
        const a = lerp(toMid([0, 9, 7, 0]), toMid([0, 1.2, 1.2, 0]), k), b = lerp(toMid([1, 52, 24, 0]), toMid([1, 15.4, 15.4, 0]), k); for (const p of [a, b]) piece(p, u, { grown: g }); });
      note('grown by half the spacing', 640, 130, v.x + 55.3 * v.s, v.y + 12 * v.s, fade(t, 2, 4.6), { w: 190 }); note('exactly the spacing between the real parts', 660, 370, v.x + 34 * v.s, v.y + 14.8 * v.s, fade(t, 7, 9.4), { w: 190, c: GRN }); } },

  { title: 'The no-go zone', seconds: 17, say: [[0, () => 'Can the orange part lie here, or does it overlap the blue one? Checking that again for every spot would be slow.'], [4, () => 'So the app slides one part all the way around the other, once, and remembers the path of one point: the red dot.'], [10.5, () => 'That path is the edge of a no-go zone. Dot inside: overlap. Dot on or outside the line: it fits. One look at one point is enough.']],
    draw(t) { const v = { x: 420, y: 165, s: 4.6 }, L = E.nfpLine, k = seg(t, 4.2, 10); let at = pathAt(L, k); const A = '#a9c4d6', B = '#e3a879';
      if (t < 4) at = [mix(30, L[0][0], seg(t, 2.8, 4)), mix(4, L[0][1], seg(t, 2.8, 4))]; if (t > 10.5) { const P = [L[0], [12, 6], [62, 26], [E.nfpSnug[0], E.nfpSnug[1]]], u = clamp((t - 10.9) / 1.7, 0, 3 - 1e-6), i = Math.floor(u), q = ease(clamp((u - i) * 2)); at = [mix(P[i][0], P[i + 1][0], q), mix(P[i][1], P[i + 1][1], q)]; }
      const inside = depthIn(L, at) > 0.05;
      view(v, (u) => { if (t > 9.6) { ring(L); X.fillStyle = `rgba(192,57,43,${0.16 * seg(t, 9.6, 10.6)})`; X.fill(); }
        ring(E.types[0].big); X.fillStyle = A; X.fill(); X.strokeStyle = COL.ink; X.lineWidth = 1.4 * u; X.stroke();
        X.save(); X.translate(at[0], at[1]); ring(E.types[1].big); X.fillStyle = inside ? 'rgba(192,57,43,.55)' : B; X.globalAlpha = 0.85; X.fill(); X.globalAlpha = 1; X.stroke(); X.restore();
        if (t > 4.2) { const n = Math.max(2, Math.round(300 * k)), P = Array.from({ length: n }, (_, i) => pathAt(L, k * i / (n - 1))); ring(P, false); X.strokeStyle = RED; X.lineWidth = 3 * u; X.stroke(); }
        X.fillStyle = RED; X.beginPath(); X.arc(at[0], at[1], 6 * u, 0, 7); X.fill(); });
      note('blue stays where it is', 150, 130, 455, 200, fade(t, 0.8, 4)); note('the dot draws the line', 780, 120, v.x + at[0] * v.s, v.y + at[1] * v.s, fade(t, 5, 9.8), { c: RED }); if (t > 11.6) D.pill(inside ? 'overlap' : 'it fits', 790, 200, { size: 24, bg: inside ? RED : GRN, alpha: fade(t, 11.6, 17.4) }); } },

  { title: 'Placing the parts one by one', seconds: 21, say: [[0, () => 'Now the first engine starts laying parts. For the next part, all no-go zones together leave only the green area for its dot.'], [6, () => 'The best spot is always at a corner of the green area. The app tries the corners, in every allowed direction, and takes the one that keeps the used piece shortest.'], [12.5, () => 'Then the next part. Its green area looks different again, because everything that already lies there counts.']],
    draw(t) { const T = [0, 6, 9.5, 12.5], n = E.one.length; let i, k; if (t < 12.5) { i = t < 6 ? 2 : t < 9.5 ? 3 : 4; k = t < 6 ? lin(t, 0.8, 6) : lin(t, T[i - 2], T[i - 1]); } else { const u = clamp((t - 12.5) / 7.4, 0, 1 - 1e-6) * (n - 5); i = 5 + Math.floor(u); k = u - Math.floor(u); }
      const s = E.one[i], done = seg(k, 0.62, 0.95), fin = t > 19.95, m = toMid(s.p), T0 = E.types[E.items[s.p[0]]], from = Object.assign({}, m, { x: E.W - 12, y: 56 }), slow = t < 12.5, q = seg(k, 0.02, 0.3);
      view(S0, (u) => { board(u); for (let j = 0; j < i; j++) piece(toMid(E.one[j].p), u, { grown: slow ? 0.6 : 0 });
        if (!fin && done < 1) { rings(s.free); X.fillStyle = `rgba(47,143,103,${0.3 * q * (1 - done)})`; X.fill('evenodd'); X.strokeStyle = `rgba(47,143,103,${q * (1 - done)})`; X.lineWidth = 2 * u; X.stroke(); if (slow) for (const r of s.free) for (const c of r) { X.fillStyle = `rgba(47,143,103,${q * (1 - done)})`; X.beginPath(); X.arc(c[0], c[1], 3.2 * u, 0, 7); X.fill(); } }
        piece(fin ? m : lerp(from, m, done), u, { lift: done < 1 && !fin, grown: slow ? 0.6 : 0 }); if (!fin) { X.fillStyle = RED; X.beginPath(); X.arc(s.p[1], s.p[2], 5.5 * u, 0, 7); X.globalAlpha = q; X.fill(); } });
      if (t < 6) { const c = [S0.x + s.p[1] * S0.s, S0.y + s.p[2] * S0.s]; note('green: here the dot of the next part may be', 690, 150, 640, 250, fade(t, 1.4, 4.6), { c: GRN }); note('the best corner', 640, 400, c[0], c[1], fade(t, 2.6, 5.4), { c: RED }); } if (fin) measure(E.gens[E.gens.length - 1].len, { alpha: seg(t, 20, 20.5) }); } },

  { title: 'Engine 1: evolution finds the best order', seconds: 19, say: [[0, () => 'The result depends on the order and on how each part is turned. A careless list leaves many gaps.'], [5, () => 'So the engine makes many lists. The best ones survive. They are mixed and changed a little: two parts swap places, one part is turned.'], [11.5, () => 'Generation after generation, the lists get better. The percentage shows how much of the used piece really becomes parts.']],
    draw(t) { const G = E.gens, n = G.length, u = t < 5 ? 0 : clamp((t - 5) / 12, 0, 1 - 1e-6) * (n - 1), i = Math.floor(u), k = ease(clamp((u - i) * 1.8 - 0.4)), A = G[i], B = G[Math.min(n - 1, i + 1)], v = { x: 120, y: 132, s: 3.9 }, a = byId(A.L), b = byId(B.L), len = mix(A.len, B.len, k), last = t > 17;
      // the list as a row of small parts
      const pos = (O) => Object.fromEntries(O.map(([id, q], j) => [id, { id, x: 92 + j * (776 / (O.length - 1)), y: 92, a: q }])), pa = pos(A.order), pb = pos(B.order); X.save(); X.fillStyle = COL.white; X.strokeStyle = '#d3c6b0'; X.beginPath(); X.roundRect(56, 66, 848, 50, 10); X.fill(); X.stroke(); X.restore();
      E.items.forEach((_, id) => { const m = last ? pb[id] : lerp(pa[id], pb[id], k), bx = mid(id); m.y -= Math.sin(Math.PI * (last ? 0 : k)) * Math.min(18, Math.abs(pb[id].x - pa[id].x) * 0.2); { const z = 34 / Math.max(bx.w, bx.h); piece(m, 1 / z, { zoom: z }); } });
      view(v, (z) => { board(z); E.items.forEach((_, id) => piece(last ? b[id] : lerp(a[id], b[id], k), z)); }); const x = v.x + len * v.s; D.line([[x, 122], [x, v.y + E.H * v.s]], { stroke: COL.accent, width: 3 }); D.pill(pcent(len).toFixed(1) + '%', Math.min(890, x + 48), 146, { size: 17, bg: COL.accent });
      note('the order in which the parts are placed', 300, 160, 210, 112, fade(t, 0.8, 4.6)); D.text('generation ' + (last ? B : k > 0.5 ? B : A).gen, 96, 440, { size: 15, fill: COL.soft, alpha: lin(t, 5, 5.5) }); } },

  { title: 'Repair: take some out, put them back', seconds: 11, say: [[0, () => 'A good layout can still have gaps. So a few parts are taken out: the ones at the far end and some others.'], [4.8, () => 'They go back in another order. Is the used piece shorter now? Then the new layout stays. If not, the old one comes back.']],
    draw(t) { const R = E.repair, W8 = R.map((_, q) => [4.2, 2.6, 1.7, 1.2, 1][q] || 0.9), z8 = 10 / W8.reduce((p, q) => p + q, 0); let i = 0, b0 = 0; while (i < R.length - 1 && t >= b0 + W8[i] * z8) b0 += W8[i++] * z8; const r = R[i], q = clamp((t - b0) / (W8[i] * z8)), A = byId(r.from), B = byId(r.L), up = seg(q, 0.08, 0.32), dn = seg(q, 0.5, 0.82), l0 = Math.max(...r.from.map((p) => rightOf(p)));
      view(S0, (u) => { board(u); const o = new Set(r.out); E.items.forEach((_, id) => { if (!o.has(id)) piece(lerp(A[id], B[id], dn), u); }); r.out.forEach((id, j) => { const side = { id, x: E.W - 13, y: 9 + j * (54 / Math.max(1, r.out.length - 1)), a: A[id].a }; const m = dn > 0 ? lerp(side, B[id], dn) : lerp(A[id], side, up); piece(m, u, { lift: up > 0 && dn < 1, zoom: 1 - 0.35 * (dn > 0 ? 1 - dn : up) }); }); });
      measure(mix(l0, r.len, seg(q, 0.82, 0.95)), {}); if (q > 0.9 || t > 12) D.tick(905, 440, 1.1); } },

  { title: 'Engine 2: let them overlap, then push them apart', seconds: 36, say: [[0, () => 'Sometimes no single part can move any more, although there is still room in total. Then the second way of working helps: sparrow, and our own push step.'], [6.5, () => 'It makes the sheet shorter than the layout. The parts at the end are pushed in, and overlaps (red) are allowed for a moment.'], [12.5, () => 'Every overlapping part moves to the spot where it overlaps least. Often the others then have to move as well: they all shift together.'], [19.5, () => 'Two parts that stay stuck get a higher and higher penalty (the thick red lines), until one of them gives in.'], [25, () => 'No red left? Then it is a valid layout, and shorter than before. The sheet is made shorter again, and it starts over.']],
    draw(t) { const P = E.push, a = P[0], cutTo = (r) => r.to; let r = a, F = a.show, j = 0, k = 0, len = a.from, ok = false;
      if (t < 7.5) { len = a.from; } else if (t < 9) { len = mix(a.from, a.to, seg(t, 7.5, 9)); j = 0; k = seg(t, 7.5, 9); } else if (t < 24.5) { len = a.to; const u = clamp((t - 10.5) / 13.6, 0, 1 - 1e-6) * (F.length - 1); j = 1 + Math.floor(u); k = ease(clamp((u - Math.floor(u)) * 1.5)); if (t < 10.5) { j = 1; k = 0; } }
      else { const rest = P.slice(1), T = 7.6 / Math.max(1, rest.length), i = Math.floor((t - 25.6) / T); if (t < 25.6 || !rest.length) { j = F.length; k = 0; len = a.len; ok = true; } else if (i >= rest.length) { r = rest[rest.length - 1]; F = r.show; j = F.length; len = r.len; ok = true; } else { r = rest[i]; F = r.show; const u = clamp(((t - 25.6) / T - i) * 1.15, 0, 1) * (F.length - 1); len = r.to; j = 1 + Math.floor(u); k = ease(u - Math.floor(u)); ok = u >= F.length - 1; if (ok) len = r.len; } }
      const f = (x) => (x <= 0 ? r.before : F[Math.min(F.length, x) - 1]), A = f(j), B = f(j + 1), a0 = byId(A.L), b0 = byId(B.L), pairs = (k < 0.5 ? A : B).pairs, hot = {}; for (const [p, q, d] of pairs) { hot[p] = Math.max(hot[p] || 0, d); hot[q] = Math.max(hot[q] || 0, d); } const pos = E.items.map((_, id) => lerp(a0[id], b0[id], k));
      view(S0, (u) => { board(u, len); pos.forEach((m) => piece(m, u, { alpha: hot[m.id] ? 0.82 : 1 }));
        for (const [p, q] of pairs) { X.save(); clipPart(pos[p]); clipPart(pos[q]); X.fillStyle = 'rgba(214,40,28,.85)'; X.fillRect(-20, -20, E.W + 60, E.H + 40); X.restore(); }
        for (const [p, q, , w] of pairs) { X.strokeStyle = 'rgba(192,57,43,.75)'; X.lineWidth = Math.min(11, 1 + 2.1 * Math.log2(1 + w)) * u; X.lineCap = 'round'; X.beginPath(); X.moveTo(pos[p].x, pos[p].y); X.lineTo(pos[q].x, pos[q].y); X.stroke(); } });
      measure(len, { stroke: ok ? GRN : COL.accent, text: ok || t < 7.5 ? undefined : 'target' }); if (ok) D.tick(905, 440, 1.1); note('the end of the sheet moves in', 640, 250, S0.x + len * S0.s, 300, fade(t, 7.4, 11.5), { w: 160 }); if (t > 9 && t < 24.5) D.text(pairs.length + (pairs.length === 1 ? ' pair overlaps' : ' pairs overlap'), 890, 420, { size: 15, fill: RED, align: 'right' }); } },

  { title: 'Several sheets at the same time', seconds: 13, data: 1, say: [[0, () => 'A real job, a staircase, needs more than one sheet. Now the parts also move from sheet to sheet.'], [5, () => 'One engine fills sheet after sheet as full as it can, with parts that go well together. Another pushes the parts of all sheets at the same time.'], [9.5, () => 'Parts from the last sheet fill the gaps on the others, until that sheet is empty: ten sheets become nine.']],
    draw(t) { const S = E.st, r = through(E.rec, S.start, S.at, t, 0.6, 12), f = S.F[r.k > 0.5 ? Math.min(r.i + 1, S.F.length - 1) : r.i]; S.L[r.k > 0.5 ? Math.min(r.i + 1, S.L.length - 1) : r.i].spots.forEach((s) => D.sheet(s)); D.parts(E.rec, r.at); D.pill(f.sheets.length + ' sheets', 890, 32, { size: 17, bg: f.sheets.length < 10 ? GRN : COL.accent }); } },

  { title: 'All engines work as a team', seconds: 17, data: 1, say: [[0, () => 'All engines run at the same time, each on some of your processor threads (the dots). They share the best layout found so far.'], [6, () => 'The engine that makes the fastest progress gets more threads. When it gets stuck, the threads go to the others.'], [11.5, () => 'Every proposal is checked on the exact outlines: spacing, edge and no-cut zones. Only a valid and better layout replaces the best one.']],
    draw(t) { const rows = [['Evolution and repair', 'the best order, gap by gap'], ['Sheet filling', 'one sheet after the other, as full as possible'], ['Push step', 'overlap and push apart, on any sheet'], ['sparrow', 'the same idea, on all sheets at once']], cols = ['#b4845f', '#7c9a4e', '#4f8a9e', '#a0628a'];
      // which engine each of the eight threads works for: moments of a story, not a measurement
      const plan = [[0, [2, 2, 2, 2]], [4, [4, 2, 1, 1]], [7.5, [2, 3, 2, 1]], [10, [1, 1, 2, 4]], [13, [1, 1, 4, 2]]], where = (n) => n.flatMap((c, r) => Array.from({ length: c }, (_, i) => [r, i])); let p = 0; while (p + 1 < plan.length && t >= plan[p + 1][0]) p++; const A = where(plan[Math.max(0, p - 1)][1]), B = where(plan[p][1]), k = seg(t, plan[p][0], plan[p][0] + 0.9);
      rows.forEach(([h, s], i) => { const y = 100 + i * 88; X.save(); X.fillStyle = COL.white; X.strokeStyle = cols[i]; X.lineWidth = 2; X.beginPath(); X.roundRect(60, y - 34, 470, 72, 12); X.fill(); X.stroke(); X.restore(); D.text(h, 78, y - 13, { size: 19, align: 'left', fill: cols[i] }); D.text(s, 78, y + 15, { size: 15, align: 'left', weight: 500, fill: COL.soft }); });
      for (let i = 0; i < 8; i++) { const a = A[i], b = B[i], x = mix(500 - a[1] * 24, 500 - b[1] * 24, k), y = mix(87 + a[0] * 88, 87 + b[0] * 88, k), c = cols[k > 0.5 ? b[0] : a[0]]; X.fillStyle = c; X.beginPath(); X.arc(x, y + Math.sin(t * 7 + i) * 1.5, 8.5, 0, 7); X.fill(); }
      const S = E.st, q = clamp(Math.floor(t / 2.8), 0, S.F.length - 1), sh = S.small[q]; X.save(); X.fillStyle = COL.white; X.strokeStyle = GRN; X.lineWidth = 2.5; X.beginPath(); X.roundRect(640, 74, 280, 270, 12); X.fill(); X.stroke(); X.restore(); D.text('the best layout so far', 780, 96, { size: 16, fill: GRN }); sh.spots.forEach((s) => D.sheet(s)); D.parts(E.rec, sh.at, { lines: false, width: 0.5 }); D.text(S.F[q].sheets.length + ' sheets · ' + (S.U[q] * 100).toFixed(1) + '%', 780, 326, { size: 17 });
      const pulse = (t % 2.8) / 2.8, row = q % 4, y = 100 + row * 88; if (pulse > 0.6) { const z = lin(pulse, 0.6, 1); X.fillStyle = cols[row]; X.beginPath(); X.arc(mix(532, 638, ease(z)), mix(y, 210, ease(z)), 6, 0, 7); X.fill(); }
      if (t > 11.5) { D.tick(585, 400, 1); note('checked on the exact outlines', 740, 400, null, null, fade(t, 11.5, 18), { c: GRN, w: 260 }); } } },

  { title: 'Why it keeps getting better', seconds: 11, data: 1, say: [[0, () => 'The first layout is there quickly and the biggest steps come early. After that every improvement is smaller and harder to find.'], [5.8, () => 'Nobody can prove that a layout is the best possible one. So you decide: long enough without progress is a good moment to export.']],
    draw(t) { const S = E.st, x0 = 110, y0 = 410, w = 760, h = 300, P = S.curve, T = P[P.length - 1][0], lo = 0.69, hi = 0.77, k = lin(t, 0.4, 5.6), pt = (q) => [x0 + w * q[0] / T, y0 - h * clamp((q[1] - lo) / (hi - lo))]; for (const v of [0.7, 0.72, 0.74, 0.76]) { const y = pt([0, v])[1]; D.line([[x0, y], [x0 + w, y]], { stroke: '#d8cbb5', width: 1 }); D.text(Math.round(v * 100) + '%', x0 - 12, y, { size: 15, align: 'right', weight: 600, fill: COL.soft }); } D.line([[x0, y0 - h], [x0, y0], [x0 + w, y0]], { stroke: COL.soft, width: 2 });
      const L = []; for (const q of P) { const n = pt(q); if (L.length) L.push([n[0], L[L.length - 1][1]]); L.push(n); } X.save(); X.beginPath(); X.rect(0, 0, x0 + w * k, 540); X.clip(); D.line(L, { stroke: COL.accent, width: 4 }); X.restore(); D.text('0 s', x0, y0 + 18, { size: 14, weight: 500, fill: COL.soft }); D.text(Math.round(T / 1000) + ' s', x0 + w, y0 + 18, { size: 14, weight: 500, fill: COL.soft });
      const j = pt(P[S.jump]); note('from ten sheets to nine', 330, 330, j[0], j[1], fade(t, 2, 11.5), { w: 190 }); note('small steps, harder and harder to find', 680, 260, pt(P[P.length - 3])[0], pt(P[P.length - 3])[1], fade(t, 5.4, 11.5), { w: 190 }); } },
];
const rightOf = (p) => { const T = E.types[E.items[p[0]]]; return Math.max(...T.big.map((q) => turn(q[0], q[1], p[3])[0])) + p[1]; };
function clipPart(m) { const T = E.types[E.items[m.id]]; const M = X.getTransform(); X.translate(m.x, m.y); X.rotate(m.a * Math.PI / 2); X.translate(-T.box.cx, -T.box.cy); ring(T.big); X.setTransform(M); X.clip(); }
function pathAt(L, k) { const n = L.length, d = E.nfpLen, w = clamp(k, 0, 1) * d[n]; let i = 0; while (i < n - 1 && d[i + 1] < w) i++; const u = (w - d[i]) / ((d[i + 1] - d[i]) || 1), a = L[i], b = L[(i + 1) % n]; return [mix(a[0], b[0], u), mix(a[1], b[1], u)]; }
function depthIn(L, p) { let ins = false, d = 1e9; for (let i = 0, j = L.length - 1; i < L.length; j = i++) { const a = L[i], b = L[j]; if (a[1] > p[1] !== b[1] > p[1] && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) ins = !ins; const dx = b[0] - a[0], dy = b[1] - a[1], k = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)); d = Math.min(d, Math.hypot(a[0] + k * dx - p[0], a[1] + k * dy - p[1])); } return ins ? d : 0; }

let at0 = 0; for (const c of CHAPTERS) { c.start = at0; at0 += c.seconds; }
const SCENES = { explain: { seconds: at0,
  init() {
    for (const T of E.types) T.box = box(T.r);
    E.nfpLine = E.nfp.line.slice().sort((a, b) => areaOf(b) - areaOf(a))[0]; E.nfpLen = [0]; E.nfpLine.forEach((p, i, l) => { const q = l[(i + 1) % l.length]; E.nfpLen.push(E.nfpLen[i] + Math.hypot(q[0] - p[0], q[1] - p[1])); });
    // the snug corner of the L: the wedge in the inside corner
    E.nfpSnug = E.nfpLine.filter((p) => p[0] > 10 && p[1] > 10).sort((a, b) => a[0] + a[1] - b[0] - b[1])[0];
    E.first = byId(E.gens[0].L); E.loose = []; { let z = 1; for (let g = 0; g < 30; g++) { let x = 4, y = 4, rh = 0; E.items.map((_, id) => id).sort((p, q) => Math.min(mid(q).w, mid(q).h) - Math.min(mid(p).w, mid(p).h)).forEach((id) => { const b = mid(id), lie = b.h > b.w ? 1 : 0, w = Math.max(b.w, b.h) * z, h = Math.min(b.w, b.h) * z; if (x + w > E.W - 3) { x = 4; y += rh + 3; rh = 0; } E.loose[id] = { id, x: x + w / 2, y: y + h / 2, a: lie }; x += w + 4; rh = Math.max(rh, h); }); if (y + rh < E.H - 3) break; z *= 0.95; } E.looseZoom = z; }
    let prev = E.repair[E.repair.length - 1].L;
    for (const p of E.push) { const F = p.frames, n = Math.min(F.length, p === E.push[0] ? 34 : 8); p.show = Array.from({ length: n }, (_, i) => F[Math.round(i * (F.length - 1) / Math.max(1, n - 1))]); p.before = { L: prev, pairs: [] }; p.to = Math.max(...F[0].L.map(rightOf)); prev = F[F.length - 1].L; }
    const R = E.rec, B = { x: 40, y: 58, w: 880, h: 396 }, ten = R.frames.filter((f) => f.sheets.length === 10), nine = R.frames.filter((f) => f.sheets.length === 9); let top = 0; const up = nine.filter((f) => { const u = used(R, f); if (u <= top + 1e-4) return false; top = u; return true; }), F = [ten[0], ten[ten.length - 1], up[0], up[Math.floor(up.length / 3)], up[Math.floor(up.length * 2 / 3)], up[up.length - 1]];
    const L = F.map((f) => arrange(R, f, B)), ids = Object.keys(L[0].at); let hi = 0; const curve = []; let was = 99; let jump = 0; for (const f of R.frames) { const u = used(R, f), n = f.sheets.length; if (n < was || u > hi) { if (n < was && was < 99) jump = curve.length; curve.push([f.ms, u]); hi = u; was = n; } }
    E.st = { F, L, at: L.map((l) => l.at), U: F.map((f) => used(R, f)), start: loose(R, ids, { x: 60, y: 70, w: 840, h: 370 }, 0.25), small: F.map((f) => arrange(R, f, { x: 654, y: 112, w: 252, h: 196 }, { gap: 6 })), curve, jump };
    return {};
  },
  draw(t) {
    let c = CHAPTERS[0]; for (const q of CHAPTERS) if (t >= q.start) c = q; const u = t - c.start, a = Math.min(lin(u, 0, 0.35), 1), n = CHAPTERS.indexOf(c);
    X.save(); X.globalAlpha = a; c.draw(u); X.restore(); X.globalAlpha = 1;
    // the chapter and what is said
    X.fillStyle = COL.accent; X.beginPath(); X.arc(34, 30, 16, 0, 7); X.fill(); D.text(String(n + 1), 34, 31, { size: 18, fill: '#fff' }); D.text(c.title, 60, 31, { size: 23, align: 'left' });
    let s = c.say[0]; for (const q of c.say) if (u >= q[0]) s = q; X.fillStyle = COL.soft; X.fillRect(0, 462, 960, 78); const font = '600 18.5px "Segoe UI", system-ui, sans-serif', L = wrap(s[1](), 890, font), k = lin(u, s[0], s[0] + 0.35); X.save(); X.globalAlpha = k; X.font = font; X.fillStyle = '#fff'; X.textAlign = 'center'; X.textBaseline = 'middle'; L.forEach((l, i) => X.fillText(l, 480, 502 + (i - (L.length - 1) / 2) * 24)); X.restore();
    X.fillStyle = COL.accent; X.fillRect(0, 459, 960 * t / at0, 3);
  } } };
Stage.explain = async () => { Object.assign(E, await (await fetch('explain-data.json')).json()); await Stage.load(['stairs']); E.rec = Stage.data.stairs; await Stage.open('explain'); return { seconds: at0, chapters: CHAPTERS.map((c) => ({ t: c.start, text: c.title })) }; };
