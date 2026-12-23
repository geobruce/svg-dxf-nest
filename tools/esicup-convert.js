/* ESICUP strip packing benchmark sets -> files the app can open.
 *
 *   node tools/esicup-convert.js [name|all] [--no-verify]
 *
 * Reads benchmark/esicup/source/<name>.json (the sparrow data/input copies of the ESICUP datasets: strip
 * height, items with demand, allowed rotation angles, simple polygons) and writes, under benchmark/esicup/:
 *   <name>.svg  every copy of every part side by side with gaps (not nested), original orientation,
 *               scaled so the strip height is exactly 1000 mm (the sets use arbitrary units)
 *   <name>.zip  a debug package (js/zip.js) for index.html?package=benchmark/esicup/<name>.zip: settings,
 *               one plain sheet (h = 1000, w = long enough), the svg as its source. No layout.
 * Then it verifies, through the app's own import code (js/import-svg.js, js/shapes.js), that part count,
 * type count, area and outlines of the svg match the source.
 *
 * Also a module: tools/esicup-bench.js takes the settings, the scale and the job from here. */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'benchmark', 'esicup');
const STRIP_MM = 1000;       // the strip height after scaling
const ROW_MAX = 8000;        // mm: the svg wraps to a new row beyond this width
const GAP = 30;              // mm between copies in the svg

const NAMES = ['albano', 'blaz1', 'dagli', 'fu', 'jakobs1', 'jakobs2', 'mao', 'marques', 'shapes0', 'shapes1', 'shirts', 'swim', 'trousers'];

// percent: mean of sparrow's 100 runs (20 min, 3 threads) / best ever published. https://arxiv.org/html/2509.13329v3
// (blaz1 is called SHAPES2 in the paper)
const REF = {
  albano: [89.47, 89.82], dagli: [89.26, 90.17], fu: [92.24, 92.41], jakobs1: [89.09, 89.26], jakobs2: [84.77, 87.73],
  mao: [86.14, 86.87], marques: [90.93, 92.02], shapes0: [68.60, 69.98], shapes1: [75.69, 76.73], blaz1: [84.68, 86.23],
  shirts: [89.66, 90.92], swim: [78.26, 79.83], trousers: [91.73, 92.62],
};

function loadSource(name) {
  const j = JSON.parse(fs.readFileSync(path.join(DIR, 'source', name + '.json'), 'utf8'));
  const lists = new Set(j.items.map((i) => JSON.stringify(i.orientation.rotation.angles)));
  if (lists.size !== 1) throw new Error(name + ': several angle lists');
  const angles = j.items[0].orientation.rotation.angles.slice();
  const n = angles.length;
  if (!angles.every((a, i) => Math.abs(a - (360 / n) * i) < 1e-9)) throw new Error(name + ': angles are not an even spread from 0: ' + angles);
  if (j.items.some((i) => i.orientation.rotation.mode !== 'discrete' || i.shape.type !== 'simple_polygon')) throw new Error(name + ': unexpected format');
  const k = STRIP_MM / j.strip_height;
  const polyArea = (p) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s / 2); };
  // the source rings repeat the first point at the end: drop it
  const open = (d) => { const a = d[0], b = d[d.length - 1]; return a[0] === b[0] && a[1] === b[1] ? d.slice(0, -1) : d; };
  const items = j.items.map((it) => { const d = open(it.shape.data); return { id: it.id, demand: it.demand, poly: d.map((q) => [q[0] * k, q[1] * k]), srcPoly: d, area: polyArea(d) * k * k }; });
  const total = items.reduce((s, i) => s + i.demand, 0);
  const area = items.reduce((s, i) => s + i.demand * i.area, 0);
  const sheetW = Math.ceil(area / (STRIP_MM * 0.5) / 100) * 100; // enough for 50 % material use
  const src = { name, stripHeight: j.strip_height, k, angles, rotations: n, items, total, area, sheetW, sheetH: STRIP_MM, dec: 4 };
  src.classes = classCount(items);
  // 4 decimals unless the importer then splits copies of one part into several types (its signature rounds the
  // area to 0.05 mm2: a copy whose area sits exactly on a rounding edge, as 233.3333 x 250, may fall either way)
  for (const dec of [4, 5, 6]) {
    src.dec = dec;
    if (importSvg(svgFor(src)).parts.length === src.classes) break;
  }
  return src;
}
// number of different parts among the items: equal up to a turn by 90 degrees (what the importer merges)
function classCount(items) {
  const N = items.map((it) => normPts(it.poly)), cls = items.map((_, i) => i);
  const find = (i) => (cls[i] === i ? i : (cls[i] = find(cls[i])));
  for (let i = 0; i < items.length; i++) for (let j = 0; j < i; j++) {
    if (find(i) === find(j) || Math.abs(items[i].area - items[j].area) > 1e-4 * items[i].area) continue;
    for (const a of [0, 90, 180, 270]) if (samePoly(normPts(turnPts(N[i], a)), N[j], 0.02)) { cls[find(i)] = find(j); break; }
  }
  return new Set(items.map((_, i) => find(i))).size;
}

