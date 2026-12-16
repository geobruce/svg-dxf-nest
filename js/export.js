/* Export a nested layout to SVG or DXF (R12, mm). */
(function (root) {
  'use strict';
  const Geo = root.Geo;

  // Walk all geometry of a layout in final (sheet-laid-out) coordinates
  function collect(layout, lookup, opts) {
    const out = { sheets: [], parts: [] };
    let ox = 0;
    const gap = opts.gap;
    for (const s of layout.sheets) {
      const sheet = lookup.sheet(s.si);
      out.sheets.push({ rings: sheet.rings.map((r) => r.map((p) => [p[0] + ox, p[1]])), name: sheet.name });
      for (const pl of s.placements) {
        const part = lookup.part(pl.t);
        const tf = (pts) => Geo.rotatePts(pts, pl.angle).map((p) => [p[0] + pl.x + ox, p[1] + pl.y]);
        const closed = [part.outer].concat(part.holes).map(tf);
        const extras = part.extras.map((e) => ({ pts: tf(e.pts), closed: e.closed }));
        out.parts.push({ name: part.name, closed, extras });
      }
      ox += sheet.w + gap;
    }
    out.width = Math.max(1, ox - gap);
    out.height = Math.max(1, ...layout.sheets.map((s) => lookup.sheet(s.si).h));
    return out;
  }

  const f = (v) => (Math.round(v * 1000) / 1000).toString();
  const d = (pts, closed) => 'M' + pts.map((p) => f(p[0]) + ',' + f(p[1])).join('L') + (closed ? 'Z' : '');

  function toSVG(layout, lookup, opts) {
    opts = Object.assign({ gap: 20, sheets: true }, opts);
    const g = collect(layout, lookup, opts);
    const L = [];
    L.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    L.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f(g.width)}mm" height="${f(g.height)}mm" viewBox="0 0 ${f(g.width)} ${f(g.height)}">`);
    if (opts.sheets) {
      L.push(`<g id="sheets" fill="none" stroke="#999" stroke-width="0.2">`);
      for (const s of g.sheets) L.push(`<path d="${s.rings.map((r) => d(r, true)).join('')}"/>`);
      L.push(`</g>`);
    }
    L.push(`<g id="parts" fill="none" stroke="#000" stroke-width="0.1">`);
    for (const p of g.parts) {
      L.push(`<g><path d="${p.closed.map((r) => d(r, true)).join('')}"/>` +
        p.extras.map((e) => `<path d="${d(e.pts, e.closed)}"/>`).join('') + `</g>`);
    }
    L.push(`</g></svg>`);
    return L.join('\n');
  }

  function toDXF(layout, lookup, opts) {
    opts = Object.assign({ gap: 20, sheets: true }, opts);
    const g = collect(layout, lookup, opts);
    const o = [];
    const w = (c, v) => o.push(String(c), String(v));
    w(0, 'SECTION'); w(2, 'HEADER'); w(9, '$INSUNITS'); w(70, 4); w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'TABLES'); w(0, 'TABLE'); w(2, 'LAYER'); w(70, 2);
    w(0, 'LAYER'); w(2, 'SHEETS'); w(70, 0); w(62, 8); w(6, 'CONTINUOUS');
    w(0, 'LAYER'); w(2, 'PARTS'); w(70, 0); w(62, 7); w(6, 'CONTINUOUS');
    w(0, 'ENDTAB'); w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'ENTITIES');
    const poly = (pts, closed, layer) => {
      w(0, 'POLYLINE'); w(8, layer); w(66, 1); w(10, 0); w(20, 0); w(30, 0); w(70, closed ? 1 : 0);
      for (const p of pts) { w(0, 'VERTEX'); w(8, layer); w(10, f(p[0])); w(20, f(g.height - p[1])); w(30, 0); }
      w(0, 'SEQEND'); w(8, layer);
    };
    if (opts.sheets) for (const s of g.sheets) for (const r of s.rings) poly(r, true, 'SHEETS');
    for (const p of g.parts) {
      for (const r of p.closed) poly(r, true, 'PARTS');
      for (const e of p.extras) poly(e.pts, e.closed, 'PARTS');
    }
    w(0, 'ENDSEC'); w(0, 'EOF');
    return o.join('\n') + '\n';
  }

  root.Exporter = { toSVG, toDXF };
})(typeof self !== 'undefined' ? self : globalThis);
