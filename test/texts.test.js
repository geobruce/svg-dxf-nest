// DXF texts (TEXT / MTEXT, kept as information) and "the outer outline is the sheet" (Shapes outerAsSheet)
const assert = require('assert');
const Geo = require('../js/geometry.js');
global.Geo = Geo;
const parseDXF = require('../js/import-dxf.js');
const Shapes = require('../js/shapes.js');
const GC = require('../js/geom-check.js');

function dxf(ents, opts) {
  opts = opts || {};
  const L = [];
  const put = (pairs) => { for (const [c, v] of pairs) L.push(String(c), String(v)); };
  if (opts.insunits !== undefined) put([[0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, opts.insunits], [0, 'ENDSEC']]);
  if (opts.blocks) {
    put([[0, 'SECTION'], [2, 'BLOCKS']]);
    for (const b of opts.blocks) { put([[0, 'BLOCK'], [8, '0'], [2, b.name], [70, 0], [10, 0], [20, 0]]); b.ents.forEach(put); put([[0, 'ENDBLK']]); }
    put([[0, 'ENDSEC']]);
  }
  put([[0, 'SECTION'], [2, 'ENTITIES']]);
  ents.forEach(put);
  put([[0, 'ENDSEC'], [0, 'EOF']]);
  return L.join('\n');
}
const SQ = (x, y, w, h, layer) => [[0, 'LWPOLYLINE'], [8, layer || '0'], [90, 4], [70, 1], [10, x], [20, y], [10, x + w], [20, y], [10, x + w], [20, y + (h == null ? w : h)], [10, x], [20, y + (h == null ? w : h)]];
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} != ${b}`);

// ---------- parsing ----------
{
  const raw = parseDXF(dxf([
    [[0, 'TEXT'], [8, 'TXT'], [10, 10], [20, 20], [40, 5], [1, 'Hole %%c5 %%p0.1']],
    // centred, rotated 90°: the alignment point 11/21 is used
    [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [11, 50], [21, 50], [40, 4], [50, 90], [72, 1], [1, 'Up']],
    // MTEXT with formatting, split over a 3 chunk and the 1 chunk, top-left attachment
    [[0, 'MTEXT'], [8, '0'], [10, 100], [20, 100], [40, 10], [71, 1], [3, '{\\fArial|b1;Big} \\H2.5;o'], [1, 'ne\\Ptwo%%d \\S1^2;']],
    [[0, 'INSERT'], [8, 'BLK'], [2, 'B'], [10, 200], [20, 0], [41, 2], [42, 2], [50, 90]],
    [[0, 'DIMENSION'], [8, '0'], [10, 0], [20, 0]],
  ], { insunits: 4, blocks: [{ name: 'B', ents: [[[0, 'TEXT'], [8, '0'], [10, 1], [20, 2], [40, 1], [1, 'in block']]] }] }));
  const T = raw.texts;
  assert.strictEqual(T.length, 5, 'texts read: ' + JSON.stringify(T));
  const t1 = T.find((t) => t.str.startsWith('Hole'));
  assert.strictEqual(t1.str, 'Hole Ø5 ±0.1');
  near(t1.x, 10, 'x'); near(t1.y, -20, 'y (flipped)'); near(t1.h, 5, 'h'); assert.strictEqual(t1.rot, 0); assert.strictEqual(t1.layer, 'TXT'); assert.strictEqual(t1.anchor, 'start');
  const t2 = T.find((t) => t.str === 'Up');
  near(t2.x, 50, 'aligned x'); near(t2.y, -50, 'aligned y'); assert.strictEqual(t2.rot, -90, 'CCW 90 in DXF = -90 on screen'); assert.strictEqual(t2.anchor, 'middle');
  const m1 = T.find((t) => t.str === 'Big one'), m2 = T.find((t) => t.str.startsWith('two'));
  assert.ok(m1 && m2, 'MTEXT lines: ' + T.map((t) => t.str).join(' | '));
  assert.strictEqual(m2.str, 'two° 1/2');
  near(m1.x, 100, 'mtext x'); near(m1.y, -90, 'top attachment: first base line one height down');
  near(m2.y, -90 + 50 / 3, 'second line below');
  assert.strictEqual(m1.g, m2.g, 'both lines come from one entity');
  const b = T.find((t) => t.str === 'in block');
  near(b.x, 196, 'block x'); near(b.y, -2, 'block y'); near(b.h, 2, 'block height scaled'); assert.strictEqual(b.rot, -90, 'block rotation'); assert.strictEqual(b.layer, 'BLK', 'layer 0 takes the insert layer');
  assert.strictEqual(raw.report.texts, 4, 'four text entities');
  assert.strictEqual(raw.report.skipped.TEXT, 3, 'skipped counts unchanged');
  assert.strictEqual(raw.report.skipped.MTEXT, 1);
  assert.strictEqual(raw.report.skipped.DIMENSION, 1);
  // the geometry check still reports texts and dimensions as not cut
  const a = GC.analyze(raw);
  assert.ok(a.issues.some((i) => i.id === 'skipped-text' && i.count === 5));
}

// ---------- inches ----------
{
  const raw = parseDXF(dxf([[[0, 'TEXT'], [8, '0'], [10, 1], [20, 1], [40, 0.5], [1, 'inch']]], { insunits: 1 }));
  const t = raw.texts[0];
  near(t.x, 25.4, 'in x'); near(t.y, -25.4, 'in y'); near(t.h, 12.7, 'in h');
  // a scale repair moves the texts with the drawing
  const r2 = GC.repair(raw, { kind: 'scale', params: { factor: 1 / 25.4 } });
  near(r2.texts[0].x, 1, 'scaled x'); near(r2.texts[0].h, 0.5, 'scaled h');
}

// ---------- attachment to parts ----------
{
  // plate 0..100 (y up) with a hole 20..40 holding an island 25..35; a second plate 200..250; a text outside
  const raw = parseDXF(dxf([
    SQ(0, 0, 100), SQ(20, 20, 20), SQ(25, 25, 10), SQ(200, 0, 50),
    [[0, 'TEXT'], [8, '0'], [10, 60], [20, 60], [40, 3], [1, 'PLATE']],
    [[0, 'TEXT'], [8, '0'], [10, 21], [20, 21], [40, 1], [1, 'IN HOLE']],
    [[0, 'TEXT'], [8, '0'], [10, 30], [20, 30], [40, 1], [1, 'ISLAND']],
    [[0, 'TEXT'], [8, '0'], [10, 210], [20, 10], [40, 3], [1, 'SECOND']],
    [[0, 'TEXT'], [8, '0'], [10, 500], [20, 500], [40, 3], [1, 'LOOSE']],
  ], { insunits: 4 }));
  const sep = Shapes.buildParts(raw.contours, { nested: 'separate', texts: raw.texts });
  const plate = sep.parts.find((p) => Math.round(p.w) === 100), island = sep.parts.find((p) => Math.round(p.w) === 10), second = sep.parts.find((p) => Math.round(p.w) === 50);
  assert.deepStrictEqual(plate.texts.map((t) => t.str).sort(), ['IN HOLE', 'PLATE'], 'text in an empty part of a hole goes to the part around the hole');
  assert.deepStrictEqual(island.texts.map((t) => t.str), ['ISLAND']);
  assert.deepStrictEqual(second.texts.map((t) => t.str), ['SECOND']);
  const pt = plate.texts.find((t) => t.str === 'PLATE');
  near(pt.x, 60, 'part coords x'); near(pt.y, 40, 'part coords y (100 - 60)');
  assert.ok(!('layer' in pt), 'layer dropped on parts');
  assert.deepStrictEqual(sep.looseTexts.map((t) => t.str), ['LOOSE']);
  const keep = Shapes.buildParts(raw.contours, { nested: 'keep', texts: raw.texts });
  const plateK = keep.parts.find((p) => Math.round(p.w) === 100);
  assert.deepStrictEqual(plateK.texts.map((t) => t.str).sort(), ['IN HOLE', 'ISLAND', 'PLATE'], 'keep: the whole outline takes every text inside');
  // without opts.texts nothing changes
  const plain = Shapes.buildParts(raw.contours, { nested: 'separate' });
  assert.ok(plain.parts.every((p) => !p.texts) && !('looseTexts' in plain));
  // identical parts with different labels are not merged
  const two = parseDXF(dxf([SQ(0, 0, 10), SQ(20, 0, 10), [[0, 'TEXT'], [8, '0'], [10, 1], [20, 1], [40, 1], [1, 'A1']], [[0, 'TEXT'], [8, '0'], [10, 21], [20, 1], [40, 1], [1, 'A2']]], { insunits: 4 }));
  assert.strictEqual(Shapes.mergeIdentical(Shapes.buildParts(two.contours, { texts: two.texts }).parts).length, 2);
  assert.strictEqual(Shapes.mergeIdentical(Shapes.buildParts(two.contours, {}).parts).length, 1);
}

// ---------- the outer outline as the sheet ----------
{
  // sheet 300 x 200 holding: A (10..80, hole 20..70 with part C 30..60 inside it), B (100..150, empty hole 110..140), D (200..250)
  const raw = parseDXF(dxf([
    SQ(0, 0, 300, 200, 'SHEET'),
    SQ(10, 10, 70), SQ(20, 20, 50), SQ(30, 30, 30),
    SQ(100, 10, 50), SQ(110, 20, 30),
    SQ(200, 10, 50),
    [[0, 'TEXT'], [8, '0'], [10, 5], [20, 190], [40, 4], [1, 'SHEET NOTE']],
    [[0, 'TEXT'], [8, '0'], [10, 205], [20, 15], [40, 4], [1, 'D']],
  ], { insunits: 4 }));
  const plain = Shapes.buildParts(raw.contours, { nested: 'separate' });
  assert.ok(plain.nested.single, 'one outline around everything');
  assert.deepStrictEqual(plain.nested.outer, { rect: true, inside: 3 });
  assert.ok(!plain.sheet);
  const s = Shapes.buildParts(raw.contours, { nested: 'separate', outerAsSheet: true, texts: raw.texts });
  assert.ok(s.sheet, 'sheet returned');
  near(s.sheet.w, 300, 'sheet w'); near(s.sheet.h, 200, 'sheet h'); near(s.sheet.area, 60000, 'sheet area');
  assert.deepStrictEqual(s.sheet.origin, [0, -200]);
  assert.ok(s.sheet.outer.every((p) => p[0] >= 0 && p[1] >= 0), 'sheet normalised');
  assert.strictEqual(s.parts.length, 4, 'A, C, B, D');
  const A = s.parts.find((p) => Math.round(p.w) === 70), B = s.parts.find((p) => Math.round(p.w) === 50 && p.holes.length);
  assert.strictEqual(A.holes.length, 1, 'A keeps its hole'); assert.strictEqual(B.holes.length, 1, 'B keeps its hole');
  assert.ok(s.parts.some((p) => Math.round(p.w) === 30 && !p.holes.length), 'C is a part of its own');
  assert.strictEqual(s.nested.inHoles, 1, 'C lies in a hole of A: the shapes-inside-holes question applies');
  assert.strictEqual(s.nested.outlines, 3);
  assert.ok(s.nested.single, 'still reported, so the question can be asked again');
  assert.deepStrictEqual(s.sheet.texts.map((t) => t.str), ['SHEET NOTE'], 'texts outside every part go to the sheet');
  near(s.sheet.texts[0].x, 5, 'sheet text x'); near(s.sheet.texts[0].y, 10, 'sheet text y');
  assert.deepStrictEqual(s.looseTexts, []);
  const k = Shapes.buildParts(raw.contours, { nested: 'keep', outerAsSheet: true });
  assert.strictEqual(k.parts.length, 3, 'keep: A (with C as cut lines), B, D');
  assert.strictEqual(k.parts.find((p) => Math.round(p.w) === 70).extras.length, 2);
  // a sheet that is not a rectangle
  const tri = Shapes.buildParts([{ pts: [[0, 0], [100, 0], [50, 80]], closed: true }, { pts: [[40, 10], [60, 10], [60, 20], [40, 20]], closed: true }], {});
  assert.ok(tri.nested.single && !tri.nested.outer.rect);
  // nothing inside: no question
  assert.ok(!Shapes.buildParts([{ pts: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true }], {}).nested.single);
}
// ---------- exports and report ----------
{
  require('../js/export.js');
  const Report = require('../js/report.js');
  const part = { name: 'P', outer: [[0, 0], [40, 0], [40, 20], [0, 20]], holes: [], extras: [], w: 40, h: 20, area: 800, qty: 2, color: '#abc',
    texts: [{ x: 5, y: 10, h: 4, rot: 0, str: 'A<&>"', anchor: 'start' }, { x: 20, y: 15, h: 3, rot: 0, str: 'Ø5', anchor: 'middle' }] };
  const sheet = { name: 'S', rings: [[[0, 0], [100, 0], [100, 100], [0, 100]]], w: 100, h: 100, area: 10000, texts: [{ x: 1, y: 99, h: 2, rot: 0, str: 'sheet', anchor: 'start' }] };
  const layout = { sheets: [{ si: 0, placements: [{ t: 0, x: 10, y: 10, angle: 0, flip: false }, { t: 0, x: 60, y: 50, angle: 90, flip: true }] }], unplaced: [] };
  const lookup = { part: () => part, sheet: () => sheet };
  const svg = global.Exporter.toSVG(layout, lookup, { gap: 20 });
  assert.ok(/<g id="INFO"/.test(svg), 'INFO group');
  assert.ok(svg.includes('A&lt;&amp;&gt;&quot;') && !svg.includes('A<&>'), 'text escaped');
  assert.ok(svg.includes('<text transform="translate(15 20)" font-size="4">'), 'first copy placed: ' + svg.split('\n').filter((l) => l.includes('<text')).join('\n'));
  // mirrored then turned 90°: base point (5,10) -> (-5,10) -> rotate 90 -> (-10,-5) -> + (60,50) = (50,45); angle 0 -> 0 + 90; anchor start -> end
  assert.ok(svg.includes('<text transform="translate(50 45) rotate(90)" font-size="4" text-anchor="end">'), 'mirrored copy reads');
  assert.ok(svg.includes('>sheet</text>'), 'sheet text');
  assert.ok(!/<g id="INFO"/.test(global.Exporter.toSVG(layout, lookup, { gap: 20, texts: false })), 'texts can be left out');
  const dx = global.Exporter.toDXF(layout, lookup, { gap: 20 });
  assert.ok(/\nINFO\n70\n0\n62\n8\n/.test(dx), 'INFO layer colour 8');
  const ents = dx.split('\n0\nTEXT\n').slice(1);
  assert.strictEqual(ents.length, 5, '2 copies x 2 texts + sheet text');
  assert.ok(ents.some((e) => /\n8\nINFO\n100\nAcDbText\n10\n15\n20\n80\n/.test(e)), 'DXF y up: 100 - 20');
  assert.ok(ents.some((e) => e.includes('\\U+00D85')), 'non-ASCII as \\U+');
  assert.ok(ents.some((e) => /\n50\n270\n/.test(e)), 'screen 90 = DXF 270');
  assert.ok(ents.some((e) => /\n72\n2\n/.test(e)), 'end anchor');
  // the exported DXF reads back with its texts
  const back = parseDXF(dx);
  assert.strictEqual(back.texts.length, 5);
  assert.ok(back.texts.some((t) => t.str === 'Ø5'));
  const html = Report.toHTML(layout, lookup, {});
  assert.ok(html.includes('class="tx"') && html.includes('A&lt;&amp;&gt;&quot;') && !html.includes('A<&>'), 'report draws escaped texts');
  assert.ok(html.includes('"tx":"A\\u003c\\u0026\\u003e\\"'), 'texts in the info card data');
}
console.log('OK texts');
