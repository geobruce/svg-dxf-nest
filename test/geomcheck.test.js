// GeomCheck: import diagnostics and repairs. One small handmade drawing per problem, checked for
// the issue it should raise and for the result of its fix; the examples must come out clean.
const fs = require('fs');
const path = require('path');
const Geo = require('../js/geometry.js');
const Shapes = require('../js/shapes.js');
const parseDXF = require('../js/import-dxf.js');
const GC = require('../js/geom-check.js');
// the SVG importer needs a DOM; a tiny one is enough for it
global.DOMParser = require('./fixtures/mini-dom.js').DOMParser;
global.Geo = Geo;
const parseSVG = require('../js/import-svg.js');

let bad = 0, ok = 0;
function check(name, cond, info) {
  if (cond) { ok++; return; }
  bad++;
  console.log('FAIL', name, info !== undefined ? JSON.stringify(info) : '');
}
const ids = (a) => a.issues.map((i) => i.id);
const issue = (a, id) => a.issues.find((i) => i.id === id);
const errors = (a) => a.issues.filter((i) => i.severity === 'error');
const parts = (raw) => Shapes.buildParts(raw.contours, { joinTolerance: 0.05 }).parts;
const totalArea = (ps) => ps.reduce((s, p) => s + p.area, 0);

// ---------- DXF builder ----------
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
const LINE = (x1, y1, x2, y2) => [[0, 'LINE'], [8, '0'], [10, x1], [20, y1], [11, x2], [21, y2]];
const PL = (pts, closed) => [[0, 'LWPOLYLINE'], [8, '0'], [90, pts.length], [70, closed ? 1 : 0]].concat(...pts.map((p) => [[10, p[0]], [20, p[1]]]));
const CIRCLE = (x, y, r) => [[0, 'CIRCLE'], [8, '0'], [10, x], [20, y], [40, r]];
const SQ = (x, y, w, h) => PL([[x, y], [x + w, y], [x + w, y + (h || w)], [x, y + (h || w)]], true);
const rd = (ents, opts) => parseDXF(dxf(ents, Object.assign({ insunits: 4 }, opts)));

// ---------- examples: no errors ----------
for (const f of ['demo-chair.dxf', 'puzzle.dxf', 'demo-bracket.dxf']) {
  const raw = parseDXF(fs.readFileSync(path.join(__dirname, '../examples', f), 'utf8'), { tolerance: 0.05 });
  const a = GC.analyze(raw);
  check(f + ' has no errors', !errors(a).length, ids(a));
  check(f + ' has no warnings', !a.issues.some((i) => i.severity === 'warning'), ids(a));
  check(f + ' parts', a.stats.parts === parts(raw).length && a.stats.parts > 0, a.stats);
  console.log(`${f}: ${a.stats.segments} segments, ${a.stats.parts} parts, ${a.issues.length} issue(s), ${a.stats.ms} ms`);
}
{
  const raw = parseSVG(fs.readFileSync(path.join(__dirname, '../examples/demo-parts.svg'), 'utf8'), { tolerance: 0.05 });
  const a = GC.analyze(raw);
  check('demo-parts.svg has no errors', !errors(a).length, ids(a));
  check('demo-parts.svg parts', a.stats.parts === parts(raw).length && a.stats.parts >= 7, a.stats);
  check('demo-parts.svg is absolute units', raw.unitSource === 'absolute' && Math.abs(raw.userUnitMM - 1) < 1e-9, raw.unitSource);
  console.log(`demo-parts.svg: ${a.stats.parts} parts, issues: ${ids(a).join(', ') || 'none'}`);
}

