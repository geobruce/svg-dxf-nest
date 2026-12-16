/* Live progress graph: material use of the best layout so far against time or generations.
 *
 * ProgressChart.render(el, data, opts)
 *   data: {trace: [{t, gen, util, sheets, unplaced}], heat: [{t, gen, heat}], now: {t, gen}}
 *     trace: one point per new best layout (util in %); it is a step line (best so far).
 *     heat: when the search's heat changed (0 = normal, 1..3 = stuck: bolder changes, sets broken);
 *     shown as grey bands behind the line.
 *   opts: {axis: 'time' | 'gen', fmtTime(s), T(key, vars)}
 * The element keeps the last data so the hover crosshair works between redraws. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const W = 300, H = 118, M = { l: 36, r: 10, t: 10, b: 20 };
  const PW = W - M.l - M.r, PH = H - M.t - M.b;

  function el(tag, attrs, parent) {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  const label = (p, T) => (p.unplaced ? T('chart.unplaced', { n: p.unplaced }) : T('n.sheets', { n: p.sheets }));

  function render(box, data, opts) {
    box._chart = { data, opts };
    const T = opts.T, key = opts.axis === 'gen' ? 'gen' : 't';
    let svg = box.querySelector('svg.pc-plot');
    if (!svg) {
      svg = el('svg', { class: 'pc-plot', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
      box.appendChild(svg);
      const tip = document.createElement('div');
      tip.className = 'pc-tip'; tip.hidden = true;
      box.appendChild(tip);
      svg.addEventListener('mousemove', (e) => hover(box, e));
      svg.addEventListener('mouseleave', () => { box._hoverX = null; drawHover(box); });
    }
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    const tr = data.trace;
    const xEnd = Math.max(key === 'gen' ? 1 : 1, data.now[key] || 0, tr.length ? tr[tr.length - 1][key] : 0);
    // y: zoomed on the values (the interesting part is the last few percent), at least 10% tall
    let lo = 100, hi = 0;
    for (const p of tr) { lo = Math.min(lo, p.util); hi = Math.max(hi, p.util); }
    if (!tr.length) { lo = 0; hi = 100; }
    lo = Math.max(0, Math.floor((lo - 2) / 5) * 5); hi = Math.min(100, Math.ceil((hi + 2) / 5) * 5);
    if (hi - lo < 10) { if (hi + 5 <= 100) hi = Math.min(100, lo + 10); lo = Math.max(0, hi - 10); }
    const X = (v) => M.l + (v / xEnd) * PW, Y = (v) => M.t + (1 - (v - lo) / (hi - lo)) * PH;
    box._scale = { X, Y, xEnd, key };

    // heat bands (behind everything)
    const hs = data.heat || [];
    for (let i = 0; i < hs.length; i++) {
      if (!hs[i].heat) continue;
      const a = X(hs[i][key]), b = X(i + 1 < hs.length ? hs[i + 1][key] : xEnd);
      if (b - a < 0.5) continue;
      el('rect', { class: 'pc-heat', x: a, y: M.t, width: b - a, height: PH, 'fill-opacity': 0.07 + 0.06 * hs[i].heat }, svg);
    }
    // grid + y labels
    for (const v of [lo, (lo + hi) / 2, hi]) {
      el('line', { class: 'pc-grid', x1: M.l, x2: M.l + PW, y1: Y(v), y2: Y(v) }, svg);
      el('text', { class: 'pc-ax', x: M.l - 5, y: Y(v) + 3.5, 'text-anchor': 'end' }, svg).textContent = (Math.round(v * 10) / 10) + '%';
    }
    // x labels: start, middle, now
    const fx = (v) => (key === 'gen' ? String(Math.round(v)) : opts.fmtTime(v));
    [[0, 'start'], [xEnd / 2, 'middle'], [xEnd, 'end']].forEach(([v, anchor]) => {
      el('text', { class: 'pc-ax', x: X(v), y: H - 5, 'text-anchor': anchor }, svg).textContent = fx(v);
    });
    if (!tr.length) return;
    // best-so-far step line, carried on to now
    let d = `M${X(tr[0][key]).toFixed(1)},${Y(tr[0].util).toFixed(1)}`;
    for (let i = 1; i < tr.length; i++) d += `H${X(tr[i][key]).toFixed(1)}V${Y(tr[i].util).toFixed(1)}`;
    d += `H${X(xEnd).toFixed(1)}`;
    el('path', { class: 'pc-line', d }, svg);
    // markers + labels where the sheet count (or the unplaced count) changed
    let lastLabelX = -1e9;
    for (let i = 0; i < tr.length; i++) {
      const p = tr[i], q = tr[i - 1];
      if (q && q.sheets === p.sheets && q.unplaced === p.unplaced) continue;
      const x = X(p[key]), y = Y(p.util);
      el('circle', { class: 'pc-dot', cx: x, cy: y, r: 4 }, svg);
      if (x - lastLabelX > 58) {
        const below = y < M.t + 14;
        el('text', { class: 'pc-lbl', x: Math.min(x + 5, M.l + PW - 2), y: below ? y + 14 : y - 7, 'text-anchor': x + 60 > M.l + PW ? 'end' : 'start' }, svg).textContent = label(p, T);
        lastLabelX = x;
      }
    }
    const last = tr[tr.length - 1];
    svg.setAttribute('aria-label', `${T('chart.title')}: ${last.util.toFixed(1)}%, ${label(last, T)}`);
    // the hover layer (crosshair) on top
    svg._hoverG = el('g', { class: 'pc-hover' }, svg);
    el('rect', { x: M.l, y: M.t, width: PW, height: PH, fill: 'transparent' }, svg);
    drawHover(box);
  }

  function hover(box, e) {
    const svg = box.querySelector('svg.pc-plot');
    const r = svg.getBoundingClientRect();
    box._hoverX = ((e.clientX - r.left) / r.width) * W;
    drawHover(box);
  }
  function drawHover(box) {
    const svg = box.querySelector('svg.pc-plot'), tip = box.querySelector('.pc-tip');
    const g = svg && svg._hoverG;
    if (!g) return;
    while (g.firstChild) g.removeChild(g.firstChild);
    const c = box._chart, s = box._scale, hx = box._hoverX;
    if (hx == null || !c || !c.data.trace.length || hx < M.l - 4 || hx > M.l + PW + 4) { tip.hidden = true; return; }
    const v = Math.max(0, Math.min(s.xEnd, ((hx - M.l) / PW) * s.xEnd));
    const tr = c.data.trace;
    let p = null;
    for (const q of tr) if (q[s.key] <= v + 1e-9) p = q;
    if (!p) { tip.hidden = true; return; }
    let heat = 0;
    for (const h of c.data.heat || []) if (h[s.key] <= v + 1e-9) heat = h.heat;
    const x = s.X(v), y = s.Y(p.util);
    el('line', { class: 'pc-cross', x1: x, x2: x, y1: M.t, y2: M.t + PH }, g);
    el('circle', { class: 'pc-dot pc-dot-h', cx: x, cy: y, r: 4 }, g);
    const T = c.opts.T;
    const at = s.key === 'gen' ? T('chart.atGen', { n: Math.round(v) }) : c.opts.fmtTime(v);
    tip.innerHTML = '';
    const b = document.createElement('b'); b.textContent = p.util.toFixed(1) + '%';
    tip.append(b, ' · ' + label(p, T));
    const sub = document.createElement('span'); sub.textContent = at + (heat ? ' · ' + T('chart.heat', { n: heat }) : '');
    tip.append(document.createElement('br'), sub);
    tip.hidden = false;
    // tip is positioned in the card; the plot sits at its own offset in it
    const pw = svg.getBoundingClientRect().width, off = svg.getBoundingClientRect().left - box.getBoundingClientRect().left + box.offsetLeft;
    const left = (x / W) * pw;
    tip.style.left = off + (left + 10 + tip.offsetWidth > pw ? Math.max(0, left - tip.offsetWidth - 10) : left + 10) + 'px';
  }

  const ProgressChart = { render };
  if (typeof module !== 'undefined' && module.exports) module.exports = ProgressChart;
  else root.ProgressChart = ProgressChart;
})(typeof self !== 'undefined' ? self : this);
