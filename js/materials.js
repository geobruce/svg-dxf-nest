/* Two small helpers without a page of their own:
 *   JobHelp.nameQty(name)   how many times a file is needed, read from its name: bracket.{5}.svg, leg_{quantity:4}.dxf, shelf 2x.dxf,
 *                           door-x3.svg, side_qty6.dxf, plank 4pcs.dxf (also 4st, 4 stuks); null when the name does not say. Sizes
 *                           (100x200, M5x20) and "file (2)" are not quantities.
 *   JobHelp.materials       spacing, edge, turning and sheets kept by name in this browser (localStorage, nothing else is stored):
 *                           list(), get(name), save(name, {settings, sheets}), remove(name) */
(function (root) {
  'use strict';
  const EXT = /\.(svg|dxf|nsp|txt)$/i;
  function nameQty(name) {
    const s = String(name || '').split(/[\\/]/).pop().replace(EXT, '');
    let m = /\{\s*(?:(?:quantity|qty|aantal)\s*[:=]\s*)?(\d{1,4})\s*\}/i.exec(s);
    const B = '(?:^|[\\s_.,;()\\[\\]+-])', E = '(?=$|[\\s_.,;()\\[\\]+-])';
    if (!m) m = new RegExp(B + '(?:qty|quantity|aantal)[\\s_=:-]?(\\d{1,4})' + E, 'i').exec(s);
    if (!m) m = new RegExp(B + '(\\d{1,4})[\\s_-]?(?:pcs|pc|pieces|st|stuks|stks)' + E, 'i').exec(s);
    if (m && /1st\b/i.test(m[0])) m = null; // ("1st floor")
    if (!m) { // 2x or x2 on its own; not in a size such as "100 x 200" or "20 x 3x"
      if (/\d\s*[x\u00d7]\s*\d/i.test(s)) return null;
      m = new RegExp(B + '(\\d{1,3})[x\u00d7]' + E, 'i').exec(s) || new RegExp(B + '[x\u00d7](\\d{1,3})' + E, 'i').exec(s);
    }
    const n = m ? parseInt(m[1], 10) : 0;
    return n >= 1 ? n : null;
  }

  const KEY = 'nest-materials', NUM = ['spacing', 'margin', 'keepoutGap', 'rotations', 'offcutMin'], BOOL = ['freeRotation', 'allowMirror'], FIELDS = NUM.concat(BOOL);
  const num = (v) => typeof v === 'number' && isFinite(v) && v >= 0;
  // only what is known and sound: the store may hold anything
  function clean(m) {
    if (!m || typeof m !== 'object' || typeof m.name !== 'string' || !m.name.trim()) return null;
    const settings = {}, s = m.settings || {};
    for (const f of NUM) if (num(s[f]) && (f !== 'rotations' || s[f] >= 1)) settings[f] = s[f]; else if (f === 'keepoutGap' && s[f] === null) settings[f] = null;
    for (const f of BOOL) if (typeof s[f] === 'boolean') settings[f] = s[f];
    const sheets = (Array.isArray(m.sheets) ? m.sheets : []).filter((r) => r && num(r.w) && num(r.h) && r.w > 0 && r.h > 0)
      .map((r) => Object.assign({ w: r.w, h: r.h, qty: num(r.qty) ? Math.round(r.qty) : 1, grain: r.grain === 0 || r.grain === 90 ? r.grain : null }, r.inf === true ? { inf: true } : {}));
    return { name: m.name.trim().slice(0, 60), settings, sheets };
  }
  const store = () => { try { return root.localStorage || null; } catch (e) { return null; } };
  function list() {
    try { const a = JSON.parse(store().getItem(KEY)); return (Array.isArray(a) ? a : []).map(clean).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)); } catch (e) { return []; }
  }
  function put(l) { try { store().setItem(KEY, JSON.stringify(l)); return true; } catch (e) { return false; } }
  const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const materials = {
    FIELDS, list,
    get: (name) => list().find((m) => same(m.name, name)) || null,
    save(name, m) { const c = clean(Object.assign({}, m, { name: String(name || '') })); return !!c && put(list().filter((x) => !same(x.name, c.name)).concat(c)); },
    remove: (name) => put(list().filter((x) => !same(x.name, name))),
  };
  const api = { nameQty, materials };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.JobHelp = api;
})(typeof window !== 'undefined' ? window : globalThis);