// ---------- gaps: join ----------
{
  const raw = rd([LINE(0, 0, 100, 0), LINE(100, 0, 100, 100), LINE(100, 100, 0, 100), LINE(0, 100, 0, 0.3)]);
  const a = GC.analyze(raw);
  const g = issue(a, 'gaps');
  check('gap found', g && g.severity === 'error' && Math.abs(g.data.maxGap - 0.3) < 1e-6, a.issues);
  check('gap where', g && g.where.length === 1 && Math.abs(g.where[0].h - 0.3) < 1e-6, g && g.where);
  check('gap: no-parts error too', ids(a).includes('no-parts'));
  check('gap fix tolerance', g && g.fix.kind === 'join' && g.fix.params.tolerance >= 0.3 && g.fix.params.tolerance <= 0.5, g && g.fix);
  const r = GC.repair(raw, 'gaps');
  check('join gives a part', parts(r).length === 1 && Math.abs(parts(r)[0].area - 10000) < 20, parts(r).map((p) => p.area));
  check('joined: clean', !GC.analyze(r).issues.length, ids(GC.analyze(r)));
  check('repair log', r.repairs.length === 1 && r.repairs[0].kind === 'join', r.repairs);
  // a hole with a gap is only a warning (the part itself is fine)
  const raw2 = rd([SQ(0, 0, 100), LINE(20, 20, 40, 20), LINE(40, 20, 40, 40), LINE(40, 40, 20, 40), LINE(20, 40, 20, 20.2)]);
  const g2 = issue(GC.analyze(raw2), 'gaps');
  check('hole gap is warning', g2 && g2.severity === 'warning', g2);
  check('hole gap fixed', parts(GC.repair(raw2, 'join'))[0].holes.length === 1);
}

// ---------- open outline: close ----------
{
  const raw = rd([PL([[5, 0], [100, 0], [100, 100], [0, 100], [0, 5]], false)]);
  const a = GC.analyze(raw);
  const o = issue(a, 'open-closable');
  check('open outline found', o && o.severity === 'error' && Math.abs(o.data.maxGap - Math.hypot(5, 5)) < 1e-6, a.issues);
  const r = GC.repair(raw, ['open-closable']);
  check('close gives a part', parts(r).length === 1 && totalArea(parts(r)) > 9980, parts(r).length);
  check('closed: no open issue', !GC.analyze(r).issues.some((i) => i.kind === 'open'), ids(GC.analyze(r)));
  // a "C" shape is not offered for closing; lines inside/outside parts are reported
  const raw2 = rd([SQ(0, 0, 100), PL([[20, 20], [80, 20], [80, 80], [20, 80]], false), LINE(200, 0, 300, 0)]);
  const a2 = GC.analyze(raw2);
  check('C shape not closable', !issue(a2, 'open-closable'), ids(a2));
  check('open line in part', issue(a2, 'open-in-part') && issue(a2, 'open-in-part').severity === 'info', ids(a2));
  check('open line lost', issue(a2, 'open-lost') && issue(a2, 'open-lost').count === 1, ids(a2));
}

// ---------- duplicates ----------
{
  const raw = rd([SQ(0, 0, 50), SQ(0, 0, 50), CIRCLE(100, 25, 10), CIRCLE(100, 25, 10)]);
  const a = GC.analyze(raw);
  const d = issue(a, 'duplicates');
  check('drawn twice found', d && d.count === 2, a.issues);
  const r = GC.repair(raw, 'remove-duplicates');
  check('copies removed', r.contours.length === 2 && parts(r).length === 2, r.contours.length);
  check('dedup clean', !GC.analyze(r).issues.length, ids(GC.analyze(r)));
  // outline drawn as polyline and again as lines; an arc lying on a circle (different tessellation)
  const raw2 = rd([SQ(0, 0, 50), LINE(0, 0, 50, 0), LINE(50, 0, 50, 50), LINE(50, 50, 0, 50), LINE(0, 50, 0, 0), CIRCLE(100, 25, 10),
    [[0, 'ARC'], [8, '0'], [10, 100], [20, 25], [40, 10], [50, 13], [51, 97]]]);
  const d2 = issue(GC.analyze(raw2), 'duplicates');
  check('lines on polyline + arc on circle', d2 && d2.count === 5, d2);
  const r2 = GC.repair(raw2, 'all');
  check('all fixes -> 2 parts, no issues', parts(r2).length === 2 && !GC.analyze(r2).issues.length, ids(GC.analyze(r2)));
}

// ---------- partial overlaps ----------
{
  const raw = rd([SQ(0, 0, 100), LINE(50, 0, 150, 0), LINE(0, 200, 60, 200), LINE(40, 200, 100, 200)]);
  const a = GC.analyze(raw);
  const o = issue(a, 'overlap-lines');
  check('overlap lines found', o && o.count === 2 && Math.abs(o.data.length - 70) < 1e-6, a.issues);
  const r = GC.repair(raw, 'trim-overlaps');
  const open = r.contours.filter((c) => !c.closed);
  const lens = open.map((c) => Math.round(Math.hypot(c.pts[1][0] - c.pts[0][0], c.pts[1][1] - c.pts[0][1]))).sort((x, y) => x - y);
  check('trimmed', JSON.stringify(lens) === '[40,50,60]', lens);
  check('no overlap left', !issue(GC.analyze(r), 'overlap-lines'), ids(GC.analyze(r)));
}

