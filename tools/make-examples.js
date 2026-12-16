// Generates examples/demo-parts.svg and examples/demo-bracket.dxf
const fs = require('fs');
const path = require('path');
const out = [];
const f = (v) => +v.toFixed(3);
const poly = (pts) => 'M' + pts.map((p) => f(p[0]) + ',' + f(p[1])).join('L') + 'Z';
const circle = (cx, cy, r, n = 64) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
function gear(cx, cy, r, teeth, depth) {
  const p = [];
  for (let i = 0; i < teeth * 4; i++) {
    const a = (2 * Math.PI * i) / (teeth * 4);
    const rr = i % 4 < 2 ? r : r - depth;
    p.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
  }
  return p;
}
function star(cx, cy, r1, r2, n) { const p = []; for (let i = 0; i < 2 * n; i++) { const r = i % 2 ? r2 : r1, a = (Math.PI * i) / n - Math.PI / 2; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return p; }
let x = 10;
// 1. plate with 4 holes and a slot
out.push(`<path d="M${x},10h120v80h-120z M${x + 10},20 m-4,0 a4,4 0 1,0 8,0 a4,4 0 1,0 -8,0 M${x + 110},20 m-4,0 a4,4 0 1,0 8,0 a4,4 0 1,0 -8,0 M${x + 10},80 m-4,0 a4,4 0 1,0 8,0 a4,4 0 1,0 -8,0 M${x + 110},80 m-4,0 a4,4 0 1,0 8,0 a4,4 0 1,0 -8,0 M${x + 35},45 h50 a5,5 0 0 1 0,10 h-50 a5,5 0 0 1 0,-10z" fill="#ddd" stroke="#000"/>`);
x += 140;
// 2. L bracket with rounded corner
out.push(`<path d="M${x},10 h70 v25 h-40 q-5,0 -5,5 v55 h-25 z" fill="#ddd" stroke="#000"/>`);
x += 90;
// 3. gear with bore
out.push(`<path d="${poly(gear(x + 45, 55, 45, 18, 6))} ${poly(circle(x + 45, 55, 12).reverse())}" fill="#ddd" stroke="#000"/>`);
x += 105;
// 4. ring (big hole) - small parts can go inside
out.push(`<circle cx="${x + 60}" cy="70" r="60" fill="none" stroke="#000"/><circle cx="${x + 60}" cy="70" r="42" fill="none" stroke="#000"/>`);
x += 130;
// 5. star
out.push(`<path d="${poly(star(x + 35, 45, 35, 15, 5))}" fill="#ddd" stroke="#000"/>`);
x += 80;
// 6. tag with engraving lines (open paths inside belong to the part)
out.push(`<g transform="translate(${x},10)"><rect x="0" y="0" width="60" height="30" rx="6" fill="#ddd" stroke="#000"/><circle cx="8" cy="15" r="3" fill="none" stroke="#000"/><path d="M18,10 h34 M18,15 h28 M18,20 h32" fill="none" stroke="#000"/></g>`);
x += 70;
// 7. small washers
out.push(`<g transform="translate(${x},10)"><circle cx="12" cy="12" r="12" fill="#ddd" stroke="#000"/><circle cx="12" cy="12" r="5" fill="#fff" stroke="#000"/></g>`);
const w = x + 40;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="140mm" viewBox="0 0 ${w} 140">\n${out.join('\n')}\n</svg>\n`;
fs.writeFileSync(path.join(__dirname, '../examples/demo-parts.svg'), svg);

// DXF made of separate LINE and ARC entities (tests contour joining) + a circle hole
const L = [];
const w2 = (c, v) => L.push(String(c), String(v));
w2(0, 'SECTION'); w2(2, 'HEADER'); w2(9, '$INSUNITS'); w2(70, 4); w2(0, 'ENDSEC');
w2(0, 'SECTION'); w2(2, 'ENTITIES');
const line = (a, b) => { w2(0, 'LINE'); w2(8, '0'); w2(10, a[0]); w2(20, a[1]); w2(11, b[0]); w2(21, b[1]); };
const arc = (c, r, a0, a1) => { w2(0, 'ARC'); w2(8, '0'); w2(10, c[0]); w2(20, c[1]); w2(40, r); w2(50, a0); w2(51, a1); };
// bracket outline 0..80 x 0..50 with a rounded top-right corner r=10
line([0, 0], [80, 0]); line([80, 0], [80, 40]); arc([70, 40], 10, 0, 90); line([70, 50], [0, 50]); line([0, 50], [0, 0]);
w2(0, 'CIRCLE'); w2(8, '0'); w2(10, 20); w2(20, 25); w2(40, 8);
// second part: LWPOLYLINE with bulge (D-shape)
w2(0, 'LWPOLYLINE'); w2(8, '0'); w2(90, 2); w2(70, 1); w2(10, 100); w2(20, 0); w2(42, 1); w2(10, 100); w2(20, 40); w2(42, 0);
w2(0, 'ENDSEC'); w2(0, 'EOF');
fs.writeFileSync(path.join(__dirname, '../examples/demo-bracket.dxf'), L.join('\n') + '\n');
console.log('written');
