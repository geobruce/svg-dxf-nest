/* Minimal ASCII DXF reader: LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE, POLYLINE, SPLINE, INSERT (blocks).
 * Returns {contours, unitMM, insunits, format: 'dxf', report}.
 *  - contours: [{pts:[[x,y]], closed, src, layer}] in millimetres, y pointing down
 *    (src = DXF entity type the contour came from, layer = its layer name)
 *  - report: what was not imported or only approximated, for GeomCheck:
 *    { entities: {TYPE: n}      every entity seen (block contents counted once per INSERT),
 *      skipped: {TYPE: n}       entities that produce no geometry (TEXT, HATCH, IMAGE, 3DFACE, ...),
 *      approximated: {TYPE: n}  curves turned into line segments that are worth mentioning (SPLINE),
 *      notes: {missingBlocks, deepBlocks, paperSpace, flattened, splineFallback},
 *      skippedAt: [{type, x, y}] positions (mm, y down) of skipped top-level entities, max 500,
 *      texts: n                 TEXT / MTEXT entities read into raw.texts (block copies counted each) }
 *  - texts: [{x, y, h, rot, str, layer, anchor, g}] TEXT and MTEXT (top level and inside blocks), one record per
 *    line, never cut. x, y = left / centre / right end of the base line (anchor 'start' | 'middle' | 'end'), mm, y down;
 *    h = text height in mm; rot = degrees, clockwise on screen (same sense as SVG rotate()); g = the entity it came from.
 *    MTEXT formatting codes are stripped (fonts, colours, heights); line spacing and attachment are approximate. */