// ---------- zero-length and spikes ----------
{
  const raw = rd([PL([[0, 0], [100, 0], [100, 50], [150, 50], [100, 50], [100, 100], [0, 100]], true), LINE(10, 10, 10, 10), PL([[200, 0], [200, 0], [250, 0]], false)]);
  const a = GC.analyze(raw);
  check('spike found', issue(a, 'spikes') && issue(a, 'spikes').count === 1, a.issues);
  check('zero-length found', issue(a, 'zero-length') && issue(a, 'zero-length').count === 2 && issue(a, 'zero-length').severity === 'info', issue(a, 'zero-length'));
  const r = GC.repair(raw, 'clean');
  check('clean: spike gone', r.contours[0].pts.length === 5 && Math.abs(Math.abs(Geo.area(r.contours[0].pts)) - 10000) < 1e-6, r.contours[0].pts);
  check('clean: zero-length gone', r.contours.length === 2 && r.contours[1].pts.length === 2, r.contours);
  check('clean: no issues', !GC.analyze(r).issues.some((i) => i.kind === 'spike' || i.kind === 'zero-length'), ids(GC.analyze(r)));
  // an explicit closing point is not a zero-length segment
  check('closing point ok', !GC.analyze(rd([PL([[0, 0], [10, 0], [10, 10], [0, 0]], true)])).issues.length);
}

// ---------- self-intersection ----------
{
  const raw = rd([PL([[0, 0], [100, 100], [100, 0], [0, 100]], true)]);
  const a = GC.analyze(raw);
  check('bow-tie found', issue(a, 'self-intersect') && issue(a, 'self-intersect').count === 1, a.issues);
  check('bow-tie: no parts', ids(a).includes('no-parts'));
  const r = GC.repair(raw, 'untangle');
  const ps = parts(r);
  check('untangled into 2', ps.length === 2 && Math.abs(totalArea(ps) - 5000) < 0.1, ps.map((p) => p.area));
  check('untangled clean', !GC.analyze(r).issues.some((i) => i.severity !== 'info'), ids(GC.analyze(r)));
  // a small loop at a corner (typical of bad offsets)
  const raw2 = rd([PL([[0, 0], [100, 0], [105, 5], [105, -5], [100, 5], [100, 100], [0, 100]], true)]);
  check('loop found', issue(GC.analyze(raw2), 'self-intersect'));
  const r2 = GC.repair(raw2, 'untangle');
  check('loop untangled', !issue(GC.analyze(r2), 'self-intersect') && parts(r2).length >= 1, ids(GC.analyze(r2)));
}

// ---------- overlapping outlines ----------
{
  const raw = rd([SQ(0, 0, 100), SQ(50, 50, 100), SQ(300, 0, 10)]);
  const a = GC.analyze(raw);
  const o = issue(a, 'overlap-parts');
  check('overlap found', o && o.count === 2 && o.where.length === 1, a.issues);
  const r = GC.repair(raw, 'union');
  const ps = parts(r);
  check('union', ps.length === 2 && Math.abs(totalArea(ps) - 17600) < 0.1, ps.map((p) => p.area));
  check('union clean', !GC.analyze(r).issues.length, ids(GC.analyze(r)));
  const raw2 = rd([SQ(0, 0, 100), PL([[80, 40], [80, 60], [120, 60], [120, 40]], true)]);
  const a2 = GC.analyze(raw2);
  check('hole crosses outline', issue(a2, 'hole-crosses') && !issue(a2, 'overlap-parts'), ids(a2));
  // touching along an edge is fine
  check('shared edge ok', !GC.analyze(rd([SQ(0, 0, 100), SQ(100, 0, 100, 50)])).issues.length, ids(GC.analyze(rd([SQ(0, 0, 100), SQ(100, 0, 100, 50)]))));
}

