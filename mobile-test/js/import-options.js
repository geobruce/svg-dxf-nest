/* Import options for one file: a large colour preview of what was detected, plus only the questions
 * that apply to this drawing:
 *   - "Is the outer outline your sheet?"  (one outline holds every other shape)
 *   - "Shapes inside holes"               (keep each outline whole, or separate them)
 *   - "Texts"                             (keep as information: shown, never cut; or leave them out)
 * The preview follows the answers live. With no question to ask it is a plain preview.
 *
 * ImportOptions.open(info, cb)
 *   info.name           file name (shown as text)
 *   info.current        {nested: 'separate'|'keep', outerAsSheet: bool, texts: 'info'|'drop'} in use now
 *   info.initial        answers to pre-select (defaults the first time, else = current)
 *   info.texts          number of texts in the file (0: no texts question)
 *   info.build(opts)    -> {parts, types, sheet, looseTexts, nested}; parts are not merged, each with
 *                          outer, holes, extras, origin, w, h, texts? and ti (index of its part type)
 *   info.color(ti), info.partName(ti, types)   colour and name the parts list will use for that part type
 *   cb(opts)            "Use this"; cb(null) on Cancel / close (the current interpretation stays) */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  let dom = null, cur = null;
  const T = (k, v) => (root.I18n ? root.I18n.t(k, v) : k);

  // keys of the title and the choices of each question (see js/i18n/*.js)
  const QUESTIONS = {
    outerAsSheet: { title: 'io.q.sheet', opts: [[true, 'io.q.sheet.yes'], [false, 'io.q.sheet.no']] },
    nested: { title: 'io.q.nested', opts: [['keep', 'io.q.nested.keep'], ['separate', 'io.q.nested.sep']] },
    texts: { title: 'io.q.texts', opts: [['info', 'io.q.texts.info'], ['drop', 'io.q.texts.drop']] },
  };

  function build() {
    const back = document.createElement('div');
    back.className = 'gm-back'; back.hidden = true;
    back.innerHTML =
      '<div class="gm io" role="dialog" aria-label="Preview and options" data-i18n-aria="io.title">' +
        '<div class="gm-head"><b data-i18n="io.title">Preview / options</b><span class="gm-file io-file"></span><span class="gm-size io-size"></span><button class="icon gm-x" title="Cancel (keeps the current choice)" aria-label="Close" data-i18n-title="io.x.title" data-i18n-aria="io.close">×</button></div>' +
        '<div class="gm-body">' +
          '<div class="gm-left io-left"><svg class="gm-prev io-prev" xmlns="' + NS + '"><g class="io-draw"></g></svg>' +
            '<div class="io-tip" hidden></div>' +
            '<div class="gm-prevbar"><button class="ghost small io-fit" title="Show the whole drawing" data-i18n="view.fit" data-i18n-title="io.fit.title">Fit</button>' +
            '<span class="muted" data-i18n="io.legend">Every shape to cut has its own colour. Scroll to zoom, drag to move, point at a shape to see its name.</span></div></div>' +
          '<div class="gm-right io-right">' +
            '<div class="io-qs"></div>' +
            '<div class="io-sum"></div>' +
            '<p class="hint io-foot" data-i18n-html="io.foot">You can change this later with the <b>Preview / options</b> button on the file in step 1.</p>' +
            '<div class="io-btns"><button class="primary io-use" data-i18n="io.use">Use this</button><button class="ghost io-cancel" data-i18n="io.cancel">Cancel</button></div>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(back);
    if (root.I18n) root.I18n.apply(back);
    const q = (s) => back.querySelector(s);
    dom = { back, file: q('.io-file'), size: q('.io-size'), svg: q('.io-prev'), draw: q('.io-draw'), tip: q('.io-tip'), qs: q('.io-qs'), sum: q('.io-sum'), use: q('.io-use'), cancel: q('.io-cancel'), foot: q('.io-foot') };
    q('.gm-x').addEventListener('click', () => finish(null));
    dom.cancel.addEventListener('click', () => finish(null));
    dom.use.addEventListener('click', () => finish(Object.assign({}, cur.ans)));
    back.addEventListener('pointerdown', (e) => { if (e.target === back) finish(null); });
    window.addEventListener('keydown', (e) => {
      if (!cur) return;
      if (e.key === 'Escape') finish(null);
      else if (e.key === 'Enter' && !e.isComposing && !(e.target && /^(TEXTAREA|SELECT)$/.test(e.target.tagName))) {
        // a focused choice button picks that choice; anywhere else Enter = "Use this"
        if (e.target && e.target.closest && e.target.closest('.io-qs button')) return;
        e.preventDefault(); finish(Object.assign({}, cur.ans));
      }
    });
    q('.io-fit').addEventListener('click', () => { if (cur) { cur.view = Object.assign({}, cur.full); applyView(); } });
    // zoom / pan
    let drag = null;
    dom.svg.addEventListener('wheel', (e) => {
      if (!cur) return; e.preventDefault();
      const v = cur.view, r = dom.svg.getBoundingClientRect();
      const mx = v.x + ((e.clientX - r.left) / r.width) * v.w, my = v.y + ((e.clientY - r.top) / r.height) * v.h;
      const k = Math.exp(e.deltaY * 0.0015);
      cur.view = { x: mx - (mx - v.x) * k, y: my - (my - v.y) * k, w: v.w * k, h: v.h * k };
      applyView();
    }, { passive: false });
    dom.svg.addEventListener('pointerdown', (e) => { if (!cur) return; drag = { x: e.clientX, y: e.clientY, v: Object.assign({}, cur.view) }; dom.svg.setPointerCapture(e.pointerId); dom.tip.hidden = true; });
    dom.svg.addEventListener('pointermove', (e) => {
      if (!cur) return;
      if (drag) {
        const r = dom.svg.getBoundingClientRect();
        cur.view.x = drag.v.x - ((e.clientX - drag.x) / r.width) * cur.view.w;
        cur.view.y = drag.v.y - ((e.clientY - drag.y) / r.height) * cur.view.h;
        applyView();
        return;
      }
      hover(e);
    });
    dom.svg.addEventListener('pointerleave', () => { dom.tip.hidden = true; });
    const end = () => { drag = null; };
    dom.svg.addEventListener('pointerup', end); dom.svg.addEventListener('pointercancel', end);
  }

  function hover(e) {
    const g = e.target.closest && e.target.closest('[data-i]');
    if (!g || !cur.res) { dom.tip.hidden = true; return; }
    const p = cur.res.parts[+g.getAttribute('data-i')];
    if (!p) { dom.tip.hidden = true; return; }
    const U = root.Units;
    const n = (p.texts || []).length;
    dom.tip.textContent = `${cur.info.partName(p.ti, cur.res.types)} · ${U.size(p.w, p.h)}${n ? ` · ${T('part.texts', { n })}` : ''}`;
    const box = dom.tip.parentNode.getBoundingClientRect();
    dom.tip.hidden = false;
    let x = e.clientX - box.left + 12, y = e.clientY - box.top + 12;
    if (x + dom.tip.offsetWidth > box.width) x = e.clientX - box.left - dom.tip.offsetWidth - 8;
    dom.tip.style.left = x + 'px'; dom.tip.style.top = y + 'px';
  }

  function finish(ans) {
    if (!cur) return;
    const cb = cur.cb;
    cur = null;
    dom.back.hidden = true;
    dom.tip.hidden = true;
    cb(ans);
  }

  const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
  const ring = (pts, ox, oy) => 'M' + pts.map((p) => (p[0] + ox).toFixed(3) + ' ' + (p[1] + oy).toFixed(3)).join('L');
  function textEl(t, ox, oy, parent, cls) {
    const e = el('text', { transform: `translate(${(t.x + ox).toFixed(3)} ${(t.y + oy).toFixed(3)})${t.rot ? ` rotate(${t.rot})` : ''}`, 'font-size': t.h, 'text-anchor': t.anchor || 'start', class: cls }, parent);
    e.textContent = t.str; // user data: textContent, never markup
    return e;
  }

  function bounds(res) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (ox, oy, w, h) => { x0 = Math.min(x0, ox); y0 = Math.min(y0, oy); x1 = Math.max(x1, ox + w); y1 = Math.max(y1, oy + h); };
    for (const p of res.parts) add(p.origin[0], p.origin[1], p.w, p.h);
    if (res.sheet) add(res.sheet.origin[0], res.sheet.origin[1], res.sheet.w, res.sheet.h);
    return x0 <= x1 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 100, h: 100 };
  }
  function fitBox(b) {
    const ar = dom.svg.clientWidth > 10 && dom.svg.clientHeight > 10 ? dom.svg.clientWidth / dom.svg.clientHeight : 1.3;
    const w = Math.max(b.w, 1e-6), h = Math.max(b.h, 1e-6);
    let vw = w * 1.08, vh = h * 1.08;
    if (vw / vh < ar) vw = vh * ar; else vh = vw / ar;
    return { x: b.x + w / 2 - vw / 2, y: b.y + h / 2 - vh / 2, w: vw, h: vh };
  }
  function applyView() { const v = cur.view; dom.svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`); }

  function draw() {
    const res = cur.res, g = dom.draw;
    g.innerHTML = '';
    if (res.sheet) {
      const s = res.sheet;
      el('path', { d: ring(s.outer, s.origin[0], s.origin[1]) + 'Z', class: 'io-sheet' }, g);
      for (const t of s.texts || []) textEl(t, s.origin[0], s.origin[1], g, 'io-text');
    }
    // big parts first so small ones lying in their holes stay visible
    res.parts.map((p, i) => ({ p, i })).sort((a, b) => b.p.w * b.p.h - a.p.w * a.p.h).forEach(({ p, i }) => {
      const [ox, oy] = p.origin;
      const pg = el('g', { 'data-i': i, class: 'io-part' }, g);
      el('path', { d: [p.outer].concat(p.holes).map((r) => ring(r, ox, oy) + 'Z').join(''), fill: cur.info.color(p.ti), 'fill-rule': 'evenodd', class: 'io-shape' }, pg);
      if (p.extras.length) el('path', { d: p.extras.map((x) => ring(x.pts, ox, oy) + (x.closed ? 'Z' : '')).join(''), class: 'io-extra' }, pg);
      for (const t of p.texts || []) textEl(t, ox, oy, pg, 'io-text');
    });
    for (const t of res.looseTexts || []) textEl(t, 0, 0, g, 'io-text loose');
  }

  function questionsFor(res) {
    const q = [];
    if (res.nested && res.nested.single) q.push('outerAsSheet');
    if (res.nested && res.nested.inHoles) q.push('nested');
    if (cur.info.texts) q.push('texts');
    return q;
  }

  function hintFor(k, res) {
    const U = root.Units, n = res.nested || {};
    if (k === 'outerAsSheet') {
      const s = cur.sheetSize;
      return T('io.hint.sheet', { size: s ? ` (${U.size(s.w, s.h, { digits: U.isInch() ? 2 : 0 })})` : '' });
    }
    if (k === 'nested') return T('io.hint.nested', { n: n.inHoles });
    return T('io.hint.texts', { n: cur.info.texts });
  }

  function render() {
    const res = cur.res = cur.info.build(cur.ans);
    const qs = questionsFor(res);
    dom.qs.innerHTML = '';
    if (!qs.length) {
      const p = document.createElement('p');
      p.className = 'io-none';
      p.textContent = T('io.none');
      dom.qs.appendChild(p);
    }
    for (const k of qs) {
      const Q = QUESTIONS[k];
      const box = document.createElement('div');
      box.className = 'io-q';
      box.setAttribute('role', 'radiogroup');
      const h = document.createElement('b'); h.textContent = T(Q.title);
      const hint = document.createElement('p'); hint.className = 'io-hint'; hint.textContent = hintFor(k, res);
      const row = document.createElement('div'); row.className = 'io-opts';
      for (const [v, label] of Q.opts) {
        const b = document.createElement('button');
        b.type = 'button';
        const on = cur.ans[k] === v;
        b.className = 'io-opt' + (on ? ' on' : '');
        b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', on);
        b.textContent = T(label);
        b.addEventListener('click', () => { if (cur.ans[k] === v) return; cur.ans[k] = v; render(); });
        row.appendChild(b);
      }
      box.append(h, hint, row);
      dom.qs.appendChild(box);
    }
    // summary
    const U = root.Units, pcs = res.parts.length;
    const bits = [T('io.sum.pieces', { n: pcs }) + (res.types !== pcs ? ` (${T('io.sum.diff', { n: res.types })})` : '')];
    if (res.sheet) bits.push(T('io.sum.sheet', { size: U.size(res.sheet.w, res.sheet.h, { digits: U.isInch() ? 2 : 0 }) }));
    if (cur.info.texts) bits.push(cur.ans.texts === 'info' ? T('io.sum.textsInfo', { n: cur.info.texts }) : T('io.sum.textsOut'));
    dom.sum.textContent = bits.join(' · ');
    dom.use.hidden = !qs.length;
    dom.foot.hidden = !qs.length;
    dom.cancel.textContent = qs.length ? T('io.cancel') : T('io.close');
    const b = bounds(res);
    dom.size.textContent = U.size(b.w, b.h);
    draw();
  }

  function open(info, cb) {
    if (!dom) build();
    if (root.I18n) root.I18n.apply(dom.back); // the language may have changed since the dialog was built
    if (cur) finish(null);
    cur = { info, cb, ans: Object.assign({}, info.initial || info.current), view: null, full: null, res: null };
    dom.file.textContent = info.name;
    // size of the outer outline, for the sheet question
    const asSheet = info.build(Object.assign({}, cur.ans, { outerAsSheet: true }));
    cur.sheetSize = asSheet.sheet ? { w: asSheet.sheet.w, h: asSheet.sheet.h } : null;
    dom.back.hidden = false;
    render();
    cur.full = fitBox(bounds(asSheet.sheet ? asSheet : cur.res));
    cur.view = Object.assign({}, cur.full);
    applyView();
    (dom.use.hidden ? dom.cancel : dom.use).focus();
  }

  root.ImportOptions = { open, isOpen: () => !!cur };
})(typeof self !== 'undefined' ? self : globalThis);
