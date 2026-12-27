/* SVG reader: path, rect, circle, ellipse, line, polyline, polygon, nested svg, use.
 * Curves are flattened to a chord tolerance. Returns {contours, format: 'svg', unitSource, userUnitMM, report}.
 *  - contours: [{pts, closed, src, layer}] in millimetres (src = element name; layer = the Inkscape layer and/or the line colour,
 *    '#ff0000', only when the drawing has more than one of them: what is cut, engraved or folded is usually told by colour)
 *  - unitSource: 'absolute' when width/height carry real units (mm, in, ...), else 'unitless'
 *    (then opts.unitlessMM, default 1 px = 25.4/96 mm, was assumed)
 *  - userUnitMM: mm per SVG user unit at the root
 *  - report: {entities: {tag: n}, skipped: {tag: n}, approximated: {}, notes: {hidden, missingRefs, clipped}} */
(function (root) {
  'use strict';
  const Joined = root.Joined || (typeof require !== 'undefined' ? require('./joined.js') : null);
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);
  const Curves = root.Curves || (typeof require !== 'undefined' ? require('./curves.js') : null);
  const M = Geo.M;
  const GEOM = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
  // containers and non-drawing elements that are skipped without being reported
  const QUIET = new Set(['defs', 'clipPath', 'mask', 'pattern', 'marker', 'symbol', 'title', 'desc', 'metadata', 'style', 'linearGradient', 'radialGradient', 'filter', 'script', 'sodipodi:namedview', 'namedview']);

  const UNIT_MM = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': null, m: 1000 };

  function parseLength(v) {
    if (v == null) return null;
    const m = /^\s*([-+]?[0-9.]+(?:e[-+]?\d+)?)\s*([a-z%]*)\s*$/i.exec(v);
    if (!m) return null;
    return { v: parseFloat(m[1]), u: m[2].toLowerCase() };
  }

  function parseTransform(str) {
    let m = M.identity();
    if (!str) return m;
    const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
    let r;
    while ((r = re.exec(str))) {
      const a = r[2].trim().split(/[\s,]+/).filter(Boolean).map(parseFloat);
      let t;
      switch (r[1]) {
        case 'matrix': t = a.slice(0, 6); break;
        case 'translate': t = M.translate(a[0] || 0, a[1] || 0); break;
        case 'scale': t = M.scale(a[0], a.length > 1 ? a[1] : a[0]); break;
        case 'rotate':
          t = M.rotate(a[0] || 0);
          if (a.length > 2) t = M.mul(M.mul(M.translate(a[1], a[2]), t), M.translate(-a[1], -a[2]));
          break;
        case 'skewX': t = [1, 0, Math.tan((a[0] * Math.PI) / 180), 1, 0, 0]; break;
        case 'skewY': t = [1, Math.tan((a[0] * Math.PI) / 180), 0, 1, 0, 0]; break;
      }
      m = M.mul(m, t);
    }
    return m;
  }

  // ---- path data ----
  function tokenize(d) {
    const toks = [];
    const re = /([MmZzLlHhVvCcSsQqTtAa])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;
    let m;
    while ((m = re.exec(d))) toks.push(m[1] ? m[1] : parseFloat(m[2]));
    return toks;
  }

  function cubic(out, p0, p1, p2, p3, tol) {
    const ddx = Math.max(Math.abs(p0[0] - 2 * p1[0] + p2[0]), Math.abs(p1[0] - 2 * p2[0] + p3[0]));
    const ddy = Math.max(Math.abs(p0[1] - 2 * p1[1] + p2[1]), Math.abs(p1[1] - 2 * p2[1] + p3[1]));
    const dd = Math.hypot(ddx, ddy);
    const n = Math.min(500, Math.max(1, Math.ceil(Math.sqrt((0.75 * dd) / tol))));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t;
      out.push([a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]]);
    }
  }

  // returns the exact arc as a curve segment (see curves.js), or a line when a radius is 0
  function arc(out, p0, rx, ry, phi, fa, fs, p1, tol) {
    if (!rx || !ry) { out.push(p1); return { k: 'L', p: p1 }; }
    rx = Math.abs(rx); ry = Math.abs(ry);
    const ph = (phi * Math.PI) / 180, cp = Math.cos(ph), sp = Math.sin(ph);
    const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
    const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy;
    let l = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if (l > 1) { l = Math.sqrt(l); rx *= l; ry *= l; }
    let num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    let den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    let co = den ? Math.sqrt(Math.max(0, num / den)) : 0;
    if (fa === fs) co = -co;
    const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
    const cx = cp * cx1 - sp * cy1 + (p0[0] + p1[0]) / 2, cy = sp * cx1 + cp * cy1 + (p0[1] + p1[1]) / 2;
    const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
    let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
    if (!fs && dt > 0) dt -= 2 * Math.PI;
    if (fs && dt < 0) dt += 2 * Math.PI;
    const n = Geo.arcSegments(Math.max(rx, ry), dt, tol);
    for (let i = 1; i <= n; i++) {
      const t = t1 + (dt * i) / n;
      const x = rx * Math.cos(t), y = ry * Math.sin(t);
      out.push(i === n ? p1 : [cp * x - sp * y + cx, sp * x + cp * y + cy]);
    }
    return { k: 'E', c: [cx, cy], u: [rx * cp, rx * sp], v: [-ry * sp, ry * cp], t0: t1, dt, p: p1 };
  }

  function parsePath(d, tol) {
    const toks = tokenize(d || '');
    const subs = [];
    let cur = null, cmd = null, i = 0;
    let p = [0, 0], start = [0, 0], lastCtrl = null, lastCmd = '';
    const num = () => toks[i++];
    while (i < toks.length) {
      if (typeof toks[i] === 'string') cmd = toks[i++];
      else if (!cmd) { i++; continue; }
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      const o = rel ? p : [0, 0];
      switch (C) {
        case 'M': {
          const np = [o[0] + num(), o[1] + num()];
          cur = { pts: [np], closed: false, curve: { start: np, segs: [], closed: false } }; subs.push(cur);
          p = np; start = np;
          cmd = rel ? 'l' : 'L';
          break;
        }
        case 'Z':
          if (cur) { cur.closed = true; cur.curve.closed = true; }
          p = start; cur = null; cmd = null;
          break;
        default: {
          if (!cur) { cur = { pts: [p], closed: false, curve: { start: p, segs: [], closed: false } }; subs.push(cur); start = p; }
          const segs = cur.curve.segs;
          if (C === 'L') { p = [o[0] + num(), o[1] + num()]; cur.pts.push(p); segs.push({ k: 'L', p }); }
          else if (C === 'H') { p = [(rel ? p[0] : 0) + num(), p[1]]; cur.pts.push(p); segs.push({ k: 'L', p }); }
          else if (C === 'V') { p = [p[0], (rel ? p[1] : 0) + num()]; cur.pts.push(p); segs.push({ k: 'L', p }); }
          else if (C === 'C') {
            const c1 = [o[0] + num(), o[1] + num()], c2 = [o[0] + num(), o[1] + num()], e = [o[0] + num(), o[1] + num()];
            cubic(cur.pts, p, c1, c2, e, tol); segs.push({ k: 'C', c1, c2, p: e }); lastCtrl = c2; p = e;
          } else if (C === 'S') {
            const c1 = 'CS'.includes(lastCmd) && lastCtrl ? [2 * p[0] - lastCtrl[0], 2 * p[1] - lastCtrl[1]] : p;
            const c2 = [o[0] + num(), o[1] + num()], e = [o[0] + num(), o[1] + num()];
            cubic(cur.pts, p, c1, c2, e, tol); segs.push({ k: 'C', c1, c2, p: e }); lastCtrl = c2; p = e;
          } else if (C === 'Q' || C === 'T') {
            let q;
            if (C === 'Q') q = [o[0] + num(), o[1] + num()];
            else q = 'QT'.includes(lastCmd) && lastCtrl ? [2 * p[0] - lastCtrl[0], 2 * p[1] - lastCtrl[1]] : p;
            const e = [o[0] + num(), o[1] + num()];
            const c1 = [p[0] + (2 / 3) * (q[0] - p[0]), p[1] + (2 / 3) * (q[1] - p[1])], c2 = [e[0] + (2 / 3) * (q[0] - e[0]), e[1] + (2 / 3) * (q[1] - e[1])];
            cubic(cur.pts, p, c1, c2, e, tol); segs.push({ k: 'C', c1, c2, p: e });
            lastCtrl = q; p = e;
          } else if (C === 'A') {
            const rx = num(), ry = num(), rot = num(), fa = num(), fs = num();
            const e = [o[0] + num(), o[1] + num()];
            segs.push(arc(cur.pts, p, rx, ry, rot, !!fa, !!fs, e, tol)); p = e;
          } else { i++; }
        }
      }
      lastCmd = C;
      if (C !== 'C' && C !== 'S' && C !== 'Q' && C !== 'T') lastCtrl = null;
    }
    // a bare moveto ("M20,20 m-4,0 ...") leaves a one-point subpath: not geometry
    return subs.filter((s) => s.pts.length > 1);
  }

  function ellipsePts(cx, cy, rx, ry, tol) {
    const n = Math.max(8, Geo.arcSegments(Math.max(rx, ry), 2 * Math.PI, tol));
    const pts = [];
    for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); }
    return pts;
  }

  function ellipseContour(cx, cy, rx, ry, tol) {
    const start = [cx + rx, cy];
    return { pts: ellipsePts(cx, cy, rx, ry, tol), closed: true, curve: { start, segs: [{ k: 'E', c: [cx, cy], u: [rx, 0], v: [0, ry], t0: 0, dt: 2 * Math.PI, p: start }], closed: true } };
  }

  function attr(el, n, d) { const v = el.getAttribute(n); return v == null || v === '' ? d : parseFloat(v); }

  function shapeContours(el, tol) {
    const tag = el.localName;
    switch (tag) {
      case 'path': return parsePath(el.getAttribute('d'), tol);
      case 'rect': {
        const x = attr(el, 'x', 0), y = attr(el, 'y', 0), w = attr(el, 'width', 0), h = attr(el, 'height', 0);
        if (w <= 0 || h <= 0) return [];
        let rx = el.getAttribute('rx'), ry = el.getAttribute('ry');
        rx = rx == null ? (ry == null ? 0 : parseFloat(ry)) : parseFloat(rx);
        ry = ry == null ? rx : parseFloat(ry);
        rx = Math.min(rx || 0, w / 2); ry = Math.min(ry || 0, h / 2);
        if (!rx || !ry) return [{ pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }];
        const d = `M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z`;
        return parsePath(d, tol);
      }
      case 'circle': { const r = attr(el, 'r', 0); return r > 0 ? [ellipseContour(attr(el, 'cx', 0), attr(el, 'cy', 0), r, r, tol)] : []; }
      case 'ellipse': {
        const rx = attr(el, 'rx', 0), ry = attr(el, 'ry', 0);
        return rx > 0 && ry > 0 ? [ellipseContour(attr(el, 'cx', 0), attr(el, 'cy', 0), rx, ry, tol)] : [];
      }
      case 'line': return [{ pts: [[attr(el, 'x1', 0), attr(el, 'y1', 0)], [attr(el, 'x2', 0), attr(el, 'y2', 0)]], closed: false }];
      case 'polyline': case 'polygon': {
        const n = (el.getAttribute('points') || '').trim().split(/[\s,]+/).map(parseFloat);
        const pts = [];
        for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]]);
        return pts.length > 1 ? [{ pts, closed: tag === 'polygon' }] : [];
      }
    }
    return [];
  }

  function viewBoxMatrix(el, w, h) {
    const vb = (el.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(parseFloat);
    if (vb.length !== 4 || vb.some(isNaN) || !vb[2] || !vb[3]) return M.identity();
    if (w == null || h == null) return M.translate(-vb[0], -vb[1]);
    const par = (el.getAttribute('preserveAspectRatio') || 'xMidYMid meet').trim();
    let sx = w / vb[2], sy = h / vb[3];
    let tx = -vb[0] * sx, ty = -vb[1] * sy;
    if (!/^none/.test(par)) {
      const s = /slice/.test(par) ? Math.max(sx, sy) : Math.min(sx, sy);
      const ax = /xMin/.test(par) ? 0 : /xMax/.test(par) ? 1 : 0.5;
      const ay = /YMin/.test(par) ? 0 : /YMax/.test(par) ? 1 : 0.5;
      sx = sy = s;
      tx = -vb[0] * s + (w - vb[2] * s) * ax;
      ty = -vb[1] * s + (h - vb[3] * s) * ay;
    }
    return [sx, 0, 0, sy, tx, ty];
  }

  const NAMED = { black: '#000000', white: '#ffffff', red: '#ff0000', lime: '#00ff00', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', gray: '#808080', grey: '#808080', orange: '#ffa500', purple: '#800080', navy: '#000080', maroon: '#800000', olive: '#808000', teal: '#008080', silver: '#c0c0c0' };
  // a colour as #rrggbb; '' for none, null when it cannot be read
  function colorOf(v, current) {
    v = String(v).trim().toLowerCase();
    if (v === 'none' || v === 'transparent') return '';
    if (v === 'currentcolor') return current || '#000000';
    if (NAMED[v]) return NAMED[v];
    let m = /^#([0-9a-f]{3,8})$/.exec(v);
    if (m) return '#' + (m[1].length < 6 ? m[1].slice(0, 3).split('').map((c) => c + c).join('') : m[1].slice(0, 6));
    m = /^rgba?\(\s*([\d.]+)(%?)[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/.exec(v);
    return m ? '#' + [m[1], m[3], m[4]].map((x) => Math.max(0, Math.min(255, Math.round(x * (m[2] ? 2.55 : 1)))).toString(16).padStart(2, '0')).join('') : null;
  }
  // the rules of the style sheets inside the file that set a line or fill colour, by class name (.st0{stroke:#F00}, as Illustrator writes them)
  function classColors(text) {
    const by = new Map();
    for (const st of text.match(/<style[^>]*>[\s\S]*?<\/style>/gi) || []) {
      const re = /([^{}]+)\{([^}]*)\}/g;
      let r;
      while ((r = re.exec(st.replace(/^<style[^>]*>/i, '').replace(/<!\[CDATA\[|\]\]>|\/\*[\s\S]*?\*\//g, '')))) for (const sel of r[1].split(',')) { const m = /^\s*(?:[a-z]+)?\.([\w-]+)\s*$/i.exec(sel); if (m) by.set(m[1], (by.get(m[1]) || '') + ';' + r[2]); }
    }
    return by;
  }
  const MAX_COLORS = 8; // (more: a picture, not a cutting file)

  function parseSVG(text, opts) {
    opts = opts || {};
    const tol = opts.tolerance || 0.05;
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const svg = doc.documentElement;
    if (!svg || svg.localName !== 'svg') throw new Error('Not an SVG file');
    // root scale: user unit -> mm
    const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(parseFloat);
    const W = parseLength(svg.getAttribute('width')), H = parseLength(svg.getAttribute('height'));
    const unitless = opts.unitlessMM || 25.4 / 96; // mm per px for unitless values
    const toMM = (l) => (l.u === '%' ? null : l.v * (UNIT_MM[l.u] != null ? UNIT_MM[l.u] : unitless));
    let rootM;
    const wmm = W && toMM(W), hmm = H && toMM(H);
    if (vb.length === 4 && !vb.some(isNaN) && vb[2] && vb[3]) {
      if (wmm && hmm) rootM = viewBoxMatrix(svg, wmm, hmm);
      else if (wmm) rootM = M.mul(M.scale(wmm / vb[2]), M.translate(-vb[0], -vb[1]));
      else rootM = M.mul(M.scale(unitless), M.translate(-vb[0], -vb[1]));
    } else rootM = M.scale(unitless);

    const out = [];
    const byId = {};
    doc.querySelectorAll('[id]').forEach((e) => { byId[e.getAttribute('id')] = e; });
    const report = { entities: {}, skipped: {}, approximated: {}, notes: { hidden: 0, missingRefs: 0, clipped: 0 } };
    const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

    const classes = classColors(text);
    // line and fill colour of an element: its style, its class, its attributes, else those of the group around it
    let groupNo = 0;
    function look(el, up) {
      const css = (el.getAttribute('class') || '').split(/\s+/).map((c) => classes.get(c) || '').join(';') + ';' + (el.getAttribute('style') || '');
      const get = (k) => { const m = css.match(new RegExp('(?:^|[;\\s])' + k + '\\s*:\\s*([^;!]+)', 'gi')); return m ? m[m.length - 1].replace(/^[^:]*:/, '') : el.getAttribute(k); };
      const c = get('color'), now = { stroke: up.stroke, fill: up.fill, color: up.color, layer: up.layer, path: up.path };
      if (c) now.color = colorOf(c, up.color) || up.color;
      for (const k of ['stroke', 'fill']) { const v = get(k); if (v && v !== 'inherit') { const q = colorOf(v, now.color); if (q !== null) now[k] = q; } }
      if (el.getAttribute('inkscape:groupmode') === 'layer') now.layer = el.getAttribute('inkscape:label') || el.getAttribute('id') || '';
      else if (el.localName !== 'svg') now.path = up.path.concat(++groupNo); // (a drawn copy of a group, too, is one of its own)
      return now;
    }
    function walk(el, m, depth, up) {
      if (depth > 30) return;
      for (const ch of el.children) {
        const tag = ch.localName;
        if (QUIET.has(tag)) continue;
        if (ch.getAttribute('display') === 'none' || /display\s*:\s*none/.test(ch.getAttribute('style') || '')) { report.notes.hidden++; continue; }
        if (ch.getAttribute('clip-path') || ch.getAttribute('mask')) report.notes.clipped++;
        if (!GEOM.has(tag) && !['g', 'a', 'switch', 'svg', 'use'].includes(tag)) { bump(report.skipped, tag); continue; } // text, image, foreignObject, ...
        bump(report.entities, tag);
        const now = look(ch, up);
        let cm = M.mul(m, parseTransform(ch.getAttribute('transform')));
        if (tag === 'g' || tag === 'a' || tag === 'switch') walk(ch, cm, depth + 1, now);
        else if (tag === 'svg') {
          cm = M.mul(cm, M.translate(attr(ch, 'x', 0), attr(ch, 'y', 0)));
          const w = parseLength(ch.getAttribute('width')), h = parseLength(ch.getAttribute('height'));
          cm = M.mul(cm, viewBoxMatrix(ch, w && w.u !== '%' ? w.v : null, h && h.u !== '%' ? h.v : null));
          walk(ch, cm, depth + 1, now);
        } else if (tag === 'use') {
          const href = (ch.getAttribute('href') || ch.getAttributeNS('http://www.w3.org/1999/xlink', 'href') || '').replace(/^#/, '');
          const ref = byId[href];
          if (!ref) { report.notes.missingRefs++; continue; }
          cm = M.mul(cm, M.translate(attr(ch, 'x', 0), attr(ch, 'y', 0)));
          if (ref.localName === 'symbol' || ref.localName === 'g' || ref.localName === 'svg') {
            const vbm = ref.localName === 'g' ? parseTransform(ref.getAttribute('transform')) : viewBoxMatrix(ref, null, null);
            walk(ref, M.mul(cm, vbm), depth + 1, look(ref, now));
          } else {
            const fake = { children: [ref] };
            walk(fake, cm, depth + 1, now);
          }
        } else {
          const s = M.scaleFactor(cm);
          for (const c of shapeContours(ch, tol / s)) {
            const pts = c.pts.map((p) => M.apply(cm, p));
            const o = { pts, closed: c.closed, src: tag, in: now.layer, ink: now.stroke || now.fill, path: now.path };
            // the exact curves (arcs, Béziers), for an export that writes the original geometry
            if (Curves && c.curve && Curves.hasCurves(c.curve)) o.curve = Curves.transform(c.curve, cm);
            out.push(o);
          }
        }
      }
    }
    walk(svg, rootM, 0, look(svg, { stroke: '', fill: '', color: '#000000', layer: '', path: [] }));
    Joined.tagGroups(out);
    const inks = new Set(out.map((c) => c.ink)), layers = new Set(out.map((c) => c.in));
    for (const c of out) {
      const name = [layers.size > 1 ? c.in : '', inks.size > 1 && inks.size <= MAX_COLORS ? c.ink : ''].filter(Boolean).join(' ');
      if (name) c.layer = name;
      delete c.in; delete c.ink;
    }
    const unitSource = (W && W.u && W.u !== 'px' && W.u !== '%' && UNIT_MM[W.u] != null) || (H && H.u && H.u !== 'px' && H.u !== '%' && UNIT_MM[H.u] != null) ? 'absolute' : 'unitless';
    return { contours: out, format: 'svg', unitSource, userUnitMM: M.scaleFactor(rootM), report };
  }

  root.parseSVG = parseSVG;
  root.SVGPathParse = parsePath;
  if (typeof module !== 'undefined' && module.exports) module.exports = parseSVG;
})(typeof self !== 'undefined' ? self : globalThis);