// ---------- tiny bits ----------
{
  const raw = rd([SQ(0, 0, 100), CIRCLE(200, 200, 0.1), LINE(150, 150, 150.2, 150.1)]);
  const a = GC.analyze(raw);
  const t = issue(a, 'tiny');
  check('tiny found', t && t.count === 2 && t.fix.params.size === 0.5, a.issues);
  const r = GC.repair(raw, 'tiny');
  check('tiny removed', parts(r).length === 1 && r.contours.length === 1, r.contours.length);
  const r2 = GC.repair(raw, { kind: 'remove-small', params: { size: 0.01 } });
  check('remove-small size param', r2.contours.length === 3, r2.contours.length);
}

// ---------- units ----------
{
  const a = GC.analyze(rd([SQ(0, 0, 1)], { insunits: undefined }));
  const u = issue(a, 'units');
  check('tiny drawing', u && u.severity === 'warning' && u.fix.params.factor === 25.4, u);
  const r = GC.repair(rd([SQ(0, 0, 1)], { insunits: undefined }), 'units');
  check('scaled up', Math.abs(parts(r)[0].w - 25.4) < 1e-9 && r.unitScale === 25.4, parts(r)[0].w);
  check('scaled: no units issue', !issue(GC.analyze(r), 'units'), ids(GC.analyze(r)));
  check('repair all skips scale', GC.repair(rd([SQ(0, 0, 1)], { insunits: undefined }), 'all').unitScale === 1);

  const raw = rd([SQ(0, 0, 300)], { insunits: 1 });
  check('insunits 1 converted', raw.unitMM === 25.4 && raw.insunits === 1);
  const u2 = issue(GC.analyze(raw), 'units');
  check('huge drawing in inches', u2 && u2.severity === 'warning' && Math.abs(u2.fix.params.factor - 1 / 25.4) < 1e-12, u2);
  const r2 = GC.repair(raw, 'units');
  check('scaled down', Math.abs(parts(r2)[0].w - 300) < 1e-9, parts(r2)[0].w);

  const u3 = issue(GC.analyze(rd([SQ(0, 0, 100)], { insunits: undefined })), 'units');
  check('missing $INSUNITS info', u3 && u3.severity === 'info' && u3.fix.params.factor === 25.4 && u3.data.insunits === null, u3);
  const u4 = issue(GC.analyze(rd([SQ(0, 0, 10)], { insunits: 1 })), 'units');
  check('inches info', u4 && u4.severity === 'info' && /inches/.test(u4.message), u4);
  check('mm: no units issue', !issue(GC.analyze(rd([SQ(0, 0, 100)])), 'units'));
}

