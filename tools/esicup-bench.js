/* Runner for the ESICUP strip packing benchmark sets (benchmark/esicup/source/*.json, see
 * benchmark/esicup/README.md): every part must be placed, only the listed angles are allowed, no mirroring,
 * no spacing, no margin; the strip (1000 mm high after scaling) gets as short as possible.
 *
 *   node tools/esicup-bench.js [name|all] [--time=60] [--repeats=1] [--threads=8] [--svg=DIR] [--root=PATH] [--symmetry=off|on]
 *
 * The search is the app's, and it is the search loop of tools/pattern-bench.js (runOne is required from there):
 * a GA population on the main thread, worker threads evaluating individuals, pattern candidates shared with the
 * workers, ruin-and-recreate compaction of every new GA best, stagnation logic. The job is the one the package
 * benchmark/esicup/<name>.zip gives the app (tools/esicup-convert.js: same svg, same importer, same settings and
 * buildJob), with every part type tied to the source polygon it is drawn from.
 *
 * Per run: placed/total, used length, density, the reference mean and best, the gap to the reference mean in
 * points, when the best was found, generations, evaluations, and the validation of the final layout.
 * Density and validation do not use the engine's numbers: they are computed from the source polygons (scaled by the
 * strip height), moved by the placements (mirror, rotate, translate as js/export.js) -- the TRUE outlines.
 * Validation (exact geometry on those outlines with lib/clipper.js, 1 nm integer grid): every part exactly once,
 * all angles in the list, no flips, inside the strip (0 <= y <= 1000, 0 <= x <= sheet length), no two outlines
 * overlapping. Overlaps are printed as they are: depth (twice the largest circle that fits in the overlap, i.e.
 * how far apart the outlines would have to move) and area, in mm / mm2.
 *
 * --svg=DIR      write the best valid-or-not layout per set (highest density, all parts placed) as DIR/<name>.svg
 * --root=PATH    use js/ of another copy of the repo
 * --symmetry=off (default) cfg.symmetry false: the engine keeps each part's rotation list at exactly the listed angles.
 *                The app has no setting for this; with --symmetry=on (what the package does in the app) a part with
 *                a rotational symmetry (a rectangle) gets rotation steps spread over its symmetry period, e.g. 0 and
 *                90 instead of 0 and 180, and the validation reports those angles. */
'use strict';
const path = require('path');
const fs = require('fs');
const HERE = path.join(__dirname, '..');
const PB = require('./pattern-bench.js');     // the search loop (and the worker thread code: its workers run this file)
const C = require('./esicup-convert.js');
const CL = require(path.join(HERE, 'lib/clipper.js'));

const SC = 1e6; // clipper grid: 1 nm

// ---------- true outlines ----------
const rot = (pts, deg) => {
  if (!deg) return pts.map((p) => [p[0], p[1]]);
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return pts.map((p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c]);
};
// one outline per placement: the source polygon (scaled, moved so its box starts at 0,0), mirrored, rotated, moved
function placedOutlines(job, layout) {
  const out = [];
  const base = job.typeItem.map((i) => C.normPts(job.src.items[i].poly));
  for (const sh of layout.sheets) {
    for (const pl of sh.placements) {
      const b = base[pl.t];
      const m = pl.flip ? b.map((p) => [-p[0], p[1]]) : b;
      out.push({ id: pl.id, t: pl.t, angle: pl.angle || 0, flip: !!pl.flip, pts: rot(m, pl.angle).map((p) => [p[0] + pl.x, p[1] + pl.y]) });
    }
  }
  return out;
}
const bbox = (pts) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const p of pts) { if (p[0] < a) a = p[0]; if (p[0] > c) c = p[0]; if (p[1] < b) b = p[1]; if (p[1] > d) d = p[1]; } return { x0: a, y0: b, x1: c, y1: d }; };
const toPath = (pts) => pts.map((p) => ({ X: Math.round(p[0] * SC), Y: Math.round(p[1] * SC) }));
const pathArea = (ps) => ps.reduce((s, p) => s + Math.abs(CL.Clipper.Area(p)), 0) / (SC * SC);

