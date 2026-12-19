/* Sheet editor: draw the sheet alone in the main view and add keepouts (areas where no part may go:
 * screws, clamps, holes in the bed) and fixture zones.
 *
 * A keepout is a shape descriptor in the sheet's own coordinates (mm):
 *   {kind: 'circle'|'ellipse'|'rect', cx, cy, rx, ry, w, h, fixture?: 'tl'|'tc'|..|'c', moved?: true}
 *   circle: rx = ry = radius; ellipse: rx, ry; rect: w, h (cx, cy is always the centre).
 * The holder (a rectSheets entry or a shape-sheet item) carries holder.keepouts = [descriptor, ...] and
 * holder.fixtures = {pos: ['tl', ...], dia, inset}.
 *
 *   SheetEditor.ring(d) / SheetEditor.rings(list)   -> polygon ring(s) [[x, y], ...] (64 segments for round shapes)
 *   SheetEditor.syncFixtures(holder, w, h)           regenerate the fixture circles that were not moved by hand
 *   SheetEditor.open({holder, w, h, rings, title, fixturesOnly?, host})  (fixturesOnly: no drawing tools, only fixture zones; drawn ones shown dimmed)  host = {view, scene, main, fit(w, h), getView(), setView(v),
 *                                                          setViewHook(fn), onChange(), onDone()}
 *   SheetEditor.close(), SheetEditor.isOpen(), SheetEditor.owns(event), SheetEditor.refreshUnits()
 * Values are stored in mm; the fields show and accept the display unit (Units). Drawn and dragged shapes snap to 0.1 mm. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const SEG = 64;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const U = () => root.Units;
  const snap = (v) => Math.round(v * 10) / 10; // drawn and dragged shapes snap to 0.1 mm (stored in mm)
  const shown = (mm) => U().inp(mm, 1);        // numeric fields: 0.1 mm, or 0.001 in
  const fieldStep = () => U().step(0.1);

  // ---------- descriptors ----------
  const half = (k) => (k.kind === 'rect' ? [(k.w || 0) / 2, (k.h || 0) / 2] : [k.rx || 0, k.ry || 0]);
  function setHalf(k, hx, hy) {
    if (k.kind === 'rect') { k.w = hx * 2; k.h = hy * 2; } else if (k.kind === 'circle') { k.rx = k.ry = hx; } else { k.rx = hx; k.ry = hy; }
  }
  function ring(k) {
    const [hx, hy] = half(k);
    if (k.kind === 'rect') return [[k.cx - hx, k.cy - hy], [k.cx + hx, k.cy - hy], [k.cx + hx, k.cy + hy], [k.cx - hx, k.cy + hy]];
    const pts = [];
    for (let i = 0; i < SEG; i++) { const a = (i / SEG) * Math.PI * 2; pts.push([k.cx + Math.cos(a) * hx, k.cy + Math.sin(a) * hy]); }
    return pts;
  }
  const rings = (list) => (list || []).filter((k) => { const [a, b] = half(k); return a > 0 && b > 0; }).map(ring);

  const FIX = {
    tl: (w, h, i) => [i, i], tc: (w, h, i) => [w / 2, i], tr: (w, h, i) => [w - i, i],
    ml: (w, h, i) => [i, h / 2], c: (w, h) => [w / 2, h / 2], mr: (w, h, i) => [w - i, h / 2],
    bl: (w, h, i) => [i, h - i], bc: (w, h, i) => [w / 2, h - i], br: (w, h, i) => [w - i, h - i],
  };
  const FIX_NAMES = { tl: 'top left corner', tc: 'middle of the top edge', tr: 'top right corner', ml: 'middle of the left edge', c: 'centre of the sheet', mr: 'middle of the right edge', bl: 'bottom left corner', bc: 'middle of the bottom edge', br: 'bottom right corner' };
  const FIX_GRID = [['tl', 'tc', 'tr'], ['ml', 'c', 'mr'], ['bl', 'bc', 'br']];

  function ensure(holder) {
    if (!Array.isArray(holder.keepouts)) holder.keepouts = [];
    if (!holder.fixtures || !Array.isArray(holder.fixtures.pos)) holder.fixtures = { pos: [], dia: 10, inset: 15 };
    if (!(holder.fixtures.dia > 0)) holder.fixtures.dia = 10;
    if (!(holder.fixtures.inset >= 0)) holder.fixtures.inset = 15;
    return holder;
  }
  function syncFixtures(holder, w, h) {
    ensure(holder);
    const f = holder.fixtures, want = new Set(f.pos);
    holder.keepouts = holder.keepouts.filter((k) => !k.fixture || want.has(k.fixture));
    for (const pos of f.pos) {
      const pt = FIX[pos](w, h, f.inset);
      const k = holder.keepouts.find((x) => x.fixture === pos);
      if (!k) holder.keepouts.push({ kind: 'circle', cx: pt[0], cy: pt[1], rx: f.dia / 2, ry: f.dia / 2, fixture: pos });
      else if (!k.moved) { k.cx = pt[0]; k.cy = pt[1]; k.rx = k.ry = f.dia / 2; }
    }
  }

  // ---------- editor ----------
  let st = null;

  function isOpen() { return !!st; }
  function owns(e) { return !!(e && e.editorHandled); }

  function open(o) {
    if (st) close();
    const holder = ensure(o.holder);
    syncFixtures(holder, o.w, o.h);
    const host = o.host;
    st = { holder, w: o.w, h: o.h, sheetRings: o.rings, title: o.title || '', host, fixturesOnly: !!o.fixturesOnly, tool: 'select', sel: null, drag: null, draft: null, saved: host.getView(), raf: 0 };
    st.g = document.createElementNS(NS, 'g');
    st.g.setAttribute('id', 'editScene');
    host.view.appendChild(st.g);
    host.scene.setAttribute('display', 'none');
    buildPanel();
    host.view.addEventListener('pointerdown', onDown, true);
    host.view.addEventListener('pointermove', onMove);
    host.view.addEventListener('pointerup', onUp);
    host.view.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKey);
    host.setViewHook(() => { if (st && !st.raf) st.raf = requestAnimationFrame(() => { if (st) { st.raf = 0; render(); } }); });
    host.fit(o.w, o.h);
    setTool('select');
    render();
    syncFields();
  }

  function close() {
    if (!st) return;
    const s = st;
    st = null;
    const v = s.host.view;
    v.removeEventListener('pointerdown', onDown, true);
    v.removeEventListener('pointermove', onMove);
    v.removeEventListener('pointerup', onUp);
    v.removeEventListener('pointercancel', onUp);
    window.removeEventListener('keydown', onKey);
    if (s.raf) cancelAnimationFrame(s.raf);
    s.host.setViewHook(null);
    v.style.cursor = '';
    s.g.remove();
    s.panel.remove();
    s.host.scene.removeAttribute('display');
    s.host.setView(s.saved);
    s.host.onDone();
  }

  function changed() { st.host.onChange(); }

  function buildPanel() {
    const p = document.createElement('div');
    p.className = 'se-panel';
    p.innerHTML =
      `<div class="se-head"><b data-i18n="${st.fixturesOnly ? 'se.adjust' : 'se.edit'}">${st.fixturesOnly ? 'Adjust no-cut zones' : 'Edit sheet'}</b> <span class="muted">${esc(st.title)}</span></div>` +
      '<div class="se-tools"><button data-tool="select" class="ghost small" title="Click a shape to select it, drag to move it" data-i18n="se.select" data-i18n-title="se.select.title">Select / move</button>' +
      '<button data-tool="circle" class="ghost small" title="Drag from the centre outwards" data-i18n="se.circle" data-i18n-title="se.circle.title">Circle</button>' +
      '<button data-tool="ellipse" class="ghost small" title="Drag from one corner of its box to the other" data-i18n="se.ellipse" data-i18n-title="se.ellipse.title">Ellipse</button>' +
      '<button data-tool="rect" class="ghost small" title="Drag from one corner to the opposite corner" data-i18n="se.rect" data-i18n-title="se.rect.title">Rectangle</button></div>' +
      '<p class="hint se-hint"></p>' +
      '<div class="se-sel" hidden><div class="se-fields">' +
        '<label><span data-i18n="se.cx">X centre</span> <span class="muted u-len"></span><input type="number" step="any" data-f="cx"></label>' +
        '<label><span data-i18n="se.cy">Y centre</span> <span class="muted u-len"></span><input type="number" step="any" data-f="cy"></label>' +
        '<label><span><span data-wl>Width</span> <span class="muted u-len"></span></span><input type="number" step="any" min="0" data-f="w"></label>' +
        '<label data-hl><span><span data-i18n="se.height">Height</span> <span class="muted u-len"></span></span><input type="number" step="any" min="0" data-f="h"></label></div>' +
        '<div class="row"><span class="muted se-fxnote" hidden data-i18n="se.fxnote">Fixture zone</span><span class="spacer"></span><button class="ghost small se-del" title="Remove the selected shape (Delete key)" data-i18n="se.delete" data-i18n-title="se.delete.title">Delete</button></div></div>' +
      '<div class="se-fx"><h3 data-i18n="se.fx">Fixture zones</h3><p class="hint" data-i18n="se.fx.hint">Tick where the machine holds the sheet (clamps, pins, magnets). Each one becomes a round keepout that you can still drag.</p>' +
        '<div class="se-fxgrid"></div>' +
        '<div class="se-fields"><label><span data-i18n="se.dia">Diameter</span> <span class="muted u-len"></span><input type="number" min="0" step="any" data-fx="dia"></label>' +
        '<label><span data-i18n="se.inset">Inset from edge</span> <span class="muted u-len"></span><input type="number" min="0" step="any" data-fx="inset"></label></div></div>' +
      '<div class="se-count muted"></div>' +
      '<div class="row se-foot"><button class="primary se-done" data-i18n="se.done">Done</button></div>';
    st.host.main.appendChild(p);
    if (root.I18n) root.I18n.apply(p);
    st.panel = p;
    const q = (s) => p.querySelector(s);
    if (st.fixturesOnly) q('.se-tools').hidden = true; // Automatic mode: only the fixture zones can be changed
    for (const b of p.querySelectorAll('[data-tool]')) b.addEventListener('click', () => setTool(b.dataset.tool));
    q('.se-done').addEventListener('click', close);
    q('.se-del').addEventListener('click', deleteSel);
    for (const inp of p.querySelectorAll('[data-f]')) inp.addEventListener('change', () => fieldChanged(inp));
    // fixtures
    const grid = q('.se-fxgrid');
    for (const row of FIX_GRID) for (const pos of row) {
      const l = document.createElement('label');
      l.title = FIX_NAMES[pos];
      const c = document.createElement('input'); c.type = 'checkbox'; c.dataset.pos = pos; c.checked = st.holder.fixtures.pos.includes(pos);
      c.addEventListener('change', () => {
        const f = st.holder.fixtures;
        f.pos = f.pos.filter((x) => x !== pos);
        if (c.checked) f.pos.push(pos);
        syncFixtures(st.holder, st.w, st.h);
        if (st.sel && !st.holder.keepouts.includes(st.sel)) st.sel = null;
        render(); syncFields(); changed();
      });
      l.appendChild(c);
      grid.appendChild(l);
    }
    U().applyLabels(p);
    for (const inp of p.querySelectorAll('[data-fx]')) {
      inp.value = shown(st.holder.fixtures[inp.dataset.fx]);
      inp.addEventListener('change', () => {
        const v = U().parse(inp.value), f = st.holder.fixtures;
        if (!isFinite(v) || v < 0 || (inp.dataset.fx === 'dia' && v <= 0)) { inp.value = shown(f[inp.dataset.fx]); return; }
        f[inp.dataset.fx] = v;
        syncFixtures(st.holder, st.w, st.h);
        render(); syncFields(); changed();
      });
    }
  }

  const HINTS = {
    select: 'Click a shape to select it. Drag it to move it, drag a square handle to resize, or type exact numbers. Delete removes it. Drag empty space to move the view.',
    circle: () => `Drag from the centre of the circle outwards. A single click adds a ${U().fmtU(20, { digits: U().isInch() ? 2 : 0 })} circle.`,
    ellipse: 'Drag from one corner of the ellipse to the opposite corner. A single click adds a default one.',
    rect: 'Drag from one corner of the rectangle to the opposite corner. A single click adds a default one.',
  };
  const FIX_HINT = 'Tick the spots where the machine holds the sheet. Drag a zone to move it, or click it and type exact numbers. Only these zones are used (Automatic).';
  function setTool(t) {
    st.tool = t;
    for (const b of st.panel.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
    st.panel.querySelector('.se-hint').textContent = st.fixturesOnly ? FIX_HINT : typeof HINTS[t] === 'function' ? HINTS[t]() : HINTS[t];
    st.host.view.style.cursor = t === 'select' ? '' : 'crosshair';
  }

  // ---------- selection fields ----------
  function syncFields() {
    if (!st) return;
    const k = st.sel;
    const box = st.panel.querySelector('.se-sel');
    box.hidden = !k;
    const kos = st.fixturesOnly ? st.holder.keepouts.filter((x) => x.fixture) : st.holder.keepouts;
    st.panel.querySelector('.se-count').textContent = kos.length ? `${kos.length} ${st.fixturesOnly ? 'zone' : 'keepout'}${kos.length === 1 ? '' : 's'} on this sheet` : (st.fixturesOnly ? 'No zones yet.' : 'No keepouts yet.');
    for (const c of st.panel.querySelectorAll('[data-pos]')) c.checked = st.holder.fixtures.pos.includes(c.dataset.pos);
    if (!k) return;
    const [hx, hy] = half(k);
    const vals = { cx: k.cx, cy: k.cy, w: hx * 2, h: hy * 2 };
    for (const inp of box.querySelectorAll('[data-f]')) if (document.activeElement !== inp) { inp.value = shown(vals[inp.dataset.f]); inp.step = fieldStep(); }
    box.querySelector('[data-wl]').textContent = root.I18n ? root.I18n.t(k.kind === 'circle' ? 'se.dia' : 'se.width') : (k.kind === 'circle' ? 'Diameter' : 'Width');
    box.querySelector('[data-hl]').hidden = k.kind === 'circle';
    st.panel.querySelector('.se-fxnote').hidden = !k.fixture;
  }
  function fieldChanged(inp) {
    const k = st.sel;
    if (!k) return;
    const v = U().parse(inp.value); // typed in the display unit, stored in mm
    if (!isFinite(v)) { syncFields(); return; }
    const f = inp.dataset.f;
    let [hx, hy] = half(k);
    if (f === 'cx') k.cx = v;
    else if (f === 'cy') k.cy = v;
    else if (v > 0) { if (f === 'w') hx = v / 2; else hy = v / 2; if (k.kind === 'circle') hy = hx; setHalf(k, hx, hy); } else { syncFields(); return; }
    if (k.fixture) k.moved = true;
    render(); syncFields(); changed();
  }
  function deleteSel() {
    const k = st && st.sel;
    if (!k) return;
    st.holder.keepouts = st.holder.keepouts.filter((x) => x !== k);
    if (k.fixture) st.holder.fixtures.pos = st.holder.fixtures.pos.filter((x) => x !== k.fixture);
    st.sel = null;
    render(); syncFields(); changed();
  }

  // ---------- pointer handling ----------
  function toSheet(e) {
    const svg = st.host.view;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    const m = st.g.getScreenCTM();
    const p = m ? pt.matrixTransform(m.inverse()) : pt;
    return [p.x, p.y];
  }
  function upp() { const m = st.g.getScreenCTM(); return m && m.a ? 1 / m.a : 1; } // drawing units per screen pixel
  function consume(e) { e.editorHandled = true; e.stopPropagation(); e.preventDefault(); st.host.view.setPointerCapture(e.pointerId); }

  function onDown(e) {
    if (!st || e.button !== 0) return;
    const p = toSheet(e);
    const t = e.target;
    if (st.tool === 'select') {
      const hEl = t.closest && t.closest('[data-h]');
      const kEl = t.closest && t.closest('[data-ko]');
      if (hEl && st.sel) {
        consume(e);
        st.drag = { type: 'handle', h: hEl.dataset.h, box: bboxOf(st.sel) };
      } else if (kEl) {
        consume(e);
        const k = st.holder.keepouts[parseInt(kEl.dataset.ko, 10)];
        st.sel = k || null;
        st.drag = { type: 'move', start: p, cx: k.cx, cy: k.cy, moved: false };
        render(); syncFields();
      } else if (st.sel) { st.sel = null; render(); syncFields(); } // empty space: deselect, and let the view pan
      return;
    }
    consume(e);
    st.drag = { type: 'draw', start: p.map(snap), client: [e.clientX, e.clientY], kind: st.tool };
    st.draft = null;
  }

  function bboxOf(k) { const [hx, hy] = half(k); return { L: k.cx - hx, R: k.cx + hx, T: k.cy - hy, B: k.cy + hy }; }

  function onMove(e) {
    if (!st || !st.drag) return;
    const d = st.drag, p = toSheet(e).map(snap);
    if (d.type === 'move') {
      const k = st.sel;
      k.cx = snap(d.cx + p[0] - d.start[0]); k.cy = snap(d.cy + p[1] - d.start[1]);
      if (!d.moved && Math.hypot(p[0] - d.start[0], p[1] - d.start[1]) > 2 * upp()) d.moved = true;
      if (d.moved && k.fixture) k.moved = true;
      render(); syncFields();
    } else if (d.type === 'handle') {
      const k = st.sel;
      if (k.kind === 'circle') {
        const r = Math.max(0.5, snap(Math.hypot(p[0] - k.cx, p[1] - k.cy)));
        k.rx = k.ry = r;
      } else {
        let { L, R, T, B } = d.box;
        const MIN = 1;
        if (d.h.includes('w')) L = Math.min(p[0], R - MIN);
        if (d.h.includes('e')) R = Math.max(p[0], L + MIN);
        if (d.h.includes('n')) T = Math.min(p[1], B - MIN);
        if (d.h.includes('s')) B = Math.max(p[1], T + MIN);
        k.cx = snap((L + R) / 2); k.cy = snap((T + B) / 2);
        setHalf(k, (R - L) / 2, (B - T) / 2);
      }
      if (k.fixture) k.moved = true;
      render(); syncFields();
    } else if (d.type === 'draw') {
      const s = d.start;
      if (d.kind === 'circle') st.draft = { kind: 'circle', cx: s[0], cy: s[1], rx: Math.max(0.1, snap(Math.hypot(p[0] - s[0], p[1] - s[1]))), ry: 0 };
      else {
        const w = Math.abs(p[0] - s[0]), h = Math.abs(p[1] - s[1]);
        st.draft = { kind: d.kind, cx: (p[0] + s[0]) / 2, cy: (p[1] + s[1]) / 2, rx: w / 2, ry: h / 2, w, h };
      }
      if (st.draft.kind === 'circle') st.draft.ry = st.draft.rx;
      render();
    }
  }

  function onUp(e) {
    if (!st || !st.drag) return;
    const d = st.drag;
    st.drag = null;
    try { st.host.view.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
    if (d.type === 'draw') {
      const far = Math.hypot(e.clientX - d.client[0], e.clientY - d.client[1]) > 4;
      let k = st.draft;
      st.draft = null;
      if (!far || !k) {
        const s = d.start;
        k = d.kind === 'circle' ? { kind: 'circle', cx: s[0], cy: s[1], rx: 10, ry: 10 }
          : d.kind === 'ellipse' ? { kind: 'ellipse', cx: s[0], cy: s[1], rx: 15, ry: 10 } : { kind: 'rect', cx: s[0], cy: s[1], w: 30, h: 20 };
      }
      k.cx = snap(k.cx); k.cy = snap(k.cy);
      if (k.kind === 'rect') { delete k.rx; delete k.ry; } else if (k.kind === 'circle') { delete k.w; delete k.h; } else { delete k.w; delete k.h; }
      if ((half(k)[0] < 0.1 || half(k)[1] < 0.1)) { render(); return; }
      st.holder.keepouts.push(k);
      st.sel = k;
      setTool('select');
      changed();
    } else if (d.type === 'move' && d.moved) changed();
    else if (d.type === 'handle') changed();
    render(); syncFields();
  }

  function onKey(e) {
    if (!st) return;
    const tag = (e.target && e.target.tagName) || '';
    if (/INPUT|SELECT|TEXTAREA/.test(tag)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { if (st.sel) { e.preventDefault(); deleteSel(); } }
    else if (e.key === 'Escape') { if (st.tool !== 'select') setTool('select'); else { st.sel = null; render(); syncFields(); } }
  }

  // ---------- drawing ----------
  function el(tag, attrs, parent) {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function shapeEl(k, parent, cls) {
    const [hx, hy] = half(k);
    if (k.kind === 'rect') return el('rect', { x: k.cx - hx, y: k.cy - hy, width: hx * 2, height: hy * 2, class: cls }, parent);
    return el('ellipse', { cx: k.cx, cy: k.cy, rx: hx, ry: hy, class: cls }, parent);
  }
  function render() {
    if (!st) return;
    const g = st.g;
    g.innerHTML = '';
    const ud = upp();
    const defs = el('defs', {}, g);
    const pat = el('pattern', { id: 'keepHatchEd', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
    el('rect', { width: 6, height: 6, fill: 'rgba(220,38,38,.10)' }, pat);
    el('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#dc2626', 'stroke-width': 2 }, pat);
    el('path', { d: st.sheetRings.map((r) => 'M' + r.map((p) => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join('L') + 'Z').join(''), class: 'sheet-shape', 'fill-rule': 'evenodd' }, g);
    const lbl = el('text', { x: 0, y: -8 * ud, class: 'sheet-label', 'font-size': 13 * ud }, g);
    lbl.textContent = U().size(st.w, st.h, { digits: U().isInch() ? 2 : 1 });
    st.holder.keepouts.forEach((k, i) => {
      if (st.fixturesOnly && !k.fixture) { shapeEl(k, g, 'se-ko dim'); return; } // drawn zones are ignored in Automatic mode
      const n = shapeEl(k, g, 'se-ko' + (k.fixture ? ' fx' : '') + (k === st.sel ? ' sel' : ''));
      n.setAttribute('data-ko', i);
    });
    if (st.draft) shapeEl(st.draft, g, 'se-ko draft');
    const k = st.sel;
    if (k && st.tool === 'select') {
      const b = bboxOf(k);
      el('rect', { x: b.L, y: b.T, width: b.R - b.L, height: b.B - b.T, class: 'se-box' }, g);
      const hs = k.kind === 'circle' ? ['n', 'e', 's', 'w'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
      const size = 9 * ud;
      for (const h of hs) {
        const x = h.includes('w') ? b.L : h.includes('e') ? b.R : (b.L + b.R) / 2;
        const y = h.includes('n') ? b.T : h.includes('s') ? b.B : (b.T + b.B) / 2;
        el('rect', { x: x - size / 2, y: y - size / 2, width: size, height: size, class: 'se-h', 'data-h': h, style: `cursor:${h}-resize` }, g);
      }
    }
  }

  const current = () => (st ? { w: st.w, h: st.h } : null);
  // the display unit changed: relabel and redisplay every number (stored values stay as they are)
  function refreshUnits() {
    if (!st) return;
    U().applyLabels(st.panel);
    for (const inp of st.panel.querySelectorAll('[data-fx]')) inp.value = shown(st.holder.fixtures[inp.dataset.fx]);
    setTool(st.tool);
    render(); syncFields();
  }
  root.SheetEditor = { ring, rings, syncFixtures, open, close, isOpen, owns, ensure, current, refreshUnits, FIX_NAMES };
})(typeof self !== 'undefined' ? self : globalThis);
