/* UI: import, part/sheet lists, settings, worker pool + GA driver, live view, export. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const cores = navigator.hardwareConcurrency || 4;
  // translated text (js/i18n.js + js/i18n/*.js); the English table holds the original wording
  const T = (k, v, l) => (window.I18n ? I18n.t(k, v, l) : k);
  // undo / redo labels are kept as {k, v}: shown in the current language, String() gives the English text
  const HL = (k, v) => ({ k, v, toString() { return T(k, v, 'en'); } });
  const labelText = (l) => (l && l.k ? T(l.k, l.v) : String(l));

  // ---------- state ----------
  const crashes = []; let crashAsked = 0; // errors nobody caught, for "Report a problem"
  const DEFAULTS = {
    spacing: 10, margin: 20, rotations: 4, freeRotation: false, placement: 'auto', trueShape: true, partInPart: true, allRotations: false,
    workers: Allocator.defaultWorkers(cores, navigator.deviceMemory, matchMedia('(pointer: coarse)').matches), population: 10, mutation: 10, tolerance: 0.3, svgUnits: '0.2645833333',
    merge: true, live: true, fillAngles: true, snug: false, sets: true, sepHoles: false, sepSmartSwap: false, sepFine: false, sepSets: false, sepGoal: false, geometrySeed: false, globalRepair: false, progressive: false, clipper2: false, shareNfp: false, persistentRepair: false, sheetFill: true, debugMode: false, fillHoles: true, preRotate: true, seedDrawn: false, patterns: true, sparrow: true, largestFirst: false, edgeAlign: true, edgeMatch: false, allowMirror: false,
    cutMode: 'off', cutGap: 2, skelGrid: 0, skelMax: 0, skelGap: 1, skelThin: false, thinTarget: 150, exportKeepouts: false, exportCuts: true, exportTexts: true, exportLabels: true, exportLocked: true, exportList: true,
    units: 'mm', exportInches: false,
    offcutMin: 250, // both sides of a leftover must be at least this long to count as an offcut
    keepoutGap: null, // clearance between parts and no-cut zones; null = auto: max(part spacing, edge margin)
  };
  // every visit starts with these settings and the sheet below; only materials saved by name are kept in the browser (js/materials.js)
  let settings = Object.assign({}, DEFAULTS);
  if (new URLSearchParams(location.search).get('debug') === '1') settings.debugMode = true; // debug mode (measure functions, profiler panel): ?debug=1
  Units.set(settings.units);
  settings.units = Units.get();
  // imported shapes: {id, name, file, outer, holes, extras, w, h, area, qty, baseQty, isSheet, color,
  //   orient?: {rotations, flip, grain}, grain? (shape sheets), placed? (derived), fitWhy? (derived), oriOpen?}
  let items = [];
  // koMode (no-cut zones): 'none' | 'auto' (fixture zones only) | 'manual' (everything drawn + fixtures).
  // Sheets saved before the mode existed: 'manual' if they have keepouts, else 'none'.
  const KO_MODES = ['none', 'auto', 'manual'];
  const koModeOf = (h) => (KO_MODES.includes(h.koMode) ? h.koMode : (h.keepouts && h.keepouts.length ? 'manual' : 'none'));
  const FIRST_SHEET = { id: 'r1', w: 1000, h: 500, qty: 1, grain: null, koMode: 'none' };
  let rectSheets = [Object.assign({}, FIRST_SHEET)];
  let locks = []; // parts locked in place (js/locks.js)
  // guided steps (session only)
  let clearancesOk = false, exportedOnce = false;
  let nextId = 1;
  let run = null;   // running job (null while idle or paused)
  // a paused search: {run, sig}. The run object keeps the job, the GA population with its fitness values,
  // the compaction state and the elapsed time; only the workers are gone. sig = job signature at pause
  // time: Resume is only possible while the job still has the same signature.
  let paused = null;
  let best = null;  // {layout, lookup, job}
  const prevNests = []; // earlier results kept by "Nest leftovers": {id, label, summary, time, layout, lookup, job}
  let prevSeq = 0;

  const colorFor = (i) => `hsl(${(i * 137.508) % 360},62%,${62 + (i % 3) * 6}%)`;

  // ---------- settings UI ----------
  const CUT_FIELDS = ['cutMode', 'cutGap', 'skelGrid', 'skelMax', 'skelGap', 'skelThin', 'thinTarget'];
  const OUTPUT_FIELDS = ['exportKeepouts', 'exportCuts', 'exportInches', 'exportTexts', 'exportLabels', 'exportLocked', 'exportList'];
  // length settings are stored in mm; the value is the input step in mm
  const LEN_FIELDS = { spacing: 0.1, margin: 0.1, keepoutGap: 0.1, offcutMin: 10, tolerance: 0.05, cutGap: 0.5, skelGrid: 5, skelMax: 5, skelGap: 0.5, thinTarget: 5 };
  const OPTIONAL_LEN = ['keepoutGap']; // blank = automatic
  const autoKeepoutGap = () => Math.max(+settings.spacing || 0, +settings.margin || 0);
  const fields = ['units', 'spacing', 'margin', 'keepoutGap', 'offcutMin','rotations', 'freeRotation', 'allowMirror', 'placement', 'trueShape', 'partInPart', 'snug', 'sets', 'fillHoles', 'preRotate', 'seedDrawn', 'patterns', 'sparrow', 'allRotations', 'largestFirst', 'edgeAlign', 'edgeMatch', 'workers', 'population', 'mutation', 'tolerance', 'svgUnits', 'merge', 'live', 'fillAngles', 'sepHoles', 'sepSmartSwap', 'sepFine', 'sepSets', 'sepGoal', 'geometrySeed', 'globalRepair', 'progressive', 'clipper2', 'shareNfp', 'persistentRepair', 'sheetFill', 'debugMode'].concat(CUT_FIELDS, OUTPUT_FIELDS);
  const NO_CHECK = ['live', 'fillHoles', 'svgUnits', 'merge', 'sparrow', 'sepHoles', 'sepSmartSwap', 'sepFine', 'sepSets', 'sepGoal', 'geometrySeed', 'globalRepair', 'progressive', 'clipper2', 'shareNfp', 'persistentRepair', 'sheetFill', 'debugMode', 'workers', 'population', 'mutation', 'largestFirst', 'edgeMatch'].concat(CUT_FIELDS, OUTPUT_FIELDS);
  // show a stored setting in its input (lengths in the display unit)
  function showField(f) {
    const el = $(f);
    if (el.type === 'checkbox') el.checked = !!settings[f];
    else if (f in LEN_FIELDS) {
      const v = settings[f];
      el.value = OPTIONAL_LEN.includes(f) && (v == null || !isFinite(v)) ? '' : Units.inp(v, f === 'tolerance' ? 3 : 2);
      el.step = Units.step(LEN_FIELDS[f]);
    }
    else el.value = settings[f];
    if (f === 'freeRotation') $('rotations').disabled = !!settings[f]; // any angle: the number does not count
    if (f === 'keepoutGap' || f === 'spacing' || f === 'margin') $('keepoutGap').placeholder = T('auto') + ': ' + Units.inp(autoKeepoutGap(), 2);
  }
  for (const f of fields) {
    const el = $(f);
    showField(f);
    el.addEventListener('change', () => {
      if (f === 'units') { setUnits(el.value); return; }
      settings[f] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (f in LEN_FIELDS ? Units.parse(el.value) : parseFloat(el.value)) : el.value;
      if (OPTIONAL_LEN.includes(f) && !(settings[f] >= 0)) settings[f] = null; // blank = automatic
      if (f === 'spacing' || f === 'margin') showField('keepoutGap'); // refresh the "auto" hint
      commit(HL('hist.setting', { name: fieldLabel(el) }), 'set:' + f);
      updateSteps();
      if (CUT_FIELDS.includes(f)) { recomputeCuts(); return; }
      if (OUTPUT_FIELDS.includes(f)) return;
      if (f === 'debugMode') { applyDebug(); return; } // (takes effect with the next start)
      if (!['live', 'svgUnits', 'merge'].includes(f)) restartNeeded();
      if (f === 'freeRotation') showField(f);
      if (f === 'freeRotation' || f === 'rotations') renderLists(true); // ("Default (...)" of the parts)
      if (f === 'allowMirror') renderLists(true); // the mirror buttons of the rows follow the global setting
      if (!NO_CHECK.includes(f)) scheduleCheck();
    });
  }
  $('cores').textContent = cores;
  // the plain-text name of a settings field, for the undo labels (the text of its <label> without units or notes)
  function fieldLabel(el) {
    const l = el.closest('label');
    let txt = '';
    if (l) {
      const c = l.cloneNode(true);
      for (const x of c.querySelectorAll('.unit, .muted, input, select')) x.remove();
      txt = c.textContent.replace(/\s+/g, ' ').trim();
    }
    return txt || el.id;
  }

  // mm / in toggle in the top bar (drives the hidden #units select)
  const unitBtns = [...document.querySelectorAll('.unit-toggle [data-unit]')];
  function paintUnitToggle() { for (const b of unitBtns) { const on = b.dataset.unit === Units.get(); b.classList.toggle('on', on); b.setAttribute('aria-checked', on); } }
  for (const b of unitBtns) b.addEventListener('click', () => { if (b.dataset.unit !== Units.get()) setUnits(b.dataset.unit); });
  paintUnitToggle();

  // switch the display unit: nothing stored changes, only what is shown and typed
  function setUnits(u) {
    const f = $('addSheet');
    // the add-sheet form holds typed text, so carry it over through mm
    const w = Units.parse(f.w.value), h = Units.parse(f.h.value);
    Units.set(u);
    settings.units = Units.get();
    $('units').value = settings.units;
    paintUnitToggle();
    f.w.value = isFinite(w) ? Units.inp(w, 2) : ''; f.h.value = isFinite(h) ? Units.inp(h, 2) : '';
    refreshUnitUI();
  }
  function refreshUnitUI() {
    Units.applyLabels(document);
    drawRestart();
    for (const k of Object.keys(LEN_FIELDS)) showField(k);
    if (SheetEditor.isOpen()) SheetEditor.refreshUnits();
    renderLists(true);
    renderPrev();
    updateCutInfo();
  }

  // ---------- import ----------
  function readFile(file) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(file); });
  }

  const isZipFile = (f) => /\.zip$/i.test(f.name || '') || f.type === 'application/zip';
  async function importFiles(files) {
    const zip = files.find(isZipFile); // a debug package: reopen the situation instead of importing a drawing
    if (zip) { await openDebugPackage(zip); files = files.filter((f) => f !== zip); if (!files.length) return; }
    let added = 0, msgs = [];
    const first = !items.length && !activeJob.name; // (the first shapes of a job without a name)
    const before = new Set(items.map((x) => x.id)), hadResult = !!(best || run || paused);
    const flagged = []; // sources with errors or warnings from the geometry check
    const srcs = [], timed = []; // timed: quantities read from file names
    for (const file of files) {
      try {
        const text = await readFile(file);
        const n = importText(file.name, text);
        added += n.parts;
        if (n.dropped) msgs.push(T('toast.openLines', { n: n.dropped, file: file.name }));
        const solids = n.src && n.src.raw.report && n.src.raw.report.skipped || {};
        if (!n.parts) msgs.push(T(['3DSOLID', 'BODY', 'REGION', 'SURFACE', 'MESH'].some((k) => solids[k]) ? 'toast.solids' : 'toast.noShapes', { file: file.name }));
        if (n.src) srcs.push(n.src);
        if (n.times) timed.push(n.times);
        if (n.src && ImportPanel.status(n.src).problems) flagged.push(n.src);
      } catch (e) {
        console.error(e);
        msgs.push(T('toast.readFail', { file: file.name, msg: e.message }));
      }
    }
    if (first && srcs.length === 1) activeJob.name = baseName(srcs[0].name).slice(0, 60); // one file: the job is called after it
    if (hadResult) for (const it of items) if (!before.has(it.id)) it.fresh = true;
    renderLists();
    if (srcs.length || added) commit(files.length === 1 ? HL('hist.import1', { name: files[0].name }) : HL('hist.importN', { n: files.length }));
    if (run && added) { start(); msgs.push(T('toast.restartedWith')); }
    if (flagged.length) msgs.push(flagged.length === 1 ? T('toast.geomOne') : T('toast.geomMany', { n: flagged.length }));
    if (timed.length) msgs.push(timed.length === 1 ? T('toast.nameQty', { q: timed[0] }) : T('toast.nameQtyN', { n: timed.length }));
    toast([T('toast.imported', { n: added })].concat(msgs).join(' '));
    // one file at a time: repair the drawing first (if the check found problems), then ask how it is
    // meant (sheet outline, shapes inside holes, texts), since that is only clear once the outlines are closed
    const queue = srcs.filter((s) => flagged.includes(s) || hasQuestions(s));
    // several files: one dialog with a picture of each, one answer for all, and the choice of separate jobs
    if (srcs.length > 1 && (queue.length > 1 || ImportOptions.materials(srcs.map((s) => s.name)))) { askMany(srcs); return; }
    const nextFile = () => {
      const s = queue.shift();
      if (!s || !sources.has(s.id)) { if (s) nextFile(); return; }
      const ask = () => { if (sources.has(s.id) && hasQuestions(s)) askOptions(s, nextFile); else nextFile(); };
      if (flagged.includes(s)) openImportPanel(s, ask); else ask();
    };
    nextFile();
  }

  // ---- import sources: the raw drawing of each imported file is kept so the geometry check can repair it ----
  // id -> {id, name, raw, hist: [earlier raws], issues, stats, gapTol?, opts, optsAsked?, nestInfo, colorBase}
  //   opts: how the drawing is read: {nested: 'separate' | 'keep', outerAsSheet: bool, texts: 'info' | 'drop'}
  //         noSheet: the user removed the sheet read from the outer outline (the parts inside it stay parts)
  //   colorBase: part type i of this file is drawn in colorFor(colorBase + i) (preview and parts list)
  const sources = new Map();
  let nextSrc = 1;
  const baseName = (name) => name.replace(/\.(svg|dxf|nsp)$/i, '');
  const textCount = (raw) => (raw.texts && raw.texts.length ? (raw.report && raw.report.texts) || raw.texts.length : 0);
  const defaultOpts = (raw) => ({ nested: 'separate', outerAsSheet: false, together: 'apart', texts: textCount(raw) ? 'info' : 'drop' });
  const sameOpts = (a, b) => a.nested === b.nested && !!a.outerAsSheet === !!b.outerAsSheet && (a.together || 'apart') === (b.together || 'apart') && a.texts === b.texts && rolesKey(a) === rolesKey(b);
  // roles: what the lines of a layer are ({layer: 'cut' | 'op' | 'info' | 'drop'}), only where the user chose it (Shapes.layerRoles)
  const rolesKey = (o) => JSON.stringify(Object.entries((o && o.roles) || {}).sort((x, y) => (x[0] < y[0] ? -1 : 1)));
  // other answers for a file: a sheet that was removed stays away as long as the outline is still "the sheet"
  const newOpts = (ans, old) => Object.assign({ nested: ans.nested, outerAsSheet: ans.outerAsSheet, together: ans.together || 'apart', texts: ans.texts }, old.noSheet && ans.outerAsSheet ? { noSheet: true } : {}, ans.roles && Object.keys(ans.roles).length ? { roles: Object.assign({}, ans.roles) } : {});
  // nested: 'separate' (shapes inside holes are their own parts) | 'keep' (each outline stays whole)
  // together: 'apart' | 'groups' (the shapes of a group in the drawing are one part) | 'all' (the whole drawing is one part)
  // outerAsSheet: the one outline around everything becomes a shape sheet; texts: 'info' keeps them on the parts
  function interpret(raw, opts) {
    const layers = Shapes.layerRoles(raw.contours, opts.roles);
    const r = Shapes.buildParts(raw.contours, { roles: Object.fromEntries(layers.map((l) => [l.layer, l.role])), joinTolerance: 0.05, nested: opts.nested || 'separate', outerAsSheet: !!opts.outerAsSheet, together: opts.together, texts: opts.texts === 'info' ? raw.texts : null });
    // part type of every piece, as mergeIdentical groups them (first appearance; mirror images apart)
    const cls = settings.merge ? Shapes.classify(r.parts) : null;
    r.parts.forEach((p, i) => { p.ti = cls ? cls[i].k : i; });
    r.types = cls ? new Set(cls.map((c) => c.k)).size : r.parts.length;
    r.layers = layers;
    return r;
  }
  function partsFromRaw(raw, opts) {
    const r = interpret(raw, opts);
    let parts = r.parts;
    if (settings.merge) parts = Shapes.mergeIdentical(parts); else parts.forEach((p) => { p.qty = 1; p.drawn = p.origin ? [[p.origin[0], p.origin[1], 0]] : null; });
    return { parts, dropped: r.droppedOpen, nestInfo: r.nested, sheet: (!opts.noSheet && r.sheet) || null };
  }
  // questions the options dialog would ask for this file
  const hasQuestions = (src) => !!(src.nestInfo && (src.nestInfo.single || src.nestInfo.inHoles || src.nestInfo.groups)) || textCount(src.raw) > 0 || Shapes.layerRoles(src.raw.contours).length > 1;

  // what the options dialog needs to know about one file
  function optionsInfo(src, isSheet) {
    const initial = Object.assign({}, src.opts);
    // the outer outline is a part unless the user says it is the sheet
    if (!src.optsAsked) initial.outerAsSheet = !!isSheet;
    let cache = new Map(), of = src.raw;
    const base = baseName(src.name);
    return {
      name: src.name, current: src.opts, initial, texts: textCount(src.raw),
      build: (o) => { if (of !== src.raw) { cache = new Map(); of = src.raw; } const k = [o.nested, !!o.outerAsSheet, o.together, o.texts, rolesKey(o)].join('|'); if (!cache.has(k)) cache.set(k, interpret(src.raw, o)); return cache.get(k); },
      color: (ti) => colorFor(src.colorBase + ti),
      partName: (ti, types) => (types > 1 ? `${base} #${ti + 1}` : base),
    };
  }
  // preview of the file with the questions that apply (sheet outline, shapes inside holes, texts)
  function askOptions(src, done) {
    ImportOptions.open(Object.assign(optionsInfo(src), { job: jobName(activeJob) }), (ans, name) => {
      if (!sources.has(src.id)) { if (done) done(); return; }
      if (ans && name && name !== jobName(activeJob)) renameJob(activeJob, name);
      if (ans) src.optsAsked = true;
      if (ans && !sameOpts(ans, src.opts)) {
        src.opts = newOpts(ans, src.opts);
        ImportPanel.analyze(src); // the text note depends on the answer
        rebuildSource(src, HL('hist.importOpts', { name: src.name }));
      }
      if (done) done();
    });
  }

  // the same for several files at once: one step of undo for all answers and the jobs made
  function askMany(srcs) {
    const mat = ImportOptions.materials(srcs.map((s) => s.name));
    const splits = [{ id: 'one', names: null }];
    if (mat && mat.sure) splits.unshift({ id: 'material', names: mat.labels.map((l) => (l || T('io.jobs.other')).slice(0, 60)) });
    // (two files of one name in different folders each get their own job)
    const seen = new Map();
    splits.push({ id: 'file', names: srcs.map((s) => { const b = baseName(s.name).slice(0, 54), n = (seen.get(b) || 0) + 1; seen.set(b, n); return n > 1 ? `${b} (${n})` : b; }) });
    // the same rectangle around the shapes of every file is the sheet they were laid out on: that answer is filled in
    const sheetOf = (s) => { const n = s.nestInfo; if (!n || !n.single || !n.outer || !n.outer.rect) return null; const r = interpret(s.raw, Object.assign({}, s.opts, { outerAsSheet: true })).sheet; return r ? [r.w, r.h].map(Math.round).sort((a, b) => a - b).join('x') : null; };
    const size = sheetOf(srcs[0]), allSheets = !!size && srcs.every((s) => sheetOf(s) === size);
    ImportOptions.openMany({
      splits, split: splits[0].id, job: jobName(activeJob),
      sheets: rectSheets.filter((x) => !x.shape).map((x) => Object.assign({ w: x.w, h: x.h, qty: x.qty }, x.inf ? { inf: true } : {})), untouched: rectSheets.length === 1 && rectSheets[0].id === 'r1' && jeq(rectSheets[0], FIRST_SHEET),
      settings: { spacing: +settings.spacing || 0, margin: +settings.margin || 0, rotations: settings.rotations | 0 },
      files: srcs.map((src) => Object.assign(optionsInfo(src, allSheets), {
        problems: () => ImportPanel.status(src).problems,
        check: (done) => ImportPanel.open(src, (s) => rebuildSource(s, null, true), done),
      })),
    }, (ans) => {
      const live = srcs.filter((s) => sources.has(s.id));
      if (ans) srcs.forEach((src, i) => {
        if (!live.includes(src)) return;
        src.optsAsked = true;
        if (sameOpts(ans.answers[i], src.opts)) return;
        src.opts = newOpts(ans.answers[i], src.opts);
        ImportPanel.analyze(src);
        rebuildSource(src, null, true);
      });
      const ids = new Set(live.map((s) => s.id));
      // the drawings bring their own sheets: the example sheet the app starts with would only get in the way
      if (items.some((it) => it.srcSheet && ids.has(it.srcId)) && rectSheets.length === 1 && rectSheets[0].id === 'r1' && jeq(rectSheets[0], FIRST_SHEET)) rectSheets = [];
      const names = ans && (splits.find((s) => s.id === ans.split) || {}).names;
      const firstId = (n) => { const i = srcs.findIndex((x, k) => live.includes(x) && (!names || names[k] === n)); return i < 0 ? null : srcs[i].id; };
      const made = names ? sortIntoJobs(srcs.map((s, i) => [s, names[i]]).filter(([s]) => live.includes(s))) : 0;
      if (ans) for (const set of ans.jobs || []) setUpJob(firstId(set.name), set);
      renderLists(); updateSteps();
      commit(HL('hist.importOptsN', { n: srcs.length }));
      if (made > 1) toast(T('toast.jobSorted', { n: made }));
      else if (ans && best) toast(T('toast.rebuilt.again'));
    });
  }

  function importText(name, text, o) {
    const isNSP = parseNSP.is(name, text); // (CypNest)
    const isDXF = /\.dxf$/i.test(name) || (!/<svg/i.test(text.slice(0, 2000)) && /SECTION/.test(text.slice(0, 5000)));
    const tol = 0.05;
    const raw = isNSP ? parseNSP(text, { tolerance: tol }) : isDXF ? parseDXF(text, { tolerance: tol }) : parseSVG(text, { tolerance: tol, unitlessMM: parseFloat(settings.svgUnits) });
    const src = { id: nextSrc++, name, text, raw, hist: [], opts: Object.assign(defaultOpts(raw), (o && o.opts) || {}), colorBase: nextId };
    const { parts, dropped, nestInfo, sheet } = partsFromRaw(raw, src.opts);
    src.nestInfo = nestInfo;
    ImportPanel.analyze(src);
    sources.set(src.id, src);
    const base = baseName(name);
    const group = parts.length > 1 ? newGroup(name) : null;
    parts.forEach((p, i) => addItem(p, parts.length > 1 ? `${base} #${i + 1}` : base, group, null, { file: name, srcId: src.id, color: colorFor(src.colorBase + i) }));
    const times = nameQuantity(src, group);
    // read with outerAsSheet (a file's options restored from a debug package): the outer outline is the shape sheet, as rebuildSource makes it
    if (sheet) {
      const it = addItem(Object.assign({}, sheet, { holes: [], extras: [], texts: sheet.texts && sheet.texts.length ? sheet.texts : null, drawn: sheet.drawn && sheet.drawn.length ? sheet.drawn : null }), `${base} (sheet)`, null, null, { file: name, srcId: src.id });
      Object.assign(it, { isSheet: true, srcSheet: true, qty: 1, baseQty: 1 });
    }
    return { parts: parts.length, dropped, src, times };
  }
  // the quantity in a file's name (bracket.{5}.svg, shelf 2x.dxf): every part of the file that many times. Returns it, or null
  function nameQuantity(src, group) {
    const n = JobHelp.nameQty(src.name), g = group ? groups.get(group) : null;
    if (!(n > 1)) return null;
    if (g) g.mult = n;
    for (const it of items) if (it.srcId === src.id && !it.isSheet) { if (!g) it.baseQty *= n; it.qty = Math.round(it.baseQty * (g ? n : 1)); }
    return n;
  }

  // "Preview / options" chip on a file's bar: the colour preview and the questions, at any time
  function optionsChip(src) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip nest-chip';
    b.textContent = T('chip.options');
    const o = src.opts || {}, ni = src.nestInfo || {}, tips = [];
    if (ni.single) tips.push(o.outerAsSheet ? T('chip.tip.sheet') : T('chip.tip.part'));
    if (ni.inHoles) tips.push(o.nested === 'keep' ? T('chip.tip.keep') : T('chip.tip.separate'));
    if (o.together === 'groups' || o.together === 'all') tips.push(T('chip.tip.' + o.together));
    if (textCount(src.raw)) tips.push(o.texts === 'info' ? T('chip.tip.textInfo') : T('chip.tip.textDrop'));
    b.title = T('chip.options.title') + (tips.length ? T('chip.options.title.more') + tips.join('\n') : '.');
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!run) askOptions(src); else toast(T('toast.pauseFirst')); });
    b.addEventListener('keydown', (e) => e.stopPropagation());
    return b;
  }

  function openImportPanel(src, onClose) { ImportPanel.open(src, (s) => rebuildSource(s, HL('hist.repair', { name: s.name })), onClose); }

  // the raw drawing of a file changed (fix or undo) or is read differently (options): replace that file's
  // parts in the list, and add, update or remove the shape sheet that comes from its outer outline
  function rebuildSource(src, label, quiet) {
    const { parts, nestInfo, sheet } = partsFromRaw(src.raw, src.opts);
    src.nestInfo = nestInfo;
    const mine = items.filter((it) => it.srcId === src.id && !it.srcSheet);
    const oldSheet = items.find((it) => it.srcId === src.id && it.srcSheet);
    if (editingHolder && (mine.includes(editingHolder) || editingHolder === oldSheet)) closeEditor();
    const base = baseName(src.name);
    const geom = (p) => ({ outer: p.outer, holes: p.holes, extras: p.extras, curves: p.curves || null, layers: p.layers || null, join: p.join || null, w: p.w, h: p.h, area: p.area, texts: p.texts && p.texts.length ? p.texts : null, drawn: p.drawn && p.drawn.length ? p.drawn : null });
    if (mine.length && parts.length === mine.length) {
      // same number of parts: keep names, quantities, orientation and group; only the geometry changes.
      // New objects are used so a layout that is still on screen keeps the old shapes it was made from.
      mine.forEach((old, i) => { items[items.indexOf(old)] = Object.assign({}, old, geom(parts[i]), { fitWhy: null }); });
    } else {
      const at = mine.length ? items.indexOf(mine[0]) : items.length;
      items = items.filter((it) => !mine.includes(it));
      const group = parts.length > 1 ? newGroup(src.name) : null;
      parts.forEach((p, i) => addItem(p, parts.length > 1 ? `${base} #${i + 1}` : base, group, Math.min(at + i, items.length), { file: src.name, srcId: src.id, color: colorFor(src.colorBase + i) }));
      nameQuantity(src, group);
    }
    if (sheet) {
      const g = Object.assign(geom(sheet), { holes: [], extras: [], curves: null, layers: null, join: null });
      if (oldSheet) items[items.indexOf(oldSheet)] = Object.assign({}, oldSheet, g);
      else {
        const it = addItem(g, `${base} (sheet)`, null, null, { file: src.name, srcId: src.id });
        Object.assign(it, { isSheet: true, srcSheet: true, qty: 1, baseQty: 1 });
      }
    } else if (oldSheet) items = items.filter((it) => it !== oldSheet);
    if (quiet) return;
    renderLists();
    commit(label || HL('hist.rebuild', { name: src.name }));
    toast(T('toast.rebuilt', { file: src.name, n: parts.length }) + (sheet ? T('toast.rebuilt.sheet') : '.') + (best ? ' ' + T('toast.rebuilt.again') : ''));
  }

  // parts imported together (one file, or one separated outline) are shown as a collapsible group
  // mult: quantity multiplier of the group (each part's qty = baseQty × mult)
  const groups = new Map(); // id -> {id, name, open, mult, oriOpen}
  let nextGroupId = 1;
  function newGroup(name) { const g = { id: nextGroupId++, name, open: true, mult: 1, oriOpen: false }; groups.set(g.id, g); return g.id; }

  function addItem(p, name, group, at, extra) {
    const id = nextId++;
    extra = extra || {};
    const qty = p.qty || 1;
    const g = group ? groups.get(group) : null;
    const mult = g && g.mult > 0 ? g.mult : 1;
    const it = { id, name, file: extra.file || null, group: group || null, outer: p.outer, holes: p.holes, extras: p.extras, w: p.w, h: p.h, area: p.area, qty, baseQty: qty / mult, isSheet: false, color: extra.color || colorFor(id) };
    if (p.texts && p.texts.length) it.texts = p.texts; // information only: drawn and exported, never cut or nested
    if (p.join) it.join = p.join; // several shapes that stay together (js/joined.js)
    if (p.layers) it.layers = p.layers; // the layer of every line in the drawing: the DXF export puts them back
    if (p.curves) it.curves = p.curves; // the drawing's exact arcs and Béziers per ring: the export writes these (js/curves.js)
    if (extra.orient) it.orient = Object.assign({}, extra.orient);
    if (extra.srcId) it.srcId = extra.srcId;
    if (p.drawn && p.drawn.length) it.drawn = p.drawn.map((d) => (d ? d.slice() : null)); // where each copy is in the file
    if (at == null) items.push(it); else items.splice(at, 0, it);
    return it;
  }
  // number of texts on an item (lines of one multi-line text count once)
  const textsOf = (it) => (it.texts && it.texts.length ? new Set(it.texts.map((t, i) => (t.g != null ? t.g : 'i' + i))).size : 0);

  // a file whose parts were taken apart or put together by hand no longer matches its drawing: it leaves the geometry check
  function leaveSource(ids) { for (const x of items) if (x.srcId && ids.has(x.srcId)) delete x.srcId; for (const id of ids) sources.delete(id); }
  // the shapes that stay together as parts of their own again
  function takeApart(item) {
    let parts = Joined.split(item);
    if (settings.merge) parts = Shapes.mergeIdentical(parts); else parts.forEach((p) => { p.qty = 1; p.drawn = [[p.origin[0], p.origin[1], 0]]; });
    for (const p of parts) { // where they are in the file: every drawn copy of the group has them all
      p.qty *= item.qty;
      p.drawn = (item.drawn || []).flatMap((d) => p.drawn.map((q) => { if (!d || !q) return null; const v = Geo.rotatePts([[q[0], q[1]]], d[2] || 0)[0]; return [v[0] + d[0], v[1] + d[1], (q[2] + (d[2] || 0)) % 360]; }));
    }
    const idx = items.indexOf(item), group = item.group || newGroup(item.name);
    items.splice(idx, 1);
    leaveSource(new Set([item.srcId]));
    const made = parts.map((p, i) => addItem(p, `${item.name}.${i + 1}`, group, idx + i, { file: item.file, orient: item.orient }));
    selected.clear(); for (const it of made) selected.add(it.id);
    renderLists();
    commit(HL('hist.apart', { name: item.name }));
    toast(T('toast.apart', { n: item.join.length }));
  }
  /* Put the selected parts together as one part, at the distance they were drawn. All copies in the drawing take part; when there are more
   * copies than drawn (three sets of the file), the new part gets that quantity. What is left over stays a part of its own. */
  function putTogether(list) {
    list = list.filter((x) => !x.isSheet && x.qty > 0);
    const file = list.length ? list[0].file : null;
    if (list.some((x) => x.file !== file || !x.drawn || !x.drawn.length || x.drawn.some((d) => !d))) { toast(T('toast.together.no')); return; }
    const take = list.map((x) => Math.min(x.qty, x.drawn.length)), n = Math.min(...list.map((x, i) => Math.floor(x.qty / take[i])));
    const all = list.flatMap((x, i) => x.drawn.slice(0, take[i]).map((at) => ({ p: x, at })));
    if (all.length < 2) return;
    const p = Joined.make(all), first = items.indexOf(list[0]), name = T('join.name', { name: file ? baseName(file) : list[0].name, n: p.join.length });
    p.qty = n; p.drawn = [[p.origin[0], p.origin[1], 0]];
    const same = (f) => (list.every((x) => jeq(f(x), f(list[0]))) ? f(list[0]) : null), it = addItem(p, name, list[0].group, first, { file, orient: same((x) => x.orient || null) });
    list.forEach((x, i) => { const left = x.qty - n * take[i]; if (left > 0) items[items.indexOf(x)] = Object.assign({}, x, { qty: left, baseQty: left, drawn: null }); else items.splice(items.indexOf(x), 1); });
    leaveSource(new Set(list.map((x) => x.srcId).filter(Boolean)));
    selected.clear(); selected.add(it.id);
    renderLists();
    commit(HL('hist.together', { name }));
    toast(T('toast.together', { n: p.join.length }));
  }

  // Split a part into the shapes inside it (e.g. when a frame/border was drawn around everything)
  function explode(item) {
    if (Joined.is(item)) { takeApart(item); return; }
    const cv = item.curves || null, ly = item.layers || { holes: [], extras: [] };
    const withCurve = (o, c) => (c ? Object.assign({}, o, { curve: c }) : o);
    const contours = item.holes.map((h, i) => withCurve({ pts: h, closed: true, layer: ly.holes[i] }, cv && cv.holes[i])).concat(item.extras.map((e, i) => withCurve(Object.assign({}, e, { layer: ly.extras[i] }), cv && cv.extras[i])));
    const r = Shapes.buildParts(contours, { joinTolerance: 0.05, texts: item.texts && item.texts.length ? item.texts : null });
    let parts = settings.merge ? Shapes.mergeIdentical(r.parts) : r.parts;
    if (!parts.length) { toast(T('toast.nothingInside')); return; }
    const idx = items.indexOf(item);
    items.splice(idx, 1);
    // the file no longer matches its drawing once a part is taken apart, so it leaves the geometry check
    if (item.srcId) { for (const x of items) if (x.srcId === item.srcId) delete x.srcId; sources.delete(item.srcId); }
    const group = item.group || (parts.length > 1 ? newGroup(item.name) : null);
    parts.forEach((p, i) => { p.qty = (p.qty || 1) * item.qty; addItem(p, `${item.name}.${i + 1}`, group, idx + i, { file: item.file, orient: item.orient }); });
    renderLists();
    commit(HL('hist.separate', { name: item.name }));
    toast(T('toast.separated', { n: parts.length }));
  }

  // ---------- lists ----------
  function ringsPath(rings) { return rings.map((r) => 'M' + r.map((p) => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('L') + 'Z').join(''); }
  function thumb(it, zones) {
    const pad = Math.max(it.w, it.h) * 0.06;
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('class', 'thumb');
    s.setAttribute('viewBox', `${-pad} ${-pad} ${it.w + 2 * pad} ${it.h + 2 * pad}`);
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', ringsPath(Joined.rings(it)));
    p.setAttribute('fill', it.isSheet ? '#dfe4ea' : it.color);
    p.setAttribute('fill-rule', 'evenodd');
    p.setAttribute('stroke', '#333'); p.setAttribute('vector-effect', 'non-scaling-stroke'); p.setAttribute('stroke-width', '0.6');
    s.appendChild(p);
    if (zones && zones.length) { // no-cut zones that are in use, on the sheet thumbnail
      const z = document.createElementNS(SVGNS, 'path');
      z.setAttribute('d', ringsPath(zones));
      z.setAttribute('fill', 'rgba(220,38,38,.45)'); z.setAttribute('stroke', '#dc2626'); z.setAttribute('stroke-width', '0.6'); z.setAttribute('vector-effect', 'non-scaling-stroke');
      s.appendChild(z);
    }
    return s;
  }

  // ---- per-part orientation helpers (see PLAN.md: orient = {rotations, flip, grain}) ----
  // orient.flip is tri-state: null / undefined = follow the global "Allow mirrored parts" setting, true = allow, false = don't
  const normOrient = (it) => { const o = Object.assign({ rotations: null, flip: null, grain: null }, it.orient || {}); if (o.flip !== true && o.flip !== false) o.flip = null; return o; };
  const isDefaultOrient = (o) => o.rotations == null && o.flip == null && o.grain == null;
  const flipOverride = (it) => !!it.orient && (it.orient.flip === true || it.orient.flip === false);
  const effFlip = (it) => (flipOverride(it) ? it.orient.flip : !!settings.allowMirror); // is the mirrored part allowed?
  // set the mirror override of parts: true / false, or null = follow the global setting again.
  // A value equal to the global setting is not stored: the part just follows it.
  function setFlipOf(list, val) {
    for (const it of list) {
      const o = Object.assign({}, it.orient || {});
      if (val === null || val === !!settings.allowMirror) delete o.flip; else o.flip = val;
      it.orient = o;
    }
  }
  function orientChips(it) {
    const o = normOrient(it), c = [];
    if (o.rotations === 1) c.push([T('chip.noRot'), T('chip.noRot.title')]);
    else if (o.rotations != null) c.push([T('chip.rot', { n: o.rotations }), T('chip.rot.title', { n: o.rotations })]);
    if (o.flip === true) c.push([T('chip.mirOn'), T('chip.mirOn.title')]);
    else if (o.flip === false) c.push([T('chip.mirOff'), T('chip.mirOff.title')]);
    if (o.grain != null) c.push([o.grain === 0 ? T('chip.grain') + ' ↔' : o.grain === 90 ? T('chip.grain') + ' ↕' : `${T('chip.grain')} ${o.grain}°`, T('chip.grain.title')]);
    if (it.noFill && it.holes && it.holes.length) c.push([T('chip.noFill'), T('chip.noFill.title')]);
    return c;
  }
  // job-side orient: only when non-default
  // it.fitAngles: angles found by the fit check for a part that only fits turned (not saved; the
  // check recomputes them whenever parts, sheets or settings change). noFit: leave them out (the
  // check itself runs without them, to find out whether they are still needed)
  // fillAngles (setting): a part with FILL_MIN copies or more that may turn freely also gets fine
  // angles, tried for all its copies at once (see js/ga.js): many copies of one part often pack
  // best in one pattern at an angle that is not a rotation step (70 Meccano crosses: 30 degrees)
  const FILL_MIN = 12;
  const jobOrient = (it, noFit) => {
    const o = normOrient(it), flip = effFlip(it); // the job gets the effective value
    const extra = !noFit && it.fitAngles && it.fitAngles.length ? it.fitAngles.slice() : null;
    const fill = settings.fillAngles !== false && settings.trueShape !== false && it.qty >= FILL_MIN && o.rotations == null && o.grain == null && (settings.freeRotation || (settings.rotations | 0) >= 2)
      ? GA.fillAngles(Joined.is(it) ? Shapes.cutOutline(it) : [it.outer].concat(it.holes), { partInPart: settings.partInPart !== false }) : null;
    if (o.rotations == null && o.grain == null && !flip && !extra && !(fill && fill.length)) return null;
    const r = { rotations: o.rotations, flip, grain: o.grain };
    if (extra) r.extraAngles = extra;
    if (extra && settings.freeRotation && o.rotations == null && o.grain == null) r.free = true;
    if (fill && fill.length) r.fillAngles = fill;
    return r;
  };

  // editor for the orientation of one part or all parts of a group
  function oriEditor(targets, onChange) {
    const box = document.createElement('div');
    box.className = 'ori';
    const os = targets.map(normOrient);
    const all = (f) => os.every((o) => f(o) === f(os[0]));
    const set = (patch) => { for (const t of targets) t.orient = Object.assign(normOrient(t), patch); onChange(); };
    const lbl = (text, ...kids) => { const l = document.createElement('label'); l.append(text, ...kids); return l; };
    const mk = (tag, props) => Object.assign(document.createElement(tag), props);
    const opt = (sel, v, t) => sel.appendChild(mk('option', { value: v, textContent: t }));

    const rotKey = (o) => (o.rotations == null ? 'g' : [1, 2, 4, 8].includes(o.rotations) ? String(o.rotations) : 'c');
    const rs = mk('select', { title: T('ori.rot.title') });
    if (!all(rotKey)) opt(rs, 'mixed', T('ori.mixed'));
    opt(rs, 'g', T('ori.rot.global')); opt(rs, '1', T('ori.rot.none')); opt(rs, '2', T('ori.rot.2')); opt(rs, '4', T('ori.rot.4')); opt(rs, '8', T('ori.rot.8')); opt(rs, 'c', T('ori.custom'));
    rs.value = all(rotKey) ? rotKey(os[0]) : 'mixed';
    const rn = mk('input', { type: 'number', min: 1, max: 360, step: 1, title: T('ori.rot.n') });
    rn.value = os[0].rotations || 3; rn.hidden = !(all(rotKey) && rotKey(os[0]) === 'c');
    rs.addEventListener('change', () => {
      if (rs.value === 'mixed') return;
      if (rs.value === 'c') { rn.hidden = false; set({ rotations: Math.max(1, parseInt(rn.value, 10) || 3) }); return; }
      set({ rotations: rs.value === 'g' ? null : parseInt(rs.value, 10) });
    });
    rn.addEventListener('change', () => set({ rotations: Math.max(1, Math.min(360, parseInt(rn.value, 10) || 1)) }));

    const flKey = (o) => (o.flip === true ? 'y' : o.flip === false ? 'n' : 'g');
    const fl = mk('select', { title: T('ori.mir.title') });
    if (!all(flKey)) opt(fl, 'mixed', T('ori.mixed'));
    opt(fl, 'g', T('ori.mir.global', { state: settings.allowMirror ? T('ori.on') : T('ori.off') })); opt(fl, 'y', T('ori.mir.allow')); opt(fl, 'n', T('ori.mir.deny'));
    fl.value = all(flKey) ? flKey(os[0]) : 'mixed';
    fl.addEventListener('change', () => { if (fl.value !== 'mixed') set({ flip: fl.value === 'y' ? true : fl.value === 'n' ? false : null }); });
    const flL = lbl(T('ori.mir'), fl);

    const grKey = (o) => (o.grain == null ? 'n' : o.grain === 0 ? '0' : o.grain === 90 ? '90' : 'c');
    const gs = mk('select', { title: T('ori.grain.title') });
    if (!all(grKey)) opt(gs, 'mixed', T('ori.mixed'));
    opt(gs, 'n', T('ori.grain.none')); opt(gs, '0', T('ori.grain.x')); opt(gs, '90', T('ori.grain.y')); opt(gs, 'c', T('ori.grain.custom'));
    gs.value = all(grKey) ? grKey(os[0]) : 'mixed';
    const gn = mk('input', { type: 'number', step: 'any', title: T('ori.grain.angle') });
    gn.value = os[0].grain == null ? 45 : os[0].grain; gn.hidden = !(all(grKey) && grKey(os[0]) === 'c');
    gs.addEventListener('change', () => {
      if (gs.value === 'mixed') return;
      if (gs.value === 'c') { gn.hidden = false; set({ grain: parseFloat(gn.value) || 45 }); return; }
      set({ grain: gs.value === 'n' ? null : parseInt(gs.value, 10) });
    });
    gn.addEventListener('change', () => { const v = parseFloat(gn.value); if (isFinite(v)) set({ grain: v }); });

    box.append(lbl(T('ori.rotation'), rs, rn), flL, lbl(T('ori.grain'), gs, gn));
    // "holes may be filled" (default on; it.noFill = true turns it off): only for parts with holes
    const holed = targets.filter((t) => t.holes && t.holes.length);
    if (holed.length) {
      const cb = mk('input', { type: 'checkbox', title: T('ori.fill.title') });
      const offs = holed.filter((t) => t.noFill).length;
      cb.checked = offs === 0; cb.indeterminate = offs > 0 && offs < holed.length;
      cb.addEventListener('change', () => { for (const t of holed) { if (cb.checked) delete t.noFill; else t.noFill = true; } onChange(); });
      const l = lbl('', cb, ' ' + T('ori.fill'));
      l.className = 'check'; l.title = T('ori.fill.title');
      box.append(l);
    }
    return box;
  }
  const oriChanged = (targets) => { renderLists(); commit(targets.length === 1 ? HL('hist.orient1', { name: targets[0].name }) : HL('hist.orientN', { n: targets.length }), 'ori' + targets.map((x) => x.id).join(',')); };

  // small "⇋" toggle for the mirror setting of one part (or all parts of a group): lit when the mirrored part is
  // allowed, with an accent dot when the part overrides the global setting. Click toggles (an override that
  // equals the global setting is dropped); right-click or Alt+click go back to following the global setting.
  function mirrorBtn(list, what) {
    const effs = list.map(effFlip), same = effs.every((e) => e === effs[0]);
    const ovr = list.some(flipOverride);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'icon mir-btn' + (same && effs[0] ? ' on' : '') + (same ? '' : ' mixed') + (ovr ? ' ovr' : '');
    b.textContent = '⇋';
    const g = settings.allowMirror ? T('ori.on') : T('ori.off');
    const word = list.length > 1 ? T('mir.these') : T('mir.this');
    const cur = effs[0] ? T('ori.on') : T('ori.off'), flipTo = effs[0] ? T('ori.off') : T('ori.on');
    if (!same) b.title = T('mir.title.mixed', { g });
    else if (ovr) b.title = T('mir.title.ovr', { cur, word, to: flipTo, g });
    else b.title = T('mir.title.follow', { cur, word, to: flipTo });
    const key = 'mir' + list.map((x) => x.id).join(',');
    const apply = (val) => { setFlipOf(list, val); renderLists(); commit(HL('hist.mirror', { name: what }), key); };
    b.addEventListener('click', (e) => { e.stopPropagation(); if (e.altKey || !same) apply(null); else apply(!effs[0]); });
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); apply(null); });
    b.addEventListener('keydown', (e) => e.stopPropagation());
    return b;
  }

  // ---------- parts table (step 1), file cards, detail pane, rail (nest screen) ----------
  // One row per part type; parts imported together form a group (a file) with a header row that folds.
  // Rows are selected by clicking them (Ctrl/Shift for more); the detail pane and the bulk bar act on the selection.
  let rowEls = new Map();   // item id -> {row, ck, it}         (table rows)
  let railEls = new Map();  // item id -> {row, st, it}         (rail rows on the nest screen)
  let groupEls = new Map(); // group id -> {head, ck, list}
  const selected = new Set(); // selected item ids
  let lastClicked = null;
  let filterText = '';
  const mk = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter((k) => k != null)); return e; };
  const stop = (e) => e.stopPropagation();
  const noRowClick = (el) => { el.addEventListener('click', stop); el.addEventListener('keydown', stop); return el; };
  const matches = (it) => !filterText || (it.name + ' ' + (it.file || '')).toLowerCase().includes(filterText);
  const srcOf = (it) => (it && it.srcId ? sources.get(it.srcId) : null);
  const srcProblems = (src) => (src ? ImportPanel.status(src).problems : 0);
  const num = (v) => (Units.isInch() ? Units.fmt(v, { digits: 2 }) : String(+(+v).toFixed(1))); // a length in the table (unit in the header)

  // turning (rotation steps) of one or more parts, as a compact select
  const rotKeyOf = (o) => (o.rotations == null ? 'g' : [1, 2, 4, 8].includes(o.rotations) ? String(o.rotations) : 'c');
  function rotSelect(list) {
    const os = list.map(normOrient), k0 = rotKeyOf(os[0]), same = os.every((o) => rotKeyOf(o) === k0);
    const s = mk('select', { title: T('ori.rot.title') });
    s.setAttribute('aria-label', T('ori.rotation'));
    const opt = (v, t) => s.appendChild(mk('option', { value: v, textContent: t }));
    if (!same) opt('mixed', T('ori.mixed'));
    opt('g', T('tbl.rot.default', { n: settings.freeRotation ? T('rot.free') : Math.max(1, settings.rotations | 0) })); opt('1', T('ori.rot.none')); opt('2', T('ori.rot.2')); opt('4', T('ori.rot.4')); opt('8', T('ori.rot.8'));
    if (same && k0 === 'c') opt('c', T('tbl.rot.custom', { n: os[0].rotations }));
    s.value = same ? k0 : 'mixed';
    s.addEventListener('change', () => {
      if (s.value === 'mixed' || s.value === 'c') return;
      for (const t of list) t.orient = Object.assign(normOrient(t), { rotations: s.value === 'g' ? null : parseInt(s.value, 10) });
      oriChanged(list);
    });
    return noRowClick(s);
  }
  function grainSel(list) {
    const key = (o) => (o.grain == null ? 'n' : o.grain === 0 ? '0' : o.grain === 90 ? '90' : 'c');
    const os = list.map(normOrient), k0 = key(os[0]), same = os.every((o) => key(o) === k0);
    const s = mk('select', { title: T('ori.grain.title') });
    s.setAttribute('aria-label', T('ori.grain'));
    const opt = (v, t) => s.appendChild(mk('option', { value: v, textContent: t }));
    if (!same) opt('mixed', T('ori.mixed'));
    opt('n', '—'); opt('0', '↔'); opt('90', '↕');
    if (same && k0 === 'c') opt('c', os[0].grain + '°');
    s.value = same ? k0 : 'mixed';
    s.addEventListener('change', () => {
      if (s.value === 'mixed' || s.value === 'c') return;
      for (const t of list) t.orient = Object.assign(normOrient(t), { grain: s.value === 'n' ? null : parseInt(s.value, 10) });
      oriChanged(list);
    });
    return noRowClick(s);
  }
  // part <-> sheet ("Use as")
  function setUseAs(list, sheet) {
    const changed = list.filter((it) => !!it.isSheet !== sheet);
    if (!changed.length) return;
    const fileSheet = changed.find((it) => it.srcSheet && !sheet);
    if (fileSheet && changed.length === 1) {
      const src = sources.get(fileSheet.srcId);
      if (src) { src.opts = Object.assign({}, src.opts, { outerAsSheet: false }); rebuildSource(src, HL('hist.sheetAsPart', { name: src.name })); return; }
    }
    for (const it of changed) { it.isSheet = sheet; if (sheet) { selected.delete(it.id); if (!(it.qty > 0)) it.qty = 1; } }
    renderLists();
    commit(changed.length === 1 ? HL(sheet ? 'hist.sheetSetting' : 'hist.partSetting', { name: changed[0].name }) : HL(sheet ? 'hist.sheetSettingN' : 'hist.partSettingN', { n: changed.length }));
    toast(sheet ? T('toast.nowSheet', { n: changed.length, name: changed[0].name }) : T('toast.nowPart', { n: changed.length, name: changed[0].name }));
  }
  function useAsSeg(list, wide) {
    const allSheet = list.every((it) => it.isSheet), allPart = list.every((it) => !it.isSheet);
    const seg = mk('div', { className: 'seg' + (wide ? ' wide' : '') });
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', T('tbl.useAs'));
    const b1 = mk('button', { type: 'button', className: allPart ? 'on' : '', textContent: wide ? T('dt.asPart') : T('tbl.part'), title: T('tbl.part.title') });
    const b2 = mk('button', { type: 'button', className: allSheet ? 'on' : '', textContent: wide ? T('dt.asSheet') : T('tbl.sheet'), title: T('part.sheet.title') });
    b1.setAttribute('aria-pressed', allPart); b2.setAttribute('aria-pressed', allSheet);
    b1.addEventListener('click', (e) => { e.stopPropagation(); setUseAs(list, false); });
    b2.addEventListener('click', (e) => { e.stopPropagation(); setUseAs(list, true); });
    seg.append(b1, b2);
    return noRowClick(seg);
  }
  function setQty(it, v) {
    it.qty = Math.max(0, Math.round(v) || 0);
    const g = it.group ? groups.get(it.group) : null; // a manual edit becomes the new base for the group multiplier
    it.baseQty = g && g.mult > 0 ? it.qty / g.mult : it.qty;
    renderLists();
    commit(HL('hist.qty', { name: it.name }), 'qty' + it.id);
  }
  // filler part: the quantity becomes the least number, extra copies fill the sheets up
  function setFiller(list, on) {
    for (const it of list) {
      if (on === !!it.filler) continue;
      if (on) { it.filler = true; it.qtyWas = it.qty; it.qty = 0; } else { delete it.filler; if (!(it.qty > 0)) it.qty = it.qtyWas > 0 ? it.qtyWas : 1; delete it.qtyWas; }
      const g = it.group ? groups.get(it.group) : null; it.baseQty = g && g.mult > 0 ? it.qty / g.mult : it.qty;
    }
    renderLists();
    commit(HL(on ? 'hist.filler' : 'hist.fillerOff', { name: list[0].name }));
  }
  function fillerBtn(list, wide) {
    const parts = list.filter((x) => !x.isSheet), on = parts.length > 0 && parts.every((x) => x.filler);
    if (!parts.length) return null;
    const b = mk('button', { type: 'button', className: 'filler-btn' + (on ? ' on' : ''), textContent: wide ? T('filler.btn') : '+∞', title: T(on ? 'filler.on.title' : 'filler.title') });
    b.setAttribute('aria-label', T('filler.btn')); b.setAttribute('aria-pressed', on);
    b.addEventListener('click', () => setFiller(parts, !on));
    return noRowClick(b);
  }
  function stepper(it) {
    const w = mk('span', { className: 'stepper' });
    const minus = mk('button', { type: 'button', textContent: '−', title: T('tbl.fewer') });
    const plus = mk('button', { type: 'button', textContent: '+', title: T('tbl.more') });
    minus.setAttribute('aria-label', T('tbl.fewer')); plus.setAttribute('aria-label', T('tbl.more'));
    const q = mk('input', { type: 'number', min: 0, value: it.qty, title: T('part.qty') });
    q.setAttribute('aria-label', T('tbl.qtyOf', { name: it.name }));
    minus.addEventListener('click', () => setQty(it, it.qty - 1));
    plus.addEventListener('click', () => setQty(it, it.qty + 1));
    q.addEventListener('change', () => setQty(it, parseInt(q.value, 10)));
    w.append(minus, q, plus);
    return noRowClick(w);
  }
  function fillToggle(list) {
    const holed = list.filter((t) => t.holes && t.holes.length);
    if (!holed.length) return null;
    const on = holed.every((t) => !t.noFill);
    const b = mk('button', { type: 'button', className: 'tg' + (on ? ' on' : ''), textContent: on ? '◎' : '○', title: T('ori.fill.title') });
    b.setAttribute('aria-pressed', on);
    b.setAttribute('aria-label', T('ori.fill'));
    b.addEventListener('click', (e) => { e.stopPropagation(); for (const t of holed) { if (on) t.noFill = true; else delete t.noFill; } oriChanged(holed); });
    return noRowClick(b);
  }
  function removeItems(list, label) {
    const ids = new Set(list.map((x) => x.id));
    if (editingHolder && ids.has(editingHolder.id)) closeEditor();
    // the sheet of a file: a later repair or other options must not bring it back
    for (const x of list) { const src = x.srcSheet && sources.get(x.srcId); if (src) src.opts = Object.assign({}, src.opts, { noSheet: true }); }
    items = items.filter((x) => !ids.has(x.id));
    for (const id of ids) selected.delete(id);
    renderLists();
    commit(label);
  }
  function selectRow(it, e) {
    if (e && e.shiftKey && lastClicked != null) {
      const vis = [...rowEls.keys()];
      const a = vis.indexOf(lastClicked), b = vis.indexOf(it.id);
      if (a >= 0 && b >= 0) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(vis[i]); }
    } else if (e && (e.ctrlKey || e.metaKey)) {
      if (selected.has(it.id)) selected.delete(it.id); else selected.add(it.id);
    } else if (selected.size === 1 && selected.has(it.id)) selected.clear();
    else { selected.clear(); selected.add(it.id); }
    lastClicked = it.id;
    renderLists(true);
  }

  function renderLists(skipCheck) {
    for (const id of [...selected]) if (!items.some((x) => x.id === id)) selected.delete(id);
    const pl = $('parts');
    pl.innerHTML = '';
    rowEls = new Map(); groupEls = new Map();
    let total = 0, kinds = 0;
    for (const it of items) if (!it.isSheet) { total += it.qty; kinds++; }
    const members = new Map(); // group id -> its items, in list order
    for (const it of items) if (it.group) { if (!members.has(it.group)) members.set(it.group, []); if (!it.isSheet) members.get(it.group).push(it); }
    for (const id of groups.keys()) if (!members.has(id)) groups.delete(id);
    const tableItems = items.filter((x) => !x.isSheet); // (shapes used as a sheet are in the list of sheets above the table)
    if (tableItems.length) {
      const tbl = mk('table');
      const head = mk('tr');
      const allCb = mk('input', { type: 'checkbox', title: T('tbl.selAll') });
      allCb.setAttribute('aria-label', T('tbl.selAll'));
      const vis = tableItems.filter(matches);
      allCb.checked = vis.length > 0 && vis.every((x) => selected.has(x.id));
      allCb.indeterminate = !allCb.checked && vis.some((x) => selected.has(x.id));
      allCb.addEventListener('change', () => { if (allCb.checked) vis.forEach((x) => selected.add(x.id)); else selected.clear(); renderLists(true); });
      const th = (t, cls) => { const c = mk('th', { textContent: t }); if (cls) c.className = cls; return c; };
      head.append(mk('th', {}, allCb), th(''), th(T('tbl.part.h')), th(T('tbl.size', { u: Units.label() })), th(T('tbl.useAs')), th(T('tbl.qty')), th(T('tbl.turning')),
        th(T('tbl.mirror'), 'adv'), th(T('tbl.grain'), 'adv'), th(T('tbl.fill'), 'adv'), th(T('tbl.check')), th(''));
      tbl.appendChild(mk('thead', {}, head));
      const body = mk('tbody');
      const shown = new Set();
      for (const it of tableItems) {
        const list = it.group ? members.get(it.group) : null;
        if (!list || list.length < 2) { if (matches(it)) body.appendChild(partRow(it, false)); continue; }
        if (shown.has(it.group)) continue;
        shown.add(it.group);
        const vl = list.filter(matches);
        if (!vl.length) continue;
        const g = groups.get(it.group);
        body.appendChild(groupRow(g, list));
        if (g.open || filterText) for (const x of vl) body.appendChild(partRow(x, true));
      }
      tbl.appendChild(body);
      pl.appendChild(tbl);
    }
    $('partCount').textContent = items.length ? `(${T('parts.count', { n: total })})` : '';
    $('tableCount').textContent = items.length ? T('tbl.count', { pieces: T('n.pieces', { n: total }), kinds: T('n.partTypes', { n: kinds }) }) : '';
    $('dropHint').hidden = items.length > 0;
    $('partsEmpty').hidden = items.length > 0;
    $('empty').hidden = items.length > 0 || !!best || SheetEditor.isOpen();
    renderFiles();
    renderRail();
    renderBulk();
    renderDetail();
    renderSheets();
    paintStatus();
    if (!skipCheck) scheduleCheck();
  }

  function groupRow(g, list) {
    const tr = mk('tr', { className: 'pt-group' + (g.open ? ' open' : '') });
    tr.tabIndex = 0;
    tr.setAttribute('aria-expanded', g.open);
    const parts = list.filter((x) => !x.isSheet);
    const pcs = parts.reduce((s, x) => s + x.qty, 0);
    const cb = mk('input', { type: 'checkbox', title: T('tbl.selGroup') });
    cb.setAttribute('aria-label', T('tbl.selGroupOf', { name: g.name }));
    cb.checked = list.every((x) => selected.has(x.id));
    cb.indeterminate = !cb.checked && list.some((x) => selected.has(x.id));
    cb.addEventListener('change', () => { for (const x of list) { if (cb.checked) selected.add(x.id); else selected.delete(x.id); } renderLists(true); });
    noRowClick(cb);
    const name = mk('td', { colSpan: 3 }, mk('span', { className: 'chev', textContent: '▸' }), ' ', mk('span', { className: 'g-name', textContent: g.name, title: g.name }), ' ',
      mk('span', { className: 'muted', textContent: T('group.count', { n: list.length, pcs }) }));
    const mult = mk('label', { className: 'mult', title: T('group.mult.title') });
    const mi = mk('input', { type: 'number', min: 0, step: 1, value: g.mult, className: 'mult-in' });
    mi.style.width = '46px';
    mi.setAttribute('aria-label', T('group.mult.title'));
    mi.addEventListener('change', () => {
      const n = Math.max(0, Math.round(parseFloat(mi.value)));
      g.mult = isFinite(n) ? n : 1;
      for (const x of list) x.qty = Math.round(x.baseQty * g.mult);
      renderLists();
      commit(HL('hist.mult', { name: g.name }), 'mult' + g.id);
    });
    mult.append('× ', mi);
    noRowClick(mult);
    const ck = mk('td');
    const del = mk('button', { type: 'button', className: 'icon', textContent: '×', title: T('group.remove.title') });
    del.setAttribute('aria-label', T('group.remove.title'));
    del.addEventListener('click', (e) => { e.stopPropagation(); removeItems(list, HL('hist.remove', { name: g.name })); });
    const pl = parts.length ? parts : list;
    tr.append(mk('td', {}, cb), name, mk('td'), mk('td', {}, mult), mk('td', {}, rotSelect(pl)),
      mk('td', { className: 'adv' }, noRowClick(mirrorBtn(pl, g.name))), mk('td', { className: 'adv' }, grainSel(pl)), mk('td', { className: 'adv' }, fillToggle(pl)), ck, mk('td', {}, del));
    const toggle = () => { g.open = !g.open; renderLists(true); };
    tr.addEventListener('click', toggle);
    tr.addEventListener('keydown', (e) => { if (e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); } });
    groupEls.set(g.id, { head: tr, ck, list });
    return tr;
  }

  function partRow(it, inGroup) {
    const tr = mk('tr', { className: 'pt-part' + (selected.has(it.id) ? ' sel' : '') + (it.isSheet ? ' is-sheet' : '') + (it.qty > 0 || isFiller(it) ? '' : ' off') });
    tr.tabIndex = 0;
    tr.setAttribute('aria-selected', selected.has(it.id));
    const cb = mk('input', { type: 'checkbox', checked: selected.has(it.id) });
    cb.setAttribute('aria-label', T('tbl.selOf', { name: it.name }));
    cb.addEventListener('change', () => { if (cb.checked) selected.add(it.id); else selected.delete(it.id); lastClicked = it.id; renderLists(true); });
    noRowClick(cb);
    const th = thumb(it);
    th.setAttribute('role', 'img'); th.setAttribute('aria-label', it.name);
    const nm = mk('td', { className: inGroup ? 'indent' : '' }, mk('div', { className: 'pt-name', textContent: it.name, title: it.name + (it.file ? ' (' + it.file + ')' : '') }));
    const extra = [];
    if (it.holes.length) extra.push(T('part.holes', { n: it.holes.length }));
    if (Joined.is(it)) extra.unshift(T('part.shapes', { n: it.join.length }));
    if (textsOf(it)) extra.push(T('part.texts', { n: textsOf(it) }));
    const size = mk('td', { className: 'pt-size', textContent: num(it.w) + ' × ' + num(it.h) + (extra.length ? ' · ' + extra.join(' · ') : '') });
    const ck = mk('td');
    const acts = mk('td');
    if (!it.isSheet && (it.holes.length || it.extras.length)) {
      const ex = mk('button', { type: 'button', className: 'icon', textContent: '⇲', title: T(Joined.is(it) ? 'part.apart.title' : 'part.separate.title') });
      ex.setAttribute('aria-label', ex.title);
      ex.addEventListener('click', (e) => { e.stopPropagation(); explode(it); });
      acts.appendChild(ex);
    }
    const del = mk('button', { type: 'button', className: 'icon', textContent: '×', title: T('part.remove') });
    del.setAttribute('aria-label', T('part.remove'));
    del.addEventListener('click', (e) => { e.stopPropagation(); removeItems([it], HL('hist.remove', { name: it.name })); });
    acts.appendChild(del);
    const sheetDash = () => mk('span', { className: 'muted', textContent: '—' });
    tr.append(mk('td', {}, cb), mk('td', {}, th), nm, size, mk('td', {}, useAsSeg([it])), mk('td', { className: 'qty-cell' }, stepper(it), fillerBtn([it])),
      mk('td', {}, it.isSheet ? sheetDash() : rotSelect([it])),
      mk('td', { className: 'adv' }, it.isSheet ? sheetDash() : noRowClick(mirrorBtn([it], it.name))),
      mk('td', { className: 'adv' }, it.isSheet ? noRowClick(grainSelect(it.grain, (v) => { it.grain = v; renderLists(); commit(HL('hist.shapeSheetGrain', { name: it.name })); })) : grainSel([it])),
      mk('td', { className: 'adv' }, it.isSheet ? null : fillToggle([it])), ck, acts);
    tr.addEventListener('click', (e) => selectRow(it, e));
    tr.addEventListener('keydown', (e) => { if (e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectRow(it, e); } });
    rowEls.set(it.id, { row: tr, ck, it, inGroup });
    return tr;
  }

  // file cards (left of the table): name, counts, sets of the file (× multiplier), geometry check, options, remove
  function renderFiles() {
    const box = $('fileList');
    box.innerHTML = '';
    box.dataset.empty = T('files.none');
    const bySrc = new Map(), loose = new Map();
    for (const it of items) {
      if (it.srcId && sources.has(it.srcId)) { if (!bySrc.has(it.srcId)) bySrc.set(it.srcId, []); bySrc.get(it.srcId).push(it); }
      else { const k = it.file || it.name; if (!loose.has(k)) loose.set(k, []); loose.get(k).push(it); }
    }
    const card = (name, list, src) => {
      const parts = list.filter((x) => !x.isSheet), pcs = parts.reduce((s, x) => s + x.qty, 0);
      const c = mk('div', { className: 'file-card' });
      const del = mk('button', { type: 'button', className: 'icon', textContent: '×', title: T('files.remove') });
      del.setAttribute('aria-label', T('files.removeOf', { name }));
      del.addEventListener('click', () => { if (src) sources.delete(src.id); removeItems(list, HL('hist.remove', { name })); });
      c.appendChild(mk('div', { className: 'fc-top' }, mk('span', { className: 'fc-name', textContent: name, title: name }), del));
      const sub = mk('div', { className: 'fc-sub' }, mk('span', { textContent: T('files.counts', { kinds: T('n.partTypes', { n: parts.length }), pieces: T('n.pieces', { n: pcs }) }) }));
      const g = list[0].group && list.every((x) => x.group === list[0].group) ? groups.get(list[0].group) : null;
      if (g && list.length > 1) {
        const mi = mk('input', { type: 'number', min: 0, step: 1, value: g.mult });
        mi.setAttribute('aria-label', T('files.sets'));
        mi.addEventListener('change', () => {
          const n = Math.max(0, Math.round(parseFloat(mi.value)));
          g.mult = isFinite(n) ? n : 1;
          for (const x of list) x.qty = Math.round(x.baseQty * g.mult);
          renderLists();
          commit(HL('hist.mult', { name: g.name }), 'mult' + g.id);
        });
        sub.appendChild(mk('label', { className: 'mult', title: T('group.mult.title') }, T('files.sets') + ' ×', mi));
      }
      if (src) { sub.appendChild(ImportPanel.chip(src, openImportPanel)); const oc = optionsChip(src); if (oc) sub.appendChild(oc); }
      if (list.some((x) => x.fresh)) sub.appendChild(mk('span', { className: 'tag-new', textContent: T('tag.new') }));
      if (jobs.length > 1) sub.appendChild(moveSelect(list));
      c.appendChild(sub);
      box.appendChild(c);
    };
    for (const [id, list] of bySrc) card(sources.get(id).name, list, sources.get(id));
    for (const [name, list] of loose) card(name, list, null);
    $('btnSplitJobs').hidden = bySrc.size + loose.size < 2;
  }

  // compact list next to the nest view: what is placed
  function renderRail() {
    const box = $('railParts');
    box.innerHTML = '';
    railEls = new Map();
    const parts = items.filter((x) => !x.isSheet);
    $('railCount').textContent = parts.length ? T('parts.count', { n: parts.reduce((s, x) => s + x.qty, 0) }) : '';
    for (const it of parts) {
      const row = mk('div', { className: 'rail-row' + (it.fresh ? ' new' : '') });
      const th = thumb(it);
      th.setAttribute('aria-hidden', 'true');
      const nm = mk('span', { className: 'r-name', textContent: it.name, title: it.name });
      if (it.fresh) nm.appendChild(mk('span', { className: 'tag-new', textContent: T('tag.new') }));
      const st = mk('span', { className: 'r-st' });
      row.append(th, nm, st);
      box.appendChild(row);
      railEls.set(it.id, { row, st, it });
    }
    if (!parts.length) box.appendChild(mk('p', { className: 'hint', textContent: T('rail.none') }));
  }

  // bulk bar: shown while two or more rows are selected
  function renderBulk() {
    const bar = $('bulkBar');
    bar.innerHTML = '';
    const list = items.filter((x) => selected.has(x.id));
    bar.hidden = list.length < 2;
    if (bar.hidden) return;
    const parts = list.filter((x) => !x.isSheet);
    bar.appendChild(mk('b', { textContent: T('bulk.n', { n: list.length }) }));
    if (parts.length) {
      bar.appendChild(mk('label', {}, T('tbl.turning'), rotSelect(parts)));
      const mir = mk('label', { className: 'adv' }, T('tbl.mirror'), noRowClick(mirrorBtn(parts, T('bulk.sel'))));
      bar.appendChild(mir);
    }
    bar.appendChild(mk('label', {}, T('tbl.useAs'), useAsSeg(list)));
    const qi = mk('input', { type: 'number', min: 0, step: 1, placeholder: '#' });
    qi.style.width = '54px';
    qi.setAttribute('aria-label', T('bulk.qty'));
    qi.addEventListener('change', () => {
      const v = Math.max(0, Math.round(parseFloat(qi.value)));
      if (!isFinite(v)) return;
      for (const it of list) { it.qty = v; const g = it.group ? groups.get(it.group) : null; it.baseQty = g && g.mult > 0 ? v / g.mult : v; }
      renderLists(); commit(HL('hist.qtyN', { n: list.length }));
    });
    bar.appendChild(mk('label', {}, T('bulk.qty'), qi));
    bar.appendChild(moveSelect(list));
    if (parts.length > 1 && parts.length === list.length) {
      const tg = mk('button', { type: 'button', className: 'ghost small', textContent: T('bulk.together'), title: T('bulk.together.title') });
      tg.addEventListener('click', () => putTogether(parts));
      bar.appendChild(tg);
    }
    const rm = mk('button', { type: 'button', className: 'ghost small', textContent: T('bulk.remove') });
    rm.addEventListener('click', () => removeItems(list, HL('hist.removeN', { n: list.length })));
    const clr = mk('button', { type: 'button', className: 'link', textContent: T('bulk.clear') });
    clr.addEventListener('click', () => { selected.clear(); renderLists(true); });
    bar.append(rm, clr);
  }

  // smallest standard sheet (in the display system) that holds a part with the margins, either way round
  function sheetFor(it) {
    const m = 2 * (+settings.margin || 0) + 1;
    const lists = STD_SHEETS.filter((g) => g.unit === (Units.isInch() ? 'in' : 'mm') && /Laser/.test(g.label));
    let bestS = null;
    for (const g of lists) for (const [a, b] of g.sizes) {
      const k = g.unit === 'in' ? 25.4 : 1, W = Math.round(a * k * 1000) / 1000, H = Math.round(b * k * 1000) / 1000;
      if (((it.w + m <= W && it.h + m <= H) || (it.h + m <= W && it.w + m <= H)) && (!bestS || W * H < bestS.w * bestS.h)) bestS = { w: W, h: H };
    }
    return bestS;
  }

  // detail pane (right of the table): the selected part(s), every option with a line of explanation, problems with their fix
  function renderDetail() {
    const box = $('partDetail');
    box.innerHTML = '';
    const list = items.filter((x) => selected.has(x.id));
    if (!list.length) {
      box.append(mk('h3', { textContent: T('dt.none.h') }), mk('p', { className: 'hint', textContent: T('dt.none.p') }));
      const probs = [...sources.values()].filter((s) => srcProblems(s));
      if (probs.length) {
        const b = mk('div', { className: 'dt-box warn' }, mk('b', { textContent: T('dt.files.h', { n: probs.length }) }), mk('span', { textContent: T('dt.files.p') }));
        for (const s of probs) { const btn = mk('button', { type: 'button', className: 'ghost', textContent: T('dt.files.btn', { name: s.name }) }); btn.addEventListener('click', () => openImportPanel(s)); b.appendChild(btn); }
        box.appendChild(b);
      }
      return;
    }
    const one = list.length === 1 ? list[0] : null;
    box.appendChild(mk('h3', { textContent: one ? one.name : T('bulk.n', { n: list.length }) }));
    // preview
    const pv = mk('div', { className: 'dt-prev' });
    for (const it of list.slice(0, one ? 1 : 6)) { const t = thumb(it); t.setAttribute('role', 'img'); t.setAttribute('aria-label', it.name); if (!one) t.style.width = '30%'; pv.appendChild(t); }
    box.appendChild(pv);
    if (one) box.appendChild(mk('div', { className: 'hint', textContent: Units.size(one.w, one.h) + (one.holes.length ? ' · ' + T('part.holes', { n: one.holes.length }) : '') + (one.file ? ' · ' + one.file : '') }));
    // problems first
    const nofit = list.filter((x) => !x.isSheet && x.qty > 0 && x.fitWhy);
    if (nofit.length) {
      const it = nofit[0];
      const b = mk('div', { className: 'dt-box bad' }, mk('b', { textContent: T('dt.nofit.h') }), mk('span', { textContent: it.fitWhy }));
      if (one) {
        const asSheet = mk('button', { type: 'button', className: 'primary', textContent: T('dt.nofit.asSheet') });
        asSheet.addEventListener('click', () => setUseAs([it], true));
        b.appendChild(asSheet);
      }
      const s = sheetFor(it);
      if (s) {
        const add = mk('button', { type: 'button', className: 'ghost', textContent: T('dt.nofit.add', { size: Units.size(s.w, s.h, { digits: Units.isInch() ? 1 : 0 }) }) });
        add.addEventListener('click', () => { rectSheets.push({ id: 'r' + Date.now(), w: s.w, h: s.h, qty: 1, grain: null, koMode: 'none' }); renderLists(); commit(HL('hist.addSheet')); toast(T('toast.addedSheet', { size: Units.size(s.w, s.h) })); });
        b.appendChild(add);
      }
      const out = mk('button', { type: 'button', className: 'ghost', textContent: T('dt.nofit.leave') });
      out.addEventListener('click', () => { for (const x of nofit) x.qty = 0; renderLists(); commit(HL('hist.qtyN', { n: nofit.length })); });
      b.appendChild(out);
      box.appendChild(b);
    }
    const turned = list.filter((x) => !x.isSheet && !x.fitWhy && x.fitAngles && x.fitAngles.length);
    if (turned.length) box.appendChild(mk('div', { className: 'dt-box warn' }, mk('b', { textContent: T('dt.turn.h', { a: turned[0].fitAngles[0] }) }), mk('span', { textContent: turned[0].fitTurn || T('chip.turn.title', { a: turned[0].fitAngles[0] }) })));
    const srcs = [...new Set(list.map(srcOf).filter(Boolean))].filter((s) => srcProblems(s));
    for (const s of srcs) {
      const n = srcProblems(s);
      const b = mk('div', { className: 'dt-box warn' }, mk('b', { textContent: T('dt.geom.h', { n }) }), mk('span', { textContent: T('dt.geom.p', { name: s.name }) }));
      const btn = mk('button', { type: 'button', className: 'primary', textContent: T('dt.geom.btn') });
      btn.addEventListener('click', () => openImportPanel(s));
      b.appendChild(btn);
      box.appendChild(b);
    }
    // use as
    const ua = mk('div', { className: 'dt-box' }, mk('b', { textContent: T('tbl.useAs') }), useAsSeg(list, true), mk('span', { className: 'hint', textContent: T('dt.useAs.p') }));
    box.appendChild(ua);
    if (one) {
      const q = mk('div', { className: 'dt-box' }, mk('b', { textContent: one.isSheet ? T('sheet.qty') : T(one.filler ? 'filler.least' : 'tbl.qty') }), stepper(one));
      const fb = fillerBtn([one], true);
      if (fb) q.append(fb, mk('span', { className: 'hint', textContent: T(one.filler ? 'filler.on.title' : 'filler.title') }));
      box.appendChild(q);
    }
    const parts = list.filter((x) => !x.isSheet);
    if (parts.length) {
      const ob = mk('div', { className: 'dt-box' }, mk('b', { textContent: T('dt.ori.h') }));
      ob.appendChild(oriEditor(parts, () => oriChanged(parts)));
      ob.appendChild(mk('span', { className: 'hint', textContent: T('dt.ori.p') }));
      box.appendChild(ob);
    }
    // actions
    const acts = mk('div', { className: 'dt-box' });
    if (one && !one.isSheet && (one.holes.length || one.extras.length)) {
      const ex = mk('button', { type: 'button', className: 'ghost', textContent: T('dt.separate'), title: T('part.separate.title') });
      ex.addEventListener('click', () => explode(one));
      acts.appendChild(ex);
    }
    const rm = mk('button', { type: 'button', className: 'ghost dt-rm', textContent: one ? T('dt.remove') : T('bulk.remove') });
    rm.addEventListener('click', () => removeItems(list, one ? HL('hist.remove', { name: one.name }) : HL('hist.removeN', { n: list.length })));
    acts.appendChild(rm);
    box.appendChild(acts);
  }

  // status word of a part: placed k / qty, does not fit, only fits turned, problems in its drawing, fits
  function partState(it) {
    if (it.isSheet) return { cls: 'mute', text: T('ck.sheet'), title: T('ck.sheet.title') };
    if (!(it.qty > 0) && !it.filler) return { cls: 'mute', text: T('ck.off'), title: '' };
    if (it.fitWhy) return { cls: 'bad', text: T('ck.nofit'), title: it.fitWhy, bad: true };
    if (it.placed !== undefined) {
      const left = Math.max(0, it.qty - it.placed);
      if (it.filler && !left) return { cls: 'ok', text: T('filler.placed', { n: it.placed }), title: T('filler.title'), done: true };
      return { cls: left ? 'bad' : 'ok', text: T('ck.placed', { a: Math.min(it.placed, it.qty), b: it.qty }), title: '', done: !left, partial: !!left };
    }
    if (it.fitAngles && it.fitAngles.length) return { cls: 'warn', text: `↻ ${it.fitAngles[0]}°`, title: it.fitTurn || T('chip.turn.title', { a: it.fitAngles[0] }) };
    return { cls: 'ok', text: T('ck.fits'), title: '' };
  }
  function paintStatus() {
    let remaining = 0, haveRun = false;
    for (const ui of rowEls.values()) {
      const it = items.find((x) => x.id === ui.it.id) || ui.it;
      const s = partState(it);
      ui.ck.innerHTML = '';
      ui.ck.appendChild(mk('span', { className: 'ck ' + s.cls, textContent: s.text, title: s.title }));
      const src = !ui.inGroup && srcOf(it);
      const n = srcProblems(src);
      if (n) { const b = mk('button', { type: 'button', className: 'ck warn', textContent: ' · ' + T('ck.problems', { n }), title: T('dt.geom.btn') }); b.addEventListener('click', (e) => { e.stopPropagation(); openImportPanel(src); }); ui.ck.appendChild(b); }
      ui.row.classList.toggle('nofit', !!s.bad);
      if (s.done || s.partial) haveRun = true;
      if (s.partial) remaining += Math.max(0, it.qty - it.placed);
    }
    for (const ui of railEls.values()) {
      const it = ui.it, s = partState(it);
      ui.st.textContent = s.text; ui.st.title = s.title;
      ui.row.classList.toggle('done', !!s.done); ui.row.classList.toggle('partial', !!s.partial); ui.row.classList.toggle('nofit', !!s.bad);
    }
    for (const ui of groupEls.values()) {
      let pl = 0, qt = 0, any = false, bad = 0;
      for (const it of ui.list) {
        if (it.isSheet || it.qty <= 0) continue;
        if (it.placed !== undefined) { any = true; pl += Math.min(it.placed, it.qty); qt += it.qty; }
        if (it.fitWhy) bad++;
      }
      ui.ck.innerHTML = '';
      if (bad) ui.ck.appendChild(mk('span', { className: 'ck bad', textContent: T('ck.nofitN', { n: bad }) }));
      else if (any) ui.ck.appendChild(mk('span', { className: 'ck ' + (pl >= qt ? 'ok' : 'bad'), textContent: T('ck.placed', { a: pl, b: qt }) }));
      const src = ui.list.map(srcOf).find(Boolean), n = srcProblems(src);
      if (n) { const b = mk('button', { type: 'button', className: 'ck warn', textContent: (bad || any ? ' · ' : '') + T('ck.problems', { n }), title: T('dt.geom.btn') }); b.addEventListener('click', (e) => { e.stopPropagation(); openImportPanel(src); }); ui.ck.appendChild(b); }
    }
    const pr = $('partRemain');
    pr.textContent = haveRun ? (remaining ? ` · ${T('parts.remaining', { n: remaining })}` : ` · ${T('parts.allPlaced')}`) : '';
    pr.className = 'remain' + (haveRun && !remaining ? ' ok' : '');
    updateButtons();
  }
  $('partFilter').addEventListener('input', (e) => { filterText = e.target.value.trim().toLowerCase(); renderLists(true); });

  // outline of a rectSheets entry: a plain rectangle, or the drawn / photographed shape it carries
  const sheetRings = (r) => (r.shape && r.shape.rings && r.shape.rings.length ? r.shape.rings : [[[0, 0], [r.w, 0], [r.w, r.h], [0, r.h]]]);
  const sheetArea = (r) => (r.shape ? sheetRings(r).reduce((a, g, i) => a + (i ? -1 : 1) * Math.abs(Geo.area(g)), 0) : r.w * r.h);
  const sizeText = (w, h) => Units.size(w, h, { digits: Units.isInch() ? 2 : 0 });
  // a sheet from the material library (js/stock.js) knows its entry: r.stock = id, r.mat = its name when it was added
  const matLabel = (e) => [e.material, e.th ? Units.fmtU(e.th, { digits: Units.isInch() ? 3 : e.th % 1 ? 1 : 0 }) : ''].filter(Boolean).join(' ');
  const matOf = (h) => { const e = h.stock && Stock.get(h.stock); return e ? matLabel(e) : h.mat || ''; };
  const stockLabel = (e) => (matLabel(e) + ' · ' + sizeText(e.w, e.h)).replace(/^ · /, '');
  const sheetTitle = (r) => (r.stock && matOf(r) ? matOf(r) + ' · ' : '') + plainTitle(r);
  const plainTitle = (r) => (r.shape && r.shape.kind === 'drawn' ? r.name || sizeText(r.w, r.h) : !r.shape ? sizeText(r.w, r.h) : r.name || (r.shape.kind !== 'photo' && window.SheetShapes ? SheetShapes.label(r.shape.kind, r.shape.p) : T('shape.photo') + ' ' + sizeText(r.w, r.h)));
  /* The sheets in the order they are used: outlines drawn in a file, the sheets added here, parts used as a sheet, until the arrows
   * change it (ord on every one of them; what is added later comes last). */
  function sheetOrder() {
    const drawn = items.filter((it) => it.isSheet), l = drawn.filter((it) => it.srcSheet).concat(rectSheets, drawn.filter((it) => !it.srcSheet));
    const at = (h) => (h.ord == null ? Infinity : h.ord);
    return l.map((h, i) => [h, i]).sort((a, b) => (at(a[0]) === at(b[0]) ? a[1] - b[1] : at(a[0]) - at(b[0]))).map((x) => x[0]);
  }
  function moveSheet(h, by) {
    const l = sheetOrder(), i = l.indexOf(h), j = i + by;
    if (i < 0 || j < 0 || j >= l.length) return;
    l.splice(j, 0, l.splice(i, 1)[0]);
    l.forEach((x, k) => { x.ord = k; });
    renderLists(); commit(HL('hist.sheetOrder'));
    const again = document.querySelector(`#sheets .sheet-row:nth-of-type(${j + 1}) .${by < 0 ? 'sheet-up' : 'sheet-down'}`);
    if (again && !again.disabled) again.focus();
  }
  /* Several kinds of sheets: the app chooses which to use (js/sheet-mix.js) until the user gives them an order, with the arrows or by
   * taking the tick away. No order (ord) on any of them = the app chooses. */
  const autoSheets = () => { const l = sheetOrder(); return l.length > 1 && l.every((h) => h.ord == null); };
  $('sheetAuto').addEventListener('change', (e) => {
    sheetOrder().forEach((h, k) => { if (e.target.checked) delete h.ord; else h.ord = k; });
    renderLists(); commit(HL('hist.sheetOrder'));
  });
  // unlimited: as many as the job needs (see buildJob); the number typed before comes back when it is switched off
  function endless(h, ql, q) {
    if (h.inf) { q.hidden = true; ql.append(mk('b', { className: 'sheet-inf', textContent: '∞' })); }
    const b = mk('button', { type: 'button', className: 'icon sheet-tool' + (h.inf ? ' on' : ''), textContent: '∞', title: T(h.inf ? 'sheet.inf.off' : 'sheet.inf.on') });
    b.setAttribute('aria-label', T('sheet.inf')); b.setAttribute('aria-pressed', !!h.inf);
    b.addEventListener('click', () => { if (h.inf) delete h.inf; else { h.inf = true; if (!(h.qty > 0)) h.qty = 1; } renderLists(); commit(HL('hist.sheetQty')); });
    return b;
  }
  function orderButtons(h, l) {
    const i = l.indexOf(h);
    if (l.length < 2) return [];
    return [[-1, 'sheet-up', '↑', 'sheet.up', i === 0], [1, 'sheet-down', '↓', 'sheet.down', i === l.length - 1]].map(([by, cls, sign, key, off]) => {
      const b = mk('button', { type: 'button', className: 'icon sheet-tool ' + cls, textContent: sign, title: T(key), disabled: off });
      b.setAttribute('aria-label', T(key)); b.addEventListener('click', () => moveSheet(h, by));
      return b;
    });
  }
  function renderSheets() {
    const order = sheetOrder(), rows = new Map();
    renderSheetPickers();
    $('partSheets').hidden = !items.length;
    $('sheetAutoRow').hidden = order.length < 2; $('sheetAuto').checked = autoSheets();
    renderRailSheets(order);
    $('psCount').textContent = order.length ? T(order.length > 1 ? 'ps.count' : 'ps.count1', { kinds: order.length, n: order.some((h) => h.inf) ? '∞' : order.reduce((t, h) => t + (h.qty > 0 ? h.qty : 0), 0) }) : '';
    const sl = $('sheets');
    sl.innerHTML = '';
    for (const r of rectSheets) {
      const row = document.createElement('div');
      row.className = 'item sheet-row';
      const rings = sheetRings(r), t = { w: r.w, h: r.h, outer: rings[0], holes: rings.slice(1), isSheet: true };
      row.appendChild(thumb(t, keepoutRings(r)));
      const dims = document.createElement('div');
      dims.className = 'sheet-dims';
      // a length input shows the stored mm value in the display unit and only writes back when the user edits it
      const wI = lenInput(r.w, (v) => { r.w = v; resyncFixtures(r, r.w, r.h); renderLists(); commit(HL('hist.sheetW'), 'sw' + r.id); }, 2, true); wI.classList.add('sh-w');
      const hI = lenInput(r.h, (v) => { r.h = v; resyncFixtures(r, r.w, r.h); renderLists(); commit(HL('hist.sheetH'), 'sh' + r.id); }, 2, true); hI.classList.add('sh-h');
      const un = document.createElement('span'); un.className = 'unit'; un.textContent = Units.label();
      if (r.shape) { // a drawn or photographed shape: its name and size, changed in its own dialog
        dims.classList.add('sheet-shaped');
        const own = !r.stock && r.shape.kind !== 'drawn', ed = mk('button', { type: 'button', className: 'ghost small', textContent: T('shape.edit'), hidden: !own });
        ed.setAttribute('aria-label', T('shape.editOf', { name: sheetTitle(r) }));
        ed.addEventListener('click', () => editShape(r));
        dims.append(mk('b', { textContent: r.stock ? matOf(r) || plainTitle(r) : r.shape.kind === 'photo' ? r.name || T('shape.photo') : r.shape.kind === 'drawn' ? plainTitle(r) : T('shape.' + r.shape.kind), title: sheetTitle(r) }), mk('small', { className: 'dim', textContent: sizeText(r.w, r.h) }), ed);
      } else if (r.stock) { // from the library: its size is fixed
        dims.classList.add('sheet-shaped');
        dims.append(mk('b', { textContent: matOf(r) || plainTitle(r), title: sheetTitle(r) }), mk('small', { className: 'dim', textContent: sizeText(r.w, r.h) }));
      } else dims.append(wI, '×', hI, un);
      const q = numInput(r.qty, (v) => { r.qty = Math.max(0, Math.round(v)); updateSteps(); commit(HL('hist.sheetQty'), 'sq' + r.id); });
      q.className = 'qty'; q.min = 0; q.title = T('sheet.qty.title');
      const ql = document.createElement('label'); ql.className = 'qty-l'; ql.append(T('sheet.qty'), q);
      row.append(dims, ql);
      const sub = document.createElement('div'); sub.className = 'p-sub';
      sub.appendChild(grainLabel(r.grain, (v) => { r.grain = v; renderLists(); commit(HL('hist.sheetGrain')); }));
      const del = document.createElement('button'); del.className = 'icon'; del.textContent = '×'; del.title = T('sheet.remove');
      del.addEventListener('click', () => { if (editingHolder === r) closeEditor(); rectSheets = rectSheets.filter((x) => x !== r); renderLists(); commit(HL('hist.sheetRemove')); });
      sub.appendChild(sheetButtons(stockTool(r), endless(r, ql, q), ...orderButtons(r, order), del));
      row.appendChild(sub);
      row.appendChild(koRow(r, r.w, r.h, rings, sheetTitle(r)));
      rows.set(r, row);
    }
    for (const it of items.filter((x) => x.isSheet)) {
      const row = document.createElement('div');
      row.className = 'item sheet-row';
      row.appendChild(thumb(it, keepoutRings(it)));
      const nm = document.createElement('div'); nm.className = 'name';
      nm.innerHTML = `<div title="${esc(it.name)}">${esc(it.name)}</div>`;
      const q = numInput(it.qty, (v) => { it.qty = Math.max(0, Math.round(v)); renderLists(); commit(HL('hist.shapeSheetQty', { name: it.name }), 'sq' + it.id); });
      q.className = 'qty';
      const ql = document.createElement('label'); ql.className = 'qty-l'; ql.append(T('sheet.qty'), q);
      row.append(nm, ql);
      const sub = document.createElement('div'); sub.className = 'p-sub';
      const info = document.createElement('div'); info.className = 'p-info';
      info.innerHTML = `<small class="dim">${esc(T('sheet.shape'))} · ${Units.size(it.w, it.h, { digits: Units.isInch() ? 2 : 0 })}</small>`;
      info.appendChild(grainLabel(it.grain, (v) => { it.grain = v; renderLists(); commit(HL('hist.shapeSheetGrain', { name: it.name })); }));
      sub.appendChild(info);
      const un = document.createElement('button'); un.className = it.srcSheet ? 'icon' : 'ghost small'; un.textContent = it.srcSheet ? '×' : T('sheet.toPart'); un.title = T(it.srcSheet ? 'sheet.remove' : 'sheet.usePart');
      un.addEventListener('click', () => {
        // the outer outline of a file: only the sheet goes, the shapes inside it stay parts
        if (it.srcSheet) { removeItems([it], HL('hist.remove', { name: it.name })); return; }
        if (editingHolder === it) closeEditor();
        it.isSheet = false; renderLists();
        commit(HL('hist.usedAsPart', { name: it.name }));
      });
      sub.appendChild(sheetButtons(stockTool(it), endless(it, ql, q), ...orderButtons(it, order), un));
      row.appendChild(sub);
      row.appendChild(koRow(it, it.w, it.h, [it.outer].concat(it.holes), it.name));
      rows.set(it, row);
    }
    for (const h of order) if (rows.has(h)) sl.appendChild(rows.get(h));
    const open = order.findIndex((h) => h.inf);
    if (order.length > 1) sl.appendChild(mk('p', { className: 'hint', textContent: T(open >= 0 && open < order.length - 1 ? 'sheet.order.inf' : 'sheet.order') }));
    if (!rectSheets.length && !items.some((x) => x.isSheet)) sl.innerHTML = `<div class="hint">${esc(T('sheet.none'))}</div>`;
  }
  // the nest screen only lists the sheets; they are changed in step 1
  function renderRailSheets(order) {
    $('railSheets').replaceChildren(...order.map((h) => {
      const rings = h.isSheet ? [h.outer].concat(h.holes) : sheetRings(h), name = h.isSheet ? h.name : sheetTitle(h);
      const th = thumb({ w: h.w, h: h.h, outer: rings[0], holes: rings.slice(1), isSheet: true }, keepoutRings(h));
      th.setAttribute('aria-hidden', 'true');
      return mk('div', { className: 'rail-row' }, th, mk('span', { className: 'r-name', textContent: name, title: name }), mk('span', { className: 'r-st', textContent: h.inf ? '∞' : '× ' + (h.qty | 0) }));
    }));
    if (!order.length) $('railSheets').append(mk('p', { className: 'hint', textContent: T('sheet.none') }));
  }
  // the library side of a sheet: how many are in stock, or the button that keeps the sheet in the library
  function stockTool(h) {
    if (!Stock.on()) return null;
    const e = h.stock && Stock.get(h.stock);
    if (h.stock) {
      const own = e ? Stock.booked(activeJob && activeJob.bookKey, e.id) : 0, n = e ? e.qty + own : 0, few = !e || (!h.inf && h.qty > n);
      return mk('small', { className: 'stock-left' + (few ? ' few' : ''), textContent: e ? T('stock.left', { n: e.qty }) + (own ? ' + ' + T('stock.own', { n: own }) : '') : T('stock.gone'), title: T(few ? 'stock.few.title' : 'stock.left.title') });
    }
    const b = mk('button', { type: 'button', className: 'ghost small stock-keep', textContent: T('stock.toLib'), title: T('stock.toLib.title') });
    b.addEventListener('click', () => {
      const id = h.id, item = !!h.isSheet, shape = item ? { kind: 'drawn', rings: [h.outer].concat(h.holes) } : h.shape;
      openStock({ w: h.w, h: h.h, qty: Math.max(1, h.qty | 0), grain: h.grain, shape, done: (stock) => {
        const now = (item ? items : rectSheets).find((x) => x.id === id); // (undo may have replaced the object)
        if (now) { now.stock = stock; now.mat = matLabel(Stock.get(stock)); renderLists(); commit(HL('hist.stock')); }
        toast(T('stock.kept', { name: stockLabel(Stock.get(stock)) }));
      } });
    });
    return b;
  }
  function openStock(fill) {
    Stock.open({ T, Units, fill, toast: (m) => toast(m), label: stockLabel, toJob: fromStock, download: (name, text) => saveFile(name, text, 'application/json'), changed: () => { renderSheets(); updateSteps(); } });
  }
  // sheets of the library go into the open job: as many as there are (the nesting uses as few as it can)
  function fromStock(e) {
    if (!e) return;
    const was = rectSheets.find((r) => r.stock === e.id);
    if (was) { toast(T('stock.already', { name: stockLabel(e) })); return; }
    // the first sheet is the empty default of a new job: the real sheet takes its place
    if (rectSheets.length === 1 && rectSheets[0].id === 'r1' && !best && !run && rectSheets[0].w === FIRST_SHEET.w && rectSheets[0].h === FIRST_SHEET.h && rectSheets[0].qty === 1 && !rectSheets[0].stock) rectSheets = [];
    rectSheets.push(Object.assign({ id: 'r' + Date.now(), w: e.w, h: e.h, qty: e.qty, grain: e.grain, koMode: 'none', stock: e.id, mat: matLabel(e) }, e.shape ? { shape: jclone(e.shape), name: '' } : {}));
    renderLists();
    commit(HL('hist.addSheet'));
    toast(T('toast.addedSheet', { size: stockLabel(e) }));
  }
  function grainSelect(v, cb) {
    const s = document.createElement('select');
    s.title = T('sheet.grain.title');
    s.className = 'grain-sel';
    for (const [val, t] of [['n', '–'], ['0', '↔'], ['90', '↕']]) s.appendChild(Object.assign(document.createElement('option'), { value: val, textContent: t }));
    s.value = v === 0 ? '0' : v === 90 ? '90' : 'n';
    s.addEventListener('change', () => cb(s.value === 'n' ? null : parseInt(s.value, 10)));
    return s;
  }
  function grainLabel(v, cb) {
    const l = document.createElement('label'); l.className = 'grain-l'; l.append(T('sheet.grain'), grainSelect(v, cb));
    return l;
  }
  function numInput(v, cb) {
    const i = document.createElement('input'); i.type = 'number'; i.min = 0; i.step = 'any'; i.value = v;
    i.addEventListener('change', () => { const n = parseFloat(i.value); if (n >= 0) cb(n); });
    return i;
  }
  // a length stored in mm, shown and typed in the display unit (d = decimals shown in mm)
  function lenInput(mm, cb, d, positive) {
    const i = document.createElement('input'); i.type = 'number'; i.min = 0; i.step = 'any'; i.value = Units.inp(mm, d);
    i.addEventListener('change', () => { const n = Units.parse(i.value); if (positive ? n > 0 : n >= 0) cb(n); else i.value = Units.inp(mm, d); });
    return i;
  }

  // ---------- sheet editor (keepouts and fixture zones; see js/sheet-editor.js) ----------
  let editingHolder = null; // the rectSheets entry or shape-sheet item being edited
  let viewHook = null;
  function resyncFixtures(holder, w, h) { if (holder.fixtures && holder.fixtures.pos && holder.fixtures.pos.length) SheetEditor.syncFixtures(holder, w, h); }
  function keepoutCount(h) { return (h.keepouts || []).length; }
  // "Edit" + remove buttons for a sheet row
  function sheetButtons(...buttons) {
    const wrap = document.createElement('div');
    wrap.className = 'row sheet-btns';
    wrap.append(...buttons.filter(Boolean));
    return wrap;
  }
  // "No-cut zones" line of a sheet row: None / Automatic / Manual, plus Adjust (automatic) or Edit (manual)
  const fixtureCount = (h) => (h.keepouts || []).filter((k) => k.fixture).length;
  function koRow(holder, w, h, ringsList, title) {
    const row = document.createElement('div');
    row.className = 'ko-row';
    const mode = koModeOf(holder);
    const lab = document.createElement('label');
    lab.title = T('ko.title');
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', T('ko.aria'));
    for (const [v, tx] of [['none', T('ko.none')], ['auto', T('ko.auto')], ['manual', T('ko.manual')]]) sel.appendChild(Object.assign(document.createElement('option'), { value: v, textContent: tx }));
    sel.value = mode;
    sel.addEventListener('change', () => setKoMode(holder, sel.value, () => openEditor(holder, w, h, ringsList, title, false)));
    lab.append(T('ko.label'), sel);
    row.appendChild(lab);
    if (mode !== 'none') {
      const n = mode === 'auto' ? fixtureCount(holder) : keepoutCount(holder);
      const b = document.createElement('button');
      b.className = 'ghost small';
      b.textContent = mode === 'auto' ? (n ? `${T('ko.adjust')} (${n})` : T('ko.adjust')) : (n ? `${T('ko.edit')} (${n})` : T('ko.edit'));
      b.title = mode === 'auto' ? T('ko.adjust.title') : T('ko.edit.title') + (n ? T('ko.edit.n', { n }) : '.');
      b.addEventListener('click', () => openEditor(holder, w, h, ringsList, title, mode === 'auto'));
      row.appendChild(b);
    }
    return row;
  }
  function setKoMode(holder, mode, openIt) {
    holder.koMode = mode;
    if (mode === 'auto') { // first time: the four corners, 10 mm circles, 15 mm in from the edges
      SheetEditor.ensure(holder);
      if (!holder.fixtures.pos.length) { holder.fixtures.pos = ['tl', 'tr', 'bl', 'br']; holder.fixtures.dia = 10; holder.fixtures.inset = 15; }
      SheetEditor.syncFixtures(holder, holder.w, holder.h);
    }
    renderLists();
    commit(HL('hist.koMode'));
    if (mode === 'manual' && openIt) openIt();
  }
  function openEditor(holder, w, h, ringsList, title, fixturesOnly) {
    if (run) { toast(T('toast.pauseEdit')); return; }
    if (!(w > 0 && h > 0)) return;
    editingHolder = holder;
    const from = screen; // (the zones are drawn in the view of the nest screen; Done goes back)
    if (from === 'parts') setScreen('nest');
    $('empty').hidden = true; $('ready').hidden = true; $('stats').hidden = true;
    SheetEditor.open({
      holder, w, h, rings: ringsList, title, fixturesOnly: !!fixturesOnly,
      host: {
        view: $('view'), scene: $('scene'), main: document.querySelector('main'),
        fit: (fw, fh) => fit(fw, fh),
        getView: () => Object.assign({}, viewBox),
        setView: (v) => { viewBox = v; applyView(); },
        setViewHook: (fn) => { viewHook = fn; },
        onChange: () => { renderSheets(); scheduleCheck(); },
        onDone: () => {
          editingHolder = null;
          $('empty').hidden = items.length > 0 || !!best;
          $('stats').hidden = !best;
          renderLists();
          commit(HL('hist.koZones')); // everything drawn in the editor is one step
          setStatus(() => (best ? T('status.best', { s: summary(best.layout) }) : T('status.ready')));
          // (the editor is closed by then) back to the sheets; the view gets its layout back
          setTimeout(() => { if (from === 'parts' && !run) goStep(2); else if (shownLayout && shownLookup) drawLayout(shownLayout, shownLookup, false); updateSteps(); }, 0);
        },
      },
    });
    setStatus(() => T('status.editing'));
  }
  function closeEditor() { if (SheetEditor.isOpen()) SheetEditor.close(); }

  // polygon rings of a holder's keepouts (what the engine, the view and the exports use)
  // none: no zones are sent to the nest (drawn shapes are kept, just ignored); auto: fixture zones only; manual: everything
  function keepoutRings(h) {
    const mode = koModeOf(h);
    if (mode === 'none') return [];
    if (mode === 'auto') { if (h.fixtures && h.fixtures.pos && h.fixtures.pos.length) SheetEditor.syncFixtures(h, h.w, h.h); return SheetEditor.rings((h.keepouts || []).filter((k) => k.fixture)); }
    return SheetEditor.rings(h.keepouts);
  }
  // stored zones the mode ignores (drawn dimmed in the result view)
  function ignoredRings(h) {
    const mode = koModeOf(h);
    if (mode === 'manual') return [];
    return SheetEditor.rings((h.keepouts || []).filter((k) => mode === 'none' || !k.fixture));
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  $('addSheet').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const w = Units.parse(f.w.value), h = Units.parse(f.h.value), q = parseInt(f.q.value, 10) || 1; // typed in the display unit, stored in mm
    if (!(w > 0 && h > 0)) return;
    rectSheets.push({ id: 'r' + Date.now(), w, h, qty: q, grain: null, koMode: 'none' });
    renderLists();
    commit(HL('hist.addSheet'));
  });

  // standard sheet sizes: metric in mm, imperial in inches (stored exactly: 48 in = 1219.2 mm)
  const STD_SHEETS = [
    { label: 'std.metricWood', unit: 'mm', sizes: [[300, 200], [400, 300], [500, 300], [600, 400], [610, 610], [750, 500], [760, 760], [1220, 610], [1220, 1220], [1250, 625], [1250, 1250], [1525, 760], [1525, 1525], [2440, 610], [2440, 1220], [2500, 1250], [3050, 1525]] },
    { label: 'std.metricLaser', unit: 'mm', sizes: [[300, 200], [400, 300], [400, 400], [500, 300], [600, 400], [700, 500], [900, 600], [1000, 600], [1000, 800], [1300, 900], [1500, 1500], [1600, 1000], [2500, 1300], [2500, 1500], [3000, 1500], [4000, 2000], [6000, 2000]] },
    { label: 'std.imperialWood', unit: 'in', sizes: [[12, 12], [20, 12], [24, 24], [30, 15], [30, 24], [30, 30], [48, 24], [48, 48], [60, 30], [60, 60], [96, 24], [96, 48]] },
    { label: 'std.imperialLaser', unit: 'in', sizes: [[12, 8], [16, 12], [16, 16], [20, 12], [24, 12], [24, 16], [24, 18], [28, 20], [32, 20], [36, 24], [40, 28], [48, 36], [60, 60], [96, 48], [98, 51], [120, 60], [144, 72], [160, 80]] },
  ];
  const stdGroups = []; // optgroup elements, relabelled when the language changes
  (function fillStdSheets() {
    const sel = $('stdSheet');
    STD_SHEETS.forEach((g, gi) => {
      const og = document.createElement('optgroup');
      og.label = T(g.label);
      stdGroups.push([og, g.label]);
      g.sizes.forEach(([w, h], si) => {
        const o = document.createElement('option');
        o.value = gi + ':' + si;
        o.textContent = g.unit === 'in' ? `${w} × ${h} in (${Math.round(w * 25.4)} × ${Math.round(h * 25.4)} mm)` : `${w} × ${h} mm`;
        og.appendChild(o);
      });
      sel.appendChild(og);
    });
    sel.addEventListener('change', () => {
      if (!sel.value) return;
      const [gi, si] = sel.value.split(':').map(Number);
      const g = STD_SHEETS[gi], [w, h] = g.sizes[si];
      const k = g.unit === 'in' ? 25.4 : 1;
      const mm = (v) => Math.round(v * k * 1000) / 1000;
      rectSheets.push({ id: 'r' + Date.now(), w: mm(w), h: mm(h), qty: 1, grain: null, koMode: 'none' });
      renderLists();
      commit(HL('hist.addSheetStd', { size: sel.options[sel.selectedIndex].textContent }));
      toast(T('toast.addedSheet', { size: sel.options[sel.selectedIndex].textContent }));
      sel.value = '';
    });
  })();

  // ---------- materials: spacing, edge, turning and sheets under a name (js/materials.js, kept in this browser) ----------
  let matNow = ''; // the one picked or saved last
  function fillMaterials() {
    const sel = $('matPick'), l = JobHelp.materials.list();
    if (!l.some((m) => m.name === matNow)) matNow = '';
    sel.textContent = '';
    const none = document.createElement('option'); none.value = ''; none.textContent = T(l.length ? 'mat.pick' : 'mat.none'); sel.appendChild(none);
    for (const m of l) { const o = document.createElement('option'); o.value = m.name; o.textContent = m.name; sel.appendChild(o); }
    sel.value = matNow; sel.disabled = !l.length;
    $('matDel').hidden = !matNow;
  }
  function useMaterial(name) {
    const m = JobHelp.materials.get(name);
    if (!m) { fillMaterials(); return; }
    if (run) { toast(T('toast.pauseFirst')); fillMaterials(); return; }
    Object.assign(settings, m.settings);
    for (const f of Object.keys(m.settings)) showField(f);
    showField('keepoutGap');
    if (m.sheets.length) rectSheets = m.sheets.map((s, i) => Object.assign({ id: 'r' + Date.now() + i, koMode: 'none' }, s));
    matNow = m.name;
    fillMaterials(); renderLists();
    commit(HL('hist.material', { name: m.name }));
    updateSteps(); restartNeeded(); scheduleCheck();
    toast(T('mat.used', { name: m.name, gap: Units.fmtU(settings.spacing), edge: Units.fmtU(settings.margin) }));
  }
  $('matPick').addEventListener('change', (e) => { if (e.target.value) useMaterial(e.target.value); else { matNow = ''; fillMaterials(); } });
  $('matSave').addEventListener('click', () => { $('matForm').hidden = false; $('matName').value = matNow; $('matName').focus(); $('matName').select(); });
  $('matCancel').addEventListener('click', () => { $('matForm').hidden = true; });
  $('matForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('matName').value.trim();
    if (!name) { $('matName').focus(); return; }
    const set = {};
    for (const f of JobHelp.materials.FIELDS) set[f] = settings[f] === undefined ? null : settings[f];
    // plain sheets only: a drawn or photographed leftover is one piece, not a material
    const ok = JobHelp.materials.save(name, { settings: set, sheets: rectSheets.filter((x) => !x.shape) });
    if (ok) { matNow = JobHelp.materials.get(name).name; $('matForm').hidden = true; }
    fillMaterials();
    toast(ok ? T('mat.saved', { name }) : T('mat.fail'));
  });
  $('matDel').addEventListener('click', () => { const name = matNow; if (!name || !confirm(T('mat.sure', { name }))) return; JobHelp.materials.remove(name); matNow = ''; fillMaterials(); toast(T('mat.gone', { name })); });
  fillMaterials();
  I18n.onChange(fillMaterials);

  // ---------- special sheets: L, U, triangle, from a photo ----------
  const shapeDialog = (kind) => (kind === 'photo' ? window.PhotoSheet : window.SheetShapes);
  function addShape(kind) {
    const d = shapeDialog(kind);
    if (!d) return;
    d.open({ kind }, (o) => {
      rectSheets.push({ id: 'r' + Date.now(), w: o.w, h: o.h, qty: o.qty || 1, grain: null, koMode: 'none', name: o.name || '', shape: { kind: o.kind, p: o.p, rings: o.rings } });
      renderLists();
      commit(HL('hist.addSheet'));
      toast(T('toast.addedSheet', { size: sheetTitle(rectSheets[rectSheets.length - 1]) }));
    });
  }
  function editShape(r) {
    const d = shapeDialog(r.shape.kind);
    if (!d) return;
    const id = r.id;
    d.open({ kind: r.shape.kind, p: jclone(r.shape.p), qty: r.qty, name: r.name, rings: jclone(r.shape.rings), edit: true }, (o) => {
      const at = rectSheets.findIndex((x) => x.id === id); // (undo may have replaced the object)
      if (at < 0) return;
      const n = rectSheets[at];
      Object.assign(n, { w: o.w, h: o.h, qty: o.qty == null ? n.qty : o.qty, name: o.name || '', shape: { kind: o.kind, p: o.p, rings: o.rings } });
      resyncFixtures(n, n.w, n.h);
      renderLists();
      commit(HL('hist.sheetShape'));
    });
  }
  for (const b of document.querySelectorAll('[data-shape]')) b.addEventListener('click', () => addShape(b.dataset.shape));
  // "use a part as sheet" and "my sheets" (special sheets of all jobs, and plain sizes that other jobs use)
  function renderSheetPickers() {
    const ms = $('mySheets'), lib = Stock.list().filter((e) => e.qty > 0), sp = $('stockPick');
    sp.replaceChildren(mk('option', { value: '', textContent: T(lib.length ? 'stock.pick' : 'stock.empty') }), ...lib.map((e) => mk('option', { value: e.id, textContent: stockLabel(e) + ' · ' + T('stock.left', { n: e.qty }) })));
    sp.disabled = !lib.length;
    const opt = (v, t) => mk('option', { value: v, textContent: t });
    const seen = new Map();
    for (const j of jobs || []) for (const r of j === activeJob ? rectSheets : j.live.rect) {
      const k = JSON.stringify([r.w, r.h, r.shape ? r.shape.rings : 0]);
      if (!seen.has(k)) seen.set(k, { r, jobs: new Set() });
      seen.get(k).jobs.add(j);
    }
    mySheets = [...seen.values()].filter((x) => !x.jobs.has(activeJob));
    ms.replaceChildren(opt('', T('sheets.mine')), ...mySheets.map((x, i) => opt(String(i), `${sheetTitle(x.r)} · ${[...x.jobs].map(jobName).join(', ')}`)));
    ms.parentNode.hidden = !mySheets.length;
  }
  var mySheets = [];
  $('stockPick').addEventListener('change', (e) => { const x = Stock.get(e.target.value); e.target.value = ''; fromStock(x); });
  $('btnStock').addEventListener('click', () => openStock(null));
  $('btnStockMenu').addEventListener('click', () => { $('smClose').click(); openStock(null); });
  function showStock() { const on = Stock.on(); $('manageStock').checked = on; $('btnStockMenu').hidden = !on; $('stockPick').parentNode.hidden = !on; }
  $('manageStock').addEventListener('change', (e) => { if (!Stock.setOn(e.target.checked)) toast(T('stock.fail')); showStock(); renderSheets(); });
  showStock();
  window.addEventListener('storage', (e) => { if (e.key === Stock.KEY || e.key === Stock.KEY + '-on') { showStock(); renderSheets(); } }); // (changed in another tab)
  $('mySheets').addEventListener('change', (e) => {
    const m = mySheets[+e.target.value];
    if (e.target.value === '' || !m) return;
    rectSheets.push(Object.assign(jclone(m.r), { id: 'r' + Date.now(), qty: 1 }));
    renderLists();
    commit(HL('hist.addSheet'));
    toast(T('toast.addedSheet', { size: sheetTitle(m.r) }));
  });

  // ---------- nesting run ----------
  const jobCfg = () => ({
    spacing: +settings.spacing || 0, margin: +settings.margin || 0, rotations: settings.freeRotation ? 4 : Math.max(1, settings.rotations | 0), freeRotation: !!settings.freeRotation, // (free: the search starts from quarter turns and long edges, the solver and the push step turn parts to any angle)
    trueShape: settings.trueShape, partInPart: settings.partInPart, tolerance: Math.max(0, +settings.tolerance || 0),
    placement: settings.placement, allRotations: settings.allRotations, snug: settings.snug, sets: settings.sets !== false, fillHoles: settings.fillHoles !== false, preRotate: settings.preRotate !== false, largestFirst: !!settings.largestFirst,
    edgeAlign: !!(settings.edgeAlign || settings.freeRotation), edgeMatch: !!settings.edgeMatch, seedDrawn: settings.seedDrawn !== false, patterns: settings.patterns !== false, sparrow: settings.sparrow !== false, pour: settings.sparrow !== false, separate: settings.separate !== false, adaptive: settings.adaptive !== false,
    sepHoles: settings.sepHoles === true, sepSmartSwap: settings.sepSmartSwap === true, sepFine: settings.sepFine === true || !!settings.freeRotation, sepSets: settings.sepSets === true, sepGoal: settings.sepGoal === true, geometrySeed: !!settings.geometrySeed, globalRepair: !!settings.globalRepair, progressive: !!settings.progressive, clipper2: !!settings.clipper2, shareNfp: !!settings.shareNfp, persistentRepair: !!settings.persistentRepair, sheetFill: settings.sheetFill !== false,
    offcutMin: Math.max(0, +settings.offcutMin || 0),
    keepoutGap: settings.keepoutGap != null && settings.keepoutGap >= 0 ? +settings.keepoutGap : autoKeepoutGap(),
  });
  // Everything that decides what the search computes: parts (shape, quantity, orientation), sheets (size, quantity,
  // grain, no-cut zones) and the nesting settings. A paused search can only be resumed while this stays the same.
  const workSig = (it) => (it.extras || []).map((e) => (e.info ? 'i' : 'w')).join('') + (it.join ? 'j' + it.join.length : '');
  function jobSig() {
    try {
      const parts = items.filter(inNest).map((it) => [it.id, isFiller(it) ? 'f' + it.qty : it.qty, it.area, it.w, it.h, it.outer.length, it.holes.length, workSig(it), jobOrient(it, true), !!it.noFill]);
      const order = sheetOrder(), many = (h) => (h.inf ? 'inf' : h.qty);
      const shapes = items.filter((x) => x.isSheet && x.qty > 0).map((it) => [order.indexOf(it), it.id, many(it), it.area, it.w, it.h, it.grain == null ? null : it.grain, keepoutRings(it)]);
      const rects = rectSheets.filter((r) => r.qty > 0 && r.w > 0 && r.h > 0).map((r) => [order.indexOf(r), r.w, r.h, many(r), r.grain == null ? null : r.grain, keepoutRings(r)].concat(r.shape ? [r.shape.rings] : []));
      if (locks.length) parts.push(['locks', locks]);
      return JSON.stringify([parts, shapes, rects, jobCfg()].concat(autoSheets() ? ['auto'] : []));
    } catch (e) { return 'unknown ' + Math.random(); }
  }
  // filler parts (js/filler.js): as many extra copies as fit once the number of sheets stands; the quantity is what must be there at least
  const isFiller = (x) => !x.isSheet && !!x.filler, inNest = (x) => !x.isSheet && (x.qty > 0 || !!x.filler);
  function buildJob(opts) {
    let partItems = items.filter((x) => !x.isSheet && x.qty > 0);
    const extra = items.filter((x) => isFiller(x) && !(x.qty > 0)), only = !partItems.length && extra.length; // (fillers alone: one copy starts a sheet)
    if (only) partItems = [extra.shift()];
    const nTypes = partItems.length, wanted = (it) => (it.qty > 0 ? it.qty : 1);
    const sheetDefs = [];
    const grainOf = (g) => (g === 0 || g === 90 ? g : null);
    // in the order of the list: an outline drawn in an imported file comes first (the drawing was made for it), see sheetOrder
    const nParts = partItems.reduce((n, x) => n + wanted(x), 0), partArea = partItems.reduce((n, x) => n + wanted(x) * x.area, 0);
    const many = (h, area) => (h.inf ? Math.min(nParts, Math.max(40, Math.ceil(4 * partArea / Math.max(1, area))), 400) || 1 : h.qty); // unlimited: more than any layout takes
    // a sheet with locked parts is a kind of its own, used before the other sheets of its entry
    const plan = lockPlan(partItems);
    const addDef = (h, d) => {
      const l = plan.on.get(h.id) || [];
      for (const [n, parts] of l) sheetDefs.push(Object.assign({}, d, { qty: 1, holder: h.id, n, locked: parts }));
      if (d.qty > l.length) sheetDefs.push(Object.assign(d, { qty: d.qty - l.length, holder: h.id }));
    };
    for (const h of sheetOrder()) {
      if (h.isSheet) { const it = h; if (it.qty > 0) addDef(h, { stock: it.stock, name: it.name, rings: [it.outer].concat(it.holes), w: it.w, h: it.h, qty: many(it, it.area), area: it.area, grain: grainOf(it.grain), keepouts: keepoutRings(it), ignored: ignoredRings(it), texts: it.texts || null }); } else { const r = h; if (r.qty > 0 && r.w > 0 && r.h > 0) addDef(h, { stock: r.stock, name: r.shape || r.stock ? sheetTitle(r) : 'Plain sheet', rings: sheetRings(r), w: r.w, h: r.h, qty: many(r, sheetArea(r)), area: sheetArea(r), grain: grainOf(r.grain), keepouts: keepoutRings(r), ignored: ignoredRings(r) }); }
    }
    if (!partItems.length) throw new Error(T('err.noParts'));
    if (!sheetDefs.length) throw new Error(T('err.noSheets'));
    partItems = partItems.concat(extra); // (types from nTypes on: only the filling at the end uses them)
    const cfg = jobCfg();
    // gravity along the long side of the first sheet: a tall sheet packs to the top, a wide (or square) one to the left
    if (cfg.placement === 'auto') cfg.placement = sheetDefs[0].h > sheetDefs[0].w ? 'gravity-y' : 'gravity';
    // a pocket that sticks out over the edge of a part takes part in the spacing (cutOutline);
    // holes in which no part fits only cost time: the engine gets those parts without them
    const outlines = Shapes.usefulHoles(partItems.map(Shapes.cutOutline), cfg.spacing, Math.max(...sheetDefs.map((s) => s.area)));
    const fillTypes = partItems.map((it, i) => { const t = { rings: outlines[i], area: it.area }; const o = jobOrient(it, opts && opts.noFit); if (o) t.orient = o; if (it.noFill) t.noFill = true; return t; }), types = fillTypes.slice(0, nTypes);
    const fillers = []; partItems.forEach((it, t) => { if (isFiller(it)) fillers.push(t); });
    if (plan.n) {
      const zoneGap = cfg.keepoutGap, turned = new Map(partItems.map((it, t) => [it.id, t]));
      for (const s of sheetDefs) {
        const l = (s.locked || []).map((p) => Object.assign({ t: turned.get(p.item) }, p)), z = Locks.sheetZones(s.keepouts, l.map((p) => Locks.place(outlines[p.t], p)), cfg.spacing, zoneGap);
        cfg.keepoutGap = z.gap; s.zones = z.keepouts;
        if (l.length) { s.locked = l; s.lockedBox = Locks.box(l.map((p) => Locks.place([Joined.points(partItems[p.t])], p)[0])); }
      }
    }
    if (autoSheets() && sheetDefs.length > 1 && !plan.n) cfg.sheetAuto = true;
    const sheets = sheetDefs.map((s) => { const o = { rings: s.rings, area: s.area, bbW: s.w, bbH: s.h }; if (s.grain != null) o.grain = s.grain; const ko = s.zones || s.keepouts; if (ko.length) o.keepouts = ko; return o; });
    const queue = [];
    sheetDefs.forEach((s, i) => { for (let k = 0; k < s.qty; k++) queue.push(i); });
    const instances = [];
    let id = 0;
    partItems.slice(0, nTypes).forEach((it, t) => {
      // same list length as the engine's core.nOri[t] (edge-aligned angles included, symmetric
      // duplicates left out)
      const nOri = GA.orientationCount(types[t].orient || null, cfg.rotations, types[t].rings, cfg.edgeAlign, GA.symmetryOpts(cfg));
      const nBase = GA.baseCount(types[t].rings, types[t].orient || null, cfg.rotations, cfg.edgeAlign, GA.symmetryOpts(cfg));
      for (let k = plan.count.get(it.id) || 0; k < wanted(it); k++) instances.push({ id: id++, t, area: it.area, nOri, nBase });
    });
    const free = id;
    if (plan.n) for (const s of sheetDefs) if (s.locked) s.locked = s.locked.map((p) => ({ id: id++, t: p.t, angle: p.angle, flip: p.flip, r: 0, x: p.xi / 1000, y: p.yi / 1000, xi: p.xi, yi: p.yi, locked: true }));
    // the layout as drawn (setting seedDrawn): per file, every copy whose drawn place is known (copies
    // beyond the drawn ones, after raising the quantity, are nested as usual); see data.seeds in nest-core.js
    const seeds = [];
    if (cfg.seedDrawn && !plan.n) {
      const bySrc = new Map();
      let i0 = 0;
      partItems.forEach((it, t) => {
        if (it.srcId && it.drawn) for (let k = 0; k < it.qty && k < it.drawn.length; k++) {
          const d = it.drawn[k];
          if (!d) continue;
          if (!bySrc.has(it.srcId)) bySrc.set(it.srcId, []);
          bySrc.get(it.srcId).push({ id: i0 + k, t, x: d[0], y: d[1], a: d[2] || 0 });
        }
        i0 += it.qty;
      });
      for (const members of bySrc.values()) if (members.length > 1) seeds.push({ members });
    }
    // thousands of one part: the search gets a few sheets full, the rest is counted (js/series.js)
    let series = null;
    if (nTypes === 1 && !plan.n && !seeds.some((x) => x.members.length >= instances.length) && window.Series && window.SparrowBridge && sheetDefs[0].qty >= 3) {
      const N = instances.length, job = { types, sheets, cfg, instances: instances.slice(0, 400), queue: [0, 0] };
      let p = null;
      try { if (N >= Series.FROM && SparrowBridge.repeatTypes(job).length) p = Series.plan(N, SparrowBridge.mostOf(job, 0, 0)); } catch (e) { p = null; }
      const h = p && sheetOrder().find((x) => x.id === sheetDefs[0].holder), avail = h && h.inf ? Infinity : sheetDefs[0].qty;
      if (p && (sheetDefs.length === 1 || avail === Infinity || avail * partItems[0].area * p.copies / 2 > N * partItems[0].area * 4)) { // (other sheets are only needed when the first kind may run out)
        series = { N, t: 0, si: 0, avail }; delete cfg.sheetAuto;
        instances.length = p.copies; seeds.length = 0; // (the few copies that were drawn say nothing about thousands)
        queue.length = 0; for (let k = 0; k < Math.min(40, sheetDefs[0].qty); k++) queue.push(0);
        id = N;
      }
    }
    const lookup = {
      part: (t) => partItems[t],
      sheet: (i) => sheetDefs[i],
      instance: (id) => instances[id] || (series ? { id, t: series.t } : undefined),
      sheetCount: sheetDefs.length,
    };
    // copies per part type: the engine needs them to look for patterns (a pattern repeats a part at least 4 times)
    const counts = new Array(types.length).fill(0);
    for (const i of instances) counts[i.t]++;
    return { types, sheets, queue, instances, lookup, cfg, partItems, sheetDefs, seeds, counts, free: series ? id : free, total: id, fillTypes, fillers, series };
  }
  /* The locks that count: {on: Map(sheet entry -> [[n, locks]]), count: Map(part -> locked copies), n}. Left out: of a part or sheet that is
   * gone, more copies than there are, outside a sheet that became smaller. */
  function lockPlan(partItems) {
    const on = new Map(), count = new Map(), parts = new Map(partItems.map((it) => [it.id, it])), holders = new Map(sheetOrder().map((h) => [h.id, h]));
    let n = 0;
    for (const l of locks) {
      const it = parts.get(l.item), h = holders.get(l.holder), c = count.get(l.item) || 0;
      if (!it || !h || c >= it.qty) continue;
      const b = Locks.box(Locks.place([Joined.points(it)], l));
      if (b.x0 < -0.1 || b.y0 < -0.1 || b.x1 > h.w + 0.1 || b.y1 > h.h + 0.1) continue;
      if (!on.has(l.holder)) on.set(l.holder, []);
      const g = on.get(l.holder);
      let e = g.find((x) => x[0] === l.n);
      if (!e) { if (!h.inf && g.length >= h.qty) continue; g.push((e = [l.n, []])); }
      e[1].push(l); count.set(l.item, c + 1); n++;
    }
    return { on, count, n };
  }
  /* Lock and unlock parts of the layout on screen: pick(placement, sheet number) says which ones are locked from now on. The layout stays;
   * the engine checks it for the new job, and the search goes on from it. */
  let relocking = null;
  function relock(pick, label) {
    if (run || !best || relocking) return;
    if (best.layout.filled) best = Object.assign({}, best, { layout: Locks.full(Locks.bare(best.layout, best.job), best.job) });
    const was = best, before = locks, sig0 = jobSig(), good = (paused && paused.sig === sig0) || was.goOn === sig0;
    locks = Locks.from(was.layout, was.job, pick);
    let job = null, to = null;
    try { job = buildJob(); to = Locks.carry(was.layout, was.job, job, pick); } catch (e) { console.error(e); }
    const mine = locks, sig = jobSig();
    const end = (layout) => {
      if (relocking) relocking.terminate();
      relocking = null;
      if (locks !== mine || best !== was || run || sig !== jobSig()) { if (locks === mine) locks = before; return; }
      if (!layout) { locks = before; toast(T('lock.fail')); return; }
      layout.by = was.layout.by;
      if (good) was.goOn = sig0;
      paused = null; hideRestart();
      showBest({ layout, lookup: job.lookup, job, goOn: sig }, true);
      commit(label, null, null, { before: was, after: best });
      setRunUI(); updateSteps();
    };
    if (!to) { end(null); return; }
    if (!job.free) { end({ sheets: [], unplaced: [], unplacedItems: [], fitness: 0, broken: 0 }); return; }
    const w = relocking = new Worker('js/nest-worker.js');
    w.onerror = (e) => { console.error(e); end(null); };
    w.onmessage = ({ data }) => { if (data.type === 'validated') end(data.result); else if (data.type === 'error') end(null); };
    w.postMessage({ type: 'validateStart', data: { types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts }, queue: job.queue, layout: to, keep: true });
  }
  // the layout on screen was changed by a lock (no paused search belongs to it any more): Resume starts a search from it
  const canGoOn = () => !run && !paused && !!best && !!best.goOn && best.goOn === jobSig();

  // Every search worker owns geometry caches. Detailed outlines can exhaust
  // a renderer well before a high-core-count machine runs out of CPU.
  function workerLimit(job) {
    const requested = Math.max(1, Math.min(64, settings.workers | 0));
    const vertices = job.types.reduce((n,t) => n + t.rings.reduce((m,r) => m + r.length, 0), 0);
    // Detailed drawings: each worker holds its own geometry, about 300 MB on the 102-part staircase. 8 workers peaked at 2.4 GB
    // and gave the best offcut in a 90 s test; 16 reached 4.7 GB (near a tab's limit) without a better result. Browsers that report
    // less memory (navigator.deviceMemory, or none, as in Firefox) keep 4.
    const memoryLimit = vertices >= 10000 ? ((navigator.deviceMemory || 0) >= 8 ? 8 : 4) : 64;
    const n = Math.min(requested, memoryLimit, cores);
    return { n, why: n >= requested ? '' : memoryLimit < cores ? 'memory' : 'cores' };
  }
  const workerCount = (job) => workerLimit(job).n;
  // fewer workers than asked: said once when nesting starts, and kept under the worker count
  function noteWorkers(job) {
    const l = workerLimit(job);
    workersCapped = l.why ? { n: l.n, asked: Math.max(1, Math.min(64, settings.workers | 0)), why: l.why } : null;
    paintWorkerNote();
    if (workersCapped) toast(T('toast.workers.' + l.why, workersCapped));
  }
  let workersCapped = null;
  function paintWorkerNote() {
    const el = $('stWorkersNote'), c = workersCapped;
    el.hidden = !c;
    el.textContent = c ? T('stats.asked.' + c.why, c) : '';
    el.title = c ? T('toast.workers.' + c.why, c) : '';
  }
  const gaMaker = (job) => (patterns) => new GA(job.instances, { neighbors: GA.tryNeighbors(job), geometryJob: GA.geometryJob(job), rotations: job.cfg.rotations, population: settings.population, mutation: settings.mutation, largestFirst: job.cfg.largestFirst, splitGenes: job.cfg.sets !== false && job.cfg.trueShape !== false, seedGene: job.seeds.length > 0, patterns });
  const wantsLab = (cfg) => !!(cfg.shareNfp || cfg.clipper2 || cfg.progressive || cfg.geometrySeed);
  // one individual of the search as a task for a worker
  function evalMessage(job, ind, id, live) {
    const order = ind.order.map((i) => (ind.sp && ind.sp[i] ? { id: i, t: job.instances[i].t, r: ind.rot[i] || 0, s: 1 } : { id: i, t: job.instances[i].t, r: ind.rot[i] || 0 }));
    return { type: 'eval', job: id, order, sheetQueue: ind.queue || (ind.pat != null && run && run.mix ? run.mix.base : job.queue), seed: !!ind.seed, pat: ind.pat, pair: ind.pair, neighbors: ind.neighbors, live };
  }
  function start(initial, checkedJob) {
    closeEditor();
    let job;
    try { job = checkedJob || buildJob(); } catch (e) { toast(e.message); return; }
    if (!job.free) { toast(T('lock.all')); return; }
    if (!initial && !checkedJob && canGoOn()) { initial = Locks.bare(best.layout, best.job); job = best.job; if (!initial.sheets.length) initial = null; }
    abortRun();
    cancelDistribute();
    profStart();
    const nWorkers = workerCount(job);
    const makeGA = gaMaker(job);
    const hot = initial ? (dropPrep(), null) : takePrep(job);
    const seen = !!shownLayout && !!shownLayout.start && screen !== 'parts'; // (sheets and parts were already on screen)
    const ga = hot ? hot.ga : makeGA(0);
    run = { job, ga, workers: [], spW: [], spSeq: 0, spBase: 100000 + Math.floor(Math.random() * 900000), spOff: false, threads: nWorkers, t0: performance.now(), elapsed: 0, evaluated: 0, jobSeq: 0, pending: new Map(), timer: null, act: window.Activity ? Activity.create({ cap: 200 }) : null, userView: false,
      gaBest: Infinity, quietAt: performance.now(), bestAt: performance.now(), promotedAt: 0, searchAt: performance.now(), compactQueue: null, compacting: false, compactLayout: null, compactions: 0, sig: jobSig(), partsSig: partsSig(),
      trace: [], heatTrace: [{ t: 0, gen: 0, heat: 0 }], settingsAt: Object.assign({}, settings) };
    chartRun = run;
    hideRestart();
    best = null;
    paintFoundBy();
    cutHeavy = false; clearTimeout(cutTimer);
    updateCutInfo();
    updatePlaced();
    viewFitted = false;
    // warn about parts that cannot go on any sheet (the run still starts)
    let checkJob = job;
    try { checkJob = buildJob({ noFit: true }); } catch (e) { /* same as job */ }
    fitCheck(checkJob, (res) => {
      if (!res) return;
      applyFit(checkJob, res);
      const bad = checkJob.partItems.filter((it) => it.fitWhy);
      if (bad.length) {
        const names = bad.slice(0, 4).map((it) => it.name).join(', ') + (bad.length > 4 ? T('toast.andMore', { n: bad.length - 4 }) : '');
        toast(T('toast.nofit', { n: bad.length, names }));
      }
    });
    exportedOnce = false; // the new result has not been exported yet
    run.mix = window.SheetMix && SheetMix.usable(job) ? SheetMix.create(job, run.spBase) : null; run.mixTurn = 0;
    if (hot) { run.hot = hot.w; run.patList = hot.patList; if (hot.shared !== undefined) run.sharedNfp = hot.shared; run.jobSeq = hot.seq; run.pending = hot.pending; }
    spawnWorkers(nWorkers);
    noteWorkers(job);
    // start view: empty sheets and all parts; with sets, ask the first worker for them (it answers
    // before its first layout: messages are handled in order)
    if (initial) {
      // Keep the accepted layout on screen and give it the first compaction.
      run.pairStarted = true;
      run.gaBest = initial.fitness;
      run.compactQueue = initial;
      offerBest(initial);
    } else {
      run.hold = seen ? 0 : START_HOLD;
      run.startUntil = performance.now() + run.hold;
      drawStart(hot ? hot.groups : null);
    }
    if (hot) {
      run.planPending = hot.planWait;
      if (hot.holePlan) { run.holePlan = hot.holePlan; for (const x of run.workers.slice(1)) x.postMessage(run.holePlan); }
    } else if (job.cfg.sets !== false && job.cfg.trueShape !== false && run.workers[0]) {
      const counts = new Array(job.types.length).fill(0);
      for (const i of job.instances) counts[i.t]++;
      run.workers[0].postMessage({ type: 'plan', counts });
      run.planPending = true; // (the first worker's answer comes before it looks for patterns)
    }
    // pattern candidates (setting patterns): one worker finds them (the others compute the same ones when an
    // individual with a pattern comes in), then the GA is made again with one starting individual per pattern.
    // The search waits for the answer. Always asked: the exact finders (grid solve, ring) also apply to small jobs
    // and answer within milliseconds when they do not apply; the lattice finder needs a part with 4 copies and says so at once.
    run.makeGA = makeGA;
    if (hot ? hot.patWait : job.cfg.patterns !== false && job.cfg.trueShape !== false && run.workers[0]) {
      run.waitPat = true;
      askPatterns(!!hot);
    }
    setRunUI(true);
    updateDistribute();
    $('stats').hidden = false; $('empty').hidden = true;
    run.timer = setInterval(tick, 500);
    setStatus(() => perSheetText() + T('status.nesting', { parts: T('n.parts', { n: job.total }), threads: T('n.threads', { n: run ? Math.min(run.threads, run.workers.length + run.spW.length) : nWorkers }) }));
    actNote('log.started', { parts: job.instances.length, sheets: job.queue.length, threads: nWorkers });
    if (hot) { // what the prepared worker already found
      run.replay = true;
      for (const m of hot.out) onWorkerMessage(run.workers[0], m);
      run.replay = false;
      run.workers[0].busy = hot.busy;
    }
    pump();
  }

  /* Before Start. As soon as there are parts and a sheet (and nothing is nested yet) the nest screen shows the sheets with the parts around
   * them, and one worker in the background does the work every search begins with: the table of how the parts fit against each other, the
   * sets, the hole fillings, the patterns, and the first layouts of the starting population (30 s at most). Start takes this worker over
   * with all it found (takePrep) when the job is still exactly the same; any change starts it again. */
  let prep = null, prepTimer = 0;
  const PREP_MS = 30000;
  const prepIdle = () => !run && !best && !paused && !relocking && !(batch && batch.on) && !SheetEditor.isOpen();
  const prepKey = (job) => JSON.stringify([job.types, job.sheets, job.sheetDefs.map((s) => s.qty), job.cfg, job.counts, job.seeds, locks, settings.population, settings.mutation]);
  function prepareSoon() {
    if (!prep && !items.length) return;
    clearTimeout(prepTimer);
    prepTimer = setTimeout(prepare, 150);
  }
  function dropPrep() {
    if (!prep) return;
    clearTimeout(prep.timer);
    if (prep.w) prep.w.terminate();
    prep = null;
  }
  function takePrep(job) {
    const p = prep;
    if (p && p.w && p.key === prepKey(job)) { clearTimeout(p.timer); prep = null; return p; }
    dropPrep();
    return null;
  }
  function prepare() {
    if (!prepIdle()) { if (!SheetEditor.isOpen()) dropPrep(); return; }
    let job = null;
    try { job = buildJob(); } catch (e) { /* no parts or no sheet */ }
    if (!job || !job.free) {
      dropPrep();
      if (shownLayout && shownLayout.start) { $('scene').innerHTML = ''; shownLayout = null; }
      if (statusFn === dropStatus) setStatus(dropStatus);
      return;
    }
    const key = prepKey(job);
    if (!prep || prep.key !== key) {
      dropPrep();
      const p = prep = { key, w: null, groups: [], out: [], pending: new Map(), seq: 0, busy: false, planWait: false, patWait: false, done: false };
      p.timer = setTimeout(() => { if (p === prep) prepareWork(p); }, 400); // (not for every key while a size is typed)
    }
    prep.job = job;
    showPrepared();
  }
  function showPrepared() {
    if (!prep || (shownLayout && !shownLayout.start)) return; // (a previous nest is being looked at)
    const look = I18n.lang + Units.label() + JSON.stringify([prep.groups.length, prep.job.sheetDefs.map((s) => s.name), prep.job.partItems.map((x) => x.color)]);
    if (shownLayout && shownLayout === prep.layout && prep.look === look) return;
    prep.look = look;
    prep.layout = startLayout(prep.job, prep.groups);
    viewFitted = false;
    drawLayout(prep.layout, prep.job.lookup, true);
  }
  function prepareWork(p) {
    const job = p.job, cfg = job.cfg;
    if (!prepIdle() || debugOn()) return; // (debug mode measures the workers from the start of the run)
    const n = workerCount(job), exact = cfg.trueShape !== false;
    let data = { types: job.types, sheets: job.sheets, cfg, seeds: job.seeds || [], counts: job.counts, tellHoles: true };
    if (wantsLab(cfg)) { if (cfg.shareNfp) p.shared = SearchLab.allocate(); data = { ...data, lab: true, sharedNfp: p.shared, workerIndex: 0, workerCount: n }; }
    const makeGA = gaMaker(job);
    p.ga = makeGA(0);
    const w = p.w = new Worker('js/nest-worker.js'), t0 = performance.now();
    const next = () => {
      if (p.busy || p.planWait || p.patWait || performance.now() - t0 > PREP_MS) return;
      const free = p.ga.population.filter((x) => x.fitness === undefined && !x.running), ind = free.find((x) => x.pair) || free[0];
      if (!ind) return;
      ind.running = p.busy = true;
      p.pending.set(++p.seq, ind);
      w.postMessage(evalMessage(job, ind, p.seq, false));
    };
    w.onerror = (e) => { e.preventDefault(); console.warn('Preparing failed: ' + e.message); if (p === prep) { w.terminate(); p.w = null; } };
    w.onmessage = ({ data: m }) => {
      if (p !== prep) return;
      if (m.type === 'plan') {
        p.planWait = false;
        if (m.error) console.error(m.error);
        else { p.groups = m.groups || []; if (m.holes) p.holePlan = { type: 'setHoles', counts: m.counts, holes: m.holes }; showPrepared(); }
      } else if (m.type === 'patterns') {
        p.patWait = false;
        if (m.error) console.error(m.error);
        if (Array.isArray(m.list) && m.list.length) p.patList = m.list;
        const k = Math.min(3, (m.result || []).length);
        if (k) p.ga = makeGA(k);
      } else if (m.type === 'pairBest' || m.type === 'result' || m.type === 'error') {
        p.out.push(m);
        if (m.type !== 'pairBest') p.busy = false;
        if (m.type !== 'error' && !p.done) { p.done = true; setStatus(dropStatus); }
      } else return;
      next();
    };
    w.postMessage({ type: 'init', data });
    if (cfg.sets !== false && exact) { p.planWait = true; w.postMessage({ type: 'plan', counts: job.counts }); }
    if (cfg.patterns !== false && exact) { p.patWait = true; w.postMessage({ type: 'patterns' }); }
    setStatus(dropStatus); setProgress(0);
    next();
  }

  /* Start view: the sheets still empty (with their no-cut zones) and every part next to them;
   * with sets (groups from the worker's 'plan') the parts are shown in their sets. Held on screen
   * a moment (run.startUntil) before the first layouts replace it. */
  const START_HOLD = 1600; // ms
  function drawStart(groups) {
    if (!run || best) return;
    drawLayout(startLayout(run.job, groups), run.job.lookup, true);
  }
  // all sheets of the job, still empty, and all its parts. More than 12 sheets: one of every kind, with its number
  function startLayout(job, groups) {
    const holders = new Map(sheetOrder().map((h) => [h.id, h])), sheets = [], inf = (s) => { const h = holders.get(s.holder); return !!(h && h.inf && !s.locked); };
    const all = job.sheetDefs.reduce((n, s) => n + (inf(s) ? 1 : s.qty), 0) <= 12;
    job.sheetDefs.forEach((s, si) => {
      for (let k = 0; k < (all && !inf(s) ? s.qty : 1); k++) sheets.push({ si, placements: [], bbMM: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, many: inf(s) ? '∞' : all || s.qty < 2 ? '' : s.qty });
    });
    return Object.assign(Locks.full({ sheets, unplaced: job.instances.map((i) => i.id), groups: groups || [], start: true }, job), { start: true });
  }
  // a new best while the start view is still held: drawn once the hold is over
  function drawWhenStarted(layout, lookup) {
    const wait = run && run.startUntil ? run.startUntil - performance.now() : 0;
    if (wait <= 0) { drawLayout(layout, lookup, false); return; }
    clearTimeout(run.startTimer);
    run.startTimer = setTimeout(() => { if (best && best.layout === layout) drawLayout(layout, lookup, false); }, wait);
  }

  // new workers for the current run, each initialised with the run's job: n threads in all, of which a few run sparrow
  // (setting sparrow) when it can be used on this job
  function nestData() {
    const job = run.job, data = { types: job.types, sheets: job.sheets, cfg: job.cfg, seeds: job.seeds || [], counts: job.counts };
    if (debugOn()) data.debug = true; // (debug mode: the workers measure their functions, see js/profiler.js)
    if (run.patList) data.patterns = { si: 0, list: run.patList }; // the first worker's pattern candidates (see 'patterns')
    return data;
  }
  function addNestWorker(data) {
    const hot = run.hot; run.hot = null; // (the first worker of a run may have been prepared already)
    if (wantsLab(data.cfg)) {
      if (data.cfg.shareNfp && run.sharedNfp === undefined) run.sharedNfp = SearchLab.allocate();
      data = { ...data, lab:true, sharedNfp:run.sharedNfp, workerIndex:run.workers.length, workerCount:run.threads };
    }
    const w = hot || new Worker('js/nest-worker.js');
    w.busy = false;
    w.index = run.workers.length;
    w.onmessage = (e) => onWorkerMessage(w, e.data);
    // (a worker stopped while it was still loading its scripts, by a pause right after the start, reports the aborted load: ignored)
    w.onerror = (e) => { if (!run || !run.workers.includes(w)) return; console.error(e); crashed(e.message, 'nesting worker ' + (e.filename || '').split('/').pop() + ':' + (e.lineno || 0)); toast(T('toast.workerError', { msg: e.message || T('toast.seeConsole') })); };
    if (!hot) w.postMessage({ type: 'init', data: w.index ? data : Object.assign({ tellHoles: true }, data) }); // (they all fill the same holes: one tells how far it is)
    run.workers.push(w);
    if (run.holePlan) w.postMessage(run.holePlan);
  }
  function spawnWorkers(n) {
    const job = run.job, data = nestData();
    run.holePlan = null;
    run.threads = n; run.spIdle = null; run.planPending = false;
    run.workers = []; run.spW = [];
    run.alloc = window.Allocator && job.cfg.adaptive !== false ? run.alloc || {} : null; // (made below)
    const k = sparrowThreads(job, n);
    run.fill = window.SheetFill && job.cfg.sheetFill && job.cfg.trueShape !== false ? SheetFill.createDriver(job, fillHooks(n)) : null;
    if (window.Allocator && job.cfg.adaptive !== false) { // adaptive threads (js/allocator.js): every thread is a nesting worker, sparrow's own workers come when it is given threads
      run.budget = 1;
      addNestWorker(data);
      run.sp = k ? SparrowBridge.createDriver(job, sparrowHooks()) : null;
      run.sep = window.Separate && !Separate.usable(job) ? Separate.createDriver(job, sepHooks()) : null;
      run.spMax = Math.max(1, Math.floor(n * 0.6)); run.targets = { search: 1, separate: 0, sparrow: 0, fill: 0 };
      run.alloc = Allocator.create({ techs: techsNow(), total: run.budget, now: performance.now() });
      if (debugOn()) { Profiler.wrap(run.alloc, 'update', 'allocator.update'); Profiler.wrap(run.alloc, 'sample', 'allocator.sample'); }
      if (best && !best.stale && best.job === run.job) run.alloc.start(performance.now());
      return;
    }
    run.alloc = null;
    for (let i = 0; i < n - k; i++) addNestWorker(data);
    const sdata = { types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts, debug: debugOn() || undefined };
    run.sp = k ? SparrowBridge.createDriver(job, sparrowHooks()) : null;
    addSparrowWorkers(k);
    run.sep = window.Separate && !Separate.usable(job) ? Separate.createDriver(job, sepHooks()) : null; // (overlap and separate: after the search has been quiet for a while)
  }
  function addSparrowWorkers(k) {
    const job = run.job, sdata = { types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.counts, debug: debugOn() };
    for (let i = 0; i < k; i++) {
      const w = new Worker('js/sparrow-worker.js');
      w.busy = false; w.ready = false; w.index = run.spW.length; w.runs = 0; w.noFit = 0; w.improved = false;
      w.onmessage = (e) => onSparrowMessage(w, e.data);
      w.onerror = (e) => { if (!run || !run.spW.includes(w)) return; e.preventDefault(); stopSparrow(e.message || 'the worker did not load'); };
      w.postMessage({ type: 'init', data: sdata });
      w.loadTimer = setTimeout(() => { if (run && run.spW.includes(w) && !w.ready) stopSparrow('the solver did not load in time'); }, 60000);
      run.spW.push(w);
    }
  }
  // all workers of a run, nesting and sparrow
  function stopWorkers(r) {
    if (r.stage) { r.stage.stop(); r.stage = null; }
    for (const w of r.workers) w.terminate();
    for (const w of r.spW || []) { clearTimeout(w.loadTimer); w.terminate(); }
    r.spW = []; r.sp = null; r.sep = null; r.fill = null;
  }

  // Pause: the workers are stopped, the search state is kept in `paused` (run is null, so everything that waits
  // for "not running" works: Distribute, Nest leftovers, exports, cut lines). Resume continues the same search.
  function pause() {
    if (!run) return;
    stopWorkers(run);
    clearInterval(run.timer);
    if (run.act) { run.act.clearLanes(); actNote('log.paused'); }
    updateStats();
    run.elapsed = performance.now() - run.t0;
    // individuals that were being evaluated have no result: they are evaluated again after Resume
    for (const ind of run.pending.values()) ind.running = false;
    run.pending.clear();
    if (run.compacting && run.compactLayout && !run.compactQueue) run.compactQueue = run.compactLayout;
    run.compacting = false; run.compactLayout = null;
    run.workers = [];
    paused = { run, sig: run.sig };
    run = null;
    drawChart();
    setRunUI(false);
    setProgress(0);
    setStatus(() => (best ? T('status.pausedBest', { s: summary(best.layout) }) + foundBy(best.layout) : T('status.pausedNone')));
    if (best) recomputeCuts();
    updateDistribute();
  }
  // end the search for good (no Resume): a new run, Clear, the search having nothing left to try
  function abortRun() {
    if (run) { stopWorkers(run); clearInterval(run.timer); run = null; }
    paused = null;
  }
  function endRun() { // the search finished by itself or was stopped for good
    if (!run) return;
    if (run.stage) { run.stage.stop(); run.stage = null; }
    clearInterval(run.timer);
    if (run.act) { run.act.clearLanes(); actNote('log.ended'); }
    updateStats();
    run.elapsed = performance.now() - run.t0;
    abortRun();
    drawChart();
    setRunUI(false);
    setProgress(0);
    if (best) recomputeCuts();
    updateDistribute();
  }
  // Sheets can change during a search (added on the fly, quantity, size, no-cut zones): the parts and settings stay
  // the same, so the GA population (part order + orientations) is still valid and only has to be evaluated again.
  const sigWork = (sig) => { try { const a = JSON.parse(sig); return JSON.stringify([a[0], a[3]]); } catch (e) { return null; } };
  const sameWork = (a, b) => a === b || (sigWork(a) != null && sigWork(a) === sigWork(b));
  const canResume = () => !run && (paused ? sameWork(paused.sig, jobSig()) : canGoOn());
  // the parts list alone (shape, quantity, per-part orientation), without anything that follows the settings
  const partsSig = () => { try { return JSON.stringify(items.filter(inNest).map((it) => [it.id, isFiller(it) ? 'f' + it.qty : it.qty, it.area, it.w, it.h, it.outer.length, it.holes.length, workSig(it), normOrient(it), !!it.noFill]).concat(locks.length ? [locks] : [])); } catch (e) { return null; } };
  // move a running or paused search onto the current sheets; false when that is not possible
  function rebaseSheets(r) {
    let job;
    try { job = buildJob(); } catch (e) { toast(e.message); return false; }
    if (job.instances.length !== r.job.instances.length) return false;
    // only sheets added (none removed or changed): the current best stays valid and new results must beat it
    const count = (j) => { const m = new Map(); for (const si of j.queue) { const s = j.sheetDefs[si], k = JSON.stringify([s.rings, s.keepouts]); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const before = count(r.job), after = count(job);
    let additive = true;
    for (const [k, n] of before) if ((after.get(k) || 0) < n) additive = false;
    r.job = job; r.sig = jobSig(); r.partsSig = partsSig();
    r.patList = null; // candidates of the old first sheet: the new workers find their own
    if (r.spNoFit) { r.spOff = false; r.spNoFit = false; } // sparrow found nothing short enough for the old sheet: the new one may do
    for (const ind of r.ga.population) { ind.fitness = undefined; ind.running = false; }
    r.ga.bestFit = undefined; r.ga.stale = 0;
    r.pending = new Map(); r.gaBest = Infinity;
    r.compactQueue = null; r.compacting = false; r.compactLayout = null;
    if (best && !additive) best.stale = true; // a sheet it uses may be gone: the next result replaces it
    return true;
  }
  // while nesting: sheets edited -> carry on with them (debounced, so typing a size does not restart workers per key)
  let rebaseTimer = null;
  function scheduleRebase() {
    clearTimeout(rebaseTimer);
    rebaseTimer = setTimeout(() => {
      if (!run) return;
      const sig = jobSig();
      if (sig === run.sig) return;
      if (!sameWork(run.sig, sig)) {
        // the parts changed: the population (part order, orientations) no longer fits, so search again from scratch.
        // pause() first: if start() cannot build a job (no parts left) the run then ends paused, not half-running
        // (not jobSig()[0]: that holds jobOrient(), which also follows settings such as allowMirror and rotations)
        if (run.partsSig == null || run.partsSig === partsSig()) return; // only the settings changed: the search carries on as today
        pause();
        start();
        if (run) toast(T('toast.partsRestart'));
        return;
      }
      stopWorkers(run);
      if (!rebaseSheets(run)) return;
      if (run.act) { run.act.clearLanes(); actNote('log.sheetsChanged'); }
      spawnWorkers(run.threads || workerCount(run.job));
      if (run.waitPat) askPatterns(); // the terminated workers had not answered yet
      const n = run.job.queue.length;
      toast(T('toast.sheetsLive', { n: T('n.sheets', { n }) }));
      pump();
    }, 700);
  }
  // "+ Add a sheet": one more of the largest sheet; a running search continues with it
  function addSheetOnTheFly() {
    let job;
    try { job = buildJob(); } catch (e) { toast(e.message); return; }
    let bi = 0;
    job.sheetDefs.forEach((s, i) => { if (s.area > job.sheetDefs[bi].area) bi = i; });
    const big = job.sheetDefs[bi];
    const rect = rectSheets.filter((r) => r.qty > 0 && r.w > 0 && r.h > 0).sort((a, b) => sheetArea(b) - sheetArea(a))[0];
    const shape = items.find((it) => it.isSheet && it.qty > 0 && it.area === big.area && it.w === big.w && it.h === big.h);
    if (shape && (!rect || shape.area > sheetArea(rect))) shape.qty++;
    else if (rect) rect.qty++;
    else return;
    renderLists();
    commit(HL('hist.addSheet'));
    const size = Units.size(big.w, big.h, { digits: Units.isInch() ? 2 : 0 });
    if (!run) toast(paused ?T('toast.sheetAddedPaused', { size }) : T('toast.sheetAdded', { size }));
  }
  function resume() {
    if (run) return;
    if (!paused) { if (canGoOn()) start(); return; }
    hideRestart();
    if (!canResume()) { start(); return; }
    closeEditor();
    cancelDistribute();
    if (paused.sig !== jobSig() && !rebaseSheets(paused.run)) { paused = null; start(); return; }
    run = paused.run; paused = null;
    run.partsSig = partsSig(); // canResume(): the job's parts are the same as now
    run.t0 = performance.now() - run.elapsed;
    run.pending = new Map(); run.compacting = false; run.quietAt = run.bestAt = run.searchAt = performance.now(); run.promotedAt = 0;
    const nWorkers = workerCount(run.job);
    spawnWorkers(nWorkers);
    noteWorkers(run.job);
    if (run.waitPat) askPatterns(); // paused before the pattern answer came: the new workers are asked again
    setRunUI(true);
    updateDistribute();
    $('stats').hidden = false; $('empty').hidden = true;
    run.timer = setInterval(tick, 500);
    const nInst = run.job.instances.length;
    actNote('log.resumed');
    setStatus(() => T('status.resumed', { parts: T('n.parts', { n: nInst }), threads: T('n.threads', { n: run ? Math.min(run.threads, run.workers.length + run.spW.length) : nWorkers }) }));
    pump();
  }
  // "New run": throw the paused search away and start from scratch
  // Reset: as before the first Start. The layout, the paused search and the locks go; parts, sheets and settings stay. Undo brings the layout back
  const canReset = () => !relocking && !!(run || paused || best);
  function resetNest() {
    if (!canReset()) return;
    if (run) { holdBatch(); pause(); }
    if (hand) hand.stop();
    cancelDistribute(); hideRestart();
    const b = best;
    if (b && !b.stale) b.goOn = paused && paused.sig === jobSig() ? paused.sig : b.goOn; // (after Undo, Resume goes on from it)
    abortRun();
    locks = [];
    chartRun = null; exportedOnce = false;
    showBest(null); drawChart();
    if (b) commit(HL('hist.reset'), null, b);
    setRunUI(); renderLists(); updateSteps();
    setStatus(dropStatus);
    toast(T(b ? 'toast.reset' : 'toast.resetNone'));
  }

  // ---------- settings that only count when nesting starts again ----------
  /* While nesting runs, a change to such a setting (everything in the settings panel except the live view, SVG units,
   * merging, cut lines and export options; also the goal chips) pauses the search and shows an overlay on the view that
   * lists what changed since the run started, with options to reuse the layout, start fresh or stay paused.
   * Further changes while it shows update the list; undoing every change hides it again (then Resume carries on). */
  var RESTART_SKIP = ['units', 'live', 'svgUnits', 'merge'].concat(CUT_FIELDS, OUTPUT_FIELDS);
  var restartRun = null; // (var: updateSteps runs before this line) the paused run the overlay is about
  function restartDiff(at) {
    const out = [];
    for (const f of fields) {
      if (RESTART_SKIP.includes(f)) continue;
      const a = at[f], b = settings[f];
      if (a === b || (a == null && b == null) || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9)) continue;
      out.push(f);
    }
    return out;
  }
  function settingText(f, v) {
    const el = $(f);
    if (el.type === 'checkbox') return T(v ? 'restart.on' : 'restart.off');
    if (v == null || v === '') return T('auto');
    if (f in LEN_FIELDS) return Units.fmtU(v);
    if (el.tagName === 'SELECT') { const o = [...el.options].find((x) => x.value === String(v)); return o ? o.textContent.trim() : String(v); }
    return String(v);
  }
  let restartCheck = null;
  function cancelRestartCheck() {
    if (restartCheck) restartCheck.terminate();
    restartCheck = null;
    $('btnRestartHere').disabled = false;
    $('restartError').hidden = true;
  }
  function hideRestart() { cancelRestartCheck(); restartRun = null; $('restartOv').hidden = true; }
  function workerChangeOnly(r) {
    return r.sig === jobSig() && restartDiff(r.settingsAt).every(f => f === 'workers');
  }
  function drawRestart() {
    const r = restartRun;
    if (!r) return;
    const diff = restartDiff(r.settingsAt);
    if (!diff.length) { hideRestart(); return; }
    cancelRestartCheck();
    $('btnRestartHere').disabled = !workerChangeOnly(r) && (!best || best.job !== r.job || r.partsSig !== partsSig());
    const ul = $('restartList');
    ul.textContent = '';
    for (const f of diff) {
      const li = document.createElement('li'), b = document.createElement('b');
      b.textContent = fieldLabel($(f));
      li.append(b, ': ' + settingText(f, r.settingsAt[f]) + ' → ' + settingText(f, settings[f]));
      ul.appendChild(li);
    }
    $('restartOv').hidden = false;
  }
  function restartNeeded() {
    if (run && run.settingsAt) {
      if (!restartDiff(run.settingsAt).length) return;
      const r = run;
      pause();
      restartRun = r;
    } else if (paused && paused.run.settingsAt && restartDiff(paused.run.settingsAt).length) {
      restartRun = paused.run;
    }
    drawRestart();
  }
  $('btnRestartHere').addEventListener('click', () => {
    const r = restartRun;
    if (!r || paused?.run !== r) return;
    if (workerChangeOnly(r)) {
      r.settingsAt.workers = settings.workers;
      resume();
      return;
    }
    if (!best || best.job !== r.job || r.partsSig !== partsSig()) return;
    let job;
    try { job = buildJob(); } catch (e) { toast(e.message); return; }
    const sig = jobSig(), original = best.layout, start0 = Locks.bare(best.layout, best.job);
    const w = restartCheck = new Worker('js/nest-worker.js');
    $('btnRestartHere').disabled = true;
    const finish = layout => {
      if (w !== restartCheck) return;
      cancelRestartCheck();
      if (paused?.run !== r || best?.layout !== original || sig !== jobSig()) return;
      if (!layout) { $('restartError').hidden = false; return; }
      start(layout, job);
    };
    w.onerror = () => finish(null);
    w.onmessage = ({ data }) => {
      if (data.type === 'validated') finish(data.result);
      if (data.type === 'error') finish(null);
    };
    const { types, sheets, cfg, counts, queue } = job;
    w.postMessage({ type: 'validateStart', data: { types, sheets, cfg, counts }, queue, layout: start0 });
  });
  $('btnRestartGo').addEventListener('click', () => { hideRestart(); paused = null; start(); });
  $('btnRestartKeep').addEventListener('click', hideRestart);

  // ---------- "doesn't fit any sheet" check ----------
  let checkTimer = null, checkWorker = null;
  function fitCheck(job, cb) { // short-lived worker; cb(result | null)
    const w = new Worker('js/nest-worker.js');
    let done = false;
    const end = (res) => { if (done) return; done = true; w.terminate(); cb(res); };
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type !== 'checked') return;
      if (m.error) { console.error(m.error); end(null); } else end(m.result);
    };
    w.onerror = (e) => { console.error(e); end(null); };
    w.postMessage({ type: 'init', data: { types: job.types, sheets: job.sheets, cfg: job.cfg } });
    w.postMessage({ type: 'check' });
    return w;
  }
  // the check runs without the found angles (buildJob({noFit: true})), so it can tell whether a
  // part still needs one: fits -> drop them; only fits turned -> keep that angle (and +180)
  function applyFit(job, res) {
    for (const it of items) { it.fitWhy = null; it.fitTurn = null; }
    let changed = false;
    job.partItems.forEach((it, t) => {
      const a = res.turn ? res.turn[t] : null;
      const want = a != null ? [a, Math.round(((a + 180) % 360) * 100) / 100] : null;
      if (JSON.stringify(want) !== JSON.stringify(it.fitAngles || null)) { it.fitAngles = want; changed = true; }
      if (a != null) it.fitTurn = (res.why && res.why[t]) || T('fit.turned', { a });
      else if (res.fits && res.fits[t] === false) it.fitWhy = (res.why && res.why[t]) || T('fit.none');
    });
    if (changed && run) toast(T('toast.fitTurned'));
    paintStatus();
  }
  function clearFit() { let any = false; for (const it of items) if (it.fitWhy) { it.fitWhy = null; any = true; } if (any) paintStatus(); }
  function cancelCheck() { clearTimeout(checkTimer); if (checkWorker) { checkWorker.terminate(); checkWorker = null; } }
  function scheduleCheck() {
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      cancelCheck();
      let job;
      try { job = buildJob({ noFit: true }); } catch (e) { clearFit(); return; }
      const mine = checkWorker = fitCheck(job, (res) => { if (checkWorker === mine) checkWorker = null; if (res) applyFit(job, res); });
    }, 300);
  }

  // ---------- what the best layout has placed ----------
  function updatePlaced() {
    for (const it of items) it.placed = undefined;
    if (best) {
      const counts = new Array(best.job.partItems.length).fill(0);
      for (const s of best.layout.sheets) for (const p of s.placements) counts[p.t] += Series.times(s);
      const byId = new Map(items.map((x) => [x.id, x]));
      best.job.partItems.forEach((it, t) => {
        it.placed = counts[t];
        const cur = byId.get(it.id); // the list may hold newer copies of the item (undo, rebuilt parts)
        if (cur && cur !== it) cur.placed = counts[t];
      });
    }
    paintStatus();
  }

  // ---------- distribute evenly (after a run) ----------
  let distWorker = null;
  function updateDistribute() {
    for (const id of ['btnDistribute', 'btnDistribute2']) {
      const b = $(id);
      b.hidden = !!run || !best;
      b.disabled = !!distWorker;
      b.textContent = distWorker ? T('btn.distributing') : T('btn.distribute');
    }
    for (const id of ['btnLeftovers', 'btnLeftovers2']) {
      const lo = $(id);
      lo.hidden = !!run || !best || !(best.layout.unplaced || []).length;
      lo.disabled = !!distWorker;
    }
    $('btnShowCurrent').hidden = !best;
    $('btnAddSheetRun').hidden = !best || !(best.layout.unplaced || []).length;
    if (hand) hand.redraw();
    updateSteps();
  }
  // Start / Resume / Pause / New run buttons: Resume only while the paused search still matches the job
  function setRunUI() {
    const running = !!run, can = canResume();
    if (hand && running) hand.stop();
    if (!running) $('stWorkers').textContent = '0';
    for (const id of ['btnStart', 'btnStart2']) { const b = $(id); b.hidden = running; b.textContent = can ? T('btn.resume') : paused ? T('btn.startShort') : T('btn.start'); }
    for (const id of ['btnStop', 'btnStop2']) { const b = $(id); b.hidden = !running; b.textContent = T('btn.pause'); b.title = T('btn.pause.title'); }
    $('btnReset').disabled = !canReset();
    updateUndoButtons();
  }
  function setProgress(pct) {
    const w = pct ? pct.toFixed(1) + '%' : '0';
    $('progress').firstChild.style.width = w;
    $('nestProg').firstChild.style.width = w;
  }
  const updateButtons = updateDistribute;
  function cancelDistribute() { if (distWorker) { distWorker.terminate(); distWorker = null; updateDistribute(); } }
  function distribute() {
    if (run || !best || distWorker) return;
    const target = best;
    const w = distWorker = new Worker('js/nest-worker.js');
    updateDistribute();
    setStatus(() => T('status.centring'));
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type !== 'distributed') return;
      w.terminate(); distWorker = null; updateDistribute();
      if (m.error) { console.error(m.error); toast(T('toast.distFail', { msg: m.error.split('\n')[0] })); return; }
      if (best !== target) return; // a new run or clear happened meanwhile
      const d = m.result.distributed;
      if (!d.holes) { toast(T('toast.distNone')); setStatus(() => T('status.best', { s: summary(best.layout) })); return; }
      best.layout = Locks.full(m.result, best.job); best.search = null;
      computeCuts(best);
      drawLayout(best.layout, best.lookup, false, true);
      updateCutInfo();
      const dmoved = d.moved, dholes = d.holes;
      setStatus(() => T('status.centred', { parts: T('n.parts', { n: dmoved }), holes: T('n.holes', { n: dholes }), s: summary(best.layout) }));
    };
    w.onerror = (e) => { console.error(e); w.terminate(); distWorker = null; updateDistribute(); toast(T('toast.distFail', { msg: e.message || T('toast.seeConsole') })); };
    const j = target.job;
    w.postMessage({ type: 'init', data: { types: j.types, sheets: j.sheets, cfg: j.cfg } });
    w.postMessage({ type: 'distribute', layout: Locks.bare(target.layout, j) });
  }

  // ask the first worker of the run for the pattern candidates (start, and Resume when a pause came before the answer:
  // the paused run's workers were terminated); the search waits for the answer, at most 20 s
  function askPatterns(asked) {
    if (!asked) run.workers[0].postMessage({ type: 'patterns' });
    const r0 = run, ws = run.workers;
    actPatterns();
    setTimeout(() => { if (run === r0 && r0.waitPat && r0.workers === ws) { r0.waitPat = false; actLane('prepare', null); pump(); } }, 20000); // a worker that never answers
  }

  function pump() {
    if (!run || run.waitPat || run.replay) return;
    if (run.alloc) resizePools();
    const pop = run.ga.population;
    // Give the paired seed a short head start. Other workers can initialise
    // and receive the shared hole plan without competing on full evaluations.
    if (!run.pairStarted && run.threads > 1 && !run.evaluated &&
        pop.some(p => p.pair && p.fitness === undefined) && run.job.cfg.trueShape) {
      run.pairStarted = true;
      run.pairUntil = performance.now() + 12000;
      run.firstPairSheets = 0;
    }
    if (run.pairUntil && (performance.now() >= run.pairUntil ||
        !pop.some(p => p.pair && p.fitness === undefined))) run.pairUntil = 0;
    pumpSparrow();
    // no better result for 8 s on several sheets: the parts of the last sheet go first in a copy of the best order
    // (once, then every 20 s), so they are placed before the gaps of the earlier sheets are used up
    if (best && !best.stale && best.job === run.job && best.layout.sheets.length > 1) {
      const now = performance.now();
      if (now - run.bestAt > 8000 && (run.promotedAt < run.bestAt || now - run.promotedAt > 20000)) {
        run.promotedAt = now;
        run.ga.promote(new Set(best.layout.sheets[best.layout.sheets.length - 1].placements.map((p) => p.id)));
      }
    }
    // search stalled on several sheets: compact the best again (ruin and recreate is random, a new try can succeed)
    if (!run.compactQueue && !run.compacting && best && !best.stale && best.job === run.job && best.layout.sheets.length > 1 && performance.now() - run.quietAt > 8000) {
      run.compactQueue = bareBest(); run.quietAt = performance.now();
    }
    // adaptive threads: how many more the search may use (the others are for overlap and separate and for sparrow)
    let room = run.alloc ? (run.targets.search | 0) - run.workers.filter((x) => x.busy && !x.sep && !x.fill).length : Infinity;
    if (run.level) { // (a moment's work, before anything else)
      const w = run.workers.find((x) => !x.busy && !x.draining);
      if (w) { w.busy = true; const m = run.level; run.level = null; w.postMessage(m); }
    }
    if (sparrowsTurn()) return;
    // compaction of the newest GA best gets priority on one worker
    if (!run.pairUntil && run.compactQueue && !run.compacting) {
      const w = room > 0 ? run.workers.find((x) => !x.busy && !x.draining) : null;
      if (w) {
        room--;
        w.busy = true; run.compacting = true; w.compacting = true; run.compImproved = false;
        actLane('compact', { key: 'act.compact', params: {} });
        const layout = run.compactQueue; run.compactQueue = null; run.compactLayout = layout;
        const n = run.job.instances.length;
        w.postMessage({ type: 'compact', job: ++run.jobSeq, layout, sheetQueue: run.job.queue, budget: Math.min(10000, 1500 + 60 * n) });
      }
    }
    if (!run.pairUntil && run.sep) run.sep.pump(run.workers.filter(w => !w.draining || w.busy)); // (tasks of overlap and separate take free workers, up to half of them, when the search is quiet)
    // sheet-by-sheet filling: once there is a layout (and after the paired seed's head start; on one thread after the seed itself)
    if (!run.pairUntil && run.fill && !run.planPending && !run.ga.trivial) run.fill.pump(run.workers);
    for (const w of run.workers) {
      if (w.busy || w.draining) continue;
      if (room <= 0 || (run.pairUntil && w.index !== 0)) break;
      // the first worker makes the hole plan and hands it to the others (setHoles): until then they would only make the same one,
      // so they only take the drawn layout (its other parts make a plan of their own)
      const wait = run.planPending && w.index !== 0;
      if (run.mix && !wait && sparrowCanStart() && ++run.mixTurn % 3 !== 0) { // sheets of several sizes: two of three tries are for a cheaper mix of them
        const queue = run.mix.next(bareBest()), from = queue && pop.filter((p) => p.fitness !== undefined && p.pat == null && !p.pair && !p.seed);
        const base = from && (from.length ? from[Math.floor(Math.random() * from.length)] : pop.find((p) => p.pat == null && !p.pair && !p.seed));
        if (base) {
          const ind = { order: base.order, rot: base.rot, sp: base.sp, neighbors: base.neighbors, queue, probe: true }, jobId = ++run.jobSeq;
          w.busy = true; room--;
          run.pending.set(jobId, ind);
          w.postMessage(evalMessage(run.job, ind, jobId, false));
          continue;
        }
      }
      const ind = (!wait && pop.find(p=>p.pair && p.fitness === undefined && !p.running))
        || pop.find((p) => p.fitness === undefined && !p.running && (!wait || p.seed));
      if (!ind) { if (wait) continue; break; }
      ind.running = true;
      w.busy = true; room--;
      const jobId = ++run.jobSeq;
      run.pending.set(jobId, ind);
      w.postMessage(evalMessage(run.job, ind, jobId, settings.live && !best && w.index === 0));
    }
    const done = pop.filter((p) => p.fitness !== undefined).length;
    if (run.act && !run.act.has('search')) actSearch();
    setProgress((done / pop.length) * 100);
    if (done === pop.length) {
      if (run.ga.trivial) { // one orientation per part and a fixed order: more generations cannot change anything
        // (sparrow gets its first run first: it is the one engine that can still find something here)
        if (!run.compactQueue && !run.compacting && !run.workers.some((w) => w.busy) && !sparrowWaiting() && !sepWaiting()) {
          if (wantsFill()) { startFill(); return; }
          endRun();
          setStatus(() => T('status.trivial') + ' ' + (best ? summary(best.layout) : ''));
        }
        return;
      }
      run.ga.next();
      traceHeat();
      pump();
    }
  }

  function onWorkerMessage(w, m) {
    if (!run || !run.workers.includes(w)) return; // a worker of an earlier job (sheets changed) may still have posted
    if (m.type === 'geometry') {
      // Without cross-origin isolation, pass each buffer to one peer.
      const peer = run.workers[(run.workers.indexOf(w) + 1) % run.workers.length];
      if (peer && peer !== w) peer.postMessage(m, [m.bytes]);
      return;
    }
    if (m.type === 'profile') { profWorkers.set('n' + w.index, m.data); return; }
    if (m.type === 'phase') { onPhase(m); return; }
    if (w.fill && (m.type === 'fillImproved' || m.type === 'filled')) { if (m.error) console.warn('sheet filling: ' + m.error); run.fill.onMessage(w, m); return; }
    if (w.sep && (m.type === 'improve' || m.type === 'separated')) { run.sep.onMessage(run.workers, w, m); return; } // (a task of overlap and separate)
    if (m.type === 'holes') { // the holes are filled before the first layout (setting fillHoles)
      if (!best) setStatus(() => T('status.fillHoles', { pct: Math.round((100 * m.done) / Math.max(1, m.total)), parts: T('n.parts', { n: m.parts }) }));
      return;
    }
    if (m.type === 'plan') {
      run.planPending = false;
      if (m.holes) {
        run.holePlan = { type: 'setHoles', counts: m.counts, holes: m.holes };
        for (const x of run.workers) if (x !== w) x.postMessage(run.holePlan);
      }
      pump();
      actLane('prepare', null);
      actPatterns();
      if (m.error) { console.error(m.error); return; }
      if (!best) { drawStart(m.groups); run.startUntil = performance.now() + run.hold; }
      return;
    }
    if (m.type === 'patterns') {
      if (m.error) console.error(m.error);
      if (!run.waitPat) return;
      run.waitPat = false;
      actLane('prepare', null);
      if (!m.error) actNote('log.patterns', { n: (m.result || []).length });
      // every worker uses the candidates this one found (an eval's pat is an index into them; the finders are time-bound)
      if (Array.isArray(m.list) && m.list.length) {
        run.patList = m.list;
        for (const x of run.workers) if (x !== w) x.postMessage({ type: 'setPatterns', si: 0, list: m.list });
      }
      const n = Math.min(3, (m.result || []).length);
      if (n > 0 && !run.evaluated && run.makeGA) run.ga = run.makeGA(n);
      pump();
      return;
    }
    if (m.type === 'partial') {
      if (!best && performance.now() >= (run.startUntil || 0)) drawLayout(Locks.full(m.layout, run.job), run.job.lookup, true);
      return;
    }
    if (m.type === 'pairBest') {
      offerBest(m.result);
      if (run.pairUntil && !m.result.unplaced.length) {
        const n = m.result.sheets.length;
        if (n === 1 || n < run.firstPairSheets) { run.pairUntil = 0; pump(); }
        else run.firstPairSheets = n;
      }
      return;
    }
    if (m.type === 'settled') { w.busy = false; if (m.result) useSettled(m.result); pump(); return; }
    if (m.type === 'leveled') { w.busy = false; if (m.result) offerBest(m.result); pump(); return; }
    if (m.type === 'improve' || m.type === 'compacted') {
      if (m.result) {
        if (run.compactLayout && run.compactLayout.by && !m.result.by) m.result.by = run.compactLayout.by; // a compacted sparrow layout is still its find
        if (offerBest(m.result)) run.compImproved = true;
      }
      if (m.error) console.error(m.error);
      if (m.type === 'compacted') { w.busy = false; w.compacting = false; actLane('compact', null); if (!run.compImproved && !m.error) actNote('log.noCompact', {}, 'fail'); run.compacting = false; run.compactLayout = null; run.compactions++; run.quietAt = performance.now(); pump(); }
      return;
    }
    if (m.type === 'error') { console.error(m.message); toast(T('toast.nestError', { msg: m.message.split('\n')[0] })); }
    if (m.type === 'result' || m.type === 'error') {
      w.busy = false;
      const ind = run.pending.get(m.job);
      run.pending.delete(m.job);
      if (ind) {
        ind.running = false;
        ind.fitness = m.type === 'result' ? m.result.fitness : Infinity;
        run.evaluated++;
        if (m.type === 'result') {
          ind.layout = m.result; // for the candidates grid
          offerBest(m.result);
          if (m.result.fitness < run.gaBest - 1e-9) { run.gaBest = m.result.fitness; run.compactQueue = m.result; }
        }
      }
      pump();
    }
  }

  // ---------- adaptive threads (js/allocator.js) ----------
  // Every thread is a nesting worker; the allocator says how many of them the search, overlap and separate and sparrow may use (the one that
  // makes the fastest progress gets more, one that stalls hands threads over). Running work is never stopped: tasks end by themselves and
  // the free thread goes where it is short. sparrow has workers of its own, made when it gets threads (at most 60% of the total).
  // (sheet filling is one of them from 3 threads on; with fewer it takes turns on one thread, see SheetFill.createDriver)
  const techsNow = () => ['search'].concat(run.sep ? ['separate'] : [], run.sp ? ['sparrow'] : [], run.fill && run.threads >= 3 ? ['fill'] : []);
  function syncTechs() { if (run && run.alloc) run.alloc.setTechs(techsNow()); }
  // the longest a sparrow run may take while other techniques compete: 30 s, unless sparrow is clearly the leader (twice the score of any other)
  function sparrowMaxRun(r) {
    if (!r.alloc || run !== r) return 0;
    return Allocator.maxRun(r.alloc, r.targets);
  }
  // Search and separation share one pool. Sparrow has its own WebAssembly
  // workers. Count both pools, including loading workers, against one ceiling.
  /* One thread: the nesting worker and sparrow's take turns. Both stay (what they worked out is kept), only one of them is busy: the
   * nesting worker gets nothing new while sparrow works or while it is sparrow's turn and it has something to do. */
  const oneThread = () => !!run && !!run.alloc && run.threads === 1;
  const sparrowsTurn = () => oneThread() && !!run.sp && (run.spW.some((w) => w.busy) || (run.targets.sparrow > 0 && run.spW.some((w) => w.ready) && sparrowCanStart() && run.sp.waiting(run.spW)));
  function resizePools() {
    if (oneThread()) {
      if (!run.workers.length) addNestWorker(nestData());
      if (run.sp && run.targets.sparrow > 0 && !run.spW.length) addSparrowWorkers(1);
      return;
    }
    const sparrow = run.sp ? run.targets.sparrow : 0;
    const search = run.budget - sparrow;
    function trim(pool, keep) {
      // Preserve indices and never interrupt a task. Surplus busy workers
      // retire on a later tick, before their slots can be reused.
      while (pool.length > keep && !pool[pool.length - 1].busy) {
        const w = pool.pop();
        clearTimeout(w.loadTimer);
        w.terminate();
      }
    }
    trim(run.spW, sparrow);
    trim(run.workers, search);
    for (const w of run.workers) w.draining = w.index >= search;
    let room = run.budget - run.workers.length - run.spW.length;
    if (room > 0 && run.workers.length < search) {
      const data = nestData();
      while (room > 0 && run.workers.length < search) { addNestWorker(data); room--; }
    }
    if (room > 0 && run.spW.length < sparrow) addSparrowWorkers(Math.min(room, sparrow - run.spW.length));
  }
  function allocTick() {
    const A = run && run.alloc;
    if (!A || run.waitPat) return;
    const now = performance.now();
    syncTechs();
    A.sample(now, { fill: run.workers.filter((w) => w.fill).length, search: run.workers.filter((w) => w.busy && !w.sep && !w.fill).length, separate: run.workers.filter((w) => w.sep).length, sparrow: run.spW.filter((w) => w.busy).length });
    const work = { fill: !!run.fill && run.fill.hasWork(), separate: !!run.sep && run.sep.hasWork(run.workers), sparrow: !!run.sp && (run.sp.mode === 'single' || run.sp.waiting(run.spW)) };
    const hasLayout = sparrowCanStart();
    // the other techniques have been quiet for a while: from then on sparrow empties the emptiest sheet with all the threads it may have
    if (hasLayout && !run.lead && now - Math.max(run.otherAt || 0, run.t0) >= 8000) run.lead = true;
    const lead = hasLayout && run.lead && !!run.sp && run.sp.mode === 'multi' && run.sp.pouring();
    const next = Allocator.phaseBudget(run.threads, {
      preparing: run.planPending, paired: !!run.pairUntil, hasLayout,
      stalled: lead || (hasLayout && now - run.bestAt >= 8000), elapsedMs: now - run.t0, previous: run.budget
    });
    if (next !== run.budget) { run.budget = next; A.setTotal(next); }
    const alone = run.threads === 1, spMost = alone ? 1 : Math.min(run.spMax, next - 1);
    if (next === 1 && !alone) work.sparrow = false;
    const T = A.update(now, work);
    run.targets = Allocator.capSparrow(Object.assign({ search: 0, separate: 0, sparrow: 0, fill: 0 }, T), spMost, work.separate);
    if (lead && run.targets.sparrow) run.targets = Allocator.leadSparrow(run.targets, spMost);
    const per = run.sp && run.sp.perSheet();
    if (hasLayout && alone && per && per.first) { run.targets.sparrow = 1; run.targets.search = run.targets.separate = run.targets.fill = 0; }
    if (hasLayout && next > 1 && per && per.first) { run.targets.sparrow = next - 1; run.targets.search = 1; run.targets.separate = run.targets.fill = 0; } // (how many on one sheet comes first)
    if (run.act) run.act.set('threads', { key: 'act.threads', params: { search: run.targets.search, separate: run.sep ? run.targets.separate : null, sparrow: run.sp ? run.targets.sparrow : null } });
    pump();
  }

  // ---------- sheet-by-sheet filling (js/sheet-fill.js) ----------
  // The searches are numbered from a fixed seed, so a job gives the same first run every time. Starting or continuing the same job
  // again goes on with numbers not used before, or it would only repeat them. (64: more than one round uses; a multiple of 4 keeps
  // the turns of the tight search, SheetFill.createTight)
  const fillRounds = new Map(); // jobSig -> rounds started since the page was opened
  function fillHooks(threads) {
    const r = run, round = fillRounds.get(r.sig) || 0;
    fillRounds.set(r.sig, round + 1);
    return {
      threads,
      seed: (r.job.cfg.seed | 0) + 64 * round,
      best: () => (run === r && sparrowCanStart() ? { layout: bareBest() } : null),
      offer: (layout) => offerBest(layout),
      post: (w, m) => w.postMessage(m),
      pump: () => pump(),
      now: () => performance.now(),
      cap: () => (window.Allocator && r.job.cfg.adaptive !== false && threads >= 3 && run === r && r.targets ? r.targets.fill | 0 : null),
    };
  }

  // ---------- overlap and separate (js/separate.js): our own engine's second step ----------
  // When the best layout has not been improved by the normal search for 4 s (and no compaction runs), up to half of the nesting threads
  // (one when sparrow works on the job, and then only on sheets sparrow cannot take) let the parts overlap and push them apart again, to make
  // the last sheet shorter or to make room for parts of the last sheet on an earlier one. The scheduling is Separate.createDriver (the
  // benchmark uses the same); what it finds goes through offerBest like everything else (already checked by NestCore adoptSheet).
  function sepHooks() {
    const r = run;
    if (!r.strategyHistory) r.strategyHistory = new Map();
    return {
      strategyHistory: r.strategyHistory,
      best: () => (run === r && sparrowCanStart() ? { layout: bareBest() } : null),
      offer: (layout) => offerBest(layout),
      post: (w, m) => w.postMessage(m),
      pump: () => pump(),
      now: () => performance.now(),
      seed: () => Math.floor(Math.random() * 1e9),
      quietFor: () => performance.now() - run.searchAt,
      compacting: () => run.compacting || !!run.compactQueue,
      sparrowActive: () => !!run.sp && run.spW.length > 0,
      event: (e) => onSepEvent(r, e),
      cap: window.Allocator && r.job.cfg.adaptive !== false ? () => (run === r && r.targets ? r.targets.separate | 0 : 0) : undefined,
    };
  }
  const sepWaiting = () => !!run.sep && (run.alloc ? run.sep.hasWork(run.workers) : run.sep.waiting(run.workers));
  // its tasks: a line while a thread works on one, a line in the log when it found nothing
  function onSepEvent(r, e) {
    if (run !== r || !r.act || !e.task) return;
    const params = { sheet: e.k + 1 }, squeeze = e.kind === 'squeeze';
    if (e.type === 'start') actLane('se' + e.worker, { key: squeeze ? 'act.separate' : 'act.makeRoom', params });
    else { actLane('se' + e.worker, null); if (!e.ok && !e.improved) actNote(squeeze ? 'log.noPush' : 'log.noRoom', params, 'fail'); }
  }

  // ---------- sparrow (setting sparrow): a second search engine, see js/sparrow-bridge.js ----------
  // Its workers take a few of the threads (a quarter, 1 to 4; none when there is only one thread). When all parts fit one rectangular
  // sheet they solve for 30 or 60 s, then for 120 s at a time, every run with a new seed and from the layout that is the best at that moment
  // (the parts in holes travel with their host). When the job needs several sheets they work on one sheet at a time (extras from the last
  // sheet or the unplaced parts onto sheet k, or the last sheet squeezed), 10 to 60 s per try. What they find goes through offerBest like
  // everything else, already adopted and checked by the engine (NestCore adopt, adoptSheet). The scheduling is SparrowBridge.createDriver
  // (the benchmark uses the same); this is the app's side of it.
  function sparrowThreads(job, total) { // threads for sparrow on this job (0: not used)
    if (!window.SparrowBridge || (total < 2 && !run.alloc) || (run && run.spOff)) return 0; // (one thread: they take turns, see oneThread)
    try { if (!SparrowBridge.modeOf(job).mode) return 0; } catch (e) { return 0; }
    return Math.max(1, SparrowBridge.threadSplit(total).sparrow);
  }
  const bareBest = () => best.search || (best.search = Locks.bare(best.layout, best.job)); // (without the locked parts; always the same object for the same layout)
  const sparrowCanStart = () => !!best && !best.stale && best.job === run.job;
  function sparrowHooks() {
    const r = run;
    return {
      best: () => (run === r && sparrowCanStart() ? { layout: bareBest() } : null),
      offer: (layout) => offerBest(layout),
      post: (w, m) => w.postMessage(m),
      pump: () => pump(),
      stop: (why, quiet) => stopSparrow(why, quiet),
      compact: () => { if (sparrowCanStart() && best.layout.by === 'sparrow') run.compactQueue = bareBest(); },
      seed: () => SparrowBridge.seedFor(run.spBase, run.spSeq++),
      trivial: () => run.ga.trivial,
      now: () => performance.now(),
      event: (e) => onSparrowEvent(r, e),
      maxRun: () => sparrowMaxRun(r),
      progress: (area) => { if (run === r && r.alloc && best) r.alloc.credit('sparrow', area, best.layout.fitness, performance.now()); }, // (parts off the emptiest sheet: worth threads before the offcut shows it)
    };
  }
  // a worker is solving, or has work to start (a trivial search waits for that)
  const sparrowWaiting = () => !!run.sp && (run.alloc ? (run.sp.mode === 'single' && !run.spW.length) || run.sp.waiting(run.spW) : run.spW.length > 0 && run.sp.waiting(run.spW));
  function pumpSparrow() {
    if (run.pairUntil || !run.sp || !run.spW.length) return;
    if (!run.alloc) { run.sp.pump(run.spW); return; }
    if (oneThread() && run.workers.some((w) => w.busy)) return;
    // adaptive: the busy workers and as many free ones as sparrow may use now
    let room = (run.targets.sparrow | 0) - run.spW.filter((w) => w.busy).length;
    run.sp.pump(run.spW.filter((w) => w.busy || (w.index < run.targets.sparrow && (!w.ready || room-- > 0))));
  }
  function onSparrowMessage(w, m) {
    if (!run || !run.spW.includes(w)) return; // of an earlier run or job
    if (m.type === 'profile') { profWorkers.set('s' + w.index, m.data); return; }
    if (m.type === 'ready') clearTimeout(w.loadTimer);
    run.sp.onMessage(run.spW, w, m);
  }
  // what makes sparrow's work different: the number of sheets and the parts of the last one
  const layoutSig = (l) => l.sheets.length + ':' + l.sheets[l.sheets.length - 1].placements.map((p) => p.id).sort((a, b) => a - b).join(',');
  // sparrow handed its threads back (nothing left to try): when the best layout has a new last sheet or another number of sheets, idle nesting threads go back to it
  function restartSparrow() {
    if (run.alloc) { // adaptive: a new driver, its workers come when it gets threads
      run.spIdle = null; run.spOff = false; run.spNoFit = false;
      run.sp = SparrowBridge.createDriver(run.job, sparrowHooks());
      run.sp.mode = 'multi';
      return;
    }
    const I = run.spIdle, idle = run.workers.filter((w) => !w.busy);
    if (idle.length < I.k + 1) return; // (the nesting search keeps at least one thread; busy ones are not stopped)
    for (const w of idle.slice(-I.k)) { w.terminate(); run.workers.splice(run.workers.indexOf(w), 1); }
    run.spIdle = null; run.spOff = false; run.spNoFit = false;
    run.sp = SparrowBridge.createDriver(run.job, sparrowHooks());
    run.sp.mode = 'multi';
    addSparrowWorkers(I.k);
  }
  var bestStatus = null; // the status line that shows the best layout (it also names the sheet sparrow works on)
  function sparrowFocus() {
    const f = run && run.sp && run.spW.length && run.sp.focus;
    return f && f.eff !== null && f.eff !== undefined ? ' · ' + T('status.sparrowSheet', { n: Series.no(bareBest(), f.k), pct: (100 * f.eff).toFixed(1) }) : '';
  }
  /* Filler parts: once every part is placed and the number of sheets stands (as few as there can be, or no better layout for 20 s), the search
   * makes room for the filling (js/filler.js): the sheets of the best layout get as many fillers as fit. Then the job is done. */
  // a best layout that stands for a moment: its parts slide together (js/settle.js), once per layout. The same layout as far as the search is concerned
  function settleTick() {
    if (!run || run.stage || run.pairUntil || run.level || !best || best.stale || best.job !== run.job || performance.now() - run.bestAt < 1500) return;
    const l = bareBest();
    if (l === run.settled || !l.sheets.length) return;
    run.settled = l;
    run.level = { type: 'settle', layout: l, sheetQueue: run.job.queue };
    pump();
  }
  function useSettled(layout) {
    if (run.stage || !best || best.stale || best.job !== run.job || bareBest() !== run.settled) return; // (a better one came by)
    run.settled = layout;
    best.search = layout; best.layout = Locks.full(layout, run.job);
    drawWhenStarted(best.layout, run.job.lookup);
    updateCutInfo(); updateStats();
  }
  // a large series is ready when the number per sheet is known
  function seriesTick() {
    if (!run || !run.job.series || run.stage || !best || best.stale || best.job !== run.job) return false;
    const p = perSheet();
    if (!p || !(p.done || (!run.sp && performance.now() - run.bestAt > FILL_QUIET))) return false;
    if (wantsFill()) { startFill(); return true; }
    endRun();
    setStatus(() => T('per.done', { n: p.n }) + ' · ' + (best ? summary(best.layout) : ''));
    return true;
  }
  const FILL_QUIET = 20000;
  const wantsFill = () => !!run && !run.filled && !!run.job.fillers && run.job.fillers.length > 0 && !!best && !best.stale && best.job === run.job && !best.layout.unplaced.length;
  function fillTick() { // true: the sheets are being filled
    if (!run) return false;
    if (run.stage) { $('stTime').textContent = fmtTime(runElapsed(run)); return true; }
    if (!wantsFill() || run.pairUntil || run.job.series) return false;
    if (run.least === undefined) run.least = Filler.fewest(run.job);
    const now = performance.now();
    if (run.toFill) { startFill(); return true; } // (paused while filling)
    if (best.layout.sheets.length > run.least ? now - run.bestAt < FILL_QUIET : now - run.t0 < 3000) return false;
    startFill();
    return true;
  }
  function startFill() {
    const r = run, found = bareBest(), base = r.job.series ? Locks.full(found, r.job) : found, n = workerCount(r.job);
    r.toFill = true;
    if (r.pending) { for (const ind of r.pending.values()) ind.running = false; r.pending.clear(); }
    r.compacting = false; r.compactLayout = null; r.compactQueue = null;
    stopWorkers(r); r.workers = [];
    if (r.act) r.act.clearLanes();
    actNote('log.filling', { sheets: Series.count(base) });
    const say = () => T('status.filling', { n: best && best.layout.filled || 0, sheets: T('n.sheets', { n: Series.count(base) }) });
    r.stage = Filler.stage({ job: r.job, layout: base, workers: n, seed: 1 + Math.floor(Math.random() * 1e6),
      make: () => new Worker('js/fill-worker.js'),
      best: (layout) => {
        if (run !== r || (best.search === found && (best.layout.filled || 0) > layout.filled)) return;
        best.search = found; best.layout = Locks.full(layout, r.job);
        traceBest(best.layout); drawWhenStarted(best.layout, r.job.lookup);
        updatePlaced(); updateCutInfo(); setStatus(say); updateStats();
      },
      done: () => {
        if (run !== r) return;
        r.stage = null; r.filled = true;
        endRun();
        setStatus(() => T('status.filled', { n: best && best.layout.filled || 0, s: best ? summary(best.layout) : '' }));
      } });
    setProgress(0); setStatus(say);
  }
  const tick = () => {
    settleTick();
    if (seriesTick()) return;
    if (fillTick()) return;
    updateStats(); actSearch(); allocTick(); if (run && run.sp && run.spW.length) pumpSparrow();
    if (run && run.pairUntil && performance.now() >= run.pairUntil) pump();
    if (run && !run.alloc && !run.pairUntil && run.sep && !run.waitPat) run.sep.pump(run.workers);
    if (run && run.spIdle && best && !best.stale && best.job === run.job && performance.now() - run.spIdle.at > 5000 && layoutSig(best.layout) !== run.spIdle.sig) restartSparrow();
    if (run && run.sp && statusFn && statusFn === bestStatus) { const t = statusFn(); if ($('status').textContent !== t) $('status').title = $('status').textContent = t; }
  }; // (sparrow's idle time is watched here too)
  // sparrow is off for the rest of this run (no SIMD in this browser, a file that did not load, input it refused, nothing left that it can
  // improve...): once to the console (not for quiet), never a toast, and its threads go to the nesting search
  function stopSparrow(why, quiet) {
    if (!run || (!run.spW.length && !(run.alloc && run.sp))) return;
    if (!quiet && !run.spWarned) { run.spWarned = true; console.warn('sparrow is not used: ' + why); }
    const k = run.spW.length;
    if (run.act) { for (const w of run.spW) run.act.clear('sp' + w.index); actNote('log.sparrowOff'); }
    const per = run.sp && run.sp.perSheet && run.sp.perSheet(); if (per && quiet) run.perEnd = Object.assign(per, { done: true, first: false }); // (it stops when it finds nothing more)
    if (quiet && run.sp && run.sp.mode === 'multi' && best && !best.stale) run.spIdle = { k, sig: layoutSig(best.layout), at: performance.now() }; // (starts again when the best layout changes)
    for (const w of run.spW) { w.terminate(); clearTimeout(w.loadTimer); }
    run.spW = []; run.sp = null; run.spOff = true; run.spNoFit = !!quiet;
    if (run.alloc) { run.targets.sparrow = 0; syncTechs(); pump(); return; } // (adaptive: every thread is a nesting worker already)
    const data = nestData();
    for (let i = 0; i < k; i++) addNestWorker(data);
    pump();
  }
  const foundBy = (l) => (l && l.by === 'sparrow' ? ' · ' + T('status.bySparrow') : l && l.by === 'separate' ? ' · ' + T('status.bySeparate') : l && l.by === 'fill' ? ' · ' + T('status.byFill') : '');
  function paintFoundBy() {
    const by = best && ['separate', 'sparrow', 'fill'].includes(best.layout.by) ? best.layout.by : null, b = $('stBy').querySelector('b');
    $('stBy').hidden = !by;
    const key = by === 'separate' ? 'stats.foundBy.v2' : by === 'fill' ? 'stats.foundBy.v3' : 'stats.foundBy.v';
    if (by) { b.setAttribute('data-i18n', key); b.textContent = T(key); }
  }

  /* Many copies of one part: every sheet can be as full as the fullest one, by copying it. repeated(job): the part types this goes for. A better
   * layout with sheets that are not all as full goes to a worker that copies the fullest one (levelNext); one that takes parts off full sheets
   * is no better layout, however tight its last sheet is. */
  const repeatOf = new WeakMap();
  function repeated(job) {
    if (!repeatOf.has(job)) { let l = []; try { l = SparrowBridge.repeatTypes(job); } catch (e) { /* none */ } repeatOf.set(job, { list: l, one: l.length === 1 && !job.instances.some((i) => i.t !== l[0].t) }); }
    return repeatOf.get(job);
  }
  function emptiesFull(layout) {
    const R = repeated(run.job), old = best && !best.stale && best.job === run.job ? bareBest() : null;
    if (!R.one || !old || old.sheets.length !== layout.sheets.length || old.unplaced.length || layout.unplaced.length) return false;
    const a = SparrowBridge.fullness(old, R.list[0].t, R.list[0].si), b = SparrowBridge.fullness(layout, R.list[0].t, R.list[0].si);
    return !!a && !!b && b.least > a.least;
  }
  function levelNext(layout) {
    run.level = null;
    for (const r of repeated(run.job).list) { const f = SparrowBridge.fullness(layout, r.t, r.si); if (f && f.uneven) { run.level = { type: 'level', layout, t: r.t, si: r.si, sheetQueue: run.job.queue }; return; } }
  }
  // other sheets come first now: sparrow starts again when that changes how it works (everything on one sheet, or several)
  function newMix() {
    if (!run.sp || !run.alloc) return;
    let mode = null;
    try { mode = SparrowBridge.modeOf(run.job).mode; } catch (e) { /* as it was */ }
    if (!mode || (mode === run.sp.mode && mode !== 'single')) return;
    for (const w of run.spW) { w.terminate(); clearTimeout(w.loadTimer); if (run.act) run.act.clear('sp' + w.index); }
    run.spW = []; run.sp = SparrowBridge.createDriver(run.job, sparrowHooks());
  }
  function offerBest(layout) {
    if (run && run.sep) run.sep.observe(layout);
    if (best && !best.stale && layout.fitness >= best.layout.fitness - 1e-9) return false;
    if (emptiesFull(layout)) return false;
    actBest(layout, best && !best.stale && best.job === run.job ? best.layout : null);
    if (run.alloc) { // adaptive threads: the gain goes to whoever found it (a compaction counts for the one whose layout it compacted)
      const now = performance.now();
      if (best && !best.stale && best.job === run.job) run.alloc.credit(layout.by === 'sparrow' || layout.by === 'separate' || layout.by === 'fill' ? layout.by : 'search', best.layout.fitness - layout.fitness, best.layout.fitness, now);
      else run.alloc.start(now, layout);
    }
    const search = layout; layout = Locks.full(layout, run.job);
    best = { layout, lookup: run.job.lookup, job: run.job, search };
    if (run.mix && run.mix.adopt(search)) { const r = run; setTimeout(() => { if (run === r) newMix(); }, 0); } // (after the message it came with)
    run.quietAt = run.bestAt = performance.now();
    levelNext(search);
    if (layout.by !== 'sparrow') run.otherAt = run.bestAt;
    if (layout.sheets.length !== run.leadSheets) { run.leadSheets = layout.sheets.length; run.lead = false; } // (another number of sheets: all techniques start again)
    if (!layout.by) run.searchAt = run.bestAt; // (the normal search found it: not sparrow, not overlap and separate)
    traceBest(layout);
    drawWhenStarted(layout, run.job.lookup);
    $('btnList').disabled = $('btnSVG').disabled = $('btnDXF').disabled = $('btnReport').disabled = false;
    bestStatus = () => perSheetText() + T('status.bestSoFar', { s: summary(layout) }) + foundBy(layout) + sparrowFocus();
    setStatus(bestStatus);
    paintFoundBy();
    updatePlaced();
    updateCutInfo();
    scheduleCuts();
    return true;
  }

  // many copies of one part: how many go on one sheet, worked out first
  function perSheet() {
    if (!run || run.stage || !repeated(run.job).list.length) return null;
    const p = run.sp && run.sp.perSheet && run.sp.perSheet();
    if (p) return p;
    const r = repeated(run.job).list[0], f = best && best.job === run.job ? SparrowBridge.fullness(bareBest(), r.t, r.si) : null;
    if (run.spOff && run.perEnd) return Object.assign({}, run.perEnd, { n: Math.max(run.perEnd.n, f ? f.most : 0) });
    return run.spOff && !run.job.series ? null : { t: r.t, n: f ? f.most : 0, trying: 0, done: false };
  }
  function perSheetText() {
    const p = perSheet();
    if (!p || (p.done && !p.n)) return '';
    return (p.done ? T('per.done', { n: p.n }) : p.n && p.trying ? T('per.trying', { n: p.n, k: p.trying }) : p.n ? T('per.sofar', { n: p.n }) : T('per.start')) + ' · ';
  }
  function paintPerSheet() {
    const p = perSheet();
    $('stPerBox').hidden = !p || !p.n;
    if (p && p.n) { $('stPer').textContent = p.n; $('stPerNote').textContent = p.done || !p.trying ? '' : T('per.note', { k: p.trying }); }
  }
  const fillText = (layout) => (layout.filled ? ' ' + T('summary.filled', { n: layout.filled }) : '');
  function summary(layout, b) {
    b = b || best;
    const total = b ? b.job.total : 0;
    const placed = total - layout.unplaced.length;
    return T('summary', { placed, total, sheets: T('n.sheets', { n: Series.count(layout) }), util: utilisation(layout, b && b.lookup, b && b.job.cfg.placement) }) + fillText(layout);
  }

  // placement: the one the layout was nested with (the setting may have changed since)
  function utilisation(layout, lookup, placement) {
    const u = utilValue(layout, lookup, placement);
    return u === null ? '–' : u.toFixed(1) + '%';
  }
  function utilValue(layout, lookup, placement) {
    const lk = lookup || (best ? best.lookup : run.job.lookup);
    const pl = placement || (best ? best.job.cfg.placement : run && run.job ? run.job.cfg.placement : settings.placement); // the job's (auto resolved)
    let parts = 0, sheets = 0;
    layout.sheets.forEach((s, i) => { const n = Series.times(s), last = i === layout.sheets.length - 1, u = sheetUse(s, last, lk, pl); parts += n * u.parts; sheets += u.sheet + (n - 1) * (last ? sheetUse(s, false, lk, pl).sheet : u.sheet); });
    return sheets ? (parts / sheets) * 100 : null;
  }
  // area of the parts on one sheet and the sheet area that counts for it (mm2)
  function sheetUse(s, last, lk, pl) {
    const sh = lk.sheet(s.si);
    let a = 0;
    for (const p of s.placements) a += lk.part(p.t).area;
    if (!last) return { parts: a, sheet: sh.area };
    // last sheet only counts the used length (in gravity direction; box: the used corner) so the
    // number is meaningful and grows as the remnant grows
    const frac = pl === 'gravity-y' ? s.bbMM.maxY / sh.h : pl === 'box' ? (s.bbMM.maxX / sh.w) * (s.bbMM.maxY / sh.h) : s.bbMM.maxX / sh.w;
    return { parts: a, sheet: sh.area * Math.min(1, Math.max(frac, 0.0001)) };
  }

  // ---------- live progress graph (js/progress-chart.js) ----------
  let chartRun = null; // the run the graph shows: the current one, or the last one after Pause / the end
  let chartAxis = 'time';
  let chartFolded = false;
  const runElapsed = (r) => (r === run ? (performance.now() - r.t0) / 1000 : (r.elapsed || 0) / 1000);
  function traceBest(layout) { // one point per new best layout
    if (!run || !run.trace) return;
    const total = run.job.total;
    const u = utilValue(layout, run.job.lookup, run.job.cfg.placement);
    if (u === null) return;
    run.trace.push({ t: runElapsed(run), gen: run.ga.generation + 1, util: u, sheets: Series.count(layout), unplaced: layout.unplaced.length, total });
  }
  function traceHeat() {
    if (!run || !run.heatTrace) return;
    const h = run.ga.heat | 0, last = run.heatTrace[run.heatTrace.length - 1];
    if (!last || last.heat !== h) run.heatTrace.push({ t: runElapsed(run), gen: run.ga.generation + 1, heat: h });
  }
  function drawChart() {
    actPoke();
    const r = chartRun;
    const box = $('progChart');
    box.hidden = !(r && r.trace && r.trace.length);
    if (box.hidden || !window.ProgressChart) return;
    box.classList.toggle('folded', chartFolded);
    $('pcFold').textContent = chartFolded ? '+' : '–';
    $('pcTime').classList.toggle('on', chartAxis === 'time');
    $('pcGen').classList.toggle('on', chartAxis === 'gen');
    const heat = r === run ? run.ga.heat | 0 : 0;
    $('pcHeat').hidden = !heat;
    if (heat) $('pcHeat').textContent = T('chart.heat', { n: heat });
    if (chartFolded) return;
    ProgressChart.render($('pcBody'), { trace: r.trace, heat: r.heatTrace, now: { t: runElapsed(r), gen: r.ga.generation + 1 } }, { axis: chartAxis, fmtTime, T });
  }
  $('pcTime').addEventListener('click', () => { chartAxis = 'time'; drawChart(); });
  $('pcGen').addEventListener('click', () => { chartAxis = 'gen'; drawChart(); });
  $('pcFold').addEventListener('click', () => { chartFolded = !chartFolded; drawChart(); });

  // ---------- "What is happening now" (js/activity.js) ----------
  // Display only. What the engine reports (phases from the first worker and from the compacting worker, sparrow's tasks, every new best
  // layout) is noted in run.act, which stays with the run (Pause / Resume keep the log, a new start begins a new one, the run tabs show their
  // own). The panel is drawn at most 4 times a second and only when something changed.
  var actFolded = true; // folded until the user opens it (its header, under the graph in the side panel)
  var actTimer = null, actAt = 0, actDrawn = null; // var: drawChart may call actPoke before this line runs
  const actNote = (key, params, kind, by) => { if (run && run.act) { run.act.add(runElapsed(run), key, params, kind, by); actPoke(); } };
  const actLane = (lane, a) => { if (run && run.act) { run.act.set(lane, a); actPoke(); } };
  function actPoke() {
    if (actTimer) return;
    actTimer = setTimeout(() => { actTimer = null; actAt = performance.now(); renderActivity(); }, Math.max(0, 250 - (performance.now() - actAt)));
  }
  // the nesting search is evaluating layouts (a worker that is compacting is not)
  function actSearch() {
    if (!run || !run.act) return;
    const on = !run.waitPat && run.workers.some((w) => w.busy && !w.compacting && !w.sep && !w.fill);
    run.act.set('search', on ? { key: 'act.search', params: { round: run.ga.generation + 1, tried: run.evaluated } } : null);
  }
  function actPatterns() { if (run && run.waitPat && !run.planPending) actLane('prepare', { key: 'act.patterns', params: {} }); }
  // phases of the engine: the sets of the first worker (holes indexed and filled, sets found), the compaction of the compacting one
  function onPhase(m) {
    const P = m.phase;
    if (P === 'holeIndex') {
      if (!m.done) actLane('prepare', { key: 'act.holeIndex', params: {} });
      else {
        if (m.plan === 1) actNote('log.holeIndex', { holes: m.holes, hosts: m.hosts }, 'ok');
        if (m.hosts > 0) actLane('prepare', { key: m.of > 1 ? 'act.holes2' : 'act.holes', params: { pct: 0, parts: 0, plan: m.plan, of: m.of } });
      }
    } else if (P === 'holes') {
      if (m.done && m.blocks !== undefined) actNote('log.holes', { parts: m.parts, blocks: m.blocks }, 'ok');
      else actLane('prepare', { key: m.of > 1 ? 'act.holes2' : 'act.holes', params: { pct: Math.round((100 * m.done) / Math.max(1, m.total)), parts: m.parts, plan: m.plan, of: m.of } });
    } else if (P === 'sets') {
      if (!m.done) actLane('prepare', { key: 'act.sets', params: {} });
      else { actNote('log.sets', { sets: m.sets, blocks: m.blocks }, 'ok'); actLane('prepare', null); }
    } else if (P === 'empty' || P === 'room' || P === 'squeeze') actLane('compact', { key: 'act.' + P, params: { sheet: m.sheet } });
  }
  // sparrow's tasks: a line while it works, a line in the log when it found nothing (what it found comes with the new best layout)
  const SP_ACT = { fill: 'act.fill', squeeze: 'act.squeeze', compress: 'act.compress', gaps: 'act.gaps', swap: 'act.swap', strip: 'act.strip', all: 'act.all', single: 'act.single' };
  const SP_FAIL = { fill: 'log.noFit', squeeze: 'log.noShorter', compress: 'log.noCompress', gaps: 'log.noGaps', swap: 'log.noSwap', strip: 'log.noStrip', all: 'log.noAll', single: 'log.noSingle' };
  function onSparrowEvent(r, e) {
    if (run !== r || !r.act || !SP_ACT[e.kind]) return;
    const params = e.k >= 0 ? { sheet: e.k + 1 } : {};
    if (e.type === 'start') actLane('sp' + e.worker, { key: SP_ACT[e.kind], params });
    else { actLane('sp' + e.worker, null); if (!e.ok && !e.improved && !(e.task && e.task.pour)) actNote(SP_FAIL[e.kind], params, 'fail'); }
  }
  // a new best layout: what changed per sheet, with the numbers the sheet labels show (sheetUse, the last sheet counts its used length)
  function actBest(layout, prev) {
    if (!run || !run.act || !window.Activity) return;
    const lk = run.job.lookup, pl = run.job.cfg.placement;
    const ctx = {
      cover: (s, last) => { const u = sheetUse(s, last, lk, pl); return (100 * u.parts) / u.sheet; },
      used: (s) => (pl === 'gravity-y' ? s.bbMM.maxY : s.bbMM.maxX),
      util: (l) => utilValue(l, lk, pl) || 0,
    };
    for (const e of Activity.diff(prev, layout, ctx)) run.act.add(runElapsed(run), e.key, e.params, e.kind, layout.by === 'sparrow' || layout.by === 'separate' ? layout.by : null);
    actPoke();
  }
  // the text of a line from its key and parameters (so that a language or unit switch can draw it again)
  function actText(key, p, kind) {
    const v = Object.assign({}, p), f1 = (x) => (+x).toFixed(1), f2 = (x) => (+x).toFixed(2), dg = { digits: Units.isInch() ? 2 : 0 };
    if (key === 'act.threads') v.list = ['search', 'separate', 'sparrow'].filter((k) => p[k] !== null && p[k] !== undefined).map((k) => T('act.thr.' + k, { n: p[k] })).join(' · ');
    else if (key === 'act.holes' || key === 'act.holes2') v.parts = T('n.parts', { n: p.parts });
    else if (key === 'act.search') v.tried = T('n.layoutsTried', { n: p.tried });
    else if (key === 'log.started') { v.parts = T('n.parts', { n: p.parts }); v.sheets = T('n.sheets', { n: p.sheets }); v.threads = T('n.threads', { n: p.threads }); }
    else if (key === 'log.holeIndex') { v.holes = T('n.holes', { n: p.holes }); v.hosts = T('n.partTypes', { n: p.hosts }); }
    else if (key === 'log.holes') { v.parts = T('n.parts', { n: p.parts }); v.blocks = T('n.blocks', { n: p.blocks }); }
    else if (key === 'log.sets') { v.sets = T('n.sets', { n: p.sets }); if (p.blocks > 0) { key = 'log.setsBlocks'; v.blocks = T('n.blocks', { n: p.blocks }); } }
    else if (key === 'log.first') { v.sheets = T('n.sheets', { n: p.sheets }); v.util = f1(p.util); }
    else if (key === 'log.better') {
      v.utilFrom = f2(p.utilFrom); v.utilTo = f2(p.utilTo);
      v.to = T('n.sheets', { n: p.to });
      if (p.utilTo - p.utilFrom < 0.005) key = 'log.better0'; // (the material use is not what made it better: leave it out)
      else if (p.from === p.to) key = 'log.better1'; else v.from = T('n.sheets', { n: p.from });
    } else if (key === 'log.added' || key === 'log.exchanged') { v.from = f1(p.from); v.to = f1(p.to); }
    else if (key === 'log.compacted' || key === 'log.emptied') { v.from = Units.fmt(p.fromMm, dg); v.to = Units.fmt(p.toMm, dg); v.unit = Units.label(); }
    return T(key, v);
  }
  function renderActivity() {
    const box = $('actPanel'), r = chartRun, A = r && r.act;
    if (!A) { box.hidden = true; actDrawn = null; return; }
    if (r === run) actSearch();
    const state = r === run ? 'run' : paused && paused.run === r ? 'paused' : 'ended';
    const sig = [A.rev, state, I18n.lang, Units.get(), actFolded].join('|');
    if (actDrawn && actDrawn.A === A && actDrawn.sig === sig) return;
    actDrawn = { A, sig };
    box.hidden = false;
    box.classList.toggle('folded', actFolded);
    $('actFold').textContent = actFolded ? '+' : '–';
    if (actFolded) return;
    const now = $('actNow'), logEl = $('actLog');
    now.textContent = '';
    const add = (cls, parts) => { const li = document.createElement('li'); if (cls) li.className = cls; for (const x of parts) li.appendChild(x); now.appendChild(li); };
    const span = (cls, text) => { const s = document.createElement('span'); if (cls) s.className = cls; s.textContent = text; return s; };
    if (state === 'run') {
      const lines = A.now();
      if (!lines.length) add('act-idle', [span('', T(best ? 'act.wait' : 'act.start'))]);
      for (const e of lines) { const d = span('act-dot', ''); d.setAttribute('aria-hidden', 'true'); add('', [d, span('', actText(e.key, e.params) + (e.n > 1 ? ' (' + T('n.threads', { n: e.n }) + ')' : ''))]); }
    } else add('act-idle', [span('', T(state === 'paused' ? 'act.paused' : 'act.ended'))]);
    // the log, newest first; when the reader has scrolled down, what they look at stays where it is
    const top = logEl.scrollTop, h0 = logEl.scrollHeight;
    logEl.textContent = '';
    const L = A.log();
    for (let i = L.length - 1; i >= 0; i--) {
      const e = L[i], li = document.createElement('li');
      li.className = e.kind;
      let text = actText(e.key, e.params, e.kind) + (e.by === 'sparrow' ? ' · ' + T('status.bySparrow') : e.by === 'separate' ? ' · ' + T('status.bySeparate') : '');
      if (e.count > 1) text += e.kind === 'fail' ? ' (' + T('log.tries', { n: e.count }) + ')' : ' (×' + e.count + ')';
      li.appendChild(span('act-t', Activity.fmtTime(e.t)));
      li.appendChild(span('act-ic', e.kind === 'ok' ? '✓' : ''));
      li.appendChild(span('', text));
      logEl.appendChild(li);
    }
    if (top > 4) logEl.scrollTop = top + (logEl.scrollHeight - h0);
  }
  $('actPanel').querySelector('.pc-head').addEventListener('click', () => { actFolded = !actFolded; actDrawn = null; renderActivity(); });

  function updateStats() {
    paintPerSheet();
    if (!run) return;
    const active = run.workers.filter(w => w.busy).length + run.spW.filter(w => w.busy).length;
    $('stWorkers').textContent = Math.max(active, run.waitPat || run.planPending ? 1 : 0) + ' / ' + run.threads;
    $('stGen').textContent = run.ga.generation + 1;
    $('stEval').textContent = run.evaluated;
    $('stTime').textContent = fmtTime((performance.now() - run.t0) / 1000);
    updateNestCard();
    if (best) {
      const total = run.job.total;
      $('stPlaced').textContent = `${total - best.layout.unplaced.length}/${total}`;
      $('stSheets').textContent = Series.count(best.layout);
      $('stUtil').textContent = utilisation(best.layout);
    }
    paintRemnant();
    paintWorkerNote();
    paintFoundBy();
    drawChart();
  }
  /* What material use does not show on several sheets: how full the last sheet is (area) and the largest offcut. The offcut is
   * measured once per layout (offcutFor) and, while nesting, not more often than every 2 s: until then the last one is shown. */
  let remnantAt = 0, remnantOffcut = null;
  function remnant() {
    const b = best;
    if (!b || !b.job || b.layout.sheets.length < 2 || b.layout.unplaced.length) return null;
    const s = b.layout.sheets[b.layout.sheets.length - 1];
    const full = s.placements.reduce((n, p) => n + b.lookup.part(p.t).area, 0) / b.lookup.sheet(s.si).area;
    if (offcutCache.has(b.layout) || !run || !remnantOffcut || remnantOffcut.job !== b.job || performance.now() - remnantAt >= 2000) {
      if (!offcutCache.has(b.layout)) remnantAt = performance.now();
      const o = offcutFor(b.layout, b);
      remnantOffcut = { job: b.job, o: o && o.area > 0 ? { w: o.w, h: o.h, i: Series.no(b.layout, o.sheet) } : null };
    }
    return { full: (100 * full).toFixed(1) + '%', offcut: remnantOffcut.o };
  }
  const remnantText = (o) => T('stats.offcut.v', { size: Units.size(o.w, o.h, { digits: Units.isInch() ? 1 : 0 }), i: o.i });
  function paintRemnant() {
    const r = remnant();
    $('stLastBox').hidden = !r;
    $('stOffcutBox').hidden = !(r && r.offcut);
    if (r) $('stLast').textContent = r.full;
    if (r && r.offcut) $('stOffcut').textContent = remnantText(r.offcut);
  }
  const fmtTime = (s) => (s < 60 ? Math.floor(s) + 's' : Math.floor(s / 60) + 'm ' + String(Math.floor(s % 60)).padStart(2, '0') + 's');

  // ---------- cut lines (remnant cut-off and skeleton cuts; see js/cuts.js) ----------
  const cutsByLayout = new WeakMap(); // layout object -> {sheets: [{rem, skel}], ms}
  let shownLayout = null, shownLookup = null; // the layout currently drawn in the view (and its lookup)
  let cutTimer = null, lastCutAt = 0, cutHeavy = false, remnantSeq = 0;
  function cutOptions(target) {
    const num = (v, d) => { v = parseFloat(v); return isFinite(v) && v >= 0 ? v : d; };
    const pl = (target && target.job.cfg.placement) || settings.placement;
    return {
      mode: settings.cutMode === 'straight' || settings.cutMode === 'stepped' ? settings.cutMode : 'off',
      gap: num(settings.cutGap, 2), grid: num(settings.skelGrid, 0), maxPiece: num(settings.skelMax, 0), skelGap: num(settings.skelGap, 1),
      thin: !!settings.skelThin, thinTarget: num(settings.thinTarget, 150) || 150,
      axis: pl === 'gravity-y' ? 'y' : 'x', // the free space is behind the parts in the gravity direction (box: along X)
    };
  }
  const cutsWanted = (o) => o.mode !== 'off' || o.grid > 0 || o.maxPiece > 0 || o.thin;
  function computeCuts(target) {
    const o = cutOptions(target);
    if (!cutsWanted(o) || !window.Cuts || !window.CutLines) { cutsByLayout.delete(target.layout); return; }
    const cuts = Cuts.compute(target.layout, target.lookup, o);
    cutsByLayout.set(target.layout, cuts);
    lastCutAt = Date.now();
    if (cuts.ms > 400 && run) cutHeavy = true; // too slow to repeat while nesting: only on Pause and when settings change
  }
  function recomputeCuts() {
    clearTimeout(cutTimer);
    cutHeavy = false;
    const targets = [];
    if (best) targets.push(best);
    for (const n of prevNests) if (n.layout === shownLayout) targets.push(n);
    for (const t of targets) computeCuts(t);
    // previous nests that are not on screen are recomputed when they are next viewed, exported or reported
    for (const n of prevNests) if (!targets.includes(n)) cutsByLayout.delete(n.layout);
    const shown = targets.find((t) => t.layout === shownLayout);
    if (shown) drawLayout(shown.layout, shown.lookup, false, true);
    updateCutInfo();
  }
  function ensureCuts(t) { // cut lines of a finished result, computed on demand (previous nests)
    if (t && !cutsByLayout.has(t.layout) && cutsWanted(cutOptions(t))) computeCuts(t);
    return t ? cutsByLayout.get(t.layout) : null;
  }
  function scheduleCuts() { // while nesting: after a new best arrives, at most every ~3 s
    if (!cutsWanted(cutOptions(best)) || cutHeavy) return;
    clearTimeout(cutTimer);
    cutTimer = setTimeout(() => { if (best && run) recomputeCuts(); }, Math.max(300, lastCutAt + 3000 - Date.now()));
  }
  function updateCutInfo() {
    const info = $('cutInfo'), btn = $('btnSaveRemnant');
    const cuts = best && cutsByLayout.get(best.layout);
    const rem = cuts && Cuts.largestRemnant(cuts);
    btn.disabled = !rem;
    if (!cutsWanted(cutOptions(best))) { info.textContent = ''; return; }
    if (!best) { info.textContent = T('cut.info.wait'); return; }
    const bits = [];
    if (settings.cutMode === 'straight' || settings.cutMode === 'stepped') {
      if (rem) {
        const b = Geo.bboxOf([rem.outer]);
        const dg = { digits: Units.isInch() ? 1 : 0 };
        bits.push(T('cut.info.remnant', { sheet: rem.sheetIndex + 1, size: Units.size(b.maxX - b.minX, b.maxY - b.minY, dg), area: Units.area(rem.area) }));
      } else bits.push(T('cut.info.noRemnant'));
    }
    const skel = cuts ? cuts.sheets.reduce((n, s) => n + (s.skel ? s.skel.length : 0), 0) : 0;
    if (cuts && (parseFloat(settings.skelGrid) > 0 || parseFloat(settings.skelMax) > 0 || settings.skelThin)) bits.push(T('cut.info.skel', { n: skel }));
    info.textContent = bits.join(' · ');
  }
  function saveRemnant() {
    const cuts = best && cutsByLayout.get(best.layout);
    const r = cuts && Cuts.largestRemnant(cuts);
    if (!r) { toast(T('toast.noRemnant')); return; }
    const b = Geo.bboxOf([r.outer]);
    const shift = (ring) => ring.map((p) => [p[0] - b.minX, p[1] - b.minY]);
    const part = { outer: shift(r.outer), holes: r.holes.map(shift), extras: [], w: b.maxX - b.minX, h: b.maxY - b.minY, area: r.area, qty: 1 };
    addItem(part, T('remnant.name', { n: ++remnantSeq, sheet: r.sheetIndex + 1 }), null, null, { file: 'remnant' });
    const it = items[items.length - 1];
    it.isSheet = true; it.qty = 1;
    renderLists();
    commit(HL('hist.saveRemnant'));
    toast(T('toast.savedRemnant', { size: Units.size(part.w, part.h, { digits: Units.isInch() ? 1 : 0 }) }));
  }

  // ---------- drawing ----------
  let viewFitted = false;
  let viewBox = { x: 0, y: 0, w: 1000, h: 600 };
  const GAP = 40;

  function sheetOffsets(layout, lookup) {
    const offs = [];
    if (layout.start && layout.sheets.length) { // before the first layout: the sheets in rows, the parts around them
      const g = sheetGrid(layout.sheets.map((s) => lookup.sheet(s.si))), rest = unplacedBlock(layout, lookup, g.w, g.h), box = rest ? rest.box : { x: 0, y: 0, w: g.w, h: g.h };
      return { offs: g.xs, ys: g.ys, width: box.w, height: box.h, rest, box };
    }
    let ys = null, width = 1, height = 1, rowGap = 0;
    if (layout.sheets.length) { // in rows that suit the view; the same rows until the layout is drawn again
      let g = gridOf.get(layout);
      if (!g) { // the same sheet several times is drawn once, how often in front of it
        const F = Series.fold(layout), L = F.layout.sheets.map((s) => lookup.sheet(s.si)), many = F.layout.sheets.some((s) => s.times > 1);
        const fs = many ? 0.17 * Math.max(...L.map((s) => s.h)) : 0, lead = many ? fs * (0.62 * Math.max(...F.layout.sheets.map((s) => String(s.times).length + 1)) + 0.35) : 0;
        g = sheetGrid(L.map((s) => ({ w: s.w + lead, h: s.h })), 0.3);
        g.fs = fs; g.lead = lead; g.times = layout.sheets.map((s, i) => (F.first.includes(i) ? F.layout.sheets[F.no[i] - 1].times : 0));
        g.xs = layout.sheets.map((s, i) => g.at[F.no[i] - 1][0] + lead); g.ys = layout.sheets.map((s, i) => g.at[F.no[i] - 1][1]);
        gridOf.set(layout, g);
      }
      offs.push(...g.xs); ys = g.ys; width = g.w; height = g.h; rowGap = g.rows > 1 ? g.rowGap : 0;
    }
    const rest = unplacedBlock(layout, lookup);
    if (rest) {
      rest.x0 = layout.sheets.length ? width + GAP * 3 : 0;
      width = rest.x0 + rest.w; height = Math.max(layout.sheets.length ? height : 1, rest.h);
    }
    const G = gridOf.get(layout);
    return { offs, ys, width, height, rest, rowGap, times: G && G.times, countSize: G ? G.fs : 0 };
  }

  // parts still to nest, shown next to the sheets: shelf-packed by bounding box into dashed frames the size of
  // the largest sheet, so the number of frames is a rough idea of how much more material is needed
  const restCache = new WeakMap(), gridOf = new WeakMap();
  // height of the numbers on top of the drawing: the sheets are fitted below them (not on a small view, where little would be left)
  function statsInset() {
    const el = $('view'), st = $('stats');
    if (st.hidden || !st.offsetHeight) return 0;
    const h = st.getBoundingClientRect().bottom - el.getBoundingClientRect().top + 6;
    return h > 0 && h < el.clientHeight * 0.4 ? h : 0;
  }
  const viewShape = () => { const el = $('view'); return el.clientWidth > 1 && el.clientHeight > 1 ? el.clientWidth / (el.clientHeight - statsInset()) : 1.6; };
  // sheets in as many rows as suit the shape of the view
  function sheetGrid(list, below, shape) { // below: least room between two rows (part of the height of a sheet)
    const want = shape || viewShape(), gap = 0.06 * Math.max(...list.map((s) => Math.min(s.w, s.h)));
    const rowGap = Math.max((shape ? 1 : 2.5) * gap, (below || 0) * Math.max(...list.map((s) => s.h)));
    let out = null;
    for (let cols = 1; cols <= list.length; cols++) {
      const g = { xs: [], ys: [], w: 0, h: 0 };
      for (let i = 0; i < list.length; i += cols) {
        const row = list.slice(i, i + cols);
        let x = 0;
        if (i) g.h += rowGap; // (room for the labels)
        for (const s of row) { g.xs.push(x); g.ys.push(g.h); x += s.w + gap; }
        g.w = Math.max(g.w, x - gap); g.h += Math.max(...row.map((s) => s.h));
      }
      g.off = Math.max(g.w / want, g.h); g.rows = Math.ceil(list.length / cols); g.rowGap = rowGap; // (the smallest view that shows them all)
      if (!out || g.off < out.off - 1e-6) out = g;
    }
    out.at = out.xs.map((x, i) => [x, out.ys[i]]);
    return out;
  }
  // start view: the parts all around the sheets (0, 0, W, H), in rows above and below and columns left and right, so that the whole keeps the shape of the view
  function partsAround(list, W, H, g) {
    const want = viewShape(), pad = Math.max(W, H) * 0.035, b = { x0: -pad, y0: -1.6 * pad, x1: W + pad, y1: H + pad }, parts = [], gap = Math.max(g, Math.min(W, H) * 0.02), left = list.slice();
    let col = 0, row = 0;
    while (left.length) {
      const upright = (b.x1 - b.x0) / (b.y1 - b.y0) < want, room = upright ? b.y1 - b.y0 : b.x1 - b.x0, size = (p) => (upright ? p.h : p.w), deep = (p) => (upright ? p.w : p.h);
      const line = [];
      let used = 0;
      for (let i = 0; i < left.length;) {
        if (line.length && used + gap + size(left[i]) > room) { i++; continue; }
        used += (line.length ? gap : 0) + size(left[i]); line.push(left.splice(i, 1)[0]);
      }
      const depth = Math.max(...line.map(deep)), before = upright ? col++ % 2 === 1 : row++ % 2 === 1;
      let at = (upright ? b.y0 : b.x0) + (room - used) / 2;
      for (const p of line) {
        const off = before ? depth - deep(p) : 0; // (against the side of the sheets)
        const x = upright ? (before ? b.x0 - gap - depth : b.x1 + gap) + off : at, y = upright ? at : (before ? b.y0 - gap - depth : b.y1 + gap) + off;
        parts.push({ t: p.t, rot: p.rot, x, y, w: p.w, h: p.h, members: p.members, ox: p.ox, oy: p.oy });
        at += size(p) + gap;
      }
      if (upright) { if (before) b.x0 -= gap + depth; else b.x1 += gap + depth; } else if (before) b.y0 -= gap + depth; else b.y1 += gap + depth;
    }
    return { parts, box: { x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 } };
  }

  function unplacedBlock(layout, lookup, W, H) {
    if (restCache.has(layout)) return restCache.get(layout);
    let res = null;
    const ids = layout.unplaced || [];
    if (ids.length && lookup.instance && lookup.sheetCount) {
      let sh = lookup.sheet(0);
      for (let i = 1; i < lookup.sheetCount; i++) { const s = lookup.sheet(i); if (s.w * s.h > sh.w * sh.h) sh = s; }
      const FW = sh.w, FH = sh.h, g = Math.max(2, Math.min(FW, FH) * 0.015);
      // start view (layout.groups): the sets the nesting will use, each as one block, the parts
      // that are in no set loose
      const inSets = new Map(), list = [];
      for (const grp of layout.groups || []) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, area = 0;
        for (const m of grp.members) {
          const it = lookup.part(m.t);
          if (!it) continue;
          area += it.area || 0;
          const a = m.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
          for (const q of Joined.points(it)) {
            const px = m.flip ? -q[0] : q[0], x = px * c - q[1] * s + m.x, y = px * s + q[1] * c + m.y;
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
          inSets.set(m.t, (inSets.get(m.t) || 0) + grp.k);
        }
        for (let k = 0; k < grp.k; k++) list.push({ members: grp.members, ox: x0, oy: y0, w: x1 - x0, h: y1 - y0, area, n: grp.members.length });
      }
      for (const ins of ids.map((id) => lookup.instance(id)).filter(Boolean)) {
        const left = inSets.get(ins.t) || 0;
        if (left > 0) { inSets.set(ins.t, left - 1); continue; }
        const it = lookup.part(ins.t);
        // turn a part a quarter when that is what makes it fit the frame (or makes it lie flat)
        const rot = (it.w > FW - 2 * g && it.h <= FW - 2 * g) || (it.h > FH - 2 * g && it.w <= FH - 2 * g && it.h <= FW - 2 * g);
        list.push({ t: ins.t, rot, w: rot ? it.h : it.w, h: rot ? it.w : it.h, area: it.area || it.w * it.h, n: 1 });
      }
      list.sort((a, b) => b.h - a.h || b.w - a.w);
      if (layout.start && layout.sheets.length) {
        const r = partsAround(list, W, H, g);
        res = { around: true, frames: [{ x: 0, w: W, h: H, parts: r.parts }], box: r.box, x0: 0, n: 0, sets: 0, sheets: 0 };
        restCache.set(layout, res);
        return res;
      }
      const frames = [];
      let f = null, rowY = 0, rowH = 0, cx = 0;
      const newFrame = () => { f = { x: frames.length ? frames[frames.length - 1].x + frames[frames.length - 1].w + GAP : 0, w: FW, h: FH, parts: [] }; frames.push(f); rowY = g; rowH = 0; cx = g; };
      for (const p of list) {
        if (!f) newFrame();
        if (cx + p.w > f.w - g && cx > g) { rowY += rowH + g; rowH = 0; cx = g; } // next row
        if (rowY + p.h > f.h - g && rowY > g) { if (frames.length > 1 && list.length > 500) break; newFrame(); } // next frame (hundreds of parts: two frames of them; the label has the numbers)
        f.parts.push({ t: p.t, rot: p.rot, x: cx, y: rowY, w: p.w, h: p.h, members: p.members, ox: p.ox, oy: p.oy });
        f.w = Math.max(f.w, cx + p.w + g); f.h = Math.max(f.h, rowY + p.h + g); // a part bigger than the sheet stretches its frame
        cx += p.w + g; rowH = Math.max(rowH, p.h);
      }
      const last = frames[frames.length - 1];
      const area = list.reduce((s, p) => s + p.area, 0);
      res = { frames, w: last.x + last.w, h: Math.max(...frames.map((fr) => fr.h)), n: list.reduce((s, p) => s + p.n, 0), sets: list.filter((p) => p.members).length, sheets: layout.series ? ids.length / layout.sheets[0].placements.length : area / Math.max(1e-9, sh.area || FW * FH), x0: 0 };
    }
    restCache.set(layout, res);
    return res;
  }

  function drawUnplaced(scene, rest, width, height) {
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('transform', `translate(${rest.x0} 0)`);
    g.setAttribute('class', 'rest-block');
    const lbl = document.createElementNS(SVGNS, 'text');
    lbl.setAttribute('x', 0); lbl.setAttribute('y', -8);
    lbl.setAttribute('class', 'sheet-label rest-label');
    lbl.setAttribute('font-size', Math.min(rest.frames[0].w / 9, Math.max(width, height) * 0.026));
    lbl.textContent = rest.sets
      ? T('view.startLabel', { parts: T('n.parts', { n: rest.n }), sets: T('n.sets', { n: rest.sets }) })
      : T('view.restLabel', { parts: T('n.parts', { n: rest.n }), sheets: rest.sheets.toFixed(rest.sheets < 10 ? 1 : 0), frames: rest.frames.length });
    if (!rest.around) g.appendChild(lbl);
    for (const fr of rest.frames) {
      const r = document.createElementNS(SVGNS, 'rect');
      r.setAttribute('x', fr.x); r.setAttribute('y', 0); r.setAttribute('width', fr.w); r.setAttribute('height', fr.h);
      r.setAttribute('class', 'rest-frame');
      if (!rest.around) g.appendChild(r);
      for (const p of fr.parts) {
        if (p.members) { // a set: its parts where the nesting will keep them, in a dashed box
          const sg = document.createElementNS(SVGNS, 'g');
          sg.setAttribute('transform', `translate(${fr.x + p.x - p.ox} ${p.y - p.oy})`);
          const box = document.createElementNS(SVGNS, 'rect');
          box.setAttribute('x', p.ox); box.setAttribute('y', p.oy); box.setAttribute('width', p.w); box.setAttribute('height', p.h);
          box.setAttribute('class', 'rest-set');
          sg.appendChild(box);
          for (const m of p.members) {
            const u = document.createElementNS(SVGNS, 'use');
            u.setAttribute('href', '#pt' + m.t);
            u.setAttribute('transform', `translate(${m.x} ${m.y}) rotate(${m.angle})${m.flip ? ' scale(-1 1)' : ''}`);
            u.setAttribute('class', 'rest-part');
            sg.appendChild(u);
          }
          g.appendChild(sg);
          continue;
        }
        const u = document.createElementNS(SVGNS, 'use');
        u.setAttribute('href', '#pt' + p.t);
        u.setAttribute('transform', p.rot ? `translate(${fr.x + p.x + p.w} ${p.y}) rotate(90)` : `translate(${fr.x + p.x} ${p.y})`);
        u.setAttribute('class', 'rest-part');
        g.appendChild(u);
      }
    }
    scene.appendChild(g);
  }

  // a kept text in part coordinates. mirrored: for the copy used with scale(-1 1): mirrored back on the spot
  // (the outer mirror and this one cancel out, so the text reads normally) and anchored at the other end
  const FLIP_ANCHOR = { start: 'end', end: 'start', middle: 'middle' };
  function textNode(tx, mirrored) {
    const e = document.createElementNS(SVGNS, 'text');
    e.setAttribute('transform', `translate(${tx.x.toFixed(3)} ${tx.y.toFixed(3)})${tx.rot ? ` rotate(${tx.rot})` : ''}${mirrored ? ' scale(-1 1)' : ''}`);
    e.setAttribute('font-size', tx.h);
    const a = tx.anchor || 'start';
    e.setAttribute('text-anchor', mirrored ? FLIP_ANCHOR[a] : a);
    e.setAttribute('class', 'part-text');
    e.textContent = tx.str;
    return e;
  }

  // width and height (mm) of the box around the parts on a sheet, from their drawn outlines (s.bbMM holds the half spacing too)
  function partsBox(s, lookup) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of s.placements) {
      const a = p.angle * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
      for (const q of Joined.points(lookup.part(p.t))) {
        const px = p.flip ? -q[0] : q[0], x = px * c - q[1] * n + p.x, y = px * n + q[1] * c + p.y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    return x1 >= x0 ? { w: x1 - x0, h: y1 - y0 } : null;
  }

  // The largest empty rectangle on any sheet of a finished layout (js/offcut.js), measured once per layout.
  const offcutCache = new WeakMap();
  function offcutFor(layout, own, partial) {
    if (partial || !window.Offcut || !own || !own.job || !layout.sheets.length || layout.unplaced.length) return null;
    if (offcutCache.has(layout)) return offcutCache.get(layout);
    let r = null;
    try { r = Offcut.measureOffcut(own.job, layout, { cell: 4 }); } catch (e) { r = null; }
    offcutCache.set(layout, r);
    return r;
  }
  // the padlock on a locked part: at the point of the part that is farthest from its edge (on a coarse grid)
  const lockSpots = new WeakMap();
  function lockMark(p, it, sh) {
    let c = lockSpots.get(it.outer);
    if (!c) {
      const b = Locks.box([it.outer]), rings = [it.outer].concat(it.holes), N = 14;
      c = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, d: 0 };
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        const x = b.x0 + (b.x1 - b.x0) * (i + 0.5) / N, y = b.y0 + (b.y1 - b.y0) * (j + 0.5) / N;
        let d = Infinity, inside = false;
        for (const r of rings) for (let k = 0, m = r.length - 1; k < r.length; m = k++) {
          const [x1, y1] = r[m], [x2, y2] = r[k], L = (x2 - x1) ** 2 + (y2 - y1) ** 2, t = L ? Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / L)) : 0;
          d = Math.min(d, Math.hypot(x - x1 - t * (x2 - x1), y - y1 - t * (y2 - y1)));
          if ((y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1) inside = !inside;
        }
        if (inside && d > c.d) c = { x, y, d };
      }
      lockSpots.set(it.outer, c);
    }
    const q = Locks.place([[[c.x, c.y]]], p)[0][0], k = Math.min(c.d * 1.3 || sh.w * 0.02, sh.w * 0.035) / 16, m = document.createElementNS(SVGNS, 'path');
    m.setAttribute('d', 'M-6 -1h12v9h-12zM-4 -1v-3a4 4 0 0 1 8 0v3h-2v-3a2 2 0 0 0 -4 0v3z');
    m.setAttribute('transform', `translate(${q[0]} ${q[1]}) scale(${k})`); m.setAttribute('class', 'lock-mark');
    return m;
  }
  function drawLayout(layout, lookup, partial, keepView) {
    // the view is not on screen (parts screen): remember what to show, draw it when the nest screen opens
    if (screen === 'parts') { shownLayout = layout; shownLookup = lookup; viewFitted = false; return; }
    const scene = $('scene'), defs = $('defs');
    scene.innerHTML = '';
    defs.innerHTML = '<pattern id="keepHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="rgba(220,38,38,.10)"/><line x1="0" y1="0" x2="0" y2="6" stroke="#dc2626" stroke-width="2"/></pattern>';
    shownLayout = layout; shownLookup = lookup;
    const cuts = partial ? null : cutsByLayout.get(layout);
    const used = new Set(), usedM = new Set(); // usedM: types with texts that are placed mirrored
    for (const s of layout.sheets) for (const p of s.placements) { used.add(p.t); if (p.flip && lookup.part(p.t).texts) usedM.add(p.t); }
    const def = (t, mirrored) => {
      const it = lookup.part(t);
      const g = document.createElementNS(SVGNS, 'g');
      g.id = (mirrored ? 'ptm' : 'pt') + t;
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', ringsPath(Joined.rings(it)));
      p.setAttribute('class', 'part-shape');
      p.setAttribute('fill', it.color);
      g.appendChild(p);
      if (it.extras.length) {
        const e = document.createElementNS(SVGNS, 'path');
        e.setAttribute('d', it.extras.map((x) => 'M' + x.pts.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L') + (x.closed ? 'Z' : '')).join(''));
        e.setAttribute('class', 'part-extra');
        g.appendChild(e);
      }
      // texts (information only) turn with the part; on a mirrored copy they are mirrored back so they still read
      for (const tx of it.texts || []) g.appendChild(textNode(tx, mirrored));
      defs.appendChild(g);
    };
    gridOf.delete(layout);
    const { offs, ys, width, height, rest, rowGap, times, countSize } = sheetOffsets(layout, lookup);
    if (rest) for (const fr of rest.frames) for (const p of fr.parts) { if (p.members) for (const m of p.members) used.add(m.t); else used.add(p.t); }
    for (const t of used) def(t, false);
    for (const t of usedM) def(t, true);
    if (rest) drawUnplaced(scene, rest, width, height);
    // also draw the sheets that have not been used yet in a live preview? keep it to used sheets
    layout.sheets.forEach((s, i) => {
      if (times && !times[i]) return;
      const sh = lookup.sheet(s.si);
      const g = document.createElementNS(SVGNS, 'g');
      if (countSize) {
        const n = document.createElementNS(SVGNS, 'text');
        n.setAttribute('x', -0.25 * countSize); n.setAttribute('y', sh.h / 2 + 0.35 * countSize); n.setAttribute('font-size', countSize);
        n.setAttribute('text-anchor', 'end'); n.setAttribute('class', 'sheet-times'); n.textContent = times[i] + '×';
        g.appendChild(n);
      }
      g.setAttribute('transform', `translate(${offs[i]} ${ys ? ys[i] : 0})`);
      const sp = document.createElementNS(SVGNS, 'path');
      sp.setAttribute('d', ringsPath(sh.rings));
      sp.setAttribute('class', 'sheet-shape');
      sp.setAttribute('fill-rule', 'evenodd');
      g.appendChild(sp);
      const lbl = document.createElementNS(SVGNS, 'text');
      lbl.setAttribute('x', 0); lbl.setAttribute('y', -8);
      lbl.setAttribute('class', 'sheet-label');
      const pb = partsBox(s, lookup), own = best || run; // (the placement the layout was nested with, as in utilValue)
      const use = pb ? sheetUse(s, i === layout.sheets.length - 1, lookup, own && own.job ? own.job.cfg.placement : settings.placement) : null;
      const nParts = T('n.parts', { n: s.placements.length });
      const lines = pb ? [T('view.sheetLabel', { i: layout.start ? i + 1 : Series.no(layout, i), parts: T('view.sheetUse', { pct: ((100 * use.parts) / use.sheet).toFixed(1) }) }), nParts + ' · ' + Units.size(pb.w, pb.h)]
        : [T('view.sheetLabel', { i: layout.start ? i + 1 : Series.no(layout, i), parts: layout.start ? Units.size(sh.w, sh.h, { digits: Units.isInch() ? 2 : 0 }) + (s.many ? ' · ' + (s.many === '∞' ? s.many : '× ' + s.many) : '') : nParts })];
      if (layout.start && !pb && sh.name && sh.name !== 'Plain sheet' && !sh.name.includes('×')) lines.unshift(sh.name);
      const oc = offcutFor(layout, own, partial);
      if (oc && oc.sheet === i && oc.area > 0) lines.push(T('view.offcut', { size: Units.size(oc.w, oc.h, { digits: Units.isInch() ? 1 : 0 }) }));
      // (not wider than the sheet: the next sheet's label starts right after it)
      const fs = Math.min(sh.w / 9, sh.w / (0.55 * Math.max(...lines.map((x) => x.length))), Math.max(width, height) * 0.026, rowGap ? rowGap / (1.2 * lines.length + 0.5) : Infinity);
      lbl.setAttribute('font-size', fs);
      lines.forEach((x, k) => {
        const ts = document.createElementNS(SVGNS, 'tspan');
        ts.setAttribute('x', 0); ts.setAttribute('y', -8 - (lines.length - 1 - k) * fs * 1.2);
        if (pb && !k) ts.setAttribute('font-weight', '600');
        ts.textContent = x;
        lbl.appendChild(ts);
      });
      const tip = document.createElementNS(SVGNS, 'title');
      tip.textContent = T('view.sheetBox.title');
      lbl.appendChild(tip);
      g.appendChild(lbl);
      const cs = cuts && cuts.sheets[i];
      if (cs && cs.rem) {
        const ra = document.createElementNS(SVGNS, 'path');
        ra.setAttribute('d', ringsPath(cs.rem.remnant)); ra.setAttribute('class', 'rem-area'); ra.setAttribute('fill-rule', 'evenodd');
        g.appendChild(ra);
        for (const seg of cs.rem.cutSegments) {
          const cl = document.createElementNS(SVGNS, 'path');
          cl.setAttribute('d', 'M' + seg.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L')); cl.setAttribute('class', 'rem-cut');
          g.appendChild(cl);
        }
      }
      if (cs && cs.skel && cs.skel.length) {
        const sk = document.createElementNS(SVGNS, 'path');
        sk.setAttribute('d', cs.skel.map((l) => 'M' + l.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L')).join(''));
        sk.setAttribute('class', 'skel-line');
        g.appendChild(sk);
      }
      for (const tx of sh.texts || []) g.appendChild(textNode(tx, false));
      if (sh.keepouts && sh.keepouts.length) {
        const kp = document.createElementNS(SVGNS, 'path');
        kp.setAttribute('d', ringsPath(sh.keepouts)); kp.setAttribute('class', 'keepout-shape');
        g.appendChild(kp);
      }
      if (sh.ignored && sh.ignored.length) { // stored zones this sheet's mode does not use
        const gp = document.createElementNS(SVGNS, 'path');
        gp.setAttribute('d', ringsPath(sh.ignored)); gp.setAttribute('class', 'keepout-ghost');
        g.appendChild(gp);
      }
      for (const p of s.placements) {
        const u = document.createElementNS(SVGNS, 'use');
        u.setAttribute('href', (p.flip && usedM.has(p.t) ? '#ptm' : '#pt') + p.t);
        u.setAttribute('transform', `translate(${p.x} ${p.y}) rotate(${p.angle})${p.flip ? ' scale(-1 1)' : ''}`);
        if (p.locked) u.setAttribute('class', 'part-locked');
        g.appendChild(u);
      }
      for (const p of s.placements) if (p.locked) g.appendChild(lockMark(p, lookup.part(p.t), sh));
      scene.appendChild(g);
    });
    if (hand) hand.redraw();
    if (keepView) return;
    if (!viewFitted || !run || !run.userView) viewFitted = (layout.start ? fit() : fit(width, height)) !== false;
  }

  function fit(w, h) {
    let ox = 0, oy = 0;
    if (w === undefined) { // the layout on screen (a previous nest may be shown instead of the best)
      const L = shownLayout && shownLookup ? { layout: shownLayout, lookup: shownLookup } : best;
      if (!L) return;
      const o = sheetOffsets(L.layout, L.lookup); w = o.width; h = o.height;
      if (o.box) { ox = o.box.x; oy = o.box.y; }
    }
    const el = $('view');
    if (el.clientWidth < 2 || el.clientHeight < 2) return false; // not on screen: fitted when it is shown
    // a bottom sheet (the sheet editor on a phone) covers the lower part of the drawing: fit into what stays visible
    let inset = 0;
    const sp = SheetEditor.isOpen() ? document.querySelector('.se-panel') : null;
    if (sp && getComputedStyle(sp).position === 'fixed' && sp.getBoundingClientRect().width >= el.clientWidth * 0.9) inset = Math.min(el.clientHeight * 0.7, Math.max(0, el.getBoundingClientRect().bottom - sp.getBoundingClientRect().top));
    const top = statsInset(), eh = Math.max(1, el.clientHeight - inset - top);
    const ar = el.clientWidth / eh;
    const pad = Math.max(w, h) * 0.04;
    let vw = w + 2 * pad, vh = h + 2 * pad + Math.max(w, h) * 0.06;
    if (vw / vh < ar) vw = vh * ar; else vh = vw / ar;
    viewBox = { x: ox + w / 2 - vw / 2, y: oy + h / 2 - vh / 2 - Math.max(w, h) * 0.02 - vh * top / eh, w: vw, h: vh * el.clientHeight / eh };
    applyView();
  }
  function applyView() { $('view').setAttribute('viewBox', `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`); if (viewHook) viewHook(); }

  // pan & zoom
  (function () {
    const el = $('view');
    let drag = null;
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = viewBox.x + ((e.clientX - r.left) / r.width) * viewBox.w;
      const my = viewBox.y + ((e.clientY - r.top) / r.height) * viewBox.h;
      const k = Math.exp(e.deltaY * 0.0015);
      viewBox = { x: mx - (mx - viewBox.x) * k, y: my - (my - viewBox.y) * k, w: viewBox.w * k, h: viewBox.h * k };
      applyView();
      if (run) run.userView = true;
    }, { passive: false });
    // touch: one finger pans, two fingers pinch-zoom (and pan) around their midpoint
    const ptrs = new Map();
    let pinch = null;
    const startPinch = () => {
      const [a, b] = [...ptrs.values()];
      const r = el.getBoundingClientRect();
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      pinch = { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx, my, vb: Object.assign({}, viewBox), r };
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.editorHandled) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      el.setPointerCapture(e.pointerId);
      if (ptrs.size === 2) { drag = null; startPinch(); return; }
      if (ptrs.size > 2) return;
      drag = { x: e.clientX, y: e.clientY, vb: Object.assign({}, viewBox) }; el.classList.add('panning');
    });
    el.addEventListener('pointermove', (e) => {
      if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && ptrs.size >= 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const k = Math.min(50, Math.max(0.02, pinch.d / d)); // new view size = old size * k
        const p = pinch, r = p.r;
        const wx = p.vb.x + ((p.mx - r.left) / r.width) * p.vb.w, wy = p.vb.y + ((p.my - r.top) / r.height) * p.vb.h; // world point under the start midpoint
        const w2 = p.vb.w * k, h2 = p.vb.h * k;
        viewBox = { x: wx - ((mx - r.left) / r.width) * w2, y: wy - ((my - r.top) / r.height) * h2, w: w2, h: h2 };
        applyView();
        if (run) run.userView = true;
        return;
      }
      if (!drag) return;
      const r = el.getBoundingClientRect();
      viewBox.x = drag.vb.x - ((e.clientX - drag.x) / r.width) * viewBox.w;
      viewBox.y = drag.vb.y - ((e.clientY - drag.y) / r.height) * viewBox.h;
      applyView();
      if (run) run.userView = true;
    });
    const end = (e) => {
      ptrs.delete(e.pointerId);
      if (pinch) { pinch = null; drag = null; el.classList.remove('panning'); if (ptrs.size === 1) { const [p] = [...ptrs.values()]; drag = { x: p.x, y: p.y, vb: Object.assign({}, viewBox) }; } return; }
      if (ptrs.size === 0) { drag = null; el.classList.remove('panning'); }
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    // refit when the drawing area changes size (window resize, rotating the phone, a panel opening), unless the user zoomed
    const refit = () => {
      if (SheetEditor.isOpen()) { const e = SheetEditor.current(); if (e) fit(e.w, e.h); return; }
      if ((best || shownLayout) && !(run && run.userView)) {
        const g = shownLayout && gridOf.get(shownLayout); // (another number of rows may suit the new shape)
        if (g && g.xs.length > 1 && !SheetEditor.isOpen() && sheetGrid(Series.fold(shownLayout).layout.sheets.map((s) => { const d = shownLookup.sheet(s.si); return { w: d.w + g.lead, h: d.h }; }), 0.3).rows !== g.rows) drawLayout(shownLayout, shownLookup);
        fit();
      }
    };
    if (window.ResizeObserver) { let raf = 0; new ResizeObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(refit); }).observe(el); }
    else window.addEventListener('resize', refit);
  })();
  // parts moved by hand on a paused or finished layout (js/hand-place.js)
  var hand = window.HandPlace ? HandPlace.create({
    svg: $('view'), T, toast: (m) => toast(m), offsets: (l, k) => sheetOffsets(l, k),
    status: () => ({ best, idle: !run && !!best && !best.layout.series && shownLayout === best.layout && !distWorker && !SheetEditor.isOpen() && screen !== 'parts' }),
    toWorld: (e) => { const r = $('view').getBoundingClientRect(); return { x: viewBox.x + ((e.clientX - r.left) / r.width) * viewBox.w, y: viewBox.y + ((e.clientY - r.top) / r.height) * viewBox.h }; },
    showTo: (bottom) => { if (viewBox.y + viewBox.h < bottom && shownLayout) { const o = sheetOffsets(shownLayout, shownLookup); if (viewBox.w > o.width) fit(o.width, bottom); } },
    apply: applyHand,
    lock: (ids, on, name) => { const s = new Set(ids); relock((p) => (s.has(p.id) ? on : !!p.locked), on ? HL('hist.lock', { name }) : HL('hist.unlock', { name })); },
    lockSheet: (k, on) => relock((p, i) => (i === k ? on : !!p.locked), on ? HL('hist.lockSheet', { sheet: k + 1 }) : HL('hist.unlockSheet', { sheet: k + 1 })),
  }) : null;
  // the layout made by hand is the best one from now on; a search that is resumed starts from it
  function applyHand(layout, i) {
    const before = best, worse = layout.fitness > before.layout.fitness + 1e-9;
    layout.by = undefined;
    if (paused && paused.run) paused.run.compactQueue = null; // (made from the layout before)
    showBest({ layout, lookup: before.lookup, job: before.job, goOn: before.goOn }, true);
    commit(i.queued ? HL('hist.handQueue', { n: i.queued }) : HL('hist.hand', { name: i.name }), null, null, { before, after: best });
    const msg = [i.queued ? T('hand.doneQueue', { n: i.queued }) : T('hand.done', { name: i.name, sheet: i.sheet })];
    if (i.moved) msg.push(T('hand.moved', { n: i.moved }));
    if (i.out) msg.push(T('hand.out', { n: i.out }));
    if (i.left) msg.push(T('hand.left', { n: i.left }));
    if (worse && canResume()) msg.push(T('hand.worse'));
    toast(msg.join(' '));
  }
  $('btnFit').addEventListener('click', () => {
    if (run) run.userView = false;
    if (SheetEditor.isOpen()) { const e = SheetEditor.current(); fit(e.w, e.h); } else fit();
  });

  // ---------- export ----------
  // an export takes the sheets it uses from the material library; owner: the job (or the kept nest) the layout belongs to
  function bookStock(b, owner) {
    if (!b || !owner || !Stock.on()) return '';
    const ids = new Set(b.job.partItems.map((x) => x.id));
    if (!owner.bookKey || !(owner.bookParts || []).some((id) => ids.has(id))) { // other parts in the same job: another nesting
      owner.bookKey = 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    }
    owner.bookParts = [...ids];
    const uses = {}, all = rectSheets.concat(items);
    for (const s of b.layout.sheets) {
      const d = b.job.sheetDefs[s.si], h = d && all.find((x) => x.id === d.holder), id = (h && h.stock) || (d && d.stock);
      if (id) uses[id] = (uses[id] || 0) + Series.times(s);
    }
    const r = Stock.book(owner.bookKey, jobName(activeJob), uses);
    if (!r) return '';
    const names = (l) => l.map((t) => T('stock.item', { n: Math.abs(t.n), name: stockLabel(Stock.get(t.id)), left: t.left })).join(', ');
    const out = r.took.filter((t) => t.n > 0), back = r.took.filter((t) => t.n < 0), short = r.took.some((t) => t.short > 0);
    return [out.length ? T('stock.took', { list: names(out) }) : '', back.length ? T('stock.returned', { list: names(back) }) : '', r.again ? T('stock.again') : '', short ? T('stock.short') : ''].filter(Boolean).join(' ');
  }
  function bookExport(b, owner) {
    const msg = bookStock(b, owner);
    if (msg) { renderSheets(); toast(msg); }
  }
  function download(name, text, type) {
    exportedOnce = true; updateSteps();
    saveFile(name, text, type);
  }
  function saveFile(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  // export options: keepout outlines (layer KEEPOUT) and cut lines (layers CUT-REMNANT / CUT-SKELETON) are opt-in/opt-out in the Cut lines block
  function exportOpts(target) {
    return { gap: GAP, keepouts: !!settings.exportKeepouts, overlays: settings.exportCuts && window.Cuts ? Cuts.overlays(ensureCuts(target)) : [], units: settings.exportInches ? 'in' : 'mm', texts: settings.exportTexts !== false, labels: settings.exportLabels !== false, locked: settings.exportLocked !== false };
  }
  // every different sheet once: {layout, overlays} (js/series.js)
  function folded(b, overlays) {
    const F = Series.fold(b.layout), at = new Map(F.first.map((i, k) => [i, k]));
    return { layout: F.layout, overlays: overlays.filter((o) => at.has(o.sheetIndex)).map((o) => Object.assign({}, o, { sheetIndex: at.get(o.sheetIndex) })) };
  }
  function drawingOf(b, kind) {
    const o = exportOpts(b), F = folded(b, o.overlays);
    return Exporter[kind === 'dxf' ? 'toDXF' : 'toSVG'](F.layout, b.lookup, Object.assign(o, { overlays: F.overlays, counts: true }));
  }
  function productionList(b, owner, file) {
    const D = { digits: Units.isInch() ? 2 : 1 };
    return Series.listHTML(b.layout, b.lookup, { T, lang: I18n.lang, title: T('list.title') + ': ' + (owner && owner.label ? owner.label : jobName(activeJob)), date: new Date().toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), file,
      size: (w, h) => Units.size(w, h, D), rings: (p) => Joined.rings(p),
      material: (s) => { const e = s.stock && Stock.get(s.stock), h = !e && rectSheets.concat(items).find((x) => x.id === s.holder); return e ? matLabel(e) : (h && h.mat) || (s.name && s.name !== 'Plain sheet' && !/^[\d.,]+ ?×/.test(s.name) ? s.name : ''); } });
  }
  // a drawing, and with it the list of how often to make every sheet
  function exportDrawing(b, kind, name, owner) {
    download(name + '.' + kind, drawingOf(b, kind), kind === 'dxf' ? 'application/dxf' : 'image/svg+xml');
    if (settings.exportList !== false) saveFile(name + '-' + T('list.file') + '.html', productionList(b, owner, name + '.' + kind), 'text/html');
    bookExport(b, owner);
  }
  $('btnSVG').addEventListener('click', () => { if (best) exportDrawing(best, 'svg', 'nested', activeJob); });
  $('btnDXF').addEventListener('click', () => { if (best) exportDrawing(best, 'dxf', 'nested', activeJob); });
  $('btnList').addEventListener('click', () => {
    if (!best) return;
    const html = productionList(best, activeJob, ''), url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    if (!window.open(url, '_blank')) saveFile('nested-' + T('list.file') + '.html', html, 'text/html');
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  });

  // ---------- report (HTML, opens in a new tab; print it to get a PDF) ----------
  function reportHTML(b, label) {
    const files = [...new Set(b.job.partItems.map((it) => it.file).filter(Boolean))];
    const title = files.length ? 'Nesting report: ' + files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '') : 'Nesting report';
    const c = b.job.cfg;
    const settingsSummary = {
      'Part spacing': Units.fmtU(c.spacing, { digits: Units.isInch() ? 3 : 2 }), 'Sheet edge margin': Units.fmtU(c.margin, { digits: Units.isInch() ? 3 : 2 }), 'Rotations': c.freeRotation ? 'any angle' : String(c.rotations),
      'Placement': { auto: 'Gravity along the long side', gravity: 'Gravity left', 'gravity-y': 'Gravity top', box: 'Smallest box' }[c.placement] || c.placement,
      'True-shape nesting': c.trueShape ? 'yes' : 'no (bounding boxes)', 'Parts inside holes': c.partInPart ? 'yes' : 'no',
      'Largest parts first': c.largestFirst ? 'yes' : 'no', 'Curve tolerance': Units.fmtU(c.tolerance, { digits: Units.isInch() ? 4 : 3 }),
    };
    if (label) settingsSummary['Result'] = label;
    const F = folded(b, window.Cuts ? Cuts.overlays(ensureCuts(b)) : []), overlays = F.overlays;
    // name the parts that were not placed (instance id = index in job.instances)
    const layout = Object.assign({}, F.layout, { unplacedItems: (b.layout.unplaced || []).map((id) => ({ id, t: (b.lookup.instance(id) || { t: null }).t })) });
    let cutter = null;
    try { cutter = Object.assign({ title: T('cut.title') }, cutterText(b.job.partItems, c.spacing)); } catch (e) { console.error(e); }
    return Report.toHTML(layout, b.lookup, { title, units: Units.get(), settings: settingsSummary, overlays, cutter });
  }
  function openReport(b, label) {
    if (!window.Report) { toast(T('toast.noReport')); return; }
    let html;
    try { html = reportHTML(b, label); } catch (e) { console.error(e); toast(T('toast.reportFail', { msg: e.message })); return; }
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const w = window.open(url, '_blank');
    exportedOnce = true; updateSteps();
    if (!w) { download('nesting-report.html', html, 'text/html'); toast(T('toast.reportBlocked')); }
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }
  $('btnReport').addEventListener('click', () => { if (best) openReport(best, ''); });
  $('btnSaveRemnant').addEventListener('click', saveRemnant);

  // ---------- previous nests / nest leftovers ----------
  const prevLabel = (n) => T('prev.nest', { n: n.id });
  function renderPrev() {
    const list = $('prevList');
    list.innerHTML = '';
    $('prevSection').hidden = !prevNests.length;
    $('prevCount').textContent = prevNests.length ? `(${prevNests.length})` : '';
    for (const n of prevNests) {
      const row = document.createElement('div');
      row.className = 'prev';
      const info = document.createElement('div');
      info.className = 'prev-info';
      info.innerHTML = `<b>${esc(prevLabel(n))}</b> <small>${esc(n.time)}</small><div><small>${esc(summary(n.layout, n))}</small></div>`;
      const btns = document.createElement('div');
      btns.className = 'row';
      const mk = (text, title, fn) => { const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = text; b.title = title; b.addEventListener('click', fn); btns.appendChild(b); return b; };
      mk(T('prev.view'), T('prev.view.title'), () => { ensureCuts(n); drawLayout(n.layout, n.lookup, false); setStatus(() => T('status.viewing', { label: prevLabel(n), s: summary(n.layout, n) })); });
      mk('SVG', T('prev.svg.title'), () => exportDrawing(n, 'svg', `nested-${n.id}`, n));
      mk('DXF', T('prev.dxf.title'), () => exportDrawing(n, 'dxf', `nested-${n.id}`, n));
      mk(T('btn.report'), T('prev.report.title'), () => openReport({ layout: n.layout, lookup: n.lookup, job: n.job }, prevLabel(n)));
      const del = document.createElement('button'); del.className = 'icon'; del.textContent = '×'; del.title = T('prev.delete');
      del.addEventListener('click', () => { prevNests.splice(prevNests.indexOf(n), 1); renderPrev(); commit(HL('hist.prevDelete', { label: prevLabel(n) })); });
      btns.appendChild(del);
      row.append(info, btns);
      list.appendChild(row);
    }
  }

  // keep the current result, then set every quantity to what was left over
  function nestLeftovers() {
    if (run || !best || !(best.layout.unplaced || []).length) return;
    cancelDistribute();
    const b = best;
    prevNests.push({ id: ++prevSeq, label: `Nest ${prevSeq}`, time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), layout: b.layout, lookup: b.lookup, job: b.job, bookKey: activeJob.bookKey, bookParts: activeJob.bookParts });
    activeJob.bookKey = null; // (what is nested next takes sheets of its own)
    const left = new Array(b.job.partItems.length).fill(0);
    for (const id of b.layout.unplaced) left[b.lookup.instance(id).t]++; // instance id = index in job.instances
    const inJob = new Set(b.job.partItems);
    b.job.partItems.forEach((it, t) => { it.qty = left[t]; });
    for (const it of items) if (!it.isSheet && !inJob.has(it)) it.qty = 0;
    for (const it of items) it.baseQty = it.qty;
    for (const g of groups.values()) g.mult = 1;
    best = null;
    paused = null; // the quantities changed: a paused search cannot continue
    $('scene').innerHTML = '';
    $('btnList').disabled = $('btnSVG').disabled = $('btnDXF').disabled = $('btnReport').disabled = true;
    $('stats').hidden = true;
    shownLayout = null;
    updatePlaced();
    updateCutInfo();
    renderPrev();
    renderLists();
    commit(HL('hist.leftovers'), null, b); // undo puts the quantities, the Previous-nests entry and the result back
    const n = items.reduce((s, it) => s + (it.isSheet ? 0 : it.qty), 0);
    const pn = prevNests[prevNests.length - 1];
    setStatus(() => T('status.leftSaved', { label: prevLabel(pn), n }));
    toast(T('toast.leftKept', { n }));
  }

  // ---------- guided steps ----------
  // updateSteps() works everything out from the current state: which steps are done, which one is next,
  // what each hint says, and which buttons can be used. Call it after anything that changes the state.
  function stepState() {
    const parts = items.filter(inNest);
    const pieces = parts.reduce((s, x) => s + x.qty, 0);
    const sheetN = rectSheets.filter((r) => r.qty > 0 && r.w > 0 && r.h > 0).length + items.filter((x) => x.isSheet && x.qty > 0).length;
    const badSrc = new Set();
    // a file blocks step 1 while it has an error, or a warning that has a fix (so "Fix all" can clear it).
    // Warnings with no fix (text that was skipped, ...) are shown on the ⚠ chip but never block.
    const blocks = (s) => (s.issues || []).some((i) => i.severity === 'error' || (i.severity === 'warning' && i.fix));
    for (const it of parts) { const s = it.srcId && sources.get(it.srcId); if (s && blocks(s)) badSrc.add(it.srcId); }
    const nofit = sheetN ? parts.filter((x) => x.fitWhy) : [];
    const S = {};
    // 1. Parts
    if (!parts.length) S[1] = { done: false, hint: T('s1.empty'), next: T('s1.empty') };
    else if (badSrc.size) { const m = T('s1.badFiles', { n: badSrc.size }); S[1] = { done: false, hint: m, next: m, bad: true }; }
    else if (nofit.length) { const m = T('s1.nofit', { n: nofit.length }); S[1] = { done: false, hint: m, next: m, bad: true }; }
    else S[1] = { done: true, hint: T('s1.done', { types: T('n.partTypes', { n: parts.length }), pieces: T('n.pieces', { n: pieces }) }) };
    // 2. Sheets
    S[2] = sheetN ? { done: true, hint: T('s2.done', { sheets: T('n.sheets', { n: sheetN }) }) }
      : { done: false, hint: T('s2.hint'), next: T('s2.next') };
    // 3. Clearances
    const sp = +settings.spacing || 0, mg = +settings.margin || 0;
    const clearDone = clearancesOk || (sp > 0 && mg > 0);
    S[3] = { done: clearDone, spZero: sp === 0,
      hint: sp === 0 ? T('s3.zero') : T('s3.hint', { sp: Units.fmtU(sp, { digits: Units.isInch() ? 3 : 1 }), mg: Units.fmtU(mg, { digits: Units.isInch() ? 3 : 1 }) }),
      next: T('s3.next'), warn: sp === 0 };
    // 4. Optional
    S[4] = { done: true, optional: true, hint: T('s4.hint') };
    // 5. Nest
    let why = '';
    if (!parts.length) why = T('s5.why.parts'); else if (!sheetN) why = T('s5.why.sheet');
    // parts the best layout left out: the job isn't finished until they are dealt with (or the
    // user exported anyway, accepting it)
    const left = best && best.layout.unplaced ? best.layout.unplaced.length : 0;
    const leftMsg = left ? T('s5.left', { n: left }) : '';
    // a paused search: Resume while nothing that affects the job changed, otherwise Start (a new search)
    const pz = !run && (paused || canGoOn()) ? (canResume() ? 'resume' : 'changed') : null;
    const pzMsg = T('s5.paused', { left: left ? T('s5.paused.left', { n: left }) : '' });
    S[5] = { done: !!best && (!left || exportedOnce) && pz !== 'changed', why,
      hint: run ? T('s5.running') : why ? why
        : pz === 'changed' ? T('s5.changed')
        : pz === 'resume' ? pzMsg
        : left ? leftMsg
        : nofit.length ? T('s5.readyWarn', { n: nofit.length })
        : best ? T('s5.ready') : T('s5.press'),
      warn: (!why && !run && pz !== 'resume' && (nofit.length > 0 || left > 0)) || !!why || pz === 'changed',
      next: run ? T('s5.next.running') : why || (pz === 'changed' ? T('s5.next.changed') : pz === 'resume' ? T('s5.next.resume') : leftMsg || T('s5.next.start')) };
    // 6. Export
    S[6] = { done: exportedOnce, off: !best,
      hint: !best ? T('s6.nest') : exportedOnce ? T('s6.exported') : T('s6.hint'),
      next: T('s6.next') };
    let cur = 0;
    if (run) cur = 5; else for (const n of [1, 2, 3, 5, 6]) if (!S[n].done) { cur = n; break; }
    return { S, cur, parts, why, sheetN, nofit };
  }

  // ---------- top steps bar, screens, Easy / Advanced ----------
  // Screens: 'parts' (step 1), 'nest' (steps 2 sheets and 3 nest), 'export' (step 4). The bar shows for each step
  // whether it is done, which one is next, and a short count; clicking a step opens its screen.
  let screen = 'parts';
  let psOpen = !matchMedia('(max-width: 760px)').matches;
  function foldSheets() { $('psSlot').hidden = !psOpen; $('psFold').setAttribute('aria-expanded', psOpen); $('partSheets').classList.toggle('folded', !psOpen); }
  $('psFold').addEventListener('click', () => { psOpen = !psOpen; foldSheets(); });
  foldSheets();
  function setScreen(s, focusId) {
    const was = screen;
    screen = s;
    document.body.dataset.screen = s;
    if (s !== 'parts' && was === 'parts') { // the view had no size while hidden: fit what is shown
      requestAnimationFrame(() => { if (!SheetEditor.isOpen() && shownLayout && shownLookup) drawLayout(shownLayout, shownLookup, false); });
    }
    if (s === 'export') renderCompare();
    updateSteps();
    if (focusId) { const el = $(focusId); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
  }
  let uiMode = 'easy';
  const modeBtns = [...document.querySelectorAll('#modeToggle [data-mode]')];
  function setMode(m) {
    uiMode = m === 'advanced' ? 'advanced' : 'easy';
   
    document.body.classList.toggle('easy', uiMode === 'easy');
    for (const b of modeBtns) { const on = b.dataset.mode === uiMode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
  }
  for (const b of modeBtns) b.addEventListener('click', () => setMode(b.dataset.mode));
  setMode(uiMode);

  // ---------- settings menu (the gear in the top bar): language, units, mode, undo/redo, help, bug report ----------
  (function () {
    const gear = $('btnSettings'), menu = $('settingsMenu');
    if (!gear || !menu) return;
    const open = () => {
      menu.hidden = false; gear.setAttribute('aria-expanded', 'true'); document.body.classList.add('sm-open');
      const first = menu.querySelector('.lang-toggle button.on') || menu.querySelector('button:not(:disabled)');
      if (first) first.focus();
    };
    const close = (back) => {
      if (menu.hidden) return;
      menu.hidden = true; gear.setAttribute('aria-expanded', 'false'); document.body.classList.remove('sm-open');
      if (back) gear.focus();
    };
    gear.addEventListener('click', () => (menu.hidden ? open() : close(true)));
    $('smClose').addEventListener('click', () => close(true));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); close(true); } }, true);
    document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !gear.contains(e.target)) close(false); }, true);
    // tab leaves the menu at its ends: back to the gear
    menu.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = [...menu.querySelectorAll('button:not(:disabled)')].filter((b) => b.offsetParent);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    $('btnTour').addEventListener('click', () => close(false));
    window.SettingsMenu = { open, close, get isOpen() { return !menu.hidden; } };
  })();

  // ---------- search over the advanced settings: hides the settings whose label does not match ----------
  (function () {
    const sec = $('step4'); const inp = $('advSearch');
    if (!sec || !inp) return;
    const none = $('advNone');
    const items = [...sec.querySelectorAll('.grid > label')];
    const apply = () => {
      const q = inp.value.trim().toLowerCase();
      let shown = 0;
      for (const l of items) { const hit = !q || (l.textContent + ' ' + (l.title || '')).toLowerCase().includes(q); l.hidden = !hit; if (hit) shown++; }
      for (const h of sec.querySelectorAll('.grid')) { h.hidden = !!q && ![...h.children].some((c) => !c.hidden); const sub = h.previousElementSibling; if (sub && sub.classList.contains('sub-h')) sub.hidden = h.hidden; }
      none.hidden = !q || shown > 0;
    };
    inp.addEventListener('input', apply);
    if (window.I18n) I18n.onChange(apply);
  })();

  // which cutter fits the parts of the open job (js/cutter-check.js); with more jobs their sizes are listed below it
  const cutterOf = (list) => CutterCheck.analyze(list.filter((x) => !x.isSheet && x.qty > 0).map((part) => ({ part, qty: part.qty })));
  const cutterText = (list, spacing) => CutterCheck.describe(cutterOf(list), T, (v) => Units.fmtU(v, { digits: Units.isInch() ? 3 : 2 }), spacing, Units.isInch());
  let cutterTimer = 0;
  function drawCutter() {
    if (cutterTimer) return;
    cutterTimer = setTimeout(() => {
      cutterTimer = 0;
      const box = $('cutterBox'), any = items.some((x) => !x.isSheet && x.qty > 0);
      box.hidden = !any;
      if (!any) return;
      let d;
      try { d = cutterText(items, +settings.spacing || 0); } catch (e) { console.error(e); box.hidden = true; return; }
      box.firstElementChild.replaceChildren(mk('b', { textContent: T('cut.title') }), ' ' + d.head);
      const body = box.lastElementChild;
      body.replaceChildren(...d.notes.map((t) => mk('p', { textContent: t })));
      if (jobs.length > 1) {
        const dl = mk('dl');
        for (const j of jobs) {
          const l = j === activeJob ? items : j.live && j.live.items;
          if (!l || !l.some((x) => !x.isSheet && x.qty > 0)) continue;
          const m = cutterOf(l).max;
          dl.append(mk('dt', { textContent: jobName(j) }), mk('dd', { textContent: m == null ? T('cut.any') : Units.fmtU(m, { digits: Units.isInch() ? 3 : 2 }) }));
        }
        body.append(mk('div', { className: 'cut-row' }, mk('b', { textContent: T('cut.jobs') + ': ' + T('cut.c.cutter').toLowerCase() }), dl));
      }
      for (const r of d.rows) {
        const dl = mk('dl');
        if (r.drill) dl.append(mk('dt', { textContent: r.cells[1] }));
        else for (let i = 1; i < r.cells.length; i++) dl.append(mk('dt', { textContent: d.columns[i] }), mk('dd', {}, r.cells[i], r.at[i] ? mk('small', { textContent: r.at[i] }) : null));
        body.append(mk('div', { className: 'cut-row' }, mk('b', { textContent: r.cells[0] }), dl));
      }
    }, 120);
  }

  function updateSteps() {
    if (restartRun) drawRestart(); // undo / redo can take a change back
    const { S, cur, why, sheetN, parts, nofit } = stepState();
    const pieces = parts.reduce((s, x) => s + x.qty, 0);
    const probs = [...sources.values()].reduce((n, s) => n + srcProblems(s), 0);
    const left = best && best.layout.unplaced ? best.layout.unplaced.length : 0;
    // step of the old guide -> step of the bar
    const navCur = !cur ? 0 : cur === 1 ? 1 : cur <= 3 ? 2 : cur === 5 ? 3 : 4;
    const nav = {
      1: { done: S[1].done, bad: !!S[1].bad, badge: probs ? [T('nav.check', { n: probs }), 'warn'] : nofit.length ? [T('nav.nofit', { n: nofit.length }), 'bad'] : pieces ? [String(pieces), ''] : null, title: S[1].hint },
      2: { done: S[2].done && S[3].done, badge: sheetN ? [String(sheetN), ''] : null, title: S[2].hint + ' ' + S[3].hint },
      3: { done: S[5].done, badge: run ? ['●', ''] : paused ? ['❚❚', ''] : left ? [T('nav.left', { n: left }), 'bad'] : null, title: S[5].hint },
      4: { done: S[6].done, badge: null, title: S[6].hint },
    };
    const onScreen = screen === 'parts' ? 1 : screen === 'export' ? 4 : 3;
    for (let n = 1; n <= 4; n++) {
      const b = $('sn' + n), s = nav[n];
      b.classList.toggle('done', !!s.done && navCur !== n);
      b.classList.toggle('current', navCur === n);
      b.classList.toggle('on', onScreen === n || (n === 2 && onScreen === 1 && navCur === 2));
      b.classList.toggle('bad', !!s.bad && navCur === n);
      b.querySelector('.sn-num').textContent = s.done && navCur !== n ? '✓' : String(n);
      const bd = $('snb' + n);
      bd.textContent = s.badge ? s.badge[0] : '';
      bd.className = 'sn-badge' + (s.badge && s.badge[1] ? ' ' + s.badge[1] : '');
      b.title = s.title || '';
      if (onScreen === n) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
    }
    for (const [i, l] of [...document.querySelectorAll('#stepsNav .sn-line')].entries()) l.classList.toggle('done', !!nav[i + 1].done);
    // the footer of the parts screen says what is next
    const fm = $('partsFoot');
    fm.innerHTML = '';
    if (!parts.length) fm.textContent = T('s1.empty');
    else {
      const ready = parts.length - nofit.length;
      fm.appendChild(mk('b', { textContent: T('foot.ready', { a: T('n.partTypes', { n: ready }), b: parts.length }) }));
      if (S[1].bad) fm.append(' ', mk('span', { className: 'bad', textContent: S[1].hint }));
    }
    $('btnToNest').disabled = !parts.length;
    // nest screen
    const anyKo = rectSheets.some((r) => koModeOf(r) !== 'none') || items.some((x) => x.isSheet && koModeOf(x) !== 'none');
    $('koGapLabel').hidden = !anyKo; $('koGapNote').hidden = !anyKo; $('diagZone').hidden = !anyKo;
    $('spacingWarn').hidden = !S[3].spZero;
    drawCutter();
    setRunUI();
    for (const id of ['btnStart', 'btnStart2']) {
      const b = $(id);
      b.disabled = !!why;
      b.title = why || (canResume() ? T('btn.start.title.resume') : paused ? T('btn.start.title.changed') : T('btn.start.title'));
    }
    $('exportLockedL').hidden = !best || !(best.job.total > best.job.free);
    $('btnList').disabled = !best;
    for (const id of ['btnSVG', 'btnDXF', 'btnReport', 'btnSVG2', 'btnDXF2', 'btnReport2']) {
      const b = $(id);
      b.disabled = !best;
      if (!best) b.title = T('export.nothing');
      else if (id.startsWith('btnSVG')) b.title = T('export.svg.title');
      else if (id.startsWith('btnDXF')) b.title = T('export.dxf.title');
    }
    // the nest view before the first start shows the sheets and the parts around them (prepare); this says what is still missing
    const showReady = !!why && !!parts.length && !best && !run && !(paused && paused.run) && !SheetEditor.isOpen();
    $('ready').hidden = !showReady;
    if (showReady) {
      $('readyWhy').textContent = why;
    }
    prepareSoon();
    if (statusFn === dropStatus) setStatus(dropStatus);
    updateNestCard(sheetN);
    if (typeof renderRuns === 'function') renderRuns();
    if (typeof renderJobs === 'function') renderJobs();
  }
  function dropStatus() { return !items.length ? T('status.drop') : prep && prep.w ? T(prep.done ? 'status.prepDone' : 'status.prep') : T('status.ready'); }

  function updateNestCard() {
    const sum = $('nestSummary'), live = $('nestLive'), rev = $('reviewHint');
    $('nestProg').hidden = !run;
    const ex = $('btnToExport'); // always there; while nesting it pauses first
    ex.disabled = !best; ex.title = T(!best ? 'export.nothing' : run ? 'nest.toExport.run' : 'nest.toExport');
    if (best) {
      const total = best.job.total, left = (best.layout.unplaced || []).length;
      sum.textContent = T('nest.sum', { placed: total - left, total, sheets: T('n.sheets', { n: Series.count(best.layout) }), util: utilisation(best.layout, best.lookup, best.job.cfg.placement) });
    } else sum.textContent = run ? T('nest.searching') : '';
    const rem = remnant();
    $('nestRemnant').textContent = rem ? T('nest.remnant', { pct: rem.full }) + (rem.offcut ? ' · ' + T('nest.remnant.offcut', { offcut: remnantText(rem.offcut) }) : '') : '';
    const pr = run || (paused && paused.run); // a paused search keeps its counters
    live.textContent = pr ? T('nest.live', { p: run ? '' : T('nest.live.paused'), g: pr.ga.generation + 1, e: pr.evaluated, time: fmtTime((run ? performance.now() - pr.t0 : pr.elapsed) / 1000) }) : '';
    const st = stepState();
    if (run) rev.textContent = T('nest.review.run');
    else if (best || paused) {
      const left = best ? (best.layout.unplaced || []).length : 0;
      const can = canResume();
      rev.textContent = (left ? T('nest.review.left', { n: left }) + ' ' : '')
        + (can ? T('nest.review.resume')
          : paused ? T('nest.review.changed')
          : T('nest.review.done'));
    } else rev.textContent = st.why || T('s5.press');
  }

  function goStep(n) {
    if (n === 1) setScreen('parts');
    else if (n === 2) { setScreen('parts'); if (!psOpen) { psOpen = true; foldSheets(); } $('partSheets').scrollIntoView({ block: 'nearest' }); }
    else if (n === 3) setScreen('nest');
    else setScreen('export');
  }
  for (let n = 1; n <= 4; n++) $('sn' + n).addEventListener('click', () => goStep(n));
  $('btnToNest').addEventListener('click', () => goStep(3));
  $('btnToExport').addEventListener('click', () => { if (run) { holdBatch(); pause(); } goStep(4); });
  $('btnEmptyParts').addEventListener('click', () => goStep(1));
  $('railEdit').addEventListener('click', () => goStep(1));
  $('railSheetsEdit').addEventListener('click', () => goStep(2));
  $('btnReadySheets').addEventListener('click', () => goStep(2));
  $('btnClearOk').addEventListener('click', () => { clearancesOk = true; updateSteps(); });
  // ---------- runs: the same parts nested with different setups, to compare ----------
  // Each run keeps its own nesting settings, best result, paused search and graph. Only the active run lives in
  // the usual globals (settings, best, paused, chartRun, exportedOnce); switching runs swaps them. One run searches
  // at a time (switching pauses it, it can be resumed later), so every run gets all the threads.
  const RUN_FIELDS = ['spacing', 'margin', 'keepoutGap', 'offcutMin', 'rotations', 'freeRotation', 'allowMirror', 'placement', 'trueShape', 'partInPart', 'snug', 'sets', 'fillHoles', 'preRotate', 'seedDrawn', 'patterns', 'sparrow',
    'allRotations', 'largestFirst', 'edgeAlign', 'edgeMatch', 'fillAngles', 'tolerance', 'population', 'mutation', 'sepHoles', 'sepSmartSwap', 'sepFine', 'sepSets', 'sepGoal', 'geometrySeed', 'globalRepair', 'progressive', 'clipper2', 'shareNfp', 'persistentRepair', 'sheetFill'].concat(CUT_FIELDS);
  const GOALS = [
    { k: 'fewest', set: { placement: 'auto', cutMode: 'off', allRotations: false, edgeMatch: false, largestFirst: false } },
    { k: 'long', set: { placement: 'auto', cutMode: 'straight', allRotations: false, edgeMatch: false, largestFirst: false } },
    { k: 'square', set: { placement: 'box', cutMode: 'off', allRotations: false, edgeMatch: false, largestFirst: false } },
    { k: 'tight', set: { placement: 'auto', snug: true, allRotations: true, edgeMatch: true, largestFirst: false } },
    { k: 'fast', set: { placement: 'auto', largestFirst: true, allRotations: false, edgeMatch: false } },
  ];
  const goalOf = (cfg) => { const g = GOALS.find((x) => Object.keys(x.set).every((k) => cfg[k] === x.set[k])); return g ? g.k : null; };
  const pickRun = () => { const o = {}; for (const k of RUN_FIELDS) o[k] = jclone(settings[k]); return o; };
  const runLetter = (i) => String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');
  let runSeq = 0;
  var runs = [{ id: ++runSeq, letter: 'A', cfg: null, best: null, paused: null, chart: null, exported: false }];
  var activeRun = runs[0]; // var: renderRuns may be reached before this line runs (it checks runs first)
  const runName = (r) => { const g = goalOf(r === activeRun ? settings : r.cfg || settings); return r.letter + (g ? ' · ' + T('goal.' + g) : ' · ' + T('goal.custom')); };
  function saveActive() {
    const r = activeRun;
    r.cfg = pickRun(); r.best = best; r.paused = paused; r.chart = chartRun; r.exported = exportedOnce;
  }
  function loadRun(r) {
    if (r.cfg) {
      Object.assign(settings, jclone(r.cfg));
      for (const f of RUN_FIELDS) showField(f);
    }
    paused = r.paused; chartRun = r.chart; exportedOnce = r.exported;
    if (r.best) showBest(r.best);
    else { best = null; showBest(null); }
    const pr = paused && paused.run;
    $('stats').hidden = !best && !pr;
    if (pr) { $('stGen').textContent = pr.ga.generation + 1; $('stEval').textContent = pr.evaluated; $('stTime').textContent = fmtTime((pr.elapsed || 0) / 1000); }
    $('empty').hidden = items.length > 0 || !!best || SheetEditor.isOpen();
    if (!best && !pr) setStatus(() => T('status.ready'));
    drawChart();
    recomputeCuts();
    setRunUI();
    renderLists(true);
    scheduleCheck();
  }
  function switchRun(r) {
    if (r === activeRun) return;
    if (run) pause();
    cancelDistribute();
    saveActive();
    activeRun = r;
    loadRun(r);
    updateSteps();
    renderCompare();
  }
  function addRun() {
    if (run) pause();
    saveActive();
    const r = { id: ++runSeq, letter: runLetter(runs.length), cfg: pickRun(), best: null, paused: null, chart: null, exported: false };
    runs.push(r);
    activeRun = r;
    loadRun(r);
    if (screen !== 'nest') setScreen('nest');
    updateSteps();
    toast(T('toast.runAdded', { name: r.letter }));
  }
  function removeRun(r) {
    if (runs.length < 2) return;
    if (r === activeRun) {
      if (r.best && !window.confirm(T('confirm.removeRun', { name: r.letter }))) return;
      abortRun(); setRunUI();
      const i = runs.indexOf(r);
      runs.splice(i, 1);
      activeRun = runs[Math.max(0, i - 1)];
      loadRun(activeRun);
    } else runs.splice(runs.indexOf(r), 1);
    updateSteps();
    renderCompare();
  }

  // ---------- jobs: named projects, each with its own parts, sheets, settings and results ----------
  // Exactly one job is open and lives in the usual globals (items, groups, sources, rectSheets, settings, runs, best, paused).
  // The others wait in job.live (the same objects, untouched) and job.snap (their frozen copy, for undo).
  // The bar with the jobs and "+ New job" shows as soon as there are parts; nesting several jobs only with more than one.
  let jobSeq = 1;
  var jobs = [{ id: 1, n: 1, name: '', live: null, snap: null, runs, activeRun }]; // var: lists are drawn before this line runs
  var activeJob = jobs[0];
  const jobBin = new Map([[1, jobs[0]]]); // every job made in this visit: undo of a removal brings its results back
  const jobName = (j) => j.name || T('jobs.job', { n: j.n });
  const freshRuns = () => [{ id: ++runSeq, letter: 'A', cfg: null, best: null, paused: null, chart: null, exported: false }];
  const makeJob = (id, n, name, live) => { const j = { id, n, name: name || '', live, snap: snapOf(live), runs: freshRuns(), activeRun: null }; j.activeRun = j.runs[0]; jobBin.set(id, j); return j; };
  const liveOf = (snap) => { const c = snapOf(snap); c.settings.units = settings.units; return c; };

  function storeJob() {
    if (run) pause();
    cancelDistribute(); closeEditor();
    saveActive();
    const j = activeJob;
    j.live = liveState(); j.runs = runs; j.activeRun = activeRun;
    const sn = snapOf(j.live);
    if (!j.snap || !sameSnap(j.snap, sn)) j.snap = sn;
  }
  function loadJob(j) {
    activeJob = j;
    const l = j.live;
    items = l.items; rectSheets = l.rect; locks = l.locks || [];
    groups.clear(); for (const g of l.groups) groups.set(g.id, g);
    sources.clear(); for (const [id, x] of l.sources) sources.set(id, x);
    prevNests.length = 0; prevNests.push(...l.prev);
    const units = settings.units, workers = settings.workers;
    Object.assign(settings, l.settings, { units, workers });
    j.live = null; j.runs = j.runs || freshRuns();
    runs = j.runs; activeRun = j.activeRun || runs[0];
    selected.clear(); hideRestart();
    for (const f of fields) if (f !== 'units') showField(f);
    best = null; paused = null; $('scene').innerHTML = ''; shownLayout = null;
    renderPrev();
    loadRun(activeRun);
    updateSteps(); renderCompare();
  }
  function openJob(j) {
    if (!j || j === activeJob) return;
    if (batch && batch.on && batch.queue[0] !== j.id) holdBatch();
    storeJob();
    loadJob(j);
    updateUndoButtons();
  }
  // a new job takes over the settings and the plain sheet sizes of the open one (not its remnants: those exist once)
  function blankJob() {
    const l = { items: [], groups: [], sources: [], settings: Object.assign({}, settings), prev: [],
      rect: jclone(rectSheets.filter((r) => !r.shape)).map((r, i) => Object.assign(r, { id: 'r' + Date.now() + '-' + i })) };
    const n = Math.max(...jobs.map((j) => j.n)) + 1;
    return makeJob(++jobSeq, n, '', l);
  }
  function newJob() {
    const j = blankJob();
    jobs.push(j);
    openJob(j);
    setScreen('parts');
    commit(HL('hist.jobNew'));
    toast(T('toast.jobNew', { name: jobName(j) }));
    return j;
  }
  function renameJob(j, name) {
    j.name = String(name || '').trim().slice(0, 60);
    updateSteps(); renderSheets(); renderFiles();
    commit(HL('hist.jobName'));
  }
  function removeJob(j) {
    if (jobs.length < 2) return;
    if (batch && batch.on) holdBatch();
    const name = jobName(j), i = jobs.indexOf(j);
    if (j === activeJob) openJob(jobs[i ? i - 1 : 1]);
    jobs.splice(i, 1);
    if (batch) { batch.queue = batch.queue.filter((id) => id !== j.id); if (!batch.queue.length) batch = null; }
    renderLists(true); updateSteps();
    commit(HL('hist.jobRemove', { name }));
    toast(T('toast.jobRemoved', { name }));
  }
  // parts of the open job go to another one (null: a new one). A whole file takes its drawing along; a part of a file
  // leaves the geometry check, because its drawing no longer matches one list of parts.
  function moveItems(list, to, quiet) {
    if (!list.length || to === activeJob) return null;
    if (run) { holdBatch(); pause(); }
    if (!to) { to = blankJob(); jobs.push(to); }
    const ids = new Set(list.map((x) => x.id));
    if (editingHolder && ids.has(editingHolder.id)) closeEditor();
    const rest = items.filter((x) => !ids.has(x.id));
    for (const src of new Set(list.map((x) => x.srcId).filter(Boolean))) {
      const s = sources.get(src);
      if (s && !rest.some((x) => x.srcId === src)) to.live.sources.push([src, s]);
      else for (const x of items) if (x.srcId === src) delete x.srcId;
      sources.delete(src);
    }
    for (const g of new Set(list.map((x) => x.group).filter(Boolean))) {
      const o = groups.get(g);
      if (o && !to.live.groups.some((x) => x.id === g)) to.live.groups.push(Object.assign({}, o));
    }
    for (const x of list) { delete x.fresh; x.placed = undefined; x.fitWhy = null; selected.delete(x.id); }
    items = rest;
    to.live.items = to.live.items.concat(list);
    to.snap = snapOf(to.live);
    if (quiet) return to;
    renderLists();
    commit(HL('hist.jobMove', { name: jobName(to) }));
    toast(T('toast.jobMoved', { n: list.length, name: jobName(to) }));
    return to;
  }
  // one job per file: the first file stays, every other one gets a job with the file's name
  function splitJobs() {
    const by = new Map();
    for (const it of items) { const k = it.srcId || it.file || it.name; if (!by.has(k)) by.set(k, []); by.get(k).push(it); }
    if (by.size < 2) return;
    const nameOf = (l) => baseName((l[0].srcId && sources.get(l[0].srcId) || {}).name || l[0].file || l[0].name).slice(0, 60);
    const lists = [...by.values()], names = lists.map(nameOf);
    lists.slice(1).forEach((l, i) => { const j = moveItems(l, null, true); if (j) j.name = names[i + 1]; });
    if (!activeJob.name) activeJob.name = names[0];
    renderLists();
    commit(HL('hist.jobSplit'));
    toast(T('toast.jobSplit', { n: lists.length }));
  }
  // the sheets and spacing chosen in the import dialog for the job that holds file srcId now
  function setUpJob(srcId, set) {
    const has = (l) => l.some((it) => it.srcId === srcId), j = srcId == null ? null : has(items) ? activeJob : jobs.find((x) => x.live && has(x.live.items));
    if (!j) return;
    if (set.title && set.title !== jobName(j)) j.name = set.title.slice(0, 60);
    const here = j === activeJob, st = here ? settings : j.live.settings;
    for (const k of ['spacing', 'margin', 'rotations']) if (set[k] != null) { st[k] = set[k]; if (here) showField(k); }
    if (set.sheets) {
      const old = here ? rectSheets : j.live.rect, rect = old.filter((x) => x.shape).concat(set.sheets.filter((x) => x.w > 0 && x.h > 0).map((x, i) => {
        const same = old.find((y) => !y.shape && y.w === x.w && y.h === x.h); // (keeps its grain and no-cut zones)
        return Object.assign({ grain: null, koMode: 'none' }, same, { id: 'r' + Date.now() + '-' + j.id + '-' + i, w: x.w, h: x.h, qty: x.qty, inf: x.inf || undefined });
      }));
      if (here) rectSheets = rect; else j.live.rect = rect;
    }
    if (!here) j.snap = snapOf(j.live);
  }
  // imported files go to the job of their name ([[source, job name]]): one that is there already, else a new one. When the
  // open job held nothing else, the first files stay in it. Returns the number of jobs used.
  function sortIntoJobs(pairs) {
    const by = new Map();
    for (const [s, name] of pairs) { if (!by.has(name)) by.set(name, new Set()); by.get(name).add(s.id); }
    const ids = new Set(pairs.map(([s]) => s.id));
    let free = items.every((it) => ids.has(it.srcId));
    const pre = free && activeJob.name && !by.has(activeJob.name) ? activeJob.name + ' · ' : ''; // an empty job the user named
    for (const [n, set] of by) {
      const name = (pre + n).slice(0, 60), there = jobs.find((j) => jobName(j) === name);
      if (there === activeJob) { free = false; continue; }
      if (!there && free) { activeJob.name = name; free = false; continue; }
      const j = moveItems(items.filter((it) => set.has(it.srcId)), there || null, true);
      if (j && !there) j.name = name;
    }
    return by.size;
  }
  function moveSelect(list) {
    const s = mk('select', { className: 'job-move', title: T('jobs.move.title') });
    s.setAttribute('aria-label', T('jobs.move'));
    s.append(mk('option', { value: '', textContent: T('jobs.move') }));
    for (const j of jobs) if (j !== activeJob) s.append(mk('option', { value: String(j.id), textContent: jobName(j) }));
    s.append(mk('option', { value: 'new', textContent: T('jobs.new') }));
    s.addEventListener('change', () => { if (s.value) moveItems(list, s.value === 'new' ? null : jobs.find((j) => String(j.id) === s.value)); });
    return s;
  }
  // undo / redo: put every job back as it was in the snapshot and show the one the change was made in
  function applyHist(s, showId) {
    const want = s.jobs.map((e) => {
      const st = stateOf(s, e.id);
      const j = jobs.find((x) => x.id === e.id) || jobBin.get(e.id) || makeJob(e.id, e.n, e.name, liveOf(st));
      j.name = e.name;
      return { j, st };
    });
    const show = (want.find((x) => x.j.id === showId) || want.find((x) => x.j.id === s.job)).j;
    if (show !== activeJob) { storeJob(); }
    for (const { j, st } of want) {
      if (j === show && j === activeJob) { applySnap(st); continue; }
      if (j.snap === st || (j.snap && sameSnap(j.snap, st) && j.live)) continue;
      j.live = liveOf(st); j.snap = st;
    }
    jobs.length = 0; jobs.push(...want.map((x) => x.j));
    if (show !== activeJob) loadJob(show); else { updateSteps(); renderLists(true); }
    if (batch) { batch.queue = batch.queue.filter((id) => jobs.some((j) => j.id === id)); if (!batch.queue.length) batch = null; }
  }

  // ---------- batch: every job in turn, each with all threads until it makes no more progress ----------
  // {queue: [job ids still to do, first = now], per: ms per job, used: ms the first one had, on, at, note: Map id -> why skipped, idle}
  var batch = null;
  let batchPer = 600, batchClock = null; // s per job at most
  const BATCH_QUIET = 20000; // ms without a better layout: on to the next job
  // ms the job has been without a better layout; 0 while it has no layout yet (a slow start is no lack of progress)
  const batchQuiet = () => (run && (run.stage || wantsFill()) ? 0 : run && best && !best.stale && best.job === run.job ? performance.now() - run.bestAt : 0);
  // timers of a page in the background are slowed down to one a minute, those of a worker are not
  function batchTimer(on) {
    if (!on) { if (batchClock) batchClock.stop(); batchClock = null; return; }
    if (batchClock) return;
    try {
      const url = URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),500)'], { type: 'text/javascript' })), w = new Worker(url);
      w.onmessage = batchTick; batchClock = { stop: () => { w.terminate(); URL.revokeObjectURL(url); } };
    } catch (e) { const t = setInterval(batchTick, 500); batchClock = { stop: () => clearInterval(t) }; }
  }
  function startBatch() {
    if (run) pause();
    batch = { queue: jobs.map((j) => j.id), per: batchPer * 1000, used: 0, on: false, at: 0, note: new Map(), done: new Set(), idle: 0 };
    continueBatch();
  }
  function continueBatch() {
    if (!batch || !batch.queue.length) return;
    batch.on = true;
    if (screen !== 'nest') setScreen('nest');
    batchTimer(true);
    batchJob();
  }
  // search the first job of the queue; jobs that cannot be nested are passed over
  function batchJob() {
    while (batch && batch.queue.length) {
      const j = jobs.find((x) => x.id === batch.queue[0]);
      if (j) {
        if (j !== activeJob) openJob(j);
        const why = stepState().why;
        if (!why) {
          if (!run) { if (canResume()) resume(); else { hideRestart(); start(); } }
          if (run) { batch.at = performance.now(); batch.idle = 0; updateSteps(); return; }
        }
        batch.note.set(j.id, why || T('jobs.st.failed'));
      }
      batch.queue.shift(); batch.used = 0;
    }
    endBatch();
  }
  function batchTick() {
    if (!batch || !batch.on) return;
    if (!run) { // paused by something else (a dialog, another setup): the batch waits; ended by itself: the next job
      if (++batch.idle < 3) return;
      if (paused) { holdBatch(); updateSteps(); } else nextInBatch();
      return;
    }
    batch.idle = 0;
    if (batchQuiet() >= BATCH_QUIET || batch.used + performance.now() - batch.at >= batch.per) nextInBatch(); else renderJobs();
  }
  function batchState() {
    const left = Math.max(0, batch.per - batch.used - (performance.now() - batch.at)), quiet = batchQuiet(), stop = Math.max(0, BATCH_QUIET - quiet);
    if (left < stop) return T('jobs.st.left', { time: fmtTime(left / 1000) });
    return quiet > 5000 ? T('jobs.st.quiet', { time: fmtTime(stop / 1000) }) : T('runs.st.searching');
  }
  function nextInBatch() {
    if (!batch) return;
    if (run) pause();
    const id = batch.queue.shift();
    if (id != null) batch.done.add(id);
    batch.used = 0;
    if (!batch.on) { if (!batch.queue.length) batch = null; updateSteps(); return; }
    batchJob();
  }
  function holdBatch() {
    if (!batch || !batch.on) return;
    if (run) batch.used += performance.now() - batch.at;
    batch.on = false; batchTimer(false);
  }
  function endBatch() {
    batchTimer(false);
    const notes = batch ? batch.note : new Map();
    batch = null;
    let sheets = 0, left = 0, ok = 0;
    for (const j of jobs) { const b = jobBest(j); if (b && !notes.has(j.id)) { ok++; sheets += Series.count(b.layout); left += (b.layout.unplaced || []).length; } }
    updateSteps();
    toast(T('toast.batchDone', { jobs: ok, sheets: T('n.sheets', { n: sheets }) }) + (left ? ' ' + T('toast.batchLeft', { parts: T('n.parts', { n: left }) }) : '') + (notes.size ? ' ' + T('toast.batchSkipped', { n: notes.size }) : ''));
  }

  // ---------- the job bar ----------
  const jobBest = (j) => (j === activeJob ? best : j.activeRun && j.activeRun.best);
  function jobInfo(j) {
    const on = j === activeJob, list = on ? items : j.live.items, rect = on ? rectSheets : j.live.rect, b = jobBest(j), pz = on ? paused : j.activeRun && j.activeRun.paused;
    const pcs = list.reduce((s, x) => s + (x.isSheet ? 0 : x.qty), 0);
    const sheetN = rect.reduce((s, r) => s + (r.w > 0 && r.h > 0 ? r.qty : 0), 0) + list.reduce((s, x) => s + (x.isSheet ? x.qty : 0), 0);
    const left = b ? (b.layout.unplaced || []).length : 0;
    const q = batch ? batch.queue.indexOf(j.id) : -1;
    let st, cls = '';
    if (on && run) { st = batch && batch.on ? batchState() : T('runs.st.searching'); cls = 'running'; }
    else if (!pcs) { st = T('jobs.st.noParts'); cls = 'warn'; }
    else if (!sheetN) { st = T('jobs.st.noSheet'); cls = 'warn'; }
    else if (q >= 0) st = q ? T('jobs.st.queued') : T('runs.st.paused');
    else if (left) { st = T('jobs.st.leftOver', { n: left }); cls = 'warn'; }
    else if (b) { st = pz ? T('jobs.st.ready') : T('runs.st.done'); cls = 'ok'; }
    else st = T('runs.notStarted');
    const res = b ? T('n.sheets', { n: Series.count(b.layout) }) + ' · ' + utilisation(b.layout, b.lookup, b.job.cfg.placement) : (rect.concat(list.filter((x) => x.isSheet)).some((x) => x.inf) ? '∞' : T('n.sheets', { n: sheetN })) + ' ' + T('jobs.available');
    return { on, pcs: T('n.pieces', { n: pcs }), res, st, cls, b };
  }
  const jobCards = new Map(); // job id -> {el, ...}
  // "Compare and export": at the right end of the bar with the jobs, on a phone (no room there) under Start
  const narrow = matchMedia('(max-width: 760px)');
  function placeExport() {
    const bar = $('jobBar'), b = $('btnToExport'), to = narrow.matches || bar.hidden ? document.querySelector('.run-top') : bar;
    if (b.parentNode !== to || (to === bar && bar.lastElementChild !== b)) to.append(b);
  }
  narrow.addEventListener('change', placeExport);
  function renderJobs() {
    if (!jobs) return;
    const bar = $('jobBar'), many = jobs.length > 1, on = many || items.length > 0 || !!activeJob.name;
    $('btnExportJobs').hidden = !many;
    $('btnExportJobs').disabled = !!run || !jobs.some(jobBest);
    if (bar.hidden === on) { bar.hidden = !on; if (shownLayout && screen !== 'parts') requestAnimationFrame(() => { if (shownLayout) $('btnFit').click(); }); }
    if (!on) { document.querySelector('.run-top').append($('btnToExport')); bar.replaceChildren(); jobCards.clear(); return; }
    bar.classList.toggle('one', !many);
    let row = bar.querySelector('.job-cards'), act = bar.querySelector('.job-act');
    if (!row) { row = mk('div', { className: 'job-cards' }); act = mk('div', { className: 'job-act' }); const add = mk('button', { type: 'button', className: 'job-new' }); add.addEventListener('click', newJob); bar.replaceChildren(mk('div', { className: 'job-top' }, row, add), act); }
    const add = bar.querySelector('.job-new'); if (add.dataset.lang !== I18n.lang) { add.dataset.lang = I18n.lang; add.textContent = T('jobs.new'); add.title = T('jobs.new.title'); }
    const ids = jobs.map((j) => j.id).join();
    if (row.dataset.ids !== ids) { row.replaceChildren(...jobs.map(jobCard)); row.dataset.ids = ids; for (const id of [...jobCards.keys()]) if (!jobs.some((j) => j.id === id)) jobCards.delete(id); }
    for (const j of jobs) paintCard(j);
    act.hidden = !many;
    placeExport();
    const key = [I18n.lang, !!batch, batch && batch.on, batchPer].join();
    if (act.dataset.key !== key) { act.dataset.key = key; act.replaceChildren(...batchButtons()); }
  }
  function jobCard(j) {
    const open = mk('button', { type: 'button', className: 'jc-open' });
    const cv = mk('canvas', { width: 132, height: 88 }); cv.setAttribute('aria-hidden', 'true');
    const name = mk('b', { className: 'jc-name' }), l1 = mk('span', { className: 'jc-l1' }), l2 = mk('span', { className: 'jc-l2' });
    open.append(cv, mk('span', { className: 'jc-txt' }, name, l1, l2));
    open.addEventListener('click', () => openJob(j));
    const ren = mk('button', { type: 'button', className: 'icon jc-ren', textContent: '✎' }), rm = mk('button', { type: 'button', className: 'icon jc-rm', textContent: '×' });
    const el = mk('div', { className: 'job-card' }, open, mk('span', { className: 'jc-tools' }, ren, rm));
    const edit = () => {
      if (el.querySelector('input')) return;
      const inp = mk('input', { type: 'text', value: jobName(j), maxLength: 60, className: 'jc-input' });
      inp.setAttribute('aria-label', T('jobs.name'));
      let over = false;
      const done = (save) => { if (over) return; over = true; inp.remove(); el.classList.remove('editing'); if (save && inp.value.trim() !== jobName(j)) renameJob(j, inp.value); };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') { e.stopPropagation(); done(false); } });
      inp.addEventListener('blur', () => done(true));
      el.classList.add('editing'); el.appendChild(inp); inp.focus(); inp.select();
    };
    ren.addEventListener('click', edit);
    open.addEventListener('dblclick', edit);
    rm.addEventListener('click', () => removeJob(j));
    jobCards.set(j.id, { el, open, cv, name, l1, l2, ren, rm, layout: undefined, key: '' });
    return el;
  }
  function paintCard(j) {
    const c = jobCards.get(j.id), f = jobInfo(j);
    const key = [I18n.lang, jobName(j), f.on, f.pcs, f.res, f.st, f.cls].join('|');
    if (key !== c.key) {
      c.key = key;
      c.el.className = 'job-card' + (f.on ? ' on' : '') + (f.cls ? ' ' + f.cls : '') + (c.el.classList.contains('editing') ? ' editing' : '');
      c.open.setAttribute('aria-pressed', f.on);
      c.name.textContent = c.open.title = jobName(j); c.l1.textContent = f.pcs + ' · ' + f.res; c.l2.textContent = f.st;
      for (const [b, k] of [[c.ren, 'jobs.renameOf'], [c.rm, 'jobs.removeOf']]) { b.title = T(k, { name: jobName(j) }); b.setAttribute('aria-label', b.title); }
    }
    const lay = f.b ? f.b.layout : null;
    if (lay !== c.layout) { c.layout = lay; if (lay) drawThumb(c.cv, lay, f.b.lookup); else c.cv.getContext('2d').clearRect(0, 0, c.cv.width, c.cv.height); }
  }
  function batchButtons() {
    const b = (k, cls, fn) => { const x = mk('button', { type: 'button', className: cls, textContent: T(k), title: T(k + '.title') }); x.addEventListener('click', fn); return x; };
    if (batch && batch.on) return [b('jobs.next', 'ghost small', nextInBatch), b('jobs.hold', 'dark small', () => { holdBatch(); pause(); updateSteps(); })];
    const per = mk('select', { title: T('jobs.per.title') });
    per.setAttribute('aria-label', T('jobs.per.title'));
    for (const s of [30, 60, 180, 600]) per.append(mk('option', { value: String(s), textContent: T('jobs.per', { time: s < 60 ? s + ' s' : s / 60 + ' min' }) }));
    per.value = String(batchPer);
    per.addEventListener('change', () => { batchPer = +per.value; if (batch) batch.per = batchPer * 1000; });
    if (batch) return [per, b('jobs.cancel', 'ghost small', () => { batch = null; updateSteps(); }), b('jobs.continue', 'primary small', continueBatch)];
    return [per, b('jobs.all', 'primary small', startBatch)];
  }
  $('btnSplitJobs').addEventListener('click', splitJobs);
  // all jobs in one zip. Each job is opened for a moment: the cut lines depend on its settings
  $('btnExportJobs').addEventListener('click', () => {
    if (run) return;
    const back = activeJob, files = [], used = new Set(), booked = [];
    for (const j of jobs.slice()) {
      if (!jobBest(j)) continue;
      openJob(j);
      let dir = jobName(j).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'job';
      for (let i = 2, d = dir; used.has(dir.toLowerCase()); i++) dir = d + ' ' + i;
      used.add(dir.toLowerCase());
      files.push({ name: dir + '/nested.dxf', data: drawingOf(best, 'dxf') }, { name: dir + '/nested.svg', data: drawingOf(best, 'svg') });
      if (settings.exportList !== false) files.push({ name: dir + '/' + T('list.file') + '.html', data: productionList(best, j, 'nested.dxf') });
      try { files.push({ name: dir + '/report.html', data: reportHTML(best, '') }); } catch (e) { console.error(e); }
      exportedOnce = true;
      const msg = bookStock(best, j); if (msg) booked.push(jobName(j) + ': ' + msg);
    }
    openJob(back);
    if (files.length) download('nested-jobs.zip', Zip.make(files), 'application/zip');
    if (booked.length) { renderSheets(); toast(booked.join(' ')); }
  });

  function runResult(r) {
    const b = r === activeRun ? best : r.best;
    const pz = r === activeRun ? paused : r.paused;
    const searching = r === activeRun && !!run;
    if (!b) return { b: null, text: searching ? T('runs.searching') : pz ? T('runs.paused') : T('runs.notStarted'), state: searching ? 'running' : '' };
    const total = b.job.total, left = (b.layout.unplaced || []).length;
    const st = searching ? T('runs.st.searching') : pz ? T('runs.st.paused') : T('runs.st.done');
    return { b, text: T('runs.res', { sheets: T('n.sheets', { n: Series.count(b.layout) }), util: utilisation(b.layout, b.lookup, b.job.cfg.placement) }) + (left ? ' · ' + T('runs.left', { n: left }) : '') + ' · ' + st, state: searching ? 'running' : '', left, total };
  }
  let runsKey = '';
  function renderRuns() {
    if (!runs) return;
    // redraw only when something shown changed (this is reached after every new best layout)
    const key = [I18n.lang, screen, activeRun.id, goalOf(settings), runs.map((r) => r.id + ':' + r.letter + ':' + runName(r) + ':' + runResult(r).text).join('|')].join('#');
    if (key === runsKey) return;
    runsKey = key;
    const bar = $('runBar');
    bar.innerHTML = '';
    for (const r of runs) {
      const res = runResult(r), on = r === activeRun;
      const tab = mk('button', { type: 'button', className: 'run-tab' + (on ? ' on' : '') + (res.state ? ' ' + res.state : '') });
      tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', on);
      tab.append(mk('span', { className: 'rt-name', textContent: T('runs.run', { name: runName(r) }) }), mk('span', { className: 'rt-res', textContent: res.text }));
      tab.addEventListener('click', () => switchRun(r));
      bar.appendChild(tab);
      if (runs.length > 1) {
        const x = mk('span', { className: 'rt-x', textContent: '×', title: T('runs.remove') });
        x.setAttribute('role', 'button'); x.setAttribute('aria-label', T('runs.removeOf', { name: r.letter })); x.tabIndex = 0;
        const rm = (e) => { e.stopPropagation(); removeRun(r); };
        x.addEventListener('click', rm);
        x.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') rm(e); });
        tab.appendChild(x);
      }
    }
    const add = mk('button', { type: 'button', className: 'ghost small run-add', textContent: T('runs.add'), title: T('runs.add.title') });
    add.addEventListener('click', addRun);
    bar.append(add, mk('span', { className: 'run-hint', textContent: runs.length > 1 ? T('runs.hint.many') : T('runs.hint.one') }));
    $('goalRun').textContent = '· ' + T('runs.run', { name: activeRun.letter });
    $('expRun').textContent = '· ' + T('runs.run', { name: runName(activeRun) });
    renderGoals();
    if (screen === 'export') renderCompare();
  }
  function renderGoals() {
    const box = $('goalChips');
    box.innerHTML = '';
    const cur = goalOf(settings);
    for (const g of GOALS) {
      const b = mk('button', { type: 'button', className: cur === g.k ? 'on' : '', textContent: T('goal.' + g.k), title: T('goal.' + g.k + '.title') });
      b.setAttribute('aria-pressed', cur === g.k);
      b.addEventListener('click', () => applyGoal(g));
      box.appendChild(b);
    }
    $('goalNote').textContent = cur ? T('goal.' + cur + '.title') : T('goal.custom.title');
  }
  function applyGoal(g) {
    Object.assign(settings, g.set);
    for (const f of Object.keys(g.set)) showField(f);
    commit(HL('hist.goal', { name: T('goal.' + g.k) }), 'goal');
    recomputeCuts();
    scheduleCheck();
    updateSteps();
    restartNeeded();
  }
  // offcut left on the last sheet: the free strip behind the parts (gravity) or beside the used corner (box)
  function offcutText(b) {
    const s = b.layout.sheets[b.layout.sheets.length - 1];
    if (!s) return '–';
    const sh = b.lookup.sheet(s.si), pl = b.job.cfg.placement, D = { digits: Units.isInch() ? 1 : 0 };
    if (!sh || !(sh.w > 0)) return '–';
    if (pl === 'gravity-y') { const h = Math.max(0, sh.h - s.bbMM.maxY); return h > 1 ? Units.size(sh.w, h, D) : '–'; }
    const w = Math.max(0, sh.w - s.bbMM.maxX);
    if (pl === 'box') { const h = Math.max(0, sh.h - s.bbMM.maxY); return w * sh.h >= h * sh.w ? (w > 1 ? Units.size(w, sh.h, D) : '–') : (h > 1 ? Units.size(sh.w, h, D) : '–'); }
    return w > 1 ? Units.size(w, sh.h, D) : '–';
  }
  // compare table (export screen): one row per run that has a result; best = fewest unplaced, then fewest sheets, then highest material use
  function renderCompare() {
    const box = $('compare');
    box.innerHTML = '';
    const rows = runs.map((r) => ({ r, res: runResult(r), cfg: r === activeRun ? settings : r.cfg || settings, time: (() => { const c = r === activeRun ? chartRun : r.chart; return c ? (c === run ? (performance.now() - c.t0) / 1000 : (c.elapsed || 0) / 1000) : 0; })() }));
    const done = rows.filter((x) => x.res.b);
    const score = (x) => [x.res.left, Series.count(x.res.b.layout), -(utilValue(x.res.b.layout, x.res.b.lookup, x.res.b.job.cfg.placement) || 0)];
    let bestRow = null;
    for (const x of done) { if (!bestRow) { bestRow = x; continue; } const a = score(x), c = score(bestRow); for (let i = 0; i < 3; i++) { if (a[i] < c[i]) { bestRow = x; break; } if (a[i] > c[i]) break; } }
    box.appendChild(mk('div', { className: 'cmp-h' }, mk('b', { textContent: T('cmp.title') }), mk('span', { className: 'muted', textContent: runs.length > 1 ? T('cmp.sub') : T('cmp.sub.one') })));
    const tbl = mk('table');
    const hr = mk('tr');
    for (const h of [T('cmp.run'), T('cmp.setup'), T('cmp.sheets'), T('cmp.util'), T('cmp.offcut'), T('cmp.placed'), T('cmp.time')]) hr.appendChild(mk('th', { textContent: h }));
    tbl.appendChild(mk('thead', {}, hr));
    const body = mk('tbody');
    for (const x of rows) {
      const tr = mk('tr', { className: x.r === activeRun ? 'on' : '' });
      tr.tabIndex = 0;
      const nm = mk('td', {}, mk('b', { textContent: runName(x.r) }));
      if (x === bestRow && done.length > 1) nm.appendChild(mk('span', { className: 'best', textContent: T('cmp.best') }));
      const c = x.cfg;
      const setup = [T('cmp.gap', { v: Units.fmtU(+c.spacing || 0, { digits: Units.isInch() ? 3 : 1 }) }), (c.freeRotation ? T('cmp.rotFree') : T('cmp.rot', { n: c.rotations })), c.cutMode !== 'off' ? T('cmp.cut') : null].filter(Boolean).join(' · ');
      const b = x.res.b;
      tr.append(nm, mk('td', { className: 'muted', textContent: setup }),
        mk('td', { textContent: b ? String(Series.count(b.layout)) : '–' }),
        mk('td', { textContent: b ? utilisation(b.layout, b.lookup, b.job.cfg.placement) : '–' }),
        mk('td', { textContent: b ? offcutText(b) : '–' }),
        mk('td', { textContent: b ? `${x.res.total - x.res.left} / ${x.res.total}` : x.res.text }),
        mk('td', { className: 'muted', textContent: x.time ? fmtTime(x.time) : '–' }));
      tr.addEventListener('click', () => switchRun(x.r));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') switchRun(x.r); });
      body.appendChild(tr);
    }
    tbl.appendChild(body);
    box.appendChild(tbl);
  }
  $('btnOpen2').addEventListener('click', () => $('fileInput').click());
  $('btnStart2').addEventListener('click', startOrResume);
  $('btnStop2').addEventListener('click', pause);
  $('btnReset').addEventListener('click', resetNest);
  $('btnDistribute2').addEventListener('click', distribute);
  $('btnLeftovers2').addEventListener('click', nestLeftovers);
  $('btnAddSheetRun').addEventListener('click', addSheetOnTheFly);
  /* Candidates grid (Advanced): every layout of the current generation side by side, updated live.
   * The one with the lowest score is highlighted; each cell shows its score (lower is better) and
   * material use. Shows the running search, or the paused / last one. */
  let gridTimer = null;
  function gridRun() { return run || (paused && paused.run) || chartRun || null; }
  function drawThumb(cv, layout, lookup) {
    const ctx = cv.getContext('2d'), W = cv.width, H = cv.height;
    ctx.clearRect(0, 0, W, H);
    const sheets = Series.fold(layout).layout.sheets.slice(0, 24);
    if (!sheets.length) return;
    const dims = sheets.map((s) => lookup.sheet(s.si));
    const G = sheetGrid(dims, 0, W / H), tw = G.w, th = G.h; // (in rows, as in the drawing)
    const k = Math.min((W - 4) / tw, (H - 4) / th);
    const left = (W - tw * k) / 2, top = (H - th * k) / 2;
    sheets.forEach((s, i) => {
      const d = dims[i], ox = left + G.xs[i] * k, oy = top + G.ys[i] * k;
      ctx.fillStyle = '#ece5d6'; ctx.strokeStyle = '#8b8b80'; ctx.lineWidth = 1;
      ctx.beginPath();
      for (const ring of d.rings || [[[0, 0], [d.w, 0], [d.w, d.h], [0, d.h]]]) { ring.forEach((q, j) => { if (j) ctx.lineTo(ox + q[0] * k, oy + q[1] * k); else ctx.moveTo(ox + q[0] * k, oy + q[1] * k); }); ctx.closePath(); }
      ctx.fill('evenodd'); ctx.stroke();
      for (const p of s.placements) {
        const it = lookup.part(p.t), a = p.angle * Math.PI / 180, c = Math.cos(a), sn = Math.sin(a);
        ctx.beginPath();
        for (const ring of Joined.rings(it)) {
          ring.forEach((q, j) => {
            const px = p.flip ? -q[0] : q[0], x = px * c - q[1] * sn + p.x, y = px * sn + q[1] * c + p.y;
            if (j) ctx.lineTo(ox + x * k, oy + y * k); else ctx.moveTo(ox + x * k, oy + y * k);
          });
          ctx.closePath();
        }
        ctx.fillStyle = it.color || '#d76'; ctx.fill('evenodd');
        ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = 0.5; ctx.stroke();
      }
    });
  }
  function renderGrid() {
    const back = $('gridBack');
    if (!back || back.hidden) return;
    const r = gridRun(), body = $('gridBody');
    if (!r || !r.ga) { body.textContent = T('grid.none'); $('gridHead').textContent = T('grid.title.none'); return; }
    const pop = r.ga.population, lookup = r.job.lookup, pl = r.job.cfg.placement, total = r.job.total;
    const done = pop.filter((p) => p.fitness !== undefined && p.layout);
    const win = done.reduce((m, p) => (!m || p.fitness < m.fitness ? p : m), null);
    const state = r === run ? T('grid.state.running', { threads: Math.min(r.threads, r.workers.length + r.spW.length) }) : T('grid.state.paused');
    $('gridHead').textContent = T('grid.title', { gen: r.ga.generation + 1, n: pop.length, state });
    if (body.children.length !== pop.length || body.firstChild.tagName !== 'FIGURE') {
      body.textContent = '';
      for (let i = 0; i < pop.length; i++) {
        const f = document.createElement('figure'); f.className = 'grid-cell';
        const cv = document.createElement('canvas'); cv.width = 260; cv.height = 190;
        const cap = document.createElement('figcaption');
        f.append(cv, cap); body.appendChild(f);
      }
    }
    pop.forEach((p, i) => {
      const f = body.children[i], cv = f.firstChild, cap = f.lastChild;
      f.classList.toggle('win', p === win);
      f.classList.toggle('busy', p.fitness === undefined);
      // a cell keeps its last picture (faded) while its next candidate is being nested
      if (p.fitness !== undefined && p.layout && f._key !== p.layout) { f._key = p.layout; drawThumb(cv, Locks.full(p.layout, r.job), lookup); }
      const tags = [];
      if (p === win) tags.push(T('grid.best'));
      if (i === 0 && r.ga.generation > 0) tags.push(T('grid.elite'));
      if (p.fitness === undefined || !p.layout) {
        cap.textContent = '#' + (i + 1) + ' · ' + (p.running ? T('grid.running') : T('grid.waiting'));
      } else {
        const L = Locks.full(p.layout, r.job), placed = total - L.unplaced.length;
        cap.textContent = '';
        const b = document.createElement('b'); b.textContent = '#' + (i + 1) + (tags.length ? ' · ' + tags.join(' · ') : '');
        const l1 = document.createElement('div'); l1.textContent = T('grid.score', { s: Math.round(p.fitness).toLocaleString(I18n.lang) }) + ' · ' + T('grid.use', { u: utilisation(L, lookup, pl) });
        const l2 = document.createElement('div'); l2.className = 'muted'; l2.textContent = T('summary', { placed, total, sheets: T('n.sheets', { n: Series.count(L) }), util: utilisation(L, lookup, pl) }) + (L.broken ? ' · ' + T('grid.broken', { n: L.broken }) : '');
        cap.append(b, l1, l2);
      }
    });
  }
  function openGrid() {
    $('gridBack').hidden = false;
    renderGrid();
    clearInterval(gridTimer); gridTimer = setInterval(renderGrid, 500);
  }
  function closeGrid() { $('gridBack').hidden = true; clearInterval(gridTimer); gridTimer = null; }
  $('btnGrid').addEventListener('click', openGrid);
  $('gridClose').addEventListener('click', closeGrid);
  $('gridBack').addEventListener('click', (e) => { if (e.target === $('gridBack')) closeGrid(); });
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('gridBack').hidden) closeGrid(); });

  // everything needed to reproduce a nesting, as text for a bug report
  function debugInfo() {
    const r1 = (v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);
    const job = (() => { try { return buildJob({ noFit: true }); } catch (e) { return null; } })();
    const b = best, L = b && b.layout;
    const info = {
      app: 'SVG/DXF Nest', version: window.AppVersion && AppVersion.number, time: new Date().toISOString(), url: location.href.split('?')[0],
      browser: navigator.userAgent, cores, language: I18n.lang, mode: uiMode,
      settings: Object.assign({}, settings),
      locks: locks.length ? locks.map((l) => Object.assign({}, l, { item: items.findIndex((it) => it.id === l.item), holder: sheetOrder().findIndex((h) => h.id === l.holder) })) : undefined,
      sheets: rectSheets.map((r) => Object.assign({ w: r.w, h: r.h, qty: r.qty, grain: r.grain, noCutZones: koModeOf(r) }, r.keepouts && r.keepouts.length ? { keepouts: r.keepouts } : {}, r.inf ? { inf: true } : {}, r.ord == null ? {} : { ord: r.ord }, r.shape ? { name: r.name, shape: r.shape } : {})),
      files: [...sources.values()].map((s) => ({ name: s.name, options: s.opts })),
      parts: items.map((it) => ({ name: it.name, file: it.file, size: [r1(it.w), r1(it.h)], area: r1(it.area), holes: (it.holes || []).length, qty: it.qty, useAs: it.isSheet ? 'sheet' : 'part', noCutZones: it.isSheet ? koModeOf(it) : undefined, keepouts: it.isSheet && it.keepouts && it.keepouts.length ? it.keepouts : undefined, orient: it.orient || undefined, fit: it.fitWhy || undefined })),
      pieces: job ? job.total : 0,
      sparrow: job ? (window.SparrowBridge ? (() => { const m = SparrowBridge.modeOf(job); return m.mode ? 'usable on this job (' + (m.mode === 'single' ? 'one strip' : 'sheet by sheet') + ')' : m.why; })() : 'not loaded') : undefined,
      search: run ? { state: 'running', sparrowThreads: run.spW.length, sparrowMode: run.sp ? run.sp.mode : undefined, sparrowStopped: run.spOff || undefined, seconds: r1((performance.now() - run.t0) / 1000), generation: run.ga.generation + 1, layoutsTried: run.evaluated }
        : paused ? { state: 'paused', seconds: r1(paused.run.elapsed / 1000), generation: paused.run.ga.generation + 1, layoutsTried: paused.run.evaluated } : { state: 'idle' },
      result: L ? {
        sheetsUsed: Series.count(L), unplaced: L.unplaced.length, materialUse: utilisation(L, b.lookup, b.job.cfg.placement), fitness: L.fitness, foundBy: L.by,
        perSheet: L.sheets.map((s) => ({ size: [b.lookup.sheet(s.si).w, b.lookup.sheet(s.si).h], parts: s.placements.length, usedBox: [r1(s.bbMM.maxX), r1(s.bbMM.maxY)] })),
        largestOffcut: (() => { const o = offcutFor(L, b); return o ? { sheet: o.sheet + 1, size: [r1(o.w), r1(o.h)], areaMm2: Math.round(o.area), perSheet: o.perSheet.map((x) => [r1(x.w), r1(x.h)]) } : undefined; })(),
      } : null,
      resultSettings: b ? b.job.cfg : undefined,
    };
    return JSON.stringify(info, (k, v) => (v === undefined ? undefined : v), 1);
  }
  // ---------- debug mode: the profiler (js/profiler.js) ----------
  // Measures how often and how long the functions of the engine, the search, sparrow and this page run. Off: nothing is wrapped. The workers send their
  // numbers every 2 s; they are merged per function here and shown in the Profiler panel (only in debug mode).
  const debugOn = () => !!settings.debugMode && !!window.Profiler;
  const profWorkers = new Map(); // 'n<i>' nesting worker i, 's<i>' sparrow worker i: its last numbers
  let profWrapped = false, profSort = { key: 'self', dir: -1 };
  function profStart() { // a run starts: new numbers; the page's own functions are wrapped once
    if (!window.Profiler) return;
    profWorkers.clear();
    if (!debugOn()) { Profiler.disable(); return; }
    Profiler.enable(); Profiler.reset();
    if (profWrapped) return;
    profWrapped = true;
    pump = Profiler.fn('app.pump', pump); offerBest = Profiler.fn('app.offerBest', offerBest); drawLayout = Profiler.fn('app.render (drawLayout)', drawLayout);
    onWorkerMessage = Profiler.fn('app.onWorkerMessage', onWorkerMessage); onSparrowMessage = Profiler.fn('app.onSparrowMessage', onSparrowMessage);
    for (const k of ['next', 'mutate', 'mate', 'pick', 'random']) Profiler.wrap(GA.prototype, k, 'ga.' + (k === 'mate' ? 'crossover (mate)' : k));
  }
  const profRows = () => {
    const rows = Profiler.rows(Profiler.merge([Profiler.snapshot()].concat([...profWorkers.values()])));
    const k = profSort.key, d = profSort.dir;
    return rows.sort((a, b) => (k === 'name' ? a.name.localeCompare(b.name) * -d : (a[k] - b[k]) * d) || a.name.localeCompare(b.name));
  };
  const profText = () => Profiler.text(profRows());
  function renderProf() {
    const tb = $('profTable').tBodies[0], f = (v) => (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toFixed(4));
    tb.textContent = '';
    for (const r of profRows().slice(0, 200)) {
      const tr = document.createElement('tr');
      for (const v of [r.name + (r.phase ? ' (phase)' : ''), r.calls, f(r.total), f(r.self), r.phase ? '-' : r.pct.toFixed(1), f(r.min), f(r.median), f(r.avg), f(r.max)]) { const td = document.createElement('td'); td.textContent = v; tr.appendChild(td); }
      tb.appendChild(tr);
    }
    for (const th of $('profTable').tHead.rows[0].cells) th.className = th.dataset.k === profSort.key ? (profSort.dir < 0 ? 'desc' : 'asc') : '';
  }
  function applyDebug() { document.body.classList.toggle('debug-mode', !!settings.debugMode); $('profPanel').hidden = !debugOn(); if (debugOn()) renderProf(); }
  for (const th of $('profTable').tHead.rows[0].cells) th.addEventListener('click', () => { profSort = { key: th.dataset.k, dir: profSort.key === th.dataset.k ? -profSort.dir : (th.dataset.k === 'name' ? 1 : -1) }; renderProf(); });
  $('btnProfCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(profText()); toast(T('prof.copied')); } catch (e) { toast(T('toast.debugFail')); } });
  setInterval(() => { if (debugOn() && !$('profPanel').hidden) renderProf(); }, 1500);
  applyDebug();

  // ---------- debug package: one .zip with everything needed to reproduce a problem ----------
  const DEBUG_SVG_PROPS = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap', 'opacity', 'vector-effect', 'font-family', 'font-size', 'font-weight', 'text-anchor', 'paint-order', 'display'];
  // a standalone copy of an inline <svg>: the computed style of every element is written into its style attribute
  // (the page's CSS rules and custom properties are not available outside the page); `live` must be in the document
  function standaloneSvg(live, w, h, vb, bg) {
    const clone = live.cloneNode(true);
    const a = live.querySelectorAll('*'), b = clone.querySelectorAll('*');
    for (let i = 0; i < a.length; i++) {
      const cs = getComputedStyle(a[i]);
      b[i].setAttribute('style', DEBUG_SVG_PROPS.map((p) => p + ':' + cs.getPropertyValue(p)).join(';'));
      b[i].removeAttribute('class');
    }
    clone.removeAttribute('class'); clone.removeAttribute('id'); clone.removeAttribute('style');
    clone.setAttribute('xmlns', SVGNS); clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    clone.setAttribute('width', w); clone.setAttribute('height', h); clone.setAttribute('viewBox', vb.join(' '));
    const rect = document.createElementNS(SVGNS, 'rect');
    for (const [k, v] of [['x', vb[0]], ['y', vb[1]], ['width', vb[2]], ['height', vb[3]], ['fill', bg]]) rect.setAttribute(k, v);
    clone.insertBefore(rect, clone.firstChild);
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
  }
  function svgToPng(svgText, w, h) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          c.toBlob((blob) => {
            if (!blob) { reject(new Error('canvas.toBlob gave nothing')); return; }
            blob.arrayBuffer().then((ab) => resolve(new Uint8Array(ab)), reject);
          }, 'image/png');
        } catch (e) { reject(e); } finally { URL.revokeObjectURL(url); }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the image could not be loaded')); };
      img.src = url;
    });
  }
  // extra: files added in front; pack: compressed, for sending
  async function buildDebugPackage(extra, pack) {
    const files = [...(extra || [])], skipped = [];
    const json = (v) => JSON.stringify(v, null, 1);
    const stamp = (() => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; })();
    const stampName = `nest-debug-${stamp}.zip`;
    files.push({ name: 'debug.json', data: debugInfo() });
    if (debugOn()) { // debug mode: the profiler table (all functions, merged over the threads)
      const rows = profRows();
      files.push({ name: 'profile.json', data: json({ unit: 'ms', note: 'merged over the page and all workers; self = without the measured functions it calls; median from a sample of 512 calls', rows }) });
      files.push({ name: 'profile.txt', data: Profiler.text(rows) });
    }
    // job.json: what the engine gets, so the run can be reproduced in Node
    // It describes the job of the result that is shown (best.job), else the running or paused search; the UI's
    // current job is added as `current` when it differs (or when that cannot be told).
    let jobSource = 'current';
    try {
      const jobShape = (job) => ({
        types: job.types, sheets: job.sheets, queue: job.queue, instances: job.instances, cfg: job.cfg, seeds: job.seeds, counts: job.counts,
        // names and quantities per types[t] / sheets[i] (the geometry is in types[t].rings and sheets[i].rings / keepouts)
        parts: (job.partItems || []).map((it) => ({ name: it.name, file: it.file, qty: it.qty, area: it.area, orient: it.orient || null })),
        sheetDefs: (job.sheetDefs || []).map((s) => ({ name: s.name, w: s.w, h: s.h, qty: s.qty, area: s.area, grain: s.grain })),
      });
      let job = null, storedSig = null;
      if (best && best.job) {
        job = best.job; jobSource = 'result';
        if (run && run.job === job) storedSig = run.sig;
        else if (paused && paused.run.job === job) storedSig = paused.sig;
      } else if (run && run.job) { job = run.job; jobSource = 'running'; storedSig = run.sig; }
      else if (paused && paused.run && paused.run.job) { job = paused.run.job; jobSource = 'paused'; storedSig = paused.sig; }
      let cur = null;
      if (!job || storedSig == null || storedSig !== jobSig()) { try { cur = buildJob(); } catch (e) { cur = null; } }
      if (!job) job = cur;
      if (!job) throw new Error('no job');
      const out = Object.assign({ source: jobSource }, jobShape(job));
      if (cur && cur !== job) out.current = jobShape(cur);
      files.push({ name: 'job.json', data: json(out) });
    } catch (e) { skipped.push('job.json (' + e.message + ')'); }
    if (best) files.push({ name: 'layout.json', data: json({ layout: best.layout, cfg: best.job.cfg }) });
    else skipped.push('layout.json (no result yet)');
    const r = chartRun;
    files.push({ name: 'progress.json', data: json({
      trace: r ? r.trace : [], heatTrace: r ? r.heatTrace : [],
      search: run ? { state: 'running', seconds: (performance.now() - run.t0) / 1000, generation: run.ga.generation + 1, layoutsTried: run.evaluated }
        : paused ? { state: 'paused', seconds: paused.run.elapsed / 1000, generation: paused.run.ga.generation + 1, layoutsTried: paused.run.evaluated } : { state: 'idle' },
    }) });
    // view.svg + screenshot.png
    const view = $('view');
    if (!$('scene').childNodes.length) skipped.push('view.svg, screenshot.png (nothing drawn in the view)');
    else {
      const vb = (view.getAttribute('viewBox') || '').split(/\s+/).map(Number);
      if (vb.length !== 4 || !vb.every(isFinite) || vb[2] <= 0 || vb[3] <= 0) skipped.push('view.svg, screenshot.png (the view has no valid viewBox)');
      else {
        const bg = getComputedStyle(view).backgroundColor || '#fff';
        const k = 2000 / Math.max(vb[2], vb[3]), w = Math.max(1, Math.round(vb[2] * k)), h = Math.max(1, Math.round(vb[3] * k));
        const svg = standaloneSvg(view, w, h, vb, bg);
        files.push({ name: 'view.svg', data: svg });
        try { files.push({ name: 'screenshot.png', data: await svgToPng(svg, w, h) }); } catch (e) { skipped.push('screenshot.png (' + e.message + ')'); }
      }
    }
    // graph.png: the progress chart is an SVG; render it off screen (styles need an element that is in the document)
    if (r && r.trace && r.trace.length && window.ProgressChart) {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:-9999px;top:0;width:300px';
      document.body.appendChild(box);
      try {
        ProgressChart.render(box, { trace: r.trace, heat: r.heatTrace, now: { t: runElapsed(r), gen: r.ga.generation + 1 } }, { axis: chartAxis, fmtTime, T });
        const plot = box.querySelector('svg.pc-plot');
        const svg = standaloneSvg(plot, 1200, 472, [0, 0, 300, 118], '#ffffff');
        files.push({ name: 'graph.png', data: await svgToPng(svg, 1200, 472) });
      } catch (e) { skipped.push('graph.png (' + e.message + ')'); } finally { box.remove(); }
    } else skipped.push('graph.png (no progress graph yet)');
    // sources/: the imported files as they were read
    const used = new Set();
    for (const s of sources.values()) {
      if (typeof s.text !== 'string') { skipped.push('sources/' + s.name + ' (text not kept)'); continue; }
      let n = String(s.name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'file', i = 1;
      while (used.has(n.toLowerCase())) n = String(s.name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') + '.' + (++i);
      used.add(n.toLowerCase());
      files.push({ name: 'sources/' + n, data: s.text });
    }
    const readme = [
      'SVG/DXF Nest debug package', 'App: ' + location.href.split('?')[0], 'Created: ' + new Date().toISOString(), '',
      'debug.json    settings, sheets, parts and the current result ',
      'job.json      the engine input (types, sheets, queue, instances, cfg, seeds, counts) plus the parts and sheet definitions.',
      '               It is the job of the shown result, so it matches layout.json. "source" says which job it is:',
      '               result (the shown result), running / paused (the search, when there is no result yet), current (the UI now).',
      '               If the UI has changed since, "current" holds the job of the UI now in the same shape.',
      'layout.json   the current best layout (sheets with placements, unplaced parts, fitness) and the settings it was nested with',
      'progress.json the data of the progress graph (best layouts and heat over time) and the state of the search',
      'profile.json  (debug mode only) calls and times per function, merged over all threads; profile.txt the same as a table',
      'view.svg      the nesting view as it was on screen, as a standalone SVG',
      'screenshot.png  the same view as an image',
      'graph.png     the progress graph as an image',
      'sources/      the imported SVG / DXF / NSP files', '',
      'Reopening this situation in the app: drop this .zip on the app, or put it in the app\'s debug/ folder and open',
      '  ' + location.origin + location.pathname + '?package=debug/' + stampName, '',
      'Replaying in Node (needs js/nest-core.js of the app):',
      'The GA order passed to core.evaluate(order, queue) is an array of {id, t, r[, s]}: id = instance id (job.instances[].id),',
      't = part type (index into types), r = orientation gene (index into the part\'s orientation list), s = 1 when the',
      'part\'s set is broken (only present then). The array order is the placement order. queue = job.queue (sheet indexes).',
      '  const NestCore = require(\'./js/nest-core.js\'); const J = require(\'./job.json\');',
      '  const core = NestCore.create({types: J.types, sheets: J.sheets, cfg: J.cfg, seeds: J.seeds || [], counts: J.counts});',
      '  const order = J.instances.map(i => ({id: i.id, t: i.t, r: 0}));',
      '  console.log(core.evaluate(order, J.queue));',
      '(use J.current instead of J when you want the UI\'s job rather than the shown result\'s)', '',
      skipped.length ? 'Skipped:\n' + skipped.map((x) => '  ' + x).join('\n') : 'Nothing was skipped.', '',
    ].join('\n');
    files.push({ name: 'README.txt', data: readme });
    return { blob: pack ? await Zip.packed(files) : Zip.make(files), name: stampName };
  }

  // Reopen the situation of a debug package (File/Blob or URL): parts, settings, sheets and the stored result.
  // The old parts list comes back with Undo (the Clear button does the work).
  async function openDebugPackage(source) {
    try {
      let bytes;
      if (typeof source === 'string') {
        const r = await fetch(source);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        bytes = new Uint8Array(await r.arrayBuffer());
      } else bytes = new Uint8Array(await source.arrayBuffer());
      const entries = await Zip.read(bytes);
      const byName = new Map(entries.map((e) => [e.name, e.data]));
      const jsonOf = (n) => (byName.has(n) ? JSON.parse(new TextDecoder().decode(byName.get(n))) : null);
      const dbg = jsonOf('debug.json'), rep = jsonOf('report.json');
      if (rep && typeof rep === 'object') ReportIssue.show(rep, T); // (a report from the mailbox)
      if (rep && !dbg) return; // (sent without the drawings)
      if (!dbg) throw new Error(T('toast.pkgNoDebug'));
      $('btnClear').click();
      // mode and settings (not the machine / display preferences)
      if (dbg.mode) setMode(dbg.mode);
      const skip = new Set(['workers', 'live', 'units']);
      for (const k of Object.keys(settings)) if (!skip.has(k) && dbg.settings && k in dbg.settings) settings[k] = dbg.settings[k];
      for (const f of fields) if (f !== 'units') showField(f);
      if (Array.isArray(dbg.sheets)) { // exactly the package's plain sheets (none: the sheet is a drawn outline, restored with its file)
        rectSheets = dbg.sheets.map((s, i) => ({ id: 'r' + Date.now() + i, w: s.w, h: s.h, qty: s.qty, grain: s.grain == null ? null : s.grain, koMode: s.noCutZones || 'none', ...(s.keepouts ? { keepouts: s.keepouts } : {}), ...(s.inf ? { inf: true } : {}), ...(s.ord == null ? {} : { ord: s.ord }), ...(s.shape ? { name: s.name, shape: s.shape } : {}) }));
      }
      // sources, read with the options they had
      const safe = (n) => String(n).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') || 'file';
      const srcEntries = entries.filter((e) => e.name.startsWith('sources/'));
      const used = new Set();
      (dbg.files || []).forEach((f, i) => {
        let e = srcEntries.find((x) => x.name === 'sources/' + safe(f.name) && !used.has(x));
        if (!e && srcEntries.length === (dbg.files || []).length) e = srcEntries[i];
        if (!e || used.has(e)) return;
        used.add(e);
        importText(f.name, new TextDecoder().decode(e.data), { opts: f.options || {} });
      });
      // per-part quantity, use and orientation, matched by name
      const pool = new Map();
      for (const it of items) { if (!pool.has(it.name)) pool.set(it.name, []); pool.get(it.name).push(it); }
      const missing = [], matched = new Set(), byNumber = [];
      for (const p of dbg.parts || []) {
        const it = (pool.get(p.name) || []).shift();
        if (!it) { missing.push(p.name); continue; }
        matched.add(it); byNumber[(dbg.parts || []).indexOf(p)] = it;
        if (p.qty >= 0) { it.qty = p.qty; it.baseQty = p.qty; }
        it.isSheet = p.useAs === 'sheet';
        if (p.noCutZones) it.koMode = p.noCutZones;
        if (p.keepouts) it.keepouts = p.keepouts;
        if (p.orient) it.orient = Object.assign({}, p.orient);
      }
      // the package lists every part of the list: what it does not list was removed (its file is still among the sources)
      if (Array.isArray(dbg.parts) && dbg.parts.length) items = items.filter((it) => matched.has(it));
      { const l = sheetOrder(); locks = (dbg.locks || []).filter((x) => byNumber[x.item] && l[x.holder]).map((x) => Object.assign({}, x, { item: byNumber[x.item].id, holder: l[x.holder].id })); }
      renderLists();
      commit(HL('hist.openPkg'));
      // the stored result, when it fits the rebuilt job
      let shown = false, why = '';
      const lj = jsonOf('layout.json'), sj = jsonOf('job.json');
      if (!lj || !lj.layout) why = T('toast.pkgNoLayout');
      else {
        try {
          const job = buildJob();
          const L = Locks.bare(lj.layout, job), stored = sj && (sj.source === 'result' || !sj.source) ? sj : null;
          let ok = job.total > 0 && Array.isArray(L.sheets) && Array.isArray(L.unplaced);
          if (ok && stored) {
            ok = stored.instances.length === job.instances.length && stored.types.length === job.types.length && stored.sheets.length === job.sheets.length
              && stored.queue.length === job.queue.length
              && stored.instances.every((x, i) => x.t === job.instances[i].t)
              && stored.types.every((t, i) => Math.abs(t.area - job.types[i].area) <= 1e-3 * Math.max(1, job.types[i].area));
          }
          if (ok) for (const s of L.sheets) {
            if (!(s.si >= 0 && s.si < job.sheetDefs.length)) ok = false;
            for (const pl of s.placements || []) if (!job.instances[pl.id] || job.instances[pl.id].t !== pl.t) ok = false;
          }
          if (ok) { paused = null; showBest({ layout: Locks.full(L, job), lookup: job.lookup, job }); exportedOnce = false; shown = true; } else why = T('toast.pkgNoMatch');
        } catch (e) { why = T('toast.pkgNoMatch'); }
      }
      toast(T('toast.pkgOpened', { n: items.reduce((s, x) => s + (x.isSheet ? 0 : x.qty), 0), files: (dbg.files || []).length })
        + (shown ? ' ' + T('toast.pkgShown') : why ? ' ' + why : '')
        + (missing.length ? ' ' + T('toast.pkgMissing', { n: missing.length, names: missing.slice(0, 3).join(', ') }) : ''));
    } catch (e) { console.error(e); toast(T('toast.pkgFail', { msg: e && e.message || String(e) })); }
  }
  // the debug package as a download; resolves to its name, '' when it failed
  async function saveDebugPackage() {
    try {
      const { blob, name } = await buildDebugPackage();
      const url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(T('toast.debugPkgDone', { name }));
      return name;
    } catch (e) { console.error(e); toast(T('toast.debugPkgFail', { msg: e && e.message || String(e) })); return ''; }
  }
  // ---------- report a problem (js/report-issue.js, js/report-mailbox.js) ----------
  const reportInfo = () => { // (public on GitHub: counts only, no names)
    const parts = items.filter(inNest), l = best && best.layout;
    return { version: AppVersion.number + ' (' + AppVersion.date + ')', browser: navigator.userAgent, facts: ['Part types: ' + parts.length + ', pieces: ' + parts.reduce((k, x) => k + x.qty, 0)].concat(l ? ['Result: ' + Series.count(l) + ' sheets, ' + l.unplaced.length + ' not placed'] : []) };
  };
  async function buildReport({ text, email, drawings }) {
    const w = window, r = Object.assign({ report: 1, time: new Date().toISOString(), text, email, drawings }, reportInfo(), { screen: w.innerWidth + ' x ' + w.innerHeight, language: I18n.lang, errors: crashes.map((c) => c.text) });
    if (!drawings) return Zip.packed([{ name: 'report.json', data: JSON.stringify(Object.assign(r, { settings }), null, 1) }]);
    return (await buildDebugPackage([{ name: 'report.json', data: JSON.stringify(r, null, 1) }], true)).blob;
  }
  let reportOpening = false;
  async function reportProblem() {
    if (reportOpening) return;
    reportOpening = true;
    if (window.SettingsMenu) SettingsMenu.close(true);
    $('crashBar').hidden = true;
    try {
      const mailbox = await ReportMailbox.find();
      ReportIssue.open({ T, save: saveDebugPackage, info: reportInfo, mailbox, build: buildReport, send: (blob) => ReportMailbox.send(mailbox, blob) });
    } finally { reportOpening = false; }
  }
  $('btnReportIssue').addEventListener('click', reportProblem);
  $('crashReport').addEventListener('click', reportProblem);
  $('crashClose').addEventListener('click', () => { $('crashBar').hidden = true; });
  // an error nobody caught: kept for the report, and the user is asked to send one (once per different error, at most three times a visit)
  function crashed(err, at) {
    const text = String(err && err.stack || err && err.message || err || 'unknown error').slice(0, 1500) + (at ? '\n' + at : ''), same = crashes.find((c) => c.text === text);
    if (same) return;
    crashes.push({ text }); if (crashes.length > 20) crashes.shift();
    if (++crashAsked <= 3) $('crashBar').hidden = false;
  }
  window.addEventListener('error', (e) => {
    if (e.target !== window && e.target) return; // (an image or script that did not load)
    if (!e.filename || !e.filename.startsWith(location.origin) || /ResizeObserver loop/.test(e.message)) return; // (browser extensions, a harmless notice)
    crashed(e.error || e.message, e.filename.split('/').pop() + ':' + e.lineno);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (r && r.name === 'AbortError' || r && r.stack && /-extension:\/\//.test(r.stack)) return;
    crashed(r);
  });
  for (const id of ['SVG', 'DXF', 'Report']) $('btn' + id + '2').addEventListener('click', () => $('btn' + id).click());

  // ---------- misc UI ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    const hb = document.querySelector('header.topbar'); if (hb) t.style.setProperty('--toast-top', Math.round(hb.getBoundingClientRect().bottom + 8) + 'px'); // phones: under the top bar
    if (!t.dataset.tap) { t.dataset.tap = '1'; t.addEventListener('click', () => { t.hidden = true; }); }
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4500);
  }
  // s: text, or a function that builds the text (re-run when the language changes)
  var statusFn = null; // var: updateSteps may read it before this line runs
  function setStatus(s) { statusFn = typeof s === 'function' ? s : null; $('status').title = $('status').textContent = statusFn ? statusFn() : s; }

  function startOrResume() {
    if (hand && hand.busy) return;
    // parts waiting in the queue of a sheet get their place first
    if (hand && hand.queued && canResume()) { hand.fitIn(() => { if (!run && canResume()) resume(); }); return; }
    if (items.some((x) => x.fresh)) { for (const x of items) delete x.fresh; renderLists(true); }
    if (paused && restartDiff(paused.run.settingsAt).length) { restartNeeded(); return; }
    if (canResume()) resume(); else start();
  }
  $('btnStart').addEventListener('click', startOrResume);
  $('btnStop').addEventListener('click', () => { holdBatch(); pause(); });
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);
  $('btnDistribute').addEventListener('click', distribute);
  $('btnLeftovers').addEventListener('click', nestLeftovers);
  $('btnShowCurrent').addEventListener('click', () => { if (best) { drawLayout(best.layout, best.lookup, false); setStatus(() => T('status.best', { s: summary(best.layout) })); } });
  $('btnOpen').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => { importFiles([...e.target.files]); e.target.value = ''; });
  $('btnClear').addEventListener('click', () => {
    exportedOnce = false; endRun(); abortRun(); cancelDistribute(); closeEditor();
    const oldBest = best;
    items = []; sources.clear(); best = null; shownLayout = null; prevNests.length = 0; renderPrev(); updateDistribute(); $('scene').innerHTML = ''; $('stats').hidden = true; $('btnList').disabled = $('btnSVG').disabled = $('btnDXF').disabled = $('btnReport').disabled = true; updateCutInfo(); renderLists(); setStatus(() => T('status.cleared'));
    commit(HL('hist.clear'), null, oldBest);
    // the runs belong to the parts that are gone: keep the current setup as run A
    runs.length = 0; runs.push(activeRun); activeRun.letter = 'A'; activeRun.best = null; activeRun.paused = null;
    chartRun = null; drawChart(); updateSteps();
  });
  // preset: optional {settings: {...}, sheets: [{w, h, qty}]} applied with the example
  async function loadExample(file, preset) {
    try {
      const r = await fetch('examples/' + file);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let drawings;
      if (preset && preset.archive) {
        const entries = await Zip.read(new Uint8Array(await r.arrayBuffer()));
        const read = name => new TextDecoder().decode(entries.find(e=>e.name===name).data);
        drawings = JSON.parse(read('files.json')).map(({name,options})=>({
          name,text:read('sources/'+name),opts:options
        }));
      } else drawings = [{name:file,text:await r.text()}];
      let note = '';
      if (preset && preset.replace && items.length) $('btnClear').click();
      if (preset) {
        if (preset.settings) {
          Object.assign(settings, preset.settings);
          for (const f of Object.keys(preset.settings)) if (fields.includes(f)) showField(f); // presets are in mm; showField converts for display
        }
        if (preset.sheets) { rectSheets = preset.sheets.map((s, i) => {
          const r = Object.assign({ id: 'r' + Date.now() + i, grain: null, koMode: 'none' }, jclone(s));
          if (r.shape) { const o = SheetShapes.rings(r.shape.kind, r.shape.p); Object.assign(r, { w: o.w, h: o.h }); r.shape.rings = o.rings; } // (an example names the shape and its sizes)
          return r;
        }); }
        note = ' ' + (preset.note ? preset.note() : T('ex.applied'));
      }
      let parts = 0;
      for (let i = 0; i < ((preset && preset.copies) || 1); i++) {
        for (const d of drawings) parts += importText(d.name,d.text,d.opts ? {opts:d.opts} : undefined).parts;
      }
      if (preset && preset.archive) {
        applyDebug();
        setMode('advanced');
        parts = items.reduce((n,it)=>n+it.qty,0);
      }
      if (preset && preset.qty) for (const it of items) if (!it.isSheet) { it.qty = preset.qty; it.baseQty = preset.qty; } // one part, many copies
      // extra copies of named parts (the first part with that name): {'meccano #13': 1}
      if (preset && preset.extra) for (const [name, n] of Object.entries(preset.extra)) {
        const it = items.find((x) => !x.isSheet && x.name === name);
        if (it) { it.qty += n; it.baseQty += n; parts += n; }
      }
      renderLists();
      commit(HL('hist.example', { file }));
      toast(T('toast.exLoaded', { n: parts }) + note);
    } catch (e) { toast(T('toast.exFail', { msg: e.message })); }
  }
  /* Every example sets the full search setup it was tested with (test/puzzle.test.js and the
   * example runs), so leftovers from earlier experiments can't spoil it. Threads, live view,
   * merging and SVG units are the user's machine/display preferences and are left alone. */
  const TESTED = {
    spacing: 2, margin: 5, rotations: 4, freeRotation: false, placement: 'auto', trueShape: true, partInPart: true,
    snug: true, sets: true, fillHoles: true, preRotate: true, seedDrawn: true, patterns: true, sparrow: true, allRotations: false, largestFirst: false, edgeAlign: false, edgeMatch: false, allowMirror: false, population: 10, mutation: 10, tolerance: 0.3,
    sepHoles: false, sepSmartSwap: false, sepFine: false, sepSets: false, sepGoal: false, geometrySeed: false, globalRepair: false, progressive: false, clipper2: false, shareNfp: false, persistentRepair: false, sheetFill: true,
  };
  const withTested = (o) => Object.assign({}, TESTED, o);
  const UD = { get digits() { return Units.isInch() ? 1 : 0; } };
  const EXAMPLES = {
    staircase: { file:'staircase.zip', archive:true, replace:true,
      sheets:[{w:3050,h:1525,qty:10}],
      settings:withTested({merge:true,spacing:2,margin:2,keepoutGap:2,placement:'gravity',
        trueShape:true,partInPart:false,allowMirror:true,preRotate:true,geometrySeed:true,
        snug:false,sets:false,fillHoles:false,fillAngles:false,seedDrawn:false,patterns:false,
        separate:true,adaptive:true,debugMode:false}) },
    // (all numbers below are mm; notes are shown in the display unit)
    // the job of benchmark/ with its fastest settings: the file twice on 200 x 400 sheets. It replaces
    // the parts list, so the job is exactly that one (Undo brings the old list back)
    meccano: { file: 'meccano.dxf', copies: 2, replace: true,
      settings: withTested({ margin: 2, snug: false, seedDrawn: false, edgeAlign: true, workers: DEFAULTS.workers }),
      sheets: [{ w: 200, h: 400, qty: 2 }],
      note: () => T('ex.meccano', { sp: Units.fmtU(2), size: Units.size(200, 400, UD) }) },
    // two sets plus a spare #13 and #20 (50 pieces) on ONE 200 x 400 sheet: 66% of the usable area
    meccano50: { file: 'meccano.dxf', copies: 2, replace: true, extra: { 'meccano #13': 1, 'meccano #20': 1 },
      settings: withTested({ margin: 2, snug: false, seedDrawn: false, edgeAlign: true, workers: DEFAULTS.workers }),
      sheets: [{ w: 200, h: 400, qty: 1 }],
      note: () => T('ex.meccano50', { sp: Units.fmtU(2), size: Units.size(200, 400, UD) }) },
    // 70 copies of one cross: one sheet only with every cross at 30 degrees (setting fillAngles)
    crosses: { file: 'meccano-cross.svg', qty: 70, replace: true,
      settings: withTested({ margin: 2, snug: false, seedDrawn: false, fillAngles: true, workers: DEFAULTS.workers }),
      sheets: [{ w: 200, h: 400, qty: 2 }],
      note: () => T('ex.crosses', { sp: Units.fmtU(2), size: Units.size(200, 400, UD) }) },
    parts: { file: 'demo-parts.svg', settings: TESTED, sheets: [{ w: 1000, h: 500, qty: 1 }],
      note: () => T('ex.parts', { sp: Units.fmtU(2), size: Units.size(1000, 500, UD) }) },
    // the 880 mm plate only fits turned; the frame and seat nest inside its holes
    chair: { file: 'demo-chair.dxf', settings: TESTED, sheets: [{ w: 1000, h: 600, qty: 1 }],
      note: () => T('ex.chair', { sp: Units.fmtU(2), size: Units.size(1000, 600, UD) }) },
    // the drawn gaps are 3.98 mm: spacing plus what simplification adds on both pieces
    // (up to ~1.5x the curve tolerance each) must stay below that, or the pieces can't lock in
    puzzle: { file: 'puzzle.dxf', settings: Object.assign({}, TESTED, { spacing: 3.9, tolerance: 0.025 }), sheets: [{ w: 550, h: 550, qty: 1 }],
      note: () => T('ex.puzzle', { sp: Units.fmtU(3.9), tol: Units.fmtU(0.025, { digits: Units.isInch() ? 4 : 3 }), size: Units.size(550, 550, UD) }) },
    /* Showcase sets (tools/make-showcase.js): each shows one nesting option, loaded with it on;
     * the note says what to switch off to compare. Numbers: tools/showcase-bench.js (keep its
     * SETS in step with these). */
    brackets: { file: 'showcase-brackets.svg', settings: TESTED, sheets: [{ w: 1000, h: 650, qty: 1 }],
      note: () => T('ex.brackets', { sp: Units.fmtU(2), size: Units.size(1000, 650, UD) }) },
    shelfKit: { file: 'showcase-shelf-kit.svg', settings: TESTED, sheets: [{ w: 2000, h: 1000, qty: 1 }],
      note: () => T('ex.shelfKit', { sp: Units.fmtU(2), size: Units.size(2000, 1000, UD) }) },
    frames: { file: 'showcase-frames.svg', settings: TESTED, sheets: [{ w: 1000, h: 600, qty: 2 }],
      note: () => T('ex.frames', { sp: Units.fmtU(2), size: Units.size(1000, 600, UD) }) },
    gussets: { file: 'showcase-gussets.svg', settings: TESTED, sheets: [{ w: 1000, h: 600, qty: 1 }],
      note: () => T('ex.gussets', { sp: Units.fmtU(2), size: Units.size(1000, 600, UD) }) },
    slanted: { file: 'showcase-slanted.svg', settings: withTested({ edgeAlign: true, edgeMatch: true }), sheets: [{ w: 1000, h: 620, qty: 1 }],
      note: () => T('ex.slanted', { sp: Units.fmtU(2), size: Units.size(1000, 620, UD) }) },
    chairLegs: { file: 'showcase-chair-legs.svg', settings: withTested({ allowMirror: true }), sheets: [{ w: 1000, h: 700, qty: 1 }],
      note: () => T('ex.chairLegs', { sp: Units.fmtU(2), size: Units.size(1000, 700, UD) }) },
    // tools/make-patent-crane.js: the flat parts of two cranes. In the order of size: 24, 12 and 10 holes, disc, 4 and 2 holes
    hornby: { file: 'hornby-crane.svg', replace: true, settings: withTested({ spacing: 1, margin: 3, separate: true, adaptive: true }),
      extra: { 'hornby-crane #1': 7, 'hornby-crane #2': 7, 'hornby-crane #3': 5, 'hornby-crane #4': 9, 'hornby-crane #5': 13, 'hornby-crane #6': 23 },
      sheets: [{ w: 400, h: 300, qty: 2 }],
      note: () => T('ex.hornby', { sp: Units.fmtU(1), size: Units.size(400, 300, UD) }) },
    // tools/make-rounded-parts.js: one ring, five to eleven of the others
    rounded: { file: 'meccano-rounded.svg', replace: true, settings: withTested({ spacing: 1, margin: 3, separate: true, adaptive: true }),
      extra: Object.assign({}, ...Array.from({ length: 15 }, (_, i) => ({ [`meccano-rounded #${i + 2}`]: i < 9 ? 4 : 10 }))),
      sheets: [{ w: 400, h: 300, qty: 3 }],
      note: () => T('ex.rounded', { sp: Units.fmtU(1), size: Units.size(400, 300, UD) }) },
    // tools/make-clock.js: "Hours" by MyLaserTools, all 52 parts
    clock: { file: 'wooden-clock.svg', replace: true, settings: withTested({ spacing: 1, margin: 5, separate: true, adaptive: true }),
      sheets: [{ w: 600, h: 400, qty: 4 }],
      note: () => T('ex.clock', { sp: Units.fmtU(1), size: Units.size(600, 400, UD) }) },
    // tools/make-connectors.js: every connector drawn once; the arms of one part fit in the sockets of another
    connectors: { file: 'toy-connectors.svg', replace: true, settings: withTested({ spacing: 1, margin: 3, separate: true, adaptive: true }),
      extra: { 'toy-connectors #1': 11, 'toy-connectors #2': 15, 'toy-connectors #3': 11, 'toy-connectors #4': 15, 'toy-connectors #5': 11, 'toy-connectors #6': 11, 'toy-connectors #7': 11 },
      sheets: [{ w: 300, h: 200, qty: 3 }],
      note: () => T('ex.connectors', { sp: Units.fmtU(1), size: Units.size(300, 200, UD) }) },
    // tools/make-tracks.js: a wooden toy railway, every kind drawn once
    tracks: { file: 'train-tracks.dxf', replace: true, settings: withTested({ spacing: 2, margin: 5, separate: true, adaptive: true }),
      extra: { 'train-tracks #1': 1, 'train-tracks #4': 7, 'train-tracks #5': 7, 'train-tracks #10': 7, 'train-tracks #13': 1, 'train-tracks #14': 7, 'train-tracks #15': 1, 'train-tracks #17': 7, 'train-tracks #19': 1 },
      sheets: [{ w: 600, h: 400, qty: 2 }],
      note: () => T('ex.tracks', { sp: Units.fmtU(2), size: Units.size(600, 400, UD) }) },
    // sheets of different sizes and shapes, all nested at once: leftovers first, full plates for the rest
    leftovers: { file: 'showcase-leftovers.svg', replace: true, settings: withTested({ allowMirror: true, separate: true, adaptive: true }),
      sheets: [
        { ord: 0, qty: 1, shape: { kind: 'L', p: { W: 1000, H: 700, leg: 420, foot: 320, corner: 'tr' } } },
        { ord: 1, qty: 1, shape: { kind: 'U', p: { W: 1000, H: 700, lenL: 700, lenR: 480, left: 280, right: 300, base: 260, open: 'top' } } },
        { ord: 2, qty: 1, shape: { kind: 'round', p: { d: 720 } } },
        { ord: 3, w: 800, h: 500, qty: 1, koMode: 'manual', keepouts: [{ kind: 'circle', cx: 400, cy: 250, rx: 45, ry: 45 }] },
        { ord: 4, w: 1200, h: 800, qty: 3 },
      ],
      note: () => T('ex.leftovers', { sp: Units.fmtU(2) }) },
    // drawn cut gaps 2.6 mm: spacing 2 plus what simplification adds on both pieces (~1.5x the tolerance each) must stay below
    jigsaw: { file: 'showcase-jigsaw-coasters.svg', settings: withTested({ tolerance: 0.1 }), sheets: [{ w: 870, h: 570, qty: 1 }],
      note: () => T('ex.jigsaw', { sp: Units.fmtU(2), tol: Units.fmtU(0.1, { digits: Units.isInch() ? 4 : 2 }), size: Units.size(870, 570, UD) }) },
  };
  // the name at the top: to the first step, without loading the page again (that would throw the job away)
  $('brandHome').addEventListener('click', (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return; // (a new tab: the plain link)
    e.preventDefault();
    setScreen('parts');
    window.scrollTo(0, 0);
  });
  const loadEx = (k) => () => loadExample(EXAMPLES[k].file, EXAMPLES[k]);
  $('exampleMore').addEventListener('change', (e) => {
    const k = e.target.value;
    e.target.value = '';
    if (EXAMPLES[k]) loadEx(k)();
  });
  $('btnExamplePuzzle2').addEventListener('click', loadEx('puzzle'));
  $('btnExample2').addEventListener('click', loadEx('parts'));
  $('btnExampleChair2').addEventListener('click', loadEx('chair'));
  $('btnExampleMeccano').addEventListener('click', loadEx('meccano'));
  { // on arrival the list is empty: point at the Meccano example
    const btn = $('btnExampleMeccano'), stop = () => btn.classList.remove('blink');
    btn.classList.add('blink');
    btn.addEventListener('click', stop, { once: true });
    setTimeout(stop, 6000);
  }

  // drag & drop anywhere
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'))) return;
    dragDepth++;
    const extra = items.length > 0 && (screen !== 'parts' || !!best || !!run);
    $('dropTitle').textContent = extra ? T('drop.extra') : T('drop.overlay');
    $('dropSub').textContent = run ? T('drop.extra.run') : extra ? T('drop.extra.sub') : T('drop.sub');
    $('dropOverlay').hidden = false;
  });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropOverlay').hidden = true; });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; $('dropOverlay').hidden = true;
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter((f) => /\.(svg|dxf|nsp|zip)$/i.test(f.name) || f.type === 'image/svg+xml');
    if (files.length) importFiles(files); else toast(T('toast.onlySvgDxf'));
  });

  // ---------- undo / redo ----------
  // A stack of snapshots of the app state that the user builds: parts (items), groups, import sources, sheets,
  // settings and the Previous-nests list. The geometry arrays of an item (outer, holes, extras, texts) are never
  // changed in place (every rebuild makes new arrays), so snapshots share them; everything that is edited in
  // place (sheet zones, orientation, import sources) is copied. The nesting result, the view, the display units
  // and the order of panels are not part of it. commit(label, key?) is called after each user change: it takes
  // a snapshot, skips it if nothing changed, and joins quick repeated edits with the same key into one step.
  const HIST_MAX = 50, COALESCE_MS = 600;
  const hist = { stack: [], idx: -1, key: null, at: 0 };
  const jclone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const cloneItem = (it) => {
    const c = Object.assign({}, it);
    if (it.keepouts) c.keepouts = jclone(it.keepouts);
    if (it.fixtures) c.fixtures = jclone(it.fixtures);
    if (it.orient) c.orient = Object.assign({}, it.orient);
    return c;
  };
  const copySrc = (s) => Object.assign({}, s, { hist: (s.hist || []).slice(), opts: Object.assign({}, s.opts) });
  const snapSettings = (of) => { const s = jclone(of || settings); delete s.units; return s; };
  function takeSnap(label, undoBest) {
    return Object.assign(snapOf(liveState()), {
      label, undoBest: undoBest || null, job: activeJob.id,
      jobs: jobs.map((j) => ({ id: j.id, n: j.n, name: j.name, state: j === activeJob ? null : j.snap })),
    });
  }
  // the parts, sheets and settings of one job, copied so that later edits do not reach the copy
  function snapOf(l) {
    return {
      items: l.items.map(cloneItem),
      groups: l.groups.map((g) => Object.assign({}, g)),
      sources: l.sources.map(([id, s]) => [id, copySrc(s)]),
      rect: jclone(l.rect), locks: jclone(l.locks || []), settings: snapSettings(l.settings), prev: l.prev.slice(),
    };
  }
  const liveState = () => ({ items, groups: [...groups.values()], sources: [...sources], rect: rectSheets, locks, settings: Object.assign({}, settings), prev: prevNests.slice() });
  const stateOf = (s, id) => (s.job === id ? s : (s.jobs.find((j) => j.id === id) || {}).state);
  const sameJobs = (a, b) => a.jobs.length === b.jobs.length && a.jobs.every((j, i) => j.id === b.jobs[i].id && j.name === b.jobs[i].name)
    && a.jobs.every((j) => { const x = stateOf(a, j.id), y = stateOf(b, j.id); return x === y || sameSnap(x, y); });
  const TRANSIENT = new Set(['placed', 'fitWhy', 'fitTurn', 'fitAngles', 'oriOpen', 'fresh']); // derived or display-only
  const GEOMETRY = new Set(['outer', 'holes', 'extras', 'texts', 'curves', 'layers']);
  const jeq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function sameItem(a, b) {
    for (const k of new Set(Object.keys(a).concat(Object.keys(b)))) {
      if (TRANSIENT.has(k) || a[k] === b[k]) continue;
      if (GEOMETRY.has(k) || typeof a[k] !== 'object' || typeof b[k] !== 'object' || !a[k] || !b[k] || !jeq(a[k], b[k])) return false;
    }
    return true;
  }
  function sameSrc(a, b) {
    return a.raw === b.raw && a.name === b.name && a.hist.length === b.hist.length && a.hist.every((h, i) => h === b.hist[i]) && jeq(a.opts, b.opts) && a.gapTol === b.gapTol && !!a.optsAsked === !!b.optsAsked;
  }
  function sameSnap(a, b) {
    if (a.items.length !== b.items.length || a.groups.length !== b.groups.length || a.sources.length !== b.sources.length || a.prev.length !== b.prev.length) return false;
    if (!a.items.every((x, i) => sameItem(x, b.items[i]))) return false;
    if (!a.groups.every((g, i) => g.id === b.groups[i].id && g.name === b.groups[i].name && g.mult === b.groups[i].mult)) return false;
    if (!a.sources.every(([id, s], i) => id === b.sources[i][0] && sameSrc(s, b.sources[i][1]))) return false;
    if (!a.prev.every((p, i) => p === b.prev[i])) return false;
    return jeq(a.rect, b.rect) && jeq(a.locks, b.locks) && jeq(a.settings, b.settings);
  }
  // byHand: {before, after}: the results before and after parts were moved by hand
  function commit(label, key, undoBest, byHand) {
    const s = takeSnap(label, undoBest);
    if (byHand) s.byHand = byHand;
    const cur = hist.stack[hist.idx];
    if (cur && sameJobs(cur, s) && !undoBest && !byHand) return;
    const now = Date.now();
    if (cur && key && key === hist.key && now - hist.at < COALESCE_MS && hist.idx > 0 && hist.idx === hist.stack.length - 1) {
      hist.stack[hist.idx] = s; // the same field edited again: one step
      if (sameJobs(hist.stack[hist.idx - 1], s)) { hist.stack.pop(); hist.idx--; hist.key = null; } // edited back to where it was
    } else {
      hist.stack.length = hist.idx + 1; // a new change ends the redo chain
      hist.stack.push(s);
      if (hist.stack.length > HIST_MAX) hist.stack.shift();
      hist.idx = hist.stack.length - 1;
      hist.key = key || null;
    }
    hist.at = now;
    updateUndoButtons();
    if (run) scheduleRebase();
  }
  function applySnap(s) {
    cancelDistribute(); closeEditor();
    const oriOpen = new Map(items.map((x) => [x.id, x.oriOpen]));
    items = s.items.map((x) => { const c = cloneItem(x); c.oriOpen = oriOpen.get(c.id); return c; });
    const old = new Map(groups); groups.clear();
    for (const g of s.groups) { const c = Object.assign({}, g), o = old.get(g.id); if (o) { c.open = o.open; c.oriOpen = o.oriOpen; } groups.set(c.id, c); }
    sources.clear();
    for (const [id, src] of s.sources) sources.set(id, copySrc(src));
    rectSheets = jclone(s.rect); locks = jclone(s.locks || []);
    Object.assign(settings, jclone(s.settings));
    for (const p of prevNests) if (p.bookKey && !s.prev.includes(p) && !activeJob.bookKey) { activeJob.bookKey = p.bookKey; activeJob.bookParts = p.bookParts; }
    prevNests.length = 0; prevNests.push(...s.prev);
    for (const f of fields) if (f !== 'units') showField(f);
    renderPrev();
    renderLists(); // also schedules the fit check
    updatePlaced();
    if (best) recomputeCuts(); else updateCutInfo();
    updateSteps();
  }
  // put a kept result back on screen (undo of Clear / Nest leftovers) or take it away (redo)
  function showBest(b, keepView) {
    if (b) b.layout = Locks.full(b.layout, b.job);
    best = b;
    $('btnList').disabled = $('btnSVG').disabled = $('btnDXF').disabled = $('btnReport').disabled = !b;
    if (b) {
      computeCuts(b);
      drawLayout(b.layout, b.lookup, false, keepView);
      $('stats').hidden = false; $('empty').hidden = true;
      const total = b.job.total;
      $('stPlaced').textContent = `${total - b.layout.unplaced.length}/${total}`;
      $('stSheets').textContent = Series.count(b.layout);
      $('stUtil').textContent = utilisation(b.layout);
      bestStatus = () => T('status.best', { s: summary(b.layout, b) }) + foundBy(b.layout) + sparrowFocus();
      setStatus(bestStatus);
      paintFoundBy();
    } else { $('scene').innerHTML = ''; shownLayout = null; $('stats').hidden = true; }
    updatePlaced(); updateCutInfo(); updateDistribute();
  }
  function undo() {
    if (run) { toast(T('toast.pauseShort')); return; }
    if (hist.idx <= 0) { toast(T('toast.nothingUndo')); return; }
    const was = hist.stack[hist.idx];
    hist.idx--; hist.key = null;
    applyHist(hist.stack[hist.idx], was.job);
    if (was.undoBest && !best) showBest(was.undoBest);
    if (was.byHand && best === was.byHand.after) showBest(was.byHand.before, true); // (not when the search found something better since)
    updateUndoButtons();
    toast(T('toast.undone', { label: labelText(was.label) }));
  }
  function redo() {
    if (run) { toast(T('toast.pauseShort')); return; }
    if (hist.idx >= hist.stack.length - 1) { toast(T('toast.nothingRedo')); return; }
    hist.idx++; hist.key = null;
    const now = hist.stack[hist.idx];
    applyHist(now, now.job);
    if (now.undoBest && best === now.undoBest) showBest(null);
    if (now.byHand && best === now.byHand.before) showBest(now.byHand.after, true);
    updateUndoButtons();
    toast(T('toast.redone', { label: labelText(now.label) }));
  }
  function updateUndoButtons() {
    const u = $('btnUndo'), r = $('btnRedo');
    if (!u || !r) return;
    const mod = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl+';
    const canU = hist.idx > 0, canR = hist.idx < hist.stack.length - 1;
    u.disabled = !canU || !!run; r.disabled = !canR || !!run;
    const redoKey = mod + (mod === '⌘' ? 'Shift+Z' : 'Y');
    u.title = run ? T('hist.undo.run') : canU ? T('hist.undo.title', { label: labelText(hist.stack[hist.idx].label), key: mod + 'Z' }) : T('hist.undo.none', { key: mod + 'Z' });
    r.title = run ? T('hist.redo.run') : canR ? T('hist.redo.title', { label: labelText(hist.stack[hist.idx + 1].label), key: redoKey }) : T('hist.redo.none', { key: redoKey });
  }
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const k = (e.key || '').toLowerCase();
    const isUndo = k === 'z' && !e.shiftKey, isRedo = k === 'y' || (k === 'z' && e.shiftKey);
    if (!isUndo && !isRedo) return;
    const t = e.target, tag = t && t.tagName;
    // typing fields keep the browser's own undo; so do the dialogs and the sheet editor
    if (tag === 'SELECT' || tag === 'TEXTAREA' || t && t.isContentEditable || (tag === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range'].includes(t.type))) return;
    if (SheetEditor.isOpen() || [...document.querySelectorAll('.gm-back')].some((d) => !d.hidden)) return;
    e.preventDefault();
    if (isUndo) undo(); else redo();
  });

  window.NestApp = { jobs: () => jobs, openJob: (id) => openJob(jobs.find((j) => j.id === id)), newJob, splitJobs, moveItems, startBatch, get batch() { return batch; }, get activeJob() { return activeJob; }, sheets: () => rectSheets, addSheet: (r) => { rectSheets.push(Object.assign({ id: 'r' + Date.now(), qty: 1, grain: null, koMode: 'none' }, r)); renderLists(); commit(HL('hist.addSheet')); }, importText, start, stop: pause, pause, resume, undo, redo, commit, buildJob, jobSig,
    get best() { return best; }, get run() { return run; }, get paused() { return paused; }, get canResume() { return canResume(); },
    toast, history: () => ({ idx: hist.idx, labels: hist.stack.map((s) => s.label) }), items: () => items, renderLists, settings, Units,
    // load an example by its EXAMPLES key (meccano, meccano50, crosses, parts, chair, puzzle, brackets, shelfKit, frames, gussets, slanted, chairLegs, leftovers, connectors, hornby, rounded, clock, jigsaw);
    // the promise resolves once the parts are in the list
    setSheets: (list) => { rectSheets = list.map((r, i) => Object.assign({ id: 'r' + (i + 1), qty: 1, grain: null, koMode: 'none' }, r)); renderLists(); },
    loadExample: (key) => (EXAMPLES[key] ? loadExample(EXAMPLES[key].file, EXAMPLES[key]) : Promise.reject(new Error('unknown example ' + key))),
    examples: () => Object.keys(EXAMPLES) };
  if (Units.isInch()) { // the add-sheet form starts at 1000 × 500 mm
    const f = $('addSheet');
    f.w.value = Units.inp(1000, 2); f.h.value = Units.inp(500, 2);
  }
  // ---------- language ----------
  const langBtns = [...document.querySelectorAll('.lang-toggle [data-lang]')];
  function paintLangToggle() { for (const b of langBtns) { const on = b.dataset.lang === I18n.lang; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); } }
  for (const b of langBtns) b.addEventListener('click', () => { if (b.dataset.lang !== I18n.lang) I18n.set(b.dataset.lang); });
  // everything the app writes itself is drawn again; nothing about the nesting or the undo history changes
  function relang() {
    document.title = T('page.title');
    const md = document.querySelector('meta[name=description]'); if (md) md.setAttribute('content', T('page.description'));
    $('cores').textContent = cores;
    for (const [og, k] of stdGroups) og.label = T(k);
    paintLangToggle();
    Units.applyLabels(document);
    for (const k of Object.keys(LEN_FIELDS)) showField(k); // the "auto" placeholder
    drawRestart();
    renderLists(true);
    renderPrev();
    updateCutInfo();
    updateDistribute(); // also the steps, the Start / Pause buttons and the undo tooltips
    updateUndoButtons();
    updateStats();
    actPoke();
    if (statusFn) $('status').title = $('status').textContent = statusFn();
    if (shownLayout && shownLookup) drawLayout(shownLayout, shownLookup, false, true);
    if (hand) hand.redraw();
    if (SheetEditor.isOpen() && SheetEditor.refreshUnits) SheetEditor.refreshUnits();
  }
  if (window.I18n) { I18n.onChange(relang); I18n.apply(document); }
  document.title = T('page.title');
  { const md = document.querySelector('meta[name=description]'); if (md) md.setAttribute('content', T('page.description')); }
  $('cores').textContent = cores;
  paintLangToggle();
  setStatus(dropStatus);
  Units.applyLabels(document);
  renderLists();
  commit(HL('hist.start')); // the first state: what undo goes back to
  // ?package=<url>: reopen a debug package (relative to the app, e.g. debug/nest-debug-20261213-124953.zip)
  if (typeof location !== 'undefined' && location.search) {
    const pkg = new URLSearchParams(location.search).get('package');
    if (pkg) openDebugPackage(pkg);
    else {
      // ?example=<name>: any key of EXAMPLES (staircase, meccano, chair, puzzle, ...)
      const ex = new URLSearchParams(location.search).get('example');
      if (ex && Object.prototype.hasOwnProperty.call(EXAMPLES, ex)) loadEx(ex)();
    }
  }
  // The staircase drawings are private and not published: hide that choice where its file is missing (e.g. the public site).
  if (typeof fetch !== 'undefined') {
    fetch('examples/' + EXAMPLES.staircase.file, { method: 'HEAD' }).then((r) => {
      if (r.ok) return;
      const opt = document.querySelector('#exampleMore option[value="staircase"]');
      if (opt) opt.remove();
    }).catch(() => {});
  }
})();