// overlap of two outlines: {area (mm2), depth (mm)}; depth = twice the inradius of the overlap region (erosion search)
function overlap(A, B) {
  const c = new CL.Clipper();
  c.AddPath(toPath(A), CL.PolyType.ptSubject, true);
  c.AddPath(toPath(B), CL.PolyType.ptClip, true);
  const sol = new CL.Paths();
  c.Execute(CL.ClipType.ctIntersection, sol, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
  const area = pathArea(sol);
  if (!(area > 0)) return { area: 0, depth: 0 };
  const eroded = (d) => { const o = new CL.ClipperOffset(2, 0.25 * SC * 1e-3); o.AddPaths(sol, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon); const r = new CL.Paths(); o.Execute(r, -d * SC); return pathArea(r) > 0; };
  let lo = 0, hi = Math.sqrt(area) / 2 + 1e-6; // inradius <= sqrt(area / pi) < this
  for (let i = 0; i < 40 && hi - lo > 1e-7; i++) { const mid = (lo + hi) / 2; if (eroded(mid)) lo = mid; else hi = mid; }
  return { area, depth: 2 * (lo + hi) / 2 };
}

function validate(job, layout, sheetW, sheetH) {
  const src = job.src, allowed = src.angles.map((a) => ((a % 360) + 360) % 360);
  const res = { errors: [], overlaps: [], worstDepth: 0, worstArea: 0, outside: 0 };
  const outs = placedOutlines(job, layout);
  // every part present exactly once, of the right type
  const seen = new Map();
  for (const o of outs) {
    if (!job.instances[o.id] || job.instances[o.id].t !== o.t) res.errors.push(`placement of id ${o.id} has the wrong type`);
    seen.set(o.id, (seen.get(o.id) || 0) + 1);
  }
  for (const i of job.instances) if ((seen.get(i.id) || 0) !== 1) res.errors.push(`part ${i.id} (type ${i.t}) placed ${seen.get(i.id) || 0} times`);
  const unplaced = new Set(layout.unplaced || []);
  if (unplaced.size) res.errors.push(`${unplaced.size} parts not placed`);
  res.placed = outs.length;
  // angles and flips
  res.angles = {};
  for (const o of outs) {
    const a = ((o.angle % 360) + 360) % 360;
    const key = Math.abs(a - Math.round(a)) < 1e-6 ? String(Math.round(a) % 360) : a.toFixed(4);
    res.angles[key] = (res.angles[key] || 0) + 1;
    if (!allowed.some((x) => Math.min(Math.abs(a - x), 360 - Math.abs(a - x)) < 1e-6)) { res.badAngles = (res.badAngles || 0) + 1; res.errors.push(`part ${o.id} (type ${o.t}) at ${a.toFixed(4)} degrees, allowed ${allowed.join('/')}`); }
    if (o.flip) { res.flips = (res.flips || 0) + 1; res.errors.push(`part ${o.id} is mirrored`); }
  }
  // inside the strip
  const boxes = outs.map((o) => bbox(o.pts));
  let minX = Infinity, maxX = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x0); maxX = Math.max(maxX, b.x1);
    res.outside = Math.max(res.outside, -b.x0, -b.y0, b.x1 - sheetW, b.y1 - sheetH);
  }
  if (res.outside > 0) res.errors.push(`outside the strip by up to ${res.outside.toExponential(2)} mm`);
  res.minX = minX; res.maxX = maxX; res.length = outs.length ? maxX - minX : 0;
  // overlaps
  for (let i = 0; i < outs.length; i++) for (let j = 0; j < i; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0) continue;
    const o = overlap(outs[i].pts, outs[j].pts);
    if (o.area > 0) {
      res.overlaps.push({ a: outs[i].id, b: outs[j].id, area: o.area, depth: o.depth });
      res.worstDepth = Math.max(res.worstDepth, o.depth); res.worstArea = Math.max(res.worstArea, o.area);
    }
  }
  res.totalArea = outs.reduce((s, o) => s + job.src.items[job.typeItem[o.t]].area, 0);
  res.density = res.length > 0 ? res.totalArea / (sheetH * res.length) : 0;
  res.valid = !res.errors.length && !res.overlaps.length;
  res.outlines = outs;
  return res;
}
const fmt = (v) => (v === 0 ? '0' : v < 1e-3 ? v.toExponential(2) : v.toFixed(4));
function verdict(v) {
  if (v.valid) return 'VALID';
  // label (not hide) violations that are only grid-size: the engine works on a 1 um grid and places up to a few um beyond contact
  const small = !v.errors.some((e) => !e.startsWith('outside the strip')) && v.worstDepth < 0.01 && v.outside < 0.01;
  const parts = [];
  if (v.overlaps.length) parts.push(`${v.overlaps.length} overlapping pairs, worst depth ${fmt(v.worstDepth)} mm, worst area ${fmt(v.worstArea)} mm2`);
  for (const e of v.errors.slice(0, 3)) parts.push(e);
  if (v.errors.length > 3) parts.push(`+${v.errors.length - 3} more problems`);
  return 'INVALID ' + parts.join('; ') + (small ? ' [all below 10 um: contact-level]' : '');
}

