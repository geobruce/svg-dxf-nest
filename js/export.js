/* Export a nested layout to SVG or DXF (R12). Millimetres by default; opts.units = 'in' writes inches
 * (every coordinate is divided by 25.4, DXF $INSUNITS = 1, SVG width/height in "in"). */
(function (root) {
  'use strict';
  const Geo = root.Geo;

  // Walk all geometry of a layout in final (sheet-laid-out) coordinates.
  // opts.overlays: [{sheetIndex, kind: 'remnant'|'skeleton', polylines?, rings?}] in each sheet's own coordinates
  // (sheetIndex = index into layout.sheets); they are moved by the sheet's x offset like the parts.
  // texts kept as information: {x, y, h, rot, str, anchor} in part coordinates, placed like the part.
  // A mirrored part gets its texts mirrored back (they still read): base point mirrored, angle negated,
  // anchored at the other end. rot is in screen degrees (clockwise, like SVG rotate).
  const FLIP_ANCHOR = { start: 'end', end: 'start', middle: 'middle' };
  function placeText(t, pl, ox) {
    let x = t.x, rot = t.rot || 0, anchor = t.anchor || 'start';
    if (pl.flip) { x = -x; rot = -rot; anchor = FLIP_ANCHOR[anchor]; }
    const p = Geo.rotatePts([[x, t.y]], pl.angle || 0)[0];
    return { x: p[0] + pl.x + ox, y: p[1] + pl.y, h: t.h, rot: rot + (pl.angle || 0), str: t.str, anchor };
  }

  function collect(layout, lookup, opts) {
    const out = { sheets: [], parts: [], keepouts: [], remnant: [], skeleton: [], texts: [] };
    const withTexts = opts.texts !== false;
    let ox = 0;
    const gap = opts.gap;
    const overlays = opts.overlays || [];
    layout.sheets.forEach((s, si) => {
      const sheet = lookup.sheet(s.si);
      out.sheets.push({ rings: sheet.rings.map((r) => r.map((p) => [p[0] + ox, p[1]])), name: sheet.name });
      for (const k of sheet.keepouts || []) out.keepouts.push(k.map((p) => [p[0] + ox, p[1]]));
      if (withTexts) for (const t of sheet.texts || []) out.texts.push(placeText(t, { x: 0, y: 0, angle: 0, flip: false }, ox));
      for (const ov of overlays) {
        if (ov.sheetIndex !== si) continue;
        const target = ov.kind === 'skeleton' ? out.skeleton : out.remnant;
        for (const pl of ov.polylines || []) target.push(pl.map((p) => [p[0] + ox, p[1]]));
      }
      for (const pl of s.placements) {
        const part = lookup.part(pl.t);
        // mirror first (x -> -x, only when pl.flip), then rotate, then translate
        const tf = (pts) => Geo.rotatePts(pl.flip ? pts.map((p) => [-p[0], p[1]]) : pts, pl.angle).map((p) => [p[0] + pl.x + ox, p[1] + pl.y]);
        const closed = [part.outer].concat(part.holes).map(tf);
        const extras = part.extras.map((e) => ({ pts: tf(e.pts), closed: e.closed }));
        out.parts.push({ name: part.name, closed, extras });
        if (withTexts) for (const t of part.texts || []) out.texts.push(placeText(t, pl, ox));
      }
      ox += sheet.w + gap;
    });
    out.width = Math.max(1, ox - gap);
    out.height = Math.max(1, ...layout.sheets.map((s) => lookup.sheet(s.si).h));
    return out;
  }

  // number formatter for the chosen unit: 0.001 mm, or 0.00001 in (0.0003 mm)
  function fmtFor(opts) {
    const inch = opts.units === 'in';
    const k = inch ? 1 / 25.4 : 1, q = inch ? 1e5 : 1e3;
    return { inch, k, f: (v) => (Math.round(v * k * q) / q).toString() };
  }

  const escXML = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // DXF (R12) text: one line, no control characters; characters outside ASCII as \U+XXXX
  const dxfStr = (s) => String(s).replace(/[\u0000-\u001f]/g, ' ').replace(/[^ -~]/g, (c) => '\\U+' + c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));

  function toSVG(layout, lookup, opts) {
    opts = Object.assign({ gap: 20, sheets: true }, opts);
    const g = collect(layout, lookup, opts);
    const { inch, f } = fmtFor(opts);
    const d = (pts, closed) => 'M' + pts.map((p) => f(p[0]) + ',' + f(p[1])).join('L') + (closed ? 'Z' : '');
    const sw = (v) => f(v); // stroke widths follow the unit
    const L = [];
    L.push(`<?xml version="1.0" encoding="UTF-8"?>`);
    L.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f(g.width)}${inch ? 'in' : 'mm'}" height="${f(g.height)}${inch ? 'in' : 'mm'}" viewBox="0 0 ${f(g.width)} ${f(g.height)}">`);
    if (opts.sheets) {
      L.push(`<g id="sheets" fill="none" stroke="#999" stroke-width="${sw(0.2)}">`);
      for (const s of g.sheets) L.push(`<path d="${s.rings.map((r) => d(r, true)).join('')}"/>`);
      L.push(`</g>`);
    }
    if (opts.keepouts && g.keepouts.length) {
      L.push(`<g id="KEEPOUT" fill="none" stroke="#e11d48" stroke-width="${sw(0.2)}" stroke-dasharray="${sw(2)} ${sw(1)}">`);
      for (const kp of g.keepouts) L.push(`<path d="${d(kp, true)}"/>`);
      L.push(`</g>`);
    }
    if (g.remnant.length) {
      L.push(`<g id="CUT-REMNANT" fill="none" stroke="#16a34a" stroke-width="${sw(0.1)}">`);
      for (const kp of g.remnant) L.push(`<path d="${d(kp, false)}"/>`);
      L.push(`</g>`);
    }
    if (g.skeleton.length) {
      L.push(`<g id="CUT-SKELETON" fill="none" stroke="#0891b2" stroke-width="${sw(0.1)}">`);
      for (const kp of g.skeleton) L.push(`<path d="${d(kp, false)}"/>`);
      L.push(`</g>`);
    }
    L.push(`<g id="parts" fill="none" stroke="#000" stroke-width="${sw(0.1)}">`);
    for (const p of g.parts) {
      L.push(`<g><path d="${p.closed.map((r) => d(r, true)).join('')}"/>` +
        p.extras.map((e) => `<path d="${d(e.pts, e.closed)}"/>`).join('') + `</g>`);
    }
    L.push(`</g>`);
    if (g.texts.length) {
      // information only, never cut
      L.push(`<g id="INFO" fill="#888" stroke="none" font-family="sans-serif">`);
      for (const t of g.texts) {
        L.push(`<text transform="translate(${f(t.x)} ${f(t.y)})${t.rot ? ` rotate(${Math.round(t.rot * 1000) / 1000})` : ''}" font-size="${f(t.h)}"${t.anchor !== 'start' ? ` text-anchor="${t.anchor}"` : ''}>${escXML(t.str)}</text>`);
      }
      L.push(`</g>`);
    }
    L.push(`</svg>`);
    return L.join('\n');
  }

  function toDXF(layout, lookup, opts) {
    opts = Object.assign({ gap: 20, sheets: true }, opts);
    const g = collect(layout, lookup, opts);
    const { inch, f } = fmtFor(opts);
    const o = [];
    const w = (c, v) => o.push(String(c), String(v));
    w(0, 'SECTION'); w(2, 'HEADER'); w(9, '$INSUNITS'); w(70, inch ? 1 : 4); w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'TABLES'); w(0, 'TABLE'); w(2, 'LAYER'); w(70, 6);
    w(0, 'LAYER'); w(2, 'SHEETS'); w(70, 0); w(62, 8); w(6, 'CONTINUOUS');
    w(0, 'LAYER'); w(2, 'PARTS'); w(70, 0); w(62, 7); w(6, 'CONTINUOUS');
    w(0, 'LAYER'); w(2, 'KEEPOUT'); w(70, 0); w(62, 1); w(6, 'CONTINUOUS');
    w(0, 'LAYER'); w(2, 'CUT-REMNANT'); w(70, 0); w(62, 3); w(6, 'CONTINUOUS');
    w(0, 'LAYER'); w(2, 'CUT-SKELETON'); w(70, 0); w(62, 4); w(6, 'CONTINUOUS');
    w(0, 'LAYER'); w(2, 'INFO'); w(70, 0); w(62, 8); w(6, 'CONTINUOUS');
    w(0, 'ENDTAB'); w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'ENTITIES');
    const poly = (pts, closed, layer) => {
      w(0, 'POLYLINE'); w(8, layer); w(66, 1); w(10, 0); w(20, 0); w(30, 0); w(70, closed ? 1 : 0);
      for (const p of pts) { w(0, 'VERTEX'); w(8, layer); w(10, f(p[0])); w(20, f(g.height - p[1])); w(30, 0); }
      w(0, 'SEQEND'); w(8, layer);
    };
    if (opts.sheets) for (const s of g.sheets) for (const r of s.rings) poly(r, true, 'SHEETS');
    if (opts.keepouts) for (const kp of g.keepouts) poly(kp, true, 'KEEPOUT');
    for (const kp of g.remnant) poly(kp, false, 'CUT-REMNANT');
    for (const kp of g.skeleton) poly(kp, false, 'CUT-SKELETON');
    for (const p of g.parts) {
      for (const r of p.closed) poly(r, true, 'PARTS');
      for (const e of p.extras) poly(e.pts, e.closed, 'PARTS');
    }
    // texts on layer INFO (information only). DXF is y up, so the screen angle changes sign.
    for (const t of g.texts) {
      let a = -t.rot % 360; if (a < 0) a += 360;
      const x = f(t.x), y = f(g.height - t.y);
      w(0, 'TEXT'); w(8, 'INFO'); w(10, x); w(20, y); w(30, 0); w(40, f(t.h)); w(1, dxfStr(t.str));
      if (a) w(50, Math.round(a * 1000) / 1000);
      if (t.anchor !== 'start') { w(72, t.anchor === 'end' ? 2 : 1); w(11, x); w(21, y); w(31, 0); }
    }
    w(0, 'ENDSEC'); w(0, 'EOF');
    return o.join('\n') + '\n';
  }

  root.Exporter = { toSVG, toDXF };
})(typeof self !== 'undefined' ? self : globalThis);
