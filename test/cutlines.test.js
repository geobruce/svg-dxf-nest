// CutLines: remnant (straight / stepped) and skeleton cuts on a fake 1000x500 layout.
const fs = require('fs');
const Geo = require('../js/geometry.js');
const CutLines = require('../js/cutlines.js');

let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL ' + m); } else console.log('ok   ' + m); };

const rectRing = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const types = [
  { outer: rectRing(200, 100), holes: [] },
  { outer: rectRing(120, 80), holes: [] },
  { outer: [[0, 0], [150, 0], [150, 40], [50, 40], [50, 120], [0, 120]], holes: [] }, // L
  { outer: [[0, 0], [100, 0], [100, 60], [0, 60]], holes: [rectRing(20, 20).map((p) => [p[0] + 30, p[1] + 20])] },
];
const lookup = { part: (t) => types[t] };
const layout = { si: 0, placements: [
  { t: 0, x: 20, y: 20, angle: 0 },
  { t: 1, x: 240, y: 20, angle: 90 },       // rotated: occupies x 160..240 after rotate+translate (x in [-80,0]+240)
  { t: 2, x: 20, y: 150, angle: 0 },
  { t: 1, x: 400, y: 300, angle: 0, flip: true }, // mirrored: x in [-120,0]+400
  { t: 3, x: 300, y: 100, angle: 0 },
] };
const sheet = [rectRing(1000, 500)];
const parts = CutLines.placedGeometry(layout, lookup);
ok(parts.length === 5, 'placedGeometry count');
const bb = Geo.bboxOf(parts[3].rings);
ok(Math.abs(bb.minX - 280) < 1e-6 && Math.abs(bb.maxX - 400) < 1e-6, 'flipped part occupies x 280..400 (' + bb.minX + '..' + bb.maxX + ')');
const bbr = Geo.bboxOf(parts[1].rings);
ok(Math.abs(bbr.maxX - 240) < 1e-6, 'rotated part max x 240');

// geometry helpers
const segDist = (a, b, c, d) => { // min distance between segments ab and cd
  const cross = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  const ps = (p, s, e) => { const dx = e[0] - s[0], dy = e[1] - s[1], l = dx * dx + dy * dy; let t = l ? ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy) / l : 0; t = Math.max(0, Math.min(1, t)); return Math.hypot(p[0] - s[0] - t * dx, p[1] - s[1] - t * dy); };
  return Math.min(ps(a, c, d), ps(b, c, d), ps(c, a, b), ps(d, a, b));
};
function minDist(line, ps) {
  let m = Infinity;
  for (const p of ps) { const r = p.rings[0]; for (let i = 0; i < r.length; i++) for (let j = 1; j < line.length; j++) m = Math.min(m, segDist(r[i], r[(i + 1) % r.length], line[j - 1], line[j])); }
  return m;
}
const area = (rings) => rings.reduce((s, r) => s + Geo.area(r), 0);
const maxX = Math.max(...parts.map((p) => Geo.bboxOf(p.rings).maxX));

// straight remnant
const gap = 2;
const R = CutLines.remnant(sheet, parts, { axis: 'x', mode: 'straight', gap });
ok(R && Math.abs(R.cut[0][0] - (maxX + gap)) < 0.01, 'straight cut at maxX+gap = ' + (maxX + gap) + ' got ' + (R && R.cut[0][0]));
ok(R && Math.abs(Math.abs(R.area) - (1000 - maxX - gap) * 500) < 5, 'straight remnant area ' + (R && R.area));
ok(R && minDist(R.cut, parts) >= gap - 0.01, 'straight cut distance >= gap');

