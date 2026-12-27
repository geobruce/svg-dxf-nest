/* Import options for one file: a large colour preview of what was detected, plus only the questions
 * that apply to this drawing:
 *   - "Is the outer outline your sheet?"  (one outline holds every other shape)
 *   - "Shapes inside holes"               (keep each outline whole, or separate them)
 *   - "Texts"                             (keep as information: shown, never cut; or leave them out)
 * The preview follows the answers live. With no question to ask it is a plain preview.
 *
 * ImportOptions.open(info, cb)
 *   info.name           file name (shown as text)
 *   info.current        {nested: 'separate'|'keep', outerAsSheet: bool, together: 'apart'|'groups'|'all', texts: 'info'|'drop'} in use now
 *   info.initial        answers to pre-select (defaults the first time, else = current)
 *   info.texts          number of texts in the file (0: no texts question)
 *   info.build(opts)    -> {parts, types, sheet, looseTexts, nested}; parts are not merged, each with
 *                          outer, holes, extras, origin, w, h, texts? and ti (index of its part type)
 *   info.color(ti), info.partName(ti, types)   colour and name the parts list will use for that part type
 *   cb(opts)            "Use this"; cb(null) on Cancel / close (the current interpretation stays)
 *
 * ImportOptions.openMany(many, cb): several files in one dialog. A small picture of every file, a click shows it
 * large; an answer counts for all files (or only for the one shown), and the files can be divided over jobs.
 *   many.files          [info as above, + problems() -> number of points the geometry check found, check(done)
 *                       opens that check (null: none)]
 *   many.splits         [{id, names: job name per file, or null for one job}], many.split = id to pre-select
 *   cb({answers: [opts per file], split: id}) or cb(null)
 *   many.sheets, untouched, settings   plain sheets [{w, h, qty}] and {spacing, margin, rotations} the jobs start with; untouched:
 *                       they are still the example sheet (files that bring their own sheets then need none)
 *   the answer also has jobs: [{name (null: one job), sheets, spacing, margin, rotations}]
 * answers.roles ({layer: 'cut' | 'op' | 'info' | 'drop'}): only the layers for which the user chose something else than the guess
 * ImportOptions.materials(names) -> job names by material and thickness read from the file names */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  let dom = null, cur = null;
  const T = (k, v) => (root.I18n ? root.I18n.t(k, v) : k);

  // keys of the title and the choices of each question (see js/i18n/*.js)
  const QUESTIONS = {
    outerAsSheet: { title: 'io.q.sheet', opts: [[true, 'io.q.sheet.yes'], [false, 'io.q.sheet.no']] },
    nested: { title: 'io.q.nested', opts: [['keep', 'io.q.nested.keep'], ['separate', 'io.q.nested.sep']] },
    together: { title: 'io.q.together', opts: [['apart', 'io.q.together.apart'], ['groups', 'io.q.together.groups'], ['all', 'io.q.together.all']] },
    texts: { title: 'io.q.texts', opts: [['info', 'io.q.texts.info'], ['drop', 'io.q.texts.drop']] },
  };

  function build() {
    const back = document.createElement('div');
    back.className = 'gm-back io-back'; back.hidden = true;
    back.innerHTML =
      '<div class="gm io" role="dialog" aria-label="Preview and options" data-i18n-aria="io.title">' +
        '<div class="gm-head"><b data-i18n="io.title">Preview / options</b><span class="gm-file io-file"></span><span class="gm-size io-size"></span><button class="icon gm-x" title="Cancel (keeps the current choice)" aria-label="Close" data-i18n-title="io.x.title" data-i18n-aria="io.close">×</button></div>' +
        '<div class="gm-body">' +
          '<div class="gm-left io-left"><svg class="gm-prev io-prev" xmlns="' + NS + '"><g class="io-draw"></g></svg>' +
            '<div class="io-tip" hidden></div>' +
            '<div class="gm-prevbar"><span class="io-nav" hidden><button class="ghost small io-prevf" data-i18n-title="io.prev" data-i18n-aria="io.prev">◀</button> <button class="ghost small io-nextf" data-i18n-title="io.next" data-i18n-aria="io.next">▶</button></span><button class="ghost small io-fit" title="Show the whole drawing" data-i18n="view.fit" data-i18n-title="io.fit.title">Fit</button>' +
            '<span class="muted" data-i18n="io.legend">Every shape to cut has its own colour. Scroll to zoom, drag to move, point at a shape to see its name.</span></div>' +
            '<div class="io-files" hidden></div></div>' +
          '<div class="gm-right io-right">' +
            '<div class="io-jobs"></div>' +
            '<div class="io-qs"></div>' +
            '<div class="io-sum"></div>' +
            '<div class="io-total"></div>' +
            '<button class="ghost small io-check" type="button" hidden></button>' +
            '<p class="hint io-foot" data-i18n-html="io.foot">You can change this later with the <b>Preview / options</b> button on the file in step 1.</p>' +
            '<div class="io-btns"><button class="primary io-use" data-i18n="io.use">Use this</button><button class="ghost io-cancel" data-i18n="io.cancel">Cancel</button></div>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(back);
    if (root.I18n) root.I18n.apply(back);
    const q = (s) => back.querySelector(s);
    dom = { back, file: q('.io-file'), size: q('.io-size'), svg: q('.io-prev'), draw: q('.io-draw'), tip: q('.io-tip'), qs: q('.io-qs'), sum: q('.io-sum'), use: q('.io-use'), cancel: q('.io-cancel'), foot: q('.io-foot') };
    Object.assign(dom, { files: q('.io-files'), nav: q('.io-nav'), prev: q('.io-prevf'), next: q('.io-nextf'), check: q('.io-check'), jobs: q('.io-jobs'), total: q('.io-total') });
    dom.prev.addEventListener('click', () => step(-1));
    dom.next.addEventListener('click', () => step(1));
    dom.check.addEventListener('click', () => {
      const f = cur && cur.info;
      if (!f || !f.check) return;
      cur.busy = true;
      // the key press or click that closes the check must not reach this dialog
      f.check(() => setTimeout(() => { if (cur) { cur.busy = false; show(cur.i, true); } }, 0));
    });
    q('.gm-x').addEventListener('click', () => finish(null));
    dom.cancel.addEventListener('click', () => finish(null));
    dom.use.addEventListener('click', () => finish(result()));
    back.addEventListener('pointerdown', (e) => { if (e.target === back) finish(null); });
    window.addEventListener('keydown', (e) => {
      if (!cur || cur.busy) return;
      const typing = !!(e.target && /^(INPUT|SELECT)$/.test(e.target.tagName));
      if (e.key === 'Escape') finish(null);
      else if (cur.many && !typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); step(e.key === 'ArrowRight' ? 1 : -1); }
      else if (e.key === 'Enter' && !e.isComposing && !(e.target && /^(TEXTAREA|SELECT)$/.test(e.target.tagName))) {
        // a focused choice button picks that choice; anywhere else Enter = "Use this"
        if (e.target && e.target.closest && e.target.closest('.io-qs button, .io-jobs button, .io-jobs summary, .io-qs summary')) return;
        if (cur.many && e.target && e.target.closest && e.target.closest('.io button:not(.io-use)')) return;
        e.preventDefault(); finish(result());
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
    const cb = cur.cb, name = cur.name;
    cur = null;
    dom.back.hidden = true;
    dom.tip.hidden = true;
    cb(ans, name);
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
      el('path', { d: root.Joined.rings(p).map((r) => ring(r, ox, oy) + 'Z').join(''), fill: cur.info.color(p.ti), 'fill-rule': 'evenodd', class: 'io-shape' }, pg);
      for (const [info, cls] of [[false, 'io-extra'], [true, 'io-extra info']]) {
        const l = p.extras.filter((x) => !!x.info === info);
        if (l.length) el('path', { d: l.map((x) => ring(x.pts, ox, oy) + (x.closed ? 'Z' : '')).join(''), class: cls }, pg);
      }
      for (const t of p.texts || []) textEl(t, ox, oy, pg, 'io-text');
    });
    for (const t of res.looseTexts || []) textEl(t, 0, 0, g, 'io-text loose');
  }

  function questionsFor(res, info) {
    const q = [];
    if (res.nested && res.nested.single) q.push('outerAsSheet');
    if (res.nested && res.nested.inHoles) q.push('nested');
    if (res.nested && res.nested.groups) q.push('together');
    if ((info || cur.info).texts) q.push('texts');
    return q;
  }

  function hintFor(k, res) {
    const U = root.Units, n = res.nested || {};
    if (k === 'outerAsSheet') {
      const s = cur.sheetSize;
      return T('io.hint.sheet', { size: s ? ` (${U.size(s.w, s.h, { digits: U.isInch() ? 2 : 0 })})` : '' });
    }
    if (k === 'nested') return T('io.hint.nested', { n: n.inHoles });
    if (k === 'together') return T('io.hint.together', { n: n.groups });
    return T('io.hint.texts', { n: cur.info.texts });
  }

  // ---- what the lines of a layer are ----
  const ROLES = ['cut', 'op', 'info', 'drop'];
  // files: [{info, ans}] whose layers are set together. A table: layer, number of lines, choice
  function layerBox(files) {
    const by = new Map();
    for (const f of files) for (const l of f.info.build(f.ans).layers || []) {
      const g = by.get(l.layer) || { n: 0, guess: l.guess, roles: new Set(), files: [] };
      g.n += l.n; g.roles.add(l.role); g.files.push([f, l.guess]); by.set(l.layer, g);
    }
    if (by.size < 2) return null;
    const box = document.createElement('div'); box.className = 'io-layers';
    const h = document.createElement('b'); h.textContent = T('io.layers'); box.appendChild(h);
    const p = document.createElement('p'); p.className = 'io-hint'; p.textContent = T('io.layers.hint'); box.appendChild(p);
    for (const [layer, g] of by) {
      const row = document.createElement('label'), name = document.createElement('span'), n = document.createElement('small'), s = document.createElement('select');
      name.textContent = layer || T('io.layers.none'); name.title = name.textContent; n.textContent = g.n;
      const ink = /(?:^| )(#[0-9a-f]{6})$/i.exec(layer); // (an SVG file: the colour of the lines)
      if (ink) { const sw = document.createElement('i'); sw.className = 'io-ink'; sw.style.background = ink[1]; name.prepend(sw); }
      if (g.roles.size > 1) s.add(new Option('…', '', true, true));
      for (const k of ROLES) s.add(new Option(T('io.role.' + k), k, false, g.roles.size === 1 && g.roles.has(k)));
      s.addEventListener('change', () => {
        if (!s.value) return;
        for (const [f, guess] of g.files) { const r = Object.assign({}, f.ans.roles); if (s.value === guess) delete r[layer]; else r[layer] = s.value; f.ans.roles = r; }
        sizeOf(); render();
      });
      row.append(name, n, s); box.appendChild(row);
    }
    return box;
  }

  // ---- the jobs the files go to, each with its sheets and spacing ----
  // cur.sets: split + job name -> {sheets: null (as they are) | [{w, h, qty}], spacing, margin, rotations}
  function jobsNow() {
    const sp = cur.many.splits.find((s) => s.id === cur.split), by = new Map();
    cur.files.forEach((f, i) => { const n = sp && sp.names ? sp.names[i] : null; if (!by.has(n)) by.set(n, []); by.get(n).push(f); });
    return [...by].map(([name, files]) => {
      const key = JSON.stringify([cur.split, name]);
      if (!cur.sets.has(key)) cur.sets.set(key, Object.assign({ sheets: null }, cur.many.settings));
      return { name, files, key, set: cur.sets.get(key) };
    });
  }
  const drawnSheets = (j) => j.files.filter((f) => f.info.build(f.ans).sheet).length;
  const sheetsFor = (j) => (j.set.sheets || (cur.many.untouched && drawnSheets(j) ? [] : cur.many.sheets || [])).map((s) => Object.assign({}, s));
  function numField(label, value, min, put, plain) {
    const U = root.Units, l = document.createElement('label'), t = document.createElement('span'), i = document.createElement('input');
    t.textContent = label; i.type = 'text'; i.inputMode = 'decimal'; i.value = plain ? value : U.inp(value, 2);
    i.addEventListener('input', () => { const s = i.value.replace(',', '.'), v = plain ? parseInt(s, 10) : U.parse(s), ok = v >= min; i.classList.toggle('bad', !ok); i.setAttribute('aria-invalid', !ok); if (ok) put(v); });
    l.append(t, i);
    return l;
  }
  // the name of a job, to change on the spot
  function nameField(value, put) {
    const l = document.createElement('label'), t = document.createElement('span'), i = document.createElement('input');
    l.className = 'io-jobname'; t.textContent = T('io.job.name'); i.type = 'text'; i.maxLength = 60; i.value = value;
    i.addEventListener('input', () => put(i.value.trim()));
    l.append(t, i);
    return l;
  }
  function jobCard(j, many) {
    const d = document.createElement('details'), sum = document.createElement('summary'), U = root.Units, u = U.label(), set = j.set;
    d.className = 'io-job'; d.open = cur.openJobs.has(j.key);
    d.addEventListener('toggle', () => { if (cur) { if (d.open) cur.openJobs.add(j.key); else cur.openJobs.delete(j.key); } });
    const pieces = j.files.reduce((n, f) => n + f.pieces, 0), b = document.createElement('b'), about = document.createElement('small');
    const nameNow = () => set.title || j.name || cur.many.job || T('io.job.setup');
    b.textContent = nameNow();
    const drawn = drawnSheets(j), line = () => {
      const n = sheetsFor(j), bits = n.map((s) => `${s.inf ? '∞' : s.qty} × ${U.size(s.w, s.h, { digits: U.isInch() ? 2 : 0 })}`);
      if (drawn) bits.unshift(T('io.job.drawn', { n: drawn }));
      about.textContent = [`${T('io.files', { n: j.files.length })}, ${T('io.sum.pieces', { n: pieces })}`, bits.join(' + ') || T('io.job.noSheets'), T('io.job.gap', { v: U.fmtU(set.spacing, { digits: U.isInch() ? 3 : 1 }) })].join(' · ');
      about.classList.toggle('bad', !bits.length);
    };
    line();
    sum.append(b, about); d.appendChild(sum);
    const box = document.createElement('div'); box.className = 'io-jobset';
    box.appendChild(nameField(set.title != null ? set.title : j.name || cur.many.job || '', (v) => { set.title = v; b.textContent = nameNow(); }));
    const h = document.createElement('b'); h.textContent = T('nav.sheets'); box.appendChild(h);
    if (drawn) { const p = document.createElement('p'); p.className = 'io-hint'; p.textContent = T('io.job.drawn.hint', { n: drawn }); box.appendChild(p); }
    const mine = () => { if (!set.sheets) set.sheets = sheetsFor(j); return set.sheets; };
    sheetsFor(j).forEach((s, i) => {
      const row = document.createElement('div'); row.className = 'io-sheetrow';
      row.append(numField(T('io.job.w', { u }), s.w, 1, (v) => { mine()[i].w = v; line(); }), numField(T('io.job.h', { u }), s.h, 1, (v) => { mine()[i].h = v; line(); }), numField(T('io.job.qty'), s.qty, 1, (v) => { mine()[i].qty = v; delete mine()[i].inf; line(); }, true));
      const x = document.createElement('button'); x.type = 'button'; x.className = 'ghost small'; x.textContent = '×'; x.title = T('io.job.del'); x.setAttribute('aria-label', x.title);
      x.addEventListener('click', () => { mine().splice(i, 1); render(); });
      row.appendChild(x); box.appendChild(row);
    });
    const add = document.createElement('button'); add.type = 'button'; add.className = 'ghost small'; add.textContent = T('io.job.add');
    add.addEventListener('click', () => { const l = mine(), last = l[l.length - 1] || (cur.many.sheets || [])[0] || { w: 1000, h: 500 }; l.push({ w: last.w, h: last.h, qty: 1 }); render(); });
    box.appendChild(add);
    const row = document.createElement('div'); row.className = 'io-sheetrow';
    row.append(numField(T('io.job.spacing', { u }), set.spacing, 0, (v) => { set.spacing = v; line(); }), numField(T('io.job.margin', { u }), set.margin, 0, (v) => { set.margin = v; }), numField(T('io.job.rot'), set.rotations, 1, (v) => { set.rotations = Math.min(360, v); }, true));
    box.appendChild(row);
    if (many) {
      const all = document.createElement('button'); all.type = 'button'; all.className = 'link'; all.textContent = T('io.job.all');
      all.addEventListener('click', () => { for (const o of jobsNow()) if (o.set !== set) Object.assign(o.set, { spacing: set.spacing, margin: set.margin, rotations: set.rotations, sheets: set.sheets && set.sheets.map((s) => Object.assign({}, s)) }); render(); });
      box.appendChild(all);
    }
    const lb = layerBox(j.files);
    if (lb) box.appendChild(lb);
    d.appendChild(box);
    return d;
  }

  // ---- several files ----
  const result = () => (cur.many ? { answers: cur.files.map((f) => Object.assign({}, f.ans)), split: cur.split, jobs: jobsNow().map((j) => ({ name: j.name, title: j.set.title, sheets: sheetsFor(j), spacing: j.set.spacing, margin: j.set.margin, rotations: j.set.rotations })) } : Object.assign({}, cur.ans));
  function step(d) { if (cur && cur.many) show((cur.i + d + cur.files.length) % cur.files.length); }
  function show(i, redo) {
    const f = cur.files[i];
    cur.i = i; cur.info = f.info; cur.ans = f.ans;
    if (redo) f.thumbFor = null;
    sizeOf();
    render();
    home();
    const c = dom.files.children[i];
    if (c) c.scrollIntoView({ block: 'nearest' });
  }
  function choose(k, v) {
    if (cur.many && cur.scope === 'all') {
      for (const f of cur.files) if (f === cur.files[cur.i] || questionsFor(f.info.build(f.ans), f.info).includes(k)) f.ans[k] = v;
    } else { if (cur.ans[k] === v) return; cur.ans[k] = v; }
    render();
  }
  function radioRow(box, opts, value, pick) {
    const row = document.createElement('div'); row.className = 'io-opts';
    for (const [v, label] of opts) {
      const b = document.createElement('button');
      b.type = 'button';
      const on = value === v;
      b.className = 'io-opt' + (on ? ' on' : '');
      b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', on);
      b.textContent = label;
      b.addEventListener('click', () => pick(v));
      row.appendChild(b);
    }
    box.appendChild(row);
  }
  function questionBox(title, hint) {
    const box = document.createElement('div');
    box.className = 'io-q'; box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', title);
    const h = document.createElement('b'); h.textContent = title;
    box.appendChild(h);
    if (hint) { const p = document.createElement('p'); p.className = 'io-hint'; p.textContent = hint; box.appendChild(p); }
    return box;
  }
  function thumb(f, res) {
    const svg = document.createElementNS(NS, 'svg'), b = bounds(res);
    svg.setAttribute('viewBox', `${b.x - b.w * 0.02} ${b.y - b.h * 0.02} ${b.w * 1.04} ${b.h * 1.04}`);
    if (res.sheet) el('path', { d: ring(res.sheet.outer, res.sheet.origin[0], res.sheet.origin[1]) + 'Z', class: 'io-sheet' }, svg);
    res.parts.slice().sort((a, c) => c.w * c.h - a.w * a.h).forEach((p) => el('path', { d: root.Joined.rings(p).map((r) => ring(r, p.origin[0], p.origin[1]) + 'Z').join(''), fill: f.info.color(p.ti), 'fill-rule': 'evenodd', class: 'io-shape' }, svg));
    return svg;
  }
  function renderMany() {
    let total = 0;
    cur.files.forEach((f, i) => {
      const res = f.info.build(f.ans), key = JSON.stringify(f.ans), bad = f.info.problems ? f.info.problems() : 0;
      f.pieces = res.parts.length; total += f.pieces;
      let c = dom.files.children[i];
      if (!c) {
        c = document.createElement('button'); c.type = 'button'; c.className = 'io-file-card';
        c.addEventListener('click', () => show(i));
        c.append(document.createElement('div'), document.createElement('b'), document.createElement('small'));
        dom.files.appendChild(c);
      }
      if (f.thumbFor !== key) { c.children[0].replaceChildren(thumb(f, res)); f.thumbFor = key; }
      c.children[1].textContent = f.info.name.replace(/\.(svg|dxf|nsp)$/i, '');
      c.children[2].textContent = T('io.sum.pieces', { n: f.pieces }) + (bad ? ' · ⚠' : '');
      c.title = f.info.name + (bad ? '\n' + T('io.check', { n: bad }) : '');
      c.classList.toggle('on', i === cur.i); c.classList.toggle('warn', !!bad);
      c.setAttribute('aria-pressed', i === cur.i);
    });
    const bad = cur.info.problems ? cur.info.problems() : 0;
    dom.check.hidden = !bad || !cur.info.check;
    dom.check.textContent = '⚠ ' + T('io.check', { n: bad });
    dom.file.textContent = `${cur.i + 1} / ${cur.files.length} · ${cur.info.name}`;
    dom.jobs.innerHTML = '';
    const box = questionBox(T('io.q.jobs'), T('io.hint.jobs'));
    const count = (s) => (s.names ? new Set(s.names).size : 1);
    radioRow(box, cur.many.splits.map((s) => [s.id, T('io.q.jobs.' + s.id, { n: count(s) })]), cur.split, (v) => { cur.split = v; render(); });
    const jobs = jobsNow(), at = dom.qs.parentNode.scrollTop;
    if (!cur.openJobs) cur.openJobs = new Set(jobs.length < 2 ? [jobs[0].key] : []);
    for (const j of jobs) box.appendChild(jobCard(j, jobs.length > 1));
    dom.jobs.appendChild(box);
    dom.qs.parentNode.scrollTop = at;
    const all = document.createElement('div'); all.className = 'io-sum';
    all.textContent = T('io.total', { files: T('io.files', { n: cur.files.length }), pieces: T('io.sum.pieces', { n: total }) });
    dom.total.replaceChildren(all);
  }

  /* The job each file belongs to, from its name: the name without its sheet number (sheet-01_birch-ply-18mm ->
   * birch-ply-18mm). When that leaves every file with a name of its own (side_18mm, door_18mm, back_6mm), only the
   * thickness counts. null: no thickness in the names, or all the same. sure: files really share a material. */
  function materials(names) {
    const THICK = /(?:^|[^\dx×.,])(\d+(?:[.,]\d+)?)[\s-]*mm(?![a-z])/i;
    const NUMBER = /(^|[_\s-])(?:(?:sheet|plate|board|nest|page|part|plaat|blad|platte|chapa|tablero|hoja|t[oô]le|panneau|feuille|no|nr)[_\s-]*)?\d+(?![\d.,]*[\s-]*mm)(?=$|[_\s-])/gi;
    const bases = names.map((n) => n.replace(/\.[a-z]{3}$/i, '').replace(/\s*\(\d+\)$/, ''));
    const thick = bases.map((b) => { const m = b.match(THICK); return m ? m[1].replace(',', '.') + ' mm' : ''; });
    if (new Set(thick).size < 2 && !thick[0]) return null;
    let labels = bases.map((b) => b.replace(NUMBER, '$1').replace(/([_\s-])[_\s-]+/g, '$1').replace(/^[_\s-]+|[_\s-]+$/g, '') || b);
    if (new Set(labels.map((l) => l.toLowerCase())).size === names.length) labels = thick;
    const kinds = new Set(labels.map((l) => l.toLowerCase())).size;
    if (kinds < 2) return null;
    const first = new Map(); // one spelling per material
    labels = labels.map((l) => { const k = l.toLowerCase(); if (!first.has(k)) first.set(k, l); return first.get(k); });
    return { labels, sure: kinds < names.length };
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
    if (cur.many && qs.length) {
      const box = questionBox(T('io.scope'));
      box.classList.add('io-scope');
      radioRow(box, [['all', T('io.scope.all', { n: cur.files.length })], ['one', T('io.scope.one')]], cur.scope, (v) => { cur.scope = v; render(); });
      dom.qs.appendChild(box);
    }
    for (const k of qs) {
      const Q = QUESTIONS[k];
      const box = questionBox(T(Q.title), hintFor(k, res));
      radioRow(box, Q.opts.map(([v, label]) => [v, T(label)]), cur.ans[k], (v) => choose(k, v));
      dom.qs.appendChild(box);
    }
    const lb = cur.many ? null : layerBox([{ info: cur.info, ans: cur.ans }]);
    if (lb) { const n = dom.qs.querySelector('.io-none'); if (n) n.remove(); lb.classList.add('io-q'); dom.qs.appendChild(lb); }
    // summary
    const U = root.Units, pcs = res.parts.length;
    const bits = [T('io.sum.pieces', { n: pcs }) + (res.types !== pcs ? ` (${T('io.sum.diff', { n: res.types })})` : '')];
    if (res.sheet) bits.push(T('io.sum.sheet', { size: U.size(res.sheet.w, res.sheet.h, { digits: U.isInch() ? 2 : 0 }) }));
    if (cur.info.texts) bits.push(cur.ans.texts === 'info' ? T('io.sum.textsInfo', { n: cur.info.texts }) : T('io.sum.textsOut'));
    dom.sum.textContent = bits.join(' · ');
    const ask = !!cur.many || qs.length > 0 || !!lb || !!cur.info.job;
    dom.use.hidden = !ask;
    dom.foot.hidden = !ask;
    dom.cancel.textContent = ask ? T('io.cancel') : T('io.close');
    const b = bounds(res);
    dom.size.textContent = U.size(b.w, b.h);
    draw();
    if (cur.many) renderMany();
  }

  // size of the outer outline, for the sheet question
  function sizeOf() {
    cur.asSheet = cur.info.build(Object.assign({}, cur.ans, { outerAsSheet: true }));
    cur.sheetSize = cur.asSheet.sheet ? { w: cur.asSheet.sheet.w, h: cur.asSheet.sheet.h } : null;
  }
  function home() {
    cur.full = fitBox(bounds(cur.asSheet.sheet ? cur.asSheet : cur.res));
    cur.view = Object.assign({}, cur.full);
    applyView();
  }
  function start(c) {
    if (!dom) build();
    if (root.I18n) root.I18n.apply(dom.back); // the language may have changed since the dialog was built
    if (cur) finish(null);
    cur = c;
    const many = !!cur.many;
    dom.back.firstElementChild.classList.toggle('many', many);
    dom.files.hidden = dom.nav.hidden = !many;
    dom.files.innerHTML = dom.jobs.innerHTML = dom.total.innerHTML = '';
    dom.check.hidden = true;
    dom.back.hidden = false;
  }
  function openMany(many, cb) {
    start({ many, cb, files: many.files.map((info) => ({ info, ans: Object.assign({}, info.initial || info.current) })), sets: new Map(), openJobs: null, i: 0, scope: 'all', split: many.split, view: null, full: null, res: null });
    show(0);
    dom.use.focus({ preventScroll: true });
    dom.qs.parentNode.scrollTop = 0;
  }

  function open(info, cb) {
    start({ info, cb, ans: Object.assign({}, info.initial || info.current), view: null, full: null, res: null });
    dom.file.textContent = info.name;
    if (info.job) dom.jobs.appendChild(nameField(info.job, (v) => { cur.name = v; }));
    sizeOf();
    render();
    home();
    (dom.use.hidden ? dom.cancel : dom.use).focus();
  }

  root.ImportOptions = { open, openMany, materials, isOpen: () => !!cur };
})(typeof self !== 'undefined' ? self : globalThis);
