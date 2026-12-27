/* Colours and Inkscape layers of an SVG file are layers, as in a DXF; the export keeps the colours. */
'use strict';
const assert = require('assert');
global.Geo = require('../js/geometry.js'); global.Curves = require('../js/curves.js'); global.DOMParser = require('./fixtures/mini-dom.js').DOMParser;
const parse = require('../js/import-svg.js'), Shapes = require('../js/shapes.js'); require('../js/export.js');
const read = (body, attrs) => parse(`<svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="100mm" viewBox="0 0 200 100" ${attrs || ''}>${body}</svg>`, { tolerance: 0.05 }).contours, layers = (c) => c.map((x) => x.layer);
const R = (x, more) => `<rect x="${x}" y="0" width="10" height="10" ${more || ''}/>`;
assert.deepStrictEqual(layers(read(R(0, 'stroke="red"') + R(20, 'stroke="#f00"') + R(40, 'style="stroke:rgb(255, 0, 0)"'))), [undefined, undefined, undefined], 'one colour: no layers');
assert.deepStrictEqual(layers(read(R(0, 'stroke="red"') + `<g stroke="#00F">${R(20)}<g style="fill:none">${R(40)}</g>${R(60, 'stroke="none" fill="lime"')}</g>`)), ['#ff0000', '#0000ff', '#0000ff', '#00ff00'], 'from the groups around it');
assert.deepStrictEqual(layers(read('<style>.st0,.st1{fill:none;stroke:#FF0000;} .st1{stroke:#00FF00}</style>' + R(0, 'class="st0"') + R(20, 'class="st1"') + R(40, 'class="st1" style="stroke:blue"'))), ['#ff0000', '#00ff00', '#0000ff'], 'classes');
assert.deepStrictEqual(layers(read(`<g inkscape:groupmode="layer" inkscape:label="Cut">${R(0)}</g><g inkscape:groupmode="layer" inkscape:label="Engrave">${R(20)}</g>`, 'xmlns:inkscape="x"')), ['Cut', 'Engrave']);
assert.deepStrictEqual(layers(read(Array.from({ length: 12 }, (_, i) => R(i * 12, `stroke="#0000${(i + 16).toString(16)}"`)).join(''))), Array(12).fill(undefined), 'a picture with many colours');
{ // green is engraving: the frame in the part is no hole and no part, and both exports keep it
  const c = read(`<rect x="0" y="0" width="80" height="60" stroke="#ff0000"/><rect x="20" y="20" width="30" height="20" stroke="#00ff00"/><path d="M5,5L15,5" stroke="#00ff00"/>`), role = { '#00ff00': 'info' };
  const p = Shapes.buildParts(c, { roles: role, joinTolerance: 0.05 }).parts;
  assert.strictEqual(p.length, 1); assert.strictEqual(p[0].holes.length, 0); assert.strictEqual(p[0].extras.length, 2);
  const L = { sheets: [{ si: 0, placements: [{ id: 0, t: 0, x: 5, y: 5, angle: 0, flip: false }] }], unplaced: [] }, look = { part: () => Object.assign({ name: 'a' }, p[0]), sheet: () => ({ w: 200, h: 100, rings: [[[0, 0], [200, 0], [200, 100], [0, 100]]] }) };
  const svg = Exporter.toSVG(L, look, { gap: 20, labels: false }), dxf = Exporter.toDXF(L, look, { gap: 20, labels: false });
  assert.strictEqual((svg.match(/stroke="#ff0000"/g) || []).length, 1); assert.strictEqual((svg.match(/stroke="#00ff00"/g) || []).length, 2);
  assert.ok(/\n2\r?\n#00ff00\r?\n70\r?\n0\r?\n62\r?\n3\r?\n/.test(dxf), 'a green layer');
  // read again: the same layers
  assert.deepStrictEqual([...new Set(layers(parse(svg, { tolerance: 0.05 }).contours))].sort(), ['#00ff00', '#999999', '#ff0000']);
}
console.log('svg-colors: ok');
