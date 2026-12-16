/* UI: import, part/sheet lists, settings, worker pool + GA driver, live view, export. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const SVGNS = 'http://www.w3.org/2000/svg';
  const cores = navigator.hardwareConcurrency || 4;

  // ---------- state ----------
  const DEFAULTS = {
    spacing: 2, margin: 5, rotations: 4, placement: 'gravity', trueShape: true, partInPart: true, allRotations: false,
    workers: Math.max(1, Math.min(cores - 1, 8)), population: 10, mutation: 10, tolerance: 0.3, svgUnits: '0.2645833333',
    merge: true, live: true,
  };
  let settings = Object.assign({}, DEFAULTS);
  try { Object.assign(settings, JSON.parse(localStorage.getItem('nest.settings') || '{}')); } catch (e) { /* ignore */ }
  let items = [];   // imported shapes: {id, name, outer, holes, extras, w, h, area, qty, isSheet, color}
  let rectSheets = [{ id: 'r1', w: 1000, h: 500, qty: 1 }];
  try { const rs = JSON.parse(localStorage.getItem('nest.rectSheets') || 'null'); if (Array.isArray(rs)) rectSheets = rs; } catch (e) { /* ignore */ }
  let nextId = 1;
  let run = null;   // running job
  let best = null;  // {layout, lookup}

  const colorFor = (i) => `hsl(${(i * 137.508) % 360},62%,${62 + (i % 3) * 6}%)`;

  // ---------- settings UI ----------
  const fields = ['spacing', 'margin', 'rotations', 'placement', 'trueShape', 'partInPart', 'allRotations', 'workers', 'population', 'mutation', 'tolerance', 'svgUnits', 'merge', 'live'];
  for (const f of fields) {
    const el = $(f);
    if (el.type === 'checkbox') el.checked = !!settings[f]; else el.value = settings[f];
    el.addEventListener('change', () => {
      settings[f] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? parseFloat(el.value) : el.value;
      localStorage.setItem('nest.settings', JSON.stringify(settings));
      if (run && !['live', 'svgUnits', 'merge'].includes(f)) toast('Settings change applies when you start nesting again.');
    });
  }
  $('cores').textContent = cores;

  // ---------- import ----------
  function readFile(file) {
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsText(file); });
  }

  async function importFiles(files) {
    let added = 0, msgs = [];
    for (const file of files) {
      try {
        const text = await readFile(file);
        const n = importText(file.name, text);
        added += n.parts;
        if (n.dropped) msgs.push(`${n.dropped} open line(s) outside any shape ignored in ${file.name}`);
        if (!n.parts) msgs.push(`No closed shapes found in ${file.name}`);
      } catch (e) {
        console.error(e);
        msgs.push(`Could not read ${file.name}: ${e.message}`);
      }
    }
    renderLists();
    toast([`Imported ${added} part type${added === 1 ? '' : 's'}.`].concat(msgs).join(' '));
  }

  function importText(name, text) {
    const isDXF = /\.dxf$/i.test(name) || (!/<svg/i.test(text.slice(0, 2000)) && /SECTION/.test(text.slice(0, 5000)));
    const tol = 0.05;
    const raw = isDXF ? parseDXF(text, { tolerance: tol }) : parseSVG(text, { tolerance: tol, unitlessMM: parseFloat(settings.svgUnits) });
    const r = Shapes.buildParts(raw.contours, { joinTolerance: 0.05 });
    let parts = r.parts;
    if (settings.merge) parts = Shapes.mergeIdentical(parts); else parts.forEach((p) => (p.qty = 1));
    const base = name.replace(/\.(svg|dxf)$/i, '');
    parts.forEach((p, i) => addItem(p, parts.length > 1 ? `${base} #${i + 1}` : base));
    return { parts: parts.length, dropped: r.droppedOpen };
  }

  function addItem(p, name) {
    const id = nextId++;
    items.push({ id, name, outer: p.outer, holes: p.holes, extras: p.extras, w: p.w, h: p.h, area: p.area, qty: p.qty || 1, isSheet: false, color: colorFor(id) });
  }

  // Split a part into the shapes inside it (e.g. when a frame/border was drawn around everything)
  function explode(item) {
    const contours = item.holes.map((h) => ({ pts: h, closed: true })).concat(item.extras);
    const r = Shapes.buildParts(contours, { joinTolerance: 0.05 });
    let parts = settings.merge ? Shapes.mergeIdentical(r.parts) : r.parts;
    if (!parts.length) { toast('Nothing inside this shape to separate.'); return; }
    const idx = items.indexOf(item);
    items.splice(idx, 1);
    parts.forEach((p, i) => { p.qty = (p.qty || 1) * item.qty; addItem(p, `${item.name}.${i + 1}`); });
    renderLists();
    toast(`Separated into ${parts.length} part type(s). The outer outline was removed.`);
  }

  // ---------- lists ----------
  function ringsPath(rings) { return rings.map((r) => 'M' + r.map((p) => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('L') + 'Z').join(''); }
  function thumb(it) {
    const pad = Math.max(it.w, it.h) * 0.06;
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('class', 'thumb');
    s.setAttribute('viewBox', `${-pad} ${-pad} ${it.w + 2 * pad} ${it.h + 2 * pad}`);
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', ringsPath([it.outer].concat(it.holes)));
    p.setAttribute('fill', it.isSheet ? '#dfe4ea' : it.color);
    p.setAttribute('fill-rule', 'evenodd');
    p.setAttribute('stroke', '#333'); p.setAttribute('vector-effect', 'non-scaling-stroke'); p.setAttribute('stroke-width', '0.6');
    s.appendChild(p);
    return s;
  }

  function renderLists() {
    const pl = $('parts');
    pl.innerHTML = '';
    let total = 0;
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'item' + (it.qty > 0 ? '' : ' off');
      row.appendChild(thumb(it));
      const nm = document.createElement('div');
      nm.className = 'name';
      nm.innerHTML = `<div title="${esc(it.name)}">${esc(it.name)}</div><small>${it.w.toFixed(1)} × ${it.h.toFixed(1)} mm${it.holes.length ? ` · ${it.holes.length} hole${it.holes.length > 1 ? 's' : ''}` : ''}${it.extras.length ? ` · +${it.extras.length} inner` : ''}</small>`;
      row.appendChild(nm);
      const q = document.createElement('input');
      q.type = 'number'; q.min = 0; q.value = it.qty; q.className = 'qty'; q.title = 'Quantity';
      q.addEventListener('change', () => { it.qty = Math.max(0, parseInt(q.value, 10) || 0); renderLists(); });
      row.appendChild(q);
      const sl = document.createElement('label');
      sl.title = 'Use this shape as a sheet to nest into';
      const sc = document.createElement('input'); sc.type = 'checkbox'; sc.checked = it.isSheet;
      sc.addEventListener('change', () => { it.isSheet = sc.checked; renderLists(); });
      sl.append(sc, 'Sheet');
      row.appendChild(sl);
      const menu = document.createElement('div');
      menu.className = 'row';
      if (it.holes.length || it.extras.length) {
        const ex = document.createElement('button'); ex.className = 'icon'; ex.textContent = '⇲'; ex.title = 'Separate: turn the shapes inside this outline into their own parts (use when a frame was drawn around everything)';
        ex.addEventListener('click', () => explode(it));
        menu.appendChild(ex);
      }
      const del = document.createElement('button'); del.className = 'icon'; del.textContent = '×'; del.title = 'Remove';
      del.addEventListener('click', () => { items = items.filter((x) => x !== it); renderLists(); });
      menu.appendChild(del);
      row.appendChild(menu);
      if (it.isSheet) row.style.background = '#f1f5fb';
      pl.appendChild(row);
      if (!it.isSheet) total += it.qty;
    }
    $('partCount').textContent = items.length ? `(${total} pcs)` : '';
    $('dropHint').hidden = items.length > 0;
    $('empty').hidden = items.length > 0 || !!best;

    const sl = $('sheets');
    sl.innerHTML = '';
    for (const r of rectSheets) {
      const row = document.createElement('div');
      row.className = 'item';
      const t = { w: r.w, h: r.h, outer: [[0, 0], [r.w, 0], [r.w, r.h], [0, r.h]], holes: [], isSheet: true };
      row.appendChild(thumb(t));
      const dims = document.createElement('div');
      dims.className = 'sheet-dims';
      const wI = numInput(r.w, (v) => { r.w = v; saveSheets(); renderLists(); });
      const hI = numInput(r.h, (v) => { r.h = v; saveSheets(); renderLists(); });
      dims.append(wI, '×', hI, 'mm');
      row.appendChild(dims);
      const q = numInput(r.qty, (v) => { r.qty = Math.max(0, Math.round(v)); saveSheets(); });
      q.className = 'qty'; q.min = 0; q.title = 'Number of sheets available';
      row.appendChild(q);
      row.appendChild(document.createElement('span'));
      const del = document.createElement('button'); del.className = 'icon'; del.textContent = '×'; del.title = 'Remove sheet';
      del.addEventListener('click', () => { rectSheets = rectSheets.filter((x) => x !== r); saveSheets(); renderLists(); });
      row.appendChild(del);
      sl.appendChild(row);
    }
    for (const it of items.filter((x) => x.isSheet)) {
      const row = document.createElement('div');
      row.className = 'item';
      row.appendChild(thumb(it));
      const nm = document.createElement('div'); nm.className = 'name';
      nm.innerHTML = `<div>${esc(it.name)}</div><small>shape sheet · ${it.w.toFixed(0)} × ${it.h.toFixed(0)} mm</small>`;
      row.appendChild(nm);
      const q = numInput(it.qty, (v) => { it.qty = Math.max(0, Math.round(v)); renderLists(); });
      q.className = 'qty'; row.appendChild(q);
      row.appendChild(document.createElement('span'));
      const un = document.createElement('button'); un.className = 'icon'; un.textContent = '×'; un.title = 'Use as a part again';
      un.addEventListener('click', () => { it.isSheet = false; renderLists(); });
      row.appendChild(un);
      sl.appendChild(row);
    }
    if (!rectSheets.length && !items.some((x) => x.isSheet)) sl.innerHTML = '<div class="hint">No sheets yet: add one below or mark a shape as a sheet.</div>';
  }
  function numInput(v, cb) {
    const i = document.createElement('input'); i.type = 'number'; i.min = 0; i.step = 'any'; i.value = v;
    i.addEventListener('change', () => { const n = parseFloat(i.value); if (n >= 0) cb(n); });
    return i;
  }
  function saveSheets() { localStorage.setItem('nest.rectSheets', JSON.stringify(rectSheets)); }
  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  $('addSheet').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.target;
    const w = parseFloat(f.w.value), h = parseFloat(f.h.value), q = parseInt(f.q.value, 10) || 1;
    if (!(w > 0 && h > 0)) return;
    rectSheets.push({ id: 'r' + Date.now(), w, h, qty: q });
    saveSheets(); renderLists();
  });

  // ---------- nesting run ----------
  function buildJob() {
    const partItems = items.filter((x) => !x.isSheet && x.qty > 0);
    const sheetDefs = [];
    for (const r of rectSheets) if (r.qty > 0 && r.w > 0 && r.h > 0) sheetDefs.push({ name: `${r.w} × ${r.h}`, rings: [[[0, 0], [r.w, 0], [r.w, r.h], [0, r.h]]], w: r.w, h: r.h, qty: r.qty, area: r.w * r.h });
    for (const it of items) if (it.isSheet && it.qty > 0) sheetDefs.push({ name: it.name, rings: [it.outer].concat(it.holes), w: it.w, h: it.h, qty: it.qty, area: it.area });
    if (!partItems.length) throw new Error('Add some parts first (drop SVG or DXF files).');
    if (!sheetDefs.length) throw new Error('Add at least one sheet.');
    const types = partItems.map((it) => ({ rings: [it.outer].concat(it.holes), area: it.area }));
    const sheets = sheetDefs.map((s) => ({ rings: s.rings, area: s.area, bbW: s.w, bbH: s.h }));
    const queue = [];
    sheetDefs.forEach((s, i) => { for (let k = 0; k < s.qty; k++) queue.push(i); });
    const instances = [];
    let id = 0;
    partItems.forEach((it, t) => { for (let k = 0; k < it.qty; k++) instances.push({ id: id++, t, area: it.area }); });
    const lookup = {
      part: (t) => partItems[t],
      sheet: (i) => sheetDefs[i],
    };
    const cfg = {
      spacing: +settings.spacing || 0, margin: +settings.margin || 0, rotations: Math.max(1, settings.rotations | 0),
      trueShape: settings.trueShape, partInPart: settings.partInPart, tolerance: Math.max(0, +settings.tolerance || 0),
      placement: settings.placement, allRotations: settings.allRotations,
    };
    return { types, sheets, queue, instances, lookup, cfg, partItems, sheetDefs };
  }

  function start() {
    let job;
    try { job = buildJob(); } catch (e) { toast(e.message); return; }
    stop();
    const nWorkers = Math.max(1, Math.min(64, settings.workers | 0));
    const ga = new GA(job.instances, { rotations: job.cfg.rotations, population: settings.population, mutation: settings.mutation });
    run = { job, ga, workers: [], t0: performance.now(), evaluated: 0, jobSeq: 0, pending: new Map(), timer: null, userView: false,
      gaBest: Infinity, compactQueue: null, compacting: false, compactions: 0 };
    best = null;
    viewFitted = false;
    const data = { types: job.types, sheets: job.sheets, cfg: job.cfg };
    for (let i = 0; i < nWorkers; i++) {
      const w = new Worker('js/nest-worker.js');
      w.busy = false;
      w.index = i;
      w.onmessage = (e) => onWorkerMessage(w, e.data);
      w.onerror = (e) => { console.error(e); toast('Worker error: ' + (e.message || 'see console')); };
      w.postMessage({ type: 'init', data });
      run.workers.push(w);
    }
    $('btnStart').hidden = true; $('btnStop').hidden = false;
    $('stats').hidden = false; $('empty').hidden = true;
    run.timer = setInterval(updateStats, 500);
    setStatus(`Nesting ${job.instances.length} parts with ${nWorkers} thread${nWorkers > 1 ? 's' : ''}…`);
    pump();
  }

  function stop() {
    if (!run) return;
    for (const w of run.workers) w.terminate();
    clearInterval(run.timer);
    updateStats();
    run = null;
    $('btnStart').hidden = false; $('btnStop').hidden = true;
    $('progress').firstChild.style.width = '0';
    if (best) setStatus(`Stopped. Best: ${summary(best.layout)}`);
  }

  function pump() {
    if (!run) return;
    const pop = run.ga.population;
    // compaction of the newest GA best gets priority on one worker
    if (run.compactQueue && !run.compacting) {
      const w = run.workers.find((x) => !x.busy);
      if (w) {
        w.busy = true; run.compacting = true;
        const layout = run.compactQueue; run.compactQueue = null;
        const n = run.job.instances.length;
        w.postMessage({ type: 'compact', job: ++run.jobSeq, layout, sheetQueue: run.job.queue, budget: Math.min(10000, 1500 + 60 * n) });
      }
    }
    for (const w of run.workers) {
      if (w.busy) continue;
      const ind = pop.find((p) => p.fitness === undefined && !p.running);
      if (!ind) break;
      ind.running = true;
      w.busy = true;
      const jobId = ++run.jobSeq;
      run.pending.set(jobId, ind);
      const order = ind.order.map((id) => ({ id, t: run.job.instances[id].t, r: ind.rot[id] || 0 }));
      w.postMessage({ type: 'eval', job: jobId, order, sheetQueue: run.job.queue, live: settings.live && !best && w.index === 0 });
    }
    const done = pop.filter((p) => p.fitness !== undefined).length;
    $('progress').firstChild.style.width = ((done / pop.length) * 100).toFixed(1) + '%';
    if (done === pop.length) {
      run.ga.next();
      pump();
    }
  }

  function onWorkerMessage(w, m) {
    if (!run) return;
    if (m.type === 'partial') {
      if (!best) drawLayout(m.layout, run.job.lookup, true);
      return;
    }
    if (m.type === 'improve' || m.type === 'compacted') {
      if (m.result) offerBest(m.result);
      if (m.error) console.error(m.error);
      if (m.type === 'compacted') { w.busy = false; run.compacting = false; run.compactions++; pump(); }
      return;
    }
    if (m.type === 'error') { console.error(m.message); toast('Nesting error: ' + m.message.split('\n')[0]); }
    if (m.type === 'result' || m.type === 'error') {
      w.busy = false;
      const ind = run.pending.get(m.job);
      run.pending.delete(m.job);
      if (ind) {
        ind.running = false;
        ind.fitness = m.type === 'result' ? m.result.fitness : Infinity;
        run.evaluated++;
        if (m.type === 'result') {
          offerBest(m.result);
          if (m.result.fitness < run.gaBest - 1e-9) { run.gaBest = m.result.fitness; run.compactQueue = m.result; }
        }
      }
      pump();
    }
  }

  function offerBest(layout) {
    if (best && layout.fitness >= best.layout.fitness - 1e-9) return;
    best = { layout, lookup: run.job.lookup, job: run.job };
    drawLayout(layout, run.job.lookup, false);
    $('btnSVG').disabled = $('btnDXF').disabled = false;
    setStatus('Best so far: ' + summary(layout));
  }

  function summary(layout) {
    const total = best ? best.job.instances.length : 0;
    const placed = total - layout.unplaced.length;
    return `${placed}/${total} parts on ${layout.sheets.length} sheet${layout.sheets.length === 1 ? '' : 's'}, ${utilisation(layout)} material use`;
  }

  function utilisation(layout) {
    const lk = best ? best.lookup : run.job.lookup;
    let parts = 0, sheets = 0;
    layout.sheets.forEach((s, i) => {
      const sh = lk.sheet(s.si);
      let a = 0;
      for (const p of s.placements) a += lk.part(p.t).area;
      parts += a;
      // last sheet only counts the used length (in gravity direction) so the number is meaningful
      if (i === layout.sheets.length - 1 && settings.placement !== 'box') {
        const frac = settings.placement === 'gravity-y' ? (s.bbMM.maxY) / sh.h : (s.bbMM.maxX) / sh.w;
        sheets += sh.area * Math.min(1, Math.max(frac, 0.0001));
      } else sheets += sh.area;
    });
    return sheets ? ((parts / sheets) * 100).toFixed(1) + '%' : '–';
  }

  function updateStats() {
    if (!run) return;
    $('stGen').textContent = run.ga.generation + 1;
    $('stEval').textContent = run.evaluated;
    $('stTime').textContent = fmtTime((performance.now() - run.t0) / 1000);
    if (best) {
      const total = run.job.instances.length;
      $('stPlaced').textContent = `${total - best.layout.unplaced.length}/${total}`;
      $('stSheets').textContent = best.layout.sheets.length;
      $('stUtil').textContent = utilisation(best.layout);
    }
  }
  const fmtTime = (s) => (s < 60 ? Math.floor(s) + 's' : Math.floor(s / 60) + 'm ' + String(Math.floor(s % 60)).padStart(2, '0') + 's');

  // ---------- drawing ----------
  let viewFitted = false;
  let viewBox = { x: 0, y: 0, w: 1000, h: 600 };
  const GAP = 40;

  function sheetOffsets(layout, lookup) {
    const offs = [];
    let x = 0;
    for (const s of layout.sheets) { offs.push(x); x += lookup.sheet(s.si).w + GAP; }
    return { offs, width: Math.max(1, x - GAP), height: Math.max(1, ...layout.sheets.map((s) => lookup.sheet(s.si).h)) };
  }

  function drawLayout(layout, lookup, partial) {
    const scene = $('scene'), defs = $('defs');
    scene.innerHTML = '';
    defs.innerHTML = '';
    const used = new Set();
    for (const s of layout.sheets) for (const p of s.placements) used.add(p.t);
    for (const t of used) {
      const it = lookup.part(t);
      const g = document.createElementNS(SVGNS, 'g');
      g.id = 'pt' + t;
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', ringsPath([it.outer].concat(it.holes)));
      p.setAttribute('class', 'part-shape');
      p.setAttribute('fill', it.color);
      g.appendChild(p);
      if (it.extras.length) {
        const e = document.createElementNS(SVGNS, 'path');
        e.setAttribute('d', it.extras.map((x) => 'M' + x.pts.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L') + (x.closed ? 'Z' : '')).join(''));
        e.setAttribute('class', 'part-extra');
        g.appendChild(e);
      }
      defs.appendChild(g);
    }
    const { offs, width, height } = sheetOffsets(layout, lookup);
    // also draw the sheets that have not been used yet in a live preview? keep it to used sheets
    layout.sheets.forEach((s, i) => {
      const sh = lookup.sheet(s.si);
      const g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('transform', `translate(${offs[i]} 0)`);
      const sp = document.createElementNS(SVGNS, 'path');
      sp.setAttribute('d', ringsPath(sh.rings));
      sp.setAttribute('class', 'sheet-shape');
      sp.setAttribute('fill-rule', 'evenodd');
      g.appendChild(sp);
      const lbl = document.createElementNS(SVGNS, 'text');
      lbl.setAttribute('x', 0); lbl.setAttribute('y', -8);
      lbl.setAttribute('class', 'sheet-label');
      lbl.setAttribute('font-size', Math.min(sh.w / 9, Math.max(width, height) * 0.018));
      lbl.textContent = `Sheet ${i + 1} · ${s.placements.length} part${s.placements.length === 1 ? '' : 's'}`;
      g.appendChild(lbl);
      for (const p of s.placements) {
        const u = document.createElementNS(SVGNS, 'use');
        u.setAttribute('href', '#pt' + p.t);
        u.setAttribute('transform', `translate(${p.x} ${p.y}) rotate(${p.angle})`);
        g.appendChild(u);
      }
      scene.appendChild(g);
    });
    if (!viewFitted || !run || !run.userView) { fit(width, height); viewFitted = true; }
  }

  function fit(w, h) {
    if (w === undefined) {
      if (!best) return;
      const o = sheetOffsets(best.layout, best.lookup); w = o.width; h = o.height;
    }
    const el = $('view');
    const ar = el.clientWidth / Math.max(1, el.clientHeight);
    const pad = Math.max(w, h) * 0.04;
    let vw = w + 2 * pad, vh = h + 2 * pad + Math.max(w, h) * 0.06;
    if (vw / vh < ar) vw = vh * ar; else vh = vw / ar;
    viewBox = { x: w / 2 - vw / 2, y: h / 2 - vh / 2 - Math.max(w, h) * 0.02, w: vw, h: vh };
    applyView();
  }
  function applyView() { $('view').setAttribute('viewBox', `${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`); }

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
    el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, vb: Object.assign({}, viewBox) }; el.setPointerCapture(e.pointerId); el.classList.add('panning'); });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const r = el.getBoundingClientRect();
      viewBox.x = drag.vb.x - ((e.clientX - drag.x) / r.width) * viewBox.w;
      viewBox.y = drag.vb.y - ((e.clientY - drag.y) / r.height) * viewBox.h;
      applyView();
      if (run) run.userView = true;
    });
    const end = () => { drag = null; el.classList.remove('panning'); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => { if (best && !(run && run.userView)) fit(); });
  })();
  $('btnFit').addEventListener('click', () => { if (run) run.userView = false; fit(); });

  // ---------- export ----------
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $('btnSVG').addEventListener('click', () => { if (best) download('nested.svg', Exporter.toSVG(best.layout, best.lookup, { gap: GAP }), 'image/svg+xml'); });
  $('btnDXF').addEventListener('click', () => { if (best) download('nested.dxf', Exporter.toDXF(best.layout, best.lookup, { gap: GAP }), 'application/dxf'); });

  // ---------- misc UI ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4500);
  }
  function setStatus(s) { $('status').textContent = s; }

  $('btnStart').addEventListener('click', start);
  $('btnStop').addEventListener('click', stop);
  $('btnOpen').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', (e) => { importFiles([...e.target.files]); e.target.value = ''; });
  $('btnClear').addEventListener('click', () => { stop(); items = []; best = null; $('scene').innerHTML = ''; $('stats').hidden = true; $('btnSVG').disabled = $('btnDXF').disabled = true; renderLists(); setStatus('Cleared.'); });
  async function loadExample() {
    try {
      const r = await fetch('examples/demo-parts.svg');
      const text = await r.text();
      const n = importText('demo-parts.svg', text);
      renderLists();
      toast(`Loaded ${n.parts} example part types. Press Start nesting.`);
    } catch (e) { toast('Could not load the example: ' + e.message); }
  }
  $('btnExample').addEventListener('click', loadExample);
  $('btnExample2').addEventListener('click', loadExample);

  // drag & drop anywhere
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; $('dropOverlay').hidden = false; } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropOverlay').hidden = true; });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0; $('dropOverlay').hidden = true;
    const files = [...(e.dataTransfer ? e.dataTransfer.files : [])].filter((f) => /\.(svg|dxf)$/i.test(f.name) || f.type === 'image/svg+xml');
    if (files.length) importFiles(files); else toast('Only .svg and .dxf files can be imported.');
  });

  window.NestApp = { importText, start, stop, buildJob, get best() { return best; }, get run() { return run; }, items: () => items, renderLists, settings };
  renderLists();
})();