// DEFAULTS of js/app.js, read from the file so "the rest as DEFAULTS" stays true
function appDefaults() {
  const t = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  const m = /const DEFAULTS = (\{[\s\S]*?\n  \});/.exec(t);
  if (!m) throw new Error('DEFAULTS not found in js/app.js');
  // the number of workers depends on the device: a fixed one here (8 cores, 4 GB: 2 workers)
  return new Function('cores', 'navigator', 'matchMedia', 'Allocator', 'return ' + m[1])(8, { deviceMemory: 4 }, () => ({ matches: false }), require('../js/allocator'));
}

/* The settings of a set. Everything else is the app's DEFAULTS. Angles: the benchmark allows only the listed
 * ones, so edgeAlign (adds hull-edge angles), preRotate (starts at the smallest box angle) and fillAngles
 * (fine angles for parts with many copies) are off; allRotations and edgeMatch are off in DEFAULTS. */
function settingsFor(src) {
  return Object.assign(appDefaults(), {
    spacing: 0, margin: 0, placement: 'gravity', rotations: src.rotations, allowMirror: false, seedDrawn: false,
    patterns: true, sets: true, trueShape: true, tolerance: 0.1, keepoutGap: null,
    edgeAlign: false, preRotate: false, fillAngles: false, allRotations: false, edgeMatch: false,
  });
}

// the cfg the app's jobCfg() builds from those settings
function cfgFor(settings) {
  const autoKeepout = Math.max(+settings.spacing || 0, +settings.margin || 0);
  return {
    spacing: +settings.spacing || 0, margin: +settings.margin || 0, rotations: Math.max(1, settings.rotations | 0),
    trueShape: settings.trueShape, partInPart: settings.partInPart, tolerance: Math.max(0, +settings.tolerance || 0),
    placement: settings.placement, allRotations: settings.allRotations, snug: settings.snug, sets: settings.sets !== false, preRotate: settings.preRotate !== false, largestFirst: !!settings.largestFirst,
    edgeAlign: !!settings.edgeAlign, edgeMatch: !!settings.edgeMatch, seedDrawn: settings.seedDrawn !== false, patterns: settings.patterns !== false,
    keepoutGap: settings.keepoutGap != null && settings.keepoutGap >= 0 ? +settings.keepoutGap : autoKeepout,
  };
}

const rD = (v, dec) => { const m = Math.pow(10, dec); return Math.round(v * m) / m; };

// the svg: every copy once, in rows, original orientation (y as in the source)
function svgFor(src, dec) {
  dec = dec || src.dec || 4;
  const r4 = (v) => rD(v, dec), f4 = (v) => r4(v).toString();
  const body = [];
  let x = 0, y = 0, rowH = 0, maxX = 0;
  for (const it of src.items) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of it.poly) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
    const w = x1 - x0, h = y1 - y0;
    for (let c = 0; c < it.demand; c++) {
      if (x > 0 && x + w > ROW_MAX) { y += rowH + GAP; x = 0; rowH = 0; }
      // relative coordinates and offset rounded separately: every copy of an item is the same ring to 1e-12, so the
      // importer's rounded signature (area, perimeter, box) cannot split copies of one part into two types
      const ox = r4(x), oy = r4(y);
      const d = 'M' + it.poly.map((q) => f4(r4(q[0] - x0) + ox) + ',' + f4(r4(q[1] - y0) + oy)).join('L') + 'Z';
      body.push(`<path d="${d}"/>`);
      x += w + GAP; maxX = Math.max(maxX, x - GAP); rowH = Math.max(rowH, h);
    }
  }
  const W = maxX, H = y + rowH;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f4(W)}mm" height="${f4(H)}mm" viewBox="0 0 ${f4(W)} ${f4(H)}">`,
    `<g fill="none" stroke="#000" stroke-width="0.3">`,
    ...body,
    '</g>', '</svg>', '',
  ].join('\n');
}

