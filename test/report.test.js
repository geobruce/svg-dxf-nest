'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Report = require('../js/report.js');

const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]];
const parts = [
  { name: 'Bracket <&"> \'x\'', file: '<script>alert(1)</script>.dxf', outer: rect(40, 20), holes: [[[10, 5], [15, 5], [15, 10], [10, 10]]], extras: [{ pts: [[0, 0], [40, 20]], closed: false }], w: 40, h: 20, area: 750, qty: 3, color: '#ffb703' },
  { name: 'Plate', file: 'plate.svg', outer: rect(30, 30), holes: [], extras: [], w: 30, h: 30, area: 900, qty: 1, color: '#8ecae6' },
  { name: 'Too big', file: 'big.dxf', outer: rect(900, 900), holes: [], extras: [], w: 900, h: 900, area: 810000, qty: 1, color: '#f00' },
];
const sheets = [
  { name: 'Sheet A', rings: [rect(200, 100)], w: 200, h: 100, area: 20000 },
  { name: 'Sheet B', rings: [rect(200, 100)], w: 200, h: 100, area: 20000 },
];
const lookup = { part: (t) => parts[t], sheet: (si) => sheets[si] };
const layout = {
  sheets: [
    { si: 0, bbMM: { w: 200, h: 100 }, keepouts: [[[150, 10], [170, 10], [170, 30], [150, 30]]], placements: [
      { id: 0, t: 0, angle: 0, x: 5, y: 5 },
      { id: 1, t: 0, angle: 90, x: 80, y: 5, flip: true },
      { id: 2, t: 1, angle: 0, x: 100, y: 50 },
    ] },
    { si: 1, bbMM: { w: 200, h: 100 }, placements: [{ id: 3, t: 0, angle: 0, x: 10, y: 10 }] },
  ],
  unplaced: [4],
  unplacedItems: [{ id: 4, t: 2, r: 0 }],
};

const html = Report.toHTML(layout, lookup, {
  title: 'Job <1> & "co"', settings: { Spacing: '2 mm', Note: '<b>x</b>' },
  overlays: [{ sheetIndex: 0, kind: 'remnant', polylines: [[[120, 0], [120, 100]]] }, { sheetIndex: 1, kind: 'skeleton', polylines: [[[0, 50], [200, 50]]] }],
});

assert(html.startsWith('<!DOCTYPE html>'));
assert(html.includes('translate(80 5) rotate(90) scale(-1 1)'), 'flip transform');
assert(html.includes('translate(5 5) rotate(0)"'), 'plain transform has no scale');
assert.strictEqual((html.match(/scale\(-1 1\)/g) || []).length, 1);
assert.strictEqual((html.match(/<svg class="sheet"/g) || []).length, 2);
assert(html.includes('Print / save as PDF'));
assert(html.includes('@media print'));
assert(html.includes('class="keep"'));
assert(html.includes('ov-line') && html.includes('ov-skel'));
assert(html.includes('Bracket &lt;&amp;&quot;&gt;'), 'escaped name');
assert(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;.dxf'), 'escaped file');
assert(html.includes('Job &lt;1&gt; &amp; &quot;co&quot;'));
assert(html.includes('Not placed (1)') && html.includes('Too big'));
assert(html.includes('4 / 5'), 'placed/total');
assert(html.includes('id="pt0"') && html.includes('id="pt1"') && !html.includes('id="pt2"'));
assert(html.includes('fill-rule="evenodd"'));
// only the report's own two script elements, no injected ones
assert.strictEqual((html.match(/<script/g) || []).length, 2);
assert.strictEqual((html.match(/<\/script>/g) || []).length, 2);
// embedded JSON parses and carries the raw names
const json = JSON.parse(/<script type="application\/json" id="rdata">([\s\S]*?)<\/script>/.exec(html)[1]);
assert.strictEqual(json.pl['0_1'].fl, true);
assert.strictEqual(json.pl['0_1'].k, 2);
assert.strictEqual(json.pl['0_1'].cn, 3);
assert.strictEqual(json.pl['0_0'].n, parts[0].name);
// balanced svg/table tags
for (const tag of ['svg', 'table', 'section', 'tr', 'td']) {
  assert.strictEqual((html.match(new RegExp('<' + tag + '[ >]', 'g')) || []).length, (html.match(new RegExp('</' + tag + '>', 'g')) || []).length, tag);
}

// single sheet, inches
const one = Report.toHTML(layout, lookup, { sheetIndex: 1, units: 'in' });
assert.strictEqual((one.match(/<svg class="sheet"/g) || []).length, 1);
assert(one.includes('Sheet B') && !one.includes('Sheet A'));
assert(one.includes('7.874 \u00D7 3.937 in'), 'inch size');
assert(one.includes('Nesting report'));

const out = require('path').join(require('os').tmpdir(), 'report-sample.html');
try { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, html); } catch (e) { console.log('sample not written:', e.message); }
console.log('report tests passed (' + html.length + ' bytes)');
