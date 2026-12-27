// Generates the showcase examples examples/showcase-*.svg: one part set per nesting option, each
// drawn so that the option makes a clear difference (see tools/showcase-bench.js for the numbers).
// All sizes are mm. Every copy of a part is drawn (identical shapes merge into one row with a
// quantity on import), so each file is a complete job on its own.
//   node tools/make-showcase.js
const fs = require('fs');
const path = require('path');
const CL = require('../lib/clipper.js');
const Geo = require('../js/geometry.js');

const TOL = 0.3; // chord tolerance of arcs and curves (mm)
const SC = 1000; // Clipper scale (1 unit = 1 micron)
const D2R = Math.PI / 180;

// ---------- geometry helpers ([x, y] in mm, y down as in SVG) ----------
const nSeg = (r, sweep) => Math.max(2, Math.ceil(Math.abs(sweep) / (2 * Math.acos(Math.max(0, 1 - TOL / Math.max(r, 2 * TOL))))));
// points on an arc from a0 to a1 (degrees, either direction), both ends included
function arc(cx, cy, r, a0, a1) {
  const n = nSeg(r, (a1 - a0) * D2R), p = [];
  for (let i = 0; i <= n; i++) { const a = (a0 + ((a1 - a0) * i) / n) * D2R; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return p;
}
const circle = (cx, cy, r) => arc(cx, cy, r, 0, 360).slice(0, -1);
const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const roundRect = (x, y, w, h, r) => round([rect(x, y, w, h)], r)[0];
// stadium (slot) between two centres
function slot(x1, y1, x2, y2, r) {
  const a = Math.atan2(y2 - y1, x2 - x1) / D2R;
  return arc(x2, y2, r, a - 90, a + 90).concat(arc(x1, y1, r, a + 90, a + 270));
}
const toP = (r) => r.map(([x, y]) => ({ X: Math.round(x * SC), Y: Math.round(y * SC) }));
const fromP = (p) => p.map((q) => [q.X / SC, q.Y / SC]);
const solid = (r) => (CL.Clipper.Orientation(toP(r)) ? r : r.slice().reverse());
function bool(type, subj, clip) {
  const c = new CL.Clipper();
  c.AddPaths(subj.map((r) => toP(solid(r))), CL.PolyType.ptSubject, true);
  if (clip && clip.length) c.AddPaths(clip.map((r) => toP(solid(r))), CL.PolyType.ptClip, true);
  const out = new CL.Paths();
  c.Execute(type, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
  return out.map(fromP);
}
const union = (rings) => bool(CL.ClipType.ctUnion, rings);
const diff = (rings, cut) => bool(CL.ClipType.ctDifference, rings, cut);
// offset a set of rings (outer counter-clockwise in Clipper terms, holes the other way) with round joins
function offset(rings, d) {
  const co = new CL.ClipperOffset(2, TOL * SC * 0.8);
  co.AddPaths(rings.map(toP), CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
  const out = new CL.Paths();
  co.Execute(out, d * SC);
  return out.map(fromP);
}
// fillet convex corners with radius r, concave corners with rc (opening, then closing)
function round(rings, r, rc) {
  rings = union(rings);
  if (rc) rings = offset(offset(rings, rc), -rc);
  if (r) rings = offset(offset(rings, -r), r);
  return rings;
}
const rot = (pts, deg, cx = 0, cy = 0) => { const c = Math.cos(deg * D2R), s = Math.sin(deg * D2R); return pts.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]); };
const move = (pts, dx, dy) => pts.map(([x, y]) => [x + dx, y + dy]);
// closed Catmull-Rom curve through control points, simplified to the chord tolerance
function smooth(ctrl, steps = 24) {
  const n = ctrl.length, out = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return Geo.simplifyRing(out, TOL * 0.5);
}
// open Catmull-Rom curve (engraving lines), ends included
function smoothOpen(ctrl, steps = 16) {
  const c = [ctrl[0]].concat(ctrl, [ctrl[ctrl.length - 1]]), out = [];
  for (let i = 1; i < c.length - 2; i++) {
    const p0 = c[i - 1], p1 = c[i], p2 = c[i + 1], p3 = c[i + 2];
    for (let k = 0; k < steps; k++) {
      const t = k / steps, t2 = t * t, t3 = t2 * t;
      const f = (a, b, cc, d) => 0.5 * (2 * b + (-a + cc) * t + (2 * a - 5 * b + 4 * cc - d) * t2 + (-a + 3 * b - 3 * cc + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(ctrl[ctrl.length - 1]);
  return out;
}

/* A part: solid outline rings (unioned), cut-outs (holes, slots) and engraving lines (open paths,
 * kept as information on the part). Returns {rings, engr} moved so its bounding box starts at 0, 0. */
function part(solids, cuts, engr) {
  let rings = cuts && cuts.length ? diff(union(solids), cuts) : union(solids);
  rings = CL.Clipper.CleanPolygons(rings.map(toP), 0.01 * SC).map(fromP).filter((r) => r.length >= 3);
  return normalise({ rings, engr: engr || [] });
}
// Douglas-Peucker for open lines
function simplifyOpen(pts, tol) {
  if (pts.length < 3) return pts;
  let far = 0, fd = -1;
  const a = pts[0], b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) { const dd = Geo.segDist2(pts[i], a, b); if (dd > fd) { fd = dd; far = i; } }
  if (fd <= tol * tol) return [a, b];
  return simplifyOpen(pts.slice(0, far + 1), tol).slice(0, -1).concat(simplifyOpen(pts.slice(far), tol));
}
function normalise(p) {
  p.engr = p.engr.map((e) => simplifyOpen(e, TOL * 0.5));
  const b = Geo.bboxOf(p.rings);
  return { rings: p.rings.map((r) => move(r, -b.minX, -b.minY)), engr: p.engr.map((e) => move(e, -b.minX, -b.minY)), w: b.maxX - b.minX, h: b.maxY - b.minY };
}
// the same part turned by deg (drawn at an odd angle, as in drawings from other software)
const turned = (p, deg) => normalise({ rings: p.rings.map((r) => rot(r, deg)), engr: p.engr.map((e) => rot(e, deg)) });
const areaOf = (p) => p.rings.reduce((s, r) => s + Math.abs(Geo.area(r)) * (CL.Clipper.Orientation(toP(r)) ? 1 : -1), 0);
const hole = (x, y, d) => circle(x, y, d / 2);

// ---------- parts ----------
// right-angled gusset, legs a (x) and b (y), lightening cut-out and two bolt holes per leg
function gusset(a, b, opt = {}) {
  const tri = [[0, 0], [a, 0], [0, b]];
  const outline = round([tri], opt.r || 5);
  const cuts = [];
  const inset = opt.inset || Math.min(a, b) * 0.2;
  if (opt.lighten !== false) { const l = round(offset([tri], -inset), 8); if (l.length && Math.abs(Geo.area(l[0])) > 400) cuts.push(...l); }
  const e = opt.edge || 16, d = opt.hole || 9;
  for (const f of [0.3, 0.62]) { cuts.push(hole(a * f, e, d), hole(e, b * f, d)); }
  return part(outline, cuts, opt.engr);
}
// L bracket: arm lengths a (x) and b (y), width t, inner fillet, holes along each arm
function lBracket(a, b, t, opt = {}) {
  const outline = round([[[0, 0], [a, 0], [a, t], [t, t], [t, b], [0, b]]], opt.r || 5, opt.rc || 12);
  const cuts = [];
  const d = opt.hole || 8.5;
  const nA = opt.nA || 2, nB = opt.nB || 2;
  for (let i = 0; i < nA; i++) cuts.push(hole(t + 25 + ((a - t - 45) * i) / Math.max(1, nA - 1), t / 2, d));
  for (let i = 0; i < nB; i++) cuts.push(hole(t / 2, t + 25 + ((b - t - 45) * i) / Math.max(1, nB - 1), d));
  return part(outline, cuts);
}
// curved arm: a ring segment from a0 to a1 (degrees), radii R and R - w, rounded ends, three holes
function curvedArm(R, w, sweep) {
  const ring = arc(0, 0, R, 0, sweep).concat(arc(0, 0, R - w, sweep, 0));
  const outline = round([ring], w * 0.45);
  const rm = R - w / 2;
  const cuts = [hole(rm * Math.cos(6 * D2R), rm * Math.sin(6 * D2R), 9), hole(rm * Math.cos((sweep - 6) * D2R), rm * Math.sin((sweep - 6) * D2R), 9),
    slot(rm * Math.cos((sweep / 2 - 8) * D2R), rm * Math.sin((sweep / 2 - 8) * D2R), rm * Math.cos((sweep / 2 + 8) * D2R), rm * Math.sin((sweep / 2 + 8) * D2R), 5)];
  return part(outline, cuts);
}
// corner brace: a square corner with a concave quarter-circle inside edge
function cornerBrace(s, R) {
  const sq = rect(0, 0, s, s);
  const body = diff([sq], [circle(s, s, R)]);
  const outline = round(body, 4, 0);
  const t = s - R;
  return part(outline, [hole(t / 2, s - 18, 8), hole(s - 18, t / 2, 8), hole(t / 2 + 4, t / 2 + 4, 8)]);
}
// round flange: outer diameter D, bore, n bolt holes on a pitch circle
function flange(D, bore, n, pcd, dh) {
  const cuts = [hole(0, 0, bore)];
  for (let i = 0; i < n; i++) { const a = (360 / n) * i * D2R; cuts.push(hole((pcd / 2) * Math.cos(a), (pcd / 2) * Math.sin(a), dh)); }
  return part([circle(0, 0, D / 2)], cuts);
}
// T bracket
function tBracket(a, b, t) {
  const outline = round([[[0, 0], [a, 0], [a, t], [(a + t) / 2, t], [(a + t) / 2, b], [(a - t) / 2, b], [(a - t) / 2, t], [0, t]]], 5, 12);
  return part(outline, [hole(20, t / 2, 8.5), hole(a - 20, t / 2, 8.5), hole(a / 2, t / 2, 8.5), hole(a / 2, b - 20, 8.5), hole(a / 2, t + (b - t) / 2, 8.5)]);
}
// picture frame: outer w x h, border b, hanger slot, corner engravings
function pictureFrame(w, h, b) {
  const engr = [];
  const k = 14;
  for (const [x, y, sx, sy] of [[b - 8, b - 8, 1, 1], [w - b + 8, b - 8, -1, 1], [w - b + 8, h - b + 8, -1, -1], [b - 8, h - b + 8, 1, -1]]) {
    engr.push([[x, y + sy * k], [x, y], [x + sx * k, y]]);
  }
  return part([roundRect(0, 0, w, h, 6)], [roundRect(b, b, w - 2 * b, h - 2 * b, 3), slot(w / 2 - 6, b / 2, w / 2 + 6, b / 2, 2.5)], engr);
}
// ring (round mirror frame / flange ring) with mounting holes
function ring(D, d, n, dh) {
  const cuts = [hole(0, 0, d)];
  for (let i = 0; i < n; i++) { const a = ((360 / n) * i + 90) * D2R; cuts.push(hole(((D + d) / 4) * Math.cos(a), ((D + d) / 4) * Math.sin(a), dh)); }
  return part([circle(0, 0, D / 2)], cuts);
}
// gasket: rounded rectangle with a large opening and bolt holes around it
function gasket(w, h, b, nx, ny) {
  const cuts = [roundRect(b, b, w - 2 * b, h - 2 * b, 12)];
  const e = b / 2;
  for (let i = 0; i < nx; i++) { const x = e + ((w - 2 * e) * i) / (nx - 1); cuts.push(hole(x, e, 10), hole(x, h - e, 10)); }
  for (let j = 1; j < ny - 1; j++) { const y = e + ((h - 2 * e) * j) / (ny - 1); cuts.push(hole(e, y, 10), hole(w - e, y, 10)); }
  return part([roundRect(0, 0, w, h, 18)], cuts);
}
// hand wheel: rim, hub with bore, n spokes
function handWheel(D, rim, hub, n, sw) {
  const R = D / 2, Ri = R - rim;
  const spokes = [];
  for (let i = 0; i < n; i++) spokes.push(rot(rect(0, -sw / 2, Ri + 1, sw), (360 / n) * i + 45));
  const windows = diff([circle(0, 0, Ri)], [circle(0, 0, hub / 2)].concat(spokes));
  const rounded = windows.map((wd) => round([wd], 10)[0]).filter(Boolean);
  const bore = union([circle(0, 0, 8), rect(-2.5, -11, 5, 8)]); // keyed bore
  return part([circle(0, 0, R)], rounded.concat(bore), [arc(0, 0, R - rim / 2, 20, 70), arc(0, 0, R - rim / 2, 200, 250)]);
}
// coaster: round with an engraved wave pattern
function coasterRound(D) {
  const R = D / 2, engr = [];
  for (const y of [-14, 0, 14]) { const pts = []; for (let x = -R * 0.62; x <= R * 0.62 + 0.01; x += 4) pts.push([x, y + 4 * Math.sin(x / 7)]); engr.push(pts); }
  return part([circle(0, 0, R)], [], engr);
}
function coasterSquare(s) {
  // engraved leaf: two curved halves (open, they do not meet), a midrib and veins
  const k = s / 100;
  const L = (pts) => pts.map(([x, y]) => [x * k, y * k]);
  const engr = [smoothOpen(L([[24, 77], [30, 48], [52, 30], [76, 24]])), smoothOpen(L([[26, 79], [52, 72], [70, 52], [77, 26]])),
    L([[20, 82], [72, 30]]), L([[38, 64], [36, 50]]), L([[38, 64], [50, 66]]), L([[52, 50], [50, 37]]), L([[52, 50], [64, 52]])];
  return part([roundRect(0, 0, s, s, 12)], [], engr);
}
const washer = (D, d) => part([circle(0, 0, D / 2)], [hole(0, 0, d)]);
// star knob: n lobes
function starKnob(D, n, bore) {
  const c = [];
  for (let i = 0; i < n; i++) c.push(circle((D / 2 - D * 0.14) * Math.cos((360 / n) * i * D2R), (D / 2 - D * 0.14) * Math.sin((360 / n) * i * D2R), D * 0.14));
  c.push(circle(0, 0, D * 0.33));
  return part([round(c, 0, D * 0.06)[0]], [hole(0, 0, bore)]);
}
const tab = (w, h) => part([roundRect(0, 0, w, h, h / 2 - 0.5)], [hole(h / 2, h / 2, 6), hole(w - h / 2, h / 2, 6)]);
// shelf board / side panel with rounded corners and holes
function shelf(w, h, holes) {
  const cuts = [];
  for (const [x, y] of holes) cuts.push(hole(x, y, 6));
  return part([roundRect(0, 0, w, h, 10)], cuts);
}
function sidePanel(w, h) {
  const cuts = [slot(w / 2 - 45, 45, w / 2 + 45, 45, 15)];
  for (const y of [h * 0.3, h * 0.55, h * 0.8]) cuts.push(hole(30, y, 6), hole(w - 30, y, 6));
  return part([roundRect(0, 0, w, h, 14)], cuts);
}
// right trapezoid shelf support: bottom a, top c, height h (slanted side on the right)
function shelfSupport(a, c, h) {
  const outline = round([[[0, 0], [c, 0], [a, h], [0, h]]], 6);
  return part(outline, [hole(18, 25, 8), hole(18, h - 25, 8), hole(c * 0.4 + 10, h - 18, 8), slot(c * 0.45, h * 0.42, a * 0.55, h * 0.62, 9)]);
}
// door wedge: long thin right triangle with a finger hole
function wedge(a, b) {
  const outline = round([[[0, 0], [a, b], [0, b]]], 3);
  return part(outline, [hole(a * 0.17, b * 0.62, Math.min(14, b * 0.42))]);
}
// diamond sign blank: square of side s drawn standing on a corner
function diamond(s) {
  const sq = round([rect(-s / 2, -s / 2, s, s)], 8);
  const r = sq.map((x) => rot(x, 45));
  const d = (s / Math.SQRT2);
  return part(r, [hole(0, -d + 22, 7), hole(0, d - 22, 7)], [[[-d * 0.35, 0], [d * 0.35, 0]], [[0, -d * 0.35], [0, d * 0.35]]]);
}
// roof gusset: isosceles right triangle drawn standing on its long edge
function roofGusset(base) {
  const h = base / 2;
  const tri = [[0, h], [base, h], [base / 2, 0]];
  const outline = round([tri], 5);
  const l = round(offset([tri], -h * 0.28), 6);
  return part(outline, l.concat([hole(base * 0.2, h - 14, 8), hole(base * 0.8, h - 14, 8), hole(base / 2, 26, 8)]));
}
// mounting plate with 4 holes and a slot
function mountPlate(w, h) {
  return part([roundRect(0, 0, w, h, 8)], [hole(15, 15, 9), hole(w - 15, 15, 9), hole(15, h - 15, 9), hole(w - 15, h - 15, 9), slot(w * 0.3, h / 2, w * 0.7, h / 2, 8)]);
}
// flat bar with rounded ends and holes
function flatBar(l, w, n) {
  const cuts = [];
  for (let i = 0; i < n; i++) cuts.push(hole(w / 2 + ((l - w) * i) / (n - 1), w / 2, 10));
  return part([slot(w / 2, w / 2, l - w / 2, w / 2, w / 2)], cuts);
}
// parallelogram bracket (base b, height h, shear s)
function parallelogram(b, h, s) {
  const outline = round([[[s, 0], [s + b, 0], [b, h], [0, h]]], 6);
  return part(outline, [hole(s + 25, 20, 9), hole(b - 25, h - 20, 9), slot(s * 0.5 + b * 0.35, h / 2, s * 0.5 + b * 0.65, h / 2, 6)]);
}
const coverPlate = (s) => part([roundRect(0, 0, s, s, 14)], [hole(14, 14, 7), hole(s - 14, 14, 7), hole(14, s - 14, 7), hole(s - 14, s - 14, 7), circle(s / 2, s / 2, s * 0.22)]);

/* Mirror-pair parts. A part interlocks with its mirror image (turned end over end) when its back
 * edge is its front edge read from the other end: back(y) = front(L - y) - w. Then neither a
 * shifted copy nor a copy turned by 180° fits against it, only the mirrored one. */
// strip of length L along y, width w; bumps: [[height, position 0..1, spread], ...] on the front edge
function pairStrip(L, w, bumps, cuts, engr) {
  const bump = (y) => bumps.reduce((s, [k, a, sd]) => s + k * Math.exp(-((y / L - a) ** 2) / (2 * sd * sd)), 0);
  const pts = [];
  const n = 72;
  for (let i = 0; i <= n; i++) { const y = (L * i) / n; pts.push([w + bump(y), y]); }
  for (let i = n; i >= 0; i--) { const y = (L * i) / n; pts.push([bump(L - y), y]); }
  const mid = (y) => (w + bump(y) + bump(L - y)) / 2; // centre line, for holes
  return part(round([Geo.simplifyRing(pts, TOL * 0.4)], 4), cuts(mid), engr ? engr(mid) : []);
}
// sabre chair leg: knee forward near the top, slim ankle, a small flared foot
const sabreLeg = (L) => pairStrip(L, 54, [[36, 0.22, 0.09], [14, 0.95, 0.04]], (m) => [slot(m(40), 28, m(40), 62, 5), hole(m(110), 110, 8)], (m) => [[[m(150) - 12, 150], [m(150) + 12, 150]]]);
// arm rest: hand grip towards the front end
const armRest = (L) => pairStrip(L, 58, [[30, 0.72, 0.12], [12, 0.18, 0.08]], (m) => [hole(m(25), 25, 8), hole(m(L - 25), L - 25, 8), hole(m(L / 2), L / 2, 8)]);
/* Jigsaw-piece coasters, square of side a: 'out' has a knob on every edge, 'in' a socket in every
 * edge, so they only lock together as a checkerboard (out next to in), like the pieces of a
 * puzzle. A socket is the neighbour's knob grown by the cut gap g (as a real puzzle cut), so the
 * pieces still lock in with a part spacing up to g minus what simplification adds (see EXAMPLES in
 * js/app.js). */
function jigsawCoaster(a, g, kind) {
  const P = a + g; // pitch of the pieces when assembled
  const up = union([rect(a / 2 - 8, -2, 16, 10), circle(a / 2, -14, 12.5)]); // knob on the top edge
  const knob = (deg) => up.map((r) => rot(r, deg, a / 2, a / 2)); // 0 top, 90 right, 180 bottom, 270 left
  const dir = { 0: [0, -1], 90: [1, 0], 180: [0, 1], 270: [-1, 0] };
  let body;
  if (kind === 'out') body = union([rect(0, 0, a, a)].concat(...[0, 90, 180, 270].map(knob)));
  else {
    // the neighbour across edge d is an 'out' piece; its knob pointing at us is its (d + 180) knob
    const sockets = [].concat(...[0, 90, 180, 270].map((d) => offset(knob((d + 180) % 360).map((r) => move(r, P * dir[d][0], P * dir[d][1])), g)));
    body = diff([rect(0, 0, a, a)], sockets);
  }
  // engraved compass rose: four lines through the centre (open lines, never a cut-out)
  // (turned 45° on the socket pieces, so the long lines stay clear of the sockets)
  const engr = [0, 45, 90, 135].map((d) => d + (kind === 'out' ? 0 : 45)).map((deg, i) => { const l = a * (i % 2 ? 0.16 : 0.27); return rot([[-l, 0], [l, 0]], deg).map(([x, y]) => [x + a / 2, y + a / 2]); });
  return part(round(body, 1), [], engr); // convex fillets only: they never close a gap
}

/* ---------- sets ---------- */
// each: file, title, items [{p, qty}]
const SETS = {
  trueshape: {
    file: 'showcase-brackets.svg', title: 'Brackets and gussets (true shape vs bounding boxes)',
    items: () => [
      { p: gusset(180, 180), qty: 8 },
      { p: curvedArm(220, 46, 90), qty: 5 },
      { p: cornerBrace(150, 112), qty: 6 },
      { p: lBracket(160, 120, 40), qty: 6 },
      { p: flange(150, 56, 6, 112, 11), qty: 4 },
    ],
  },
  placement: {
    file: 'showcase-shelf-kit.svg', title: 'Workshop shelf kit (placement strategies)',
    items: () => [
      { p: shelf(780, 240, [[30, 30], [750, 30], [30, 210], [750, 210], [390, 120]]), qty: 3 },
      { p: sidePanel(320, 560), qty: 2 },
      { p: gusset(160, 160), qty: 6 },
      { p: lBracket(140, 100, 36), qty: 6 },
      { p: starKnob(60, 5, 8), qty: 8 },
      { p: tab(80, 28), qty: 8 },
    ],
  },
  holes: {
    file: 'showcase-frames.svg', title: 'Frames, rings and coasters (parts inside holes)',
    items: () => [
      { p: pictureFrame(320, 250, 42), qty: 2 },
      { p: ring(280, 206, 3, 6), qty: 2 },
      { p: gasket(300, 200, 44, 5, 4), qty: 1 },
      { p: handWheel(260, 24, 60, 4, 18), qty: 1 },
      { p: coasterRound(90), qty: 12 },
      { p: coasterSquare(88), qty: 4 },
      { p: starKnob(52, 5, 8), qty: 6 },
      { p: washer(40, 17), qty: 10 },
      { p: tab(70, 24), qty: 6 },
    ],
  },
  rotations: {
    file: 'showcase-gussets.svg', title: 'Gussets, wedges and supports (rotations)',
    items: () => [
      { p: gusset(220, 130, { inset: 30 }), qty: 12 },
      { p: shelfSupport(230, 90, 150), qty: 8 },
      { p: wedge(170, 42), qty: 12 },
    ],
  },
  edges: {
    file: 'showcase-slanted.svg', title: 'Plates drawn at odd angles (edge alignment)',
    items: () => [
      { p: turned(mountPlate(220, 140), 17), qty: 6 },
      { p: turned(flatBar(320, 50, 3), 23), qty: 6 },
      { p: turned(parallelogram(200, 90, 60), 38), qty: 4 },
      { p: turned(lBracket(150, 110, 40), 31), qty: 4 },
      { p: turned(coverPlate(150), 12), qty: 4 },
    ],
  },
  mirror: {
    file: 'showcase-chair-legs.svg', title: 'Sabre chair legs and arm rests (mirrored pairs)',
    items: () => [
      { p: sabreLeg(600), qty: 8 },
      { p: armRest(440), qty: 8 },
    ],
  },
  leftovers: {
    file: 'showcase-leftovers.svg', title: 'Brackets, rings, gussets and bars (sheets of different sizes and shapes)',
    items: () => [
      { p: gusset(240, 160, { inset: 30 }), qty: 10 },
      { p: curvedArm(230, 48, 90), qty: 8 },
      { p: lBracket(220, 160, 50), qty: 10 },
      { p: tBracket(200, 150, 48), qty: 6 },
      { p: flange(170, 60, 6, 126, 12), qty: 6 },
      { p: parallelogram(210, 90, 60), qty: 6 },
      { p: flatBar(340, 50, 3), qty: 8 },
      { p: cornerBrace(160, 118), qty: 8 },
      { p: diamond(110), qty: 6 },
      { p: starKnob(60, 5, 8), qty: 10 },
    ],
  },
  snug: {
    file: 'showcase-jigsaw-coasters.svg', title: 'Jigsaw-piece coasters (snug fits)',
    items: () => [{ p: jigsawCoaster(95, 2.6, 'out'), qty: 20 }, { p: jigsawCoaster(95, 2.6, 'in'), qty: 20 }],
  },
};

// ---------- SVG output ----------
const f = (v) => +v.toFixed(2);
const d = (rings) => rings.map((r) => 'M' + r.map((p) => f(p[0]) + ',' + f(p[1])).join('L') + 'Z').join(' ');
const dOpen = (lines) => lines.map((l) => 'M' + l.map((p) => f(p[0]) + ',' + f(p[1])).join('L')).join(' ');
// catalogue layout: rows of copies, largest parts first
function writeSet(set, dir) {
  const items = set.items();
  const W = 1400, gap = 12;
  let x = 10, y = 10, rowH = 0, maxX = 0;
  const out = [];
  for (const it of items.slice().sort((a, b) => b.p.h - a.p.h)) {
    const pd = d(it.p.rings), ed = it.p.engr.length ? dOpen(it.p.engr) : '';
    for (let k = 0; k < it.qty; k++) {
      if (x + it.p.w > W && x > 10) { x = 10; y += rowH + gap; rowH = 0; }
      const tx = Math.round(x), ty = Math.round(y);
      out.push(`<g transform="translate(${tx} ${ty})"><path d="${pd}" fill="#ddd" fill-rule="evenodd" stroke="#000" stroke-width="0.3"/>${ed ? `<path d="${ed}" fill="none" stroke="#c00" stroke-width="0.3"/>` : ''}</g>`);
      x = tx + Math.ceil(it.p.w) + gap; rowH = Math.max(rowH, Math.ceil(it.p.h)); maxX = Math.max(maxX, x);
    }
  }
  const w = Math.ceil(maxX), h = Math.ceil(y + rowH + 10);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">\n<!-- ${set.title}. Generated by tools/make-showcase.js -->\n${out.join('\n')}\n</svg>\n`;
  fs.writeFileSync(path.resolve(dir, set.file), svg);
  const verts = items.reduce((s, it) => s + it.p.rings.reduce((a, r) => a + r.length, 0), 0);
  const area = items.reduce((s, it) => s + areaOf(it.p) * it.qty, 0);
  return { file: set.file, parts: items.reduce((s, it) => s + it.qty, 0), types: items.length, verts, area: Math.round(area), bytes: svg.length };
}

module.exports = { SETS, writeSet, part, round, offset, union, diff, circle, arc, rect, roundRect, slot, rot, move, smooth, smoothOpen, turned, areaOf, hole,
  gusset, lBracket, curvedArm, cornerBrace, flange, tBracket, pictureFrame, ring, gasket, handWheel, coasterRound, coasterSquare, washer, starKnob, tab, shelf, sidePanel,
  shelfSupport, wedge, diamond, roofGusset, mountPlate, flatBar, parallelogram, coverPlate, pairStrip, sabreLeg, armRest, jigsawCoaster };

if (require.main === module) {
  const dir = path.join(__dirname, '../examples');
  const only = process.argv.slice(2);
  for (const [k, s] of Object.entries(SETS)) {
    if (only.length && !only.includes(k)) continue;
    const r = writeSet(s, dir);
    console.log(`${k.padEnd(10)} ${r.file.padEnd(26)} ${r.parts} parts, ${r.types} types, ${r.verts} outline vertices per copy set, part area ${(r.area / 1e6).toFixed(3)} m², ${(r.bytes / 1024).toFixed(0)} KB`);
  }
}
