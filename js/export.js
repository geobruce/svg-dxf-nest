/* Export a nested layout to SVG or DXF (R2000). Millimetres by default; opts.units = 'in' writes inches
 * (every coordinate is divided by 25.4, DXF $INSUNITS = 1, SVG width/height in "in").
 * Parts that carry their drawing's exact curves (part.curves, see js/curves.js) are written with them: SVG arcs
 * and Béziers, DXF CIRCLE / ARC / ELLIPSE / SPLINE and LWPOLYLINE bulges, mirrored, turned and moved like the
 * part. The nesting itself works on the flattened outline (within 0.05 mm of the curve). opts.curves = false
 * writes the flattened outlines instead.
 * DXF: every line of a part goes on the layer it had in the drawing (part.layers), so drill and pocket layers keep their
 * meaning for the machine; without layers (SVG files, layer 0) on layer PARTS. */
(function (root) {
  'use strict';
  const Geo = root.Geo;
  const Curves = root.Curves || (typeof require !== 'undefined' ? require('./curves.js') : null);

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

  /* The name of a part, written where there is most room on it (layer LABELS). The largest text of at most 10 mm that keeps
   * clear of every line of the part, along or across it; a name that would get smaller than 2 mm becomes its number ("#3").
   * -> {str, h, c: centre, rot} in part coordinates, or null */
  const LABELS = 'svg-dxf-nest-info-label', labelOf = new WeakMap();
  function labelFor(part, t) {
    if (!part.outer || !part.extras) return null;
    const old = labelOf.get(part.outer);
    if (old && old.name === part.name) return old.label;
    const segs = [], add = (r, closed) => { for (let i = closed ? 0 : 1; i < r.length; i++) segs.push([r[(i + r.length - 1) % r.length], r[i]]); };
    add(part.outer, true); (part.holes || []).forEach((h) => add(h, true)); part.extras.forEach((e) => add(e.pts, e.closed));
    const b = Geo.bbox(part.outer), N = 16, spots = [];
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const p = [b.minX + (b.maxX - b.minX) * (i + 0.5) / (N + 1), b.minY + (b.maxY - b.minY) * (j + 0.5) / (N + 1)];
      if (Geo.pointInPolygon(p, part.outer) && !(part.holes || []).some((h) => Geo.pointInPolygon(p, h))) spots.push(p);
    }
    const mid = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
    spots.sort((p, q) => Geo.dist2(p, mid) - Geo.dist2(q, mid)); // of equals the one nearest to the middle
    const hits = (p, w, h) => segs.some(([a, c]) => { // does the line run through the box around p?
      let t0 = 0, t1 = 1;
      for (let k = 0; k < 2; k++) {
        const o = a[k] - p[k], d = c[k] - a[k], r = k ? h : w;
        if (Math.abs(d) < 1e-12) { if (Math.abs(o) > r) return false; continue; }
        const u = (-r - o) / d, v = (r - o) / d;
        t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        if (t0 > t1) return false;
      }
      return true;
    });
    const fit = (str) => {
      let best = null;
      const w = 0.36 * Math.max(1, str.length) + 0.3, h = 0.75; // half the box per mm of text height
      for (const p of spots) for (const rot of [0, 90]) {
        const free = (z) => !hits(p, (rot ? h : w) * z, (rot ? w : h) * z);
        let lo = best ? best.h * 1.02 : 0.5, hi = 10;
        if (lo > hi || !free(lo)) continue;
        if (free(hi)) lo = hi; else for (let k = 0; k < 8; k++) { const m = (lo + hi) / 2; if (free(m)) lo = m; else hi = m; }
        best = { str, h: Math.round(lo * 100) / 100, c: p, rot };
        if (best.h >= 10) return best;
      }
      return best;
    };
    const name = String(part.name || '').trim(), num = (name.match(/#[\w.]+$/) || ['#' + (t + 1)])[0];
    let label = name ? fit(name) : null;
    if (!label || label.h < 2) label = fit(num) || label;
    labelOf.set(part.outer, { name: part.name, label });
    return label;
  }
  function placeLabel(l, pl, ox) { // never upside down
    const c = Geo.rotatePts([[pl.flip ? -l.c[0] : l.c[0], l.c[1]]], pl.angle || 0)[0];
    let rot = (((l.rot + (pl.angle || 0)) % 360) + 360) % 360;
    if (rot > 90.01 && rot <= 270.01) rot = (rot + 180) % 360;
    const d = Geo.rotatePts([[0, 0.35 * l.h]], rot)[0];
    return { x: c[0] + pl.x + ox + d[0], y: c[1] + pl.y + d[1], h: l.h, rot, str: l.str, anchor: 'middle' };
  }

  function collect(layout, lookup, opts) {
    const out = { sheets: [], parts: [], keepouts: [], remnant: [], skeleton: [], texts: [], labels: [] };
    const withTexts = opts.texts !== false;
    let ox = 0;
    const gap = opts.gap;
    const overlays = opts.overlays || [];
    // how often a sheet is made ("13x"), in front of it; on the layer of the labels: information only
    const counts = opts.counts ? layout.sheets.map((s) => (s.times || 1) + 'x') : null;
    const ch = counts ? Math.max(5, Math.min(120, 0.12 * Math.max(...layout.sheets.map((s) => lookup.sheet(s.si).h)))) : 0;
    layout.sheets.forEach((s, si) => {
      const sheet = lookup.sheet(s.si);
      if (counts) { ox += (0.75 * counts[si].length + 0.3) * ch; out.labels.push({ x: ox - 0.4 * ch, y: ch, h: ch, rot: 0, str: counts[si], anchor: 'end' }); }
      out.sheets.push({ rings: sheet.rings.map((r) => r.map((p) => [p[0] + ox, p[1]])), name: sheet.name });
      for (const k of sheet.keepouts || []) out.keepouts.push(k.map((p) => [p[0] + ox, p[1]]));
      if (withTexts) for (const t of sheet.texts || []) out.texts.push(placeText(t, { x: 0, y: 0, angle: 0, flip: false }, ox));
      for (const ov of overlays) {
        if (ov.sheetIndex !== si) continue;
        const target = ov.kind === 'skeleton' ? out.skeleton : out.remnant;
        for (const pl of ov.polylines || []) target.push(pl.map((p) => [p[0] + ox, p[1]]));
      }
      for (const pl of s.placements) {
        if (pl.locked && opts.locked === false) continue; // (cut already, for instance)
        const part = lookup.part(pl.t);
        // mirror first (x -> -x, only when pl.flip), then rotate, then translate
        const tf = (pts) => Geo.rotatePts(pl.flip ? pts.map((p) => [-p[0], p[1]]) : pts, pl.angle).map((p) => [p[0] + pl.x + ox, p[1] + pl.y]);
        const closed = [part.outer].concat(part.holes).map(tf);
        const extras = part.extras.map((e) => ({ pts: tf(e.pts), closed: e.closed }));
        const rec = { name: part.name, closed, extras };
        if (part.layers) rec.layers = { closed: [part.layers.outer].concat(part.layers.holes), extras: part.layers.extras };
        const cv = opts.curves !== false && Curves ? part.curves : null;
        if (cv) {
          // the same placement as an affine map: x' = R(angle) · mirror · x + (x, y)
          let m = Geo.M.mul(Geo.M.translate(pl.x + ox, pl.y), Geo.M.rotate(pl.angle || 0));
          if (pl.flip) m = Geo.M.mul(m, Geo.M.scale(-1, 1));
          const T = (c) => (c ? Curves.transform(c, m) : null);
          rec.curves = { closed: [cv.outer].concat(cv.holes || []).map(T), extras: (cv.extras || []).map(T) };
        }
        out.parts.push(rec);
        if (withTexts) for (const t of part.texts || []) out.texts.push(placeText(t, pl, ox));
        const label = opts.labels && labelFor(part, pl.t);
        if (label) out.labels.push(placeLabel(label, pl, ox));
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

  // the line colour in the name of a layer that comes from an SVG file (see js/import-svg.js)
  const inkOf = (layer) => { const m = /(?:^| )(#[0-9a-f]{6})$/i.exec(layer || ''); return m ? m[1].toLowerCase() : ''; };
  const ACI = { '#ff0000': 1, '#ffff00': 2, '#00ff00': 3, '#00ffff': 4, '#0000ff': 5, '#ff00ff': 6, '#000000': 7, '#ffffff': 7 };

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
      const cv = p.curves;
      const ring = (r, i) => (cv && cv.closed[i] ? Curves.svgD(Curves.withClosed(cv.closed[i], true), f) : d(r, true));
      const extra = (e, i) => (cv && cv.extras[i] ? Curves.svgD(Curves.withClosed(cv.extras[i], e.closed), f) : d(e.pts, e.closed));
      const ly = p.layers || { closed: [], extras: [] }, ink = (l) => { const c = inkOf(l); return c ? ` stroke="${c}"` : ''; };
      // (one path for the outline and its holes, unless they have different colours)
      const rings = new Map(); p.closed.forEach((r, i) => { const k = ink(ly.closed[i]); rings.set(k, (rings.get(k) || '') + ring(r, i)); });
      L.push('<g>' + [...rings].map(([k, v]) => `<path${k} d="${v}"/>`).join('') +
        p.extras.map((e, i) => `<path${ink(ly.extras[i])} d="${extra(e, i)}"/>`).join('') + `</g>`);
    }
    L.push(`</g>`);
    for (const [id, list, color] of [['INFO', g.texts, '#888'], [LABELS, g.labels, '#2563eb']]) {
      if (!list.length) continue;
      // information only, never cut
      L.push(`<g id="${id}" fill="${color}" stroke="none" font-family="sans-serif">`);
      for (const t of list) {
        L.push(`<text transform="translate(${f(t.x)} ${f(t.y)})${t.rot ? ` rotate(${Math.round(t.rot * 1000) / 1000})` : ''}" font-size="${f(t.h)}"${t.anchor !== 'start' ? ` text-anchor="${t.anchor}"` : ''}>${escXML(t.str)}</text>`);
      }
      L.push(`</g>`);
    }
    L.push(`</svg>`);
    return L.join('\n');
  }

  // DXF R2000 (AC1015): the oldest version with ELLIPSE, SPLINE and LWPOLYLINE, read by every CAD/CAM program.
  // Minimal but complete: handles, owners and subclass markers, the standard tables and the two layout blocks.
  function toDXF(layout, lookup, opts) {
    opts = Object.assign({ gap: 20, sheets: true }, opts);
    const g = collect(layout, lookup, opts);
    const { inch, f } = fmtFor(opts);
    const o = [];
    const w = (c, v) => o.push(String(c), String(v));
    let next = 0x20;
    const H = () => (next++).toString(16).toUpperCase();
    const num = (v, q) => String(Math.round(v * q) / q);
    const ang = (deg) => { let a = deg % 360; if (a < 0) a += 360; return num(a, 1e6); };

    // ---- tables ----
    const LAYERS = [['0', 7], ['SHEETS', 8], ['PARTS', 7], ['KEEPOUT', 1], ['CUT-REMNANT', 3], ['CUT-SKELETON', 4], ['INFO', 8], [LABELS, 5]];
    // the drawing's own layers: names compared without case, characters DXF does not allow replaced
    const known = new Map(LAYERS.map(([n]) => [n.toUpperCase(), n])), COLORS = [1, 5, 3, 6, 30, 4, 2, 140, 200, 94];
    const layerName = (n) => {
      if (!n) return 'PARTS';
      const s = String(n).replace(/[<>\/\\":;?*|=,`\x00-\x1f]/g, '_').slice(0, 200), k = s.toUpperCase();
      if (!known.has(k)) { known.set(k, dxfStr(s)); LAYERS.push([dxfStr(s), ACI[inkOf(s)] || COLORS[(known.size - 9) % COLORS.length]]); }
      return known.get(k);
    };
    for (const p of g.parts) if (p.layers) { p.layers.closed.forEach(layerName); p.layers.extras.forEach(layerName); }
    const hModel = H(), hPaper = H();
    const table = (name, records, extra) => {
      const th = H();
      w(0, 'TABLE'); w(2, name); w(5, th); w(330, 0); w(100, 'AcDbSymbolTable'); w(70, records.length);
      if (extra) extra(th);
      for (const r of records) r(th);
      w(0, 'ENDTAB');
    };
    const rec = (type, sub, name, body, handle, hcode) => (th) => {
      w(0, type); w(hcode || 5, handle || H()); w(330, th); w(100, 'AcDbSymbolTableRecord'); w(100, sub); w(2, name); w(70, 0);
      if (body) body();
    };
    w(0, 'SECTION'); w(2, 'CLASSES'); w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'TABLES');
    table('VPORT', [rec('VPORT', 'AcDbViewportTableRecord', '*Active', () => {
      w(10, 0); w(20, 0); w(11, 1); w(21, 1); w(12, f(g.width / 2)); w(22, f(g.height / 2)); w(40, f(g.height)); w(41, num(g.width / g.height, 1e6));
    })]);
    const ltype = (name, desc) => rec('LTYPE', 'AcDbLinetypeTableRecord', name, () => { w(3, desc); w(72, 65); w(73, 0); w(40, '0.0'); });
    table('LTYPE', [ltype('ByBlock', ''), ltype('ByLayer', ''), ltype('Continuous', 'Solid line')]);
    table('LAYER', LAYERS.map(([n, c]) => rec('LAYER', 'AcDbLayerTableRecord', n, () => { w(62, c); w(6, 'Continuous'); })));
    table('STYLE', [rec('STYLE', 'AcDbTextStyleTableRecord', 'Standard', () => { w(40, '0.0'); w(41, '1.0'); w(50, '0.0'); w(71, 0); w(42, '2.5'); w(3, 'txt'); w(4, ''); })]);
    table('VIEW', []);
    table('UCS', []);
    table('APPID', [rec('APPID', 'AcDbRegAppTableRecord', 'ACAD')]);
    table('DIMSTYLE', [rec('DIMSTYLE', 'AcDbDimStyleTableRecord', 'Standard', null, null, 105)], () => { w(100, 'AcDbDimStyleTable'); w(71, 0); });
    table('BLOCK_RECORD', [rec('BLOCK_RECORD', 'AcDbBlockTableRecord', '*Model_Space', null, hModel), rec('BLOCK_RECORD', 'AcDbBlockTableRecord', '*Paper_Space', null, hPaper)]);
    w(0, 'ENDSEC');
    // ---- blocks: the two layouts ----
    w(0, 'SECTION'); w(2, 'BLOCKS');
    for (const [name, owner, paper] of [['*Model_Space', hModel, false], ['*Paper_Space', hPaper, true]]) {
      w(0, 'BLOCK'); w(5, H()); w(330, owner); w(100, 'AcDbEntity'); if (paper) w(67, 1); w(8, '0'); w(100, 'AcDbBlockBegin'); w(2, name); w(70, 0); w(10, 0); w(20, 0); w(30, 0); w(3, name); w(1, '');
      w(0, 'ENDBLK'); w(5, H()); w(330, owner); w(100, 'AcDbEntity'); if (paper) w(67, 1); w(8, '0'); w(100, 'AcDbBlockEnd');
    }
    w(0, 'ENDSEC');

    // ---- entities (model space; DXF is y up) ----
    w(0, 'SECTION'); w(2, 'ENTITIES');
    const Y = (y) => g.height - y;
    const ent = (type, layer, sub) => { w(0, type); w(5, H()); w(330, hModel); w(100, 'AcDbEntity'); w(8, layer); w(100, sub); };
    const xy = (c, p) => { w(c, f(p[0])); w(c + 10, f(p[1])); w(c + 20, 0); };
    const lwpoly = (verts, closed, layer) => { // verts in DXF space: [x, y, bulge]
      ent('LWPOLYLINE', layer, 'AcDbPolyline'); w(90, verts.length); w(70, closed ? 1 : 0); w(43, 0);
      for (const v of verts) { w(10, f(v[0])); w(20, f(v[1])); if (v[2]) w(42, num(v[2], 1e9)); }
    };
    const poly = (pts, closed, layer) => lwpoly(pts.map((p) => [p[0], Y(p[1]), 0]), closed, layer);
    const toDxfSpace = [1, 0, 0, -1, 0, g.height];
    const curve = (path, layer) => {
      for (const e of Curves.dxfEntities(Curves.transform(path, toDxfSpace))) {
        switch (e.type) {
          case 'LINE': ent('LINE', layer, 'AcDbLine'); xy(10, e.a); xy(11, e.b); break;
          case 'CIRCLE': ent('CIRCLE', layer, 'AcDbCircle'); xy(10, e.c); w(40, f(e.r)); break;
          case 'ARC': ent('ARC', layer, 'AcDbCircle'); xy(10, e.c); w(40, f(e.r)); w(100, 'AcDbArc'); w(50, ang(e.a0)); w(51, ang(e.a1)); break;
          case 'LWPOLYLINE': lwpoly(e.verts, e.closed, layer); break;
          case 'ELLIPSE':
            ent('ELLIPSE', layer, 'AcDbEllipse'); xy(10, e.c); xy(11, e.major); w(210, 0); w(220, 0); w(230, 1);
            w(40, num(e.ratio, 1e9)); w(41, num(e.s0, 1e9)); w(42, num(e.s1, 1e9));
            break;
          case 'SPLINE': {
            const rational = !!(e.w && e.w.some((x) => Math.abs(x - 1) > 1e-12));
            ent('SPLINE', layer, 'AcDbSpline'); w(210, 0); w(220, 0); w(230, 1);
            w(70, 8 | (rational ? 4 : 0)); w(71, e.deg); w(72, e.knots.length); w(73, e.ctrl.length); w(74, 0);
            w(42, '0.0000001'); w(43, '0.0000001');
            for (const k of e.knots) w(40, k);
            if (rational) for (const x of e.w) w(41, x);
            for (const p of e.ctrl) xy(10, p);
            break;
          }
        }
      }
    };
    if (opts.sheets) for (const s of g.sheets) for (const r of s.rings) poly(r, true, 'SHEETS');
    if (opts.keepouts) for (const kp of g.keepouts) poly(kp, true, 'KEEPOUT');
    for (const kp of g.remnant) poly(kp, false, 'CUT-REMNANT');
    for (const kp of g.skeleton) poly(kp, false, 'CUT-SKELETON');
    for (const p of g.parts) {
      const cv = p.curves, ly = p.layers || { closed: [], extras: [] };
      p.closed.forEach((r, i) => { const l = layerName(ly.closed[i]); if (cv && cv.closed[i]) curve(Curves.withClosed(cv.closed[i], true), l); else poly(r, true, l); });
      p.extras.forEach((e, i) => { const l = layerName(ly.extras[i]); if (cv && cv.extras[i]) curve(Curves.withClosed(cv.extras[i], e.closed), l); else poly(e.pts, e.closed, l); });
    }
    // texts on layer INFO (information only). DXF is y up, so the screen angle changes sign.
    for (const [layer, t] of g.texts.map((x) => ['INFO', x]).concat(g.labels.map((x) => [LABELS, x]))) {
      let a = -t.rot % 360; if (a < 0) a += 360;
      const p = [t.x, Y(t.y)];
      ent('TEXT', layer, 'AcDbText'); xy(10, p); w(40, f(t.h)); w(1, dxfStr(t.str));
      if (a) w(50, Math.round(a * 1000) / 1000);
      if (t.anchor !== 'start') { w(72, t.anchor === 'end' ? 2 : 1); xy(11, p); }
      w(100, 'AcDbText');
    }
    w(0, 'ENDSEC');
    // ---- objects: the root dictionary ----
    const hRoot = H(), hGroup = H();
    w(0, 'SECTION'); w(2, 'OBJECTS');
    w(0, 'DICTIONARY'); w(5, hRoot); w(330, 0); w(100, 'AcDbDictionary'); w(281, 1); w(3, 'ACAD_GROUP'); w(350, hGroup);
    w(0, 'DICTIONARY'); w(5, hGroup); w(330, hRoot); w(100, 'AcDbDictionary'); w(281, 1);
    w(0, 'ENDSEC'); w(0, 'EOF');
    const body = o.splice(0, o.length);
    // header last: it names the next free handle
    w(0, 'SECTION'); w(2, 'HEADER');
    w(9, '$ACADVER'); w(1, 'AC1015');
    w(9, '$HANDSEED'); w(5, next.toString(16).toUpperCase());
    w(9, '$INSUNITS'); w(70, inch ? 1 : 4);
    w(9, '$MEASUREMENT'); w(70, inch ? 0 : 1);
    w(0, 'ENDSEC');
    return o.concat(body).join('\n') + '\n';
  }

  root.Exporter = { toSVG, toDXF, labelFor, LABELS };
})(typeof self !== 'undefined' ? self : globalThis);
