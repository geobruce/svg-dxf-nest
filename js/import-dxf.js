/* Minimal ASCII DXF reader: LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE, POLYLINE, SPLINE, INSERT (blocks).
 * Returns contours [{pts:[[x,y]], closed}] in millimetres, y pointing down. */
(function (root) {
  'use strict';
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);

  const UNIT_TO_MM = { 0: 1, 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4, 13: 0.001, 14: 100 };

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
    if (!bulge || Math.abs(bulge) < 1e-9 || chord < 1e-12) { out.push(p1); return; }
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
    for (let s = 0; s <= n; s++) {
      const u = lo + ((hi - lo) * s) / n;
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

  function entityToContours(e, tol, out, blocks, depth) {
    const extr = num(e, 230, 1); // OCS z-direction; -1 mirrors x
    const fx = (x) => (extr < 0 ? -x : x);
    switch (e.type) {
      case 'LINE':
        out.push({ pts: [[num(e, 10, 0), num(e, 20, 0)], [num(e, 11, 0), num(e, 21, 0)]], closed: false });
        break;
      case 'CIRCLE': {
        const cx = fx(num(e, 10, 0)), cy = num(e, 20, 0), r = num(e, 40, 0);
        const pts = arcPts(cx, cy, r, 0, 360, tol); pts.pop();
        out.push({ pts, closed: true });
        break;
      }
      case 'ARC': {
        let cx = num(e, 10, 0), cy = num(e, 20, 0), r = num(e, 40, 0), a0 = num(e, 50, 0), a1 = num(e, 51, 360);
        let pts = arcPts(cx, cy, r, a0, a1, tol);
        if (extr < 0) pts = pts.map((p) => [-p[0], p[1]]);
        out.push({ pts, closed: false });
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
        out.push({ pts, closed: full });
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
        out.push(bulgedPolyline(verts, bulges, closed, tol));
        break;
      }
      case 'POLYLINE': {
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
        let pts;
        if (ctrl.length > degree && knots.length === ctrl.length + degree + 1) {
          let len = 0; for (let i = 1; i < ctrl.length; i++) len += Math.hypot(ctrl[i][0] - ctrl[i - 1][0], ctrl[i][1] - ctrl[i - 1][1]);
          const n = Math.min(4000, Math.max(ctrl.length * 8, Math.ceil(len / Math.max(0.5, tol * 5))));
          pts = nurbs(degree, knots, ctrl, w.length === ctrl.length ? w : null, n);
        } else {
          const fxs = all(e, 11), fys = all(e, 21);
          pts = fxs.length ? fxs.map((x, i) => [x, fys[i]]) : ctrl;
        }
        if (extr < 0) pts = pts.map((p) => [-p[0], p[1]]);
        const closed = (flags & 1) === 1 || (pts.length > 2 && Geo.dist2(pts[0], pts[pts.length - 1]) < 1e-10);
        if (closed && pts.length > 2 && Geo.dist2(pts[0], pts[pts.length - 1]) < 1e-10) pts.pop();
        if (pts.length > 1) out.push({ pts, closed });
        break;
      }
      case 'INSERT': {
        const blk = blocks[get(e, 2, '')];
        if (!blk || depth > 8) break;
        const ix = num(e, 10, 0), iy = num(e, 20, 0), sx = num(e, 41, 1), sy = num(e, 42, 1), rot = num(e, 50, 0);
        const cols = parseInt(get(e, 70, '1'), 10) || 1, rows = parseInt(get(e, 71, '1'), 10) || 1;
        const cs = num(e, 44, 0), rs = num(e, 45, 0);
        const sub = [];
        for (const be of blk.ents) entityToContours(be, tol / Math.max(1e-9, Math.min(Math.abs(sx), Math.abs(sy))), sub, blocks, depth + 1);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
          let m = Geo.M.translate(fx(ix), iy);
          m = Geo.M.mul(m, Geo.M.rotate(extr < 0 ? -rot : rot));
          m = Geo.M.mul(m, Geo.M.translate(c * cs, r * rs));
          m = Geo.M.mul(m, Geo.M.scale(extr < 0 ? -sx : sx, sy));
          m = Geo.M.mul(m, Geo.M.translate(-blk.bx, -blk.by));
          for (const s of sub) {
            out.push({ pts: s.pts.map((p) => Geo.M.apply(m, p)), closed: s.closed });
          }
        }
        break;
      }
      default:
        break;
    }
  }

  function bulgedPolyline(verts, bulges, closed, tol) {
    if (closed && verts.length > 2 && Geo.dist2(verts[0], verts[verts.length - 1]) < 1e-12) { verts = verts.slice(0, -1); }
    const pts = [verts[0]];
    const n = verts.length;
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) bulgeArc(verts[i], verts[(i + 1) % n], bulges[i] || 0, tol, pts);
    if (closed) pts.pop();
    return { pts, closed: closed && pts.length > 2 };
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
    for (const e of entities) {
      // skip paper-space entities
      if (get(e, 67, '0') === '1') continue;
      entityToContours(e, tol / unitMM, contours, blocks, 0);
    }
    // scale to mm and flip y (DXF is y-up)
    for (const c of contours) c.pts = c.pts.map((p) => [p[0] * unitMM, -p[1] * unitMM]);
    return { contours, unitMM, insunits };
  }

  root.parseDXF = parseDXF;
  if (typeof module !== 'undefined' && module.exports) module.exports = parseDXF;
})(typeof self !== 'undefined' ? self : globalThis);
