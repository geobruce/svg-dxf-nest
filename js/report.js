/* Standalone HTML report of a nested layout (one self-contained document string). */
(function (root) {
  'use strict';

  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const r2 = (v) => Math.round(v * 100) / 100;
  const ringD = (pts) => 'M' + pts.map((p) => r3(p[0]) + ' ' + r3(p[1])).join('L') + 'Z';
  const lineD = (pts, closed) => 'M' + pts.map((p) => r3(p[0]) + ' ' + r3(p[1])).join('L') + (closed ? 'Z' : '');
  // JSON safe to embed inside <script>
  const jsonForScript = (o) => JSON.stringify(o)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

  function rot(p, a) {
    const r = (a * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
  }

  // a text kept as information ({x, y, h, rot, str, anchor} in part coordinates), placed like the part;
  // on a mirrored part it is mirrored back so it still reads
  const FLIP_ANCHOR = { start: 'end', end: 'start', middle: 'middle' };
  function textSVG(t, pl) {
    let x = t.x, r = t.rot || 0, anchor = t.anchor || 'start';
    if (pl.flip) { x = -x; r = -r; anchor = FLIP_ANCHOR[anchor] || 'start'; }
    const p = rot([x, t.y], pl.angle || 0);
    r += pl.angle || 0;
    return '<text class="tx" transform="translate(' + r3(p[0] + pl.x) + ' ' + r3(p[1] + pl.y) + ')' + (r ? ' rotate(' + r3(r) + ')' : '') +
      '" font-size="' + r3(t.h) + '" style="text-anchor:' + anchor + '">' + esc(t.str) + '</text>';
  }

  const CSS = `
:root{--ink:#1f2933;--mut:#66727f;--line:#d9dee3;--bg:#f4f6f8;--acc:#1d6fd8}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:24px 16px 60px}
h1{margin:0 0 4px;font-size:26px}h2{margin:0 0 10px;font-size:18px}
.meta{color:var(--mut);margin-bottom:16px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:16px;margin:16px 0}
.tot{display:flex;flex-wrap:wrap;gap:12px}
.tot div{flex:1 1 140px;background:var(--bg);border-radius:8px;padding:10px 12px}
.tot b{display:block;font-size:22px}.tot span{color:var(--mut);font-size:12px}
.warn{color:#a4361b}
dl.set{display:grid;grid-template-columns:max-content 1fr;gap:2px 14px;margin:10px 0 0}
dl.set dt{color:var(--mut)}dl.set dd{margin:0}
table{border-collapse:collapse;width:100%;margin-top:10px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:12px;color:var(--mut);text-transform:uppercase;letter-spacing:.03em}
tr.row{cursor:pointer}tr.row.hl{background:#fff3c4}
.sw{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:6px;vertical-align:-1px;border:1px solid rgba(0,0,0,.3)}
.chip{display:inline-block;min-width:22px;text-align:center;padding:0 5px;margin:1px 2px 1px 0;border:1px solid var(--line);border-radius:10px;cursor:pointer;background:#fff;font-size:12px}
.chip.hl{background:#ffd23f;border-color:#b58900}
svg.sheet{width:100%;height:auto;max-height:70vh;background:#fff;border:1px solid var(--line);border-radius:6px;display:block}
.pt{cursor:pointer}
.pt use{stroke:#222;stroke-width:.6;vector-effect:non-scaling-stroke;fill-opacity:.85}
.pt.hl use{stroke:#e03131;stroke-width:2.2;fill-opacity:1}
.pt text{pointer-events:none;font-family:system-ui,sans-serif;text-anchor:middle;dominant-baseline:central;fill:#000;paint-order:stroke;stroke:#fff;stroke-width:.25em;stroke-linejoin:round}
.pt text.tx,text.tx{dominant-baseline:auto;fill:#666;stroke:none;paint-order:normal}
.sheetline{fill:none;stroke:#555;stroke-width:1.2;vector-effect:non-scaling-stroke}
.keep{fill:url(#hatch);stroke:#b3541e;stroke-width:1;vector-effect:non-scaling-stroke}
.ov-line{fill:none;stroke:#d6336c;stroke-width:1.4;stroke-dasharray:6 4;vector-effect:non-scaling-stroke}
.ov-skel{fill:none;stroke:#0b7285;stroke-width:1.2;stroke-dasharray:2 3;vector-effect:non-scaling-stroke}
.ov-area{fill:rgba(47,158,68,.12);stroke:#2f9e44;stroke-width:1;vector-effect:non-scaling-stroke}
#info{position:fixed;z-index:9;display:none;max-width:280px;background:#1f2933;color:#fff;border-radius:8px;padding:9px 12px;font-size:12.5px;box-shadow:0 4px 14px rgba(0,0,0,.3);pointer-events:none}
#info b{font-size:14px;display:block;margin-bottom:3px;word-break:break-word}
#info div span{color:#aab4be}
button.print{float:right;font:inherit;background:var(--acc);color:#fff;border:0;border-radius:8px;padding:8px 14px;cursor:pointer}
@media print{
@page{size:A4 landscape;margin:12mm}
body{background:#fff;font-size:11px}main{max-width:none;padding:0}
.card{border:0;padding:0;margin:0 0 8mm}
button.print,#info{display:none!important}
section.sheet-sec{break-before:page;page-break-before:always}
svg.sheet{max-height:150mm}
tr{break-inside:avoid}
.pt.hl use{stroke:#222;stroke-width:.6}tr.row.hl,.chip.hl{background:none}
}`;

  const JS = `(function(){
var D=JSON.parse(document.getElementById('rdata').textContent),info=document.getElementById('info'),sel=null;
function all(sel){return document.querySelectorAll(sel)}
function clear(){var h=all('.hl');for(var i=0;i<h.length;i++)h[i].classList.remove('hl')}
function show(k,e){var m=D.pl[k];if(!m)return;
info.innerHTML='<b></b><div><span>File</span> <i class="f"></i></div><div><span>Copy</span> <i class="c"></i></div><div><span>Size</span> <i class="s"></i></div><div><span>Area</span> <i class="a"></i></div><div><span>Rotation</span> <i class="r"></i></div><div><span>Mirrored</span> <i class="m"></i></div><div><span>Position</span> <i class="p"></i></div><div class="tr"><span>Texts (not cut)</span> <i class="t"></i></div>';
var q=function(c){return info.querySelector(c)};
q('b').textContent=m.n;q('.f').textContent=m.f||'-';q('.c').textContent=m.k+' of '+m.cn;q('.s').textContent=m.sz;q('.a').textContent=m.ar;q('.r').textContent=m.an;q('.m').textContent=m.fl?'yes':'no';q('.p').textContent=m.ps;
if(m.tx)q('.t').textContent=m.tx;else q('.tr').style.display='none';
info.style.display='block';move(e)}
function move(e){if(!e)return;var x=e.clientX+14,y=e.clientY+14,w=info.offsetWidth,h=info.offsetHeight;
if(x+w>innerWidth)x=e.clientX-w-10;if(y+h>innerHeight)y=e.clientY-h-10;info.style.left=Math.max(0,x)+'px';info.style.top=Math.max(0,y)+'px'}
function hl(k,on){var n=all('[data-k="'+k+'"]');for(var i=0;i<n.length;i++)n[i].classList[on?'add':'remove']('hl')}
function hlT(s,t,on){var n=all('tr[data-st="'+s+'_'+t+'"],g.pt[data-st="'+s+'_'+t+'"]');for(var i=0;i<n.length;i++)n[i].classList[on?'add':'remove']('hl')}
document.addEventListener('mouseover',function(e){var t=e.target.closest&&e.target.closest('[data-k]');
if(t){if(!sel){hl(t.getAttribute('data-k'),1)}show(t.getAttribute('data-k'),e);return}
var r=e.target.closest&&e.target.closest('tr[data-st]');if(r&&!sel)hlT(r.getAttribute('data-st').split('_')[0],r.getAttribute('data-st').split('_')[1],1)});
document.addEventListener('mousemove',function(e){if(info.style.display==='block')move(e)});
document.addEventListener('mouseout',function(e){var t=e.target.closest&&e.target.closest('[data-k]');
if(t){if(!sel)hl(t.getAttribute('data-k'),0);info.style.display='none';return}
var r=e.target.closest&&e.target.closest('tr[data-st]');if(r&&!sel){clear()}});
document.addEventListener('click',function(e){var t=e.target.closest&&e.target.closest('[data-k]');
if(!t){var r=e.target.closest&&e.target.closest('tr[data-st]');if(r){clear();sel=null;var p=r.getAttribute('data-st').split('_');hlT(p[0],p[1],1);sel=1;return}
clear();sel=null;return}
var k=t.getAttribute('data-k');clear();if(sel===k){sel=null;return}sel=k;hl(k,1);show(k,e)});
})();`;

  function toHTML(layout, lookup, opts) {
    opts = Object.assign({ title: 'Nesting report', units: 'mm' }, opts);
    const inch = opts.units === 'in';
    const uL = inch ? 1 / 25.4 : 1;
    const U = inch ? 'in' : 'mm';
    const fl = (v) => String(inch ? Math.round(v * uL * 1000) / 1000 : r2(v * uL));
    const area = (v) => (inch ? String(r2(v / (25.4 * 25.4))) + ' in\u00B2' : String(r2(v)) + ' mm\u00B2');
    const date = opts.date || new Date().toISOString().slice(0, 10);

    let sheets = layout.sheets || [];
    if (opts.sheetIndex != null) sheets = sheets.filter((s, i) => i === opts.sheetIndex);
    const overlays = opts.overlays || [];

    // ---- per type totals over the full layout (for copy k of n)
    const typeCount = new Map(); // t -> placed copies in the full layout
    const times = (s) => s.times || 1; // (js/series.js: identical sheets are here once)
    for (const s of layout.sheets || []) for (const pl of s.placements) typeCount.set(pl.t, (typeCount.get(pl.t) || 0) + times(s));
    const typeSeq = new Map();
    const partCache = new Map();
    const part = (t) => { if (!partCache.has(t)) partCache.set(t, lookup.part(t)); return partCache.get(t); };

    const meta = { pl: {} };
    const usedTypes = new Set();
    const sheetInfo = [];
    // walk the FULL layout so copy numbers stay stable even when a single sheet is selected
    const wanted = new Set(sheets);
    let placedAll = 0;
    (layout.sheets || []).forEach((s, idx) => {
      const sh = lookup.sheet(s.si);
      const items = [];
      s.placements.forEach((pl, pi) => {
        const p = part(pl.t);
        const k = (typeSeq.get(pl.t) || 0) + 1;
        typeSeq.set(pl.t, k);
        placedAll += times(s);
        if (!wanted.has(s)) return;
        // bbox of the placed outer ring (for label position / size)
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const q of root.Joined ? root.Joined.points(p) : p.outer) {
          const m = pl.flip ? [-q[0], q[1]] : q;
          const w = rot(m, pl.angle || 0);
          const X = w[0] + pl.x, Y = w[1] + pl.y;
          if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y;
        }
        const key = idx + '_' + pi;
        meta.pl[key] = {
          n: p.name, f: p.file || '', k, cn: typeCount.get(pl.t),
          sz: fl(p.w) + ' \u00D7 ' + fl(p.h) + ' ' + U, ar: area(p.area),
          an: r2(pl.angle || 0) + '\u00B0', fl: !!pl.flip,
          ps: 'x ' + fl(pl.x) + ', y ' + fl(pl.y) + ' ' + U
        };
        if (p.texts && p.texts.length) {
          const tx = p.texts.map((t) => t.str);
          meta.pl[key].tx = tx.slice(0, 8).join(' / ') + (tx.length > 8 ? ' …' : '');
        }
        items.push({ key, pl, p, k, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, bw: x1 - x0, bh: y1 - y0 });
        usedTypes.add(pl.t);
      });
      if (wanted.has(s)) sheetInfo.push({ s, idx, sh, items });
    });

    // ---- totals
    const unplacedList = layout.unplacedItems || (layout.unplaced || []).map((x) => (typeof x === 'object' ? x : { id: x }));
    const unplacedNames = new Map();
    let unknownUnplaced = 0;
    for (const u of unplacedList) {
      if (u && u.t != null) { const nm = part(u.t).name; unplacedNames.set(nm, (unplacedNames.get(nm) || 0) + 1); } else unknownUnplaced++;
    }
    const unplacedN = unplacedList.length;
    const totalParts = placedAll + unplacedN;
    const sheetsUsed = (layout.sheets || []).reduce((n, s) => n + times(s), 0);
    let usedArea = 0, partArea = 0;
    for (const s of layout.sheets || []) {
      usedArea += times(s) * (lookup.sheet(s.si).area || 0);
      for (const pl of s.placements) partArea += times(s) * (part(pl.t).area || 0);
    }
    const usePct = usedArea > 0 ? Math.round((partArea / usedArea) * 1000) / 10 : 0;

    const H = [];
    H.push('<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">');
    H.push('<title>' + esc(opts.title) + '</title><style>' + CSS + '</style></head><body><main>');
    H.push('<div class="card"><button class="print" onclick="window.print()">Print / save as PDF</button>');
    H.push('<h1>' + esc(opts.title) + '</h1><div class="meta">' + esc(date) + ' &middot; units: ' + U + '</div>');
    H.push('<div class="tot">' +
      '<div><b>' + sheetsUsed + '</b><span>sheets used</span></div>' +
      '<div><b>' + placedAll + ' / ' + totalParts + '</b><span>parts placed</span></div>' +
      '<div><b>' + usePct + '%</b><span>material use</span></div></div>');
    if (unplacedN) {
      const parts = [...unplacedNames].map(([n, c]) => esc(n) + (c > 1 ? ' &times; ' + c : ''));
      if (unknownUnplaced) parts.push(unknownUnplaced + ' unnamed');
      H.push('<p class="warn"><b>Not placed (' + unplacedN + '):</b> ' + parts.join(', ') + '</p>');
    }
    if (opts.settings && typeof opts.settings === 'object') {
      const rows = Object.keys(opts.settings).map((k) => '<dt>' + esc(k) + '</dt><dd>' + esc(opts.settings[k]) + '</dd>');
      if (rows.length) H.push('<dl class="set">' + rows.join('') + '</dl>');
    }
    H.push('</div>');

    // ---- which cutter fits: {title, head, notes, columns, rows} of js/cutter-check.js
    if (opts.cutter) {
      const c = opts.cutter;
      H.push('<section class="card"><h2>' + esc(c.title) + '</h2><p><b>' + esc(c.head) + '</b></p>' + c.notes.map((n) => '<p>' + esc(n) + '</p>').join('') +
        '<table><thead><tr>' + c.columns.map((t) => '<th>' + esc(t) + '</th>').join('') + '</tr></thead><tbody>' +
        c.rows.map((r) => '<tr>' + r.cells.map((t, i) => '<td' + (r.drill && i ? ' colspan="' + (c.columns.length - 1) + '"' : '') + '>' + esc(t) + (r.at && r.at[i] ? '<br><small>' + esc(r.at[i]) + '</small>' : '') + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></section>');
    }

    // ---- sheets
    sheetInfo.forEach(({ s, idx, sh, items }, n) => {
      const W = sh.w, Hh = sh.h;
      const fs = r3(Math.max(Math.min(W, Hh) / 45, 1e-6));
      H.push('<section class="card sheet-sec"><h2>' + (times(s) > 1 ? times(s) + '\u00D7 ' : '') + 'Sheet ' + (idx + 1) + ': ' + esc(sh.name) + ' <small style="font-weight:400;color:var(--mut)">' +
        fl(W) + ' \u00D7 ' + fl(Hh) + ' ' + U + ', ' + items.length + ' part' + (items.length === 1 ? '' : 's') + '</small></h2>');
      const pad = Math.max(W, Hh) * 0.01;
      H.push('<svg class="sheet" xmlns="http://www.w3.org/2000/svg" viewBox="' + r3(-pad) + ' ' + r3(-pad) + ' ' + r3(W + 2 * pad) + ' ' + r3(Hh + 2 * pad) + '">');
      if (n === 0) {
        // shared defs live in the first svg only (ids are document-global)
        H.push('<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="rgba(179,84,30,.08)"/><line x1="0" y1="0" x2="0" y2="6" stroke="#b3541e" stroke-width="2"/></pattern>');
        for (const t of usedTypes) {
          const p = part(t);
          const ring = root.Joined ? root.Joined.rings(p) : [p.outer].concat(p.holes || []);
          let g = '<g id="pt' + t + '"><path fill-rule="evenodd" d="' + ring.map(ringD).join('') + '"/>';
          for (const e of p.extras || []) g += '<path fill="none" stroke-width=".4" d="' + lineD(e.pts, e.closed) + '"/>';
          H.push(g + '</g>');
        }
        H.push('</defs>');
      }
      H.push('<path class="sheetline" fill-rule="evenodd" d="' + sh.rings.map(ringD).join('') + '"/>');
      for (const t of sh.texts || []) H.push(textSVG(t, { x: 0, y: 0, angle: 0, flip: false }));
      for (const ring of s.keepouts || sh.keepouts || []) H.push('<path class="keep" d="' + ringD(ring) + '"/>');
      for (const ov of overlays) {
        if (ov.sheetIndex !== idx) continue; // index into layout.sheets (several sheets can share one s.si)
        const cls = ov.kind === 'skeleton' ? 'ov-skel' : ov.kind === 'remnant' ? 'ov-line' : ov.kind === 'area' ? 'ov-area' : 'ov-line';
        for (const pl of ov.polylines || []) H.push('<path class="' + cls + '" d="' + lineD(pl, false) + '"/>');
        for (const rg of ov.rings || []) H.push('<path class="' + (ov.kind === 'area' || ov.kind === 'remnant' ? 'ov-area' : cls) + '" d="' + ringD(rg) + '"/>');
      }
      items.forEach((it, i) => {
        const pl = it.pl;
        const tf = 'translate(' + r3(pl.x) + ' ' + r3(pl.y) + ') rotate(' + r3(pl.angle || 0) + ')' + (pl.flip ? ' scale(-1 1)' : '');
        const color = it.p.color || '#8ecae6';
        const f2 = Math.min(fs, Math.max(it.bw, it.bh) / 3);
        H.push('<g class="pt" data-k="' + it.key + '" data-st="' + idx + '_' + pl.t + '"><use href="#pt' + pl.t + '" transform="' + tf + '" fill="' + esc(color) + '"/>' +
          (it.p.texts || []).map((t) => textSVG(t, pl)).join('') +
          '<text x="' + r3(it.cx) + '" y="' + r3(it.cy) + '" font-size="' + r3(f2) + '">' + (i + 1) + '</text></g>');
      });
      H.push('</svg>');

      // table
      const byType = new Map();
      items.forEach((it, i) => {
        if (!byType.has(it.pl.t)) byType.set(it.pl.t, []);
        byType.get(it.pl.t).push({ it, no: i + 1 });
      });
      H.push('<table><thead><tr><th>Part</th><th>File</th><th>Size (' + U + ')</th><th>Qty on sheet</th><th>Part numbers</th></tr></thead><tbody>');
      for (const [t, arr] of byType) {
        const p = part(t);
        H.push('<tr class="row" data-st="' + idx + '_' + t + '"><td><span class="sw" style="background:' + esc(p.color || '#8ecae6') + '"></span>' + esc(p.name) + '</td><td>' + esc(p.file || '') +
          '</td><td>' + fl(p.w) + ' \u00D7 ' + fl(p.h) + '</td><td>' + arr.length + '</td><td>' +
          arr.map((a) => '<span class="chip" data-k="' + a.it.key + '">' + a.no + '</span>').join('') + '</td></tr>');
      }
      H.push('</tbody></table></section>');
    });

    // ---- combined part list (whole job, regardless of sheetIndex)
    const list = new Map(); // t -> {placed, sheets:Set, ordered}
    (layout.sheets || []).forEach((s, idx) => {
      for (const pl of s.placements) {
        if (!list.has(pl.t)) list.set(pl.t, { placed: 0, sheets: new Set() });
        const e = list.get(pl.t); e.placed += times(s); e.sheets.add(idx + 1);
      }
    });
    for (const u of unplacedList) if (u && u.t != null && !list.has(u.t)) list.set(u.t, { placed: 0, sheets: new Set() });
    const unplacedByT = new Map();
    for (const u of unplacedList) if (u && u.t != null) unplacedByT.set(u.t, (unplacedByT.get(u.t) || 0) + 1);
    H.push('<section class="card sheet-sec"><h2>Part list</h2><table><thead><tr><th>Part</th><th>File</th><th>Size (' + U + ')</th><th>Qty ordered</th><th>Qty placed</th><th>Sheets</th></tr></thead><tbody>');
    for (const [t, e] of list) {
      const p = part(t);
      // with typed unplaced items the job's own count is exact; p.qty may have changed since the run
      // (edited, or set to the leftovers by "Nest leftovers")
      const ordered = layout.unplacedItems || p.qty == null ? e.placed + (unplacedByT.get(t) || 0) : p.qty;
      H.push('<tr><td><span class="sw" style="background:' + esc(p.color || '#8ecae6') + '"></span>' + esc(p.name) + '</td><td>' + esc(p.file || '') + '</td><td>' + fl(p.w) + ' \u00D7 ' + fl(p.h) +
        '</td><td>' + ordered + '</td><td' + (e.placed < ordered ? ' class="warn"' : '') + '>' + e.placed + '</td><td>' + ([...e.sheets].join(', ') || '-') + '</td></tr>');
    }
    H.push('</tbody></table></section></main><div id="info"></div>');
    H.push('<script type="application/json" id="rdata">' + jsonForScript(meta) + '</script>');
    H.push('<script>' + JS + '</script></body></html>');
    return H.join('\n');
  }

  const Report = { toHTML };
  root.Report = Report;
  if (typeof module !== 'undefined' && module.exports) module.exports = Report;
})(typeof self !== 'undefined' ? self : globalThis);
