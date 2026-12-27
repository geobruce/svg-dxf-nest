'use strict';
const assert = require('assert');
const mem = new Map(); let full = false;
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { if (full) throw new Error('full'); mem.set(k, v); } } });
const { nameQty, materials: M } = require('../js/materials.js');
let n = 0; const eq = (a, b, what) => { n++; assert.deepStrictEqual(a, b, what); };
for (const [f, q] of Object.entries({ 'bracket.{5}.svg': 5, 'bracket.{quantity:12}.svg': 12, 'leg_{qty: 4}.dxf': 4, 'shelf 2x.dxf': 2, 'W-1(2x-needed).dxf': 2, '3x door.dxf': 3, 'door-x3.svg': 3, 'side_qty6.dxf': 6, 'side qty 6.dxf': 6, 'plank 4pcs.dxf': 4, 'plank_4 stuks.dxf': 4, 'plank-10st.dxf': 10, 'poot_aantal=8.nsp': 8, 'C:\\a 9x\\deur 2×.dxf': 2,
  'plate 100x200.dxf': null, 'plate 100 x 200.dxf': null, 'plate 100x200 {3}.dxf': 3, 'plate 100x200 4pcs.dxf': 4, 'bolt M5x20.svg': null, 'part (2).dxf': null, 'ply-18mm.dxf': null, 'sheet-18_cheap-ply-6mm.dxf': null, 'x.svg': null, 'box 0x.svg': null, 'matrix.svg': null, 'max2.svg': null, '1st floor plan.dxf': null, '21st part.dxf': null, '': null })) eq(nameQty(f), q, f);
eq(M.list(), [], 'empty');
const birch = { settings: { spacing: 6, margin: 10, keepoutGap: null, rotations: 2, freeRotation: false, allowMirror: true, evil: 1, offcutMin: 'x' }, sheets: [{ w: 2440, h: 1220, qty: 3, grain: 0, id: 'r1' }, { w: -1, h: 5 }] };
eq(M.save(' Birch 18 ', birch), true); eq(M.save('acryl', { settings: { spacing: 0 }, sheets: [] }), true);
eq(M.list().map((m) => m.name), ['acryl', 'Birch 18']);
eq(M.get('birch 18'), { name: 'Birch 18', settings: { spacing: 6, margin: 10, keepoutGap: null, rotations: 2, freeRotation: false, allowMirror: true }, sheets: [{ w: 2440, h: 1220, qty: 3, grain: 0 }] });
eq(M.save('BIRCH 18', { settings: { spacing: 8 } }), true); eq(M.list().length, 2, 'the same name replaces'); eq(M.get('birch 18').settings.spacing, 8);
eq(M.save('  ', birch), false, 'no name'); eq(M.remove('acryl'), true); eq(M.list().length, 1);
full = true; eq(M.save('x', birch), false, 'no room'); full = false;
mem.set('nest-materials', '{broken'); eq(M.list(), [], 'broken store'); mem.set('nest-materials', '[null,{"name":5},{"name":"ok"}]'); eq(M.list(), [{ name: 'ok', settings: {}, sheets: [] }]);
console.log('materials: ' + n + ' checks ok');
