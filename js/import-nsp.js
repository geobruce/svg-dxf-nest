/* Reader for .nsp files of CypNest (laser cutting software): plain XML. Returns the same as parseDXF: {contours, unitMM, insunits, format, report, texts},
 * contours in millimetres, y pointing down, circles and arcs as true curves.
 *  - PolylineNode / pListAndBulges / endNode {x, y, bul}: a polyline with DXF bulges (a value that is left out is 0); the first point is repeated
 *    at the end. With lead-ins the cut often stops a little before its start: such a gap is closed.
 *  - CutPieceNode: a part of the part list with its number (totalnum); PlateNode: a nested sheet; GroupNode: what lies on the drawing.
 *    The part list is used when there is one (every part as often as asked, in rows), else the drawing, else the parts on the sheets.
 * Lead-ins, micro joints (weiLian), cooling points and cutting settings are not imported. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const Geo = root.Geo || (node ? require('./geometry.js') : null), Curves = root.Curves || (node ? require('./curves.js') : null);
  const MAX_COPIES = 2000;
  const isNSP = (name, text) => /\.nsp$/i.test(name || '') || (/^\uFEFF?\s*<\?xml/.test(text.slice(0, 200)) && /<root[\s>]/.test(text.slice(0, 600)) && /<pListAndBulges/.test(text));
  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const plain = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, k) => (k[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : +k.slice(1))) : ENT[k] || m));
  // a small XML reader (elements and attributes; no entities of its own, no external files): {tag, at, kids}
  function tree(text) {
    const top = { tag: '', at: {}, kids: [] }, stack = [top], re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][^>]*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
    let m;
    while ((m = re.exec(text))) {
      if (!m[2]) continue;
      if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
      const e = { tag: m[2], at: {}, kids: [] };
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) e.at[a[1]] = plain(a[2] === undefined ? a[3] : a[2]);
      stack[stack.length - 1].kids.push(e);
      if (!m[4]) stack.push(e);
    }
    return top;
  }
  const kid = (e, tag) => e && e.kids.find((k) => k.tag === tag), num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };

  function parseNSP(text, opts) {
    const tol = (opts && opts.tolerance) || 0.05, doc = tree(text), top = kid(doc, 'root') || doc;
    const report = { entities: {}, skipped: {}, approximated: {}, notes: { missingBlocks: 0, deepBlocks: 0, paperSpace: 0, flattened: 0, splineFallback: 0 }, skippedAt: [], texts: 0 };
    const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
    // one polyline: y is turned, so a bulge changes sign
    function contour(p) {
      const L = kid(p, 'pListAndBulges'), c = kid(p, 'CommonProperty');
      const P = (L ? L.kids : []).filter((k) => k.tag === 'endNode').map((k) => ({ p: [num(k.at.x), -num(k.at.y)], b: -num(k.at.bul) }));
      if (P.length < 2) return null;
      const pts = [P[0].p], segs = [];
      let len = 0;
      const go = (a, b, bul) => {
        const dx = b[0] - a[0], dy = b[1] - a[1], ch = Math.hypot(dx, dy);
        if (ch < 1e-9) return;
        if (Math.abs(bul) < 1e-9) { pts.push(b); segs.push({ k: 'L', p: b }); len += ch; return; }
        const t = 4 * Math.atan(bul), k = (1 - bul * bul) / (4 * bul), cx = (a[0] + b[0]) / 2 - dy * k, cy = (a[1] + b[1]) / 2 + dx * k, r = Math.hypot(a[0] - cx, a[1] - cy), a0 = Math.atan2(a[1] - cy, a[0] - cx), n = Geo.arcSegments(r, t, tol);
        for (let i = 1; i <= n; i++) pts.push(i === n ? b : [cx + r * Math.cos(a0 + t * i / n), cy + r * Math.sin(a0 + t * i / n)]);
        segs.push({ k: 'E', c: [cx, cy], u: [r, 0], v: [0, r], t0: a0, dt: t, p: b }); len += Math.abs(t) * r;
      };
      for (let i = 1; i < P.length; i++) go(P[i - 1].p, P[i].p, P[i - 1].b);
      const a = pts[0], z = pts[pts.length - 1], gap = Math.hypot(a[0] - z[0], a[1] - z[1]), closed = pts.length > 3 && gap < Math.min(2, 0.03 * len);
      if (closed && gap < 0.01) pts.pop();
      return { pts, closed, src: 'POLYLINE', layer: (c && (c.at.tlayer || c.at.layer)) || '0', curve: Curves ? { start: P[0].p, segs, closed } : undefined };
    }
    const shapesOf = (e) => { // the polylines of a node, groups inside it too
      const out = [];
      (function walk(n) { for (const k of n.kids) { if (k.tag === 'PolylineNode') { bump(report.entities, k.tag); const c = contour(k); if (c) out.push(c); else bump(report.skipped, k.tag); } else if (k.tag === 'shapes' || k.tag === 'GroupNode' || k.tag === 'PartNode') walk(k); else if (/Node$/.test(k.tag)) { bump(report.entities, k.tag); bump(report.skipped, k.tag); } } })(e);
      return out;
    };
    const all = (tag) => top.kids.filter((k) => k.tag === tag), pieces = all('CutPieceNode');
    let contours = [];
    if (pieces.length) {
      let x = 0, y = 0, row = 0, n = 0;
      for (const p of pieces) {
        const C = shapesOf(p), info = kid(p, 'CutPieceInfo');
        if (!C.length) continue;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const c of C) for (const q of c.pts) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
        const w = x1 - x0, h = y1 - y0;
        for (let i = Math.max(1, Math.round(num(info && info.at.totalnum))); i > 0 && n < MAX_COPIES; i--, n++) {
          if (x > 0 && x + w > 3000) { x = 0; y += row + 10; row = 0; }
          const dx = x - x0, dy = y - y0;
          for (const c of C) contours.push(Object.assign({}, c, { pts: c.pts.map((q) => [q[0] + dx, q[1] + dy]), curve: c.curve && Curves.transform(c.curve, [1, 0, 0, 1, dx, dy]) }));
          x += w + 10; row = Math.max(row, h);
        }
      }
    }
    if (!contours.length) for (const g of all('GroupNode')) contours = contours.concat(shapesOf(g));
    if (!contours.length) for (const g of all('PlateNode')) contours = contours.concat(shapesOf(g));
    return { contours, unitMM: 1, insunits: 4, format: 'nsp', report, texts: [] };
  }
  parseNSP.is = isNSP;
  root.parseNSP = parseNSP;
  if (node) module.exports = parseNSP;
})(typeof self !== 'undefined' ? self : globalThis);