// stepped
const S = CutLines.remnant(sheet, parts, { axis: 'x', mode: 'stepped', gap, minStep: 20, maxSteps: 3 });
ok(S && S.area > R.area + 1000, 'stepped remnant bigger than straight (' + (S && S.area.toFixed(0)) + ' vs ' + R.area.toFixed(0) + ')');
ok(S && S.steps >= 1 && S.steps <= 3, 'stepped steps ' + (S && S.steps));
ok(S && minDist(S.cut, parts) >= gap - 0.01, 'stepped cut never closer than gap: ' + (S && minDist(S.cut, parts).toFixed(3)));
ok(S && Math.abs(Math.abs(area(S.remnant)) + Math.abs(area(S.used)) - 500000) < 1, 'remnant + used = sheet');
// remnant must not overlap any part (area of remnant minus parts = remnant)
const S1 = CutLines.remnant(sheet, parts, { axis: 'x', mode: 'stepped', gap, minStep: 20, maxSteps: 1 });
ok(S1 && S1.steps <= 1 && S1.area >= R.area - 1, 'maxSteps 1');
// y axis
const Y = CutLines.remnant(sheet, parts, { axis: 'y', mode: 'stepped', gap });
const maxY = Math.max(...parts.map((p) => Geo.bboxOf(p.rings).maxY));
ok(Y && minDist(Y.cut, parts) >= gap - 0.01 && Y.area >= (500 - maxY - gap) * 1000 - 1, 'y axis stepped');
ok(CutLines.remnant(sheet, parts, { axis: 'x', mode: 'straight', gap, minArea: 1e9 }) === null, 'minArea -> null');
// non-rectangular sheet (L-shaped) and sheet with a hole
const lsheet = [[[0, 0], [1000, 0], [1000, 250], [700, 250], [700, 500], [0, 500]]];
const LS = CutLines.remnant(lsheet, parts, { axis: 'x', mode: 'straight', gap });
ok(LS && LS.area < R.area && LS.area > 0 && Math.abs(Math.abs(area(LS.remnant)) - LS.area) < 1, 'L-shaped sheet remnant clipped: ' + (LS && LS.area.toFixed(0)));
const hsheet = [rectRing(1000, 500), [[800, 100], [800, 150], [850, 150], [850, 100]]];
const HS = CutLines.remnant(hsheet, parts, { axis: 'x', mode: 'straight', gap });
ok(HS && Math.abs(HS.area - (R.area - 2500)) < 1, 'sheet with hole: area ' + (HS && HS.area.toFixed(0)));

// skeleton
const g1 = 1;
const K = CutLines.skeleton(sheet, parts, { grid: 100, gap: g1 });
ok(K.length > 10, 'skeleton grid lines: ' + K.length);
let md = Infinity; for (const l of K) md = Math.min(md, minDist(l, parts));
ok(md >= g1 - 0.01, 'skeleton never within gap of a part: ' + md.toFixed(3));
ok(K.every((l) => l.every((p) => p[0] >= -1e-6 && p[0] <= 1000 + 1e-6 && p[1] >= -1e-6 && p[1] <= 500 + 1e-6)), 'skeleton inside sheet');
const Ka = CutLines.skeleton(sheet, parts, { grid: 120, angle: 30, gap: 3 });
md = Infinity; for (const l of Ka) md = Math.min(md, minDist(l, parts));
ok(Ka.length > 5 && md >= 3 - 0.01, 'angled grid ok, min dist ' + md.toFixed(3));

