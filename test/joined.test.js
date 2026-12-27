/* Shapes that stay together as one part (js/joined.js): groups from a drawing, joining and taking apart, the outline for nesting. */
'use strict';
const assert = require('assert');
const Geo = global.Geo = require('../js/geometry.js'); global.Curves = require('../js/curves.js'); global.DOMParser = require('./fixtures/mini-dom.js').DOMParser;
const Joined = require('../js/joined.js'), svg = require('../js/import-svg.js'), dxf = require('../js/import-dxf.js'), Shapes = require('../js/shapes.js'); require('../js/export.js');
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= (e || 1e-6), `${m || ''} ${a} is not ${b}`);
const read = (body) => svg(`<svg xmlns="http://www.w3.org/2000/svg" width="300mm" height="100mm" viewBox="0 0 300 100">${body}</svg>`, { tolerance: 0.05 }).contours;
const R = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w || 10}" height="${h || 10}"/>`;
const build = (c, together, more) => Shapes.buildParts(c, Object.assign({ joinTolerance: 0.05, together }, more));

{ // groups in an SVG: the group around everything does not count
  const word = `<g>${R(0, 0, 20, 20)}${R(5, 5, 5, 5)}${R(30, 0)}<g>${R(50, 0)}</g></g>`, c = read(`<g>${word}${R(100, 0)}<g>${R(120, 0)}</g></g>`);
  assert.ok(c.every((x) => !('path' in x)));
  let r = build(c); assert.strictEqual(r.parts.length, 5); assert.strictEqual(r.nested.groups, 1);
  r = build(c, 'groups'); assert.strictEqual(r.parts.length, 3); assert.strictEqual(r.nested.groups, 1);
  const p = r.parts[0]; assert.strictEqual(p.join.length, 3); near(p.w, 60); near(p.h, 20); near(p.area, 400 - 25 + 100 + 100); assert.strictEqual(p.holes.length, 1); assert.strictEqual(Joined.rings(p).length, 4);
  r = build(c, 'all'); assert.strictEqual(r.parts.length, 1); assert.strictEqual(r.parts[0].join.length, 5); near(r.parts[0].w, 130);
  assert.strictEqual(build(read(R(0, 0) + R(20, 0))).nested.groups, 0, 'no groups in the drawing');
}
{ // two copies of one group are one part, twice; the letters of a path stay together
  const g = (x) => `<g>${R(x, 0, 20, 8)}${R(x, 12, 6, 6)}</g>`;
  const m = Shapes.mergeIdentical(build(read(g(0) + g(50) + g(100)), 'groups').parts); assert.strictEqual(m.length, 1); assert.strictEqual(m[0].qty, 3); near(m[0].drawn[2][0], 100);
  assert.strictEqual(build(read('<path d="M0,0h10v10h-10zM20,0h10v10h-10z"/>' + R(60, 0)), 'groups').parts.length, 2);
}
{ // blocks of a DXF
  const e = (l) => l.map(([k, v]) => `${k}\n${v}`).join('\n'), box = (x, y, s) => e([[0, 'LWPOLYLINE'], [8, 'CUT'], [90, 4], [70, 1], [10, x], [20, y], [10, x + s], [20, y], [10, x + s], [20, y + s], [10, x], [20, y + s]]);
  const ins = (x, a) => e([[0, 'INSERT'], [8, '0'], [2, 'B'], [10, x], [20, 0], [50, a]]);
  const r = dxf([e([[0, 'SECTION'], [2, 'BLOCKS'], [0, 'BLOCK'], [2, 'B'], [10, 0], [20, 0]]), box(0, 0, 10), box(15, 0, 5), e([[0, 'ENDBLK'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']]), ins(0, 0), ins(100, 180), box(200, 0, 7), e([[0, 'ENDSEC'], [0, 'EOF']])].join('\n'), {});
  const m = Shapes.mergeIdentical(build(r.contours, 'groups').parts); assert.deepStrictEqual(m.map((p) => p.qty), [2, 1]); assert.deepStrictEqual(m[0].layers.extras, ['CUT']);
}
const inside = (p, o) => Joined.points(p).every((q) => o.some((r) => { let d = Infinity; r.forEach((a, i) => { d = Math.min(d, Geo.segDist2(q, a, r[(i + 1) % r.length])); }); return d < 1e-4; }) || Geo.pointInPolygon(q, o[0]));
{ // the outline for nesting: one piece, all shapes in it, hardly more material; drawing and export have no bridges
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < 60; n++) {
    let s = ''; const k = 2 + Math.floor(rnd() * 7);
    for (let i = 0; i < k; i++) s += rnd() < 0.5 ? R(i * 30 + rnd() * 8, rnd() * 60, 5 + rnd() * 15, 5 + rnd() * 15) : `<circle cx="${i * 30 + 10}" cy="${20 + rnd() * 50}" r="${3 + rnd() * 7}"/>`;
    const p = build(read(s), 'all').parts[0], o = Shapes.cutOutline(p); assert.strictEqual(p.join.length, k); assert.strictEqual(o.length, 1); assert.ok(inside(p, o)); assert.strictEqual(Shapes.cutOutline(p), o, 'kept');
    const a = Math.abs(Geo.area(o[0])); assert.ok(a > p.area - 0.1 && a < p.area + k * 100 * 0.5, `${a} ${p.area}`);
    const b = Geo.bbox(o[0]); near(b.maxX - b.minX, p.w, 0.5); near(b.maxY - b.minY, p.h, 0.5);
  }
  // a shape in the hole of another is tied to its edge; shapes that touch or overlap; a pocket over the edge counts
  let p = build(read(R(0, 0, 60, 60) + R(10, 10, 40, 40) + R(25, 25)), 'all').parts[0], o = Shapes.cutOutline(p); assert.strictEqual(p.join.length, 2); assert.strictEqual(o.length, 2); near(Math.abs(Geo.area(o[1])), 1500, 10);
  o = Shapes.cutOutline(build(read(R(0, 0) + R(10, 10) + R(18, 12)), 'all').parts[0]); assert.strictEqual(o.length, 1);
}
{ // together by hand from placed copies (one turned), and taken apart again: the same shapes in the same places
  const c = read(R(0, 0, 30, 10) + `<circle cx="5" cy="5" r="2"/>` + '<path d="M12,3L25,3"/>' + R(50, 0, 10, 30) + '<circle cx="55" cy="25" r="2"/><path d="M53,18L53,5"/>' + `<circle cx="80" cy="10" r="6"/>`), m = Shapes.mergeIdentical(build(c).parts);
  const p = Joined.make(m.flatMap((q) => q.drawn.map((at) => ({ p: q, at })))); assert.strictEqual(p.join.length, 3); near(p.w, 86); near(p.h, 30); assert.ok(p.curves); near(p.origin[0], 0);
  const boxes = (l) => l.map((q) => [q.origin[0], q.origin[1], q.w, q.h, q.holes.length, q.extras.length].map((v) => Math.round(v * 10) / 10).join()).sort();
  assert.deepStrictEqual(boxes(Joined.split(p)), boxes(build(c).parts));
  assert.ok(Joined.covers(p, 20, 5)); assert.ok(!Joined.covers(p, 5, 5)); assert.ok(!Joined.covers(p, 40, 5));
  const look = { part: () => Object.assign({ name: 'a' }, p), sheet: () => ({ w: 200, h: 100, rings: [[[0, 0], [200, 0], [200, 100], [0, 100]]] }) }, L = { sheets: [{ si: 0, placements: [{ id: 0, t: 0, x: 60, y: 5, angle: 90, flip: false }] }], unplaced: [] };
  const again = build(svg(Exporter.toSVG(L, look, { gap: 20, labels: false }), { tolerance: 0.05 }).contours, null, { outerAsSheet: true }).parts;
  assert.strictEqual(again.length, 3); near(again.reduce((s, q) => s + q.area, 0), p.area, 0.5, 'area');
}
console.log('joined: ok');
