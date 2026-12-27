/* Sheets made more than once (js/series.js): folding, large series, production list, export and report. */
'use strict';
const S = require('../js/series.js');
globalThis.Series = S; globalThis.Geo = globalThis.Geo || {};
let bad = 0; const ok = (c, n) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) bad++; };
const sq = [[0, 0], [100, 0], [100, 50], [0, 50]];
const P = (id, x, y) => ({ id, t: 0, angle: 0, flip: false, x, y, xi: x * 1000, yi: y * 1000 });
const sheet = (k, n) => ({ si: 0, placements: Array.from({ length: n }, (_, i) => P(k * 10 + i, 10 + 110 * (i % 3), 10 + 60 * Math.floor(i / 3))), bbMM: { minX: 10, minY: 10, maxX: 330, maxY: 120 } });
const a = sheet(0, 6), b = sheet(1, 6), c = sheet(2, 6), d = sheet(3, 2);
b.placements.reverse(); // (the order of the parts does not matter)
const L = { sheets: [a, d, b, c], unplaced: [] }, F = S.fold(L);
ok(F.layout.sheets.map((s) => s.times).join() === '3,1' && F.first.join() === '0,1' && F.no.join() === '1,2,1,1', 'the same sheets once, with a count');
ok(S.count(L) === 4 && S.count(F.layout) === 4 && S.no(L, 3) === 1, 'the number of sheets stays the same');
const c2 = sheet(2, 6); c2.placements[0] = P(20, 12, 10);
ok(S.fold({ sheets: [a, c2], unplaced: [] }).layout.sheets.length === 2, 'a part 2 mm further is another sheet');
ok(!S.plan(300, 23) && S.plan(10000, 23).copies === 47 && !S.plan(1000, 390), 'a series from 500 pieces, when it saves work');
const job = { types: [{ rings: [sq], area: 5000 }], cfg: { placement: 'gravity' }, series: { N: 10000, t: 0, si: 0, avail: Infinity } };
const f = S.full({ sheets: [d, a, b], unplaced: [], fitness: 1 }, job), pieces = f.sheets.reduce((n, s) => n + s.times * s.placements.length, 0);
ok(f.sheets.length === 2 && f.sheets[0].times === 1666 && f.sheets[1].times === 1 && f.sheets[1].placements.length === 4 && pieces === 10000, '10000 pieces: 1666 x 6 and one sheet with 4');
ok(f.sheets[1].bbMM.maxX <= 220 + 1e-6 && S.full(f, job) === f && f.base.sheets.length === 3, 'the last sheet keeps the parts at one side');
const g = S.full({ sheets: [a], unplaced: [] }, Object.assign({}, job, { series: { N: 10000, t: 0, si: 0, avail: 100 } }));
ok(g.sheets.length === 1 && g.sheets[0].times === 100 && g.unplaced.length === 9400, 'no more sheets than there are');
const lookup = { part: () => ({ name: 'Plate <A>', area: 5000, outer: sq, holes: [], extras: [], texts: [], w: 100, h: 50, color: '#abc' }), sheet: () => ({ w: 340, h: 130, area: 44200, rings: [[[0, 0], [340, 0], [340, 130], [0, 130]]], name: 'Plain sheet' }) };
const html = S.listHTML(f, lookup, { T: (k, p) => k + (p ? JSON.stringify(p) : ''), title: 'x', size: (w, h) => w + ' x ' + h, rings: (p) => [p.outer], material: () => 'MDF' });
ok(/<td class="x">1666×<\/td>/.test(html) && /<td class="x">1×<\/td>/.test(html) && html.includes('Plate &lt;A&gt;') && html.includes('<b>10000×</b>') && html.includes('<b>1667×</b>'), 'production list: counts in front, totals');
require('../js/geometry.js'); try { require('../js/curves.js'); } catch (e) { /* global */ }
require('../js/export.js');
const E = globalThis.Exporter, dxf = E.toDXF(f, lookup, { counts: true, labels: false }), svg = E.toSVG(f, lookup, { counts: true, labels: false });
ok(/\n1666x\n/.test(dxf) && /\n1x\n/.test(dxf) && svg.includes('>1666x<') && dxf.split('\nSHEETS\n').length >= 3, 'export: every sheet once, its count in front');
console.log(bad ? bad + ' FAILED' : 'series: ok'); process.exit(bad ? 1 : 0);