// maxPiece on a simple case: a single small part leaves a big free sheet
const one = [{ t: 0, rings: [rectRing(100, 100).map((p) => [p[0] + 450, p[1] + 200])] }];
const M = CutLines.skeleton(sheet, one, { maxPiece: 300, gap: 1 });
const vx = M.filter((l) => Math.abs(l[0][0] - l[l.length - 1][0]) < 1e-6).map((l) => l[0][0]);
const hy = M.filter((l) => Math.abs(l[0][1] - l[l.length - 1][1]) < 1e-6).map((l) => l[0][1]);
const xs = [0, ...new Set(vx.map((v) => Math.round(v)))].concat([1000]).sort((a, b) => a - b);
const okX = xs.every((v, i) => i === 0 || v - xs[i - 1] <= 300 + 1);
ok(M.length > 0 && okX, 'maxPiece: vertical cuts at x=' + [...new Set(vx.map((v) => Math.round(v)))].join(',') + '; horizontal at y=' + [...new Set(hy.map((v) => Math.round(v)))].join(','));
const ys = [0, ...new Set(hy.map((v) => Math.round(v)))].concat([500]).sort((a, b) => a - b);
ok(ys.every((v, i) => i === 0 || v - ys[i - 1] <= 300 + 1), 'maxPiece: horizontal strips <= 300');
md = Infinity; for (const l of M) md = Math.min(md, minDist(l, one));
ok(md >= 1 - 0.01, 'maxPiece cuts keep gap: ' + md.toFixed(3));
// extension hook
const X = CutLines.skeleton(sheet, one, { extraLines: () => [[[0, 450], [1000, 450]]] });
ok(X.length >= 1, 'extraLines hook clipped');

// thinnest sections: a 3 x 3 grid of 100 mm squares with 10 mm channels; every piece of waste must end up <= target
const grid9 = [];
for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) grid9.push({ t: 0, rings: [rectRing(100, 100).map((p) => [p[0] + 10 + i * 110, p[1] + 10 + j * 110])] });
const sheet9 = [rectRing(340, 340)];
const lineLen = (l) => l.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - l[i - 1][0], p[1] - l[i - 1][1]) : 0), 0);
for (const [tgt, gp] of [[150, 1], [120, 2]]) {
  const T = CutLines.skeleton(sheet9, grid9, { thin: true, thinTarget: tgt, gap: gp });
  md = Infinity; for (const l of T) md = Math.min(md, minDist(l, grid9));
  ok(T.length > 0 && md >= gp - 0.01, `thin (target ${tgt}, gap ${gp}): ${T.length} cuts, min dist to parts ${md.toFixed(3)}`);
  ok(T.every((l) => lineLen(l) <= 30 + 0.01), 'thin cuts shorter than thinMaxWidth: max ' + Math.max(...T.map(lineLen)).toFixed(2));
  const pcs = CutLines.skeletonPieces(sheet9, grid9, T, { gap: gp });
  const worst = Math.max(...pcs.map((p) => Math.max(p.w, p.h)));
  ok(pcs.length > 1 && worst <= tgt + 0.01, `thin pieces: ${pcs.length}, largest ${worst.toFixed(1)} <= ${tgt}`);
}
const Tm = CutLines.skeleton(sheet9, grid9, { thin: true, maxPiece: 130, gap: 1 });
const wm = Math.max(...CutLines.skeletonPieces(sheet9, grid9, Tm, { gap: 1 }).map((p) => Math.max(p.w, p.h)));
ok(wm <= 130 + 1, 'thin honours maxPiece: largest ' + wm.toFixed(1));
ok(CutLines.skeleton(sheet9, grid9, { thin: true, thinMaxWidth: 5, gap: 1 }).length === 0, 'necks wider than thinMaxWidth are ignored');
// mixed shapes (circles, L shapes, rotated/mirrored parts from the layout above)
const Tx = CutLines.skeleton(sheet, parts, { thin: true, thinMaxWidth: 40, gap: 1.5 });
md = Infinity; for (const l of Tx) md = Math.min(md, minDist(l, parts));
ok(md >= 1.5 - 0.01 && Tx.every((l) => lineLen(l) <= 40 + 0.01), `thin on mixed layout: ${Tx.length} cuts, min dist ${md.toFixed(3)}`);
// speed: 50 parts on a 3000 x 1500 sheet
const big = [];
const circ = (cx, cy, r) => Array.from({ length: 96 }, (_, i) => [cx + r * Math.cos(i * Math.PI / 48), cy + r * Math.sin(i * Math.PI / 48)]);
for (let i = 0; i < 10; i++) for (let j = 0; j < 5; j++) {
  const x = 10 + i * 290, y = 10 + j * 290, k = (i + j) % 3;
  big.push({ rings: [k === 0 ? rectRing(270 + (i % 4), 262 + (j % 3) * 4).map((p) => [p[0] + x + 3, p[1] + y + 2]) : k === 1 ? circ(x + 140, y + 140, 136)
    : [[x, y], [x + 280, y], [x + 280, y + 80], [x + 90, y + 80], [x + 90, y + 278], [x, y + 278]]] });
}
CutLines.skeleton([rectRing(3000, 1500)], big, { thin: true, gap: 1 });
const tb = Date.now();
const Tb = CutLines.skeleton([rectRing(3000, 1500)], big, { thin: true, gap: 1 });
const msB = Date.now() - tb;
md = Infinity; for (const l of Tb) md = Math.min(md, minDist(l, big));
ok(Tb.length > 50 && md >= 1 - 0.01 && msB < 1000, `thin on 50 parts: ${Tb.length} cuts in ${msB} ms, min dist ${md.toFixed(3)}`);

