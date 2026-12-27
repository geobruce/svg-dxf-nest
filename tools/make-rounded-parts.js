#!/usr/bin/env node
/* Draws examples/meccano-rounded.svg: flat Meccano parts with rounded ends and corners.
 * From Frank Hornby's patent of 1913 (US 1,079,245, expired): strips with round ends and the angle bracket with a slot (figures 5
 * and 9, the bracket drawn flat) and the sector plate with curved ends (figure 2, without its flanges, measured in the figure).
 * The other parts are not in a patent: name and overall size come from collectors' parts lists; their hole patterns, the radius of
 * the curved strips and the small roundings are our own drawing on the half-inch grid, not exact copies.
 * Every part once; the numbers are in EXAMPLES in js/app.js.
 *   node tools/make-rounded-parts.js */
'use strict';
const fs = require('fs'), path = require('path');
const P = 12.7, R = P / 2, H = 4.1 / 2, f = (v) => +v.toFixed(3), pt = (x, y) => `${f(x)},${f(y)}`;
const hole = (x, y) => `<circle cx="${f(x)}" cy="${f(y)}" r="${H}"/>`;
const slot = (x, y, l) => `<path d="M${pt(x - l, y - H)}H${f(x + l)}A${H},${H} 0 0 1 ${pt(x + l, y + H)}H${f(x - l)}A${H},${H} 0 0 1 ${pt(x - l, y - H)}Z"/>`;
const grid = (l) => l.map(([x, y]) => [x * P, y * P]);

// A plate round the given corner holes (convex, clockwise on screen): everything within half a pitch of them
function plate(corners, holes, extra) {
  const c = grid(corners), n = c.length; let d = '';
  for (let i = 0; i < n; i++) {
    const p = c[(i + n - 1) % n], q = c[i], r = c[(i + 1) % n];
    const off = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[1] - a[1]) / l * R, -(b[0] - a[0]) / l * R]; };
    const u = off(p, q), v = off(q, r);
    d += `${i ? 'L' : 'M'}${pt(q[0] + u[0], q[1] + u[1])}A${R},${R} 0 0 1 ${pt(q[0] + v[0], q[1] + v[1])}`;
  }
  const xs = c.map((q) => q[0]), ys = c.map((q) => q[1]);
  return { d: d + 'Z', in: grid(holes).map((h) => hole(...h)).join('') + (extra || ''),
    box: [Math.min(...xs) - R, Math.min(...ys) - R, Math.max(...xs) + R, Math.max(...ys) + R] };
}
const strip = (n) => plate([[0, 0], [n - 1, 0]], Array.from({ length: n }, (_, i) => [i, 0]));
function curved(n, rad) { // holes one pitch apart along the middle line
  const a = P / rad, t = (n - 1) * a / 2, at = (r, w) => [r * Math.sin(w), -r * Math.cos(w)], o = rad + R, i = rad - R;
  return { d: `M${pt(...at(o, -t))}A${f(o)},${f(o)} 0 0 1 ${pt(...at(o, t))}A${R},${R} 0 0 1 ${pt(...at(i, t))}A${f(i)},${f(i)} 0 0 0 ${pt(...at(i, -t))}A${R},${R} 0 0 1 ${pt(...at(o, -t))}Z`,
    in: Array.from({ length: n }, (_, k) => hole(...at(rad, -t + k * a))).join(''), box: [-o * Math.sin(t) - R, -o, o * Math.sin(t) + R, -i * Math.cos(t) + R] };
}
function round(d, holes, inner) { // a disc or ring of diameter d
  const r = d / 2, c = (q) => `M${pt(q, 0)}A${f(q)},${f(q)} 0 1 1 ${pt(-q, 0)}A${f(q)},${f(q)} 0 1 1 ${pt(q, 0)}Z`;
  return { d: c(r), in: (inner ? `<path d="${c(inner / 2)}"/>` : '') + holes.map((h) => hole(...h)).join(''), box: [-r, -r, r, r] };
}
const around = (n, r) => Array.from({ length: n }, (_, k) => [r * Math.cos(2 * Math.PI * k / n), r * Math.sin(2 * Math.PI * k / n)]);
const sector = () => { // figure 2: 5 holes at the wide end, 3 at the narrow end, 8 along the middle
  const w = 35.2, v = 15.5, h = 101, up = (s, a) => f((a * a + s * s) / (2 * s)), hs = [];
  for (let i = -2; i <= 2; i++) hs.push([i * P, 6.5 + i * i * 0.3]);
  for (let i = 1; i < 7; i++) hs.push([0, 6.5 + i * P]);
  for (let i = -1; i <= 1; i++) hs.push([i * P, 6.5 + 7 * P]);
  return { d: `M${pt(-w, 4)}A${up(4, w)},${up(4, w)} 0 0 1 ${pt(w, 4)}L${pt(v, h)}A${up(2, v)},${up(2, v)} 0 0 0 ${pt(-v, h)}Z`, in: hs.map((q) => hole(...q)).join(''), box: [-w, 0, w, h] };
};
const crank = () => { // two arms of 2 holes past the corner, the inside corner rounded
  const a = 2 * P, r = 4;
  return { d: `M${pt(0, -R)}H${f(a)}A${R},${R} 0 0 1 ${pt(a, R)}H${f(R + r)}A${r},${r} 0 0 0 ${pt(R, R + r)}V${f(a)}A${R},${R} 0 0 1 ${pt(-R, a)}V0A${R},${R} 0 0 1 ${pt(0, -R)}Z`,
    in: grid([[0, 0], [1, 0], [2, 0], [0, 1], [0, 2]]).map((q) => hole(...q)).join(''), box: [-R, -R, a + R, a + R] };
};
const half = () => { const r = 2.5 * P, k = 3; // semicircular plate, 2½ inch, with rounded tips
  const y = -k, x = Math.sqrt((r - k) ** 2 - k * k), q = r / (r - k);
  return { d: `M${pt(-x * q, y * q)}A${f(r)},${f(r)} 0 0 1 ${pt(x * q, y * q)}A${k},${k} 0 0 1 ${pt(x, 0)}H${f(-x)}A${k},${k} 0 0 1 ${pt(-x * q, y * q)}Z`,
    in: [[-2, -0.5], [-1, -0.5], [0, -0.5], [1, -0.5], [2, -0.5], [-1, -1.5], [0, -1.5], [1, -1.5]].map(([a, b]) => hole(a * P * 0.95, b * P)).join(''), box: [-r, -r, r, 0] }; };
