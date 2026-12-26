/* What the lines of a layer are (Shapes.layerRoles, opts.roles of buildParts), the outline used for the spacing
 * (Shapes.cutOutline) and the part names in the exports (layer svg-dxf-nest-info-label). */
'use strict';
const assert = require('assert');
global.ClipperLib = require('../lib/clipper.js');
global.Geo = require('../js/geometry.js');
global.Curves = require('../js/curves.js');
const S = require('../js/shapes.js');
require('../js/export.js');
const rect = (x, y, w, h, layer) => ({ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true, layer });
const area = (r) => Math.abs(Geo.area(r));
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; }, near = (a, b, m) => ok(Math.abs(a - b) < 0.05, `${m}: ${a} instead of ${b}`);
const build = (l, given, o) => S.buildParts(l, Object.assign({ roles: Object.fromEntries(S.layerRoles(l, given).map((x) => [x.layer, x.role])) }, o));

// guesses
const guess = (name) => S.layerRoles([rect(0, 0, 1, 1, 'CUT_THROUGH'), rect(0, 0, 1, 1, name)])[1].guess;
for (const [name, g] of [['POCKET_D5', 'op'], ['DRILL_D35_D13', 'op'], ['Boren 5mm', 'op'], ['ENGRAVE', 'op'], ['OUTSIDE', 'cut'], ['BORDER', 'cut'], ['Board', 'cut'], ['SHEET', 'cut'], ['dimensions', 'info'], ['svg-dxf-nest-info-label', 'info'], ['INFO', 'info'], ['Diamond', 'cut'], ['Layer 1', 'cut']]) ok(guess(name) === g, `${name}: ${guess(name)}`);
ok(S.layerRoles([rect(0, 0, 1, 1, 'POCKET')])[0].role === 'cut', 'a drawing with nothing but a pocket layer: that is the outline');
ok(S.layerRoles([rect(0, 0, 1, 1, 'A'), rect(0, 0, 1, 1, null)], { A: 'drop' }).map((l) => l.role).join() === 'drop,cut', 'given roles');

// a panel with a pocket over its edge, a pocket in the middle, a through hole and a note
const list = [rect(0, 0, 400, 200, 'CUT'), rect(380, 50, 40, 30, 'POCKET'), rect(100, 50, 80, 80, 'POCKET'), rect(250, 60, 60, 60, 'CUT'), rect(-20, -30, 100, 40, 'INFO')];
{
  const r = build(list), p = r.parts[0];
  ok(r.parts.length === 1 && p.holes.length === 1 && p.extras.length === 3, 'one part, one hole, two pockets and a note');
  ok(p.extras.filter((e) => e.info).length === 1, 'the note is information');
  const c = S.cutOutline(p), b = Geo.bbox(c[0]);
  near(area(c[0]), 400 * 200 + 20 * 30, 'outline grown by the pocket'); near(b.maxX, 420, 'its right side'); near(b.minY, 0, 'not by the note');
  ok(c.length === 2, 'the pocket in the middle is not a hole');
  ok(p.outer.length === 4 && p.w === 400, 'the part itself stays as drawn');
}
{
  const r = build(list, { INFO: 'op', POCKET: 'info' }), c = S.cutOutline(r.parts[0]), b = Geo.bbox(c[0]);
  near(b.maxX, 400, 'a pocket set to information does not count'); near(b.minY, -30, 'a note set to work does');
  ok(build(list, { POCKET: 'drop', INFO: 'drop' }).parts[0].extras.length === 0, 'left out');
}
{ // nothing over the edge: the same arrays; work that reaches into a hole makes it smaller
  const p = build([rect(0, 0, 100, 100, 'CUT'), rect(0, 20, 30, 30, 'POCKET')]).parts[0];
  ok(S.cutOutline(p)[0] === p.outer, 'a pocket up to the edge changes nothing');
  const q = build([rect(0, 0, 200, 100, 'CUT'), rect(50, 20, 100, 60, 'CUT'), rect(30, 40, 60, 20, 'POCKET')]).parts[0], c = S.cutOutline(q);
  ok(c.length === 2 && c[0] === q.outer, 'only the hole changes'); near(area(c[1]), 100 * 60 - 40 * 20, 'hole without the pocket');
  const line = build([rect(0, 0, 100, 100, 'CUT'), { pts: [[50, 50], [130, 50]], closed: false, layer: 'ENGRAVE' }]).parts[0];
  near(Geo.bbox(S.cutOutline(line)[0]).maxX, 130, 'an engraved line over the edge');
}
{ // the pocket goes to the part it lies on most
  const r = build([rect(0, 0, 100, 100, 'CUT'), rect(110, 0, 100, 100, 'CUT'), rect(90, 40, 40, 20, 'POCKET')]);
  ok(r.parts[0].extras.length + r.parts[1].extras.length === 1 && r.parts.find((p) => p.origin[0] === 110).extras.length === 1, 'pocket between two parts');
}

// names on the parts
{
  const p = Object.assign(build(list).parts[0], { name: 'Side panel left' }), thin = { name: 'cabinet-door-hinge-side #12', outer: [[0, 0], [30, 0], [30, 8], [0, 8]], holes: [], extras: [] };
  const l = Exporter.labelFor(p, 0), t = Exporter.labelFor(thin, 1);
  ok(l.str === 'Side panel left' && l.h >= 5 && l.h <= 10, `name with a good size: ${l.h}`);
  const w = 0.36 * l.str.length * l.h;
  for (const e of p.extras.concat(p.holes.map((h) => ({ pts: h })))) { const b = Geo.bbox(e.pts), hx = l.rot ? 0.75 * l.h : w, hy = l.rot ? w : 0.75 * l.h; ok(b.minX > l.c[0] + hx || b.maxX < l.c[0] - hx || b.minY > l.c[1] + hy || b.maxY < l.c[1] - hy, 'clear of holes and pockets'); }
  ok(t.str === '#12', 'a small part gets its number');
  const sheet = { w: 1000, h: 500, rings: [[[0, 0], [1000, 0], [1000, 500], [0, 500]]], keepouts: [] };
  const layout = { sheets: [{ si: 0, placements: [{ t: 0, x: 450, y: 250, angle: 180 }, { t: 0, x: 500, y: 20, angle: 90 }] }] }, look = { part: () => p, sheet: () => sheet };
  const dxf = Exporter.toDXF(layout, look, { labels: true }), svg = Exporter.toSVG(layout, look, { labels: true });
  ok((dxf.match(/\nAcDbEntity\n8\nsvg-dxf-nest-info-label\n/g) || []).length === 2 && /\n2\nsvg-dxf-nest-info-label\n/.test(dxf), 'on their own layer in the DXF');
  ok(/<g id="svg-dxf-nest-info-label"/.test(svg) && (svg.match(/>Side panel left</g) || []).length === 2 && !/rotate\(180\)/.test(svg), 'in the SVG, not upside down');
  ok(!/Side panel/.test(Exporter.toDXF(layout, look, {})), 'only when asked');
}
console.log(`layer-roles ok (${n} checks)`);