// ---------- skipped and approximated entities ----------
{
  const ents = [
    SQ(0, 0, 100),
    [[0, 'TEXT'], [8, '0'], [10, 5], [20, 5], [40, 3], [1, 'hello']],
    [[0, 'MTEXT'], [8, '0'], [10, 5], [20, 50], [1, 'more']],
    [[0, 'DIMENSION'], [8, '0'], [2, '*D1'], [10, 0], [20, 0]],
    [[0, 'HATCH'], [8, '0'], [10, 0], [20, 0]],
    [[0, 'IMAGE'], [8, '0'], [10, 0], [20, 0]],
    [[0, '3DFACE'], [8, '0'], [10, 0], [20, 0], [30, 0]],
    [[0, 'POINT'], [8, '0'], [10, 1], [20, 1]],
    [[0, 'XLINE'], [8, '0'], [10, 1], [20, 1]],
    [[0, 'INSERT'], [8, '0'], [2, 'NOPE'], [10, 0], [20, 0]],
    [[0, 'INSERT'], [8, 'CUT'], [2, 'B1'], [10, 200], [20, 0]],
    [[0, 'INSERT'], [8, 'CUT'], [2, 'B1'], [10, 300], [20, 0]],
    [[0, 'LINE'], [8, '0'], [67, 1], [10, 0], [20, 0], [11, 1], [21, 1]],
    [[0, 'LINE'], [8, '0'], [10, 0], [20, 200], [30, 0], [11, 50], [21, 200], [31, 20]],
    [[0, 'SPLINE'], [8, '0'], [70, 8], [71, 3], [72, 8], [73, 4], [40, 0], [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1], [40, 1], [10, 0], [20, 300], [10, 30], [20, 340], [10, 60], [20, 260], [10, 90], [20, 300]],
    [[0, 'SPLINE'], [8, '0'], [70, 8], [71, 3], [10, 0], [20, 400], [10, 30], [20, 440], [10, 60], [20, 360], [10, 90], [20, 400]],
    [[0, 'POLYLINE'], [8, '0'], [66, 1], [70, 64], [0, 'VERTEX'], [10, 0], [20, 0], [30, 0], [0, 'VERTEX'], [10, 1], [20, 0], [30, 0], [0, 'SEQEND']],
  ];
  const raw = parseDXF(dxf(ents, { insunits: 4, blocks: [{ name: 'B1', ents: [SQ(0, 0, 50), [[0, 'TEXT'], [8, '0'], [10, 5], [20, 5], [1, 'in block']]] }] }));
  const rep = raw.report;
  check('report skipped', rep.skipped.TEXT === 3 && rep.skipped.MTEXT === 1 && rep.skipped.HATCH === 1 && rep.skipped.IMAGE === 1 && rep.skipped['3DFACE'] === 1 && rep.skipped.POINT === 1 && rep.skipped.XLINE === 1 && rep.skipped.MESH === 1 && rep.skipped.DIMENSION === 1, rep.skipped);
  check('report notes', rep.notes.missingBlocks === 1 && rep.notes.paperSpace === 1 && rep.notes.flattened === 1 && rep.notes.splineFallback === 1, rep.notes);
  check('report approximated', rep.approximated.SPLINE === 1, rep.approximated);
  check('report entities', rep.entities.INSERT === 3 && rep.entities.LWPOLYLINE === 3, rep.entities);
  check('skippedAt in mm, y down', rep.skippedAt.some((s) => s.type === 'TEXT' && s.x === 5 && s.y === -5), rep.skippedAt);
  check('blocks expanded', parts(raw).length === 3, parts(raw).length);
  check('contour src/layer', raw.contours.some((c) => c.src === 'LWPOLYLINE' && c.layer === 'CUT') && raw.contours.some((c) => c.src === 'SPLINE'), raw.contours.map((c) => c.src + '/' + c.layer));
  const a = GC.analyze(raw);
  for (const id of ['skipped-text', 'skipped-image', 'skipped-hatch', 'skipped-3d', 'skipped-point', 'skipped-other', 'blocks-missing', 'paper-space', 'flattened-3d', 'splines']) check('issue ' + id, issue(a, id), ids(a));
  check('text count', issue(a, 'skipped-text').count === 5 && issue(a, 'skipped-text').severity === 'warning', issue(a, 'skipped-text'));
  check('text where', issue(a, 'skipped-text').where.length === 3, issue(a, 'skipped-text').where);
  check('splines warning (fallback)', issue(a, 'splines').severity === 'warning' && issue(a, 'splines').where.length === 2, issue(a, 'splines'));
  check('no errors', !errors(a).length, errors(a));
}

// ---------- near-identical parts ----------
{
  const raw = rd([SQ(0, 0, 10), SQ(20, 0, 10), PL([[40, 0], [50, 0], [50, 10.002], [40, 10.002]], true), SQ(60, 0, 20)]);
  const a = GC.analyze(raw);
  const m = issue(a, 'merge');
  check('merge info', m && m.severity === 'info' && m.count === 3 && m.data.types === 1 && m.data.nearlyIdentical === 1 && m.where.length === 1, m);
  check('merge partTypes', a.stats.partTypes === 2 && Shapes.mergeIdentical(parts(raw)).length === 2, a.stats);
}