(function (root) {
  'use strict';
  const Joined = root.Joined || (typeof require !== 'undefined' ? require('./joined.js') : null);
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);
  const Curves = root.Curves || (typeof require !== 'undefined' ? require('./curves.js') : null);
  const MIRROR_X = [-1, 0, 0, 1, 0, 0];

  const UNIT_TO_MM = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 13: 0.001, 14: 100 };
  // entity types that never produce cut geometry; skipped without counting
  const SILENT = new Set(['VIEWPORT', 'SEQEND', 'VERTEX', 'ENDBLK', 'BLOCK', 'ATTDEF']);

  function newReport() {
    return { entities: {}, skipped: {}, approximated: {}, notes: { missingBlocks: 0, deepBlocks: 0, paperSpace: 0, flattened: 0, splineFallback: 0 }, skippedAt: [] };
  }
  function bump(obj, k) { obj[k] = (obj[k] || 0) + 1; }

  function parsePairs(text) {
    const lines = text.split(/\r\n|\r|\n/);
    const pairs = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = parseInt(lines[i].trim(), 10);
      if (isNaN(code)) { i--; continue; }
      pairs.push([code, lines[i + 1].trim()]);
    }
    return pairs;
  }

  // Split pairs into entity records: {type, codes: [[code, value]]}
  function readEntities(pairs, start, endMarker) {
    const ents = [];
    let cur = null;
    let i = start;
    for (; i < pairs.length; i++) {
      const [c, v] = pairs[i];
      if (c === 0) {
        if (cur) ents.push(cur);
        if (v === endMarker || v === 'ENDSEC') break;
        cur = { type: v, codes: [] };
      } else if (cur) cur.codes.push([c, v]);
    }
    return { ents, end: i };
  }

  function get(e, code, def) { for (const [c, v] of e.codes) if (c === code) return v; return def; }
  function num(e, code, def) { const v = get(e, code); return v === undefined ? def : parseFloat(v); }
  function all(e, code) { return e.codes.filter((p) => p[0] === code).map((p) => parseFloat(p[1])); }

  function bulgeArc(p0, p1, bulge, tol, out) {
    // append points (excluding p0, including p1) for a bulged polyline segment
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    const chord = Math.hypot(dx, dy);
    if (!bulge || Math.abs(bulge) < 1e-9 || chord < 1e-12) { out.push(p1); return { k: 'L', p: p1 }; }
    const theta = 4 * Math.atan(bulge); // signed sweep, positive = ccw
    const k = (1 - bulge * bulge) / (4 * bulge);
    const cx = (p0[0] + p1[0]) / 2 - dy * k, cy = (p0[1] + p1[1]) / 2 + dx * k;
    const r = Math.hypot(p0[0] - cx, p0[1] - cy);
    const a0 = Math.atan2(p0[1] - cy, p0[0] - cx);
    const n = Geo.arcSegments(r, theta, tol);
    for (let i = 1; i <= n; i++) {
      const a = a0 + (theta * i) / n;
      out.push(i === n ? p1 : [cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return { k: 'E', c: [cx, cy], u: [r, 0], v: [0, r], t0: a0, dt: theta, p: p1 };
  }

  function arcPts(cx, cy, r, a0, a1, tol) { // degrees, ccw from a0 to a1
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += 360;
    const s = (sweep * Math.PI) / 180, st = (a0 * Math.PI) / 180;
    const n = Geo.arcSegments(r, s, tol);
    const pts = [];
    for (let k = 0; k <= n; k++) { const a = st + (s * k) / n; pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
    return pts;
  }

  function nurbs(degree, knots, ctrl, weights, n) {
    const pts = [];
    const lo = knots[degree], hi = knots[knots.length - 1 - degree];
    // about n steps, spread over the knot spans so every knot is a point (corners of the spline stay corners)
    const ks = [...new Set(knots.filter((k) => k >= lo && k <= hi))].sort((a, b) => a - b);
    const us = [lo];
    for (let j = 1; j < ks.length; j++) {
      const m = Math.max(1, Math.round((n * (ks[j] - ks[j - 1])) / (hi - lo || 1)));
      for (let i = 1; i <= m; i++) us.push(ks[j - 1] + ((ks[j] - ks[j - 1]) * i) / m);
    }
    for (const u of us) {
      // find span
      let k = degree;
      while (k < knots.length - degree - 2 && u >= knots[k + 1]) k++;
      const d = [];
      for (let j = 0; j <= degree; j++) {
        const c = ctrl[k - degree + j] || ctrl[ctrl.length - 1];
        const w = weights ? weights[k - degree + j] || 1 : 1;
        d.push([c[0] * w, c[1] * w, w]);
      }
      for (let r = 1; r <= degree; r++) {
        for (let j = degree; j >= r; j--) {
          const i = k - degree + j;
          const den = knots[i + degree - r + 1] - knots[i];
          const a = den ? (u - knots[i]) / den : 0;
          for (let q = 0; q < 3; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
        }
      }
      const p = d[degree];
      pts.push([p[0] / p[2], p[1] / p[2]]);
    }
    return pts;
  }

  function entityToContours(e, tol, out, blocks, depth, ctx) {
    const rep = ctx.report;
    if (SILENT.has(e.type)) return;
    bump(rep.entities, e.type);
    const n0 = out.length;
    const extr = num(e, 230, 1); // OCS z-direction; -1 mirrors x
    const fx = (x) => (extr < 0 ? -x : x);
    // extrusion not along ±Z: the entity lies in a tilted plane and is flattened (approximately) onto XY
    if (Math.abs(num(e, 210, 0)) > 1e-6 || Math.abs(num(e, 220, 0)) > 1e-6) rep.notes.flattened++;
    switch (e.type) {
      case 'LINE':
        if (Math.abs(num(e, 30, 0) - num(e, 31, 0)) > 1e-6) rep.notes.flattened++;
        out.push({ pts: [[num(e, 10, 0), num(e, 20, 0)], [num(e, 11, 0), num(e, 21, 0)]], closed: false });
        break;
      case 'CIRCLE': {
        const cx = fx(num(e, 10, 0)), cy = num(e, 20, 0), r = num(e, 40, 0);
        const pts = arcPts(cx, cy, r, 0, 360, tol); pts.pop();
        const st = [cx + r, cy];
        out.push({ pts, closed: true, curve: { start: st, segs: [{ k: 'E', c: [cx, cy], u: [r, 0], v: [0, r], t0: 0, dt: 2 * Math.PI, p: st }], closed: true } });
        break;
      }
      case 'ARC': {
        let cx = num(e, 10, 0), cy = num(e, 20, 0), r = num(e, 40, 0), a0 = num(e, 50, 0), a1 = num(e, 51, 360);
        let pts = arcPts(cx, cy, r, a0, a1, tol);
        let sweep = a1 - a0; while (sweep <= 0) sweep += 360;
        let curve = { start: pts[0], segs: [{ k: 'E', c: [cx, cy], u: [r, 0], v: [0, r], t0: (a0 * Math.PI) / 180, dt: (sweep * Math.PI) / 180, p: pts[pts.length - 1] }], closed: false };
        if (extr < 0) { pts = pts.map((p) => [-p[0], p[1]]); curve = Curves && Curves.transform(curve, MIRROR_X); }
        out.push({ pts, closed: false, curve });
        break;
      }
      case 'ELLIPSE': {
        const cx = num(e, 10, 0), cy = num(e, 20, 0), mx = num(e, 11, 1), my = num(e, 21, 0), ratio = num(e, 40, 1);
        let t0 = num(e, 41, 0), t1 = num(e, 42, Math.PI * 2);
        while (t1 <= t0) t1 += Math.PI * 2;
        const a = Math.hypot(mx, my), rot = Math.atan2(my, mx);
        const full = Math.abs(t1 - t0 - Math.PI * 2) < 1e-6;
        const n = Geo.arcSegments(a, t1 - t0, tol);
        const pts = [];
        for (let k = 0; k <= n; k++) {
          const t = t0 + ((t1 - t0) * k) / n;
          const x = a * Math.cos(t), y = a * ratio * Math.sin(t);
          pts.push([fx(cx + x * Math.cos(rot) - y * Math.sin(rot)), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
        }
        if (full) pts.pop();
        // exact: centre + u cos t + v sin t (u = major axis, v = minor axis, ccw of it), mirrored like the points
        const u = [mx, my], v = [-ratio * my, ratio * mx];
        const mxp = (p) => [fx(p[0]), p[1]];
        const ept = (t) => mxp([cx + u[0] * Math.cos(t) + v[0] * Math.sin(t), cy + u[1] * Math.cos(t) + v[1] * Math.sin(t)]);
        let seg = { k: 'E', c: [cx, cy], u, v, t0, dt: t1 - t0, p: null };
        if (extr < 0) seg = { k: 'E', c: [-cx, cy], u: [-u[0], u[1]], v: [-v[0], v[1]], t0, dt: t1 - t0, p: null };
        seg.p = full ? ept(t0) : ept(t1);
        out.push({ pts, closed: full, curve: { start: ept(t0), segs: [seg], closed: full } });
        break;
      }
      case 'LWPOLYLINE': {
        const xs = all(e, 10), ys = all(e, 20);
        // bulges are attached to the preceding vertex
        const bulges = []; let vi = -1;
        for (const [c, v] of e.codes) { if (c === 10) { vi++; bulges[vi] = 0; } else if (c === 42 && vi >= 0) bulges[vi] = parseFloat(v); }
        const closed = (parseInt(get(e, 70, '0'), 10) & 1) === 1;
        const verts = xs.map((x, i) => [fx(x), ys[i]]);
        if (extr < 0) for (let i = 0; i < bulges.length; i++) bulges[i] = -bulges[i];
        if (verts.length) out.push(bulgedPolyline(verts, bulges, closed, tol));
        break;
      }
      case 'POLYLINE': {
        const pflags = parseInt(get(e, 70, '0'), 10);
        if (pflags & (16 | 64)) { bump(rep.skipped, 'MESH'); break; } // polygon mesh / polyface mesh: 3D
        if (pflags & 8) { // 3D polyline: flattened; note it if it is not flat
          const zs = (e.vertices || []).map((v) => num(v, 30, 0));
          if (zs.some((z) => Math.abs(z - zs[0]) > 1e-6)) rep.notes.flattened++;
        }
        const verts = (e.vertices || []).map((v) => [fx(num(v, 10, 0)), num(v, 20, 0)]);
        const bulges = (e.vertices || []).map((v) => num(v, 42, 0) * (extr < 0 ? -1 : 1));
        const closed = (parseInt(get(e, 70, '0'), 10) & 1) === 1;
        if (verts.length) out.push(bulgedPolyline(verts, bulges, closed, tol));
        break;
      }
      case 'SPLINE': {
        const degree = parseInt(get(e, 71, '3'), 10);
        const knots = all(e, 40);
        const cx = all(e, 10), cy = all(e, 20);
        const ctrl = cx.map((x, i) => [x, cy[i]]);
        const w = all(e, 41);
        const flags = parseInt(get(e, 70, '0'), 10);
        let pts, curve = null;
        if (ctrl.length > degree && knots.length === ctrl.length + degree + 1) {
          let len = 0; for (let i = 1; i < ctrl.length; i++) len += Math.hypot(ctrl[i][0] - ctrl[i - 1][0], ctrl[i][1] - ctrl[i - 1][1]);
          // enough points for the chord tolerance too (tight bends): per knot span as for a Bézier of this degree
          let dd = 0;
          for (let i = 1; i + 1 < ctrl.length; i++) dd = Math.max(dd, Math.hypot(ctrl[i - 1][0] - 2 * ctrl[i][0] + ctrl[i + 1][0], ctrl[i - 1][1] - 2 * ctrl[i][1] + ctrl[i + 1][1]));
          const lo = knots[degree], hi = knots[knots.length - 1 - degree];
          const spans = Math.max(1, new Set(knots.filter((k) => k >= lo && k <= hi)).size - 1);
          const nBend = degree > 1 ? Math.ceil(spans * Math.sqrt((degree * (degree - 1) * dd) / (8 * tol))) : 0;
          const n = Math.min(20000, Math.max(ctrl.length * 8, Math.ceil(len / Math.max(0.5, tol * 5)), nBend));
          pts = nurbs(degree, knots, ctrl, w.length === ctrl.length ? w : null, n);
          bump(rep.approximated, 'SPLINE');
          curve = { start: pts[0], segs: [{ k: 'N', deg: degree, knots, ctrl, w: w.length === ctrl.length ? w : null, p: pts[pts.length - 1] }], closed: false };
        } else {
          const fxs = all(e, 11), fys = all(e, 21);
          pts = fxs.length ? fxs.map((x, i) => [x, fys[i]]) : ctrl;
          rep.notes.splineFallback++;
        }
        if (extr < 0) { pts = pts.map((p) => [-p[0], p[1]]); if (curve && Curves) curve = Curves.transform(curve, MIRROR_X); }
        const closed = (flags & 1) === 1 || (pts.length > 2 && Geo.dist2(pts[0], pts[pts.length - 1]) < 1e-10);
        if (closed && pts.length > 2 && Geo.dist2(pts[0], pts[pts.length - 1]) < 1e-10) pts.pop();
        if (curve) curve.closed = closed;
        if (pts.length > 1) out.push(curve ? { pts, closed, curve } : { pts, closed });
        break;
      }
      case 'INSERT': {
        const blk = blocks[get(e, 2, '')];
        if (!blk) { rep.notes.missingBlocks++; break; }
        if (depth > 8) { rep.notes.deepBlocks++; break; }
        const ix = num(e, 10, 0), iy = num(e, 20, 0), sx = num(e, 41, 1), sy = num(e, 42, 1), rot = num(e, 50, 0);
        const cols = parseInt(get(e, 70, '1'), 10) || 1, rows = parseInt(get(e, 71, '1'), 10) || 1;
        const cs = num(e, 44, 0), rs = num(e, 45, 0);
        const sub = [];
        const outerTexts = ctx.texts;
        const subTexts = outerTexts ? [] : null;
        ctx.texts = subTexts;
        for (const be of blk.ents) entityToContours(be, tol / Math.max(1e-9, Math.min(Math.abs(sx), Math.abs(sy))), sub, blocks, depth + 1, ctx);
        ctx.texts = outerTexts;
        const insLayer = get(e, 8, '0');
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          let m = Geo.M.translate(fx(ix), iy);
          m = Geo.M.mul(m, Geo.M.rotate(extr < 0 ? -rot : rot));
          m = Geo.M.mul(m, Geo.M.translate(c * cs, r * rs));
          m = Geo.M.mul(m, Geo.M.scale(extr < 0 ? -sx : sx, sy));
          m = Geo.M.mul(m, Geo.M.translate(-blk.bx, -blk.by));
          const no = ++ctx.blockNo;
          for (const s of sub) {
            const o = { pts: s.pts.map((p) => Geo.M.apply(m, p)), closed: s.closed, src: s.src, layer: s.layer === '0' ? insLayer : s.layer, path: [no].concat(s.path || []) };
            if (s.curve && Curves) o.curve = Curves.transform(s.curve, m);
            out.push(o);
          }
          if (subTexts && subTexts.length) {
            // texts in the block: move the base point, turn the direction and scale the height with the block
            const o = Geo.M.apply(m, [0, 0]);
            const gmap = new Map();
            for (const t of subTexts) {
              const p = Geo.M.apply(m, [t.x, t.y]);
              const r = (t.rot * Math.PI) / 180;
              const d = Geo.M.apply(m, [Math.cos(r), Math.sin(r)]), u = Geo.M.apply(m, [-Math.sin(r), Math.cos(r)]);
              const k = Math.hypot(u[0] - o[0], u[1] - o[1]);
              if (!gmap.has(t.g)) gmap.set(t.g, ctx.textSeq++);
              outerTexts.push({ x: p[0], y: p[1], h: t.h * k, rot: (Math.atan2(d[1] - o[1], d[0] - o[0]) * 180) / Math.PI, str: t.str, layer: t.layer === '0' ? insLayer : t.layer, anchor: t.anchor, g: gmap.get(t.g) });
            }
          }
        }
        break;
      }
      case 'TEXT':
      case 'MTEXT':
        if (ctx.texts) for (const t of readText(e, fx, extr)) { t.g = ctx.textSeq; ctx.texts.push(t); }
        ctx.textSeq++;
        // fall through: still counted as skipped (texts are never cut), so GeomCheck can report them
      default:
        bump(rep.skipped, e.type);
        if (depth === 0 && rep.skippedAt.length < 500) {
          const x = num(e, 10), y = num(e, 20);
          if (isFinite(x) && isFinite(y)) rep.skippedAt.push({ type: e.type, x, y });
        }
        break;
    }
    if (out.length > n0) {
      const layer = get(e, 8, '0');
      for (let k = n0; k < out.length; k++) {
        if (!out[k].src) out[k].src = e.type;
        if (out[k].layer == null) out[k].layer = layer;
      }
    }
  }

  // ---------- texts (TEXT / MTEXT), kept as information only ----------
  // %%c, %%d, %%p, %%nnn, \U+XXXX; %%u / %%o (underline / overline switches) are dropped
  function percentCodes(s) {
    return s
      .replace(/\\U\+([0-9a-fA-F]{4})/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/%%(\d{3})/g, (m, d) => String.fromCharCode(parseInt(d, 10)))
      .replace(/%%([cCdDpPuUoO%])/g, (m, c) => ({ c: 'Ø', d: '°', p: '±', u: '', o: '', '%': '%' }[c.toLowerCase()]));
  }
  // MTEXT inline formatting: \P new line, {\fArial|b0;...} fonts, \H2.5; height, \C1; colour, \S1^2; stacking, ...
  function stripMText(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '{' || ch === '}') continue;
      if (ch !== '\\' || i + 1 >= s.length) { out += ch; continue; }
      const c = s[++i];
      if (c === 'P' || c === 'X') out += '\n';
      else if (c === '~') out += ' ';
      else if (c === '\\' || c === '{' || c === '}') out += c;
      else if (c === 'U' && s[i + 1] === '+' && /^[0-9a-fA-F]{4}/.test(s.slice(i + 2, i + 6))) { out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16)); i += 5; }
      else if (c === 'S') { const e = s.indexOf(';', i); const v = s.slice(i + 1, e < 0 ? s.length : e); out += v.replace(/[\^#]/g, '/'); i = e < 0 ? s.length : e; }
      else if ('fFHCcTQWApa'.includes(c)) { const e = s.indexOf(';', i); i = e < 0 ? s.length : e; }
      else if ('LlOoKkN'.includes(c)) { /* switches without a value */ }
      else out += c;
    }
    return out;
  }
  // returns one record per line: {x, y, h, rot, str, layer, anchor}; x, y = base line of that line at the
  // anchor ('start' | 'middle' | 'end'), rot in degrees counter-clockwise (DXF, y up; flipped later)
  function readText(e, fx, extr) {
    const layer = get(e, 8, '0');
    const int = (c, d) => parseInt(get(e, c, String(d)), 10) || 0;
    let x = num(e, 10, 0), y = num(e, 20, 0), rot, h, lines, anchor = 'start', first = 0, ls = 0;
    if (e.type === 'TEXT') {
      h = num(e, 40, 1); rot = num(e, 50, 0);
      lines = [percentCodes(get(e, 1, ''))];
      const ha = int(72, 0), va = int(73, 0);
      if (ha === 3 || ha === 5) { // aligned / fit: the text runs from 10/20 to 11/21
        const x2 = num(e, 11, x), y2 = num(e, 21, y);
        if (Math.hypot(x2 - x, y2 - y) > 1e-9) rot = (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI;
      } else if (ha || va) {
        x = num(e, 11, x); y = num(e, 21, y);
        anchor = ha === 1 || ha === 4 ? 'middle' : ha === 2 ? 'end' : 'start';
        first = ha === 4 || va === 2 ? -h / 2 : va === 3 ? -h : 0;
      }
    } else {
      h = num(e, 40, 2.5);
      const dx = num(e, 11), dy = num(e, 21);
      rot = isFinite(dx) && isFinite(dy) && Math.hypot(dx, dy) > 1e-12 ? (Math.atan2(dy, dx) * 180) / Math.PI : num(e, 50, 0);
      const txt = e.codes.filter((p) => p[0] === 3).map((p) => p[1]).join('') + get(e, 1, '');
      lines = percentCodes(stripMText(txt)).split('\n');
      const att = Math.min(9, Math.max(1, int(71, 1)));
      anchor = ['start', 'middle', 'end'][(att - 1) % 3];
      ls = (h * 5) / 3; // AutoCAD's default line spacing
      const n = lines.length, total = h + (n - 1) * ls, row = Math.floor((att - 1) / 3);
      first = row === 0 ? -h : row === 1 ? total / 2 - h : (n - 1) * ls;
    }
    if (!(h > 0)) h = 1;
    if (extr < 0) { x = fx(x); rot = 180 - rot; }
    const a = (rot * Math.PI) / 180, ux = -Math.sin(a), uy = Math.cos(a);
    const out = [];
    lines.forEach((str, i) => {
      str = str.replace(/[\u0000-\u001f]/g, '').trimEnd();
      if (!str.trim()) return;
      const v = first - i * ls;
      out.push({ x: x + ux * v, y: y + uy * v, h, rot, str, layer, anchor });
    });
    return out;
  }

  function bulgedPolyline(verts, bulges, closed, tol) {
    if (closed && verts.length > 2 && Geo.dist2(verts[0], verts[verts.length - 1]) < 1e-12) { verts = verts.slice(0, -1); }
    const pts = [verts[0]];
    const n = verts.length;
    const segs = closed ? n : n - 1;
    const curve = { start: verts[0], segs: [], closed: false };
    for (let i = 0; i < segs; i++) curve.segs.push(bulgeArc(verts[i], verts[(i + 1) % n], bulges[i] || 0, tol, pts));
    if (closed) pts.pop();
    curve.closed = closed && pts.length > 2;
    const res = { pts, closed: closed && pts.length > 2 };
    if (curve.segs.some((s) => s.k !== 'L')) res.curve = curve; // only worth keeping when it has arcs
    return res;
  }

  function groupPolylines(ents) {
    // attach VERTEX records to their POLYLINE
    const out = [];
    let cur = null;
    for (const e of ents) {
      if (e.type === 'POLYLINE') { cur = e; e.vertices = []; out.push(e); }
      else if (e.type === 'VERTEX' && cur) cur.vertices.push(e);
      else if (e.type === 'SEQEND') cur = null;
      else { cur = null; out.push(e); }
    }
    return out;
  }

  function parseDXF(text, opts) {
    opts = opts || {};
    const tol = opts.tolerance || 0.05;
    const pairs = parsePairs(text);
    let insunits = null;
    const blocks = {};
    let entities = [];
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === 9 && pairs[i][1] === '$INSUNITS' && pairs[i + 1]) insunits = parseInt(pairs[i + 1][1], 10);
      if (pairs[i][0] === 0 && pairs[i][1] === 'SECTION' && pairs[i + 1] && pairs[i + 1][0] === 2) {
        const name = pairs[i + 1][1];
        if (name === 'ENTITIES') {
          const r = readEntities(pairs, i + 2, 'ENDSEC');
          entities = groupPolylines(r.ents); i = r.end;
        } else if (name === 'BLOCKS') {
          const r = readEntities(pairs, i + 2, 'ENDSEC');
          let blk = null;
          for (const e of r.ents) {
            if (e.type === 'BLOCK') { blk = { name: get(e, 2, ''), bx: num(e, 10, 0), by: num(e, 20, 0), raw: [] }; blocks[blk.name] = blk; }
            else if (e.type === 'ENDBLK') blk = null;
            else if (blk) blk.raw.push(e);
          }
          for (const k in blocks) blocks[k].ents = groupPolylines(blocks[k].raw);
          i = r.end;
        }
      }
    }
    let unitMM = opts.unitMM || (insunits != null && UNIT_TO_MM[insunits]) || 1;
    if (insunits === 0 && !opts.unitMM) unitMM = 1;
    const contours = [];
    const report = newReport();
    const ctx = { report, texts: [], textSeq: 0, blockNo: 0 };
    for (const e of entities) {
      // skip paper-space entities
      if (get(e, 67, '0') === '1') { if (!SILENT.has(e.type)) report.notes.paperSpace++; continue; }
      entityToContours(e, tol / unitMM, contours, blocks, 0, ctx);
    }
    Joined.tagGroups(contours);
    // scale to mm and flip y (DXF is y-up)
    for (const c of contours) {
      c.pts = c.pts.map((p) => [p[0] * unitMM, -p[1] * unitMM]);
      if (c.curve) { if (Curves) c.curve = Curves.transform(c.curve, [unitMM, 0, 0, -unitMM, 0, 0]); else delete c.curve; }
    }
    for (const s of report.skippedAt) { s.x *= unitMM; s.y *= -unitMM; }
    // texts: mm, y down; rot becomes clockwise-on-screen degrees like SVG rotate() (DXF angles turn the other way once y is flipped)
    const norm = (a) => { a = Math.round(a * 1e6) / 1e6 % 360; if (a > 180) a -= 360; if (a <= -180) a += 360; return a === 0 ? 0 : a; };
    const texts = ctx.texts.map((t) => ({ x: t.x * unitMM, y: -t.y * unitMM, h: t.h * unitMM, rot: norm(-t.rot), str: t.str, layer: t.layer, anchor: t.anchor, g: t.g }));
    report.texts = new Set(texts.map((t) => t.g)).size;
    return { contours, unitMM, insunits, format: 'dxf', report, texts };
  }

  root.parseDXF = parseDXF;
  if (typeof module !== 'undefined' && module.exports) module.exports = parseDXF;
})(typeof self !== 'undefined' ? self : globalThis);