const s3 = Math.sqrt(3) / 2, tri = (n) => { const l = []; for (let j = 0; j < n; j++) for (let i = 0; i < n - j; i++) l.push([i + j / 2, -j * s3]); return plate([[0, 0], [(n - 1) / 2, -(n - 1) * s3], [n - 1, 0]], l); };
const right = (n) => { const l = []; for (let j = 0; j < n; j++) for (let i = 0; i < n - j; i++) l.push([i, -j]); return plate([[0, 0], [0, 1 - n], [n - 1, 0]], l); };

const PARTS = [
  round(190.5, around(24, 88.9), 165.1), sector(), strip(11), strip(7), strip(5), curved(11, 254), curved(5, 60.3), tri(5), half(), right(3),
  plate([[0, 0], [0.75, -1.5], [1.25, -1.5], [2, 0]], [[0, 0], [1, 0], [2, 0], [1, -1.4]]), crank(),
  round(35, [[0, 0], ...around(8, P)]), tri(2), right(2), plate([[0, 0], [1, 0]], [[0, 0]], slot(P, 0, 1.6)),
];
let x = 5, y = 5, row = 0; const W = 420, out = [];
for (const p of PARTS) {
  const w = p.box[2] - p.box[0], h = p.box[3] - p.box[1];
  if (x + w > W - 5) { x = 5; y += row + 5; row = 0; }
  out.push(`<g transform="translate(${pt(x - p.box[0], y - p.box[1])})"><path d="${p.d}"/>${p.in}</g>`);
  x += w + 5; row = Math.max(row, h);
}
const Hh = Math.ceil(y + row + 5);
fs.writeFileSync(path.join(__dirname, '../examples/meccano-rounded.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${Hh}mm" viewBox="0 0 ${W} ${Hh}">\n<!-- Meccano-style parts with rounded ends, half-inch grid. Generated by tools/make-rounded-parts.js -->\n<g fill="none" stroke="#000" stroke-width="0.1">\n${out.join('\n')}\n</g>\n</svg>\n`);