// ---------- svg picture of a layout ----------
function layoutSvg(job, v, sheetH) {
  const colors = (i) => `hsl(${(i * 137.508) % 360},62%,72%)`;
  const W = Math.max(1, Math.ceil(v.maxX + 10)), pad = 10;
  const L = [`<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W + 2 * pad}mm" height="${sheetH + 2 * pad}mm" viewBox="${-pad} ${-pad} ${W + 2 * pad} ${sheetH + 2 * pad}">`,
    `<rect x="0" y="0" width="${W}" height="${sheetH}" fill="#fff" stroke="#999" stroke-width="0.5"/>`,
    `<line x1="${v.maxX.toFixed(3)}" y1="0" x2="${v.maxX.toFixed(3)}" y2="${sheetH}" stroke="#d33" stroke-width="0.5" stroke-dasharray="4 3"/>`];
  for (const o of v.outlines) L.push(`<path d="M${o.pts.map((p) => p[0].toFixed(3) + ',' + p[1].toFixed(3)).join('L')}Z" fill="${colors(o.t)}" stroke="#222" stroke-width="0.4" fill-opacity="0.85"/>`);
  L.push('</svg>', '');
  return L.join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
  const timeS = +opt('time', 60), repeats = +opt('repeats', 1), threads = +opt('threads', 8);
  const root = path.resolve(opt('root', HERE));
  const svgDir = opt('svg', '');
  const symmetry = opt('symmetry', 'off') !== 'on';
  if (svgDir) fs.mkdirSync(svgDir, { recursive: true });
  const which = args.filter((a) => !a.startsWith('--'));
  const names = !which.length || which.includes('all') ? C.NAMES : which;
  for (const n of names) if (!C.NAMES.includes(n)) { console.error('unknown set ' + n + ' (' + C.NAMES.join(', ') + ', all)'); process.exit(1); }
  console.log(`engine ${root}\ntime ${timeS} s per run, ${repeats} repeat(s), ${threads} threads, cfg.symmetry ${symmetry ? 'false (rotation lists exactly as listed)' : 'default (as the app)'}`);
  const rows = [];
  for (const n of names) {
    const src = C.loadSource(n);
    const job = C.jobFor(src, root, { symmetry: symmetry ? false : undefined });
    if (job.problems.length) { console.log(`${n}: JOB PROBLEMS\n  ` + job.problems.join('\n  ')); continue; }
    const ref = C.REF[n];
    const counts = new Array(job.types.length).fill(0);
    for (const i of job.instances) counts[i.t]++;
    const core0 = require(path.join(root, 'js/nest-core.js')).create({ types: job.types, sheets: job.sheets, cfg: job.cfg, seeds: [], counts });
    const nPat = typeof core0.patterns === 'function' ? core0.patterns().length : 0;
    console.log(`\n== ${n}: ${job.instances.length} parts (${job.types.length} part types, ${src.items.length} source items), strip ${src.stripHeight} units = ${src.sheetH} mm (x${src.k.toFixed(6)}), sheet ${src.sheetW} x ${src.sheetH} mm, angles ${src.angles.join('/')}, part area ${(src.area / 1e6).toFixed(4)} m2, patterns found ${nPat}`);
    console.log('  run  placed   used length  density   ref mean  ref best  gap to mean  best at  gens  evals  validation');
    let best = null;
    for (let r = 0; r < repeats; r++) {
      const x = await PB.runOne(root, job, 1000 + r, timeS * 1000, threads);
      const v = validate(job, x.layout, src.sheetW, src.sheetH);
      const complete = x.placed === x.total && v.placed === x.total;
      const dens = complete ? 100 * v.density : NaN;
      const row = { name: n, run: r + 1, placed: x.placed, total: x.total, length: v.length, density: dens, refMean: ref[0], refBest: ref[1], gap: dens - ref[0], bestAt: x.bestAt, gens: x.gens, evals: x.evals, verdict: verdict(v), valid: v.valid, angles: v.angles, engineUtil: 100 * x.util, v };
      rows.push(row);
      if (complete && (!best || v.density > best.v.density)) best = { v, x };
      const cell = (s, w) => String(s).padEnd(w);
      console.log('  ' + [cell(r + 1, 3), cell(`${x.placed}/${x.total}`, 7), cell(v.length.toFixed(2) + ' mm', 12), cell(complete ? dens.toFixed(2) + '%' : 'n/a', 8), cell(ref[0].toFixed(2) + '%', 9), cell(ref[1].toFixed(2) + '%', 9),
        cell(complete ? (row.gap >= 0 ? '+' : '') + row.gap.toFixed(2) : 'n/a', 12), cell(x.bestAt.toFixed(1) + ' s', 8), cell(x.gens, 5), cell(x.evals, 6), row.verdict].join(' '));
      console.log(`       angles used: ${Object.entries(v.angles).map(([a, c]) => `${a} x${c}`).join(', ')}; engine's own material use ${(100 * x.util).toFixed(2)}% (last-sheet used length, not the true outlines)`);
      if (v.overlaps.length) {
        const top = v.overlaps.slice().sort((a, b) => b.depth - a.depth).slice(0, 5);
        console.log('       worst overlaps: ' + top.map((o) => `parts ${o.a}/${o.b} depth ${fmt(o.depth)} mm area ${fmt(o.area)} mm2`).join('; '));
      }
      if (v.errors.length) for (const e of v.errors.slice(0, 5)) console.log('       problem: ' + e);
    }
    if (svgDir && best) fs.writeFileSync(path.join(svgDir, n + '.svg'), layoutSvg(job, best.v, src.sheetH));
    else if (svgDir) console.log('  (no complete layout: no svg written)');
  }
  console.log(`\nsummary (${timeS} s, ${repeats} repeat(s), ${threads} threads)`);
  console.log('set        placed   density  ref mean  ref best  gap to mean  used length   validation');
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  for (const n of names) {
    const rs = rows.filter((r) => r.name === n);
    if (!rs.length) continue;
    const ok = rs.filter((r) => r.placed === r.total);
    const d = ok.length ? mean(ok.map((r) => r.density)) : NaN;
    console.log(`${n.padEnd(10)} ${`${rs[0].placed}/${rs[0].total}`.padEnd(7)}  ${isNaN(d) ? 'n/a'.padEnd(7) : (d.toFixed(2) + '%').padEnd(7)}  ${rs[0].refMean.toFixed(2)}%    ${rs[0].refBest.toFixed(2)}%    ${isNaN(d) ? 'n/a'.padEnd(11) : ((d - rs[0].refMean >= 0 ? '+' : '') + (d - rs[0].refMean).toFixed(2)).padEnd(11)}  ${mean(rs.map((r) => r.length)).toFixed(1).padStart(8)} mm   ${rs.map((r) => r.verdict).join(' | ')}`);
  }
  process.exit(0);
}
if (require.main === module) main();
else module.exports = { validate, verdict, placedOutlines, layoutSvg };