// preview
try {
  const out = require('path').join(require('os').tmpdir(), 'cutlines-preview.svg');
  const d = (r) => 'M' + r.map((p) => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join('L') + 'Z';
  const pl = (l) => 'M' + l.map((p) => p[0].toFixed(2) + ',' + p[1].toFixed(2)).join('L');
  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 1020 1030" width="1020" height="1030" style="background:#fff">`,
    `<path d="${sheet.map(d).join('')}" fill="none" stroke="#999"/>`,
    `<path d="${S.remnant.map(d).join('')}" fill="#cfe8cf" fill-rule="evenodd" stroke="none"/>`,
    ...parts.map((p) => `<path d="${p.rings.map(d).join('')}" fill="#bbb" fill-rule="evenodd" stroke="#000"/>`),
    `<path d="${K.map(pl).join('')}" fill="none" stroke="#06c" stroke-width="0.6"/>`,
    `<path d="${pl(S.cut)}" fill="none" stroke="#d00" stroke-width="2"/>`,
    `<path d="${pl(R.cut)}" fill="none" stroke="#f80" stroke-width="1" stroke-dasharray="6 4"/>`,
    // second sheet: maxPiece case
    `<g transform="translate(0 520)"><path d="${sheet.map(d).join('')}" fill="none" stroke="#999"/>`,
    `<path d="${one.map((p) => d(p.rings[0])).join('')}" fill="#bbb" stroke="#000"/>`,
    `<path d="${M.map(pl).join('')}" fill="none" stroke="#06c" stroke-width="1"/></g>`, '</svg>'];
  // thinnest-sections preview: the waste pieces coloured, cuts in red
  const T9 = CutLines.skeleton(sheet9, grid9, { thin: true, thinTarget: 150, gap: 1 });
  const P9 = CutLines.skeletonPieces(sheet9, grid9, T9, { gap: 1 });
  const s2 = (r) => r.map((p) => [p[0] * 2.5, p[1] * 2.5]);
  fs.writeFileSync(out.replace('cutlines-preview', 'cutlines-thin-preview'), [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -10 870 870" width="870" height="870" style="background:#fff">`,
    ...P9.map((p, i) => `<path d="${p.rings.map((r) => d(s2(r))).join('')}" fill="hsl(${(i * 137.5) % 360},70%,80%)" fill-rule="evenodd"/>`),
    ...grid9.map((p) => `<path d="${d(s2(p.rings[0]))}" fill="#bbb" stroke="#000"/>`),
    `<path d="${T9.map((l) => pl(s2(l))).join('')}" fill="none" stroke="#d00" stroke-width="2"/>`, '</svg>'].join('\n') + '\n');
  fs.writeFileSync(out, svg.join('\n') + '\n');
  console.log('preview written');
} catch (e) { console.log('preview skipped: ' + e.message); }

console.log(fails ? fails + ' FAILED' : 'all passed');
process.exit(fails ? 1 : 0);
