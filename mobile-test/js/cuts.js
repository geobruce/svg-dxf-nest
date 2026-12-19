/* Cut lines for the whole layout: glue between the app and CutLines (js/cutlines.js).
 *   Cuts.compute(layout, lookup, o) -> {sheets: [{rem, skel}], ms}
 *       o = {mode: 'off'|'straight'|'stepped', gap, grid, maxPiece, skelGap, axis: 'x'|'y', thin, thinTarget}
 *       (thin: also cut the waste across its narrowest necks so it falls apart into pieces of about thinTarget mm)
 *   Cuts.overlays(cuts) -> [{sheetIndex, kind, polylines, rings}] for Exporter / Report
 *   Cuts.largestRemnant(cuts) -> {sheetIndex, outer, holes, area} | null
 * Everything is in mm, in each sheet's own coordinates. Keepouts stay uncut in the skeleton. */
(function (root) {
  'use strict';
  const MIN_REMNANT_AREA = 2500; // mm2: smaller leftovers are not worth a cut (about 50 x 50 mm)

  function compute(layout, lookup, o) {
    const t0 = Date.now();
    const CL = root.CutLines;
    const out = { sheets: [], ms: 0 };
    if (!CL || !layout) return out;
    const wantRem = o.mode === 'straight' || o.mode === 'stepped';
    const wantSkel = o.grid > 0 || o.maxPiece > 0 || !!o.thin;
    for (const s of layout.sheets) {
      const entry = { rem: null, skel: [] };
      out.sheets.push(entry);
      if (!wantRem && !wantSkel) continue;
      const sheet = lookup.sheet(s.si);
      let parts;
      try { parts = CL.placedGeometry(s, lookup); } catch (e) { console.error(e); continue; }
      if (!parts.length) continue;
      // keepouts (clamps, screws) are never cut: both the remnant line and the skeleton go around them
      const kos = (sheet.keepouts || []).filter((r) => r && r.length >= 3).map((r) => ({ rings: [r] }));
      const blockers = parts.concat(kos);
      if (wantRem) {
        // the remnant line steps past only the keepouts it would cut through; keepouts lying wholly
        // in the offcut (e.g. fixtures in its far corners) stay there and don't shrink it
        try {
          const ro = { axis: o.axis, dir: 1, mode: o.mode, gap: o.gap, minArea: MIN_REMNANT_AREA };
          const avoid = [];
          let rem = CL.remnant(sheet.rings, parts, ro) || null;
          for (let pass = 0; rem && pass < 6; pass++) {
            const hit = kos.filter((k) => !avoid.includes(k) && cutTouches(rem.cutSegments || [rem.cut], k.rings[0], o.gap));
            if (!hit.length) break;
            avoid.push(...hit);
            rem = CL.remnant(sheet.rings, parts.concat(avoid), ro) || null;
          }
          entry.rem = rem;
        } catch (e) { console.error(e); }
      }
      if (wantSkel) {
        try {
          entry.skel = CL.skeleton(sheet.rings, blockers, { grid: o.grid || 0, maxPiece: o.maxPiece || 0, gap: o.skelGap, exclude: entry.rem ? entry.rem.remnant : null,
            thin: !!o.thin, thinTarget: o.thinTarget > 0 ? o.thinTarget : 150 }) || [];
        } catch (e) { console.error(e); }
      }
    }
    out.ms = Date.now() - t0;
    return out;
  }

  // does any cut polyline come within gap of ring (or cross it)?
  function segDist(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
  }
  function segsCross(a, b, c, d) {
    const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  }
  function cutTouches(lines, ring, gap) {
    const g = Math.max(0, gap || 0) - 1e-6;
    for (const ln of lines) {
      if (!ln || ln.length < 2) continue;
      if (root.Geo.pointInPolygon(ln[0], ring)) return true;
      for (let i = 0; i + 1 < ln.length; i++) {
        const a = ln[i], b = ln[i + 1];
        for (let j = 0; j < ring.length; j++) {
          const c = ring[j], d = ring[(j + 1) % ring.length];
          if (segsCross(a, b, c, d) || segDist(c, a, b) < g || segDist(a, c, d) < g || segDist(b, c, d) < g) return true;
        }
      }
    }
    return false;
  }

  function overlays(cuts) {
    const out = [];
    if (!cuts) return out;
    cuts.sheets.forEach((e, i) => {
      if (e.rem) out.push({ sheetIndex: i, kind: 'remnant', rings: e.rem.remnant, polylines: e.rem.cutSegments });
      if (e.skel && e.skel.length) out.push({ sheetIndex: i, kind: 'skeleton', polylines: e.skel });
    });
    return out;
  }

  function ringArea(r) { return Math.abs(root.Geo.area(r)); }

  // remnant of the last sheet that has one; if it has several pieces, the largest (holes subtracted)
  function largestRemnant(cuts) {
    if (!cuts) return null;
    for (let i = cuts.sheets.length - 1; i >= 0; i--) {
      const rem = cuts.sheets[i].rem;
      if (!rem || !rem.remnant.length) continue;
      const rings = rem.remnant.filter((r) => r.length >= 3);
      const depth = rings.map((r, a) => rings.reduce((n, q, b) => n + (a !== b && ringArea(q) > ringArea(r) && root.Geo.pointInPolygon(r[0], q) ? 1 : 0), 0));
      const outers = [];
      rings.forEach((r, a) => { if (depth[a] % 2 === 0) outers.push({ outer: r, holes: [], area: ringArea(r) }); });
      rings.forEach((r, a) => {
        if (depth[a] % 2 === 0) return;
        let host = null;
        for (const o of outers) if (o.area > ringArea(r) && root.Geo.pointInPolygon(r[0], o.outer) && (!host || o.area < host.area)) host = o;
        if (host) host.holes.push(r);
      });
      for (const o of outers) o.area -= o.holes.reduce((s, h) => s + ringArea(h), 0);
      outers.sort((a, b) => b.area - a.area);
      if (outers.length) return { sheetIndex: i, outer: outers[0].outer, holes: outers[0].holes, area: outers[0].area };
    }
    return null;
  }

  root.Cuts = { compute, overlays, largestRemnant, MIN_REMNANT_AREA };
})(typeof self !== 'undefined' ? self : globalThis);