function packageFor(src, svg) {
  const Zip = require(path.join(ROOT, 'js/zip.js'));
  const settings = settingsFor(src);
  delete settings.workers; // a machine setting: the package does not carry it (the app skips it anyway)
  const dbg = {
    app: 'SVG/DXF Nest', note: `ESICUP ${src.name}: strip packing, strip height ${src.stripHeight} units scaled to ${STRIP_MM} mm, allowed angles ${src.angles.join(', ')}`,
    mode: 'advanced', settings,
    sheets: [{ w: src.sheetW, h: src.sheetH, qty: 1, grain: null, noCutZones: 'none' }],
    files: [{ name: src.name + '.svg', options: { nested: 'separate', outerAsSheet: false, texts: 'drop' } }],
  };
  return Zip.bytes([
    { name: 'debug.json', data: JSON.stringify(dbg, null, 1) },
    { name: 'sources/' + src.name + '.svg', data: svg },
  ]);
}

// the importer, as js/app.js importText + partsFromRaw (settings.merge on)
function importSvg(text) {
  global.DOMParser = require(path.join(ROOT, 'test/fixtures/mini-dom.js')).DOMParser;
  const parseSVG = require(path.join(ROOT, 'js/import-svg.js'));
  const Shapes = require(path.join(ROOT, 'js/shapes.js'));
  const raw = parseSVG(text, { tolerance: 0.05, unitlessMM: parseFloat(appDefaults().svgUnits) });
  const r = Shapes.buildParts(raw.contours, { joinTolerance: 0.05, nested: 'separate', outerAsSheet: false, texts: null });
  return { raw, parts: Shapes.mergeIdentical(r.parts), pieces: r.parts.length, sheet: r.sheet || null };
}

// outline helpers (the shape of the source against the importer's part)
const normPts = (pts) => { let x0 = Infinity, y0 = Infinity; for (const q of pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); } return pts.map((q) => [q[0] - x0, q[1] - y0]); };
const turnPts = (pts, a) => pts.map(([x, y]) => (a === 90 ? [-y, x] : a === 180 ? [-x, -y] : a === 270 ? [y, -x] : [x, y]));
// same corners (any start, any direction), within tol mm
function samePoly(A, B, tol) {
  if (A.length !== B.length) return false;
  const close = (p, q) => Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol;
  const n = A.length;
  for (let st = 0; st < n; st++) {
    if (A.every((p, j) => close(p, B[(st + j) % n])) || A.every((p, j) => close(p, B[(st - j + n * 2) % n]))) return true;
  }
  return false;
}

/* The engine job, as the app builds it from the package: the svg goes through the app's importer (parts merged by
 * Shapes.mergeIdentical, in its order), then buildJob() of js/app.js (types, one plain sheet, instances with their
 * orientation counts). Each part type is also matched to the source item it is drawn from (src.items), and every
 * source item must be a copy of one type turned by an allowed angle (so merging copies that the importer found
 * identical does not loosen the rotation rule). job.typeItem[t] = the source item whose outline type t is. */
function jobFor(src, root, opts) {
  root = root || ROOT;
  opts = opts || {};
  const GA = require(path.join(root, 'js/ga.js'));
  const settings = settingsFor(src), cfg = cfgFor(settings);
  // opts.symmetry === false: cfg.symmetry false. The engine then keeps the part's rotation list at exactly the angles
  // given. The app has no setting for it (see the note in benchmark/esicup/README.md): without it, a part with a
  // rotational symmetry (a rectangle) gets the rotation steps spread over its symmetry period, e.g. 0 and 90 instead of 0 and 180.
  if (opts.symmetry === false) cfg.symmetry = false;
  const imp = importSvg(svgFor(src));
  const parts = imp.parts;
  const itemN = src.items.map((it) => normPts(it.poly));
  const typeN = parts.map((p) => normPts(p.outer));
  const typeItem = new Array(parts.length).fill(-1), demand = new Array(parts.length).fill(0), problems = [];
  const allowed = new Set(src.angles.map((a) => ((a % 360) + 360) % 360));
  src.items.forEach((it, i) => {
    let found = false;
    for (let t = 0; t < parts.length && !found; t++) {
      if (Math.abs(parts[t].area - it.area) > 2e-5 * it.area) continue;
      for (const a of [0, 90, 180, 270]) {
        if (!samePoly(normPts(turnPts(typeN[t], a)), itemN[i], 0.02)) continue;
        // item i = type t turned by a (type t = item i turned by -a): a is a rotation the part may take
        if (!allowed.has(a)) problems.push(`item ${it.id} is part type ${t} turned by ${a} degrees, which is not an allowed angle: merging them loosens the rotation rule`);
        demand[t] += it.demand; found = true;
        if (a === 0 && typeItem[t] < 0) typeItem[t] = i;
        break;
      }
    }
    if (!found) problems.push(`item ${it.id} matches no part type`);
  });
  parts.forEach((p, t) => { if (typeItem[t] < 0) problems.push(`part type ${t} has no source item with the same outline`); if (demand[t] !== p.qty) problems.push(`part type ${t}: qty ${p.qty}, demand of its items ${demand[t]}`); });
  const types = parts.map((p) => ({ rings: [p.outer].concat(p.holes), area: p.area }));
  const sheetDefs = [{ w: src.sheetW, h: src.sheetH, qty: 1 }];
  const sheets = [{ rings: [[[0, 0], [src.sheetW, 0], [src.sheetW, src.sheetH], [0, src.sheetH]]], area: src.sheetW * src.sheetH, bbW: src.sheetW, bbH: src.sheetH }];
  const instances = [];
  parts.forEach((p, t) => {
    const nOri = GA.orientationCount(types[t].orient || null, cfg.rotations, types[t].rings, cfg.edgeAlign, GA.symmetryOpts(cfg));
    for (let k = 0; k < p.qty; k++) instances.push({ id: instances.length, t, area: p.area, nOri });
  });
  return { types, sheets, sheetDefs, queue: [0], instances, cfg, parts, seeds: [], src, settings, typeItem, problems };
}

