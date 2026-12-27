/* The material library: the sheets you have in stock, kept in this browser (localStorage 'nest-stock'), with a file as backup.
 *   Stock.list() -> [{id, material, th (thickness in mm or null), w, h, qty, grain, shape?}], get(id), add(entry) -> id (equal plain sheets are
 *     added up), update(id, patch), remove(id)
 *   Stock.book(key, name, uses) an export takes sheets: uses = {id: how many}. key belongs to one nesting: exporting it again (another
 *     format, a better layout) replaces what it took before, so nothing is taken twice. -> {took: [{id, n, left, short}], again} or null when
 *     nothing changed. A library never goes below zero: short = how many it did not have.
 *   Stock.booked(key, id), putBack(key) (the export was not cut after all), log() (the last exports)
 *   Stock.toText(), fromText(text) -> how many entries were read (the same id is replaced, the rest is added)
 *   Stock.open(host) the dialog; host: see js/app.js
 * Everything reads the store anew, so two open tabs do not overwrite each other. */
(function (root) {
  'use strict';
  const KEY = 'nest-stock', LOG_MAX = 40;
  const num = (v) => typeof v === 'number' && isFinite(v), pos = (v) => num(v) && v > 0;
  const ring = (r) => Array.isArray(r) && r.length > 2 && r.every((p) => Array.isArray(p) && num(p[0]) && num(p[1]));
  let seq = 0;
  const newId = () => 'm' + Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 6);
  // only what is known and sound: the store and a file may hold anything
  function clean(e) {
    if (!e || typeof e !== 'object' || !pos(e.w) || !pos(e.h)) return null;
    const o = { id: typeof e.id === 'string' && /^[\w-]{1,40}$/.test(e.id) ? e.id : newId(), material: String(e.material == null ? '' : e.material).trim().slice(0, 60), th: pos(e.th) ? e.th : null,
      w: e.w, h: e.h, qty: num(e.qty) ? Math.min(99999, Math.max(0, Math.round(e.qty))) : 0, grain: e.grain === 0 || e.grain === 90 ? e.grain : null };
    const s = e.shape;
    if (s && Array.isArray(s.rings) && s.rings.length && s.rings.every(ring)) o.shape = { kind: ['L', 'U', 'tri', 'round', 'photo'].includes(s.kind) ? s.kind : 'drawn', p: s.p && typeof s.p === 'object' ? s.p : null, rings: s.rings.map((r) => r.map((p) => [p[0], p[1]])) };
    return o;
  }
  function cleanLog(l) {
    if (!l || typeof l.key !== 'string' || !l.uses || typeof l.uses !== 'object') return null;
    const uses = {}; for (const [k, n] of Object.entries(l.uses)) if (pos(n)) uses[k] = Math.round(n);
    return { key: l.key, name: String(l.name || '').slice(0, 80), at: num(l.at) ? l.at : 0, uses };
  }
  const store = () => { try { return root.localStorage || null; } catch (e) { return null; } };
  function read() {
    let d = null;
    try { d = JSON.parse(store().getItem(KEY)); } catch (e) { /* none, or broken */ }
    const seen = new Set();
    return { items: (d && Array.isArray(d.items) ? d.items : []).map(clean).filter((x) => x && !seen.has(x.id) && seen.add(x.id)), log: (d && Array.isArray(d.log) ? d.log : []).map(cleanLog).filter(Boolean) };
  }
  function write(d) { try { store().setItem(KEY, JSON.stringify({ items: d.items, log: d.log.slice(-LOG_MAX) })); return true; } catch (e) { return false; } }
  const same = (a, b) => !a.shape && !b.shape && a.material.toLowerCase() === b.material.toLowerCase() && a.th === b.th && a.grain === b.grain && Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01;
  function add(e) {
    const o = clean(Object.assign({}, e, { id: null })), d = read();
    if (!o) return null;
    const was = d.items.find((x) => same(x, o));
    if (was) was.qty += o.qty; else d.items.push(o);
    return write(d) ? (was || o).id : null;
  }
  function update(id, patch) {
    const d = read(), i = d.items.findIndex((x) => x.id === id);
    if (i < 0) return false;
    const o = clean(Object.assign({}, d.items[i], patch, { id }));
    if (!o) return false;
    d.items[i] = o;
    return write(d);
  }
  function book(key, name, uses) {
    const d = read(), at = d.log.findIndex((l) => l.key === key), old = at >= 0 ? d.log[at].uses : {}, now = {}, took = [];
    for (const id of new Set(Object.keys(old).concat(Object.keys(uses)))) {
      const e = d.items.find((x) => x.id === id);
      if (!e) continue; // (deleted from the library)
      const want = Math.max(0, Math.round(uses[id] || 0)), had = old[id] || 0, got = Math.min(want, e.qty + had);
      e.qty += had - got;
      if (got) now[id] = got;
      if (got !== had || (want > got && !had)) took.push({ id, n: got - had, left: e.qty, short: want - got });
    }
    if (!took.length) return null;
    if (at >= 0) d.log.splice(at, 1);
    if (Object.keys(now).length) d.log.push({ key, name: String(name || ''), at: Date.now(), uses: now });
    return write(d) ? { took, again: at >= 0 } : null;
  }
  function fromText(text) {
    let f; try { f = JSON.parse(text); } catch (e) { return 0; }
    const l = (f && Array.isArray(f.items) ? f.items : []).map(clean).filter(Boolean), d = read();
    for (const e of l) { const i = d.items.findIndex((x) => x.id === e.id); if (i >= 0) d.items[i] = e; else d.items.push(e); }
    return l.length && write(d) ? l.length : 0;
  }
  const byName = (a, b) => a.material.localeCompare(b.material) || (a.th || 0) - (b.th || 0) || b.w * b.h - a.w * a.h;
  const Stock = {
    // the setting "Manage stock", kept in this browser; off (the default): no library on screen and exports take nothing. The library itself stays
    on: () => { try { return store().getItem(KEY + '-on') === '1'; } catch (e) { return false; } },
    setOn: (v) => { try { store().setItem(KEY + '-on', v ? '1' : '0'); return true; } catch (e) { return false; } },
    KEY, add, update, book, fromText,
    list: () => read().items.sort(byName),
    get: (id) => (id ? read().items.find((x) => x.id === id) || null : null),
    remove(id) { const d = read(); d.items = d.items.filter((x) => x.id !== id); return write(d); },
    booked: (key, id) => { const l = key && read().log.find((x) => x.key === key); return (l && l.uses[id]) || 0; },
    putBack: (key) => book(key, '', {}),
    log: () => read().log.slice().reverse(),
    toText: () => JSON.stringify({ app: 'svg-dxf-nest', kind: 'material library', items: read().items }, null, 1),
  };

  // ---------- the dialog ----------
  let box = null;
  function el(tag, props, ...kids) { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter((k) => k != null)); return e; }
  /* host: {T, Units, label(entry), toJob(entry), changed(), download(name, text), fill: null | {w, h, qty, grain, shape, done(id)}} (fill: a sheet of
   * the job that has to be kept in the library: only its material and thickness are still asked) */
  Stock.open = function (host) {
    Stock.close();
    const { T, Units } = host, before = document.activeElement;
    let fill = host.fill || null;
    const names = el('datalist', { id: 'stkNames' });
    const field = (key, props) => { const i = el('input', props); i.setAttribute('aria-label', T(key)); return i; };
    const f = {
      material: field('stock.material', { type: 'text', maxLength: 60, placeholder: T('stock.material.ph'), autocomplete: 'off' }),
      th: field('stock.th', { type: 'number', min: 0, step: 'any' }), w: field('stock.w', { type: 'number', min: 0, step: 'any', required: true }), h: field('stock.h', { type: 'number', min: 0, step: 'any', required: true }),
      qty: field('stock.qty', { type: 'number', min: 0, step: 1, value: 1 }),
    };
    f.material.setAttribute('list', 'stkNames');
    if (fill) { f.w.value = Units.inp(fill.w, 2); f.h.value = Units.inp(fill.h, 2); f.qty.value = fill.qty; f.w.disabled = f.h.disabled = !!fill.shape; }
    const cell = (key, input, cls) => el('label', { className: 'stk-c ' + (cls || '') }, el('span', { textContent: T(key) + (cls === 'len' ? ' (' + Units.label() + ')' : '') }), input);
    const form = el('form', { className: 'stk-add', noValidate: true }, cell('stock.material', f.material, 'mat'), cell('stock.th', f.th, 'len'), cell('stock.w', f.w, 'len'), cell('stock.h', f.h, 'len'), cell('stock.qty', f.qty, 'n'),
      el('button', { type: 'submit', className: 'primary', textContent: T(fill ? 'stock.keep' : 'stock.add') }));
    const rows = el('div', { className: 'stk-rows' }), logBox = el('div', { className: 'stk-log' });
    const say = (t) => host.toast(t), fail = () => say(T('stock.fail'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const w = fill && fill.shape ? fill.w : Units.parse(f.w.value), h = fill && fill.shape ? fill.h : Units.parse(f.h.value), th = Units.parse(f.th.value), qty = parseInt(f.qty.value, 10);
      if (!f.material.value.trim()) { f.material.focus(); return; }
      if (!(w > 0)) { f.w.focus(); return; }
      if (!(h > 0)) { f.h.focus(); return; }
      const id = add({ material: f.material.value, th: th > 0 ? th : null, w, h, qty: qty >= 0 ? qty : 1, grain: fill ? fill.grain : null, shape: fill ? fill.shape : null });
      if (!id) { fail(); return; }
      if (fill) { const done = fill.done; fill = null; Stock.close(); done(id); return; }
      f.w.value = f.h.value = ''; f.qty.value = 1; f.w.focus();
      draw(); host.changed();
    });
    function draw() {
      const l = Stock.list();
      names.replaceChildren(...[...new Set(l.map((e) => e.material).filter(Boolean))].map((m) => el('option', { value: m })));
      rows.replaceChildren();
      if (!l.length) rows.append(el('p', { className: 'hint', textContent: T('stock.none') }));
      for (const e of l) {
        const save = (p) => { if (!update(e.id, p)) fail(); draw(); host.changed(); };
        const inp = (key, type, value, get, extra) => { const i = field(key, Object.assign({ type, value }, type === 'number' ? { min: 0, step: 'any' } : {}, extra)); i.addEventListener('change', () => { const v = get(i.value); if (v === undefined) draw(); else save(v); }); return i; };
        const len = (key, k) => inp(key, 'number', Units.inp(e[k], 2), (v) => { const n = Units.parse(v); return n > 0 ? { [k]: n } : undefined; }, { disabled: !!e.shape });
        const grain = el('select', { title: T('sheet.grain.title') }, ...[['', '–'], ['0', '↔'], ['90', '↕']].map(([v, t]) => el('option', { value: v, textContent: t })));
        grain.setAttribute('aria-label', T('sheet.grain')); grain.value = e.grain == null ? '' : String(e.grain);
        grain.addEventListener('change', () => save({ grain: grain.value === '' ? null : +grain.value }));
        const use = el('button', { type: 'button', className: 'ghost small', textContent: T('stock.use'), title: T('stock.use.title'), disabled: !e.qty });
        use.addEventListener('click', () => host.toJob(Stock.get(e.id)));
        const del = el('button', { type: 'button', className: 'icon', textContent: '×', title: T('stock.del') });
        del.setAttribute('aria-label', T('stock.delOf', { name: host.label(e) }));
        del.addEventListener('click', () => { if (!root.confirm(T('stock.sure', { name: host.label(e) }))) return; if (!Stock.remove(e.id)) fail(); draw(); host.changed(); });
        rows.append(el('div', { className: 'stk-row' + (e.qty ? '' : ' out') },
          cell('stock.material', inp('stock.material', 'text', e.material, (v) => ({ material: v }), { maxLength: 60 }), 'mat'),
          cell('stock.th', inp('stock.th', 'number', e.th == null ? '' : Units.inp(e.th, 2), (v) => { const n = Units.parse(v); return { th: n > 0 ? n : null }; }), 'len'),
          cell('stock.w', len('stock.w', 'w'), 'len'), cell('stock.h', len('stock.h', 'h'), 'len'),
          cell('stock.qty', inp('stock.qty', 'number', e.qty, (v) => { const n = parseInt(v, 10); return n >= 0 ? { qty: n } : undefined; }, { step: 1 }), 'n'),
          cell('sheet.grain', grain, 'g'), el('div', { className: 'stk-b' }, e.shape ? el('small', { className: 'dim', textContent: T('stock.shaped') }) : null, use, del)));
      }
      const log = Stock.log();
      logBox.hidden = !log.length; logBox.replaceChildren(el('h4', { textContent: T('stock.log') }));
      for (const x of log.slice(0, 12)) {
        const what = Object.entries(x.uses).map(([id, n]) => { const e = l.find((y) => y.id === id); return n + ' × ' + (e ? host.label(e) : T('stock.gone')); }).join(', ');
        const back = el('button', { type: 'button', className: 'ghost small', textContent: T('stock.back'), title: T('stock.back.title') });
        back.addEventListener('click', () => { Stock.putBack(x.key); draw(); host.changed(); });
        logBox.append(el('div', { className: 'stk-l' }, el('span', { textContent: new Date(x.at).toLocaleDateString() + ' · ' + x.name + ': ' + what }), back));
      }
    }
    const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    file.addEventListener('change', async () => {
      const x = file.files[0]; file.value = '';
      if (!x) return;
      const n = fromText(await x.text());
      say(n ? T('stock.read', { n }) : T('stock.readFail')); if (n) { draw(); host.changed(); }
    });
    const out = el('button', { type: 'button', className: 'ghost small', textContent: T('stock.save') }), inn = el('button', { type: 'button', className: 'ghost small', textContent: T('stock.load') });
    out.addEventListener('click', () => host.download('material-library.json', Stock.toText())); inn.addEventListener('click', () => file.click());
    const x = el('button', { type: 'button', className: 'icon gm-x', textContent: '×', title: T('stock.close') }); x.setAttribute('aria-label', T('stock.close')); x.addEventListener('click', Stock.close);
    const dlg = el('div', { className: 'gm stk', tabIndex: -1 }, el('div', { className: 'gm-head' }, el('b', { id: 'stkTitle', textContent: T('stock.title') }), x),
      el('div', { className: 'stk-body' }, el('p', { className: 'hint', textContent: T(fill ? 'stock.hint.keep' : 'stock.hint') }), form, names, rows, logBox, el('div', { className: 'stk-foot' }, el('span', { className: 'hint', textContent: T('stock.where') }), out, inn, file)));
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'stkTitle');
    const back = el('div', { className: 'gm-back' }, dlg);
    const key = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); Stock.close(); return; }
      if (e.key !== 'Tab') return;
      const l = [...dlg.querySelectorAll('button, input, select')].filter((b) => !b.disabled && b.offsetParent), a = document.activeElement;
      if (e.shiftKey && (a === l[0] || a === dlg)) { e.preventDefault(); l[l.length - 1].focus(); } else if (!e.shiftKey && a === l[l.length - 1]) { e.preventDefault(); l[0].focus(); }
    };
    back.addEventListener('keydown', key);
    let down = null; back.addEventListener('pointerdown', (e) => { down = e.target; }); back.addEventListener('click', (e) => { if (e.target === back && down === back) Stock.close(); });
    const other = (e) => { if (e.key === KEY) draw(); };
    root.addEventListener('storage', other);
    box = { back, off: () => { root.removeEventListener('storage', other); if (before && before.isConnected && before.focus) before.focus(); } };
    draw(); document.body.append(back); (fill ? f.material : dlg).focus();
  };
  Stock.close = function () { if (!box) return; const b = box; box = null; b.back.remove(); b.off(); };
  if (typeof module !== 'undefined' && module.exports) module.exports = Stock;
  root.Stock = Stock;
})(typeof window !== 'undefined' ? window : globalThis);