// ---------- SVG ----------
{
  const svg = `<?xml version="1.0"?>
<!-- comment -->
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="400" height="300" viewBox="0 0 400 300">
  <defs><rect id="r" width="10" height="10"/></defs>
  <rect x="0" y="0" width="100" height="100"/>
  <rect x="0" y="0" width="100" height="100"/>
  <text x="10" y="10">Hello</text>
  <image x="0" y="0" width="10" height="10" xlink:href="a.png"/>
  <rect x="200" y="0" width="10" height="10" style="display:none"/>
  <use xlink:href="#missing"/>
  <use xlink:href="#r" x="200" y="200"/>
  <circle cx="300" cy="50" r="20" clip-path="url(#c)"/>
  <path d="M0,200 L50,200 L50,250 L0,250 L0,200.2"/>
</svg>`;
  const raw = parseSVG(svg, { tolerance: 0.05 });
  check('svg report', raw.report.skipped.text === 1 && raw.report.skipped.image === 1 && raw.report.notes.hidden === 1 && raw.report.notes.missingRefs === 1 && raw.report.notes.clipped === 1, raw.report);
  check('svg unitless', raw.unitSource === 'unitless' && raw.format === 'svg', raw.unitSource);
  const a = GC.analyze(raw);
  for (const id of ['skipped-text', 'skipped-image', 'hidden', 'missing-refs', 'clip-ignored', 'units', 'duplicates', 'gaps']) check('svg issue ' + id, issue(a, id), ids(a));
  check('svg units has no fix', issue(a, 'units').fix === null);
  const r = GC.repair(raw, 'all');
  const ra = GC.analyze(r);
  check('svg repaired', !ra.issues.some((i) => i.severity !== 'info' && i.kind !== 'skipped'), ids(ra));
  check('svg repaired parts', parts(r).length === 4, parts(r).length);
  // contour-level input (no importer report) works too
  const a2 = GC.analyze({ contours: [{ pts: [[0, 0], [10, 0], [10, 10]], closed: true }] });
  check('plain contours', !a2.issues.length, a2.issues);
}

// ---------- repair('all') on a messy drawing ----------
{
  const raw = rd([
    LINE(0, 0, 100, 0), LINE(100, 0, 100, 100), LINE(100, 100, 0, 100), LINE(0, 100, 0, 0.2), LINE(0, 0, 100, 0), // gap + duplicate
    SQ(150, 0, 50), SQ(180, 30, 50), // overlap
    PL([[300, 0], [400, 100], [400, 0], [300, 100]], true), // bow-tie
    CIRCLE(500, 500, 0.1), // dust
  ]);
  const a = GC.analyze(raw);
  check('messy: found all', ['gaps', 'duplicates', 'overlap-parts', 'self-intersect', 'tiny'].every((id) => issue(a, id)), ids(a));
  const r = GC.repair(raw, 'all');
  const ra = GC.analyze(r);
  check('messy: all fixed', !ra.issues.some((i) => i.severity !== 'info'), ra.issues);
  check('messy: parts', parts(r).length === 4, parts(r).map((p) => p.area));
}

// ---------- speed: 5,000 segments ----------
{
  const contours = [];
  const circ = (cx, cy, r, n) => { const p = []; for (let i = 0; i < n; i++) { const t = (2 * Math.PI * i) / n; p.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); } return p; };
  for (let i = 0; i < 100; i++) {
    const x = (i % 10) * 60, y = Math.floor(i / 10) * 60;
    // outline as 4 separate lines (joined by buildParts), a 46-segment hole
    contours.push({ pts: [[x, y], [x + 50, y]], closed: false }, { pts: [[x + 50, y], [x + 50, y + 50]], closed: false },
      { pts: [[x + 50, y + 50], [x, y + 50]], closed: false }, { pts: [[x, y + 50], [x, y + (i % 7 ? 0 : 0.2)]], closed: false });
    contours.push({ pts: circ(x + 25, y + 25, 15, 46), closed: true });
  }
  contours.push({ pts: contours[4].pts.slice(), closed: true }); // one duplicate
  const raw = { contours };
  const segs = contours.reduce((s, c) => s + (c.closed ? c.pts.length : c.pts.length - 1), 0);
  let best = Infinity, first = 0, a;
  for (let k = 0; k < 3; k++) { const t0 = process.hrtime.bigint(); a = GC.analyze(raw); const ms = Number(process.hrtime.bigint() - t0) / 1e6; if (!k) first = ms; best = Math.min(best, ms); }
  console.log(`speed: ${segs} segments, analyze first ${first.toFixed(1)} ms, best ${best.toFixed(1)} ms`);
  check('speed < 200 ms', best < 200, best);
  check('speed: findings', issue(a, 'gaps') && issue(a, 'gaps').count === 15 && issue(a, 'duplicates').count === 1 && a.stats.outlines === 185, ids(a));
  const t0 = Date.now();
  const r = GC.repair(raw, 'all');
  console.log(`speed: repair all ${Date.now() - t0} ms`);
  check('speed: repaired parts', parts(r).length === 100 && parts(r).every((p) => p.holes.length === 1), parts(r).length);
}

console.log(bad ? `FAIL ${bad} (${ok} passed)` : `OK geomcheck (${ok} checks)`);
process.exit(bad ? 1 : 0);