function verify(src, svg, zipBytes) {
  const out = [];
  const bad = (m) => out.push('FAIL ' + m);
  const imp = importSvg(svg);
  const pieces = imp.parts.reduce((s, p) => s + p.qty, 0);
  const area = imp.parts.reduce((s, p) => s + p.qty * p.area, 0);
  if (imp.pieces !== src.total || pieces !== src.total) bad(`parts ${pieces} (pieces ${imp.pieces}), source ${src.total}`);
  if (Math.abs(area - src.area) > 2e-5 * src.area) bad(`area ${area} vs source ${src.area}`);
  if (imp.sheet) bad('import found a sheet outline');
  const J = jobFor(src);
  for (const m of J.problems) bad(m);
  J.typeItem.forEach((i, t) => {
    const it = src.items[i], p = J.parts[t];
    if (it && Math.abs(p.area - it.area) > 2e-5 * it.area) bad(`type ${t}: area ${p.area} vs ${it.area}`);
  });
  // the package
  const Zip = require(path.join(ROOT, 'js/zip.js'));
  return Zip.read(zipBytes).then((entries) => {
    const by = new Map(entries.map((e) => [e.name, Buffer.from(e.data).toString('utf8')]));
    const dbg = JSON.parse(by.get('debug.json') || 'null');
    if (!dbg) bad('package: no debug.json');
    else {
      if (by.get('sources/' + src.name + '.svg') !== svg) bad('package: source svg differs');
      if (!dbg.files || dbg.files[0].name !== src.name + '.svg') bad('package: files');
      const sh = dbg.sheets[0];
      if (imp.parts.length !== src.classes) bad(`part types ${imp.parts.length}, expected ${src.classes} (different parts among the source items)`);
      if (sh.h !== STRIP_MM || sh.w !== src.sheetW || sh.qty !== 1) bad('package: sheet');
      if (dbg.settings.rotations !== src.angles.length) bad('package: rotations');
      const nori = new Set(J.instances.map((i) => i.nOri));
      out.push(`ok: ${pieces} parts, ${imp.parts.length} part types (source items ${src.items.length}), area ${(area / 1e6).toFixed(4)} m2 (source ${(src.area / 1e6).toFixed(4)}), sheet ${sh.w} x ${sh.h}, rotations ${dbg.settings.rotations}, orientation counts ${[...nori].join('/')}`);
    }
    return out;
  });
}

async function main() {
  const args = process.argv.slice(2);
  const which = args.filter((a) => !a.startsWith('--'));
  const names = !which.length || which.includes('all') ? NAMES : which;
  let fail = 0;
  for (const n of names) {
    if (!NAMES.includes(n)) { console.error('unknown set ' + n + ' (' + NAMES.join(', ') + ', all)'); process.exit(1); }
    const src = loadSource(n);
    const svg = svgFor(src), zip = packageFor(src, svg);
    fs.writeFileSync(path.join(DIR, n + '.svg'), svg);
    fs.writeFileSync(path.join(DIR, n + '.zip'), zip);
    let res = ['(not verified)'];
    if (!args.includes('--no-verify')) res = await verify(src, svg, zip);
    if (res.some((r) => r.startsWith('FAIL'))) fail++;
    console.log(`${n.padEnd(9)} svg ${(svg.length / 1024).toFixed(0)} kB, zip ${(zip.length / 1024).toFixed(0)} kB  scale ${src.k.toFixed(6)} mm/unit, ${src.dec} decimals`);
    for (const r of res) console.log('    ' + r);
  }
  process.exit(fail ? 1 : 0);
}
if (require.main === module) main();
else module.exports = { normPts, turnPts, NAMES, REF, STRIP_MM, DIR, loadSource, appDefaults, settingsFor, cfgFor, svgFor, packageFor, importSvg, jobFor };
