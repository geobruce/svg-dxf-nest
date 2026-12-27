/* Sheets that are cut more than once. Layouts keep one entry per sheet; `fold` gives every different sheet once with the number of times it is
 * made (sheet.times), for the drawing, the exports, the report and the production list.
 * Large series (thousands of one part): the search works on a few sheets only (plan: job.series = {N, t, si, avail}); `full` makes the whole
 * job of its fullest sheet: that sheet `times` times and one sheet with what is left. layout.base is the layout the search knows. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, SC = 1000;
  const Locks = () => root.Locks || require('./locks.js');
  const times = (s) => s.times || 1;
  const count = (layout) => ((layout && layout.sheets) || []).reduce((n, s) => n + times(s), 0);
  const poseKey = (p) => [p.t, Math.round((p.xi === undefined ? p.x * SC : p.xi) / 5), Math.round((p.yi === undefined ? p.y * SC : p.yi) / 5), Math.round((((p.angle || 0) % 360) + 360) % 360 * 100), p.flip ? 1 : 0, p.locked ? 1 : 0].join();
  const folds = new WeakMap();
  // {layout (every different sheet once, with times), first: [index in the given layout], no: [number of its entry in the folded one, from 1, per given sheet]}
  function fold(layout) {
    if (folds.has(layout)) return folds.get(layout);
    const by = new Map(), sheets = [], first = [], no = [];
    layout.sheets.forEach((s, i) => {
      const key = s.si + ':' + s.placements.map(poseKey).sort().join(';');
      let k = by.get(key);
      if (k === undefined || layout.start) { k = sheets.length; by.set(key, k); sheets.push(Object.assign({}, s, { times: times(s) })); first.push(i); } else sheets[k].times += times(s);
      no.push(k + 1);
    });
    const f = { layout: Object.assign({}, layout, { sheets }), first, no };
    folds.set(layout, f);
    return f;
  }
  const no = (layout, i) => (layout && layout.sheets[i] ? fold(layout).no[i] : i + 1);

  const FROM = 500; // pieces from which on a job of one part is a series
  // most: copies of the part that could be on one sheet at the very most. null: nest it as usual
  const plan = (N, most) => { const C = 2 * Math.min(400, most) + 1; return N >= FROM && most >= 1 && N >= 2 * C ? { copies: C } : null; };
  const made = new WeakMap();
  function full(layout, job) {
    if (!layout || layout.series || layout.start) return layout;
    const hit = made.get(layout);
    if (hit && hit.job === job) return hit.full;
    const { N, t, si, avail } = job.series;
    let one = null;
    for (const s of layout.sheets) if (s.si === si && (!one || s.placements.length > one.placements.length)) one = s;
    if (!one) return layout;
    const n = one.placements.length, k = Math.min(Math.floor(N / n), avail), r = N - k * n, sheets = [];
    if (k) sheets.push(Object.assign({}, one, { times: k, placements: one.placements.map((p, i) => Object.assign({}, p, { id: i })) }));
    let left = r;
    if (r && k < avail) { // the rest: the parts of the full sheet that end first, so what stays free is one piece
      const y = job.cfg.placement === 'gravity-y', ring = job.types[t].rings[0], L = Locks();
      const l = one.placements.map((p) => { const b = L.box(L.place([ring], p)); return { p, b, end: y ? b.y1 : b.x1 }; }).sort((a, b) => a.end - b.end).slice(0, r);
      const b = { minX: Math.min(...l.map((x) => x.b.x0)), minY: Math.min(...l.map((x) => x.b.y0)), maxX: Math.max(...l.map((x) => x.b.x1)), maxY: Math.max(...l.map((x) => x.b.y1)) };
      sheets.push(Object.assign({}, one, { times: 1, placements: l.map((x, i) => Object.assign({}, x.p, { id: n + i })), bbMM: b, bb: { minX: b.minX * SC, minY: b.minY * SC, maxX: b.maxX * SC, maxY: b.maxY * SC } }));
      left = 0;
    }
    const f = Object.assign({}, layout, { sheets, unplaced: Array.from({ length: left }, (_, i) => N - left + i), unplacedItems: [], series: true, base: layout });
    made.set(layout, { job, full: f });
    return f;
  }

  // ---------- production list (HTML, to print): one row per different sheet, how often to make it in front ----------
  const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // rows: [{no, times, sheet (from lookup), parts: [{t, name, n}], pieces}]
  function rows(layout, lookup) {
    return fold(layout).layout.sheets.map((s, i) => {
      const c = new Map();
      for (const p of s.placements) c.set(p.t, (c.get(p.t) || 0) + 1);
      return { no: i + 1, times: s.times, sheet: lookup.sheet(s.si), s, parts: [...c].map(([t, n]) => ({ t, n, name: lookup.part(t).name })), pieces: s.placements.length };
    });
  }
  /* o: {T (texts), lang, title, date, size(w, h) -> text, rings(part) -> outlines, material(sheet definition) -> text, file} */
  function listHTML(layout, lookup, o) {
    const R = rows(layout, lookup), T = o.T, d = (rings) => rings.map((r) => 'M' + r.map((q) => Math.round(q[0] * 10) / 10 + ' ' + Math.round(q[1] * 10) / 10).join('L') + 'Z').join(''), H = [];
    const types = new Set(), total = new Map(), sheets = new Map();
    for (const r of R) {
      for (const p of r.parts) { types.add(p.t); total.set(p.t, (total.get(p.t) || 0) + p.n * r.times); }
      const k = o.size(r.sheet.w, r.sheet.h) + '|' + (o.material(r.sheet) || ''); sheets.set(k, (sheets.get(k) || 0) + r.times);
    }
    H.push(`<!DOCTYPE html>\n<html lang="${esc(o.lang || 'en')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>
body{font:15px/1.45 system-ui,sans-serif;color:#262b2d;margin:24px auto;max-width:1000px;padding:0 16px}h1{font-size:24px;margin:0}h2{font-size:17px;margin:28px 0 6px}.meta{color:#55605f;margin:4px 0 18px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #cdcdc0;vertical-align:middle}th{font-size:12px;color:#55605f}tr{break-inside:avoid}
.x{font-size:32px;font-weight:700;white-space:nowrap}.n{text-align:right;font-variant-numeric:tabular-nums}svg{width:240px;max-height:170px;display:block}.box{width:22px;height:22px;border:2px solid #262b2d;border-radius:4px}
.wrap{overflow-x:auto}button{font:inherit;padding:6px 14px;float:right}@media print{button{display:none}body{margin:0}}</style></head><body>`);
    H.push(`<button onclick="print()">${esc(T('list.print'))}</button><h1>${esc(o.title)}</h1><div class="meta">${esc([o.date, T('n.sheets', { n: count(layout) }), T('n.pieces', { n: [...total.values()].reduce((a, b) => a + b, 0) }), o.file].filter(Boolean).join(' · '))}</div>`);
    if (layout.unplaced && layout.unplaced.length) H.push(`<p><b>${esc(T('list.left', { n: layout.unplaced.length }))}</b></p>`);
    H.push('<svg style="position:absolute;width:0;height:0"><defs>' + [...types].map((t) => `<path id="p${t}" fill-rule="evenodd" d="${d(o.rings(lookup.part(t)))}"/>`).join('') + '</defs></svg>');
    H.push(`<div class="wrap"><table><thead><tr><th>${esc(T('list.make'))}</th><th>${esc(T('list.sheet'))}</th><th></th><th>${esc(T('list.parts'))}</th><th class="n">${esc(T('list.total'))}</th><th>${esc(T('list.done'))}</th></tr></thead><tbody>`);
    for (const r of R) {
      const sw = r.sheet.w / 240, use = r.s.placements.map((p) => `<use href="#p${p.t}" transform="translate(${Math.round(p.x * 100) / 100} ${Math.round(p.y * 100) / 100}) rotate(${p.angle || 0})${p.flip ? ' scale(-1 1)' : ''}" fill="${esc(lookup.part(p.t).color || '#8ecae6')}"/>`).join('');
      H.push(`<tr><td class="x">${r.times}×</td><td><b>${esc(T('list.sheetNo', { n: r.no }))}</b><br>${esc(o.size(r.sheet.w, r.sheet.h))}${o.material(r.sheet) ? '<br>' + esc(o.material(r.sheet)) : ''}</td>` +
        `<td><svg viewBox="0 0 ${r.sheet.w} ${r.sheet.h}" stroke="#262b2d" stroke-width="${sw * 0.5}"><path d="${d(r.sheet.rings)}" fill="#f4ede1" fill-rule="evenodd"/>${use}</svg></td>` +
        `<td>${r.parts.map((p) => esc(p.n + ' × ' + p.name)).join('<br>')}</td><td class="n">${r.parts.map((p) => p.n * r.times).join('<br>')}</td><td><div class="box"></div></td></tr>`);
    }
    H.push(`</tbody></table></div><h2>${esc(T('list.material'))}</h2><table><tbody>${[...sheets].map(([k, n]) => { const [z, m] = k.split('|'); return `<tr><td class="n" style="width:90px"><b>${n}×</b></td><td>${esc(z)}${m ? ' · ' + esc(m) : ''}</td></tr>`; }).join('')}</tbody></table>`);
    H.push(`<h2>${esc(T('list.allParts'))}</h2><table><tbody>${[...total].map(([t, n]) => `<tr><td class="n" style="width:90px"><b>${n}×</b></td><td>${esc(lookup.part(t).name)}</td></tr>`).join('')}</tbody></table></body></html>`);
    return H.join('\n');
  }

  root.Series = { count, times, fold, no, plan, full, rows, listHTML, FROM };
  if (node) module.exports = root.Series;
})(typeof self !== 'undefined' ? self : globalThis);
