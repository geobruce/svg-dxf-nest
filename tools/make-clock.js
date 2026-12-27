#!/usr/bin/env node
/* Makes examples/wooden-clock.svg from the three cut files of "Hours", a weight-driven wall clock with a Graham escapement:
 *   https://kerfscript.mylasertools.com/models/hours/ (Copyright (c) 2026 MyLaserTools, AGPL-3.0-only)
 * The three sheets are put below each other in one drawing, on the layers cut, engrave and score; points that lie within 0.01 mm of
 * a straight line are left out. Nothing else is changed (the outlines already allow for a kerf of 0.15 mm).
 *   node tools/make-clock.js <folder with hours-sheet-1.svg .. hours-sheet-3.svg> */
'use strict';
const fs = require('fs'), path = require('path');
const dir = process.argv[2]; if (!dir) { console.error('give the folder with the three cut files'); process.exit(1); }
const INK = { cut: '#ff0000', engrave: '#000000', score: '#0000ff' }, layers = new Map(), TOL = 0.01, n = (v) => String(+v.toFixed(3));
function thin(p) { // Douglas-Peucker on an open run
  if (p.length < 3) return p;
  const [a, b] = [p[0], p[p.length - 1]], x = b[0] - a[0], y = b[1] - a[1], l = x * x + y * y; let far = 0, k = -1;
  for (let i = 1; i < p.length - 1; i++) { const t = l ? Math.max(0, Math.min(1, ((p[i][0] - a[0]) * x + (p[i][1] - a[1]) * y) / l)) : 0, d = Math.hypot(p[i][0] - a[0] - t * x, p[i][1] - a[1] - t * y); if (d > far) { far = d; k = i; } }
  return far <= TOL ? [a, b] : thin(p.slice(0, k + 1)).slice(0, -1).concat(thin(p.slice(k)));
}
let top = 0, wide = 0;
for (const i of [1, 2, 3]) {
  const text = fs.readFileSync(path.join(dir, `hours-sheet-${i}.svg`), 'utf8'), [, w, h] = text.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/).map(Number);
  for (const g of text.matchAll(/<g id="(\w+)"[^>]*>([\s\S]*?)<\/g>/g)) for (const e of g[2].matchAll(/<path data-part="([^"]*)" d="([^"]*)"/g)) {
    if (/[^MLZ\d.\s-]/.test(e[2])) throw new Error('only straight lines expected: ' + e[1]);
    let d = '';
    for (const run of e[2].match(/M[^M]*/g)) {
      const p = run.replace(/[MZ]/g, '').split('L').map((q) => q.trim().split(/\s+/).map(Number)), closed = run.includes('Z'), m = p.length >> 1;
      const q = closed ? thin(p.slice(0, m + 1)).slice(0, -1).concat(thin(p.slice(m).concat([p[0]])).slice(0, -1)) : thin(p);
      d += 'M' + q.map((v) => n(v[0]) + ' ' + n(v[1] + top)).join('L') + (closed ? 'Z' : '');
    }
    if (!layers.has(g[1])) layers.set(g[1], []);
    layers.get(g[1]).push(`<path data-part="${e[1]}" d="${d}"/>`);
  }
  top += h + 10; wide = Math.max(wide, w);
}
const H = n(top - 10), out = ['cut', 'score', 'engrave'].filter((l) => layers.has(l)).map((l) => `<g id="${l}" inkscape:groupmode="layer" inkscape:label="${l}" stroke="${INK[l]}">\n${layers.get(l).join('\n')}\n</g>`);
fs.writeFileSync(path.join(__dirname, '../examples/wooden-clock.svg'), `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${n(wide)}mm" height="${H}mm" viewBox="0 0 ${n(wide)} ${H}">
<!-- "Hours", a weight-driven wooden wall clock. Copyright (c) 2026 MyLaserTools, licence AGPL-3.0-only.
     Source: https://kerfscript.mylasertools.com/models/hours/ (three cut files put together by tools/make-clock.js) -->
<g fill="none" stroke-width="0.1">\n${out.join('\n')}\n</g>\n</svg>\n`);
