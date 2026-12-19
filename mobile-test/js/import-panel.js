/* Import check panel: shows what GeomCheck found in an imported file and lets the user fix it.
 *
 *   ImportPanel.analyze(src)            src = {id, name, raw, hist: [], gapTol?}; fills src.issues / src.stats
 *   ImportPanel.status(src)             -> {level: 'ok'|'info'|'warn'|'error', text, title, problems, notes}
 *   ImportPanel.chip(src, onOpen)       small clickable badge for the parts list
 *   ImportPanel.open(src, onChange)     modal; onChange(src) is called after every repair / undo (src.raw changed
 *                                       and already re-analysed) so the app can rebuild the parts
 * The panel only touches src.raw / src.hist / src.issues / src.stats / src.gapTol. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const T = (k, v) => (root.I18n ? root.I18n.t(k, v) : k);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ICON = { error: '✕', warning: '⚠', info: 'ⓘ' };
  const SEV_ORDER = { error: 0, warning: 1, info: 2 };

  function analyze(src) {
    const G = root.GeomCheck;
    src.issues = []; src.stats = null;
    if (!G) return src;
    try {
      const a = G.analyze(src.raw, { gapTol: src.gapTol || G.defaults.gapTol });
      keptTexts(src, a.issues || []);
      src.issues = (a.issues || []).slice().sort((x, y) => SEV_ORDER[x.severity] - SEV_ORDER[y.severity]);
      src.stats = a.stats || null;
    } catch (e) { console.error('geometry check failed', e); }
    return src;
  }

  // texts the user keeps as information (src.opts.texts === 'info') are not a problem: the
  // "not imported" warning becomes a note. Dimensions and other annotations are still not imported.
  function keptTexts(src, issues) {
    const n = src.raw && src.raw.report && src.raw.report.texts;
    if (!n || !src.opts || src.opts.texts !== 'info') return;
    const i = issues.findIndex((x) => x.id === 'skipped-text');
    if (i < 0) return;
    const sk = src.raw.report.skipped || {};
    const other = Math.max(0, issues[i].count - (sk.TEXT || 0) - (sk.MTEXT || 0));
    issues[i] = Object.assign({}, issues[i], {
      severity: 'info', count: n,
      message: T('ip.keptTexts', { n }) + (other ? ' ' + T('ip.keptOther', { n: other }) : ''),
    });
  }

  function status(src) {
    const is = src.issues || [];
    const errors = is.filter((i) => i.severity === 'error').length;
    const warns = is.filter((i) => i.severity === 'warning').length;
    const notes = is.length - errors - warns;
    const problems = errors + warns;
    const title = is.slice(0, 6).map((i) => i.message).join('\n') + (is.length > 6 ? '\n…' : '');
    if (problems) return { level: errors ? 'error' : 'warn', text: `⚠ ${T('ip.issues', { n: problems })}`, title: T('ip.issues.title') + '\n' + title, problems, notes };
    if (notes) return { level: 'info', text: `ⓘ ${T('ip.notes', { n: notes })}`, title: T('ip.notes.title') + '\n' + title, problems, notes };
    return { level: 'ok', text: T('ip.ok'), title: T('ip.ok.title'), problems, notes };
  }

  function chip(src, onOpen) {
    const st = status(src);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip gm-chip ' + st.level;
    b.textContent = st.text;
    b.title = st.title;
    b.addEventListener('click', (e) => { e.stopPropagation(); onOpen(src); });
    b.addEventListener('keydown', (e) => e.stopPropagation());
    return b;
  }

  // ---------- modal ----------
  // Left: the drawing, zoomed to one problem at a time (◀ ▶ step through every spot), the problem lines drawn in
  // red with a white halo and a ring around them, an overview of where the view is. Right: what is wrong in plain
  // words, the fix buttons, and the list of everything found.
  let dom = null;
  let cur = null; // {src, onChange, sel, spot, view: {x,y,w,h}, full: {x,y,w,h}}

  function build() {
    const back = document.createElement('div');
    back.className = 'gm-back'; back.hidden = true;
    back.innerHTML =
      '<div class="gm" role="dialog" aria-label="Geometry check" data-i18n-aria="ip.title">' +
        '<div class="gm-head"><b data-i18n="ip.title">Geometry check</b><span class="gm-file"></span><span class="gm-size"></span><button class="icon gm-x" title="Close" aria-label="Close" data-i18n-title="ip.close" data-i18n-aria="ip.close">×</button></div>' +
        '<div class="gm-body">' +
          '<div class="gm-left">' +
            '<div class="gm-nav">' +
              '<button class="ghost small gm-pv" title="Previous problem" aria-label="Previous problem" data-i18n-title="ip.prev" data-i18n-aria="ip.prev">◀</button>' +
              '<span class="gm-where" aria-live="polite"></span>' +
              '<button class="ghost small gm-nx" title="Next problem" aria-label="Next problem" data-i18n-title="ip.next" data-i18n-aria="ip.next">▶</button>' +
              '<button class="ghost small gm-zoom" data-i18n="ip.zoomProb">Zoom to problem</button>' +
              '<button class="ghost small gm-all" title="Zoom out to the whole drawing" data-i18n="ip.wholeFile" data-i18n-title="ip.all.title">Whole drawing</button>' +
              '<label><input type="checkbox" class="gm-ptsin"> <span data-i18n="ip.points">Show points</span></label>' +
            '</div>' +
            '<svg class="gm-prev" xmlns="' + NS + '"><g class="gm-draw"></g><g class="gm-boxes"></g><g class="gm-dots"></g><g class="gm-marks"></g></svg>' +
            '<div class="gm-mini" hidden><svg xmlns="' + NS + '" role="img" aria-label="Where it is in the drawing" data-i18n-aria="ip.mini"><g class="gm-mini-d"></g><rect class="gm-mini-v"></rect></svg></div>' +
            '<div class="gm-prevbar"><span class="muted" data-i18n="ip.legend">Click a problem to jump to it. Scroll to zoom, drag to move.</span></div></div>' +
          '<div class="gm-right">' +
            '<div class="gm-sum"></div>' +
            '<p class="gm-help" hidden></p>' +
            '<div class="gm-actions"><button class="primary small gm-fixall" title="Apply every suggested fix for errors and warnings (never changes the unit scale)" data-i18n="ip.fixAll" data-i18n-title="ip.fixAll.title">Fix all</button>' +
              '<button class="ghost small gm-undo" title="Go back to the drawing before the last fix" data-i18n-title="ip.undo.title">Undo</button></div>' +
            '<div class="gm-issues"></div>' +
            '<div class="gm-tools">' +
              '<div class="row gm-gap"><label><span data-i18n="ip.join">Join gaps up to</span> <input type="number" class="gm-gapin" min="0" step="0.05"> <span class="gm-gapu">mm</span></label><button class="ghost small gm-join" title="Connect line ends that are closer than this, so broken outlines become closed shapes" data-i18n="ip.joinBtn" data-i18n-title="ip.join.title">Join</button></div>' +
              '<div class="gm-units"><span data-i18n="ip.scale">Scale the drawing:</span><span class="gm-ubtns"></span></div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(back);
    const q = (s) => back.querySelector(s);
    dom = {
      back, file: q('.gm-file'), size: q('.gm-size'), svg: q('.gm-prev'), draw: q('.gm-draw'), boxes: q('.gm-boxes'), dots: q('.gm-dots'), marks: q('.gm-marks'),
      mini: q('.gm-mini'), miniSvg: q('.gm-mini svg'), miniD: q('.gm-mini-d'), miniV: q('.gm-mini-v'), where: q('.gm-where'), pv: q('.gm-pv'), nx: q('.gm-nx'), zoom: q('.gm-zoom'), pts: q('.gm-ptsin'),
      help: q('.gm-help'), sum: q('.gm-sum'), issues: q('.gm-issues'), fixAll: q('.gm-fixall'), undo: q('.gm-undo'), gapIn: q('.gm-gapin'), join: q('.gm-join'), ubtns: q('.gm-ubtns'),
    };
    q('.gm-x').addEventListener('click', close);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
    window.addEventListener('keydown', (e) => {
      if (!cur || dom.back.hidden) return;
      if (e.key === 'Escape') close();
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !/INPUT|SELECT|TEXTAREA/.test((e.target && e.target.tagName) || '')) { e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1); }
    });
    q('.gm-all').addEventListener('click', () => { if (cur) { cur.view = Object.assign({}, cur.full); applyView(); drawMarks(); } });
    dom.zoom.addEventListener('click', () => { if (cur && cur.spot >= 0) goSpot(cur.spot); });
    dom.pv.addEventListener('click', () => step(-1));
    dom.nx.addEventListener('click', () => step(1));
    dom.pts.addEventListener('change', drawMarks);
    dom.fixAll.addEventListener('click', () => repair('all'));
    dom.undo.addEventListener('click', undo);
    dom.join.addEventListener('click', () => repair({ kind: 'join', params: { tolerance: gapValue() } }));
    dom.gapIn.addEventListener('change', () => { if (!cur) return; cur.src.gapTol = gapValue(); analyze(cur.src); renderAll(false); });
    for (const [label, f, tip] of [['× 25.4', 25.4, 'ip.sc.in'], ['÷ 25.4', 1 / 25.4, 'ip.sc.mm'],
      ['× 10', 10, 'ip.sc.cm'], ['÷ 10', 0.1, 'ip.sc.d10'], ['× 1000', 1000, 'ip.sc.m'], ['÷ 1000', 0.001, 'ip.sc.d1000']]) {
      const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = label; b.setAttribute('data-i18n-title', tip);
      b.addEventListener('click', () => repair({ kind: 'scale', params: { factor: f } }));
      dom.ubtns.appendChild(b);
    }
    // zoom / pan of the preview
    let drag = null;
    dom.svg.addEventListener('wheel', (e) => {
      if (!cur) return; e.preventDefault();
      const v = cur.view, r = dom.svg.getBoundingClientRect();
      const mx = v.x + ((e.clientX - r.left) / r.width) * v.w, my = v.y + ((e.clientY - r.top) / r.height) * v.h;
      const k = Math.exp(e.deltaY * 0.0015);
      cur.view = { x: mx - (mx - v.x) * k, y: my - (my - v.y) * k, w: v.w * k, h: v.h * k };
      applyView(); drawMarks();
    }, { passive: false });
    dom.svg.addEventListener('pointerdown', (e) => { if (!cur) return; drag = { x: e.clientX, y: e.clientY, v: Object.assign({}, cur.view) }; dom.svg.setPointerCapture(e.pointerId); });
    dom.svg.addEventListener('pointermove', (e) => {
      if (!drag || !cur) return;
      const r = dom.svg.getBoundingClientRect();
      cur.view.x = drag.v.x - ((e.clientX - drag.x) / r.width) * cur.view.w;
      cur.view.y = drag.v.y - ((e.clientY - drag.y) / r.height) * cur.view.h;
      applyView(); drawMini();
    });
    const end = () => { if (drag && cur) drawMarks(); drag = null; };
    dom.svg.addEventListener('pointerup', end); dom.svg.addEventListener('pointercancel', end);
  }

  // the gap tolerance is stored in mm (src.gapTol); the box shows and accepts the display unit
  const UN = () => root.Units;
  function gapValue() { const v = UN().parse(dom.gapIn.value); return isFinite(v) && v >= 0 ? v : 0.5; }
  function close() {
    if (dom) dom.back.hidden = true;
    const done = cur && cur.onClose;
    cur = null;
    if (done) done();
  }

  function rawBounds(raw) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of (raw && raw.contours) || []) for (const p of c.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    return x0 <= x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 100, h: 100 };
  }
  function fitBox(b, ar) { // grow a box to the preview's aspect ratio, with some air around it
    const w = Math.max(b.w, 1e-6), h = Math.max(b.h, 1e-6);
    let vw = w * 1.1, vh = h * 1.1;
    if (vw / vh < ar) vw = vh * ar; else vh = vw / ar;
    return { x: b.x + w / 2 - vw / 2, y: b.y + h / 2 - vh / 2, w: vw, h: vh };
  }
  function aspect() { return dom.svg.clientWidth > 10 && dom.svg.clientHeight > 10 ? dom.svg.clientWidth / dom.svg.clientHeight : 1.3; }
  function applyView() { const v = cur.view; dom.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`); }

  const pathOf = (pts, closed) => 'M' + pts.map((q) => (+q[0]).toFixed(4) + ' ' + (+q[1]).toFixed(4)).join('L') + (closed ? 'Z' : '');
  function drawDrawing() {
    dom.draw.innerHTML = ''; dom.miniD.innerHTML = '';
    for (const c of cur.src.raw.contours || []) {
      if (!c.pts || c.pts.length < 2) continue;
      const d = pathOf(c.pts, c.closed);
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      p.setAttribute('class', c.closed ? 'gm-c' : 'gm-o');
      dom.draw.appendChild(p);
      const m = p.cloneNode(); dom.miniD.appendChild(m);
    }
    const f = cur.full;
    dom.miniSvg.setAttribute('viewBox', `${f.x} ${f.y} ${f.w} ${f.h}`);
  }

  // every spot of every problem (errors and warnings; notes are not stepped through), in list order
  function spots() {
    const out = [];
    for (const iss of cur.src.issues || []) if (iss.severity !== 'info') (iss.where || []).forEach((w, k) => out.push({ iss, w, k }));
    return out;
  }
  function el(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }
  // the marks: faint boxes on every problem, the current spot drawn in red with a white halo and a ring
  function drawMarks() {
    dom.boxes.innerHTML = ''; dom.marks.innerHTML = ''; dom.dots.innerHTML = '';
    if (!cur) return;
    const pxU = cur.view.w / Math.max(100, dom.svg.clientWidth || 600); // drawing units per screen pixel
    const sp = spots(), at = sp[cur.spot];
    for (const s of sp) {
      if (s === at) continue;
      const w = s.w, pad = 4 * pxU;
      dom.boxes.appendChild(el('rect', { x: w.x - pad, y: w.y - pad, width: (w.w || 0) + 2 * pad, height: (w.h || 0) + 2 * pad, class: 'gm-box ' + s.iss.severity }));
      if (s.iss === (at && at.iss) && w.line) dom.boxes.appendChild(el('path', { d: pathOf(w.line, w.closed), class: 'gm-hl faint' }));
    }
    if (at) {
      const w = at.w, cx = w.x + (w.w || 0) / 2, cy = w.y + (w.h || 0) / 2;
      if (w.line && w.line.length >= 2) {
        const d = pathOf(w.line, w.closed);
        dom.marks.appendChild(el('path', { d, class: 'gm-hl-halo' }));
        const hl = el('path', { d, class: 'gm-hl' });
        if (w.gap) hl.setAttribute('stroke-dasharray', '3 4');
        dom.marks.appendChild(hl);
        for (const p of [w.line[0], w.line[w.line.length - 1]]) dom.marks.appendChild(el('circle', { cx: p[0], cy: p[1], r: 4 * pxU, class: 'gm-pt' }));
      } else {
        const pad = 6 * pxU;
        dom.marks.appendChild(el('rect', { x: w.x - pad, y: w.y - pad, width: (w.w || 0) + 2 * pad, height: (w.h || 0) + 2 * pad, class: 'gm-box sel' }));
      }
      const r = Math.max(Math.hypot(w.w || 0, w.h || 0) / 2 + 14 * pxU, 30 * pxU);
      dom.marks.appendChild(el('circle', { cx, cy, r, class: 'gm-ring' }));
    }
    if (dom.pts.checked) { // the points of the outlines in view (a cap keeps huge drawings responsive)
      const v = cur.view, rr = 2.6 * pxU;
      let n = 0;
      for (const c of cur.src.raw.contours || []) for (const p of c.pts || []) {
        if (p[0] < v.x || p[0] > v.x + v.w || p[1] < v.y || p[1] > v.y + v.h) continue;
        if (++n > 4000) break;
        dom.dots.appendChild(el('circle', { cx: p[0], cy: p[1], r: rr, class: 'gm-pt' }));
      }
    }
    drawMini();
  }
  function drawMini() {
    if (!cur) return;
    const v = cur.view, f = cur.full;
    const zoomed = v.w < f.w * 0.8 || v.h < f.h * 0.8 || v.x > f.x + f.w * 0.1 || v.y > f.y + f.h * 0.1;
    dom.mini.hidden = !zoomed;
    // keep the view mark visible even when it is tiny
    const mw = Math.max(v.w, f.w * 0.03), mh = Math.max(v.h, f.h * 0.03);
    dom.miniV.setAttribute('x', v.x + v.w / 2 - mw / 2); dom.miniV.setAttribute('y', v.y + v.h / 2 - mh / 2);
    dom.miniV.setAttribute('width', mw); dom.miniV.setAttribute('height', mh);
    dom.miniV.setAttribute('class', 'gm-mini-v');
  }

  // zoom so the spot fills about a third of the view; small problems (a 0.1 mm spike) get a close-up
  function zoomTo(w) {
    const ext = Math.max(w.w || 0, w.h || 0), diag = Math.max(cur.full.w, cur.full.h) / 1.1;
    const size = Math.max(ext * 3, diag * 0.004, 1.5);
    const cx = w.x + (w.w || 0) / 2, cy = w.y + (w.h || 0) / 2;
    cur.view = fitBox({ x: cx - size / 2, y: cy - size / 2, w: size, h: size }, aspect());
  }
  function goSpot(i) {
    const sp = spots();
    if (!sp.length) { cur.spot = -1; cur.sel = null; renderNav(); renderIssues(); drawMarks(); return; }
    cur.spot = ((i % sp.length) + sp.length) % sp.length;
    cur.sel = sp[cur.spot].iss.id;
    zoomTo(sp[cur.spot].w);
    applyView(); renderNav(); renderIssues(); drawMarks();
  }
  function step(d) { if (!cur) return; const sp = spots(); if (!sp.length) return; goSpot(cur.spot < 0 ? 0 : cur.spot + d); }
  function renderNav() {
    const sp = spots(), at = sp[cur.spot];
    dom.pv.disabled = dom.nx.disabled = sp.length < 2;
    dom.zoom.disabled = !at;
    if (!sp.length) dom.where.textContent = T('ip.none');
    else if (!at) dom.where.textContent = T('ip.of', { i: '–', n: sp.length });
    else dom.where.textContent = T('ip.of', { i: cur.spot + 1, n: sp.length });
    const kind = at ? at.iss.kind : null;
    const help = kind ? T('ip.help.' + kind) : '';
    dom.help.hidden = !help || help === 'ip.help.' + kind;
    dom.help.textContent = dom.help.hidden ? '' : help;
  }

  function select(issue) { // a click in the list: its first spot, or back to the whole drawing when clicked again
    if (cur.sel === issue.id) { cur.sel = null; cur.spot = -1; cur.view = Object.assign({}, cur.full); applyView(); renderNav(); renderIssues(); drawMarks(); return; }
    const i = spots().findIndex((s) => s.iss.id === issue.id);
    if (i >= 0) { goSpot(i); return; }
    cur.sel = issue.id; cur.spot = -1;
    const boxes = issue.where || [];
    if (boxes.length) zoomTo(boxes[0]);
    applyView(); renderNav(); renderIssues(); drawMarks();
  }

  function renderIssues() {
    const src = cur.src;
    const list = dom.issues;
    list.innerHTML = '';
    if (!src.issues || !src.issues.length) { list.innerHTML = `<div class="gm-none">${esc(T('ip.none'))}</div>`; return; }
    const sp = spots(), at = sp[cur.spot];
    for (const iss of src.issues) {
      const row = document.createElement('div');
      row.className = 'gm-issue ' + iss.severity + (iss.id === cur.sel ? ' sel' : '');
      const where = (iss.where || []).length;
      const pos = at && at.iss === iss && where > 1 ? ` · ${T('ip.ofSpot', { i: at.k + 1, n: where })}` : '';
      row.innerHTML = `<span class="gm-ic" title="${esc(iss.severity)}">${ICON[iss.severity] || 'ⓘ'}</span><span class="gm-msg">${esc(iss.message)}${where ? ` <small class="muted">(${esc(T('ip.spots', { n: where }))}${esc(pos)})</small>` : ''}</span>`;
      if (iss.fix) {
        const b = document.createElement('button');
        b.className = (iss.id === cur.sel ? 'primary' : 'ghost') + ' small'; b.textContent = iss.fix.label || T('ip.fix');
        b.title = T('ip.fix.title');
        b.addEventListener('click', (e) => { e.stopPropagation(); repair({ kind: iss.fix.kind, params: iss.fix.params }); });
        row.appendChild(b);
      }
      if (where) { row.addEventListener('click', () => select(iss)); row.tabIndex = 0; row.addEventListener('keydown', (e) => { if (e.key === 'Enter') select(iss); }); }
      list.appendChild(row);
    }
  }

  function renderAll(refit) {
    const src = cur.src;
    dom.file.textContent = src.name;
    const bb = rawBounds(src.raw);
    dom.size.textContent = UN().size(bb.w, bb.h);
    dom.gapIn.value = UN().inp(src.gapTol || (root.GeomCheck ? root.GeomCheck.defaults.gapTol : 0.5), 3);
    dom.gapIn.step = UN().step(0.05);
    dom.back.querySelector('.gm-gapu').textContent = UN().label();
    const st = status(src);
    dom.sum.className = 'gm-sum ' + st.level;
    dom.sum.textContent = st.level === 'ok' ? T('ip.sum.ok') : st.problems ? T('ip.sum.check', { n: st.problems }) + (st.notes ? T('ip.sum.plus', { n: st.notes }) : '') + '.' : T('ip.sum.notes', { n: st.notes });
    dom.fixAll.disabled = !st.problems;
    dom.undo.disabled = !src.hist.length;
    dom.undo.textContent = src.hist.length > 1 ? `${T('ip.undo')} (${src.hist.length})` : T('ip.undo');
    if (refit) { cur.full = fitBox(bb, aspect()); cur.view = Object.assign({}, cur.full); }
    drawDrawing(); applyView(); renderNav(); renderIssues(); drawMarks();
  }

  function repair(which) {
    if (!cur) return;
    const src = cur.src;
    try {
      const nr = root.GeomCheck.repair(src.raw, which, src.gapTol ? { gapTol: src.gapTol } : {});
      src.hist.push(src.raw);
      src.raw = nr;
      analyze(src);
      cur.sel = null; cur.spot = -1;
      cur.onChange(src);
      const unitChange = which && which.kind === 'scale';
      renderAll(!!unitChange);
      if (spots().length) goSpot(0); // straight on to what is left
      else { cur.view = Object.assign({}, cur.full); applyView(); drawMarks(); }
    } catch (e) { console.error(e); alert(T('ip.fixFail', { msg: e.message })); }
  }
  function undo() {
    if (!cur || !cur.src.hist.length) return;
    const src = cur.src;
    src.raw = src.hist.pop();
    analyze(src);
    cur.sel = null; cur.spot = -1;
    cur.onChange(src);
    renderAll(true);
  }

  function open(src, onChange, onClose) {
    if (!dom) build();
    if (root.I18n) root.I18n.apply(dom.back); // the language may have changed since the dialog was built
    if (cur) { cur.onClose = null; } // replaced, not closed: don't run the old follow-up
    cur = { src, onChange, onClose: onClose || null, sel: null, spot: -1, view: { x: 0, y: 0, w: 100, h: 100 }, full: { x: 0, y: 0, w: 100, h: 100 } };
    dom.back.hidden = false;
    renderAll(true);
    if (spots().length) goSpot(0); // open on the first problem, zoomed in
  }

  root.ImportPanel = { analyze, status, chip, open, close };
})(typeof self !== 'undefined' ? self : globalThis);
