/* Nesting placement engine (runs inside web workers, also loadable in Node for tests).
 *
 * Approach (in the spirit of SVGnest / Deepnest, MIT, by Jack Qiao):
 *  - parts are inflated by half the part spacing, sheets deflated by (edge margin - spacing/2)
 *  - no-fit polygons (NFP) are computed as Minkowski regions with Clipper and cached
 *    (convex/convex pairs use a fast convex-hull shortcut)
 *  - every part is put on the vertex of the feasible region (inner-fit polygon minus the union
 *    of NFPs of already placed parts) that minimises a "gravity" or "bounding box" score
 *  - the order and rotations of parts come from a genetic algorithm that runs on the UI thread
 *
 * Holes of placed parts are real holes in their NFP, so small parts can be nested inside the
 * cut-outs of bigger parts ("part in part").
 */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);
  const Mink = root.Minkowski || (typeof require !== 'undefined' ? require('./minkowski.js') : null);
  const Polyo = root.Polyomino || (typeof require !== 'undefined' ? require('./polyomino.js') : null); // exact cover on a grid (patterns)
  const RingP = root.RingPattern || (typeof require !== 'undefined' ? require('./ring-pattern.js') : null); // pinwheel on a symmetric sheet (patterns)
  const GAh = root.GA || (typeof require !== 'undefined' ? require('./ga.js') : null); // orientation lists, hulls
  const Prof = root.Profiler || (typeof require !== 'undefined' ? (() => { try { return require('./profiler.js'); } catch (e) { return null; } })() : null); // debug mode (data.debug): the timing of the functions

  const Off = root.Offcut || require('./offcut.js'); // largest empty rectangle (fitness proxy) and the exact offcut measure
  const largestEmpty = Off.largestEmpty;
  let profiledModule = false; // debug mode: the module level helpers are wrapped once
  const SCALE = 1000;   // 1 unit = 1 micron
  const EPS = 4;        // tolerance (microns) so exact fits survive integer rounding

  function toPath(pts) { return pts.map((p) => ({ X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) })); }
  function pathArea(p) { return CL.Clipper.Area(p); }
  function translatePath(p, dx, dy) { const o = new Array(p.length); for (let i = 0; i < p.length; i++) o[i] = { X: p[i].X + dx, Y: p[i].Y + dy }; return o; }
  /* Stored no-fit polygons are packed: one Int32Array [paths, points of path 1, x, y, x, y, ..., points of path 2, ...] takes about 8
   * bytes a point, a list of {X, Y} objects 85. Coordinates past 32 bits (over 2 km) or not whole keep the objects. */
  function packPaths(paths, size) {
    let n = 1;
    for (const p of paths) n += 1 + 2 * p.length;
    const data = new Int32Array(n);
    let i = 0;
    data[i++] = paths.length;
    for (const p of paths) {
      data[i++] = p.length;
      for (const q of p) {
        if ((q.X | 0) !== q.X || (q.Y | 0) !== q.Y) return { paths, bb: paths.bb, size };
        data[i++] = q.X; data[i++] = q.Y;
      }
    }
    return { data, bb: paths.bb, size };
  }
  // the paths of a packed entry, moved by dx, dy (added to out when given)
  function unpackPaths(e, dx, dy, out) {
    const res = out || [];
    if (e.paths) { for (const p of e.paths) res.push(translatePath(p, dx, dy)); } else {
      const d = e.data;
      for (let i = 1, k = d[0]; k > 0; k--) {
        const n = d[i++], p = new Array(n);
        for (let j = 0; j < n; j++, i += 2) p[j] = { X: d[i] + dx, Y: d[i + 1] + dy };
        res.push(p);
      }
    }
    if (!out) res.bb = e.bb;
    return res;
  }
  function pathsBBox(paths) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of paths) for (const q of p) {
      if (q.X < minX) minX = q.X; if (q.Y < minY) minY = q.Y;
      if (q.X > maxX) maxX = q.X; if (q.Y > maxY) maxY = q.Y;
    }
    return { minX, minY, maxX, maxY };
  }
  function orient(paths) { // first path = outer positive, rest holes negative (expects outer first)
    return paths.map((p, i) => {
      const pos = CL.Clipper.Orientation(p);
      return (i === 0) === pos ? p : p.slice().reverse();
    });
  }
  function clip(subj, clipPaths, type, fill) {
    const c = new CL.Clipper();
    c.AddPaths(subj, CL.PolyType.ptSubject, true);
    if (clipPaths && clipPaths.length) c.AddPaths(clipPaths, CL.PolyType.ptClip, true);
    const out = new CL.Paths();
    const f = fill === undefined ? CL.PolyFillType.pftNonZero : fill;
    c.Execute(type, out, f, f);
    return out;
  }
  /* Clipper2 (fast: SearchLab.clipper, the same arguments as clip) where it pays, for data.labClip. Under about 64 points handing the outlines over
   * costs more than it saves (half as fast at 10 points, equal at 32 to 64, three times as fast from 700): clipper.js. The free space also gets its
   * points as clipper.js gives them: none in the middle of a straight edge, a fixed first one. The first of equally good places is taken, and
   * with the points as Clipper2 lists them the tries came out worse. */
  function quickClip(fast) {
    const tidy = (r) => {
      const n = r.length, out = [];
      let s = 0;
      for (let i = 1; i < n; i++) if (r[i].X < r[s].X || (r[i].X === r[s].X && r[i].Y < r[s].Y)) s = i; // (a corner)
      let last = 0;
      out.push(r[s]);
      for (let i = 1; i < n; i++) { // left out: a point whose neighbours that stay see it, and all left out since the last one, within 0.6 micron of a straight line
        const a = r[(s + last) % n], b = r[(s + i + 1) % n], dx = b.X - a.X, dy = b.Y - a.Y, lim = 0.6 * Math.hypot(dx, dy);
        let line = lim > 0 && i - last < 16;
        for (let k = last + 1; line && k <= i; k++) { const p = r[(s + k) % n], ux = p.X - a.X, uy = p.Y - a.Y; if (Math.abs(ux * dy - uy * dx) > lim || ux * dx + uy * dy < 0) line = false; }
        if (!line) { out.push(r[(s + i) % n]); last = i; }
      }
      return out;
    };
    return (a, b, op, fill) => {
      let n = 0;
      for (const p of a) n += p.length;
      if (n < 64 && b) for (const p of b) n += p.length;
      if (n < 64) return clip(a, b, op, fill);
      const out = fast(a, b, op, fill);
      return op === CL.ClipType.ctDifference ? out.map(tidy).filter((r) => r.length > 2) : out;
    };
  }
  /* Is it worth it for these parts? Not with under 12 points a part on average (no faster), and not when nearly all edges are straight up or
   * across (finger joints fit to the micron, there the tries of Clipper2 were not as good). */
  function quickPays(types, counts) {
    let n = 0, pts = 0, len = 0, square = 0;
    types.forEach((t, i) => {
      const c = counts ? counts[i] || 0 : 1;
      n += c;
      for (const r of t.rings) { pts += c * r.length; r.forEach((p, k) => { const q = r[(k + 1) % r.length], dx = Math.abs(p[0] - q[0]), dy = Math.abs(p[1] - q[1]), l = c * Math.hypot(dx, dy); len += l; if (dx < 1e-6 || dy < 1e-6) square += l; }); }
    });
    return pts >= 12 * n && square < 0.95 * len;
  }
  function offsetPaths(paths, delta) {
    if (!delta) return paths;
    const co = new CL.ClipperOffset(2, 0.25 * SCALE / 10);
    co.AddPaths(paths, CL.JoinType.jtMiter, CL.EndType.etClosedPolygon);
    const out = new CL.PolyTree();
    co.Execute(out, delta);
    return CL.Clipper.PolyTreeToPaths(out);
  }
  // grow by delta with round joins; arc vertices sit on the circle and the chords dip inside it by
  // up to the arc tolerance, so grow that much more to never undercut the spacing
  function roundGrow(paths, delta, arcTol) { // arcTol in microns
    const co = new CL.ClipperOffset(2, arcTol);
    co.AddPaths(paths, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
    const out = new CL.PolyTree();
    co.Execute(out, delta + arcTol);
    return CL.Clipper.PolyTreeToPaths(out);
  }
  /* Grows solid paths by delta (microns): straight sides exactly (1 micron for the rounding), a round corner as the polygon
   * AROUND its arc, at most `tip` microns outside it at its points. The result always contains the true offset. roundGrow
   * puts the polygon inside the arc and moves everything out, straight sides too: two parts then stay 2 x arcTol too far apart. */
  function tightGrow(paths, delta, tip) {
    const r = delta + 1, most = 2 * Math.acos(r / (r + tip)), raw = [];
    for (const path of paths) {
      const p = path.filter((q, i) => { const o = path[(i + path.length - 1) % path.length]; return q.X !== o.X || q.Y !== o.Y; });
      const n = p.length, out = [];
      if (n < 3) continue;
      const dir = p.map((a, i) => { const b = p[(i + 1) % n], l = Math.hypot(b.X - a.X, b.Y - a.Y); return [(b.X - a.X) / l, (b.Y - a.Y) / l]; });
      const add = (x, y) => out.push({ X: Math.round(x), Y: Math.round(y) });
      for (let i = 0; i < n; i++) {
        const u = dir[(i + n - 1) % n], v = dir[i], q = p[i];
        const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
        if (turn >= 0) { // convex: the corners of the polygon around the arc; the first and last lie on the moved sides
          const m = Math.max(1, Math.ceil(turn / most - 1e-9)), a0 = Math.atan2(-u[0], u[1]), R = r / Math.cos(turn / m / 2);
          for (let k = 0; k < m; k++) { const a = a0 + turn * (k + 0.5) / m; add(q.X + R * Math.cos(a), q.Y + R * Math.sin(a)); }
        } else { add(q.X + r * u[1], q.Y - r * u[0]); add(q.X, q.Y); add(q.X + r * v[1], q.Y - r * v[0]); }
      }
      raw.push(out);
    }
    const c = new CL.Clipper(), tree = new CL.PolyTree();
    c.AddPaths(raw, CL.PolyType.ptSubject, true);
    c.Execute(CL.ClipType.ctUnion, tree, CL.PolyFillType.pftPositive, CL.PolyFillType.pftPositive);
    return CL.Clipper.PolyTreeToPaths(tree);
  }
  // drop numerical needles (mean thickness under ~1 micron) that Clipper leaves after differences
  function thick(p) {
    if (p.length < 3) return false;
    let per = 0;
    for (let i = 0, n = p.length, j = n - 1; i < n; j = i++) per += Math.hypot(p[i].X - p[j].X, p[i].Y - p[j].Y);
    return per > 0 && (2 * Math.abs(pathArea(p))) / per >= 1;
  }
  function solidArea(paths) { let a = 0; for (const p of paths) a += pathArea(p); return a; }

  // Group a set of oriented Paths into "outer with holes" polygons
  function polyTreeOf(paths) {
    const c = new CL.Clipper();
    c.AddPaths(paths, CL.PolyType.ptSubject, true);
    const tree = new CL.PolyTree();
    c.Execute(CL.ClipType.ctUnion, tree, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
    const out = [];
    const walk = (node) => {
      for (const ch of node.Childs()) {
        if (!ch.IsHole()) {
          const rings = [ch.Contour()];
          for (const h of ch.Childs()) { rings.push(h.Contour()); walk(h); }
          out.push(orient(rings));
        }
      }
    };
    walk(tree);
    return out;
  }

  function create(data) {
    const cfg = Object.assign({ spacing: 0, margin: 0, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', patterns: true }, data.cfg || {});
    const types = data.types.slice(); // [{rings:[[ [x,y] ]], area}] (+ set types, see "Sets")
    const sheets = data.sheets;   // [{rings, area}]
    const prepCache = new Map();
    // Each worker owns its own geometry. Bound both ordinary and arbitrary
    // rotations by vertex count, including a fixed allowance for small entries.
    function geometryCache(limit) {
      const entries = new Map();
      let weight = 0;
      const cost = paths => paths.reduce((sum, path) => sum + path.length + 4, 16);
      const raw = key => {
        const value = entries.get(key);
        if (value) { entries.delete(key); entries.set(key, value); }
        return value;
      };
      return {
        raw, // the packed entry {data, bb, size}, or {paths, bb, size} where the numbers do not fit; undefined when unknown
        get(key) { const value = raw(key); return value && unpackPaths(value, 0, 0); },
        set(key, paths) {
          const size = cost(paths);
          if (size > limit || entries.has(key)) return;
          if (weight + size > limit) {
            // Evict in batches to avoid repeatedly scanning Map tombstones.
            for (const [old, value] of entries) {
              entries.delete(old);
              weight -= value.size;
              if (weight + size <= limit * 0.8) break;
            }
            stats.nfpEvict = (stats.nfpEvict || 0) + 1;
          }
          entries.set(key, packPaths(paths, size));
          weight += size;
        }
      };
    }
    const nfpCache = geometryCache(cfg.nfpCacheVertices || 1500000); // vertices; 350000 cost about 3 s to nine sheets on the staircase (evictions)
    const sheetPrepCache = new Map();
    const stats = { nfp: 0, nfpHits: 0 };
    const angles = [];
    const nRot = Math.max(1, cfg.rotations | 0);
    for (let i = 0; i < nRot; i++) angles.push((360 / nRot) * i);

    /* Orientations. Every type has a list of {angle, flip} (its own rotation count, then the
     * mirrored copies when flip is allowed, then with cfg.edgeAlign the angles that turn its long
     * convex-hull edges parallel to a rotation step: GA.orientationList); a placement's r is an
     * index into that list, or -1 for an angle found by edge matching (cfg.edgeMatch), which is
     * not in the list: placement.angle / flip are the truth. A sheet with a grain may allow only
     * part of the list (allowedOn). A GA gene g picks list[g % n], or, when the sheet forbids that
     * one, allowed[g % allowed.length]. */
    const typeRot = [], canonSteps = [], oris = [], nOri = []; // typeRot: rotation count (1 = no turning); canonSteps: steps per full turn
    for (let t = 0; t < types.length; t++) {
      const o = types[t].orient || {};
      const n = o.rotations ? Math.max(1, o.rotations | 0) : nRot;
      const list = GAh.orientationList(types[t].rings, o, nRot, !!cfg.edgeAlign, GAh.symmetryOpts(cfg)).map((x) => ({ angle: x.angle, flip: x.flip, edge: !!x.edge, extra: !!(x.sym || x.fill) }));
      // data.extraAngles {type: [deg]} (js/sheet-fill.js, cfg.bigAngles): more angles for parts that may turn freely, as
      // "extra" entries: used through the genes only
      if (data.extraAngles && data.extraAngles[t] && nRot >= 4 && GAh.freeTurn(types[t].orient)) {
        const flips = o.flip ? [false, true] : [false];
        for (const angle of data.extraAngles[t]) for (const flip of flips) list.push({ angle, flip, edge: false, extra: true });
      }
      typeRot.push(n); canonSteps.push(GAh.rotationSteps(types[t].rings, o, nRot, GAh.symmetryOpts(cfg))); oris.push(list); nOri.push(list.length);
    }
    const mod180 = (a) => ((a % 180) + 180) % 180;
    const grainOf = (v) => (v === null || v === undefined || v === '' || !isFinite(+v) ? null : +v);
    const allowedCache = [];
    function allowedOn(t, si) {
      let per = allowedCache[si];
      if (!per) per = allowedCache[si] = [];
      let L = per[t];
      if (L) return L;
      const list = oris[t];
      const gp = grainOf(types[t].orient && types[t].orient.grain), gs = grainOf(sheets[si].grain);
      L = [];
      for (let o = 0; o < list.length; o++) {
        if (gp !== null && gs !== null) {
          // part grain after mirror (x -> -x turns direction g into -g) and rotation
          const d = mod180(list[o].angle + (list[o].flip ? -gp : +gp) - gs);
          if (Math.min(d, 180 - d) > 0.5) continue;
        }
        L.push(o);
      }
      L.full = L.length === list.length;
      per[t] = L;
      return L;
    }
    // orientation index used on sheet si for gene g (-1: the type can't go on that sheet)
    function pickOri(t, si, g) {
      const L = allowedOn(t, si);
      if (!L.length) return -1;
      g = Math.max(0, g | 0); // (r = -1: an edge-matched placement re-placed by compact)
      const o = g % nOri[t];
      if (L.full || L.indexOf(o) >= 0) return o;
      return L[g % L.length];
    }
    // grain rule for any angle (as allowedOn)
    function grainOk(t, si, angle, flip) {
      const gp = grainOf(types[t].orient && types[t].orient.grain), gs = grainOf(sheets[si].grain);
      if (gp === null || gs === null) return true;
      const d = mod180(angle + (flip ? -gp : +gp) - gs);
      return Math.min(d, 180 - d) <= 0.5;
    }

    /* Simplify oriented integer rings (outer positive, holes negative) to within the curve
     * tolerance, never moving material inward (grow = true: parts) or never outward (grow = false:
     * sheets). The result always contains (or is contained in) the exact shape, so no blanket
     * tolerance has to be added to the spacing. */
    function simplifyMaterial(paths, grow) {
      const tol = cfg.tolerance * SCALE;
      if (!(tol > 0)) return paths;
      const out = [];
      for (const ring of paths) {
        const isHole = !CL.Clipper.Orientation(ring);
        const Q = isHole ? ring.slice().reverse() : ring; // positive region (material or void)
        const S = simplifyOneSided(Q, tol, grow !== isHole);
        out.push(isHole ? S.reverse() : S);
      }
      return out;
    }

    // Q positive ring; out = true: result contains Q, else result inside Q. Both within ~tol.
    function simplifyOneSided(Q, tol, outward) {
      const n = Q.length;
      if (n < 5) return Q.slice();
      // Douglas-Peucker on the closed ring (split at vertex 0 and the farthest vertex)
      let far = 0, fd = -1;
      for (let i = 1; i < n; i++) { const d = (Q[i].X - Q[0].X) ** 2 + (Q[i].Y - Q[0].Y) ** 2; if (d > fd) { fd = d; far = i; } }
      const keep = new Uint8Array(n);
      keep[0] = keep[far] = 1;
      // split while the points spread over more than tol across the chord: after the edge is
      // shifted to cover the outermost point, the innermost one is that spread away
      const stack = [[0, far], [far, n]];
      while (stack.length) {
        const [s, e] = stack.pop();
        const a = Q[s], b = Q[e % n];
        const dx = b.X - a.X, dy = b.Y - a.Y, len = Math.hypot(dx, dy);
        let idx = -1, lo = 0, hi = 0, dm = -1;
        for (let i = s + 1; i < e; i++) {
          const p = Q[i];
          let d;
          if (len) d = ((p.X - a.X) * dy - (p.Y - a.Y) * dx) / len; // signed, right side positive
          else d = Math.hypot(p.X - a.X, p.Y - a.Y);
          if (d < lo) lo = d; if (d > hi) hi = d;
          const ad = Math.abs(d);
          if (ad > dm) { dm = ad; idx = i; }
        }
        // also split chords that leave their points behind (projection outside the chord)
        if (idx >= 0 && (hi - lo > tol || !len)) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
      }
      const K = []; for (let i = 0; i < n; i++) if (keep[i]) K.push(i);
      if (K.length === n || K.length < 3) return Q.slice();
      // shift every kept edge sideways just far enough to cover the vertices it replaced
      const m = K.length, sgn = outward ? 1 : -1;
      const lines = [];
      for (let k = 0; k < m; k++) {
        const i0 = K[k], i1 = K[(k + 1) % m], a = Q[i0], b = Q[i1];
        const dx = b.X - a.X, dy = b.Y - a.Y, len = Math.hypot(dx, dy) || 1;
        const nx = (sgn * dy) / len, ny = (-sgn * dx) / len; // right of a CCW edge = outside
        let d = 0;
        for (let i = i0 + 1; i !== (i1 === 0 ? n : i1); i++) { const p = Q[i % n]; d = Math.max(d, (p.X - a.X) * nx + (p.Y - a.Y) * ny); }
        if (d > 0) d += 2; // 2 microns so rounding never leaves an original vertex poking through
        lines.push({ a, dx, dy, nx, ny, d });
      }
      // new vertex on the corner bisector, at least as far out as both shifted edges
      // (then every new edge lies beyond its shifted line, so it covers what it replaced)
      const res = [];
      for (let k = 0; k < m; k++) {
        const L0 = lines[(k + m - 1) % m], L1 = lines[k], v = L1.a;
        const d = Math.max(L0.d, L1.d);
        if (!d) { res.push(v); continue; }
        let bx = L0.nx + L1.nx, by = L0.ny + L1.ny;
        const bl = Math.hypot(bx, by);
        const cosh = bl / 2; // cos of half the turn between the edge normals
        if (cosh > 0.35) {
          bx /= bl; by /= bl;
          const h = d / cosh;
          let x = v.X + bx * h, y = v.Y + by * h;
          // the exact crossing of the two shifted edges is tighter when it is not far away
          const den = L0.dx * L1.dy - L0.dy * L1.dx;
          if (den) {
            const p0x = v.X + L0.nx * L0.d, p0y = v.Y + L0.ny * L0.d, p1x = v.X + L1.nx * L1.d, p1y = v.Y + L1.ny * L1.d;
            const t = ((p1x - p0x) * L1.dy - (p1y - p0y) * L1.dx) / den;
            const ix = p0x + t * L0.dx, iy = p0y + t * L0.dy;
            if (Math.hypot(ix - v.X, iy - v.Y) < h) { x = ix; y = iy; }
          }
          res.push({ X: Math.round(x), Y: Math.round(y) });
        } else { // sharp corner: step between the two shifted edges
          res.push({ X: Math.round(v.X + L0.nx * d), Y: Math.round(v.Y + L0.ny * d) });
          res.push({ X: Math.round(v.X + L1.nx * d), Y: Math.round(v.Y + L1.ny * d) });
        }
      }
      // safety net: exact containment whatever the rounding / corner cases did
      const c = new CL.Clipper();
      c.AddPath(res, CL.PolyType.ptSubject, true);
      c.AddPath(Q, CL.PolyType.ptClip, true);
      const o = new CL.Paths();
      c.Execute(outward ? CL.ClipType.ctUnion : CL.ClipType.ctIntersection, o, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      let best = null;
      for (const p of o) if (CL.Clipper.Orientation(p) && (!best || pathArea(p) > pathArea(best))) best = p;
      if (!best) return Q.slice();
      const cl = CL.Clipper.CleanPolygon(best, 1.5);
      return cl.length >= 3 ? cl : best;
    }

    // Prepared (offset + mirrored + rotated) part polygon in integer coords, for orientation o of
    // the type's list
    const prepByIdx = types.map(() => []);
    function prep(t, o) {
      let p = prepByIdx[t][o];
      if (p) return p;
      if (!oris[t][o]) return prep(t, ((o | 0) % nOri[t] + nOri[t]) % nOri[t]);
      const ori = oris[t][o];
      p = prepAt(t, ori.angle, ori.flip);
      if (p.dyn) { p.dyn = false; dynPreps--; }
      p.r = o;
      prepByIdx[t][o] = p;
      return p;
    }
    // prepared shape of a placement {t, r, angle, flip} (r = -1 or stale: angle / flip decide)
    function prepOf(p) {
      const o = oris[p.t][p.r];
      if (o && (p.angle === undefined || (o.flip === !!p.flip && Math.abs(canonAngle(p.t, o.angle) - canonAngle(p.t, p.angle)) < 1e-6))) return prep(p.t, p.r);
      return prepAt(p.t, p.angle || 0, !!p.flip);
    }
    /* Shapes at angles outside the orientation lists (edge matching, rotation-relative NFPs) are
     * kept in a bounded cache: past PREP_CAP the least recently used half is dropped. Their NFPs
     * share the bounded geometry cache with ordinary rotations. */
    const PREP_CAP = 600;
    let dynPreps = 0, useClock = 0;
    function evictPreps() {
      const dyn = [];
      for (const [k, p] of prepCache) if (p.dyn) dyn.push([k, p]);
      dyn.sort((a, b) => a[1].use - b[1].use);
      for (let i = 0; i < dyn.length / 2; i++) { prepCache.delete(dyn[i][0]); dynPreps--; }
      stats.prepEvict = (stats.prepEvict || 0) + 1;
    }
    // any angle (the rotation-relative NFP cache needs differences of angles); angles that are
    // multiples of the type's step use exactly the value of the list so the rounding matches
    let prepUid = 0;
    function canonAngle(t, a) {
      const n = canonSteps[t], step = 360 / n;
      a = ((a % 360) + 360) % 360;
      const k = Math.round(a / step);
      if (Math.abs(a - k * step) < 1e-7) return (360 / n) * (k % n);
      a = Math.round(a * 1e9) / 1e9;
      return a >= 360 ? 0 : a;
    }
    function outlineBounds(ring, c, s, flip) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of ring) {
        const px = flip ? -x : x;
        const X = (px * c - y * s) * SCALE, Y = (px * s + y * c) * SCALE;
        minX = Math.min(minX, X); maxX = Math.max(maxX, X);
        minY = Math.min(minY, Y); maxY = Math.max(maxY, Y);
      }
      return { minX, minY, maxX, maxY };
    }
    /* Outlines with very many corners (gears, saw blades, combs with fine teeth) make every step slow: the time goes with the
     * product of the corners of two parts, and a clock with ten gears had no first layout after a minute. When a grown outline has
     * more than HEAVY corners, its narrow notches (the gaps between teeth) are bridged from tip to tip, the mouth as narrow as gets the outline
     * light enough, at most NOTCH_MAX mm and a tenth of the part. Bridges lie outside the part, so the outline only grows: spacing stays safe. When that
     * does not halve the corners (large notches, wavy outlines), the outline stays as it is. */
    const HEAVY = cfg.heavyPoints > 0 ? cfg.heavyPoints : 300, NOTCH_MAX = 8;
    function bridgeNotches(Q) {
      const n = Q.length;
      if (n <= HEAVY || cfg.bridgeNotches === false) return Q;
      const bb = pathsBBox([Q]), size = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY), cap = Math.min(NOTCH_MAX * SCALE, size / 10);
      // start on the outermost corner: it is never inside a notch
      let s0 = 0;
      for (let i = 1; i < n; i++) if (Q[i].X > Q[s0].X || (Q[i].X === Q[s0].X && Q[i].Y > Q[s0].Y)) s0 = i;
      const P = Q.slice(s0).concat(Q.slice(0, s0)); P.push(P[0]);
      for (let w = 1 * SCALE; ; w = Math.min(cap, w * 1.5)) {
        const res = [P[0]];
        for (let i = 0; i < n;) {
          let to = i + 1, run = 0;
          const a = P[i];
          for (let j = i + 1; j <= n; j++) {
            run += Math.hypot(P[j].X - P[j - 1].X, P[j].Y - P[j - 1].Y);
            if (run > 12 * w) break;
            const dx = P[j].X - a.X, dy = P[j].Y - a.Y;
            if (j < i + 2 || dx * dx + dy * dy > w * w) continue;
            let ok = true;
            for (let k = i + 1; k < j && ok; k++) ok = dx * (P[k].Y - a.Y) - dy * (P[k].X - a.X) >= 0; // left of the bridge: inside
            if (ok) to = j;
          }
          i = to;
          if (i < n) res.push(P[i]);
        }
        if (res.length <= HEAVY / 2 || w >= cap) {
          if (res.length > n / 2) return Q;
          // a bridge may touch another tooth: the union, its largest outline
          const u = clip([res], null, CL.ClipType.ctUnion, CL.PolyFillType.pftNonZero).filter((r) => CL.Clipper.Orientation(r)).sort((x, y) => pathArea(y) - pathArea(x))[0];
          return u && u.length <= n / 2 && pathArea(u) >= pathArea(Q) ? u : Q;
        }
      }
    }

    function prepAt(t, angle, flip) {
      angle = canonAngle(t, angle);
      flip = !!flip;
      const key = t + '|' + angle + '|' + (flip ? 1 : 0);
      let p = prepCache.get(key);
      if (p) { p.use = ++useClock; return p; }
      const type = types[t];
      let base = type._base;
      if (!base) {
        const paths = simplifyMaterial(orient(type.rings.map(toPath)), true);
        let delta = (cfg.spacing / 2) * SCALE;
        // round joins: the true offset (a mitre sticks out up to 2x at sharp corners, so two
        // sharp corners facing each other would be kept much further apart than the spacing)
        // arcs as fine as half the curve tolerance (5..25 microns): finer only costs points
        const arcTol = Math.max(5, Math.min(25, (cfg.tolerance * SCALE) / 2));
        let off = delta ? (cfg.tightGrow ? tightGrow(paths, delta, arcTol) : roundGrow(paths, delta, arcTol)) : paths;
        let polys = polyTreeOf(off);
        // keep the biggest outer (offsetting never splits an outer, but be defensive)
        polys.sort((a, b) => pathArea(b[0]) - pathArea(a[0]));
        let rings = polys[0] || paths;
        // type.noFill (per part: "holes may be filled" off): its holes count as solid
        if (!cfg.partInPart || !cfg.trueShape || type.noFill) rings = [rings[0]];
        if (cfg.trueShape && rings[0].length > HEAVY) rings = [bridgeNotches(rings[0])].concat(rings.slice(1));
        base = type._base = rings;
      }
      const ang = angle * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang);
      let rings;
      if (flip) { // x -> -x, then rotate; mirroring reverses every ring, so reverse them back
        rings = base.map((ring) => {
          const n = ring.length, out = new Array(n);
          for (let i = 0; i < n; i++) { const q = ring[n - 1 - i]; out[i] = { X: Math.round(-q.X * c - q.Y * s), Y: Math.round(-q.X * s + q.Y * c) }; }
          return out;
        });
      } else rings = base.map((ring) => ring.map((q) => ({ X: Math.round(q.X * c - q.Y * s), Y: Math.round(q.X * s + q.Y * c) })));
      if (!cfg.trueShape) {
        const b = pathsBBox(rings);
        rings = [[{ X: b.minX, Y: b.minY }, { X: b.maxX, Y: b.minY }, { X: b.maxX, Y: b.maxY }, { X: b.minX, Y: b.maxY }]];
        rings = orient(rings);
      }
      const bb = pathsBBox(rings);
      p = { t, r: -1, angle, flip, uid: prepUid++, rings, bb, area: solidArea(rings), convex: rings.length === 1 && Geo.isConvex(rings[0].map((q) => [q.X, q.Y])), ifps: [], dyn: true, use: ++useClock };
      prepCache.set(key, p);
      if (++dynPreps > PREP_CAP) evictPreps();
      return p;
    }

    function prepSheet(si) {
      let s = sheetPrepCache.get(si);
      if (s) return s;
      const sh = sheets[si];
      const paths = simplifyMaterial(orient(sh.rings.map(toPath)), false);
      const delta = (cfg.spacing / 2 - cfg.margin) * SCALE;
      let off = delta ? offsetPaths(paths, delta) : paths;
      // keepouts (no-cut zones): every part keeps cfg.keepoutGap away from them (default: the larger
      // of part spacing and edge margin). Parts are already grown by spacing/2, so the keepout is
      // grown by the rest (round joins: the true distance), after an outward-only simplification.
      const kos = (sh.keepouts || []).filter((r) => r && r.length >= 3).map((r) => {
        const p = toPath(r);
        return CL.Clipper.Orientation(p) ? p : p.reverse();
      }).filter((p) => Math.abs(pathArea(p)) > 0);
      if (kos.length) {
        const kGap = cfg.keepoutGap != null && isFinite(cfg.keepoutGap) ? Math.max(0, +cfg.keepoutGap) : Math.max(cfg.spacing, cfg.margin);
        const grow = (kGap - cfg.spacing / 2) * SCALE;
        let ko = simplifyMaterial(kos, true);
        if (grow > 0) ko = roundGrow(ko, grow, 10);
        // (less than half the spacing: the zone as it is. Made smaller, its corners would come through the round edge of a grown part)
        if (ko.length) off = clip(off, ko, CL.ClipType.ctDifference);
      }
      const polys = polyTreeOf(off);
      const rings = [].concat(...polys);
      const bb = pathsBBox(rings.length ? rings : paths);
      const isRect = polys.length === 1 && polys[0].length === 1 && polys[0][0].length === 4 &&
        Math.abs(pathArea(polys[0][0]) - (bb.maxX - bb.minX) * (bb.maxY - bb.minY)) < 1;
      const rawBounds = isRect ? outlineBounds(sh.rings.flat(), 1, 0, false) : null;
      s = { zoned: kos.length > 0, polys, rings, bb, isRect, rawBounds, area: sh.area * SCALE * SCALE, w: (sh.bbW || 1) * SCALE, h: (sh.bbH || 1) * SCALE };
      sheetPrepCache.set(si, s);
      return s;
    }

    // Half-plane erosion: translations t with convex ring B + t inside convex ring R
    function erodeConvex(R, B) {
      const pos = CL.Clipper.Orientation(R);
      let poly = null;
      const bb = pathsBBox([R]);
      const pad = (bb.maxX - bb.minX + bb.maxY - bb.minY) * 4 + 1e6;
      poly = [[bb.minX - pad, bb.minY - pad], [bb.maxX + pad, bb.minY - pad], [bb.maxX + pad, bb.maxY + pad], [bb.minX - pad, bb.maxY + pad]];
      const n = R.length;
      for (let i = 0; i < n && poly.length; i++) {
        const p = pos ? R[i] : R[(n - i) % n], q = pos ? R[(i + 1) % n] : R[(2 * n - i - 1) % n];
        const ex = q.X - p.X, ey = q.Y - p.Y;
        let best = Infinity, bx = 0, by = 0;
        for (const b of B) { const c = ex * b.Y - ey * b.X; if (c < best) { best = c; bx = b.X; by = b.Y; } }
        const ox = p.X - bx, oy = p.Y - by; // line through o, direction e; keep left side
        const side = (v) => ex * (v[1] - oy) - ey * (v[0] - ox);
        const out = [];
        for (let k = 0; k < poly.length; k++) {
          const a = poly[k], c = poly[(k + 1) % poly.length];
          const sa = side(a), sc = side(c);
          if (sa >= 0) out.push(a);
          if ((sa >= 0) !== (sc >= 0)) { const t = sa / (sa - sc); out.push([a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t]); }
        }
        poly = out;
      }
      if (poly.length < 3) return [];
      const path = poly.map((v) => ({ X: Math.round(v[0]), Y: Math.round(v[1]) }));
      if (!CL.Clipper.Orientation(path)) path.reverse();
      return Math.abs(pathArea(path)) > 0 ? [path] : [[...path]];
    }

    // convex pieces of a ring (cached on the ring) and of its point reflection
    function piecesOf(ring) {
      if (ring._pcs === undefined) {
        const c = Mink.clean(ring);
        ring._pcs = c ? Mink.convexParts(c) : null;
      }
      return ring._pcs;
    }
    function negPiecesOf(ring) {
      if (ring._npcs === undefined) {
        const p = piecesOf(ring);
        ring._npcs = p ? p.map((k) => k.map((q) => ({ X: -q.X, Y: -q.Y }))) : null;
      }
      return ring._npcs;
    }
    const neg = (ring) => ring.map((q) => ({ X: -q.X, Y: -q.Y }));

    // translations t with ring B + t inside the region bounded by ring R (any shapes)
    function innerFit(R, B, Rconvex, Bconvex) {
      const rb = pathsBBox([R]), bb = pathsBBox([B]);
      if (rb.maxX - rb.minX < bb.maxX - bb.minX || rb.maxY - rb.minY < bb.maxY - bb.minY) return [];
      if (Rconvex && Bconvex) return erodeConvex(R, B);
      // fast path: t is blocked when B + t reaches outside R, i.e. t in (box \ R) (+) (-B);
      // the fit region is the bounding-box range of t minus that
      const Rc = Mink && Mink.clean(R);
      let blocked = null;
      if (Rc) {
        const pad = 1000;
        const box = [{ X: rb.minX - pad, Y: rb.minY - pad }, { X: rb.maxX + pad, Y: rb.minY - pad }, { X: rb.maxX + pad, Y: rb.maxY + pad }, { X: rb.minX - pad, Y: rb.maxY + pad }];
        const outside = [box, Rc.slice().reverse()];
        blocked = Mink.sumConv(outside, neg(B), cfg.wasmNearest !== false);
        if (!blocked) { const nb = negPiecesOf(B); blocked = nb ? Mink.sum(outside, null, nb) : null; }
      }
      if (blocked) {
        const x0 = rb.minX - bb.minX, x1 = rb.maxX - bb.maxX, y0 = rb.minY - bb.minY, y1 = rb.maxY - bb.maxY;
        const rect = [{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }];
        return clip([rect], blocked, CL.ClipType.ctDifference);
      }
      const band = new CL.Paths();
      const c = new CL.Clipper();
      c.AddPaths(CL.Clipper.Minkowski(B, R, false, true), CL.PolyType.ptSubject, true);
      c.Execute(CL.ClipType.ctUnion, band, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      const b0 = B[0];
      let Rp = R; if (!CL.Clipper.Orientation(Rp)) Rp = Rp.slice().reverse();
      return clip([translatePath(Rp, -b0.X, -b0.Y)], band, CL.ClipType.ctDifference);
    }

    function ringConvex(r) { if (r._cvx === undefined) r._cvx = Geo.isConvex(r.map((q) => [q.X, q.Y])); return r._cvx; }

    // A (+) (-B), splitting whichever ring needs fewer convex pieces; null when splitting fails
    // A rounded convolution can fold back almost exactly along an edge.
    // Insetting by EPS opens that slit into a false placement region (jakobs2).
    // Confirm an actual collision at the tip before rebuilding. Small edge
    // rounding and legitimate tight puzzle pockets can look similar.
    // The tip can be a few microns wide: points that close count as one.
    function foldedEdge(ring, Ao, Bo) {
      const near = (p, q) => Math.abs(p.X - q.X) <= EPS && Math.abs(p.Y - q.Y) <= EPS;
      const path = [];
      for (const p of ring) if (!path.length || !near(path[path.length - 1], p)) path.push(p);
      while (path.length > 1 && near(path[path.length - 1], path[0])) path.pop();
      if (path.length < 3) return false;
      for (let i = 0; i < path.length; i++) {
        const a = path[i], b = path[(i + 1) % path.length], c = path[(i + 2) % path.length];
        const x = a.X - b.X, y = a.Y - b.Y, u = c.X - b.X, v = c.Y - b.Y;
        if (x * u + y * v <= 0) continue;
        if (Math.min(x * x + y * y, u * u + v * v) <= EPS * EPS) continue;
        const cross = x * v - y * u;
        if (cross * cross > EPS * EPS * Math.max(x * x + y * y, u * u + v * v)) continue;
        const overlap = clip([Ao], [translatePath(Bo, b.X, b.Y)], CL.ClipType.ctIntersection);
        if (overlap.length && offsetPaths(overlap, -EPS).length) return true;
      }
      return false;
    }

    function fastNfp(Ao, Bo) {
      const A0 = Mink.clean(Ao);
      const conv = A0 && Mink.sumConv(A0, neg(Bo), cfg.wasmNearest !== false, data.labClip); // full convolution: fastest
      if (conv) {
        // A folded triangular hole is a rounding sliver. Drop only that
        // pocket, leaving the other puzzle pockets and outer boundary intact.
        const filtered = conv.filter(p => p.length !== 3 || CL.Clipper.Orientation(p) || !foldedEdge(p, Ao, Bo));
        if (!filtered.some(p => foldedEdge(p, Ao, Bo))) return filtered;
      }
      stats.convFallback = (stats.convFallback || 0) + 1;
      const pa = piecesOf(Ao), pb = piecesOf(Bo);
      if (!pa || !pb) return null;
      const A = Mink.clean(Ao), Bn = Mink.clean(neg(Bo));
      if (!A || !Bn) return null;
      // the sum in pieces can have such a slit as well (one part convex: it is the same convolution): then the other part is split
      const byB = () => Mink.sum(A, null, negPiecesOf(Bo)), byA = () => Mink.sum(Bn, null, pa), folded = (r) => r.some((p) => foldedEdge(p, Ao, Bo));
      const first = pb.length <= pa.length ? byB() : byA();
      if (!first || !folded(first)) return first;
      stats.slits = (stats.slits || 0) + 1;
      const other = pb.length <= pa.length ? byA() : byB();
      if (other && !folded(other)) return other;
      return offsetPaths(offsetPaths(other || first, EPS), -EPS); // (closed: at worst an exact fit less)
    }

    // A (+) (-B) of two outer outlines: the filled NFP
    function outlineNfp(Ao, Bo) {
      let res;
      if (ringConvex(Ao) && ringConvex(Bo)) {
        const pts = [];
        for (const a of Ao) for (const b of Bo) pts.push([a.X - b.X, a.Y - b.Y]);
        let hull = Geo.convexHull(pts).map((q) => ({ X: q[0], Y: q[1] }));
        if (!CL.Clipper.Orientation(hull)) hull.reverse();
        res = [hull];
      } else if (Mink && (res = fastNfp(Ao, Bo))) {
        // done: A (+) (-B) by convolution with convex pieces
      } else {
        const c = new CL.Clipper();
        c.AddPaths(CL.Clipper.Minkowski(Bo, Ao, false, true), CL.PolyType.ptSubject, true);
        const b0 = Bo[0], a0 = Ao[0];
        c.AddPath(translatePath(Ao, -b0.X, -b0.Y), CL.PolyType.ptSubject, true);
        c.AddPath(Bo.map((q) => ({ X: a0.X - q.X, Y: a0.Y - q.Y })), CL.PolyType.ptSubject, true);
        res = new CL.Paths();
        c.Execute(CL.ClipType.ctUnion, res, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      }
      return res;
    }

    // Region of translations of B (in A's frame) where B overlaps A:
    // filled outline NFP minus "B sits in a hole of A" minus "A sits in a hole of B"
    // the packed entry of nfp(A, B) when it is known (see packPaths), for a caller that only needs a moved copy
    function storedNfp(A, B) {
      const hit = nfpCache.raw(A.uid * 67108864 + B.uid);
      if (hit) stats.nfpHits++;
      return hit;
    }
    function nfp(A, B) {
      const key = A.uid * 67108864 + B.uid; // uids < 2^26 (2^52 keys)
      let res = nfpCache.get(key);
      if (res) {
        stats.nfpHits++;
        return res;
      }
      if (cfg.trueShape && A.angle !== 0) {
        // only the relative rotation matters: rotate the NFP of (A at 0°, B at angleB - angleA)
        // (mirror-then-rotate parts stay mirror-then-rotate parts when the whole scene turns).
        // canonAngle rounds the relative angle (to 1e-9 degrees, or exactly a list step) so float
        // noise of the subtraction never makes a new cache entry.
        const base = nfp(prepAt(A.t, 0, A.flip), prepAt(B.t, B.angle - A.angle, B.flip));
        const ang = A.angle * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang);
        res = base.map((p) => p.map((q) => ({ X: Math.round(q.X * c - q.Y * s), Y: Math.round(q.X * s + q.Y * c) })));
        res.bb = pathsBBox(res);
        stats.nfpRot = (stats.nfpRot || 0) + 1;
        nfpCache.set(key, res);
        return res;
      }
      if (cfg.trueShape && A.flip) {
        // mirror the whole scene: A becomes unmirrored, B (mirror, rotate by a) becomes
        // (no mirror / mirror, rotate by -a); mirror the NFP back and restore ring orientation
        const base = nfp(prepAt(A.t, 0, false), prepAt(B.t, -B.angle, !B.flip));
        res = base.map((p) => { const n = p.length, o = new Array(n); for (let i = 0; i < n; i++) { const q = p[n - 1 - i]; o[i] = { X: -q.X, Y: q.Y }; } return o; });
        res.bb = pathsBBox(res);
        stats.nfpMir = (stats.nfpMir || 0) + 1;
        nfpCache.set(key, res);
        return res;
      }
      const slot = data.labCache && cfg.trueShape && A.t < nT0 && B.t < nT0 &&
        data.labCache.entry(A, B, data.labLevel || 0);
      if (slot) {
        const hit = slot.read();
        if (hit) {
          hit.bb = pathsBBox(hit);
          nfpCache.set(key, hit);
          return hit;
        }
      }
      // data.geoStore: no-fit polygons shared by engines made one after the other (SheetFill.createBatch); types[t].gk names a shape
      const store = data.geoStore && types[A.t].gk && types[B.t].gk ? data.geoStore : null;
      const name = store && [cfg.tightGrow ? 1 : 0, cfg.tolerance, cfg.partInPart ? 1 : 0, types[A.t].gk, types[B.t].gk, B.angle, B.flip ? 1 : 0].join('|');
      if (store) {
        const hit = store.get(name);
        if (hit) { stats.nfpShared = (stats.nfpShared || 0) + 1; nfpCache.set(key, hit); return hit; }
      }
      stats.nfp++;
      const Ao = A.rings[0], Bo = B.rings[0];
      res = outlineNfp(Ao, Bo);
      const free = [];
      for (let i = 1; i < A.rings.length; i++) {
        for (const p of innerFit(A.rings[i], Bo, ringConvex(A.rings[i]), ringConvex(Bo))) free.push(p);
      }
      for (let i = 1; i < B.rings.length; i++) {
        for (const p of innerFit(B.rings[i], Ao, ringConvex(B.rings[i]), ringConvex(Ao))) free.push(p.map((q) => ({ X: -q.X, Y: -q.Y })));
      }
      if (free.length) res = clip(res, free.map((p) => (CL.Clipper.Orientation(p) ? p : p.slice().reverse())), CL.ClipType.ctDifference);
      // shrink a hair so exact (touching) fits are not lost to rounding
      res = offsetPaths(res, -EPS);
      res = res.filter((p) => p.length > 2);
      if (slot) slot.write(res);
      res.bb = pathsBBox(res);
      nfpCache.set(key, res);
      if (store) store.set(name, res);
      return res;
    }

    // Region of translations of B where B fits inside the sheet
    function ifp(si, B) {
      let res = B.ifps[si];
      if (res) return res;
      const S = prepSheet(si);
      if (!S.rings.length) res = [];
      else if (S.isRect) {
        let x0 = S.bb.minX - B.bb.minX - EPS, x1 = S.bb.maxX - B.bb.maxX + EPS;
        let y0 = S.bb.minY - B.bb.minY - EPS, y1 = S.bb.maxY - B.bb.maxY + EPS;
        // The paired search generates proposals only. Its verifier realigns
        // whole sheets using original outlines before exact adoption.
        if (!data.pairProposals) {
          if (!B.rawBounds) {
            const a = B.angle * Math.PI / 180;
            B.rawBounds = outlineBounds(types[B.t].rings[0], Math.cos(a), Math.sin(a), B.flip);
          }
          const raw = B.rawBounds, stock = S.rawBounds, m = cfg.margin * SCALE;
          const left = stock.minX + m - raw.minX, right = stock.maxX - m - raw.maxX;
          const bottom = stock.minY + m - raw.minY, top = stock.maxY - m - raw.maxY;
          // Rounded offset arcs can understate the actual extent at an oblique angle.
          // An exact-fit axis keeps its EPS-wide clipping region.
          if (Math.abs(right - left) > 1e-6) {
            x0 = Math.max(x0, Math.ceil(left)); x1 = Math.min(x1, Math.floor(right));
          }
          if (Math.abs(top - bottom) > 1e-6) {
            y0 = Math.max(y0, Math.ceil(bottom)); y1 = Math.min(y1, Math.floor(top));
          }
        }
        res = (x1 <= x0 || y1 <= y0) ? [] : [[{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }]];
      } else if (S.bb.maxX - S.bb.minX < B.bb.maxX - B.bb.minX || S.bb.maxY - S.bb.minY < B.bb.maxY - B.bb.minY) {
        res = [];
      } else if (!(res = ifpConv(S, B))) {
        const b0 = B.rings[0][0];
        const c = new CL.Clipper();
        for (const rs of S.rings) for (const rb of B.rings) c.AddPaths(CL.Clipper.Minkowski(rb, rs, false, true), CL.PolyType.ptSubject, true);
        for (const rs of S.rings) {
          if (!CL.Clipper.Orientation(rs)) { // sheet hole fully swallowed by B
            const h0 = rs[0];
            c.AddPaths(B.rings.map((r) => r.map((q) => ({ X: h0.X - q.X, Y: h0.Y - q.Y }))), CL.PolyType.ptSubject, true);
          }
        }
        const band = new CL.Paths();
        c.Execute(CL.ClipType.ctUnion, band, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
        const solid = S.rings.map((r) => translatePath(r, -b0.X, -b0.Y));
        res = clip(solid, band, CL.ClipType.ctDifference).filter(thick);
      }
      res.bb = pathsBBox(res);
      B.ifps[si] = res;
      return res;
    }

    /* Inner fit by convolution (as innerFit): t is blocked when B + t reaches outside the usable
     * region. Outside = (box minus every outer ring) plus the holes (sheet holes, keepouts) as
     * islands. Islands may sit inside a hole of B, so those translations are taken back out of
     * each island's blocked region. Returns null when the convolution degenerates. */
    function ifpConv(S, B) {
      if (!Mink) return null;
      // free space inside a no-cut zone (the hole of a locked part): every free piece by itself, or the zone around it would block it
      if (S.polys.length > 1 && S.polys.some((p) => p.length > 1)) {
        const all = [];
        for (const rings of S.polys) {
          const bb = pathsBBox(rings);
          if (bb.maxX - bb.minX < B.bb.maxX - B.bb.minX || bb.maxY - bb.minY < B.bb.maxY - B.bb.minY) continue;
          const one = ifpConv({ polys: [rings], rings, bb, zoned: S.zoned }, B);
          if (!one) return null;
          for (const q of one) all.push(q);
        }
        return all;
      }
      const Bo = B.rings[0], nB = neg(Bo);
      const sb = S.bb, pad = 1000;
      const box = [{ X: sb.minX - pad, Y: sb.minY - pad }, { X: sb.maxX + pad, Y: sb.minY - pad }, { X: sb.maxX + pad, Y: sb.maxY + pad }, { X: sb.minX - pad, Y: sb.maxY + pad }];
      const outside = [box], islands = [];
      for (const r of S.rings) {
        const c = Mink.clean(r); // positive copy
        if (!c) continue;
        if (CL.Clipper.Orientation(r)) outside.push(c.slice().reverse()); else islands.push(c);
      }
      let blocked = Mink.sumConv(outside, nB, cfg.wasmNearest !== false);
      if (!blocked) return null;
      blocked = blocked.slice();
      for (const h of islands) {
        let hb = Mink.sumConv(h, nB, cfg.wasmNearest !== false);
        if (!hb) return null;
        if (B.rings.length > 1) { // island inside a hole of B: free
          const free = [];
          for (let i = 1; i < B.rings.length; i++) {
            for (const p of innerFit(B.rings[i], h, ringConvex(B.rings[i]), ringConvex(h))) free.push(p.map((q) => ({ X: -q.X, Y: -q.Y })));
          }
          if (free.length) hb = clip(hb, free.map((p) => (CL.Clipper.Orientation(p) ? p : p.slice().reverse())), CL.ClipType.ctDifference);
        }
        for (const p of hb) blocked.push(p);
      }
      const x0 = sb.minX - B.bb.minX, x1 = sb.maxX - B.bb.maxX, y0 = sb.minY - B.bb.minY, y1 = sb.maxY - B.bb.maxY;
      if (x1 < x0 || y1 < y0) return [];
      const rect = [{ X: x0, Y: y0 }, { X: x1, Y: y0 }, { X: x1, Y: y1 }, { X: x0, Y: y1 }];
      const fit = clip([rect], blocked, CL.ClipType.ctDifference).filter(thick);
      // a convolution that folds back on itself can leave a hole in what is blocked: a "free" region right over a no-cut zone.
      // One spot of every region is tried; when the part is not inside the sheet there, the slower exact way is taken (see ifp)
      if (S.zoned) for (const r of fit) {
        if (!CL.Clipper.Orientation(r)) continue;
        const over = clip([translatePath(Bo, r[0].X, r[0].Y)], S.rings, CL.ClipType.ctDifference);
        if (over.length && offsetPaths(over, -50).length && !(B.rings.length > 1 && islands.length)) return null;
      }
      return fit;
    }

    function bbOverlap(a, b) { return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY; }

    function score(S, bb, B, x, y) {
      const minX = Math.min(bb.minX, B.bb.minX + x), minY = Math.min(bb.minY, B.bb.minY + y);
      const maxX = Math.max(bb.maxX, B.bb.maxX + x), maxY = Math.max(bb.maxY, B.bb.maxY + y);
      const w = maxX - minX, h = maxY - minY;
      const sw = S.bb.maxX - S.bb.minX || 1, sh = S.bb.maxY - S.bb.minY || 1;
      if (cfg.placement === 'box') return (w * h) / (sw * sh) + (x / sw) * 1e-3 + (y / sh) * 1e-4;
      // gravity: the length along the gravity axis is measured against the sheet's short side, the
      // width across it against the long side, whichever way the sheet lies. A mm of length then
      // always costs at least twice a mm of width, so the parts fill the width first; measured
      // against the sheet's own sides, gravity along the long side of a long sheet weighed both
      // about the same and built a narrow column down the sheet
      const sm = Math.min(sw, sh), sl = Math.max(sw, sh);
      if (cfg.placement === 'gravity-y') return (h * 2) / sm + w / sl + (y / sh) * 1e-3;
      return (w * 2) / sm + h / sl + (x / sw) * 1e-3 + (y / sh) * 1e-5;
    }

    /* Try to put part instance (type t, preferred rotation r) on sheet state ss.
     * Returns placement or null. */
    /* Snug fits: when the free space for a part has a small isolated island, the part is locked in
     * by its neighbours there (a puzzle tab in its socket, a part whose edge is an offset of
     * another's). Such spots beat any gravity score, and other rotations are searched for them. */
    const SNUG = 2 * SCALE; // island at most 2 mm across
    const SNUG_BONUS = 100;
    const SNUG_TYPES = 16; // distinct shapes checked per step for a snug spot
    // Large, varied jobs pay for many different no-fit polygons. Before
    // building them, try to prove that no translation fits on this sheet.
    // Small repetitive jobs already get cheap hits from the NFP cache.
    const screenCrowded = cfg.gridScreen === undefined
      ? cfg.trueShape && types.length >= 24 && types.some(t => t.rings[0].length >= 32)
      : !!cfg.gridScreen;

    // Each bit represents a full translation cell. Only discard a cell if
    // a point in the moving part must hit material throughout that cell.
    function scanSpans(ring, y) {
      const xs = [];
      for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
        const a = ring[k], b = ring[i];
        if ((a.Y > y) !== (b.Y > y)) xs.push(a.X + (b.X - a.X) * ((y - a.Y) / (b.Y - a.Y)));
      }
      return xs.sort((a, b) => a - b);
    }

    function markInterior(grid, p) {
      if (p.prep.rings.length !== 1) return;
      const { x0, y0, step, nx, ny, stride, bits } = grid;
      const ring = p.prep.rings[0], left = x0 - p.x, top = y0 - p.y;
      const pad = 4 * EPS, edge = new Uint8Array(nx);
      for (let row = 0; row < ny; row++) {
        const y = top + row * step;
        const xs = scanSpans(ring, y + step / 2);
        if (!xs.length) continue;
        // Exclude every cell crossed or touched by any boundary segment.
        edge.fill(0);
        for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
          let a = ring[k], b = ring[i];
          if (a.Y > b.Y) { const swap = a; a = b; b = swap; }
          if (a.Y > y + step + pad || b.Y < y - pad) continue;
          const dx = (b.X - a.X) / (b.Y - a.Y || 1);
          const u = a.Y >= y - pad ? a.X : a.X + dx * (y - pad - a.Y);
          const v = b.Y <= y + step + pad ? b.X : b.X - dx * (b.Y - y - step - pad);
          const lo = Math.max(0, Math.floor((Math.min(u, v) - left - pad) / step));
          const hi = Math.floor((Math.max(u, v) - left + pad) / step);
          if (hi >= lo) edge.fill(1, lo, hi + 1);
        }
        for (let i = 1; i < xs.length; i += 2) {
          const lo = Math.max(0, Math.ceil((xs[i - 1] - left) / step));
          const hi = Math.min(nx, Math.floor((xs[i] - left) / step));
          for (let x = lo; x < hi; x++) if (!edge[x]) bits[row * stride + (x >>> 5)] |= 1 << (x & 31);
        }
      }
    }

    function gridBlocked(ss, B, inner) {
      if (!ss.S.isRect || B.rings.length !== 1 || !ss.placed.length) return false;
      const box = ss.S.bb, b = B.bb;
      let grid = ss.grid;
      if (!grid || grid.placed !== ss.placed) {
        const step = Math.max(100, Math.ceil(Math.max(box.maxX - box.minX, box.maxY - box.minY) / 192));
        const nx = Math.ceil((box.maxX - box.minX + 2 * EPS) / step) + 1;
        const ny = Math.ceil((box.maxY - box.minY + 2 * EPS) / step) + 1;
        const stride = Math.ceil(nx / 32) + 1;
        grid = ss.grid = { placed: ss.placed, x0: box.minX - EPS, y0: box.minY - EPS, step, nx, ny, stride, bits: new Uint32Array(stride * ny), n: 0 };
      }
      while (grid.n < ss.placed.length) {
        markInterior(grid, ss.placed[grid.n++]);
      }
      const { step, bits, stride } = grid;
      const nx = Math.ceil((inner.bb.maxX - inner.bb.minX) / step);
      const ny = Math.ceil((inner.bb.maxY - inner.bb.minY) / step);
      // The rectangular inner-fit origin is (x0, y0) - B.bb.min.
      // Thus an integer grid point of B moves through one entire grid
      // cell as the translation varies over its step-sized interval.
      if (nx <= 0 || ny <= 0 || inner.bb.minX !== grid.x0 - b.minX || inner.bb.minY !== grid.y0 - b.minY) return false;
      let samples = B.gridSamples;
      if (!samples || samples.step !== step) {
        samples = B.gridSamples = { step, points: [] };
        for (let y = 1; b.minY + y * step < b.maxY; y++) {
          const xs = scanSpans(B.rings[0], b.minY + y * step);
          for (let i = 1; i < xs.length; i += 2) {
            const lo = Math.ceil((xs[i - 1] - b.minX) / step), hi = Math.floor((xs[i] - b.minX) / step);
            if (lo <= hi) samples.points.push([lo, y], [hi, y], [(lo + hi) >> 1, y]);
          }
        }
        // Alternate rows from opposite ends so both extremes can block
        // translations before scanning the middle of a tall part.
        const points = samples.points;
        for (let i = 3, j = points.length - 3; i < j; i += 6, j -= 6) {
          for (let k = 0; k < 3; k++) {
            const tmp = points[i + k];
            points[i + k] = points[j + k];
            points[j + k] = tmp;
          }
        }
      }
      if (!samples.points.length) return false;
      // Each word tests 32 horizontal translations. Even one surviving
      // bit sends the original geometry through the normal placement path.
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x += 32) {
        let open = 0xffffffff >>> Math.max(0, x + 32 - nx);
        for (const point of samples.points) {
          const col = x + point[0], shift = col & 31, pos = (y + point[1]) * stride + (col >>> 5);
          open &= ~(bits[pos] >>> shift);
          if (shift) open &= ~(bits[pos + 1] << (32 - shift));
          if (!open) break;
        }
        if (open) return false;
      }
      return true;
    }

    /* translations of B inside the sheet and clear of every placed part, cached per shape: the free
     * region only shrinks as parts are added, so each new part's NFP is cut from the cached region
     * (instead of merging the NFPs of all placed parts and cutting that union from the sheet's
     * region again for every try). NFPs that miss the region's box cannot change it, and a shape
     * with no room left costs nothing more on this sheet. ss.placed only grows while the sheet is
     * used for placing (compaction rebuilds a sheet state after taking parts off it). */
    function placedFree(ss, B, inner) {
      let cache = ss.unions.get(B.uid);
      if (!cache && screenCrowded && gridBlocked(ss, B, inner)) {
        stats.gridBlocked = (stats.gridBlocked || 0) + 1;
        ss.unions.set(B.uid, { n: ss.placed.length, paths: [] });
        return [];
      }
      if (!cache) { cache = { n: 0, paths: inner, bb: inner.bb }; ss.unions.set(B.uid, cache); }
      if (cache.n < ss.placed.length) {
        if (cache.paths.length) {
          const add = [];
          for (let i = cache.n; i < ss.placed.length; i++) {
            const P = ss.placed[i];
            const hit = storedNfp(P.prep, B), n = hit || nfp(P.prep, B);
            const nb = { minX: n.bb.minX + P.x, minY: n.bb.minY + P.y, maxX: n.bb.maxX + P.x, maxY: n.bb.maxY + P.y };
            if (!bbOverlap(nb, cache.bb)) continue;
            if (hit) unpackPaths(hit, P.x, P.y, add);
            else for (const p of n) add.push(translatePath(p, P.x, P.y));
          }
          if (add.length) { cache.paths = (data.labClip || clip)(cache.paths, add, CL.ClipType.ctDifference); cache.bb = pathsBBox(cache.paths); }
        }
        cache.n = ss.placed.length;
      }
      return cache.paths;
    }
    // compaction: the part must end before ss.limit along the gravity axis (null: nowhere)
    function limitClip(ss, B, feasible) {
      if (ss.limit === undefined) return feasible;
      const big = 1e12;
      const box = ss.axisY
        ? [{ X: -big, Y: -big }, { X: big, Y: -big }, { X: big, Y: ss.limit - B.bb.maxY }, { X: -big, Y: ss.limit - B.bb.maxY }]
        : [{ X: -big, Y: -big }, { X: ss.limit - B.bb.maxX, Y: -big }, { X: ss.limit - B.bb.maxX, Y: big }, { X: -big, Y: big }];
      if ((ss.axisY ? box[2].Y : box[1].X) <= -big) return null;
      return clip(feasible, [box], CL.ClipType.ctIntersection);
    }
    // best vertex of a feasible region (snug islands get SNUG_BONUS, flush edges EM_BONUS)
    // Favor a compact pair without committing to a rigid set. Weight by
    // relative area so a tiny piece beside a large rectangle scores less.
    function neighborFit(ss, B, x, y) {
      const b = B.bb;
      let best = 0;
      for (const p of ss.placed) {
        const a = p.prep.bb, area = p.prep.area;
        const w = Math.max(p.x + a.maxX, x + b.maxX) - Math.min(p.x + a.minX, x + b.minX);
        const h = Math.max(p.y + a.maxY, y + b.maxY) - Math.min(p.y + a.minY, y + b.minY);
        if (w > 0 && h > 0 && area > 0 && B.area > 0) {
          const balance = Math.sqrt(Math.min(area, B.area) / Math.max(area, B.area));
          best = Math.max(best, balance * (B.area + area) / (w * h));
        }
      }
      return best;
    }

    function bestIn(ss, B, feasible, snugOn, snugOnly, flush) {
      let cand = null;
      for (const p of feasible) {
        if (!thick(p)) continue;
        let snug = false;
        if (snugOn && CL.Clipper.Orientation(p)) {
          const b = pathsBBox([p]);
          snug = b.maxX - b.minX <= SNUG && b.maxY - b.minY <= SNUG;
        }
        if (snugOnly && !snug) continue;
        // tighter islands first: a true match (a tab in its own socket) leaves almost no play,
        // a coincidental fit leaves more
        let bonus = 0;
        if (snug) { const b = pathsBBox([p]); bonus = SNUG_BONUS * (2 - Math.max(b.maxX - b.minX, b.maxY - b.minY) / SNUG); }
        for (const q of p) {
          const fb = flush ? flushBonus(ss, flush, q) : 0;
          const pair = ss.neighbors ? 10 * neighborFit(ss, B, q.X, q.Y) : 0;
          const s = score(ss.S, ss.bb, B, q.X, q.Y) - bonus - fb - pair;
          if (!cand || s < cand.s) cand = { s, x: q.X, y: q.Y, B, snug, flush: fb > 0 };
        }
      }
      return cand;
    }

    /* Edge matching (cfg.edgeMatch). Free edges: edges of the convex hulls of the placed parts (in
     * sheet coordinates, at least EM_MIN long) with nothing next to them: points spacing + 1 mm
     * outside the edge are neither inside another placed part (grown outline) nor outside the
     * usable sheet. Kept per sheet state and brought up to date when parts are added. */
    const EM_MIN = 10 * SCALE, EM_Q = 0.05;
    const EM_CANDS = cfg.edgeMatchCands > 0 ? cfg.edgeMatchCands | 0 : 8;
    const EM_BONUS = cfg.edgeMatchBonus != null && isFinite(cfg.edgeMatchBonus) ? +cfg.edgeMatchBonus : 0.05;
    const hullCache = [], sigCache = [];
    function typeHull(t) { return hullCache[t] || (hullCache[t] = GAh.hull(types[t].rings[0])); }
    function sigEdges(t, fl) { // significant hull edges of the (mirrored) outline, part coords (mm)
      const k = t * 2 + (fl ? 1 : 0);
      return sigCache[k] || (sigCache[k] = GAh.hullEdges(fl ? types[t].rings[0].map((q) => [-q[0], q[1]]) : types[t].rings[0]));
    }
    function inUsable(S, pt) {
      for (const poly of S.polys) {
        if (CL.Clipper.PointInPolygon(pt, poly[0]) === 0) continue;
        let inHole = false;
        for (let h = 1; h < poly.length && !inHole; h++) if (CL.Clipper.PointInPolygon(pt, poly[h]) !== 0) inHole = true;
        if (!inHole) return true;
      }
      return false;
    }
    function occupies(P, pt) {
      const b = P.prep.bb;
      if (pt.X < b.minX + P.x || pt.X > b.maxX + P.x || pt.Y < b.minY + P.y || pt.Y > b.maxY + P.y) return false;
      const loc = { X: pt.X - P.x, Y: pt.Y - P.y };
      const R = P.prep.rings;
      if (CL.Clipper.PointInPolygon(loc, R[0]) === 0) return false;
      for (let h = 1; h < R.length; h++) if (CL.Clipper.PointInPolygon(loc, R[h]) === 1) return false;
      return true;
    }
    function freeEdges(ss) {
      let E = ss.em;
      if (!E) E = ss.em = { n: 0, edges: [] };
      if (E.n === ss.placed.length) return E.edges;
      const off = (cfg.spacing + 1) * SCALE;
      const fresh = ss.placed.slice(E.n);
      E.edges = E.edges.filter((e) => !e.samples.some((pt) => fresh.some((P) => occupies(P, pt))));
      for (let i = E.n; i < ss.placed.length; i++) {
        const P = ss.placed[i], B = P.prep;
        const ang = B.angle * Math.PI / 180, c = Math.cos(ang), s = Math.sin(ang);
        let H = typeHull(P.t).map((q) => {
          const x = B.flip ? -q[0] : q[0], y = q[1];
          return [(x * c - y * s) * SCALE + P.x, (x * s + y * c) * SCALE + P.y];
        });
        if (B.flip) H = H.reverse(); // keep the hull counter-clockwise
        for (let k = 0; k < H.length; k++) {
          const a = H[k], b = H[(k + 1) % H.length];
          const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
          if (len < EM_MIN) continue;
          const ux = dx / len, uy = dy / len, nx = uy, ny = -ux; // outside is on the right
          const samples = [];
          for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) samples.push({ X: Math.round(a[0] + dx * f + nx * off), Y: Math.round(a[1] + dy * f + ny * off) });
          if (samples.some((pt) => !inUsable(ss.S, pt) || ss.placed.some((Q, j) => j !== i && occupies(Q, pt)))) continue;
          E.edges.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1], len, ux, uy, nx, ny, dir: Math.atan2(dy, dx) * 180 / Math.PI, samples });
        }
      }
      E.n = ss.placed.length;
      return E.edges;
    }
    // candidate {angle, flip} that put a significant hull edge of type t flush against a free edge
    function edgeCands(ss, t) {
      const F = freeEdges(ss);
      if (!F.length) return [];
      const o = types[t].orient || {};
      const axisY = cfg.placement === 'gravity-y';
      const list = [];
      for (const fl of o.flip ? [false, true] : [false]) {
        const E = sigEdges(t, fl);
        for (const f of F) for (const e of E) {
          let a = f.dir + 180 - e.dir;
          a = ((a % 360) + 360) % 360;
          a = Math.round(a / EM_Q) * EM_Q;
          a = Math.round(a * 100) / 100;
          if (a >= 360) a = 0;
          if (!grainOk(t, ss.si, a, fl)) continue;
          list.push({ a, fl, f, e, len: Math.min(f.len, e.len * SCALE), pos: axisY ? Math.min(f.ay, f.by) : Math.min(f.ax, f.bx) });
        }
      }
      list.sort((u, v) => v.len - u.len || u.pos - v.pos);
      return list.slice(0, EM_CANDS);
    }
    // a list orientation within 0.03 degrees of the angle, else the shape at that angle
    function prepFor(t, si, a, fl) {
      for (const o of allowedOn(t, si)) {
        const x = oris[t][o];
        if (x.flip !== fl) continue;
        const d = Math.abs(x.angle - a) % 360;
        if (Math.min(d, 360 - d) < 0.03) return prep(t, o);
      }
      return prepAt(t, a, fl);
    }
    // lower bound of score() over translations x >= x0, y >= y0 (the used box only grows)
    function scoreLB(ss, B, x0, y0) {
      const S = ss.S, bb = ss.bb;
      const w = Math.max(bb.maxX, B.bb.maxX + x0) - bb.minX, h = Math.max(bb.maxY, B.bb.maxY + y0) - bb.minY;
      const sw = S.bb.maxX - S.bb.minX || 1, sh = S.bb.maxY - S.bb.minY || 1;
      if (cfg.placement === 'box') return (w * h) / (sw * sh) + (x0 / sw) * 1e-3 + (y0 / sh) * 1e-4;
      // gravity: the length along the gravity axis is measured against the sheet's short side, the
      // width across it against the long side, whichever way the sheet lies. A mm of length then
      // always costs at least twice a mm of width, so the parts fill the width first; measured
      // against the sheet's own sides, gravity along the long side of a long sheet weighed both
      // about the same and built a narrow column down the sheet
      const sm = Math.min(sw, sh), sl = Math.max(sw, sh);
      if (cfg.placement === 'gravity-y') return (h * 2) / sm + w / sl + (y0 / sh) * 1e-3;
      return (w * 2) / sm + h / sl + (x0 / sw) * 1e-3 + (y0 / sh) * 1e-5;
    }
    function flushMax(ss, len) {
      const S = ss.S, span = (S.bb.maxX - S.bb.minX) + (S.bb.maxY - S.bb.minY) || 1;
      return EM_BONUS * len / span + 1e-9;
    }
    function flushBonus(ss, fl, q) {
      const f = fl.f;
      const x1 = fl.r1x + q.X - f.ax, y1 = fl.r1y + q.Y - f.ay, x2 = fl.r2x + q.X - f.ax, y2 = fl.r2y + q.Y - f.ay;
      const d1 = x1 * f.nx + y1 * f.ny, d2 = x2 * f.nx + y2 * f.ny;
      const sp = cfg.spacing * SCALE, lo = sp - 50, hi = sp + Math.max(300, 2 * cfg.tolerance * SCALE);
      if (d1 < lo || d1 > hi || d2 < lo || d2 > hi) return 0;
      const s1 = x1 * f.ux + y1 * f.uy, s2 = x2 * f.ux + y2 * f.uy;
      const ov = Math.min(f.len, Math.max(s1, s2)) - Math.max(0, Math.min(s1, s2));
      if (ov <= 0) return 0;
      const S = ss.S, span = (S.bb.maxX - S.bb.minX) + (S.bb.maxY - S.bb.minY) || 1;
      return EM_BONUS * ov / span;
    }
    /* Try the edge-matching candidates in a thin band of translations only: those that put the
     * part's edge parallel to the free edge, overlapping it, at the spacing (from a bit inside, so
     * the owner's NFP cuts the band at the exact contact, to EM_BAND beyond it). Only the placed
     * parts whose NFP can reach the band are subtracted. */
    const EM_BAND = 2 * Math.max(5, Math.min(25, (cfg.tolerance * SCALE) / 2)) + 50; // contact gap of straight grown edges + slack
    function edgeMatchBest(ss, t, best) {
      const cands = edgeCands(ss, t);
      const sp = cfg.spacing * SCALE;
      for (const c of cands) {
        const B = prepFor(t, ss.si, c.a, c.fl);
        if (B.area > ss.free + EPS) break;
        const inner = ifp(ss.si, B);
        if (!inner.length) continue;
        const ang = B.angle * Math.PI / 180, cs = Math.cos(ang), sn = Math.sin(ang);
        const r1x = (c.e.a[0] * cs - c.e.a[1] * sn) * SCALE, r1y = (c.e.a[0] * sn + c.e.a[1] * cs) * SCALE;
        const r2x = (c.e.b[0] * cs - c.e.b[1] * sn) * SCALE, r2y = (c.e.b[0] * sn + c.e.b[1] * cs) * SCALE;
        const f = c.f;
        // band in translation space, axes u (along the free edge) and n (its outside normal)
        const k = (r1x * f.nx + r1y * f.ny + r2x * f.nx + r2y * f.ny) / 2; // part edge offset along n
        const u1 = r1x * f.ux + r1y * f.uy, u2 = r2x * f.ux + r2y * f.uy;
        const s0 = -Math.max(u1, u2), s1 = f.len - Math.min(u1, u2);
        const n0 = sp - k - SCALE, n1 = sp - k + EM_BAND;
        const corner = (s, n) => ({ X: Math.round(f.ax + f.ux * s + f.nx * n), Y: Math.round(f.ay + f.uy * s + f.ny * n) });
        const band = [corner(s0, n0), corner(s1, n0), corner(s1, n1), corner(s0, n1)];
        if (!CL.Clipper.Orientation(band)) band.reverse();
        const wb = pathsBBox([band]);
        if (!bbOverlap(wb, inner.bb)) continue;
        // no vertex in the band can beat the best so far (score lower bound): skip the NFPs
        if (best && scoreLB(ss, B, Math.max(wb.minX, inner.bb.minX), Math.max(wb.minY, inner.bb.minY)) - flushMax(ss, c.len) >= best.s) { stats.emPruned = (stats.emPruned || 0) + 1; continue; }
        stats.emTried = (stats.emTried || 0) + 1;
        let reg = clip(inner, [band], CL.ClipType.ctIntersection);
        if (!reg.length) continue;
        const blocks = [];
        for (const P of ss.placed) {
          const A = P.prep;
          const nb = { minX: A.bb.minX - B.bb.maxX + P.x, maxX: A.bb.maxX - B.bb.minX + P.x, minY: A.bb.minY - B.bb.maxY + P.y, maxY: A.bb.maxY - B.bb.minY + P.y };
          if (!bbOverlap(nb, wb)) continue;
          // separating axes u and n of the band
          let su0 = Infinity, su1 = -Infinity, sn0 = Infinity, sn1 = -Infinity;
          for (const [x, y] of [[nb.minX, nb.minY], [nb.maxX, nb.minY], [nb.maxX, nb.maxY], [nb.minX, nb.maxY]]) {
            const dx = x - f.ax, dy = y - f.ay;
            const su = dx * f.ux + dy * f.uy, sv = dx * f.nx + dy * f.ny;
            if (su < su0) su0 = su; if (su > su1) su1 = su; if (sv < sn0) sn0 = sv; if (sv > sn1) sn1 = sv;
          }
          if (su1 < s0 || su0 > s1 || sn1 < n0 || sn0 > n1) continue;
          for (const p of nfp(A, B)) blocks.push(translatePath(p, P.x, P.y));
        }
        if (blocks.length) reg = clip(reg, blocks, CL.ClipType.ctDifference);
        reg = limitClip(ss, B, reg);
        if (!reg || !reg.length) continue;
        const cand = bestIn(ss, B, reg, false, false, { f, r1x, r1y, r2x, r2y });
        if (cand && (!best || cand.s < best.s - 1e-9)) { best = cand; best.em = true; }
      }
      return best;
    }

    /* keep: a prepared shape at an angle outside the list (a part placed by edge matching that
     * compact re-places) tried as well when every orientation is tried. */
    function placeOne(ss, t, r, rotFallback, forceAll, onlySnug, keep) {
      const o0 = pickOri(t, ss.si, r);
      const all = cfg.allRotations || forceAll;
      if (keep && !(keep.r < 0 && all && grainOk(t, ss.si, keep.angle, keep.flip))) keep = null;
      if (o0 < 0 && !keep) return null; // no allowed orientation on this sheet (grain)
      const tries = o0 >= 0 ? [o0] : []; // prepare only rotations reached by the search
      const snugOn = cfg.snug !== false && cfg.trueShape && ss.placed.length > 0;
      if (onlySnug && !snugOn) return null;
      if (o0 >= 0 && (rotFallback || all || snugOn)) {
        const L = allowedOn(t, ss.si), n = L.length;
        if (L.full) for (let k = 1; k < n; k++) tries.push((o0 + k) % n);
        else { const i0 = L.indexOf(o0); for (let k = 1; k < n; k++) tries.push(L[(i0 + k) % n]); }
      }
      if (keep) tries.push(-1); // retained off-list angle
      let best = null;
      let snugOnly = !!onlySnug; // past the preferred rotation: only snug spots count
      let blocked = false; // preferred rotation had no room: any spot at another rotation counts
      for (const o of tries) {
        // the extra angles (symmetry steps, fine angles for many copies: see GA nBase) are tried
        // through the genes only: trying them for every placement multiplies the work (and the NFP
        // caches) by the size of the list
        if (o !== o0 && o >= 0 && oris[t][o].extra) continue;
        // the snug search skips the edge-aligned extras (cfg.edgeAlign): it would cost as many
        // NFP unions as there are extra angles, and snug spots come from the drawn angles
        if (snugOnly && !all && o >= 0 && oris[t][o].edge) continue;
        const B = o < 0 ? keep : prep(t, o);
        if (B.area > ss.free + EPS) {
          if (cfg.trueShape) break;
          continue; // a different rotation may have a smaller bounding box
        }
        const inner = ifp(ss.si, B);
        if (!inner.length) continue; // does not fit the sheet at this rotation
        let feasible = ss.placed.length ? placedFree(ss, B, inner) : inner;
        feasible = limitClip(ss, B, feasible);
        if (!feasible) { if (!all) break; continue; }
        const cand = bestIn(ss, B, feasible, snugOn, snugOnly, null);
        if (snugOnly) { if (cand && (!best || cand.s < best.s - 1e-9)) best = cand; continue; }
        if (cand) {
          if (!best || cand.s < best.s - 1e-9) best = cand;
          if (!all) { // preferred rotation worked: keep it (fallbacks only when the sheet is too small)
            if (snugOn && !best.snug) { snugOnly = true; continue; }
            break;
          }
        } else if (!all && !blocked) {
          // fits the sheet but blocked by other parts at this rotation: the other rotations may
          // still fit somewhere (e.g. into a hole of a part placed at another angle)
          if (rotFallback) { blocked = true; continue; }
          break;
        }
      }
      // edge matching: turn the part so one of its long edges sits flush against a free edge
      if (cfg.edgeMatch && !onlySnug && ss.placed.length && typeRot[t] > 1 && !types[t].members && !(best && best.snug)) best = edgeMatchBest(ss, t, best);
      return best;
    }

    function newSheet(si) {
      const S = prepSheet(si);
      return { si, S, placed: [], unions: new Map() /* free region per shape uid, see placedFree */, free: solidArea(S.rings), bb: { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity } };
    }
    function addPlaced(ss, id, t, B, x, y, members) {
      const P = { id, t, r: B.r, x, y, prep: B };
      if (members) P.members = members;
      ss.placed.push(P);
      ss.free -= B.area;
      const b = ss.bb;
      b.minX = Math.min(b.minX, B.bb.minX + x); b.minY = Math.min(b.minY, B.bb.minY + y);
      b.maxX = Math.max(b.maxX, B.bb.maxX + x); b.maxY = Math.max(b.maxY, B.bb.maxY + y);
    }
    function rebuild(si, placed) { // fresh sheet state holding the given placements
      const ss = newSheet(si);
      for (const p of placed) addPlaced(ss, p.id, p.t, p.prep, p.x, p.y, p.members);
      return ss;
    }

    /* ---------- Sets (cfg.sets, true shape only) ----------
     * Before nesting, parts that fill each other's empty space are joined into a set that is then
     * nested as one part: two triangles into a rectangle, two L shapes hooked into each other,
     * arcs spooned, small parts inside the holes of a bigger part (as long as holes and small
     * parts last). Sets can be paired again (SET_LEVELS rounds; a filled part counts as a part). A set is a type of its own
     * (index >= nT0) whose outline is the union of its members' grown outlines (holes that are
     * left stay usable); its members are fixed relative to the first one, whose orientation is
     * the set's. Results always list the individual parts. A set that has no room is split up
     * on the spot and its parts placed one by one, so sets never cost a placement.
     * Only parts that may turn freely (no grain, no own rotation limits) join sets; a set may be
     * mirrored when all its parts may be. The plan depends only on the parts and the cfg (no
     * randomness, no clock), so every worker makes the same sets. */
    const nT0 = types.length;
    const SET_LEVELS = cfg.setLevels > 0 ? cfg.setLevels | 0 : 2; // pairs, pairs of pairs
    const SET_GAIN = cfg.setGain != null && isFinite(cfg.setGain) ? +cfg.setGain : 0.06;
    const SET_BUDGET = cfg.setBudget > 0 ? cfg.setBudget | 0 : 700; // NFPs for the whole plan
    const HOLE_BUDGET = cfg.holeBudget > 0 ? cfg.holeBudget | 0 : 6000; // NFP unions for filling holes
    // cfg.fillHoles: the work of the extra whole plans together (NFPs, see holeStage). The plain plan (topped up until nothing
    // more fits) is always made; the extras only look for a better one, so they get a limit: without it one job with many
    // kinds of small parts kept the search waiting for over half an hour before its first layout
    const HOLE_WORK = cfg.holeWork > 0 ? cfg.holeWork | 0 : 150000;
    const setsOn = cfg.sets !== false && !!cfg.trueShape;
    const planCache = new Map();
    // optional progress of the hole stage: data.onHoleProgress({done, total, parts}); the clock only limits how often
    // it is called, the plan does not depend on it
    let holeLast = 0;
    // optional phases for the activity panel, data.onPhase({phase, ...}): 'holeIndex' (the hosts' holes are being indexed, then
    // {holes, hosts}), 'holes' (progress {done, total, parts}, plan n of; at the end {blocks, parts}), 'sets' (start; at the end {sets, blocks}).
    // Display only: nothing here is read back, and the clock only limits how often progress is told.
    const phaseOut = (p) => { if (typeof data.onPhase === 'function') data.onPhase(p); };
    let phaseLast = 0;
    // the progress callback of one hole plan (plan n of of): the existing onHoleProgress (the full plan only) and onPhase
    const holeTell = (plan, of, old) => {
      if (!(old && holeNotify) && typeof data.onPhase !== 'function') return null;
      return (p) => {
        if (old && holeNotify) holeNotify(p);
        const now = Date.now();
        if (typeof data.onPhase === 'function' && (now - phaseLast > 150 || p.done >= p.total)) { phaseLast = now; data.onPhase({ phase: 'holes', plan, of, done: p.done, total: p.total, parts: p.parts }); }
      };
    };
    const holeNotify = typeof data.onHoleProgress === 'function' ? (p) => { const now = Date.now(); if (now - holeLast > 150 || p.done >= p.total) { holeLast = now; data.onHoleProgress(p); } } : null;
    const setInfo = []; // per type: {n: parts, fill} (fill: area / smallest box over the rotation steps)
    function setEligible(t) {
      const ty = types[t];
      if (ty.members) return true;
      const o = ty.orient;
      if (!o) return true;
      const g = o.grain;
      return !o.rotations && (g === null || g === undefined || g === '') && !(Array.isArray(o.extraAngles) && o.extraAngles.length);
    }
    const setFlip = (t) => (types[t].members ? !!types[t].orient.flip : !!(types[t].orient && types[t].orient.flip));
    // smallest bounding box of a point set over the set's rotation steps (180 gives the same box);
    // out (optional) gets the area of the convex hull
    function minBox(pts, out) {
      const H = GAh.hull(pts);
      if (out) { let a = 0; for (let i = 0, j = H.length - 1; i < H.length; j = i++) a += H[j][0] * H[i][1] - H[i][0] * H[j][1]; out.hull = Math.abs(a) / 2; }
      const n = nRot, kmax = n % 2 === 0 ? n / 2 : n;
      let best = Infinity;
      for (let k = 0; k < kmax; k++) {
        const a = (360 / n) * k * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const p of H) { const x = p[0] * c - p[1] * s, y = p[0] * s + p[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        best = Math.min(best, (x1 - x0) * (y1 - y0));
      }
      return best;
    }
    const ptsOf = (B, x, y) => B.rings[0].map((q) => [q.X + x, q.Y + y]);
    function infoOf(t) {
      if (setInfo[t]) return setInfo[t];
      const B = prep(t, 0);
      return (setInfo[t] = { n: types[t].members ? types[t].members.length : 1, fill: B.area / Math.max(1, minBox(ptsOf(B, 0, 0))), B });
    }
    // list orientations of a type worth trying inside a set (not the edge-aligned extras)
    const plainOris = (t) => { const o = []; for (let i = 0; i < nOri[t]; i++) if (!oris[t][i].edge) o.push(i); return o; };
    // vertices of an NFP union's interior free regions (B inside holes): polytree depth >= 3
    function holeSpots(U) {
      const bb = pathsBBox(U), pad = 1e6;
      const box = [{ X: bb.minX - pad, Y: bb.minY - pad }, { X: bb.maxX + pad, Y: bb.minY - pad }, { X: bb.maxX + pad, Y: bb.maxY + pad }, { X: bb.minX - pad, Y: bb.maxY + pad }];
      const c = new CL.Clipper();
      c.AddPaths([box], CL.PolyType.ptSubject, true);
      c.AddPaths(U, CL.PolyType.ptClip, true);
      const tree = new CL.PolyTree();
      c.Execute(CL.ClipType.ctDifference, tree, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      const out = [];
      const walk = (node, d) => { for (const ch of node.Childs()) { if (d >= 3 && thick(ch.Contour())) for (const q of ch.Contour()) out.push(q); walk(ch, d + 1); } };
      walk(tree, 1);
      return out;
    }
    // the transform of a member placed inside a set placed at (angle, flip, x, y)
    function memberPose(m, angle, flip, x, y) {
      const a = angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
      const mx = flip ? -m.x : m.x;
      let ang = angle + (flip ? -m.angle : m.angle);
      ang = Math.round((((ang % 360) + 360) % 360) * 1e9) / 1e9;
      if (ang >= 360) ang = 0;
      return { angle: ang, flip: !!flip !== !!m.flip, x: Math.round(x + mx * c - m.y * s), y: Math.round(y + mx * s + m.y * c) };
    }
    /* A new set type from parts {t, o (list index) or angle + flip, x, y} in the frame of the
     * first. Members of sets are flattened. null when the union is not one piece. */
    // (type numbers differ between workers: they depend on which plans a core made, in which order. sig names a set by its
    // contents, so a layout can travel; the same set asked for twice is one type)
    const setBySig = new Map();
    const POCKET_JOIN = 40; // microns to bridge rounding and conservative clearance
    function makeSet(parts, level, join = 3) {
      const members = [], material = [], blocks = []; // blocks: the level-0 sets (hole fillings) inside, [{from, n, t}] in members
      for (const p of parts) {
        const B = p.o !== undefined ? prep(p.t, p.o) : prepAt(p.t, p.angle, p.flip);
        for (const r of B.rings) material.push(translatePath(r, p.x, p.y));
        if (types[p.t].members) {
          const sub = types[p.t];
          if (!sub.level) blocks.push({ from: members.length, n: sub.members.length, t: p.t });
          else for (const b of sub.blocks || []) blocks.push({ from: members.length + b.from, n: b.n, t: b.t });
        }
        if (types[p.t].members) for (const m of types[p.t].members) members.push(Object.assign({ t: m.t }, memberPose(m, B.angle, B.flip, p.x, p.y)));
        else members.push({ t: p.t, angle: B.angle, flip: B.flip, x: p.x, y: p.y });
      }
      const sig = (level || 0) + (join === 3 ? '' : ':' + join) + JSON.stringify(members.map((m) => [m.t, m.angle, m.flip ? 1 : 0, m.x, m.y]));
      if (setBySig.has(sig)) return setBySig.get(sig);
      // Join parts into one conservative outline without changing their poses.
      let polys = polyTreeOf(offsetPaths(polyTreeOf(material).reduce((a, r) => a.concat(r), []), join));
      if (polys.length !== 1) return null;
      let rings = polys[0];
      if (!cfg.partInPart) rings = [rings[0]];
      const flip = members.every((m) => setFlip(m.t));
      const t = types.length;
      const ty = { rings: rings.map((r) => r.map((q) => [q.X / SCALE, q.Y / SCALE])), area: members.reduce((s, m) => s + (types[m.t].area || 0), 0), orient: { flip }, members, blocks, _base: rings, level: level || 0, sig, pocketAssembly: join === POCKET_JOIN };
      types.push(ty);
      setBySig.set(sig, t);
      const options = GAh.symmetryOpts(cfg);
      if (cfg.pairSingles) options.preRotate = false; // keep the members' selected base angles
      const list = GAh.orientationList(ty.rings, ty.orient, nRot, false, options).map((x) => ({ angle: x.angle, flip: x.flip, edge: false }));
      typeRot.push(nRot); canonSteps.push(nRot); oris.push(list); nOri.push(list.length); prepByIdx.push([]);
      return t;
    }
    // best way to put b next to (or inside) a: {fill, o, x, y} or null
    function bestPair(a, b, budget) {
      const A = prep(a, 0), ia = infoOf(a), ib = infoOf(b);
      let best = null;
      for (const o of plainOris(b)) {
        if (budget.n <= 0) break;
        if (cfg.pairSingles) {
          const box = prep(b,o).bb, ref = A.bb;
          const w = box.maxX-box.minX, h = box.maxY-box.minY;
          if ((w > h) !== (ref.maxX-ref.minX > ref.maxY-ref.minY) || baseBoxArea(b) * 1.01 < w*h) continue;
        }
        budget.n--;
        const B = prep(b, o);
        const N = nfp(A, B);
        const pa = ptsOf(A, 0, 0), area = A.area + B.area;
        // touching positions: the NFP's vertices, and along each edge (b sliding along a) the
        // points where the two boxes line up (two triangles make a rectangle half way along their
        // long sides, not at a corner) and the middle
        let verts = [];
        const ab = A.bb, bb = B.bb;
        const xs = [ab.minX - bb.minX, ab.maxX - bb.maxX, ab.minX - bb.maxX, ab.maxX - bb.minX];
        const ys = [ab.minY - bb.minY, ab.maxY - bb.maxY, ab.minY - bb.maxY, ab.maxY - bb.minY];
        for (const p of N) for (let i = 0; i < p.length; i++) {
          const P = p[i], Q = p[(i + 1) % p.length], dx = Q.X - P.X, dy = Q.Y - P.Y;
          verts.push(P, { X: Math.round(P.X + dx / 2), Y: Math.round(P.Y + dy / 2) });
          if (Math.abs(dx) > 10) for (const x of xs) { const s = (x - P.X) / dx; if (s > 0 && s < 1) verts.push({ X: Math.round(x), Y: Math.round(P.Y + s * dy) }); }
          if (Math.abs(dy) > 10) for (const y of ys) { const s = (y - P.Y) / dy; if (s > 0 && s < 1) verts.push({ X: Math.round(P.X + s * dx), Y: Math.round(y) }); }
        }
        if (verts.length > 1500) { const st = verts.length / 1500; verts = Array.from({ length: 1500 }, (_, i) => verts[Math.floor(i * st)]); }
        // ranked by box fill and hull fill together: the box alone cannot tell two parts that
        // interlock (a curved strip next to its mirror image) from two set apart with a wide
        // gap between them, when both pairs need the same box; the hull sees the trapped gap
        const hb = {};
        for (const v of verts) {
          if (cfg.pairSingles) {
            const w = Math.max(ab.maxX,bb.maxX+v.X)-Math.min(ab.minX,bb.minX+v.X);
            const h = Math.max(ab.maxY,bb.maxY+v.Y)-Math.min(ab.minY,bb.minY+v.Y);
            const fill = area / Math.max(1,w*h);
            const span = Math.max(ab.maxX-ab.minX,ab.maxY-ab.minY,bb.maxX-bb.minX,bb.maxY-bb.minY);
            const depth = Math.min(ab.maxX-ab.minX,ab.maxY-ab.minY)+Math.min(bb.maxX-bb.minX,bb.maxY-bb.minY);
            const saved = depth-Math.min(w,h)-Math.max(0,Math.max(w,h)-span)*0.15;
            const sc = budget.interlock ? saved/depth+fill*0.1 : fill;
            if (!best || sc > best.sc) best = { fill, sc, saved, o, x:v.X, y:v.Y };
            continue;
          }
          const f = area / Math.max(1, minBox(pa.concat(ptsOf(B, v.X, v.Y)), hb));
          const sc = (f + area / Math.max(1, hb.hull)) / 2;
          if (!best || sc > best.sc + 1e-9) best = { fill: f, sc, o, x: v.X, y: v.Y };
        }
      }
      // worth a set: SET_GAIN more fill, or (parts that already fill their box well, where that
      // much is out of reach) a third less waste
      const f0 = Math.max(ia.fill, ib.fill);
      if (!best || best.fill < f0 + Math.min(SET_GAIN, 0.3 * (1 - f0))) return null;
      return best;
    }
    /* Holes (cfg.partInPart), planned per host TYPE, not per part: a filling "pattern" is built for
     * one empty part of a type with holes against the stock that is left, then copied onto as many
     * copies as the stock allows (so copies share the work, and the plan is made of a few kinds of
     * sets). Host types go smallest hole first, so the small parts that are the only ones fitting
     * small holes are still there for them. A pattern is greedy: every step puts the biggest part
     * type that still fits into a spot in the smallest hole (then bottom left). Biggest first alone
     * goes wrong when a big part crowds out several slightly smaller ones (a square coaster in a
     * ring that holds three round ones), so the greedy run is repeated with other part types as the
     * forced first pick (8 at most; all of them with cfg.fillHoles) and the pattern with the most
     * material wins (ties: fewer part types, then lower type numbers). A filled part is a piece of
     * its own for the bigger hosts that come later (a washer with a disc in its bore, inside a
     * frame): it moves as one piece, its holes are taken.
     * The work is done per HOLE: the places for a piece in one hole depend only on that hole's
     * shape, the parts already in it and the piece, so holes of equal shape share their answers,
     * and a part put into one hole costs the others nothing. Cheap numbers keep most NFP work away:
     * a piece goes into a hole only when its area, its smallest width and its largest inscribed
     * circle fit the hole's (and its box at the tried angle): all of that is necessary, never
     * sufficient, and the bounds are on the safe side (inscribed circle: lower bound for the piece,
     * upper bound for the hole). Orientations are tried in stages: the normal steps first, the extra
     * ones (symmetry, fill angles) when those find nothing in any hole, and last, for parts that
     * may turn freely (and cfg.rotations >= 2), angles that put a long edge of the piece along an
     * edge of the hole plus a 15 degree sweep.
     * After the hosts: top-up passes. Every piece that is left is tried in every hole that is left,
     * of every host kind that has stock (empty or filled, also the holes of parts inside them),
     * biggest piece first, until a full pass adds nothing. One copy of a host is split off the
     * stock for each new filling, so copies may end up with different contents.
     * Work limit: a count of NFPs. Without cfg.fillHoles the hosts share it fairly (each gets what
     * is left divided by the hosts still to come) and the top-up has a budget of its own;
     * stats.holesDone tells whether everything ran to the end. With cfg.fillHoles the top-up has no
     * limit: the stage ends when a full pass finds nothing more (every step places a piece or
     * marks a piece as not fitting, so it always ends); the extra whole plans that look for a
     * better filling share one work limit (HOLE_WORK), and one that does not finish is dropped. Everything is deterministic (no clock, no
     * randomness; only the optional progress callback looks at the clock, to be called rarely).
     * Returns the trees of parts that got something in their holes, as flat member lists in the
     * outer part's frame: [[{t, angle, flip, x, y}, ...], ...] (first = the outer part). */
    // microns2 of slack on the area test: touching outlines overlap a hair (EPS)
    const AREA_SLACK = (a) => 0.01 * a + 1e5;
    // bounds {lo, hi} of the radius of the largest circle inside a ring (cell search as polylabel):
    // lo is a circle that fits, no bigger one does, so lo <= truth <= hi
    function inCircle(ring) {
      const bb = pathsBBox([ring]), n = ring.length, w = bb.maxX - bb.minX, h = bb.maxY - bb.minY;
      const dist = (x, y) => { // signed distance to the outline, inside positive
        let inside = false, d2 = Infinity;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const a = ring[i], b = ring[j];
          if ((a.Y > y) !== (b.Y > y) && x < ((b.X - a.X) * (y - a.Y)) / (b.Y - a.Y) + a.X) inside = !inside;
          const dx = b.X - a.X, dy = b.Y - a.Y, L = dx * dx + dy * dy;
          let s = L ? ((x - a.X) * dx + (y - a.Y) * dy) / L : 0;
          s = s < 0 ? 0 : s > 1 ? 1 : s;
          const ex = a.X + s * dx - x, ey = a.Y + s * dy - y, d = ex * ex + ey * ey;
          if (d < d2) d2 = d;
        }
        return inside ? Math.sqrt(d2) : -Math.sqrt(d2);
      };
      const cell = (x, y, hh) => { const d = dist(x, y); return { x, y, h: hh, d, m: d + hh * 1.4143 }; };
      const sz = Math.max(1, Math.min(w, h)), prec = Math.max(300, 0.01 * sz);
      const q = [];
      for (let x = bb.minX; x < bb.maxX; x += sz) for (let y = bb.minY; y < bb.maxY; y += sz) q.push(cell(x + sz / 2, y + sz / 2, sz / 2));
      let best = cell((bb.minX + bb.maxX) / 2, (bb.minY + bb.maxY) / 2, 0), hi = 0, it = 0;
      for (; q.length && it < 500; it++) {
        let k = 0;
        for (let i = 1; i < q.length; i++) if (q[i].m > q[k].m) k = i;
        const c = q[k]; q[k] = q[q.length - 1]; q.pop();
        if (c.d > best.d) best = c;
        if (c.m - best.d <= prec) { hi = c.m; q.length = 0; break; }
        const h2 = c.h / 2;
        q.push(cell(c.x - h2, c.y - h2, h2), cell(c.x + h2, c.y - h2, h2), cell(c.x - h2, c.y + h2, h2), cell(c.x + h2, c.y + h2, h2));
      }
      for (const c of q) if (c.m > hi) hi = c.m;
      const lo = Math.max(0, best.d);
      return { lo, hi: Math.max(lo, hi, best.d) };
    }
    // smallest width of a convex polygon (counter-clockwise [[x, y], ...]): attained at an edge
    function hullWidth(H) {
      let best = Infinity;
      for (let i = 0; i < H.length; i++) {
        const a = H[i], b = H[(i + 1) % H.length], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
        if (!L) continue;
        let m = 0;
        for (const q of H) { const d = Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / L; if (d > m) m = d; }
        if (m < best) best = m;
      }
      return isFinite(best) ? best : 0;
    }
    // the part of nfp(A, B) that only needs the outlines (B's own holes and A's are ignored): where
    // the outer outline of B overlaps A's. Used for parts already in a hole.
    const outerNfpCache = geometryCache(400000);
    function outerNfp(A, B) {
      if (A.rings.length === 1 && B.rings.length === 1) return nfp(A, B);
      const key = A.uid * 67108864 + B.uid;
      let res = outerNfpCache.get(key);
      if (!res) {
        res = offsetPaths(outlineNfp(A.rings[0], B.rings[0]), -EPS).filter((p) => p.length > 2);
        outerNfpCache.set(key, res);
      }
      return res;
    }
    // answers that hold for every plan: the shapes of holes and pieces, and the inner fit polygons. Not the answers per
    // hole and contents (fit): a cached answer costs no work, and the work of a plan must not depend on what was asked
    // before (the plan's work limit, see below; every worker must make the same plan)
    const holeCaches = { host: new Map(), shapes: new Map(), pm: new Map(), inner: new Map() };
    // part types with the same outline and the same orientation rules, as lists (the first is the one planned with)
    let sameList = null;
    function sameOf(t) {
      if (!sameList) {
        sameList = [];
        const by = new Map();
        for (let u = 0; u < nT0; u++) {
          const key = JSON.stringify([types[u].rings, types[u].orient || null, !!types[u].members]);
          let g = by.get(key);
          if (!g) by.set(key, (g = []));
          g.push(u);
          sameList[u] = g;
        }
      }
      return sameList[t] || [t];
    }
    const HOLE_ABORT = {}; // thrown when the full plans' work limit runs out in the middle of one
    /* Holes not worth looking at (their host keeps them empty): a hole that is smaller than the smallest part plus twice the
     * spacing (the spacing to the hole's edge on both sides), in area or in width. On the prepared outlines (every outline
     * grown by half the spacing, so a hole is narrower by one spacing and a part wider by one) that is exactly: the hole is
     * smaller than the smallest prepared part. Width: the smallest width of the hole's hull (an upper bound of any width a
     * part can use in it) against the smallest width of each part (it may turn), so no hole is skipped that a part fits.
     * The same for every plan (all part types count, not only those in stock). */
    let minFoot = -1, minWidth = -1;
    function holeUseful(r) {
      if (minFoot < 0) {
        minFoot = Infinity; minWidth = Infinity;
        for (let t = 0; t < nT0; t++) {
          if (!setEligible(t)) continue;
          const o = prepAt(t, 0, false).rings[0];
          minFoot = Math.min(minFoot, Math.abs(pathArea(o)));
          minWidth = Math.min(minWidth, hullWidth(GAh.hull(o.map((q) => [q.X, q.Y]))));
        }
      }
      const a = Math.abs(pathArea(r));
      if (a + AREA_SLACK(minFoot) < minFoot) return false; // (the slack of roomIn)
      return hullWidth(GAh.hull(r.map((q) => [q.X, q.Y]))) + 2 * EPS >= minWidth;
    }
    function holeStage(cnt, G, T, notify, full, tag) {
      // G: budget of the hosts, T: budget of the top-up ({n, used}; n = Infinity: no limit)
      // full: the several whole plans of cfg.fillHoles; they share one work limit (HOLE_WORK, NFPs, counted the same way as
      // the budgets): the plans run cheapest first, and the one that is still going when it runs out is dropped (it is not
      // finished, so it may have left parts out that fit). Returns null when not even the first one could be finished.
      let budget = G, cutN = 0, cut = false;
      const work = { n: full ? HOLE_WORK : Infinity, used: 0 };
      // heavy: a check between outlines with many corners counts for more in the work limit (its time goes with the product of the
      // corners); up to 300 it counts once, as it always did
      const spend = (c, heavy) => { const w = c * Math.max(1, (heavy || 0) / 300); budget.n -= c; budget.used += c; work.n -= w; work.used += w; };
      // piece: a part type, or a host type with its pattern ("filled"), with a stock
      let pieces = [];
      const hosts = [];
      const K = full ? Object.assign({ fit: new Map(), miss: new Map() }, holeCaches) : { host: new Map(), shapes: new Map(), pm: new Map(), fit: new Map(), inner: new Map(), miss: new Map() };
      const hostCache = K.host, shapes = K.shapes, pmCache = K.pm;
      // a host type's holes (its first orientation, angle 0): area, box, the shape shared with equal
      // holes (translated copies), inscribed circle (upper bound), smallest width of the hull
      function hostOf(t) {
        let H = hostCache.get(t);
        if (H) return H;
        const B = prepAt(t, 0, false);
        const holes = B.rings.slice(1).filter(holeUseful).map((r, i) => {
          const bb = pathsBBox([r]), key = r.map((q) => (q.X - bb.minX) + ',' + (q.Y - bb.minY)).join(' ');
          let sh = shapes.get(key);
          if (!sh) {
            const pts = r.map((q) => [q.X, q.Y]), E = [];
            for (let k = 0; k < r.length; k++) { const a = r[k], b = r[(k + 1) % r.length], len = Math.hypot(b.X - a.X, b.Y - a.Y); if (len >= 2000) E.push({ len, dir: Math.atan2(b.Y - a.Y, b.X - a.X) * 180 / Math.PI }); }
            E.sort((x, y) => y.len - x.len);
            shapes.set(key, (sh = { sid: shapes.size, r, ox: bb.minX, oy: bb.minY, w: bb.maxX - bb.minX, h: bb.maxY - bb.minY, a: -pathArea(r), cvx: ringConvex(r), hi: inCircle(r).hi, hw: hullWidth(GAh.hull(pts)), edges: E.slice(0, 4) }));
          }
          return { i, sh, ox: bb.minX, oy: bb.minY, a: -pathArea(r) };
        });
        H = { t, B, holes, order: holes.map((x) => x.i).sort((a, b) => holes[a].a - holes[b].a || a - b), free: holes.reduce((s, x) => s + x.a, 0), big: holes.length ? Math.max(...holes.map((x) => x.a)) : 0 };
        H.noKids = holes.map(() => []); H.allFree = holes.map((x) => x.a);
        hostCache.set(t, H);
        return H;
      }
      // a piece type's own numbers: inscribed circle (lower bound), smallest width, the long hull edges
      function pmOf(t) {
        let m = pmCache.get(t);
        if (m) return m;
        const r = prepAt(t, 0, false).rings[0], pts = r.map((q) => [q.X, q.Y]), Hh = GAh.hull(pts);
        pmCache.set(t, (m = { lo: inCircle(r).lo, hw: hullWidth(Hh), hull: Hh, edges: GAh.hullEdges(pts, { max: 3 }) }));
        return m;
      }
      const SCREEN = !cfg.noScreen; // (tests: off = no screening, to compare)
      const roomIn = (p, sh, free) => { if (!SCREEN) return true; const m = pmOf(p.t); return p.foot <= free + AREA_SLACK(p.foot) && m.hw <= sh.hw + 2 * EPS && m.lo <= sh.hi + 2 * EPS; };
      // identical part types (the same file imported twice) are one piece with their stocks together: planned once,
      // the members get the real types back at the end (sameOf)
      const stockOf = (t) => sameOf(t).reduce((s, u) => s + (cnt[u] > 0 ? cnt[u] : 0), 0);
      const startPieces = (first) => {
       pieces = [];
       for (let t = 0; t < nT0; t++) {
        if (sameOf(t)[0] !== t || !(stockOf(t) > 0) || !setEligible(t)) continue;
        // the part as drawn (angle 0, not mirrored): flat() composes the poses from that frame.
        // Not prep(t, 0): the first orientation may be pre-rotated (smallest box).
        const B = prepAt(t, 0, false);
        const pc = { id: pieces.length, t, B, foot: Math.abs(pathArea(B.rings[0])), area: B.area, stock: stockOf(t), kids: [] };
        pieces.push(pc);
        if (first && B.rings.length > 1 && hostOf(t).holes.length) hosts.push(hostOf(t));
       }
      };
      phaseOut({ phase: 'holeIndex', plan: tag.plan, of: tag.of });
      startPieces(true);
      phaseOut({ phase: 'holeIndex', plan: tag.plan, of: tag.of, done: true, holes: hosts.reduce((s, H) => s + H.holes.length, 0), hosts: hosts.length });
      if (!hosts.length) { stats.holesDone = true; return []; }
      const hostPiece = (H) => pieces.find((p) => p.t === H.t && !p.filled);
      const baseOris = new Map(), extraOris = new Map();
      for (let t = 0; t < nT0; t++) {
        const all = plainOris(t);
        baseOris.set(t, all.filter((o) => !oris[t][o].extra));
        extraOris.set(t, all.filter((o) => oris[t][o].extra));
      }
      let V = { pow: 1, bigFirst: false, seqs: 2, deep: false }; // the plan being made (see VARIANTS below)
      const fitCache = K.fit, ifCache = K.inner, missCache = K.miss;
      // edge-to-edge angles (degrees) for p in hole shape sh, then a 15 degree sweep; only angles whose
      // box fits the hole, none that the normal orientations already cover
      function fineAngles(p, sh) {
        const m = pmOf(p.t), out = [], have = oris[p.t].filter((o) => !o.flip).map((o) => o.angle);
        const add = (a) => {
          a = Math.round((((a % 360) + 360) % 360) * 100) / 100;
          if (a >= 360) a = 0;
          if (out.indexOf(a) >= 0 || have.some((b) => Math.min(Math.abs(a - b) % 360, 360 - (Math.abs(a - b) % 360)) < 0.3)) return;
          const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180);
          let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
          for (const q of m.hull) { const x = q[0] * c - q[1] * s, y = q[0] * s + q[1] * c; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
          if (x1 - x0 <= sh.w + 2 * EPS && y1 - y0 <= sh.h + 2 * EPS) out.push(a);
        };
        for (const he of sh.edges) for (const pe of m.edges) { add(he.dir - pe.dir); add(he.dir - pe.dir + 180); }
        for (let a = 15; a < 360; a += 15) add(a);
        return out;
      }
      // the best spot for p in one hole (canonical frame of its shape) next to the kids ks
      // [{B, x, y}] there: stage 1 normal steps, 2 extra orientations, 3 fine angles. Smallest
      // bottom-left spot. null when none (or when the work limit ran out: then it is not remembered)
      function searchHole(sh, ks, p, stage) {
        let best = null; // per rule: {s, o, B, x, y}
        const spot = (B) => {
          if (SCREEN && (B.bb.maxX - B.bb.minX > sh.w + 2 * EPS || B.bb.maxY - B.bb.minY > sh.h + 2 * EPS)) return null;
          if (budget.n <= 0) { cutN++; return null; }
          if (work.n <= 0) throw HOLE_ABORT;
          spend(1 + ks.length, sh.cvx ? 0 : sh.r.length * B.rings[0].length);
          const ik = sh.sid + '|' + B.uid;
          let F = ifCache.get(ik);
          if (!F) { F = innerFit(sh.r, B.rings[0], sh.cvx, ringConvex(B.rings[0])); F = F.length ? clip(F, null, CL.ClipType.ctUnion) : F; ifCache.set(ik, F); }
          if (!F.length) return null;
          if (ks.length) {
            const blk = [];
            for (const k of ks) for (const q of outerNfp(k.B, B)) blk.push(translatePath(q, k.x, k.y));
            F = clip(F, blk, CL.ClipType.ctDifference);
          }
          // the spot of each rule: bottom-left, bottom-right, top-left, top-right (the corner first, the other axis breaks ties)
          let bs = null;
          for (const path of F) for (const q of path) {
            const k = [q.Y + q.X * 1e-3, q.Y - q.X * 1e-3, -q.Y + q.X * 1e-3, -q.Y - q.X * 1e-3];
            if (!bs) bs = k.map((s) => ({ s, x: q.X, y: q.Y }));
            else for (let i = 0; i < 4; i++) if (k[i] < bs[i].s) bs[i] = { s: k[i], x: q.X, y: q.Y };
          }
          return bs;
        };
        if (stage < 3) {
          for (const o of (stage === 1 ? baseOris : extraOris).get(p.t)) {
            const B = prep(p.t, o), r = spot(B);
            if (r) for (let i = 0; i < 4; i++) if (!best) best = r.map((q) => ({ s: q.s, o, B, x: q.x, y: q.y })); else if (r[i].s < best[i].s) best[i] = { s: r[i].s, o, B, x: r[i].x, y: r[i].y };
          }
        } else {
          for (const a of fineAngles(p, sh)) {
            const B = prepAt(p.t, a, false), r = spot(B);
            if (r) { best = r.map((q) => ({ s: q.s, o: -1, B, x: q.x, y: q.y })); break; }
            if (budget.n <= 0) break;
          }
        }
        return best;
      }
      // as searchHole for the hole ho of a host, with the kids ks in it (host frame); equal holes and
      // equal contents (relative to the hole) share the answer
      function fitHole(ho, ks, p, stage, rule) {
        const sh = ho.sh, dx = sh.ox - ho.ox, dy = sh.oy - ho.oy;
        const ka = ks.map((k) => k.p.t + ':' + k.B.angle + (k.B.flip ? 'm' : '') + ':' + (k.x + dx) + ',' + (k.y + dy)).sort(), kk = ka.join(';');
        const key = sh.sid + '|' + p.t + '|' + stage + '|' + kk;
        let r = fitCache.get(key);
        if (r === undefined) {
          // a hole only gets fuller: p did not fit this hole with some of these kids (at the same places) in it, so it does
          // not fit with all of them either (the room only shrinks; a kid's own contents do not matter, only its outline)
          const mk = sh.sid + '|' + p.t + '|' + stage, misses = missCache.get(mk);
          if (misses && ka.length) {
            const have = new Set(ka);
            for (const m of misses) if (m.length <= ka.length && m.every((x) => have.has(x))) { r = null; break; }
          }
          if (r === undefined) {
            const n0 = cutN;
            r = searchHole(sh, ks.map((k) => ({ B: k.B, x: k.x + dx, y: k.y + dy })), p, stage);
            if (cutN === n0) {
              fitCache.set(key, r);
              if (!r) { if (misses) misses.push(ka); else missCache.set(mk, [ka]); }
            } else cut = true;
          }
        }
        return r && { hi: ho.i, o: r[rule].o, B: r[rule].B, x: r[rule].x - dx, y: r[rule].y - dy };
      }
      // where p goes in host h (holes smallest first; kh: kids per hole, free: area left per hole)
      function fitIn(h, kh, free, p, rule) {
        rule = rule | 0;
        const cand = [];
        for (const hi of h.order) if (roomIn(p, h.holes[hi].sh, free[hi])) cand.push(h.holes[hi]);
        if (!cand.length) return null;
        for (let stage = 1; stage <= 3; stage++) {
          if (stage === 2 && !extraOris.get(p.t).length) continue;
          if (stage === 3 && !(nRot >= 2 && setEligible(p.t))) break; // fine angles: free turning only
          for (const ho of cand) {
            const r = fitHole(ho, kh[ho.i], p, stage, rule);
            if (r) return r;
          }
        }
        return null;
      }
      // one greedy run on an empty host; forced: pieces to put in first (in this order, each as often as it fits)
      // seq: the spot rule of the 1st, 2nd, ... part put in (repeating): 0 bottom-left, 1 bottom-right, 2 top-left, 3 top-right.
      // Parts that go in one by one into the same corner can block each other (three round coasters in a frame: two side by side
      // along the bottom leave no room for the third; one in each bottom corner and one above them fit).
      function run(h, cands, forced, seq) {
        const kids = [], kh = h.holes.map(() => []), free = h.allFree.slice(), left = new Map(), fails = new Set();
        let area = 0, val = 0, fi = 0;
        while (budget.n > 0) {
          let pick = null;
          for (const p of fi < forced.length ? [forced[fi]] : cands) {
            if ((left.has(p.id) ? left.get(p.id) : p.stock) <= 0 || fails.has(p.id)) continue;
            const r = fitIn(h, kh, free, p, seq[kids.length % seq.length]);
            if (!r) { fails.add(p.id); continue; } // the host only gets fuller: it stays a no
            pick = { p, r };
            break;
          }
          if (!pick && fi < forced.length) { fi++; continue; }
          if (!pick) break;
          const { p, r } = pick;
          const k = { p, B: r.B, x: r.x, y: r.y, hole: r.hi };
          kids.push(k); kh[r.hi].push(k);
          left.set(p.id, (left.has(p.id) ? left.get(p.id) : p.stock) - 1);
          free[r.hi] -= p.foot; area += p.area; val += V.pow === 1 ? p.area : Math.pow(p.area, V.pow);
        }
        const ids = kids.map((k) => k.p.id).sort((a, b) => a - b);
        return { kids, area, val, ids, types: new Set(ids).size };
      }
      const better = (a, b) => {
        if (a.val !== b.val) return a.val > b.val;
        if (a.types !== b.types) return a.types < b.types;
        for (let i = 0; i < Math.min(a.ids.length, b.ids.length); i++) if (a.ids[i] !== b.ids[i]) return a.ids[i] < b.ids[i];
        return false;
      };
      // the best pattern for one empty host against the stock now
      function pattern(h) {
        const cands = pieces.filter((p) => p.stock > 0 && p.t !== h.t && h.holes.some((ho) => roomIn(p, ho.sh, ho.a))).sort((a, b) => b.area - a.area || a.id - b.id);
        const seqs = [[0], [0, 1], [0, 2], [0, 3], [1], [2], [3], [1, 0], [2, 3]].slice(0, V.seqs);
        let best = run(h, cands, [], seqs[0]);
        for (let i = 1; i < seqs.length; i++) { const r = run(h, cands, [], seqs[i]); if (better(r, best)) best = r; }
        if (!best.kids.length) return best;
        const first = best.kids[0].p, cap = V.deep ? Infinity : 8;
        const fits = [];
        let tried = 1;
        for (const p of cands) {
          if (tried >= cap || budget.n <= 0) break;
          // (a tiny part as the first pick cannot beat the plain run: it is put in later anyway)
          if (p === first || p.area < 0.25 * first.area || !fitIn(h, h.noKids, h.allFree, p, 0)) continue;
          tried++;
          fits.push(p);
          for (const sq of seqs.slice(0, 4)) { const r = run(h, cands, [p], sq); if (better(r, best)) best = r; }
        }
        // fillHoles, few kinds: also every second pick after each first pick
        if (V.deep && fits.length && fits.length <= 6 && cands.length <= 7) {
          for (const p of fits) for (const q of cands) {
            if (q === p || budget.n <= 0) continue;
            for (const sq of seqs.slice(0, 2)) { const r = run(h, cands, [p, q], sq); if (better(r, best)) best = r; }
          }
        }
        return best;
      }
      /* One whole plan is greedy: what the first hosts take is gone for the others, and a hole full of small parts can look
       * better than one with fewer, bigger parts that then have no hole left. With cfg.fillHoles several whole plans are made
       * and the one with the most material in holes wins (ties: the first). pow: a filling is worth the sum of area^pow of its
       * parts (above 1: big parts count for more); bigFirst: hosts with the biggest hole first; seqs: corner rules tried; deep: every first pick and pairs of picks (off: as without
       * fillHoles). The
       * answers per hole are shared between the plans, so each next one costs less. */
      // (cheapest first: a plan with deep search and all corner rules costs many times a plain one, and on a job with many kinds of
      // small parts the deep ones alone can take the better part of an hour)
      const VARIANTS = full ? [] : [V];
      if (!VARIANTS.length) for (const [seqs, deep] of [[2, false], [2, true], [9, true]]) for (const pow of [1, 1.3, 2]) for (const bigFirst of [false, true]) VARIANTS.push({ pow, bigFirst, seqs, deep });
      const tot = VARIANTS.length * (hosts.length + 1);
      let nPlaced = 0, step0 = 0, top = null;
      let dropped = 0;
      for (const v of VARIANTS) {
      V = v; nPlaced = 0;
      try {
      if (v !== VARIANTS[0]) startPieces(false);
      hosts.sort((a, b) => (v.bigFirst ? b.big - a.big : a.big - b.big) || a.t - b.t);
      const tellAt = (done) => { if (notify) notify({ done, total: tot, parts: nPlaced }); };
      hosts.forEach((H, hi) => {
        if (G.n <= 0) { cut = true; return; }
        // fair share of what is left for this host and the hosts after it
        const share = G.n === Infinity ? Infinity : Math.ceil(G.n / (hosts.length - hi));
        budget = { n: share, used: 0 };
        const hp = hostPiece(H);
        while (hp.stock > 0 && budget.n > 0) {
          const pat = pattern(H);
          if (!pat.kids.length) break;
          const used = new Map();
          for (const k of pat.kids) used.set(k.p, (used.get(k.p) || 0) + 1);
          let k = hp.stock;
          for (const [p, n] of used) k = Math.min(k, Math.floor(p.stock / n));
          if (k < 1) break;
          for (const [p, n] of used) p.stock -= n * k;
          hp.stock -= k;
          nPlaced += k * pat.kids.length;
          pieces.push({ id: pieces.length, t: hp.t, B: hp.B, foot: hp.foot, area: hp.area + pat.area, stock: k, kids: pat.kids, filled: true });
        }
        if (budget.n <= 0) cut = true;
        G.used += budget.used;
        if (G.n !== Infinity) G.n = Math.max(0, G.n - budget.used);
        tellAt(step0 + hi + 1);
      });
      // ---- top-up ----
      budget = T;
      if (T.n === Infinity) cut = false; // (a limit on the hosts' turn does not matter: the top-up goes on until nothing fits)
      const khOf = (pc) => {
        if (!pc.kh) { const H = hostOf(pc.t); pc.kh = H.holes.map(() => []); pc.fr = H.allFree.slice(); for (const k of pc.kids) { pc.kh[k.hole].push(k); pc.fr[k.hole] -= k.p.foot; } }
        return pc.kh;
      };
      const nodesOf = (pc) => { // the piece and the pieces in its holes, with the way down
        if (!pc.nodes) {
          pc.nodes = [{ path: [], pc }];
          pc.kids.forEach((k, i) => { for (const n of nodesOf(k.p)) pc.nodes.push({ path: [i].concat(n.path), pc: n.pc }); });
        }
        return pc.nodes;
      };
      const withKid = (pc, path, kid) => { // a copy of pc with kid added at the end of path
        const c = { id: -1, t: pc.t, B: pc.B, foot: pc.foot, area: pc.area + kid.p.area, stock: 0, kids: pc.kids.slice(), filled: true };
        if (!path.length) c.kids.push(kid);
        else { const k = pc.kids[path[0]]; c.kids[path[0]] = { p: withKid(k.p, path.slice(1), kid), B: k.B, x: k.x, y: k.y, hole: k.hole }; }
        return c;
      };
      const noFit = new Set();
      let passes = 0, added = 0;
      for (;;) {
        let more = false;
        const cands = pieces.filter((p) => p.stock > 0).sort((a, b) => b.area - a.area || a.id - b.id);
        for (const p of cands) {
          while (p.stock > 0) {
            let best = null;
            for (let ri = 0; ri < pieces.length; ri++) {
              const R = pieces[ri];
              if (R.stock <= 0 || R === p || !hostOf(R.t).holes.length) continue;
              const nk = R.id + '|' + p.id;
              if (noFit.has(nk)) continue;
              let found = false, incomplete = false;
              for (const nd of nodesOf(R)) {
                if (nd.pc.t === p.t) continue;
                const H = hostOf(nd.pc.t);
                if (!H.holes.length) continue;
                const kh = khOf(nd.pc), n0 = cutN, r = fitIn(H, kh, nd.pc.fr, p);
                if (cutN !== n0) incomplete = true;
                if (!r) continue;
                found = true;
                const ha = H.holes[r.hi].a;
                if (!best || ha < best.ha) best = { R, nd, r, ha };
              }
              if (!found && !incomplete) noFit.add(nk); // the piece and the host kind never change: a no stays a no
            }
            if (!best) break;
            const { R, nd, r } = best;
            const k = Math.min(R.stock, p.stock);
            const root = withKid(R, nd.path, { p, B: r.B, x: r.x, y: r.y, hole: r.hi });
            root.id = pieces.length; root.stock = k;
            R.stock -= k; p.stock -= k;
            pieces.push(root);
            nPlaced += k;
            added += k; more = true;
            if (budget.n <= 0) break;
          }
          if (budget.n <= 0) break;
        }
        passes++;
        tellAt(step0 + hosts.length + (more ? 0 : 1));
        if (!more || budget.n <= 0) { if (more) cut = true; break; }
      }
      if (budget.n <= 0) cut = true;
      step0 += hosts.length + 1;
      let got = 0;
      for (const pc of pieces) if (pc.filled) got += pc.stock * (pc.area - hostOf(pc.t).B.area);
      if (!top || got > top.got) top = { got, pieces, passes, v };
      } catch (e) {
        if (e !== HOLE_ABORT) throw e;
        dropped = VARIANTS.length - VARIANTS.indexOf(v);
        if (notify) notify({ done: tot, total: tot, parts: nPlaced });
        break;
      }
      }
      stats.holeVariantsDropped = dropped; stats.holeWork = work.used;
      if (!top) return null;
      pieces = top.pieces;
      stats.holesDone = !cut;
      stats.holePasses = top.passes;
      stats.holeArea = top.got; stats.holeVariant = top.v;
      // the poses composed down the tree
      const flat = (pc, angle, flip, x, y, out) => {
        out.push({ t: pc.t, angle, flip, x, y });
        for (const k of pc.kids) {
          const q = memberPose({ angle: k.B.angle, flip: k.B.flip, x: k.x, y: k.y }, angle, flip, x, y);
          flat(k.p, q.angle, q.flip, q.x, q.y, out);
        }
        return out;
      };
      const out = [];
      for (const pc of pieces) if (pc.filled) for (let i = 0; i < pc.stock; i++) out.push(flat(pc, 0, false, 0, 0, []));
      // the real types of identical ones: each member takes the first of its kind with stock left
      const left = cnt.slice();
      for (const tree of out) for (const m of tree) {
        const u = sameOf(m.t).find((x) => left[x] > 0);
        if (u !== undefined) { m.t = u; left[u]--; }
      }
      return out;
    }
    /* The hole fillings per multiset of parts (counts.join(',')): the expensive part of setPlan. One worker makes them and the
     * others are given them (holeTrees / setHoleTrees), so they do not all spend the same time on the same work. They are plain
     * data ([[{t, angle, flip, x, y}, ...], ...], microns), and the rest of setPlan is the same everywhere for the same trees. */
    const holeTreeCache = new Map();
    const holeTrees = (counts) => holeTreeCache.get(counts.join(',')) || null;
    function setHoleTrees(counts, trees) {
      const key = counts.join(',');
      if (Array.isArray(trees) && !planCache.has(key)) holeTreeCache.set(key, trees);
    }
    /* The plan for a multiset of parts: [{t: set type, slots: [part types in member order], k}] */
    function baseBoxArea(t) {
      const b = prep(t,0).bb;
      return (b.maxX-b.minX)*(b.maxY-b.minY);
    }
    // Two edges from tip to tip give the tooth pitch. Count repeated
    // parallel steps, ignoring orientation and the direction of traversal.
    function toothPitch(t) {
      const ring = types[t].rings[0], steps = new Map();
      let pitch = 0, count = 5;
      for (let i=0; i<ring.length; i++) {
        const [x,y] = ring[i], [u,v] = ring[(i+1)%ring.length], [a,b] = ring[(i+2)%ring.length];
        const dx = a-x, dy = b-y, length = Math.hypot(dx,dy);
        if (!length || Math.abs(dx*(v-y)-dy*(u-x)) < 0.1*length*length) continue;
        const key = Math.round(dx*10)+'/'+Math.round(dy*10);
        const n = (steps.get(key)||0)+1;
        steps.set(key,n);
        if (n>count) { count=n; pitch=length; }
      }
      return pitch;
    }
    // Narrow the one-off search to long, similarly sized outlines with space to interlock.
    function complementaryPairs(live, budget) {
      const profiles = live.map(t => {
        const { B, fill } = infoOf(t), b = B.bb;
        const w = b.maxX-b.minX, h = b.maxY-b.minY;
        return { t, fill, pitch:cfg.pitchPairs ? toothPitch(t) : 0, long:Math.max(w,h), short:Math.min(w,h) };
      }).filter(p => p.fill < 0.81 && p.long > 1.6*p.short);
      const trials = [], pairs = [];
      for (const [i,p] of profiles.entries()) for (const q of profiles.slice(i+1)) {
        if (cfg.interlock && (types[p.t].rings[0].length<10 || types[q.t].rings[0].length<10)) continue;
        const ratio = Math.min(p.long,q.long)/Math.max(p.long,q.long);
        const depth = Math.min(p.short,q.short)/Math.max(p.short,q.short);
        const stagger = p.pitch && q.pitch && Math.abs(p.pitch-q.pitch)<0.001*p.pitch &&
          Math.abs(p.long-q.long)>0.5*p.pitch*SCALE;
        if (ratio > 0.78 && depth > 0.6)
          trials.push({ a:p.t, b:q.t, stagger, score:ratio*ratio*depth*Math.sqrt(p.long*q.long) });
      }
      trials.sort((a,b) => Number(!!b.stagger)-Number(!!a.stagger) || b.score-a.score);
      for (const {a,b,stagger} of trials) {
        if (budget.n <= 0) break;
        budget.interlock = cfg.interlock && types[a].rings[0].length>=10 && types[b].rings[0].length>=10;
        const best = bestPair(a,b,budget);
        if (best && best.fill > 0.69)
          pairs.push({ a,b,best,gain:best.fill-Math.max(infoOf(a).fill,infoOf(b).fill)+(stagger ? 1 : 0) });
      }
      if (cfg.interlock) prioritizeLocks(pairs);
      return pairs;
    }
    // Choose disjoint contacts by total depth saved. A strong individual
    // contact can otherwise strand the only useful partner for another rail.
    function prioritizeLocks(pairs) {
      const links=pairs.filter(p=>p.best.saved>0 && [p.a,p.b].every(t=>types[t].rings[0].length>=10));
      const ids=[...new Set(links.flatMap(p=>[p.a,p.b]))];
      if (ids.length>16) {
        for (const p of links) p.gain=p.best.saved;
        return;
      }
      const adj=ids.map(t=>links.filter(p=>p.a===t||p.b===t).map(p=>({
        other:1<<ids.indexOf(t===p.a?p.b:p.a),p
      })));
      const memo=new Map([[0,{score:0,list:[]}]]);
      function solve(mask) {
        if (memo.has(mask)) return memo.get(mask);
        const i=31-Math.clz32(mask), rest=mask^(1<<i);
        let best=solve(rest);
        for(const {other,p} of adj[i]) if(rest&other) {
          const sub=solve(rest^other), score=sub.score+p.best.saved;
          if(score>best.score) best={score,list:[p,...sub.list]};
        }
        memo.set(mask,best);
        return best;
      }
      for (const p of solve((1<<ids.length)-1).list) p.gain+=10;
    }
    // Find open, straight-sided recesses. The sides can terminate in rounded
    // corners, so the back of the recess is measured across the filler slab.
    function pocketSides(ring, swap) {
      const points = swap ? ring.map(([x, y]) => [y, x]) : ring;
      const walls = [];
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i], [u, v] = points[(i + 1) % points.length];
        if (Math.abs(x - u) <= 0.02 && Math.abs(y - v) >= 20) {
          walls.push({ x: (x + u) / 2, lo: Math.min(y, v), hi: Math.max(y, v), dir: Math.sign(v - y) });
        }
      }
      walls.sort((a, b) => (b.hi - b.lo) - (a.hi - a.lo));
      walls.length = Math.min(walls.length, 48);
      const sides = [];
      for (const [i, a] of walls.entries()) for (let j = i + 1; j < walls.length; j++) {
        const b = walls[j], lo = Math.max(a.lo, b.lo), hi = Math.min(a.hi, b.hi);
        const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
        if (a.dir === b.dir || hi - lo < 20 || right - left < 10) continue;
        const mid = (lo + hi) / 2;
        if (Geo.pointInPolygon([(left + right) / 2, mid], points)) continue;
        const blocked = points.some(([x, y], k) => {
          const [u, v] = points[(k + 1) % points.length];
          if ((y > mid) === (v > mid)) return false;
          const at = x + (u - x) * ((mid - y) / (v - y));
          return at > left + 0.02 && at < right - 0.02;
        });
        if (!blocked) sides.push({ left, right, lo, hi, points, swap });
      }
      return sides.sort((a, b) => (b.hi - b.lo) * (b.right - b.left) - (a.hi - a.lo) * (a.right - a.left)).slice(0, 24);
    }

    function pocketBack(points, left, right, dir, gap) {
      let back = -Infinity;
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i], [u, v] = points[(i + 1) % points.length];
        const lo = Math.max(left - gap, Math.min(x, u)), hi = Math.min(right + gap, Math.max(x, u));
        if (lo > hi) continue;
        const reach = p => {
          const d = Math.max(left - p, p - right, 0);
          return Math.sqrt(Math.max(0, gap * gap - d * d));
        };
        if (x === u) {
          back = Math.max(back, Math.max(dir * y, dir * v) + reach(x));
          continue;
        }
        const slope = dir * (v - y) / (u - x);
        const peak = gap * slope / Math.hypot(1, slope);
        const clamp = p => Math.max(lo, Math.min(hi, p));
        for (const p of [lo, hi, clamp(left + Math.min(0, peak)), clamp(right + Math.max(0, peak)), clamp(left), clamp(right)]) {
          back = Math.max(back, dir * y + slope * (p - x) + reach(p));
        }
      }
      return back;
    }

    function pocketAssemblies(cnt, add) {
      const choices = cnt.flatMap((n, t) => n > 0 && t < nT0 && setEligible(t) ? [t] : []);
      const rects = [];
      for (const t of choices) {
        const ring = types[t].rings[0];
        if (ring.length !== 4 || types[t].rings.length !== 1) continue;
        for (const o of plainOris(t)) {
          const { angle, flip } = oris[t][o], a = angle * Math.PI / 180;
          const b = outlineBounds(ring, Math.cos(a), Math.sin(a), flip);
          const w = (b.maxX - b.minX) / SCALE, h = (b.maxY - b.minY) / SCALE;
          if (Math.max(w, h) < 1.8 * Math.min(w, h) || w * h > Math.abs(Geo.area(ring)) * 1.00001) continue;
          rects.push({ t, o, b, w, h });
        }
      }
      if (!rects.length) return;
      const gap = cfg.spacing + 0.003;
      let work = 4000;
      const hosts = choices.filter(t => types[t].rings[0].length >= 8)
        .sort((a, b) => types[b].area - types[a].area).slice(0, 32);
      for (const host of hosts) {
        if (work <= 0) break;
        const ring = types[host].rings[0], parts = [{ t: host, angle: 0, flip: false, x: 0, y: 0 }];
        const placed = [];
        for (const side of [...pocketSides(ring, false), ...pocketSides(ring, true)]) {
          if (placed.length >= 3 || work <= 0) break;
          const { left, right, swap } = side;
          let best;
          for (const r of rects) {
            if (work <= 0) break;
            const short = swap ? r.h : r.w, long = swap ? r.w : r.h;
            if (short >= long || short + 2 * gap > right - left ||
                placed.filter(p => p.t === r.t).length >= cnt[r.t]) continue;
            const off = (left + right - short) / 2;
            const cross = Math.round(off * SCALE - (swap ? r.b.minY : r.b.minX));
            const crossLo = (cross + (swap ? r.b.minY : r.b.minX)) / SCALE;
            work--;
            for (const dir of [-1, 1]) {
              const back = pocketBack(side.points, crossLo, crossLo + short, dir, gap);
              const depth = (dir > 0 ? side.hi : -side.lo) - back;
              if (!Number.isFinite(back) || depth < 0.2 * long || depth > 0.95 * long) continue;
              const along = dir > 0 ? Math.ceil(back * SCALE - (swap ? r.b.minX : r.b.minY)) :
                Math.floor(-back * SCALE - (swap ? r.b.maxX : r.b.maxY));
              const x = swap ? along : cross, y = swap ? cross : along;
              const { b } = r;
              if (placed.some(p => p.x + p.b.maxX + gap * SCALE > x + b.minX &&
                  x + b.maxX + gap * SCALE > p.x + p.b.minX &&
                  p.y + p.b.maxY + gap * SCALE > y + b.minY && y + b.maxY + gap * SCALE > p.y + p.b.minY)) continue;
              const score = depth * short;
              if (!best || score > best.score) best = { ...r, x, y, score };
            }
          }
          if (best) {
            const member = { t: best.t, o: best.o, x: best.x, y: best.y };
            if (makeSet([...parts, member], 1, POCKET_JOIN) !== null) {
              parts.push(member);
              placed.push(best);
            }
          }
        }
        if (!placed.length) continue;
        const st = makeSet(parts, 1, POCKET_JOIN);
        cnt[host]--;
        for (const p of placed) cnt[p.t]--;
        add(st, 1);
        stats.pocketAssemblies = (stats.pocketAssemblies || 0) + 1;
      }
    }

    function setPlan(counts) {
      const key = counts.join(',');
      if (planCache.has(key)) return planCache.get(key);
      const cnt = counts.slice(), plan = [];
      const budget = { n: SET_BUDGET };
      const add = (t, k) => { while (cnt.length <= t) cnt.push(0); cnt[t] += k; };
      const slotsOf = (t) => types[t].members.map((m) => m.t);
      // 1. holes (see holeStage); identical fillings make one set type
      if (cfg.partInPart) {
        // more parts, more holes to try: the budget grows with the number of parts
        // (cfg.fillHoles: no limit, the stage ends when nothing more fits anywhere)
        const nParts = counts.reduce((a, b) => a + b, 0);
        const noLimit = cfg.fillHoles === true;
        const hb = { n: noLimit ? Infinity : cfg.holeBudget > 0 ? HOLE_BUDGET : Math.max(HOLE_BUDGET, 60 * nParts), used: 0 };
        const tb = { n: noLimit ? Infinity : cfg.holeTopBudget > 0 ? cfg.holeTopBudget | 0 : Math.max(3000, 30 * nParts), used: 0 };
        const same = new Map();
        let nBlocks = 0, nIn = 0;
        let trees = holeTreeCache.get(key);
        if (trees) stats.holeShared = true; // made by another worker (setHoleTrees)
        else if (noLimit) { // also the plan of the limited recipe (topped up to the end): the better of the two
          const few = { n: Math.max(HOLE_BUDGET, 60 * nParts), used: 0 };
          const fewTop = { n: Infinity, used: 0 };
          const alt = holeStage(cnt, few, fewTop, holeTell(1, 2, false), false, { plan: 1, of: 2 }), st = { a: stats.holeArea, p: stats.holePasses, v: stats.holeVariant, done: stats.holesDone };
          // the first extra plan costs more than this one (the later ones less: they share its answers); when this one alone took a
          // third of the limit or more, the extras would hardly get anywhere (a job with many kinds of small parts: the plain plan
          // took 110000 there, the first extra did not finish in 150000; the test jobs need 10000 to 16000 and all the extras 110000)
          stats.holeWork1 = stats.holeWork; // = few.used + fewTop.used, heavy checks weighed
          if (3 * stats.holeWork1 < HOLE_WORK) trees = holeStage(cnt, hb, tb, holeTell(2, 2, true), true, { plan: 2, of: 2 });
          else { trees = null; stats.holeVariantsDropped = -1; }
          if (!trees || (alt.length && st.a > stats.holeArea)) { trees = alt; stats.holeArea = st.a; stats.holePasses = st.p; stats.holeVariant = st.v; stats.holesDone = st.done; }
        } else trees = holeStage(cnt, hb, tb, holeTell(1, 1, true), false, { plan: 1, of: 1 });
        holeTreeCache.set(key, trees);
        for (const parts of trees) {
          nBlocks++; nIn += parts.length - 1;
          const sig = JSON.stringify(parts.map((p) => [p.t, Math.round(p.angle * 1000), p.flip ? 1 : 0, p.x, p.y]));
          const g = same.get(sig);
          if (g) g.k++; else same.set(sig, { parts, k: 1 });
        }
        for (const g of same.values()) {
          const st = makeSet(g.parts, 0);
          if (st === null) continue;
          for (const p of g.parts) cnt[p.t] -= g.k;
          add(st, g.k);
        }
        stats.holeBudget = hb.used; stats.holeTopBudget = tb.used;
        stats.holeFill = { blocks: nBlocks, parts: nIn };
        phaseOut({ phase: 'holes', done: true, blocks: nBlocks, parts: nIn });
      }
      phaseOut({ phase: 'sets' });
      if (cfg.pocketAssembly && setsOn) pocketAssemblies(cnt, add);
      // 2. pairs that fill each other's space, then pairs of those (sets of sets)
      for (let round = 0; round < SET_LEVELS && budget.n > 0; round++) {
        const live = [];
        for (let t = 0; t < cnt.length; t++) if (cnt[t] > 0 && setEligible(t) && !types[t].pocketAssembly) live.push(t);
        // the biggest share of the material first; cross pairs among the first few only
        live.sort((x, y) => cnt[y] * infoOf(y).B.area - cnt[x] * infoOf(x).B.area);
        const pairs = cfg.pairSingles ? complementaryPairs(live,budget) : [];
        for (let i = 0; !cfg.pairSingles && i < live.length && budget.n > 0; i++) {
          for (let j = i; j < live.length && budget.n > 0; j++) {
            const a = live[i], b = live[j];
            // pairs of different parts only when both come in numbers: one-offs that happen to fit
            // each other (puzzle pieces) are left to the search, which may need them elsewhere
            if (a === b ? cnt[a] < 2 : (i >= 10 || j >= 10 || cnt[a] < 2 || cnt[b] < 2)) continue;
            if (Math.max(types[a].level || 0, types[b].level || 0) >= SET_LEVELS) continue;
            const r = Math.max(infoOf(a).B.area, infoOf(b).B.area) / Math.max(1, Math.min(infoOf(a).B.area, infoOf(b).B.area));
            if (r > 8) continue;
            // the bigger part is the frame
            const [p, q] = infoOf(a).B.area >= infoOf(b).B.area ? [a, b] : [b, a];
            const best = bestPair(p, q, budget);
            if (best) pairs.push({ a: p, b: q, best, gain: best.fill - Math.max(infoOf(p).fill, infoOf(q).fill) });
          }
        }
        pairs.sort((x, y) => y.gain - x.gain || x.a - y.a || x.b - y.b);
        let made = 0;
        for (const P of pairs) {
          const k = P.a === P.b ? Math.floor(cnt[P.a] / 2) : Math.min(cnt[P.a], cnt[P.b]);
          if (k < 1) continue;
          const st = makeSet([{ t: P.a, o: 0, x: 0, y: 0 }, { t: P.b, o: P.best.o, x: P.best.x, y: P.best.y }], 1 + Math.max(types[P.a].level || 0, types[P.b].level || 0));
          if (st === null) continue;
          cnt[P.a] -= k; cnt[P.b] -= k;
          add(st, k);
          made++;
        }
        if (!made) break;
      }
      // what is left in cnt for set types is what the plan uses: expand to the stored list
      const out = [];
      for (let t = nT0; t < cnt.length; t++) if (cnt[t] > 0) out.push({ t, slots: slotsOf(t), k: cnt[t] });
      planCache.set(key, out);
      phaseOut({ phase: 'sets', done: true, sets: out.reduce((s, g) => s + (types[g.t].level ? g.k : 0), 0), blocks: stats.holeFill ? stats.holeFill.blocks : 0, units: out.reduce((s, g) => s + g.k, 0) });
      stats.sets = out.map((p) => p.k + 'x' + p.slots.length).join(' ');
      return out;
    }
    /* Units to place for an order: sets (members taken in order of appearance, the set goes where
     * its first member is and uses that member's orientation gene) and single parts. */
    function groupUnits(order) {
      if (!setsOn || order.length < 2) return order.slice();
      const counts = new Array(nT0).fill(0);
      for (const it of order) if (it.t < nT0) counts[it.t]++;
      const plan = setPlan(counts);
      if (!plan.length) { stats.setUnits = 0; return order.slice(); }
      const pos = new Map(), byType = new Map();
      order.forEach((it, i) => { pos.set(it, i); if (!byType.has(it.t)) byType.set(it.t, []); byType.get(it.t).push(it); });
      const used = new Set(), units = [];
      let broken = 0;
      for (const g of plan) {
        for (let k = 0; k < g.k; k++) {
          const members = [];
          for (const t of g.slots) { const L = byType.get(t); const it = L && L.shift(); if (!it) break; members.push(it); }
          if (members.length !== g.slots.length) { for (const m of members) byType.get(m.t).unshift(m); break; }
          // a part with its split gene on (GA splitGenes): this set is broken up, its parts go
          // one by one (they are not offered to other sets either)
          // A hole filling (level 0) is a block and is never broken by the gene; a pair that holds fillings
          // breaks up into those blocks (and its loose parts), so a filled host keeps its contents
          const ty = types[g.t];
          if (ty.level && members.some((m) => m.s)) {
            broken++;
            for (const b of ty.blocks || []) {
              const bm = members.slice(b.from, b.from + b.n);
              for (const m of bm) used.add(m);
              let f = bm[0];
              for (const m of bm) if (pos.get(m) < pos.get(f)) f = m;
              units.push({ id: bm[0].id, t: b.t, r: f.r, members: bm, at: pos.get(f) });
            }
            continue;
          }
          for (const m of members) used.add(m);
          let first = members[0];
          for (const m of members) if (pos.get(m) < pos.get(first)) first = m;
          units.push({ id: members[0].id, t: g.t, r: first.r, members, at: pos.get(first) });
        }
      }
      stats.setUnits = units.length;
      for (const it of order) if (!used.has(it)) units.push(Object.assign({ at: pos.get(it) }, it));
      units.sort((a, b) => a.at - b.at);
      units.broken = broken;
      return units;
    }
    // a placed set as its parts (placement records as sheetResult gives them)
    function explode(p) {
      return p.members.map((it, i) => {
        const m = types[p.t].members[i];
        const q = memberPose(m, p.prep.angle, p.prep.flip, p.x, p.y);
        let r = -1;
        for (let o = 0; o < nOri[m.t]; o++) { const x = oris[m.t][o]; if (x.flip === q.flip && Math.abs(canonAngle(m.t, x.angle) - canonAngle(m.t, q.angle)) < 1e-6) { r = o; break; } }
        // g*: the set this part belongs to (first member's id, set type here and by name (sig), its pose, member index), so
        // compaction can move the set as one piece
        return { id: it.id, t: m.t, angle: q.angle, flip: q.flip, r, xi: q.x, yi: q.y, g: p.members[0].id, gt: p.t, gs: types[p.t].sig, ga: p.prep.angle, gf: p.prep.flip, gx: p.x, gy: p.y, gi: i };
      });
    }

    /* Evaluate one individual. order: [{id, t, r}] ; returns layout + fitness */
    /* ---------- The layout as drawn (data.seeds) ----------
     * A file's parts often come already packed (a tight arrangement the search would hardly find
     * again by itself). data.seeds: [{members: [{id, t, x, y, a?}]}], one block per file: instance id,
     * part type and where the part was drawn (its local frame turned by a degrees, then moved by x, y mm). With
     * evaluate(..., seed = true) the blocks go on the first sheet first, as drawn: the whole block
     * moved into the sheet's bottom-left corner (also tried turned by 90/270/180 degrees, the one
     * that keeps the most parts on the sheet wins). Every part whose drawn spot is free gets it;
     * the others (spot off the sheet, in a no-cut zone, spacing larger than the drawn gaps) and
     * all other parts are nested as usual around them. */
    const seedBlocks = (data.seeds || []).filter((b) => b && b.members && b.members.length);
    const seedIds = new Set();
    for (const b of seedBlocks) for (const m of b.members) seedIds.add(m.id);
    // microns: parts drawn exactly at the spacing should touch, but the grown outlines are a little
    // bigger than the true offset (round corners, simplification: never smaller), so their NFPs
    // overlap by up to ~65 microns there (tetris pieces drawn 2.000 mm apart, spacing 2). A drawn
    // spot that close to free counts as free: the drawing itself keeps the spacing.
    const SEED_TOL = 100;
    // is pt in the region (clip output: outer rings and holes by orientation), or within tol of it?
    function seedSpot(region, pt, tol) {
      tol = tol === undefined ? SEED_TOL : tol;
      let w = 0;
      for (const p of region) {
        const r = CL.Clipper.PointInPolygon(pt, p);
        if (r === -1) return pt;
        if (r === 1) w += CL.Clipper.Orientation(p) ? 1 : -1;
      }
      if (w > 0) return pt;
      let best = null, bd = tol * tol;
      for (const p of region) for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length], dx = b.X - a.X, dy = b.Y - a.Y, L = dx * dx + dy * dy;
        let s = L ? ((pt.X - a.X) * dx + (pt.Y - a.Y) * dy) / L : 0;
        s = Math.max(0, Math.min(1, s));
        const q = { X: Math.round(a.X + s * dx), Y: Math.round(a.Y + s * dy) }, d = (q.X - pt.X) ** 2 + (q.Y - pt.Y) ** 2;
        if (d <= bd) { bd = d; best = q; }
      }
      return best;
    }
    // B at pt clear of every placed part: pt is outside each one's NFP, or inside by at most
    // SEED_TOL. Per part, not against the union: a part drawn in a pocket between three others is
    // a hair inside all three, and the union leaves no free spot there at all.
    function seedClear(ss, B, pt, tol) {
      tol = tol === undefined ? SEED_TOL : tol;
      for (const P of ss.placed) {
        const A = P.prep;
        if (pt.X < A.bb.minX - B.bb.maxX + P.x - tol || pt.X > A.bb.maxX - B.bb.minX + P.x + tol ||
            pt.Y < A.bb.minY - B.bb.maxY + P.y - tol || pt.Y > A.bb.maxY - B.bb.minY + P.y + tol) continue;
        const n = nfp(A, B), q = { X: pt.X - P.x, Y: pt.Y - P.y };
        let w = 0;
        for (const r of n) if (CL.Clipper.PointInPolygon(q, r) === 1) w += CL.Clipper.Orientation(r) ? 1 : -1;
        if (w <= 0) continue;
        let d = Infinity;
        for (const r of n) for (let i = 0; i < r.length && d > tol; i++) {
          const a = r[i], b = r[(i + 1) % r.length], dx = b.X - a.X, dy = b.Y - a.Y, L = dx * dx + dy * dy;
          let s = L ? ((q.X - a.X) * dx + (q.Y - a.Y) * dy) / L : 0;
          s = Math.max(0, Math.min(1, s));
          d = Math.min(d, Math.hypot(q.X - a.X - s * dx, q.Y - a.Y - s * dy));
        }
        if (d > tol) return false;
      }
      return true;
    }
    // place the pending seeded instances (Map id -> order item) on ss; returns the ids placed
    function seedPlace(ss, pending) {
      const done = new Set();
      for (const blk of seedBlocks) {
        const mem = blk.members.filter((m) => pending.has(m.id));
        if (!mem.length) continue;
        let pick = null;
        for (const A of [0, 90, 270, 180]) {
          const poses = [];
          let dx = -Infinity, dy = -Infinity;
          for (const m of mem) {
            if (!grainOk(m.t, ss.si, A + (m.a || 0), false)) continue;
            const q = memberPose({ angle: m.a || 0, flip: false, x: Math.round(m.x * SCALE), y: Math.round(m.y * SCALE) }, A, false, 0, 0);
            const B = prepFor(m.t, ss.si, q.angle, false);
            const inner = ifp(ss.si, B);
            if (!inner.length) continue;
            poses.push({ m, B, x: q.x, y: q.y, inner });
            dx = Math.max(dx, inner.bb.minX - q.x); dy = Math.max(dy, inner.bb.minY - q.y);
          }
          if (!poses.length) continue;
          let fits = 0;
          for (const p of poses) { p.x += dx; p.y += dy; if (seedSpot(p.inner, { X: p.x, Y: p.y })) fits++; }
          if (!pick || fits > pick.fits) pick = { fits, poses };
          if (fits === mem.length) break;
        }
        if (!pick) continue;
        // bottom-left first, so the parts already placed are the ones the next part was drawn against
        pick.poses.sort((u, v) => (u.x + u.y) - (v.x + v.y));
        for (const p of pick.poses) {
          if (p.B.area > ss.free + EPS) continue;
          const at = seedSpot(p.inner, { X: p.x, Y: p.y });
          if (!at || !seedClear(ss, p.B, at)) continue;
          addPlaced(ss, p.m.id, p.m.t, p.B, at.X, at.Y);
          done.add(p.m.id);
        }
      }
      stats.seeded = done.size;
      return done;
    }

    /* ---------- Patterns (cfg.patterns, true shape only) ----------
     * Humans tile repeated parts in a periodic pattern: circles on a grid with a star in every gap,
     * rows of interlocking parts. patterns() finds such lattices from the part shapes alone (never the
     * drawn layout, see data.seeds above) and returns candidates [{name, density, place: [{t, angle,
     * flip, x, y}], info}]: x, y are integer microns, the pose convention of addPlaced, on the first
     * sheet of the queue. evaluate(..., pat) puts candidate pat on the first sheet before anything
     * else; the GA (ga.js) starts with one individual per candidate.
     *
     * Work in grown shapes (prep), so "not overlapping" is the NFP clearance placeOne uses:
     * 1. clusters: one type in a few orientations, or a pair of types (B against A at the positions of
     *    the NFP with the longest contact). A cluster is a fixed set of relative poses.
     * 2. the lattice of a cluster: N = the translations d where cluster + d overlaps the cluster (the
     *    union of the member NFPs moved by the pose differences). A basis (v1, v2) of smallest cell
     *    area with every i v1 + j v2 (|i|, |j| <= 2, not both 0) outside N's interior.
     * 3. the lattice laid over the sheet at 37 offsets; a cluster member goes where its reference
     *    point is in the inner-fit region; no more copies per type than there are. Best placed area wins.
     * Only counts and shapes decide, no clock, no randomness: every worker finds the same candidates
     * (unless the time budget runs out: then the later, lower-ranked ones are missing). data.counts
     * (copies per type) is needed; without it there are no candidates. */
    const patCache = new Map();
    // candidates found elsewhere (the app's first worker): data.patterns = {si, list}, or setPatterns(si, list). The
    // finders stop at their time budget, so a busier worker could find fewer or other candidates and an eval's pat
    // index would then mean another pattern; with the list handed over every worker uses the same ones.
    function setPatterns(si, list) { if (Array.isArray(list)) patCache.set(si == null ? 0 : si, list); }
    if (data.patterns) setPatterns(data.patterns.si, data.patterns.list);
    const patCounts = (data.counts || types.map((ty) => ty.qty || 0)).slice();
    const PAT_MIN_COPIES = 4, PAT_MIN_DENSITY = 0.70;
    function patterns(budgetMs, si0) {
      si0 = si0 === undefined || si0 === null ? 0 : si0;
      const hit = patCache.get(si0);
      if (hit) return hit;
      let res = [];
      const t0 = Date.now();
      if (cfg.patterns !== false && cfg.trueShape && sheets[si0] && patCounts.some((n) => n > 0)) {
        const budget = budgetMs > 0 ? +budgetMs : (cfg.patternMs > 0 ? +cfg.patternMs : 2500);
        try {
          // the two exact constructions first (a third of the budget each, null at once when they do not apply),
          // then the lattice finder with what is left (at least a third); lattice candidates first in the list,
          // and an exact one is always kept (3 candidates at most)
          const ex = exactPatterns(si0, budget / 3);
          let lat = [];
          if (patCounts.some((n, t) => t < nT0 && n >= PAT_MIN_COPIES)) lat = findPatterns(si0, Date.now(), Math.max(budget / 3, budget - (Date.now() - t0)));
          res = lat.slice(0, 3 - ex.length).concat(ex);
        } catch (e) { stats.patternErr = String(e && e.stack || e); res = []; }
      }
      stats.patternMs = (stats.patternMs || 0) + Date.now() - t0;
      patCache.set(si0, res);
      return res;
    }
    // is the integer point strictly inside the region (outer rings positive, holes negative)? On the boundary: no.
    function makeInside(rings) {
      const info = rings.map((r) => ({ r, bb: pathsBBox([r]), pos: CL.Clipper.Orientation(r) }));
      const bb = pathsBBox(rings);
      return (x, y) => {
        if (x <= bb.minX || x >= bb.maxX || y <= bb.minY || y >= bb.maxY) return false;
        const pt = { X: x, Y: y };
        let w = 0;
        for (const o of info) {
          if (x < o.bb.minX || x > o.bb.maxX || y < o.bb.minY || y > o.bb.maxY) continue;
          const r = CL.Clipper.PointInPolygon(pt, o.r);
          if (r === -1) return false;
          if (r === 1) w += o.pos ? 1 : -1;
        }
        return w > 0;
      };
    }
    // the point is in the region or on its boundary (ifp regions: the pose is allowed)
    function inRegion(region, x, y) {
      const pt = { X: x, Y: y };
      let w = 0;
      for (const p of region) {
        const r = CL.Clipper.PointInPolygon(pt, p);
        if (r === -1) return true;
        if (r === 1) w += CL.Clipper.Orientation(p) ? 1 : -1;
      }
      return w > 0;
    }
    // Lagrange-Gauss reduction of a lattice basis (integers stay integers); returns [u1, u2] with cross > 0
    function reduceBasis(a, b) {
      a = a.slice(); b = b.slice();
      const l2 = (v) => v[0] * v[0] + v[1] * v[1];
      for (let it = 0; it < 60; it++) {
        if (l2(b) < l2(a)) { const t = a; a = b; b = t; }
        const m = Math.round((a[0] * b[0] + a[1] * b[1]) / l2(a));
        if (!m) break;
        b = [b[0] - m * a[0], b[1] - m * a[1]];
      }
      if (a[0] * b[1] - a[1] * b[0] < 0) b = [-b[0], -b[1]];
      return [a, b];
    }
    // orientations (list indices) of type t on sheet si worth trying: the base ones first, at most max,
    // and only those that fit the sheet at all
    function patOris(t, si, max) {
      const base = [], extra = [];
      for (const o of allowedOn(t, si)) { if (!ifp(si, prep(t, o)).length) continue; (oris[t][o].extra || oris[t][o].edge ? extra : base).push(o); }
      return (base.length ? base : extra).slice(0, max);
    }
    // the region N of a cluster (members [{B, x, y}]): translations d where cluster + d overlaps the
    // cluster. Outer rings only (no part-in-part between cells), simplified outward. Candidate
    // vectors come from its boundary (rings); they are tested against the region 2 microns smaller
    // (test), so that boundary points rounded to integers still count as outside.
    function clusterN(mem) {
      let rings = [];
      for (const a of mem) for (const b of mem) {
        const dx = a.x - b.x, dy = a.y - b.y;
        for (const r of nfp(a.B, b.B)) if (CL.Clipper.Orientation(r)) rings.push(translatePath(r, dx, dy));
      }
      const outer = (paths) => paths.filter((r) => r.length > 2 && CL.Clipper.Orientation(r) && pathArea(r) > 0);
      rings = outer(clip(rings, null, CL.ClipType.ctUnion));
      const ptol = cfg.tolerance * SCALE / 2;
      if (ptol > 0) rings = outer(clip(rings.map((r) => simplifyOneSided(r, ptol, true)), null, CL.ClipType.ctUnion));
      return rings.length ? { rings, test: outer(offsetPaths(rings, -2)) } : null;
    }
    // farthest crossing of the ray from the origin in direction (ux, uy) with the rings (0: none)
    function rayFar(rings, ux, uy) {
      let best = 0;
      for (const r of rings) for (let i = 0, n = r.length; i < n; i++) {
        const a = r[i], b = r[(i + 1) % n], ex = b.X - a.X, ey = b.Y - a.Y;
        const den = ux * ey - uy * ex;
        if (!den) continue;
        const s = (a.X * uy - a.Y * ux) / den, t = (a.X * ey - a.Y * ex) / den;
        if (s >= 0 && s <= 1 && t > best) best = t;
      }
      return best;
    }
    // the lattices of a cluster, best three: [{u1, u2, area, rect}]
    function clusterLattices(mem, deadline) {
      const N = clusterN(mem);
      if (!N || !N.test.length) return [];
      const rings = N.rings, inN = makeInside(N.test);
      const cand = new Map();
      const add = (x, y) => {
        x = Math.round(x); y = Math.round(y);
        if (!x && !y) return;
        if (y < 0 || (y === 0 && x < 0)) { x = -x; y = -y; } // v and -v are the same lattice
        cand.set(x + ',' + y, [x, y]);
      };
      for (const r of rings) for (const q of r) add(q.X, q.Y);
      const axis = [];
      for (let k = 0; k < 72; k++) {
        const a = k * 5, ux = a % 90 === 0 ? [1, 0, -1, 0][a / 90 % 4] : Math.cos(a * Math.PI / 180), uy = a % 90 === 0 ? [0, 1, 0, -1][a / 90 % 4] : Math.sin(a * Math.PI / 180);
        const f = rayFar(rings, ux, uy);
        if (f > 0) { add(f * ux, f * uy); if (a % 90 === 0) axis.push([Math.round(f * ux), Math.round(f * uy)]); }
      }
      const ok1 = (v) => !inN(v[0], v[1]) && !inN(2 * v[0], 2 * v[1]) && !inN(3 * v[0], 3 * v[1]);
      const len2 = (v) => v[0] * v[0] + v[1] * v[1];
      let list = [...cand.values()].filter(ok1).sort((p, q) => len2(p) - len2(q) || p[0] - q[0] || p[1] - q[1]);
      const V1 = 18; // the shortest ones (a lattice's shortest vector is among the shortest touching translations) and the axes
      const take = list.slice(0, V1);
      for (const v of axis) { const c = [Math.abs(v[0]), Math.abs(v[1])]; if (ok1(c) && !take.some((q) => q[0] === c[0] && q[1] === c[1])) take.push(c); }
      const order = [[1, 0], [0, 1], [1, 1], [1, -1], [2, 1], [1, 2], [2, -1], [1, -2], [2, 0], [0, 2], [2, 2], [2, -2]];
      const full = [];
      for (const [i, j] of order) { full.push([i, j]); full.push([-i, -j]); }
      const valid = (u1, u2) => {
        for (const [i, j] of full) if (inN(i * u1[0] + j * u2[0], i * u1[1] + j * u2[1])) return false;
        return true;
      };
      const out = [], seen = new Set();
      for (const v1 of take) {
        if (Date.now() > deadline) break;
        const copies = [];
        for (let k = -2; k <= 2; k++) for (const r of rings) copies.push(translatePath(r, k * v1[0], k * v1[1]));
        const U = clip(copies, null, CL.ClipType.ctUnion);
        const c2 = [];
        for (const r of U) for (const q of r) { const cr = v1[0] * q.Y - v1[1] * q.X; if (cr > 0) c2.push([q.X, q.Y, cr]); }
        for (const a of axis) { const cr = v1[0] * a[1] - v1[1] * a[0]; if (cr > 0) c2.push([a[0], a[1], cr]); }
        c2.sort((p, q) => p[2] - q[2] || len2(p) - len2(q) || p[0] - q[0] || p[1] - q[1]);
        const done = new Set();
        let tried = 0;
        for (const c of c2) {
          const key = c[0] + ',' + c[1];
          if (done.has(key)) continue;
          done.add(key);
          if (++tried > 200) break;
          const [u1, u2] = reduceBasis(v1, [c[0], c[1]]);
          if (!valid(u1, u2)) continue;
          // the same lattice again (other v1 led to it): the three shortest vectors tell
          const vs = [u1, u2, [u1[0] + u2[0], u1[1] + u2[1]], [u1[0] - u2[0], u1[1] - u2[1]]].map((v) => (v[1] < 0 || (v[1] === 0 && v[0] < 0) ? [-v[0], -v[1]] : v)).sort((p, q) => len2(p) - len2(q) || p[0] - q[0]);
          const sig = vs.slice(0, 3).map((v) => Math.round(v[0] / 20) + ',' + Math.round(v[1] / 20)).join(';');
          if (!seen.has(sig)) {
            seen.add(sig);
            const rect = (!u1[0] && !u2[1]) || (!u1[1] && !u2[0]) || (Math.abs(u1[0]) <= 1 && Math.abs(u2[1]) <= 1) || (Math.abs(u1[1]) <= 1 && Math.abs(u2[0]) <= 1);
            out.push({ u1, u2, area: u1[0] * u2[1] - u1[1] * u2[0], rect, dev: axisDev(u1) });
          }
          break; // the smallest cell for this v1
        }
      }
      return rankLattices(out).slice(0, 3);
    }
    // degrees between a vector and the nearest axis
    function axisDev(v) { const a = Math.abs(Math.atan2(v[1], v[0]) * 180 / Math.PI) % 90; return Math.min(a, 90 - a); }
    // smallest cell first; cells within 0.5% count as equal, then the rectangular ones (the sheet is
    // rectangular) and the ones whose shortest vector lies nearest to an axis come first; a rectangular
    // lattice counts 1% smaller, so it wins when it is within 1% of the best
    function rankLattices(L) {
      const k = (l) => Math.round(Math.log(l.area * (l.rect ? 0.99 : 1)) / Math.log(1.005));
      return L.slice().sort((p, q) => k(p) - k(q) || (q.rect ? 1 : 0) - (p.rect ? 1 : 0) || Math.round(p.dev) - Math.round(q.dev) || p.area - q.area || p.u1[0] - q.u1[0] || p.u1[1] - q.u1[1]);
    }
    /* B (at the origin of the cluster) against A: the contact of B's outline with A's outline, in
     * microns of B's outline within 0.5 mm of A, for B moved to every position in pos. */
    function contactScorer(A, B) {
      const segs = [];
      for (const r of A.rings) for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; segs.push(a.X, a.Y, b.X, b.Y); }
      const th = 500 * 1 + EPS, th2 = th * th, ab = A.bb;
      const samples = []; // B's outline, an end of an edge or a point every <= 5 mm, with the outline it stands for
      const R = B.rings[0];
      for (let i = 0, n = R.length; i < n; i++) {
        const a = R[i], b = R[(i + 1) % n], len = Math.hypot(b.X - a.X, b.Y - a.Y), k = Math.max(1, Math.ceil(len / (5 * SCALE)));
        for (let s = 0; s < k; s++) samples.push({ x: a.X + (b.X - a.X) * s / k, y: a.Y + (b.Y - a.Y) * s / k, w: len / k });
      }
      return (vx, vy) => {
        let sum = 0;
        for (const q of samples) {
          const x = q.x + vx, y = q.y + vy;
          if (x < ab.minX - th || x > ab.maxX + th || y < ab.minY - th || y > ab.maxY + th) continue;
          for (let i = 0; i < segs.length; i += 4) {
            const ax = segs[i], ay = segs[i + 1], dx = segs[i + 2] - ax, dy = segs[i + 3] - ay, l = dx * dx + dy * dy;
            let s = l ? ((x - ax) * dx + (y - ay) * dy) / l : 0;
            s = s < 0 ? 0 : s > 1 ? 1 : s;
            const ex = ax + s * dx - x, ey = ay + s * dy - y;
            if (ex * ex + ey * ey <= th2) { sum += q.w; break; }
          }
        }
        return sum;
      };
    }
    /* Exact constructions on the job (types, sheets, counts, cfg): Polyomino.solve (rectilinear parts on a
     * common grid, exact cover) and RingPattern.solve (pinwheel on a rotationally symmetric sheet). Their
     * poses are the engine's; ring angles are arbitrary (r = -1 placements, as edge matching makes).
     * No 4-copy rule and no greedy gate: the constructions are exact. Instance ids are dropped. */
    function exactPatterns(si, ms) {
      const out = [];
      const instances = [];
      for (let t = 0; t < nT0; t++) for (let k = 0; k < (patCounts[t] || 0); k++) instances.push({ id: instances.length, t });
      if (!instances.length) return out;
      const job = {
        types: types.slice(0, nT0).map((ty) => ({ rings: ty.rings, orient: ty.orient })), sheets, instances,
        cfg: Object.assign({}, cfg, { allowMirror: types.slice(0, nT0).some((ty) => ty.orient && ty.orient.flip) }),
      };
      const sheetArea = prepSheet(si).area / (SCALE * SCALE);
      for (const [name, mod] of [['grid-solve', Polyo], ['ring', RingP]]) {
        if (!mod || !mod.solve) continue;
        let r = null, use = job;
        if (mod === RingP) { // (a ring turns its parts to any angle: only parts that may turn freely)
          use = Object.assign({}, job, { instances: nRot >= 4 ? instances.filter((i) => GAh.freeTurn(types[i.t].orient)) : [] });
          if (!use.instances.length) continue;
        }
        try { r = mod.solve(use, { budgetMs: ms, sheetIndex: si }); } catch (e) { stats.patternErr = (stats.patternErr || '') + name + ': ' + String(e && e.stack || e); }
        if (!r || !r.place || !r.place.length) continue;
        if (r.place.some((q) => q.flip && !(types[q.t].orient && types[q.t].orient.flip))) continue; // (mirrored without permission)
        const place = r.place.map((q) => ({ t: q.t, angle: q.angle, flip: !!q.flip, x: Math.round(q.x), y: Math.round(q.y) }));
        const area = place.reduce((a, q) => a + (types[q.t].area || 0), 0);
        out.push({ name, density: sheetArea ? area / sheetArea : 0, place, info: { exact: true, area } });
      }
      return out;
    }
    function findPatterns(si, t0, budget) {
      const S = prepSheet(si);
      if (!S.rings.length) return [];
      const tContact = t0 + budget * 0.3, tLattice = t0 + budget * 0.8, tEnd = t0 + budget;
      const cnt = patCounts, mm2 = (t) => types[t].area || 0;
      const elig = [];
      for (let t = 0; t < nT0; t++) if (cnt[t] >= PAT_MIN_COPIES && !types[t].members && patOris(t, si, 1).length) elig.push(t);
      if (!elig.length) return [];
      elig.sort((a, b) => cnt[b] * mm2(b) - cnt[a] * mm2(a) || a - b);
      const mem1 = (t, o, x, y) => { const B = prep(t, o); return { t, o, B, x, y, inner: ifp(si, B) }; };
      // 1. clusters: single types in up to 4 orientations first, then pairs
      const clusters = [];
      for (const t of elig) for (const o of patOris(t, si, 4)) clusters.push({ mem: [mem1(t, o, 0, 0)] });
      const pairs = [];
      for (let i = 0; i < elig.length; i++) for (let j = i + 1; j < elig.length; j++) {
        const [a, b] = mm2(elig[i]) >= mm2(elig[j]) ? [elig[i], elig[j]] : [elig[j], elig[i]]; // the bigger part is the frame
        pairs.push({ a, b, mat: cnt[a] * mm2(a) + cnt[b] * mm2(b) });
      }
      pairs.sort((p, q) => q.mat - p.mat || p.a - q.a || p.b - q.b);
      for (const P of pairs.slice(0, 6)) {
        if (Date.now() > tContact) break;
        const found = [];
        for (const oa of patOris(P.a, si, 2)) for (const ob of patOris(P.b, si, 2)) {
          const A = prep(P.a, oa), B = prep(P.b, ob);
          const verts = [], seen = new Set();
          for (const r of nfp(A, B)) if (CL.Clipper.Orientation(r)) for (const q of r) { const k = q.X + ',' + q.Y; if (!seen.has(k)) { seen.add(k); verts.push(q); } }
          const step = Math.max(1, Math.ceil(verts.length / 300));
          const score = contactScorer(A, B);
          const sep = 0.05 * Math.max(A.bb.maxX - A.bb.minX, A.bb.maxY - A.bb.minY);
          const here = [];
          for (let k = 0; k < verts.length; k += step) here.push({ oa, ob, x: verts[k].X, y: verts[k].Y, s: score(verts[k].X, verts[k].Y) });
          here.sort((p, q) => q.s - p.s || p.x - q.x || p.y - q.y);
          const keep = [];
          for (const c of here) {
            if (keep.length >= 6 || !(c.s > 0)) break;
            // other pockets only: not next to a position already kept, not the mirror image of one (equal contact)
            if (keep.some((k) => Math.hypot(k.x - c.x, k.y - c.y) < sep || Math.abs(k.s - c.s) <= 0.002 * k.s)) continue;
            keep.push(c);
          }
          for (const c of keep) found.push(c);
        }
        found.sort((p, q) => q.s - p.s || p.oa - q.oa || p.ob - q.ob || p.x - q.x || p.y - q.y);
        for (const c of found.slice(0, 6)) clusters.push({ mem: [mem1(P.a, c.oa, 0, 0), mem1(P.b, c.ob, c.x, c.y)], contact: c.s });
      }
      // 2. lattices
      const lats = [];
      for (const cl of clusters) {
        if (Date.now() > tLattice) break;
        const area = cl.mem.reduce((s, m) => s + mm2(m.t), 0) * SCALE * SCALE;
        for (const L of clusterLattices(cl.mem, tLattice)) {
          L.density = area / L.area;
          if (L.density >= PAT_MIN_DENSITY) lats.push(Object.assign({ cl }, L));
        }
      }
      // (a candidate must beat what the plain greedy placement gets from the same parts; a density
      // of 70% is the cheap proxy for that: no evaluate per candidate, the GA compares for real)
      const best = lats.slice().sort((p, q) => {
        const k = (l) => Math.round(Math.log(l.density * (l.rect ? 1.01 : 1)) / Math.log(1.005));
        return k(q) - k(p) || (q.rect ? 1 : 0) - (p.rect ? 1 : 0) || Math.round(p.dev) - Math.round(q.dev) || q.density - p.density || p.u1[0] - q.u1[0] || p.u1[1] - q.u1[1];
      }).slice(0, 4);
      // 3. on the sheet
      const dir = cfg.placement === 'gravity-y' ? (b, x, y) => y + b.bb.minY : cfg.placement === 'box' ? (b, x, y) => x + y + b.bb.minX + b.bb.minY : (b, x, y) => x + b.bb.minX;
      const cands = [];
      for (const L of best) {
        const real = [];
        const [u1, u2] = [L.u1, L.u2], det = L.area, mem = L.cl.mem;
        // where a lattice point p can be: the member's pose p + (x, y) inside its inner-fit region's box
        const r = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (const m of mem) {
          if (!m.inner.length) continue;
          const b = m.inner.bb;
          r.minX = Math.min(r.minX, b.minX - m.x); r.maxX = Math.max(r.maxX, b.maxX - m.x);
          r.minY = Math.min(r.minY, b.minY - m.y); r.maxY = Math.max(r.maxY, b.maxY - m.y);
        }
        if (!isFinite(r.minX)) continue;
        // offsets that line the cluster up with the sheet edges, first (they win ties in placed area): a
        // member's box flush with the usable area, or its centre on the edge (a half star then fits
        // against the edge between the parts of the border), per axis, for the min and the max edge;
        // and the cluster's box in the corner. Then a 6 x 6 grid over the cell.
        const ax = [[], [], [], []], ay = [[], [], [], []]; // centre on the min edge, on the max edge, flush at min, flush at max
        for (const m of mem) {
          if (!m.inner.length) continue;
          const b = m.B.bb, cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
          ax[0].push(S.bb.minX - cx - m.x); ax[1].push(S.bb.maxX - cx - m.x); ax[2].push(S.bb.minX - b.minX - m.x); ax[3].push(S.bb.maxX - b.maxX - m.x);
          ay[0].push(S.bb.minY - cy - m.y); ay[1].push(S.bb.maxY - cy - m.y); ay[2].push(S.bb.minY - b.minY - m.y); ay[3].push(S.bb.maxY - b.maxY - m.y);
        }
        let ox0 = -Infinity, oy0 = -Infinity;
        for (const m of mem) { ox0 = Math.max(ox0, S.bb.minX - m.B.bb.minX - m.x); oy0 = Math.max(oy0, S.bb.minY - m.B.bb.minY - m.y); }
        const offs = [], seenO = new Set();
        const addO = (x, y) => { const o = [Math.round(x), Math.round(y)], k = o[0] + ',' + o[1]; if (!seenO.has(k)) { seenO.add(k); offs.push(o); } };
        for (const X of [].concat(...ax)) for (const Y of [].concat(...ay)) addO(X, Y);
        addO(ox0, oy0);
        for (let a = 0; a < 6; a++) for (let b = 0; b < 6; b++) offs.push([Math.round((a * u1[0] + b * u2[0]) / 6), Math.round((a * u1[1] + b * u2[1]) / 6)]);
        for (const o of offs) {
          if (Date.now() > tEnd) break;
          const c = [[r.minX, r.minY], [r.maxX, r.minY], [r.maxX, r.maxY], [r.minX, r.maxY]].map(([x, y]) => { const dx = x - o[0], dy = y - o[1]; return [(u2[1] * dx - u2[0] * dy) / det, (-u1[1] * dx + u1[0] * dy) / det]; });
          const i0 = Math.floor(Math.min(...c.map((q) => q[0]))), i1 = Math.ceil(Math.max(...c.map((q) => q[0])));
          const j0 = Math.floor(Math.min(...c.map((q) => q[1]))), j1 = Math.ceil(Math.max(...c.map((q) => q[1])));
          if ((i1 - i0 + 1) * (j1 - j0 + 1) > 6000) break;
          const ent = [];
          for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
            const px = o[0] + i * u1[0] + j * u2[0], py = o[1] + i * u1[1] + j * u2[1];
            for (const m of mem) {
              if (!m.inner.length) continue;
              const x = px + m.x, y = py + m.y, b = m.inner.bb;
              if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY || !inRegion(m.inner, x, y)) continue;
              ent.push({ m, x, y, k: dir(m.B, x, y) });
            }
          }
          // no more copies than there are: the ones that suit the placement direction
          ent.sort((p, q) => p.k - q.k || p.x - q.x || p.y - q.y);
          const used = new Map(), place = [];
          let area = 0;
          for (const e of ent) {
            const n = used.get(e.m.t) || 0;
            if (n >= cnt[e.m.t]) continue;
            used.set(e.m.t, n + 1);
            place.push({ t: e.m.t, angle: e.m.B.angle, flip: e.m.B.flip, x: e.x, y: e.y });
            area += mm2(e.m.t);
          }
          if (place.length >= PAT_MIN_COPIES) real.push({ area, place });
        }
        // the best two offsets of this lattice
        const seen = new Set();
        real.sort((p, q) => q.area - p.area);
        for (const x of real) {
          // two offsets that place the same parts (equal area and count) are one candidate; the second
          // one is the best that differs in area, so the GA gets an alternative, not a twin
          const sig = x.place.map((p) => p.t + ':' + p.x + ':' + p.y).sort().join('|'), like = Math.round(x.area) + '/' + x.place.length;
          if (seen.has(like)) continue;
          seen.add(like);
          if (seen.size > 2) break;
          cands.push({ L, area: x.area, place: x.place, sig });
        }
      }
      cands.sort((p, q) => q.area - p.area || q.L.density - p.L.density);
      const out = [], sigs = new Set();
      for (const c of cands) {
        // the same lattice and the same parts placed again (the mirror image of a cluster): once
        const same = [Math.round(c.L.area / 1e4), Math.round(c.area), c.place.length].join('/');
        if (sigs.has(c.sig) || sigs.has(same)) continue;
        sigs.add(c.sig); sigs.add(same);
        const L = c.L, mmv = (v) => [Math.round(v[0]) / SCALE, Math.round(v[1]) / SCALE];
        const cluster = L.cl.mem.map((m) => ({ t: m.t, angle: m.B.angle, flip: m.B.flip, x: m.x, y: m.y }));
        out.push({
          name: cluster.map((m) => 't' + m.t + '@' + m.angle + (m.flip ? 'm' : '')).join('+') + ' lattice ' + mmv(L.u1).map((v) => v.toFixed(1)).join(',') + ' / ' + mmv(L.u2).map((v) => v.toFixed(1)).join(','),
          density: L.density,
          place: c.place,
          info: { cluster, v1: mmv(L.u1), v2: mmv(L.u2), cell: L.area / (SCALE * SCALE), rect: L.rect, area: c.area, contact: L.cl.contact },
        });
        if (out.length >= 6) break;
      }
      // A candidate counts only when its placed area is at least 1.05 x what a quick greedy placement of
      // the same parts gets on this sheet (evaluate on just those parts, largest first: sets, snug and
      // lookahead included). Density alone lets weak lattices through (a 45 degree lattice of 8 gussets
      // that plain nesting beats); the cost is one evaluate per distinct set of parts (~0.4 s for the
      // 41-part circle pattern). Candidates not checked before the budget ends are dropped.
      const greedy = new Map(), kept = [];
      for (const c of out) {
        if (kept.length >= 3 || Date.now() > tEnd) break;
        const need = new Map();
        for (const e of c.place) need.set(e.t, (need.get(e.t) || 0) + 1);
        const key = [...need].sort((a, b) => a[0] - b[0]).map((x) => x.join('x')).join(',');
        let g = greedy.get(key);
        if (g === undefined) {
          const order = [];
          for (const t of [...need.keys()].sort((a, b) => mm2(b) - mm2(a) || a - b)) for (let k = 0; k < need.get(t); k++) order.push({ id: order.length, t, r: 0 });
          g = 0;
          for (const sh of evaluate(order, [si]).sheets) for (const pl of sh.placements) g += mm2(pl.t);
          greedy.set(key, g);
        }
        c.info.greedy = g;
        if (c.info.area >= 1.05 * g) kept.push(c);
      }
      stats.patternRejected = out.length - kept.length;
      return kept;
    }

    // put pattern candidate PL on sheet state ss: entry k takes the first unused instance of its type
    // in the order; it goes exactly at its spot when that is inside the sheet and clear of what is
    // there, else the instance stays in the order. Returns the ids placed (a Set).
    // True-geometry check of an exact construction on sheet si (once per candidate): every pair of parts at least
    // cfg.spacing apart, every part at least cfg.margin inside the sheet and cfg.keepoutGap from its no-cut zones,
    // measured on the true outlines (Clipper offsets, 10 microns of slack for rounding).
    const trueBase = [];
    let trueWhy = ''; // why the last trueClear said no (tests, adopt)
    function trueClear(PL, si, info) {
      const keep = !!info && info.checkMode === 'keep'; // (a layout of this engine in which nothing moved, see js/locks.js: touching parts may overlap by some microns)
      const SL = keep ? 30 : 10, OVL = 100, arc = 2; // microns, square microns, microns
      const grow = (P, d) => { if (keep ? !d : d <= 0) return P; const co = new CL.ClipperOffset(2, arc); co.AddPaths(P, CL.JoinType.jtRound, CL.EndType.etClosedPolygon); const o = new CL.Paths(); co.Execute(o, d); return o; };
      const area = (P) => Math.abs(P.reduce((a, q) => a + pathArea(q), 0));
      const sh = sheets[si], S = orient(sh.rings.map(toPath));
      const kos = (sh.keepouts || []).filter((r) => r && r.length >= 3).map((r) => { const q = toPath(r); return CL.Clipper.Orientation(q) ? q : q.reverse(); });
      const kGap = cfg.keepoutGap != null && isFinite(cfg.keepoutGap) ? Math.max(0, +cfg.keepoutGap) : Math.max(cfg.spacing, cfg.margin);
      const half = (cfg.spacing * SCALE - SL) / 2; // split the total rounding allowance across both outlines
      const P = PL.place.map((e, index) => {
        const base = trueBase[e.t] || (trueBase[e.t] = orient(types[e.t].rings.map(toPath)));
        const a = e.angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), f = e.flip ? -1 : 1;
        const R = base.map((ring) => { const o = ring.map((q) => ({ X: Math.round(f * q.X * c - q.Y * s) + e.x, Y: Math.round(f * q.X * s + q.Y * c) + e.y })); return e.flip ? o.reverse() : o; });
        // A restart may disallow nesting in holes or switch to bounding boxes.
        // Apply that rule before the usual clearance checks on unpadded outlines.
        if (info && info.checkMode) {
          if (!cfg.trueShape) {
            const b = pathsBBox(R);
            R.splice(0, R.length, [{ X: b.minX, Y: b.minY }, { X: b.maxX, Y: b.minY },
              { X: b.maxX, Y: b.maxY }, { X: b.minX, Y: b.maxY }]);
          } else if (!cfg.partInPart || types[e.t].noFill) R.length = 1;
        }
        return { index, R, G: grow(R, half), bb: pathsBBox(R) };
      });
      const pad = cfg.spacing * SCALE;
      trueWhy = '';
      if (info) info.bb = pathsBBox([].concat(...P.map((q) => q.R)));
      const no = (why, i, j) => { trueWhy = why + ' (part ' + PL.place[i].t + (j !== undefined ? ' and ' + PL.place[j].t : '') + ')'; return false; };
      for (let i = 0; i < P.length; i++) {
        const A = P[i];
        if (area(clip(grow(A.R, cfg.margin * SCALE - SL), S, CL.ClipType.ctDifference)) > OVL) return no('outside the sheet margin', i);
        if (kos.length && area(clip(grow(A.R, kGap * SCALE - SL), kos, CL.ClipType.ctIntersection)) > OVL) return no('too close to a no-cut zone', i);
      }
      // Sweep along X. Preserve original indices for validation diagnostics.
      P.sort((a, b) => a.bb.minX - b.bb.minX);
      for (let i = 0; i < P.length; i++) {
        const A = P[i];
        for (let j = i + 1; j < P.length; j++) {
          const B = P[j];
          if (B.bb.minX > A.bb.maxX + pad) break;
          if (A.bb.minY > B.bb.maxY + pad || B.bb.minY > A.bb.maxY + pad) continue;
          if (area(clip(A.G, B.G, CL.ClipType.ctIntersection)) > OVL) return no('parts closer than the spacing', A.index, B.index);
        }
      }
      return true;
    }
    function patternPlace(ss, PL, order) {
      const byT = new Map();
      for (const it of order) { let L = byT.get(it.t); if (!L) byT.set(it.t, (L = [])); L.push(it); }
      const next = new Map(), done = new Set();
      // Exact constructions measure the true outlines; the engine's grown ones are a little bigger (outline
      // simplification, round arcs), so a spot that keeps the spacing exactly looks like an overlap of up to a few
      // tens of microns to the engine. Moving such a spot onto the inner-fit region shifts edge parts inwards, toward
      // their neighbours (tetris: 21 microns each side, 1.958 mm left of 2). So: when the true outlines keep
      // spacing, margin and keepout gap (trueClear, once per candidate and sheet), every part goes exactly at its
      // spot; when they do not, the spots are checked as drawn seeds are (SEED_TOL).
      const exact = !!(PL.info && PL.info.exact);
      let ok = false;
      if (exact) {
        const key = '_trueOk' + ss.si;
        if (PL[key] === undefined) { try { PL[key] = trueClear(PL, ss.si); } catch (e) { PL[key] = false; } }
        ok = PL[key];
      }
      for (const e of PL.place) {
        const L = byT.get(e.t), k = next.get(e.t) || 0;
        if (!L || k >= L.length) continue; // no copy of this type left
        if (!grainOk(e.t, ss.si, e.angle, e.flip)) continue;
        const B = prepFor(e.t, ss.si, e.angle, e.flip);
        if (B.area > ss.free + EPS) continue;
        const inner = ifp(ss.si, B);
        if (!inner.length) continue;
        // (a spot up to SEED_TOL outside the inner-fit region is moved onto it)
        const at = ok ? { X: e.x, Y: e.y } : seedSpot(inner, { X: e.x, Y: e.y });
        if (!at || (!ok && !seedClear(ss, B, at))) continue;
        next.set(e.t, k + 1);
        addPlaced(ss, L[k].id, e.t, B, at.X, at.Y);
        done.add(L[k].id);
      }
      stats.patPlaced = done.size;
      return done;
    }

    // Paired order refinements repeatedly query the same stock and placed prefix.
    // A failed attempt leaves the prefix unchanged. Only the successful path
    // contributes geometry, so moving a rejected part can reuse later queries.
    const prefixes = new Map();
    let prefixEntries = 0;
    function evaluate(order, sheetQueue, onPartial, seed, pat, neighbors) {
      // with pat (an index into patterns()): that pattern goes on the first sheet before anything else
      // (the parts it takes leave the order, the rest is nested as usual); pat wins over seed
      let patSheet = null;
      if (pat !== undefined && pat !== null && pat >= 0 && sheetQueue.length) {
        const PL = patterns(undefined, sheetQueue[0])[pat];
        if (PL) {
          const ss0 = newSheet(sheetQueue[0]);
          const done = patternPlace(ss0, PL, order);
          if (done.size) { patSheet = ss0; order = order.filter((it) => !done.has(it.id)); }
        }
        seed = false;
      }
      // with seed: the parts of the drawn layout leave the order (no sets); they go on the first sheet
      // as drawn, those that do not fit there come back as single parts at the front of the order
      const seedOn = !!seed && seedIds.size > 0;
      let pendingSeed = seedOn ? new Map(order.filter((it) => seedIds.has(it.id)).map((it) => [it.id, it])) : null;
      let remaining = groupUnits(seedOn ? order.filter((it) => !seedIds.has(it.id)) : order);
      const broken = remaining.broken || 0;
      // largest parts first: the order is fixed by size (stable, so equal sizes keep the GA's order)
      if (cfg.largestFirst) remaining.sort((a, b) => (types[b.t].area || 0) - (types[a.t].area || 0));
      const states = [];
      let lastPartial = 0;
      for (let qi = 0; qi < sheetQueue.length; qi++) {
        const si = sheetQueue[qi], lastSheet = qi === sheetQueue.length - 1;
        if (!remaining.length && !(pendingSeed && pendingSeed.size) && !(qi === 0 && patSheet)) break;
        const ss = qi === 0 && patSheet ? patSheet : newSheet(si);
        ss.neighbors = neighbors && !cfg.edgeMatch && cfg.trueShape && !cfg.allRotations && cfg.placement === 'gravity';
        if (pendingSeed && pendingSeed.size) {
          const done = seedPlace(ss, pendingSeed);
          const rest = [...pendingSeed.values()].filter((it) => !done.has(it.id)).map((it) => ({ id: it.id, t: it.t, r: it.r }));
          remaining = rest.concat(remaining);
          pendingSeed = null;
        }
        const left = [];
        const queue = remaining.slice();
        let prefix;
        if (cfg.pairSingles && cfg.snug === false && !seed && !patSheet && !neighbors) {
          if (prefixEntries > 60000) { prefixes.clear(); prefixEntries = 0; }
          if (!prefixes.has(si)) prefixes.set(si,new Map());
          prefix = prefixes.get(si);
        }
        while (queue.length) {
          let pick = 0;
          let pl;
          if (prefix) {
            const {t,r} = queue[0], key = t+'/'+r;
            let entry = prefix.get(key);
            if (!entry) {
              pl = placeOne(ss,t,r,true);
              entry = { pl, next:pl && new Map() };
              prefix.set(key,entry);
              prefixEntries++;
            }
            pl = entry.pl;
            if (pl) prefix = entry.next;
          } else pl = placeOne(ss, queue[0].t, queue[0].r, true);
          // lookahead: if the next part can't lock in anywhere, the first part further down the
          // order that can goes first, so a pocket gets its own part. Copies of a shape fit the
          // same way, so each distinct shape is tested once. The first in order wins (not the
          // tightest): puzzles often fit in several equally tight ways, and the order is how the
          // GA chooses between them.
          if (cfg.snug !== false && cfg.trueShape && ss.placed.length && !(pl && pl.snug)) {
            const seen = new Set([queue[0].t]);
            for (let k = 1; k < queue.length && seen.size <= SNUG_TYPES; k++) {
              if (seen.has(queue[k].t)) continue;
              seen.add(queue[k].t);
              const p2 = placeOne(ss, queue[k].t, queue[k].r, true, false, true);
              if (p2 && p2.snug) { pl = p2; pick = k; break; }
            }
          }
          const it = queue.splice(pick, 1)[0];
          // a set with no room here stays whole for the next sheet; it is split up (its parts go one
          // by one, each with its own gene) only on the last sheet or when it fits no empty sheet
          if (!pl && it.members) {
            if (ss.placed.length && !lastSheet) { left.push(it); continue; }
            queue.splice(pick, 0, ...it.members); continue;
          }
          if (!pl) { left.push(it); continue; }
          addPlaced(ss, it.id, it.t, pl.B, pl.x, pl.y, it.members);
          if (onPartial) {
            const now = Date.now();
            if (now - lastPartial > 120) { lastPartial = now; onPartial({ sheets: states.concat([ss]).map(sheetResult), partial: true }); }
          }
        }
        remaining = left;
        if (ss.placed.length) states.push(ss);
        else while (qi + 1 < sheetQueue.length && sheetQueue[qi + 1] === si) qi++; // (nothing fits on an empty one: nor on the next of the same kind)
      }
      return finish(states, remaining, sheetQueue, broken);
    }

    /* Weights of the terms after the sheet count (together below one smallest sheet): the largest offcut first, then the
     * extent of the last sheet, then how full the earlier sheets are. */
    const ROOM_PER_MS = 0.3, SQUEEZE_PER_MS = 0.1; // tries per millisecond of the planned budget (calibrated, see NESTING-HANDOFF.md)
    const W_OFF = 0.4, W_EXT = 0.25, W_FREE = 0.15;
    // The largest empty rectangle of a sheet as a share of its area, from the part boxes only (cheap, never claims covered space).
    function ocOf(ss) {
      const S = ss.S;
      if (!S.isRect) return 0;
      const c = ss._oc;
      if (c && c.a === ss.placed && c.n === ss.placed.length) return c.v;
      const boxes = ss.placed.map((p) => [p.x + p.prep.bb.minX, p.y + p.prep.bb.minY, p.x + p.prep.bb.maxX, p.y + p.prep.bb.maxY]);
      const e = largestEmpty(boxes, S.bb.minX, S.bb.minY, S.bb.maxX, S.bb.maxY,
        cfg.offcutMin ? SCALE * Off.minSide(cfg, (S.bb.maxX - S.bb.minX) / SCALE, (S.bb.maxY - S.bb.minY) / SCALE) : 0);
      const v = e.area / (((S.bb.maxX - S.bb.minX) * (S.bb.maxY - S.bb.minY)) || 1);
      ss._oc = { a: ss.placed, n: ss.placed.length, v };
      return v;
    }
    function rngOf(seed) { let x = (seed >>> 0) || 1; return () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296; }
    function extentCost(ss) {
      const S = ss.S;
      const sw = S.bb.maxX - S.bb.minX || 1, sh = S.bb.maxY - S.bb.minY || 1;
      const w = (ss.bb.maxX - S.bb.minX) / sw, h = (ss.bb.maxY - S.bb.minY) / sh;
      return Math.min(1, cfg.placement === 'box' ? w * h : cfg.placement === 'gravity-y' ? h * 0.8 + w * 0.2 : w * 0.8 + h * 0.2);
    }

    /* The sheets are in order of priority: one that is passed over while a later one is used counts as if it were used, so that leaving
     * it out never pays. Returns that area (none when all sheets are of one kind). */
    function passedOver(states, sheetQueue) {
      if (cfg.sheetAuto) return 0; // (any sheets may be used, js/sheet-mix.js)
      const used = new Map();
      for (const ss of states) used.set(ss.si, (used.get(ss.si) || 0) + 1);
      let area = 0, open = 0;
      for (const si of sheetQueue) {
        const n = used.get(si) || 0;
        if (n) { used.set(si, n - 1); area += open; open = 0; } else open += prepSheet(si).area;
      }
      return area;
    }

    // fitness: sheet area used + compactness on each sheet + heavy penalty for unplaced parts
    // broken: sets the GA chose to break up (split genes): each costs 0.5% of a sheet, so a set is
    // only kept broken when that saves real material
    function finish(states, remaining, sheetQueue, broken) {
      remaining = [].concat(...remaining.map((it) => it.members || [it]));
      const result = { sheets: states.map(sheetResult), unplaced: remaining.map((it) => it.id), unplacedItems: remaining.map((it) => ({ id: it.id, t: it.t, r: it.r })) };
      let maxSheetArea = 0, minSheetArea = Infinity;
      for (const si of sheetQueue) { const a = prepSheet(si).area; maxSheetArea = Math.max(maxSheetArea, a); minSheetArea = Math.min(minSheetArea, a); }
      if (!isFinite(minSheetArea) || !minSheetArea) minSheetArea = maxSheetArea || 1;
      if (cfg.sheetAuto) { // sheets of several sizes, free to choose: less sheet area always wins, so the rest stays below the difference between two sizes
        const areas = [...new Set(sheetQueue.map((si) => prepSheet(si).area))].sort((a, b) => a - b);
        for (let i = 1; i < areas.length; i++) minSheetArea = Math.min(minSheetArea, Math.max(areas[i] - areas[i - 1], 0.02 * maxSheetArea));
      }
      /* Priorities, strictly in this order: every part placed, then the fewest sheets (material
       * used), then a large remnant on the last sheet (its parts packed into a small corner / short
       * strip), then compact earlier sheets, then few broken sets. Everything after the sheets is
       * capped together below one (smallest) sheet's area, so one sheet less always wins. Earlier
       * sheets count by how full they are (not how compact): more parts on them means less on the
       * last sheet, so the score and the material use the app shows move the same way, and the
       * search is still pulled towards emptying the last sheet. */
      let fit = 0, others = 0, off = 0;
      states.forEach((ss, i) => {
        const S = ss.S;
        fit += S.area;
        off = Math.max(off, ocOf(ss)); // the largest offcut, on any sheet
        if (i === states.length - 1) fit += W_EXT * minSheetArea * extentCost(ss); // the remnant
        else others += Math.max(0, Math.min(1, ss.free / S.area)) / (states.length - 1); // free share of an earlier sheet
      });
      fit += passedOver(states, sheetQueue);
      fit += W_FREE * minSheetArea * others;
      fit += W_OFF * minSheetArea * (1 - off);
      fit += remaining.length * 3 * (maxSheetArea || 1);
      if (broken) fit += Math.min(0.15, broken * 0.005) * minSheetArea;
      result.fitness = fit / (SCALE * SCALE);
      result.broken = broken || 0; // sets broken up by split genes (shown in the candidates grid)
      return result;
    }

    /* The placements of a result sheet as units to place: the parts of a set (tagged g* by
     * explode) become the set again, at the set's pose, so compaction moves it as one piece.
     * The set is looked up by its name (gs): a core that has not made it yet (a worker that only
     * compacts, or that made its plans in another order) makes it from the name. */
    function setOf(p) {
      if (typeof p.gs !== 'string' || !setsOn) return null;
      if (setBySig.has(p.gs)) return setBySig.get(p.gs);
      let t = null;
      try {
        const start = p.gs.indexOf('[');
        const [level, join] = p.gs.slice(0, start).split(':').map(Number);
        const parts = JSON.parse(p.gs.slice(start)).map((m) => ({ t: m[0], angle: m[1], flip: !!m[2], x: m[3], y: m[4] }));
        if (parts.length > 1 && parts.every((m) => m.t >= 0 && m.t < nT0))
          t = makeSet(parts, level || 0, join === POCKET_JOIN ? POCKET_JOIN : 3);
      } catch (e) { t = null; }
      return t;
    }
    function unitsOf(layout, placements) {
      const out = [], groups = new Map();
      for (const p of placements) {
        const gt = setOf(p), ty = gt !== null ? types[gt] : null;
        if (ty && ty.members && p.gi < ty.members.length && ty.members[p.gi].t === p.t) {
          let G = groups.get(p.g);
          if (!G) { G = { p, gt, list: new Array(ty.members.length).fill(null) }; groups.set(p.g, G); out.push(G); }
          G.list[p.gi] = p;
        } else out.push({ single: p });
      }
      const res = [];
      for (const G of out) {
        if (G.single || G.list.some((q) => !q)) { // a set with a part missing: its parts loose
          for (const p of G.single ? [G.single] : G.list.filter(Boolean)) res.push({ id: p.id, t: p.t, prep: prepOf(p), x: p.xi, y: p.yi });
          continue;
        }
        const p = G.p;
        res.push({ id: G.list[0].id, t: G.gt, prep: prepAt(G.gt, p.ga, p.gf), x: p.gx, y: p.gy, members: G.list.map((q) => ({ id: q.id, t: q.t, r: q.r < 0 ? 0 : q.r })) });
      }
      return res;
    }

    // Compare just the terms in finish that change when a different sheet goes last.
    function tailCost(ss, n) {
      const free = Math.max(0, Math.min(1, ss.free / ss.S.area));
      return W_EXT * extentCost(ss) - W_OFF * ocOf(ss) - (n > 1 ? W_FREE * free / (n - 1) : 0);
    }
    // The terms of finish after the sheet count, for a list of sheets (smaller is better).
    function layoutScore(sheets) {
      const n = sheets.length;
      const free = sheets.reduce((sum, ss) => sum + Math.max(0, Math.min(1, ss.free / ss.S.area)), 0);
      const off = sheets.reduce((m, ss) => Math.max(m, ocOf(ss)), 0);
      return (n > 1 ? W_FREE * free / (n - 1) : 0) + tailCost(sheets[n - 1], n) + W_OFF * ocOf(sheets[n - 1]) - W_OFF * off;
    }
    function chooseTail(states) {
      let k = states.length - 1;
      if (k < 1 || states.some(s => !s.placed.length)) return;
      for (let i = 0; i < states.length - 1; i++)
        if (tailCost(states[i], states.length) < tailCost(states[k], states.length)) k = i;
      if (k !== states.length - 1) states.push(states.splice(k, 1)[0]);
    }

    // Slide spacing-expanded boxes, nearest edge first. Interlocking outlines
    // stay put when the boxes cannot prove clearance. Never reflect a part.
    function sweepSheet(ss, vertical, reverse, until, exact) {
      const axis = vertical ? 'y' : 'x', cross = vertical ? 'x' : 'y';
      const lo = vertical ? 'minY' : 'minX', hi = vertical ? 'maxY' : 'maxX';
      const low = vertical ? 'minX' : 'minY', high = vertical ? 'maxX' : 'maxY';
      const edge = reverse ? hi : lo, sign = reverse ? -1 : 1;
      const front = p => sign * (p[axis] + p.prep.bb[edge]);
      const list = ss.placed.map(p => ({ ...p })).sort((a,b) => front(a) - front(b));
      let changed = false;
      for (const p of list) {
        if (Date.now() >= until) return null;
        if (exact) {
          // Follow real outlines around interlocking parts and no-cut zones.
          const rest = rebuild(ss.si, list.filter(q => q !== p));
          const region = placedFree(rest, p.prep, ifp(ss.si, p.prep));
          const key = vertical ? 'Y' : 'X';
          let target = null;
          for (const ring of region) for (const v of ring) {
            if (sign * (v[key] - p[axis]) >= -EPS) continue;
            if (!target || sign * (v[key] - target[key]) < 0) target = v;
          }
          if (target) { p.x = target.X; p.y = target.Y; changed = true; }
          continue;
        }
        const b = p.prep.bb, start = front(p);
        let stop = sign * ss.S.bb[edge];
        for (const q of list) {
          const a = q.prep.bb;
          if (q === p || q[cross] + a[high] <= p[cross] + b[low] ||
              q[cross] + a[low] >= p[cross] + b[high]) continue;
          if (front(q) >= start + b[hi] - b[lo]) continue;
          stop = Math.max(stop, front(q) + a[hi] - a[lo]);
          if (stop >= start) break;
        }
        if (stop < start) { p[axis] += sign * (stop - start); changed = true; }
      }
      return changed ? rebuild(ss.si, list) : null;
    }

    function clearSheet(ss) {
      const place = sheetResult(ss).placements.map(p => ({ ...p, x: p.xi, y: p.yi }));
      return trueClear({ place }, ss.si);
    }

    // Resume expensive outline trials on the next call if a large job times out.
    let sweepCursor = 0;
    function fourWay(states, until) {
      chooseTail(states);
      const li = states.length - 1, variants = [];
      if (li < 0 || !states[li].placed.length) return;
      let best = states[li], index = li;
      const sweepUntil = until - Math.max(0, until - Date.now()) * 0.25;
      const start = sweepCursor % states.length;
      for (const exact of [false, true]) for (let i = 0; i <= li && Date.now() < sweepUntil; i++) {
        const k = li - (exact ? (start + i) % states.length : i);
        if (exact) sweepCursor = (start + i + 1) % states.length;
        const ss = states[k];
        if (!ss.placed.length) continue;
        for (let d = 0; d < 4 && Date.now() < sweepUntil; d++) {
          const vertical = d >= 2, reverse = !!(d % 2);
          const trial = sweepSheet(ss, vertical, reverse, sweepUntil, exact);
          if (!trial) continue;
          variants.push({ k, trial, vertical, reverse });
          // Score an opposite-edge pack at the usual origin on plain stock.
          let candidate = trial;
          if (reverse && ss.S.isRect) {
            const axis = vertical ? 'y' : 'x', edge = vertical ? 'minY' : 'minX';
            const delta = ss.S.bb[edge] - trial.bb[edge];
            candidate = rebuild(ss.si, trial.placed.map(p => ({ ...p, [axis]: p[axis] + delta })));
          }
          if (tailCost(candidate, states.length) < tailCost(best, states.length) && clearSheet(candidate)) {
            best = candidate;
            index = k;
          }
        }
      }
      states[index] = best;
      // Try long pieces first in each newly exposed full-length strip.
      const slim = p => {
        const b = p.prep.bb, w = b.maxX - b.minX, h = b.maxY - b.minY;
        return Math.max(w / h, h / w);
      };
      let donor = best.placed.slice().sort((a,b) => slim(b) - slim(a));
      const filled = new Set();
      for (const { k, trial, vertical, reverse } of variants) {
        if (Date.now() >= until || !donor.length) break;
        if (k === index || filled.has(k)) continue;
        const b = trial.S.bb, r = { ...b };
        if (vertical) {
          if (reverse) r.maxY = trial.bb.minY; else r.minY = trial.bb.maxY;
        } else {
          if (reverse) r.maxX = trial.bb.minX; else r.minX = trial.bb.maxX;
        }
        const moved = new Set();
        for (const p of donor) {
          if (Date.now() >= until) break;
          for (const o of allowedOn(p.t, trial.si)) {
            const B = prep(p.t, o), w = B.bb.maxX - B.bb.minX, h = B.bb.maxY - B.bb.minY;
            if (w > r.maxX - r.minX || h > r.maxY - r.minY) continue;
            addPlaced(trial, p.id, p.t, B, r.minX - B.bb.minX, r.minY - B.bb.minY, p.members);
            if (vertical) r.minX += w; else r.minY += h;
            moved.add(p);
            break;
          }
        }
        if (moved.size && clearSheet(trial)) {
          states[k] = trial;
          filled.add(k);
          donor = donor.filter(p => !moved.has(p));
        }
      }
      states.splice(index, 1);
      if (donor.length) states.push(donor.length === best.placed.length ? best : rebuild(best.si, donor));
      chooseTail(states);
    }

    // Exchange units at the cutting edge. Every route is built on private
    // sheets, and only a complete, checked improvement replaces the originals.
    function exchangeSheets(states, until, axisY, publish, rand) {
      let tries = 0, wins = 0, scanned = 0;
      const seen = new Set();
      const end = p => axisY ? p.y + p.prep.bb.maxY : p.x + p.prep.bb.maxX;
      const cx = p => p.x + (p.prep.bb.minX + p.prep.bb.maxX) / 2;
      const cy = p => p.y + (p.prep.bb.minY + p.prep.bb.maxY) / 2;
      const insert = (ss, p) => {
        if (Date.now() >= until) return false;
        const pl = placeOne(ss, p.t, p.r, true, true, false, p.prep);
        if (!pl) return false;
        addPlaced(ss, p.id, p.t, pl.B, pl.x, pl.y, p.members);
        return true;
      };
      const score = layoutScore;
      const route = (draft, pending, destinations, source, accept) => {
        let probes = 0;
        function search(changes, next, canDisplace) {
          if (Date.now() >= until) return false;
          if (!next.length) return accept(changes);
          if (probes >= 32) return false;
          const [{ part, from }, ...rest] = next;
          for (const k of destinations) {
            if (k === from || (k === source && canDisplace)) continue;
            const ss = changes.get(k) || states[k];
            const tryInsert = (list, displaced) => {
              if (Date.now() >= until || probes++ >= 32) return false;
              const trial = rebuild(ss.si, list);
              if (!insert(trial, part)) return false;
              const update = new Map(changes).set(k, trial);
              return displaced
                ? search(update, [{ part: displaced, from: k }, ...rest], false)
                : search(update, rest, canDisplace);
            };
            if (tryInsert(ss.placed)) return true;
            if (!canDisplace || k === source || Date.now() >= until || probes >= 32) continue;
            const blockers = ss.placed.slice().sort((a, b) =>
              Math.abs(a.prep.area - part.prep.area) - Math.abs(b.prep.area - part.prep.area)).slice(0, 3);
            for (const blocker of blockers) {
              if (tryInsert(ss.placed.filter(p => p !== blocker), blocker)) return true;
            }
          }
          return false;
        }
        return search(draft, pending, true);
      };
      chooseTail(states);
      while (states.length > 1 && Date.now() < until && tries < 128 && scanned++ < 256) {
        const li = states.length - 1, tail = states[li];
        if (!tail.placed.length) break;
        const turn = scanned - 1, k = turn % li, earlier = states[k];
        if (!earlier.placed.length) continue;
        const round = Math.floor(turn / li);
        const edge = tail.placed.slice().sort((a,b) => end(b) - end(a));
        const count = Math.min(edge.length, 1 + Math.floor(round / 2) % 6);
        const incoming = edge.splice(0, count).sort((a,b) => b.prep.area - a.prep.area);
        const area = incoming.reduce((sum,p) => sum + p.prep.area, 0);
        const ranked = earlier.placed.slice().sort((a,b) =>
          Math.abs(a.prep.area - area) - Math.abs(b.prep.area - area));
        // Start with the closest area match. Vary later groups on repeat runs.
        const anchor = ranked[round < 2 ? round % ranked.length : Math.floor(rand() * ranked.length)];
        const distance = p => (cx(p)-cx(anchor)) ** 2 + (cy(p)-cy(anchor)) ** 2;
        ranked.sort((a,b) => distance(a) - distance(b));
        const outgoing = ranked.splice(0, round < 2 ? 1 + round : 1 + Math.floor(rand() * 4));
        const key = k + ':' + incoming.map(p => p.id).sort().join(',') + ':' + outgoing.map(p => p.id).sort().join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        tries++;
        const target = rebuild(earlier.si, ranked);
        if (target.free < area || !incoming.every(p => insert(target,p))) continue;
        outgoing.sort((a,b) => b.prep.area - a.prep.area);
        const accept = changes => {
          const candidate = states.map((ss, i) => changes.get(i) || ss).filter(ss => ss.placed.length);
          chooseTail(candidate);
          if (candidate.length === states.length && score(candidate) >= score(states) - 1e-9) return false;
          for (const ss of changes.values()) {
            if (Date.now() >= until || (ss.placed.length && !clearSheet(ss))) return false;
          }
          if (Date.now() >= until) return false;
          states.splice(0, states.length, ...candidate);
          return true;
        };
        const source = rebuild(tail.si, edge);
        const draft = new Map([[k, target], [li, source]]);
        const destinations = states.map((ss, i) => ({ i, free: ss.free }))
          .filter(({ i }) => i !== k && i !== li).sort((a,b) => b.free - a.free).slice(0, 4).map(({ i }) => i);
        const routed = destinations.length && route(draft, outgoing.map(part => ({ part, from: k })),
          destinations.concat(k, li), li, accept);
        // Keep displaced units on their original stock when possible.
        if (!routed) {
          if (!outgoing.every(p => insert(target,p) || insert(source,p)) || !accept(draft)) continue;
        }
        wins++;
        seen.clear();
        publish();
      }
      return { tries, wins };
    }

    /* Free the largest offcut: take the sheet whose parts are the easiest to move (least part area, any sheet) and try to put
     * its parts into gaps of the other sheets, smallest first and then biggest first. Each try is private and is kept only if
     * every changed sheet is clear on the true outlines and the result is better (fewer sheets, or a larger offcut and the
     * terms of finish). The sheet with the largest offcut then becomes the last one. */
    function emptyOffcut(states, until, publish, maxTries) {
      let wins = 0, tries = 0;
      const failed = new Set();
      chooseTail(states);
      while (states.length > 1 && tries < maxTries && Date.now() < until) {
        const src = states.filter((ss) => ss.placed.length && !failed.has(ss)).sort((a, b) => (a.S.area - a.free) - (b.S.area - b.free))[0];
        if (!src) break;
        tries++;
        const k = states.indexOf(src);
        const others = states.map((ss, i) => i).filter((i) => i !== k).sort((a, b) => states[b].free - states[a].free);
        let best = null, bestScore = layoutScore(states), bestCount = states.length;
        for (const variant of [0, 1]) {
          const cow = new Map(), stay = [];
          const parts = src.placed.slice().sort((a, b) => variant ? b.prep.area - a.prep.area : a.prep.area - b.prep.area);
          for (const p of parts) {
            let moved = false;
            for (const j of others) {
              if (Date.now() >= until) break;
              let sh = cow.get(j) || states[j];
              const pl = placeOne(sh, p.t, p.r, true, true, false, p.prep);
              if (!pl) continue;
              if (!cow.has(j)) { sh = rebuild(sh.si, sh.placed.slice()); cow.set(j, sh); }
              addPlaced(sh, p.id, p.t, pl.B, pl.x, pl.y, p.members);
              moved = true;
              break;
            }
            if (!moved) stay.push(p);
          }
          if (stay.length === parts.length) continue;
          const candidate = states.map((ss, i) => i === k ? (stay.length ? rebuild(src.si, stay) : null) : (cow.get(i) || ss)).filter(Boolean);
          chooseTail(candidate);
          const sc = layoutScore(candidate);
          if (candidate.length > bestCount || (candidate.length === bestCount && sc >= bestScore - 1e-9)) continue;
          if (![...cow.values()].every((sh) => clearSheet(sh))) continue;
          best = candidate; bestScore = sc; bestCount = candidate.length;
        }
        if (!best) { failed.add(src); continue; }
        states.splice(0, states.length, ...best);
        wins++;
        if (publish) publish();
      }
      return { tries, wins };
    }
    // The same on a finished layout (a layout with every part placed); null when nothing improved.
    function emptyLayout(layout, sheetQueue, budgetMs, maxTries) {
      if (layout.unplaced.length || layout.sheets.length < 2) return null;
      const states = layout.sheets.map((s) => rebuild(s.si, unitsOf(layout, s.placements)));
      const r = emptyOffcut(states, Date.now() + budgetMs, null, maxTries ?? 8);
      if (!r.wins) return null;
      const res = finish(states, [], sheetQueue, layout.broken > 0 ? layout.broken | 0 : 0);
      res.by = layout.by;
      return res;
    }

    /* Ruin-and-recreate compaction (local search on positions, after the GA found a good order).
     * 1. move parts off the last sheet into gaps on earlier sheets (and place leftovers anywhere)
     * 2. repeatedly cut the used length of the last sheet: remove the parts beyond a shorter limit
     *    plus a few random neighbours, and re-insert them (every rotation, exact NFP positions).
     *    Accept when everything fits, otherwise shrink the step. */
    function compact(layout, sheetQueue, budgetMs, onImprove, onPhase) { // (onPhase({phase, sheet}), optional: what is being done, for display only)
      const t0 = Date.now();
      const rand = rngOf(7 + 7919 * (cfg.seed | 0) + 31 * layout.sheets.length + layout.sheets.reduce((n, s) => n + s.placements.length, 0));
      const axisY = cfg.placement === 'gravity-y';
      const states = layout.sheets.map((s) => rebuild(s.si, unitsOf(layout, s.placements)));
      let remaining = (layout.unplacedItems || []).slice();
      const used = new Map();
      for (const si of sheetQueue) used.set(si, (used.get(si) || 0) + 1);
      for (const ss of states) used.set(ss.si, used.get(ss.si) - 1);
      // leftovers: try every open sheet, then fresh sheets still available
      if (remaining.length) {
        const left = [];
        for (const it of remaining) {
          let done = false;
          for (const ss of states) {
            const pl = placeOne(ss, it.t, it.r, true, true);
            if (pl) { addPlaced(ss, it.id, it.t, pl.B, pl.x, pl.y); done = true; break; }
          }
          if (!done) left.push(it);
        }
        remaining = left;
      }
      let brokenUp = 0; // sets taken apart to empty the last sheet
      // sets the layout already had broken (split genes, earlier compactions): their parts stay loose, so
      // they keep costing (otherwise compacting the same layout again would look better by itself)
      const broken0 = layout.broken > 0 ? layout.broken | 0 : 0;
      fourWay(states, t0 + budgetMs * 0.15);
      if (onImprove && Number.isFinite(layout.fitness)) {
        const swept = finish(states, remaining, sheetQueue, broken0);
        if (swept.fitness < layout.fitness) onImprove(swept);
      }
      // 1. empty the last sheet into earlier ones
      if (states.length > 1) {
        let last = states[states.length - 1];
        if (onPhase) onPhase({ phase: 'empty', sheet: states.length, units: last.placed.length });
        const moving = last.placed.slice().sort((a, b) => b.prep.area - a.prep.area);
        let changed = false;
        for (const p of moving) {
          if (Date.now() - t0 > budgetMs * 0.4) break;
          for (let k = 0; k < states.length - 1; k++) {
            const pl = placeOne(states[k], p.t, p.r, true, true, false, p.prep);
            if (pl) {
              addPlaced(states[k], p.id, p.t, pl.B, pl.x, pl.y, p.members);
              last.placed = last.placed.filter((q) => q !== p);
              changed = true;
              break;
            }
          }
        }
        // a set that did not fit whole may still fit part by part: all of its members go to
        // earlier sheets or none (a half-moved set would not empty the sheet and still be broken).
        // Earlier sheets are copied only when first modified, so a failed try changes nothing.
        const sets = last.placed.filter((p) => p.members).sort((a, b) => b.prep.area - a.prep.area);
        for (const p of sets) {
          if (Date.now() - t0 > budgetMs * 0.6) break;
          const cow = new Map();
          const order = p.members.slice().sort((a, b) => prep(b.t, 0).area - prep(a.t, 0).area);
          let ok = true;
          for (const m of order) {
            let placedM = false;
            for (let k = 0; k < states.length - 1; k++) {
              let sh = cow.get(k) || states[k];
              const pl = placeOne(sh, m.t, m.r, true, true);
              if (!pl) continue;
              if (!cow.has(k)) { sh = rebuild(sh.si, sh.placed.slice()); cow.set(k, sh); }
              addPlaced(sh, m.id, m.t, pl.B, pl.x, pl.y);
              placedM = true;
              break;
            }
            if (!placedM) { ok = false; break; }
          }
          if (!ok) continue;
          for (const [k, sh] of cow) states[k] = sh;
          last.placed = last.placed.filter((q) => q !== p);
          brokenUp++;
          changed = true;
        }
        if (changed) {
          if (!last.placed.length) states.pop(); else states[states.length - 1] = rebuild(last.si, last.placed);
          if (onImprove) onImprove(finish(states, remaining, sheetQueue, broken0 + brokenUp));
        }
      }
      // Reserve a bounded slice after direct moves, even on layouts with many tail parts.
      const exchange = exchangeSheets(states, Math.min(t0 + budgetMs * 0.72, Date.now() + budgetMs * 0.22), axisY, () => {
        if (onImprove) onImprove(finish(states, remaining, sheetQueue, broken0 + brokenUp));
      }, rand);
      const offcutRun = emptyOffcut(states, Math.min(t0 + budgetMs * 0.72, Date.now() + budgetMs * 0.2), () => {
        if (onImprove) onImprove(finish(states, remaining, sheetQueue, broken0 + brokenUp));
      }, cfg.offcutTries ?? 8);
      // 1c. make room: a few big units are left on the last sheet because no gap on an earlier sheet
      // is big enough, although that sheet has the area free (scattered). Ruin the units of a window
      // of an earlier sheet, put the last sheet's units in first, then the ruined ones around them.
      let madeRoom = 0, roomTries = 0, roomMs = 0;
      if (states.length > 1 && states[states.length - 1].placed.length <= 3) {
        const lastS = states[states.length - 1];
        const movers = lastS.placed.slice().sort((a, b) => b.prep.area - a.prep.area);
        const bigSide = Math.max(...movers.map((p) => Math.max(p.prep.bb.maxX - p.prep.bb.minX, p.prep.bb.maxY - p.prep.bb.minY)));
        const cx = (p) => p.x + (p.prep.bb.minX + p.prep.bb.maxX) / 2, cy = (p) => p.y + (p.prep.bb.minY + p.prep.bb.maxY) / 2;
        const endOf = axisY ? cy : cx;
        // The number of tries is the budget (repeatable); the clock only stops a run that is much slower than planned.
        const roomCap = cfg.roomSteps >= 0 ? cfg.roomSteps | 0 : Math.round(budgetMs * 0.78 * ROOM_PER_MS);
        while (roomTries < roomCap && Date.now() - t0 < budgetMs * 0.78 * 2) {
          const a0 = Date.now();
          roomTries++;
          // earlier sheet, weighted by free area
          let tot = 0;
          for (let k = 0; k < states.length - 1; k++) tot += Math.max(1, states[k].free);
          let r = rand() * tot, k = 0;
          for (; k < states.length - 2; k++) { r -= Math.max(1, states[k].free); if (r <= 0) break; }
          const sh = states[k];
          if (onPhase) onPhase({ phase: 'room', sheet: k + 1, last: states.length });
          if (!sh.placed.length) { roomMs += Date.now() - a0; continue; }
          // window centre: mostly a unit near the end of the used extent, sometimes anywhere
          let pool = sh.placed;
          if (rand() < 0.7) pool = sh.placed.slice().sort((a, b) => endOf(b) - endOf(a)).slice(0, Math.max(1, Math.ceil(sh.placed.length * 0.3)));
          const c = pool[Math.floor(rand() * pool.length)];
          const half = (1.4 + rand() * 1.1) * bigSide / 2;
          const X = cx(c), Y = cy(c);
          const ruin = sh.placed.filter((p) => Math.abs(cx(p) - X) <= half && Math.abs(cy(p) - Y) <= half);
          if (!ruin.length || ruin.length > 35) { roomMs += Date.now() - a0; continue; }
          const rs = new Set(ruin);
          const trial = rebuild(sh.si, sh.placed.filter((p) => !rs.has(p)));
          let ok = true, split = 0;
          for (const p of movers) {
            const pl = placeOne(trial, p.t, p.r, true, true, false, p.prep);
            if (pl) { addPlaced(trial, p.id, p.t, pl.B, pl.x, pl.y, p.members); continue; }
            if (!p.members || Date.now() - t0 > budgetMs) { ok = false; break; }
            split++;
            for (const m of p.members.slice().sort((a, b) => prep(b.t, 0).area - prep(a.t, 0).area)) { // the set whole does not fit: its parts one by one
              const q = placeOne(trial, m.t, m.r, true, true);
              if (!q) { ok = false; break; }
              addPlaced(trial, m.id, m.t, q.B, q.x, q.y);
            }
            if (!ok) break;
          }
          if (ok) {
            const order = ruin.slice().sort((a, b) => b.prep.area - a.prep.area);
            for (let i = 0; i + 1 < order.length; i++) if (rand() < 0.25) { const tmp = order[i]; order[i] = order[i + 1]; order[i + 1] = tmp; }
            for (const p of order) {
              if (Date.now() - t0 > budgetMs) { ok = false; break; } // a big window: do not run far over
              const pl = placeOne(trial, p.t, p.r, true, true, false, p.prep);
              if (!pl) { ok = false; break; }
              addPlaced(trial, p.id, p.t, pl.B, pl.x, pl.y, p.members);
            }
          }
          roomMs += Date.now() - a0;
          if (!ok) continue;
          states[k] = rebuild(trial.si, trial.placed); // fresh unions
          states.pop();
          madeRoom++;
          brokenUp += split;
          if (onImprove) onImprove(finish(states, remaining, sheetQueue, broken0 + brokenUp));
          break;
        }
      }
      chooseTail(states);
      // 2. squeeze the last sheet
      const ext = (p) => (axisY ? p.y + p.prep.bb.maxY : p.x + p.prep.bb.maxX);
      let li = states.length - 1;
      if (li < 0) return finish(states, remaining, sheetQueue, broken0 + brokenUp);
      let cur = states[li];
      if (onPhase) onPhase({ phase: 'squeeze', sheet: li + 1 });
      const S = cur.S;
      const span = axisY ? S.bb.maxY - S.bb.minY : S.bb.maxX - S.bb.minX;
      let L = Math.max(...cur.placed.map(ext));
      let step = Math.max(0.5 * SCALE, 0.04 * (L - (axisY ? S.bb.minY : S.bb.minX)));
      let fails = 0, attempts = 0;
      const squeezeCap = cfg.squeezeSteps >= 0 ? cfg.squeezeSteps | 0 : Math.round(budgetMs * SQUEEZE_PER_MS);
      while (attempts < squeezeCap && Date.now() - t0 < budgetMs * 2 && step >= 0.2 * SCALE && cur.placed.length > 1) {
        attempts++;
        const target = L - step;
        const byExt = cur.placed.slice().sort((a, b) => ext(b) - ext(a));
        const out = new Set(byExt.filter((p) => ext(p) > target));
        // ruin: a few extra random parts near the frontier to make room
        const extra = 1 + Math.floor(rand() * 3);
        const pool = byExt.filter((p) => !out.has(p) && ext(p) > target - span * 0.35);
        for (let k = 0; k < extra && pool.length; k++) out.add(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
        if (out.size >= cur.placed.length) { step /= 2; continue; }
        const trial = rebuild(cur.si, cur.placed.filter((p) => !out.has(p)));
        trial.limit = target; trial.axisY = axisY;
        const order = [...out].sort((a, b) => b.prep.area - a.prep.area);
        for (let k = 0; k + 1 < order.length; k++) if (rand() < 0.25) { const tmp = order[k]; order[k] = order[k + 1]; order[k + 1] = tmp; }
        let ok = true;
        for (const p of order) {
          const pl = placeOne(trial, p.t, p.r, true, true, false, p.prep);
          if (!pl) { ok = false; break; }
          addPlaced(trial, p.id, p.t, pl.B, pl.x, pl.y, p.members);
          if (Date.now() - t0 > budgetMs * 1.5) { ok = false; break; }
        }
        if (ok) {
          delete trial.limit;
          cur = rebuild(trial.si, trial.placed); // fresh unions without the limit
          states[li] = cur;
          L = Math.max(...cur.placed.map(ext));
          fails = 0;
          if (onImprove) onImprove(finish(states, remaining, sheetQueue, broken0 + brokenUp));
        } else if (++fails >= 12) { step /= 2; fails = 0; }
      }
      const res = finish(states, remaining, sheetQueue, broken0 + brokenUp);
      res.compacted = true;
      res.brokenUp = brokenUp;
      res.madeRoom = madeRoom; res.roomTries = roomTries; res.roomMs = roomMs;
      res.exchanges = exchange.wins; res.exchangeTries = exchange.tries; res.offcutMoves = offcutRun.wins;
      res.attempts = attempts;
      return res;
    }

    /* Centre parts that sit inside the holes of other parts: every such part is moved to the
     * position that maximises its smallest clearance to the hole edge and to the other parts in
     * the same hole (a few rounds of coordinate ascent spread several parts evenly). Parts on the
     * sheet itself keep their place; a moved part takes the parts inside its own holes along.
     * Rotations and which-part-is-in-which-hole never change, so the layout stays valid. */
    function distribute(layout) {
      const out = JSON.parse(JSON.stringify(layout));
      let moved = 0, holesDone = 0;
      for (const sh of out.sheets) {
        const P = sh.placements.map((p) => ({ p, B: prepOf(p), x: p.xi, y: p.yi, kids: [] }));
        // container = smallest hole of another placed part that holds this part
        for (const c of P) {
          const cb = { minX: c.B.bb.minX + c.x, minY: c.B.bb.minY + c.y, maxX: c.B.bb.maxX + c.x, maxY: c.B.bb.maxY + c.y };
          let best = null;
          for (const a of P) {
            if (a === c) continue;
            for (let h = 1; h < a.B.rings.length; h++) {
              const ring = a.B.rings[h];
              const hb = ring._bb || (ring._bb = pathsBBox([ring]));
              if (cb.minX < hb.minX + a.x - EPS || cb.maxX > hb.maxX + a.x + EPS || cb.minY < hb.minY + a.y - EPS || cb.maxY > hb.maxY + a.y + EPS) continue;
              const area = Math.abs(pathArea(ring));
              if (best && area >= best.area) continue;
              const local = c.B.rings[0].map((q) => ({ X: q.X + c.x - a.x, Y: q.Y + c.y - a.y }));
              if (local.some((q) => CL.Clipper.PointInPolygon(q, ring) === 1)) best = { a, h, area };
            }
          }
          if (best) { c.parent = best.a; c.hole = best.h; best.a.kids.push(c); }
        }
        const depth = (c) => (c.parent ? 1 + depth(c.parent) : 0);
        const shift = (c, dx, dy) => { c.x += dx; c.y += dy; for (const k of c.kids) shift(k, dx, dy); };
        // group the contained parts per hole, outermost holes first
        const holes = new Map();
        for (const c of P) if (c.parent) {
          const key = P.indexOf(c.parent) + ':' + c.hole;
          if (!holes.has(key)) holes.set(key, { a: c.parent, h: c.hole, parts: [], d: depth(c) });
          holes.get(key).parts.push(c);
        }
        for (const H of [...holes.values()].sort((u, v) => u.d - v.d)) {
          holesDone++;
          const rounds = H.parts.length > 1 ? 12 : 1;
          for (let round = 0; round < rounds; round++) {
            let maxMove = 0;
            for (const c of H.parts) {
              const pos = bestSpot(H, c, H.parts.filter((s) => s !== c));
              if (!pos) continue;
              const dx = pos[0] - c.x, dy = pos[1] - c.y;
              if (Math.abs(dx) + Math.abs(dy) < 1) continue;
              shift(c, dx, dy);
              maxMove = Math.max(maxMove, Math.hypot(dx, dy));
            }
            if (maxMove < 0.2 * SCALE) break; // converged: what is left is invisible
          }
        }
        for (const c of P) {
          if (c.x !== c.p.xi || c.y !== c.p.yi) moved++;
          c.p.xi = c.x; c.p.yi = c.y; c.p.x = c.x / SCALE; c.p.y = c.y / SCALE;
        }
        // refresh the used extent
        const bb = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        for (const c of P) {
          bb.minX = Math.min(bb.minX, c.B.bb.minX + c.x); bb.minY = Math.min(bb.minY, c.B.bb.minY + c.y);
          bb.maxX = Math.max(bb.maxX, c.B.bb.maxX + c.x); bb.maxY = Math.max(bb.maxY, c.B.bb.maxY + c.y);
        }
        sh.bb = bb;
        sh.bbMM = { minX: bb.minX / SCALE, minY: bb.minY / SCALE, maxX: bb.maxX / SCALE, maxY: bb.maxY / SCALE };
      }
      out.distributed = { moved, holes: holesDone };
      return out;
    }

    // Translation of part c inside hole H with the largest smallest clearance to the hole edge and
    // to the siblings (binary search on the clearance; the centre of what is left at the optimum)
    // Minkowski sum / erosion with a disc (exact up to the arc tolerance)
    function roundOffset(paths, delta) {
      if (!delta || !paths.length) return paths;
      const co = new CL.ClipperOffset(2, 20); // 0.02 mm arc tolerance
      co.AddPaths(paths, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
      const out = new CL.Paths();
      co.Execute(out, delta);
      return out;
    }

    function bestSpot(H, c, siblings) {
      const B = c.B, Bo = B.rings[0];
      let hole = H.a.B.rings[H.h];
      if (!CL.Clipper.Orientation(hole)) hole = hole.slice().reverse();
      const hb = pathsBBox([hole]);
      // translations that keep c inside the hole; the container does not move while its hole
      // is being worked on, so this is computed once per part and hole.
      // Clearance d to the hole edge = this region eroded by d (Minkowski algebra).
      if (!c.fit || c.fit.H !== H) {
        const f = innerFit(hole, Bo, ringConvex(hole), ringConvex(Bo)).map((p) => translatePath(p, H.a.x, H.a.y));
        c.fit = { H, paths: f.length ? clip(f, null, CL.ClipType.ctUnion) : [] };
      }
      const fit = c.fit.paths;
      if (!fit.length) return null;
      // sibling no-fit regions, outer only (never hop into a sibling's hole); clearance d = grown by d
      const blocks = [];
      for (const s of siblings) {
        for (const p of nfp(s.B, B)) if (CL.Clipper.Orientation(p)) blocks.push(translatePath(p, s.x, s.y));
      }
      const region = (d) => {
        let r = roundOffset(fit, -d);
        if (r.length && blocks.length) r = clip(r, roundOffset(blocks, d), CL.ClipType.ctDifference);
        return r.filter((p) => p.length > 2 && Math.abs(pathArea(p)) > 0);
      };
      let lo = 0, hi = Math.min(hb.maxX - hb.minX - (B.bb.maxX - B.bb.minX), hb.maxY - hb.minY - (B.bb.maxY - B.bb.minY)) / 2 + EPS;
      if (hi <= 0) return null;
      let best = region(0);
      if (!best.length) return null;
      while (hi - lo > 10) { // 0.01 mm
        const mid = (lo + hi) / 2;
        const r = region(mid);
        if (r.length) { lo = mid; best = r; } else hi = mid;
      }
      // the piece nearest the current position, then its centre
      let pick = null, pd = Infinity;
      for (const p of best) {
        const cen = centroid(p);
        const d = Math.hypot(cen[0] - c.x, cen[1] - c.y);
        if (d < pd) { pd = d; pick = p; }
      }
      let cen = centroid(pick);
      const ci = { X: Math.round(cen[0]), Y: Math.round(cen[1]) };
      if (CL.Clipper.PointInPolygon(ci, pick) === 0) { // non-convex leftover: nearest vertex
        let bv = pick[0], bd = Infinity;
        for (const q of pick) { const d = Math.hypot(q.X - cen[0], q.Y - cen[1]); if (d < bd) { bd = d; bv = q; } }
        cen = [bv.X, bv.Y];
      }
      return [Math.round(cen[0]), Math.round(cen[1])];
    }

    function centroid(p) {
      let a = 0, cx = 0, cy = 0;
      for (let i = 0, n = p.length, j = n - 1; i < n; j = i++) {
        const f = p[j].X * p[i].Y - p[i].X * p[j].Y;
        a += f; cx += (p[j].X + p[i].X) * f; cy += (p[j].Y + p[i].Y) * f;
      }
      if (Math.abs(a) < 1e-6) { // degenerate sliver: mean of the vertices
        let sx = 0, sy = 0; for (const q of p) { sx += q.X; sy += q.Y; }
        return [sx / p.length, sy / p.length];
      }
      return [cx / (3 * a), cy / (3 * a)];
    }

    // Refill all sheets from one pool, retaining the non-filler placements.
    // Cache the free regions of the fixed obstacles across permutations.
    function refillPlan(layout, ids, queue) {
      const anchors=layout.sheets.map(s=>rebuild(s.si,s.placements.filter(p=>!ids.has(p.id))
        .map(p=>({id:p.id,t:p.t,prep:prepOf(p),x:p.xi,y:p.yi}))));
      return (order,best)=>{
        const states=[];
        let pending=order;
        for(const base of anchors) {
          if(!pending.length && !base.placed.length) continue;
          const ss={...base,placed:base.placed.slice(),bb:{...base.bb},unions:new Map()};
          const left=[];
          for(const p of pending) {
            for(const r of allowedOn(p.t,ss.si)) {
              const B=prep(p.t,r);
              if (ss.unions.has(B.uid) || !base.placed.length) continue;
              if (!base.unions.has(B.uid)) {
                const inner=ifp(ss.si,B);
                if (inner.length) placedFree(base,B,inner);
              }
              const entry=base.unions.get(B.uid);
              if (entry) ss.unions.set(B.uid,{...entry});
            }
            const pl=placeOne(ss,p.t,p.r,true);
            if(pl) addPlaced(ss,p.id,p.t,pl.B,pl.x,pl.y);
            else left.push(p);
          }
          if(ss.placed.length) states.push(ss);
          pending=left;
        }
        if(pending.length) return null;
        const trial=finish(states,[],queue,0);
        if(trial.fitness>=best.fitness) return null;
        return adoptLayout(trial.sheets.map(s=>({si:s.si,placements:s.placements.map(p=>({
          id:p.id,t:p.t,angle:p.angle,flip:p.flip,x:p.xi,y:p.yi
        }))})),[],queue,{maxFitness:best.fitness});
      };
    }

    // Remove every mover before placing any of them so a swap may use
    // space freed by a later move. Validate the complete transaction.
    function transferChain(layout, moves, queue, until = Infinity) {
      if (setsOn || layout.unplaced.length || !moves.length || Date.now() >= until) return null;
      const moving = new Map(), ids = new Set(moves.map(m => m.id));
      if (ids.size !== moves.length) return null;
      const sheets = layout.sheets.map(s => {
        const keep = [];
        for (const p of s.placements) {
          if (ids.has(p.id)) moving.set(p.id, p);
          else keep.push({ id: p.id, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi });
        }
        return { si: s.si, placements: keep };
      });
      const destinations = new Map();
      for (const { id, k } of moves) {
        const p = moving.get(id), s = sheets[k];
        if (!p || !Number.isInteger(k) || !s || Date.now() >= until) return null;
        if (!destinations.has(k)) {
          destinations.set(k, rebuild(s.si, s.placements.map(q => ({ ...q, prep: prepOf(q) }))));
        }
        const ss = destinations.get(k);
        const pl = placeOne(ss, p.t, Math.max(0, p.r | 0), true, true, false, prepOf(p));
        if (!pl) return null;
        addPlaced(ss, id, p.t, pl.B, pl.x, pl.y);
      }
      if (Date.now() >= until) return null;
      for (const [k, ss] of destinations) {
        sheets[k].placements = sheetResult(ss).placements.map(p => ({ ...p, x: p.xi, y: p.yi }));
      }
      const result = adoptLayout(sheets.filter(s => s.placements.length), [], queue,
        { maxFitness: layout.fitness, prev: layout });
      return Date.now() < until ? result : null;
    }

    function sheetResult(ss) {
      return {
        si: ss.si,
        bb: Object.assign({}, ss.bb),
        bbMM: { minX: ss.bb.minX / SCALE, minY: ss.bb.minY / SCALE, maxX: ss.bb.maxX / SCALE, maxY: ss.bb.maxY / SCALE },
        placements: [].concat(...ss.placed.map((p) => (p.members ? explode(p).map((q) => Object.assign(q, { x: q.xi / SCALE, y: q.yi / SCALE })) : [{ id: p.id, t: p.t, angle: p.prep.angle, flip: p.prep.flip, r: p.r, x: p.x / SCALE, y: p.y / SCALE, xi: p.x, yi: p.y }]))),
      };
    }

    /* A layout made elsewhere (the sparrow solver, see sparrow-bridge.js) as a result of this engine, for the first sheet of
     * sheetQueue: placements [{id, t, angle, flip, x, y}], every instance once, the pose of the engine (the part's rings in mm,
     * mirrored in x when flip, turned by angle about the origin, times 1000, plus x, y in integer microns). Nothing of the
     * layout is trusted: it must use an orientation the part may take (its list, or the same shape by symmetry; the sheet's
     * grain; any angle for a part that turns freely and is marked member: it sits in a hole of another part), and the TRUE outlines (holes included, so parts in holes are measured against the hole edge) must keep the spacing
     * and the margin: trueClear, the check of exact constructions. A layout that is only a few microns over the edge of a
     * rectangular sheet is shifted back as a whole. opts: {maxFitness: a layout that does not beat it is refused before the
     * slow checks, counts: copies per type (default: data.counts), prev: the layout (or its placements) the parts came
     * from: sets that moved as one piece get their tags g* back, see retag}. Returns what evaluate returns (fitness included), or
     * null: adoptWhy() says why. */
    let adoptWhyText = '';
    const adoptWhy = () => adoptWhyText;
    // placements of a layout made elsewhere, each looked at alone (id, type, position, the grain of sheet si, orientation): the
    // entries to build a sheet from, or a text (why not). seen: a flag per instance, the caller's (a part twice).
    function vetPlacements(placements, si, start, counts, total, seen, anyAngle) {
      const symOpts = GAh.symmetryOpts(cfg), list = [];
      for (const p of placements) {
        if (!Number.isInteger(p.id) || p.id < 0 || p.id >= total) return 'unknown part id ' + p.id;
        if (seen[p.id]) return 'part ' + p.id + ' twice';
        seen[p.id] = 1;
        if (!Number.isInteger(p.t) || p.t < 0 || p.t >= nT0 || p.id < start[p.t] || p.id >= start[p.t] + (counts[p.t] | 0)) return 'part ' + p.id + ' is not of type ' + p.t;
        if (!isFinite(p.x) || !isFinite(p.y) || !isFinite(p.angle)) return 'part ' + p.id + ': no position';
        const flip = !!p.flip;
        if (!grainOk(p.t, si, p.angle, flip)) return 'part ' + p.id + ': against the grain';
        const ty = types[p.t];
        // orientation list (angles of the engine, no further tries): symmetric duplicates are left out of it, so a pose is also
        // good when the part's symmetry maps it onto a listed one; edge-matched angles (cfg.edgeMatch) are not in the list
        // contents of a hole (p.member) turn with their host: a part that turns freely may sit at any angle there, as in a set
        // (anyAngle: the overlap-and-separate step turns parts that may turn freely by any angle: fine turns, sets)
        const free = (anyAngle || cfg.freeRotation || (cfg.bigAngles && nRot >= 4) || (p.member && setsOn)) && GAh.freeTurn(ty.orient) && (!flip || !!(ty.orient && ty.orient.flip));
        if (!free && !GAh.orientAllowed(oris[p.t], ty.rings, ty.orient, symOpts, p.angle, flip) && !(cfg.edgeMatch && typeRot[p.t] > 1 && (!flip || (ty.orient && ty.orient.flip)))) return 'part ' + p.id + ': orientation ' + p.angle + (flip ? ' mirrored' : '') + ' not allowed';
        const r = oris[p.t].findIndex((o) => !!o.flip === flip && Math.abs(canonAngle(p.t, o.angle) - canonAngle(p.t, p.angle)) < 1e-6);
        const B = r >= 0 ? prep(p.t, r) : prepAt(p.t, p.angle, flip);
        list.push({ id: p.id, t: p.t, prep: B, x: Math.round(p.x), y: Math.round(p.y) });
      }
      return list;
    }
    // the true outlines of the entries keep spacing and margin on sheet si (trueClear); a layout that is only a few microns over the
    // edge of a rectangular sheet is shifted back as a whole. {list, moved} or null (trueWhy says why)
    function trueFit(list, si, checkMode) {
      const PL = (L) => ({ place: L.map((p) => ({ t: p.t, angle: p.prep.angle, flip: p.prep.flip, x: p.x, y: p.y })) });
      const info = { checkMode };
      if (trueClear(PL(list), si, info)) return { list, moved: false };
      const sh = sheets[si], rect = sh.rings.length === 1 && sh.rings[0].length === 4 && !(sh.keepouts && sh.keepouts.length) ? pathsBBox([toPath(sh.rings[0])]) : null;
      if (rect && info.bb) {
        const m = cfg.margin * SCALE, bb = info.bb;
        const fix = (lo, hi, a, b) => (a < lo && b <= hi ? lo - a : b > hi && a >= lo ? hi - b : 0);
        const dx = fix(rect.minX + m, rect.maxX - m, bb.minX, bb.maxX), dy = fix(rect.minY + m, rect.maxY - m, bb.minY, bb.maxY);
        if ((dx || dy) && Math.abs(dx) <= 30 && Math.abs(dy) <= 30) {
          const moved = list.map((p) => Object.assign({}, p, { x: p.x + dx, y: p.y + dy }));
          if (trueClear(PL(moved), si, info)) return { list: moved, moved: true };
        }
      }
      return null;
    }
    const flatPlacements = (v) => (Array.isArray(v) ? v : v && v.sheets ? [].concat(...v.sheets.map((s) => s.placements)) : []);

    /* Sets that moved as one piece get their tags g* back (explode makes them, compact's unitsOf reads them: a set is moved as one
     * piece, a block of holes stays together). out: placements of a made result (tagged in place), prev: the placements they come from.
     * The pose of a set follows from the new pose of its first member (the members keep their poses relative to each other, rigid);
     * it only counts when every other member sits where memberPose puts it (3 microns, 0.02 degrees): parts of one set that went
     * their own ways (a pair of two units) fail that test and stay loose. Returns the number of sets tagged. */
    function retag(out, prev) {
      if (!setsOn || !prev || !prev.length) return 0;
      const byId = new Map(out.map((p) => [p.id, p]));
      const groups = new Map();
      for (const q of prev) {
        if (typeof q.gs !== 'string' || !byId.has(q.id)) continue;
        let G = groups.get(q.g);
        if (!G) groups.set(q.g, (G = []));
        G.push(q);
      }
      let tagged = 0;
      for (const G of groups.values()) {
        const gt = setOf(G[0]);
        if (gt === null) continue;
        const M = types[gt].members, by = new Array(M.length).fill(null);
        let ok = G.length === M.length;
        for (const q of G) { if (!ok) break; if (q.gs !== G[0].gs || !(q.gi >= 0 && q.gi < M.length) || by[q.gi] || M[q.gi].t !== q.t) ok = false; else by[q.gi] = byId.get(q.id); }
        if (!ok || by.some((p) => !p)) continue;
        const m0 = M[0], p0 = by[0], gf = !!p0.flip !== !!m0.flip;
        const ga = Math.round((((p0.angle - (gf ? -m0.angle : m0.angle)) % 360 + 360) % 360) * 1e9) / 1e9;
        const a = ga * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), mx = gf ? -m0.x : m0.x;
        const gx = Math.round(p0.xi - (mx * c - m0.y * s)), gy = Math.round(p0.yi - (mx * s + m0.y * c));
        const good = by.every((p, i) => {
          const q = memberPose(M[i], ga >= 360 ? 0 : ga, gf, gx, gy), d = Math.abs(q.angle - p.angle) % 360;
          return q.flip === !!p.flip && Math.min(d, 360 - d) < 0.02 && Math.abs(q.x - p.xi) <= 3 && Math.abs(q.y - p.yi) <= 3;
        });
        if (!good) continue;
        by.forEach((p, i) => Object.assign(p, { g: G[0].g, gt, gs: G[0].gs, ga: ga >= 360 ? 0 : ga, gf, gx, gy, gi: i }));
        tagged++;
      }
      return tagged;
    }

    function adopt(placements, sheetQueue, opts) {
      opts = opts || {};
      const no = (why) => { adoptWhyText = why; return null; };
      adoptWhyText = '';
      try {
        if (!sheetQueue || !sheetQueue.length) return no('no sheet');
        const si = sheetQueue[0];
        if (!Array.isArray(placements) || !placements.length) return no('no placements');
        const counts = opts.counts || patCounts, start = [];
        let total = 0;
        for (let t = 0; t < nT0; t++) { start.push(total); total += counts[t] | 0; }
        if (placements.length !== total) return no(placements.length + ' placements for ' + total + ' parts');
        const list = vetPlacements(placements, si, start, counts, total, new Uint8Array(total));
        if (typeof list === 'string') return no(list);
        const result = (L) => finish([rebuild(si, L)], [], sheetQueue, 0);
        let res = result(list);
        if (opts.maxFitness != null && !(res.fitness < opts.maxFitness - 1e-9)) return no('not better');
        const fit = trueFit(list, si);
        if (!fit) return no(trueWhy || 'not clear');
        if (fit.moved) {
          res = result(fit.list);
          if (opts.maxFitness != null && !(res.fitness < opts.maxFitness - 1e-9)) return no('not better');
        }
        if (opts.prev) retag(res.sheets[0].placements, flatPlacements(opts.prev));
        return res;
      } catch (e) {
        return no('error: ' + (e && e.message || e));
      }
    }

    /* One sheet of a layout replaced (for several sheets: sparrow works on one sheet at a time): `layout` is a result of this engine
     * (the best so far), k the index of the sheet in layout.sheets, placements [{id, t, angle, flip, x, y}] (as adopt) the new content
     * of that sheet. It must hold every part the sheet holds now (positions may differ) and may hold more: the extras, parts of the other
     * sheets or unplaced ones, which leave the place they were at (a sheet that is empty then is dropped). All other sheets keep their
     * placements (tags included) as they are. Checked as adopt does (orientation, the sheet's own grain, the true outlines on sheet k),
     * and every instance must be in the result exactly once. opts: {maxFitness, counts, prev (as adopt; default the layout)}. Returns the
     * new layout (fitness from finish; adoptedSheet: where sheet k is now) or null: adoptWhy() says why. */
    function adoptSheet(layout, k, placements, sheetQueue, opts) {
      opts = opts || {};
      const no = (why) => { adoptWhyText = why; return null; };
      adoptWhyText = '';
      try {
        if (!sheetQueue || !sheetQueue.length) return no('no sheet');
        const sk = layout && layout.sheets && layout.sheets[k];
        if (!sk) return no('no sheet ' + k);
        const si = sk.si;
        if (!Array.isArray(placements) || !placements.length) return no('no placements');
        const counts = opts.counts || patCounts, start = [];
        let total = 0;
        for (let t = 0; t < nT0; t++) { start.push(total); total += counts[t] | 0; }
        // where every part is now: exactly once in the layout
        const held = new Uint8Array(total);
        let n = 0;
        const hold = (id) => { if (!Number.isInteger(id) || id < 0 || id >= total || held[id]) return false; held[id] = 1; n++; return true; };
        for (const s of layout.sheets) for (const p of s.placements) if (!hold(p.id)) return no('the layout holds part ' + p.id + ' twice or not at all');
        for (const id of layout.unplaced || []) if (!hold(id)) return no('the layout holds part ' + id + ' twice or not at all');
        if (n !== total) return no('the layout holds ' + n + ' of ' + total + ' parts');
        const list = vetPlacements(placements, si, start, counts, total, new Uint8Array(total), !!opts.anyAngle);
        if (typeof list === 'string') return no(list);
        const now = new Set(sk.placements.map((p) => p.id)), have = new Set(list.map((p) => p.id)), out = new Set(opts.out || []);
        for (const id of out) if (!now.has(id) || have.has(id)) return no('part ' + id + ' cannot leave the sheet');
        for (const id of now) if (!have.has(id) && !out.has(id)) return no('part ' + id + ' is no longer on the sheet');
        const E = new Set(); // the extras
        for (const id of have) if (!now.has(id)) E.add(id);
        // the other sheets without the extras (an empty one is dropped); fresh states only for the fitness, the placements stay
        const base = [];
        layout.sheets.forEach((s, j) => {
          if (j === k) { base.push({ k: true }); return; }
          const keep = E.size ? s.placements.filter((p) => !E.has(p.id)) : s.placements;
          if (!keep.length) return;
          base.push({ s, keep, same: keep.length === s.placements.length, state: rebuild(s.si, keep.map((p) => ({ id: p.id, t: p.t, prep: prepOf(p), x: p.xi, y: p.yi }))) });
        });
        const ki = base.findIndex((b) => b.k);
        // a swap: the parts that left sheet k are placed by the engine on the other sheets (the last one first); no place: no swap
        if (out.size) {
          const order = base.map((b, i) => i).filter((i) => i !== ki).reverse();
          for (const p of sk.placements.filter((q) => out.has(q.id)).sort((a, b) => prepOf(b).area - prepOf(a).area)) {
            if (typeof p.gs === 'string') return no('part ' + p.id + ' belongs to a set');
            let put = false;
            for (const i of order) {
              const pl = placeOne(base[i].state, p.t, p.r, true, true);
              if (!pl) continue;
              addPlaced(base[i].state, p.id, p.t, pl.B, pl.x, pl.y);
              base[i].added = true; base[i].same = false; put = true; break;
            }
            if (!put) return no('no place for part ' + p.id);
          }
        }
        const left = layout.unplacedItems || (layout.unplaced || []).map((id) => { let t = 0; while (t + 1 < nT0 && id >= start[t + 1]) t++; return { id, t, r: 0 }; });
        const remaining = left.filter((it) => !E.has(it.id)).map((it) => ({ id: it.id, t: it.t, r: it.r }));
        const prev = flatPlacements(opts.prev || layout);
        const build = (L) => {
          const res = finish(base.map((b) => (b.k ? rebuild(si, L) : b.state)), remaining, sheetQueue, layout.broken > 0 ? layout.broken | 0 : 0);
          res.sheets = res.sheets.map((r, i) => {
            if (base[i].k) return r;
            if (base[i].same) return Object.assign({}, base[i].s);
            if (!base[i].added) return Object.assign(r, { placements: base[i].keep });
            const old = new Map(base[i].keep.map((p) => [p.id, p]));
            return Object.assign(r, { placements: r.placements.map((p) => old.get(p.id) || p) }); // (the parts that were there keep their tags)
          });
          res.adoptedSheet = ki;
          return res;
        };
        let res = build(list);
        if (opts.maxFitness != null && !(res.fitness < opts.maxFitness - 1e-9)) return no('not better');
        const fit = trueFit(list, si);
        if (!fit) return no(trueWhy || 'not clear');
        if (fit.moved) {
          res = build(fit.list);
          if (opts.maxFitness != null && !(res.fitness < opts.maxFitness - 1e-9)) return no('not better');
        }
        retag(res.sheets[ki].placements, prev);
        return res;
      } catch (e) {
        return no('error: ' + (e && e.message || e));
      }
    }

    /* The cheap way to fill sheet k: the engine puts parts of cands ([{id, t, r}] in the order to try, from other sheets or unplaced) into
     * the gaps and the free strip of the sheet, one by one where they fit. The result goes through adoptSheet (all its checks); null when
     * nothing fits (adoptWhy). opts: as adoptSheet. */
    function fillGaps(layout, k, cands, sheetQueue, opts) {
      opts = opts || {};
      adoptWhyText = '';
      try {
        const sk = layout && layout.sheets && layout.sheets[k];
        if (!sk) { adoptWhyText = 'no sheet ' + k; return null; }
        const ss = rebuild(sk.si, sk.placements.map((p) => ({ id: p.id, t: p.t, prep: prepOf(p), x: p.xi, y: p.yi })));
        const add = [];
        for (const c of cands) {
          const pl = placeOne(ss, c.t, c.r | 0, true, true);
          if (!pl) continue;
          addPlaced(ss, c.id, c.t, pl.B, pl.x, pl.y);
          add.push({ id: c.id, t: c.t, angle: pl.B.angle, flip: !!pl.B.flip, x: pl.x, y: pl.y });
        }
        if (!add.length) { adoptWhyText = 'nothing fits'; return null; }
        const placements = sk.placements.map((p) => Object.assign({}, p, { x: p.xi, y: p.yi, member: typeof p.gs === 'string' && p.gi > 0 })).concat(add);
        return adoptSheet(layout, k, placements, sheetQueue, { maxFitness: opts.maxFitness, prev: opts.prev || layout, counts: opts.counts });
      } catch (e) {
        adoptWhyText = 'error: ' + (e && e.message || e);
        return null;
      }
    }

    // the part types' first ids: [start of type 0, ...] and the total, for counts (default: data.counts)
    const idRanges = (counts) => { const start = []; let total = 0; for (let t = 0; t < nT0; t++) { start.push(total); total += counts[t] | 0; } return { start, total }; };
    const typeOfInstance = (id, start) => { let t = 0; while (t + 1 < nT0 && id >= start[t + 1]) t++; return t; };

    /* The content of one sheet made elsewhere, looked at alone (as adopt does: orientation, grain of sheet si, true outlines, a few microns
     * over the edge shifted back): the placements (moved when shifted) or null (adoptWhy). Parts need not be all of the job. */
    function fitSheet(placements, si, opts) {
      opts = opts || {};
      adoptWhyText = '';
      const no = (why) => { adoptWhyText = why; return null; };
      try {
        if (!Array.isArray(placements) || !placements.length) return no('no placements');
        const counts = opts.counts || patCounts, R = idRanges(counts);
        const list = vetPlacements(placements, si, R.start, counts, R.total, new Uint8Array(R.total), !!opts.anyAngle);
        if (typeof list === 'string') return no(list);
        const fit = trueFit(list, si);
        if (!fit) return no(trueWhy || 'not clear');
        if (!fit.moved) return placements;
        const at = new Map(fit.list.map((p) => [p.id, p]));
        return placements.map((p) => Object.assign({}, p, { x: at.get(p.id).x, y: at.get(p.id).y }));
      } catch (e) {
        return no('error: ' + (e && e.message || e));
      }
    }

    /* A whole layout made elsewhere (sparrow packed it sheet by sheet): sheets [{si, placements}] in the order of the layout, unplaced: ids
     * of the parts that have no place. Every instance exactly once, every sheet checked as adopt does. opts: {maxFitness, counts, prev,
     * anyAngle (as adoptSheet: parts that may turn freely may sit at any angle; grain and orientation limits still apply)}.
     * Returns the layout (fitness from finish) or null (adoptWhy). */
    function adoptLayout(sheetList, unplaced, sheetQueue, opts) {
      opts = opts || {};
      adoptWhyText = '';
      const no = (why) => { adoptWhyText = why; return null; };
      try {
        if (!sheetQueue || !sheetQueue.length) return no('no sheet');
        const counts = opts.counts || patCounts, R = idRanges(counts), seen = new Uint8Array(R.total);
        const lists = [];
        const available = new Map();
        for (const si of sheetQueue) available.set(si, (available.get(si) || 0) + 1);
        for (const sh of sheetList) {
          if (!available.get(sh.si)) return no('sheet ' + sh.si + ' unavailable');
          available.set(sh.si, available.get(sh.si) - 1);
          if (!Array.isArray(sh.placements) || !sh.placements.length) return no('an empty sheet');
          const list = vetPlacements(sh.placements, sh.si, R.start, counts, R.total, seen, !!opts.anyAngle);
          if (typeof list === 'string') return no(list);
          lists.push(list);
        }
        const remaining = [];
        for (const id of unplaced || []) {
          if (!Number.isInteger(id) || id < 0 || id >= R.total || seen[id]) return no('unplaced part ' + id + ' twice or unknown');
          seen[id] = 1; remaining.push({ id, t: typeOfInstance(id, R.start), r: 0 });
        }
        if (seen.some((v) => !v)) return no('a part is missing');
        const build = (L) => finish(L.map((l, i) => rebuild(sheetList[i].si, l)), remaining, sheetQueue, 0);
        let res = build(lists);
        if (opts.maxFitness != null && !(res.fitness < opts.maxFitness - 1e-9)) return no('not better');
        let moved = false;
        for (let i = 0; i < lists.length; i++) {
          const fit = trueFit(lists[i], sheetList[i].si, opts.checkMode);
          if (!fit) return no(trueWhy || 'not clear');
          if (fit.moved) { lists[i] = fit.list; moved = true; }
        }
        if (moved) {
          res = build(lists);
          if (opts.maxFitness != null && !(res.fitness < opts.maxFitness - 1e-9)) return no('not better');
        }
        const prev = opts.prev ? flatPlacements(opts.prev) : null;
        if (prev) res.sheets.forEach((s) => retag(s.placements, prev));
        return res;
      } catch (e) {
        return no('error: ' + (e && e.message || e));
      }
    }

    /* Does each part type fit on at least one sheet in at least one allowed orientation (margin,
     * keepouts, grain and the part spacing halo included)? why[t] is '' when it fits. */
    function check() {
      const fits = [], why = [], turn = [];
      const mm = (v) => (Math.max(0, v - cfg.spacing * SCALE) / SCALE).toFixed(1); // without the spacing halo
      for (let t = 0; t < nT0; t++) {
        let ok = false, anyOri = false, bboxFits = false;
        let dims = null, usable = null;
        for (let si = 0; si < sheets.length && !ok; si++) {
          const L = allowedOn(t, si);
          if (!L.length) continue;
          anyOri = true;
          const S = prepSheet(si);
          if (!S.rings.length) continue;
          const sw = S.bb.maxX - S.bb.minX, sh = S.bb.maxY - S.bb.minY;
          if (!usable || sw * sh > usable[0] * usable[1]) usable = [sw, sh];
          for (const o of L) {
            const B = prep(t, o);
            const bw = B.bb.maxX - B.bb.minX, bh = B.bb.maxY - B.bb.minY;
            if (!dims || bw * bh < dims[0] * dims[1]) dims = [bw, bh];
            if (bw <= sw + 2 * EPS && bh <= sh + 2 * EPS) bboxFits = true;
            if (ifp(si, B).length) { ok = true; break; }
          }
        }
        fits.push(ok);
        if (ok) { why.push(''); turn.push(null); continue; }
        // Only for parts that don't fit at their allowed angles: is there an angle at which they
        // do? Find the angle whose bounding box fits each sheet best (GA.fitAngle), then confirm
        // with the exact shape there (and turned 180 degrees). Found -> turn[t] = angle; the app
        // adds it to the part's allowed angles (orient.extraAngles).
        let found = null, closest = null, blockedBy = '';
        const base = prepAt(t, 0, false);
        const ring = base.rings[0].map((q) => [q.X, q.Y]);
        for (let si = 0; si < sheets.length && !found; si++) {
          const S = prepSheet(si);
          if (!S.rings.length) continue;
          const fa = GAh.fitAngle(ring, S.bb.maxX - S.bb.minX, S.bb.maxY - S.bb.minY);
          if (!fa) continue;
          if (!closest || fa.f < closest.f) closest = fa;
          if (fa.f > 1 + 1e-9) continue;
          for (const a of [fa.angle, fa.angle + 180]) {
            if (typeRot[t] === 1) { blockedBy = 'rotation'; break; }
            if (!grainOk(t, si, a, false)) { blockedBy = 'grain'; continue; }
            if (ifp(si, prepAt(t, a, false)).length) { found = { angle: Math.round((a % 360) * 100) / 100, si }; break; }
          }
        }
        turn.push(found ? found.angle : null);
        const deg = (a) => (Math.round(a * 10) / 10) + '°';
        if (found) why.push(`Only fits turned to ${deg(found.angle)}: that angle is added to this part's rotations.`);
        else if (!sheets.length) why.push('No sheets.');
        else if (!anyOri) why.push('No allowed orientation lines the part grain up with a sheet grain.');
        else if (!usable) why.push('The margin leaves no usable area on any sheet.');
        else if (blockedBy === 'rotation') why.push(`Would fit turned to ${deg(closest.angle)}, but rotation is off for this part (⟳ to allow it).`);
        else if (blockedBy === 'grain') why.push(`Would fit turned to ${deg(closest.angle)}, but that goes against the grain.`);
        else if (closest && closest.f > 1 + 1e-9) why.push(`Too big: even turned to the best angle (${deg(closest.angle)}) the part needs ${mm(closest.w)} × ${mm(closest.h)} mm; the largest sheet area inside the margin is ${mm(usable[0])} × ${mm(usable[1])} mm.`);
        else if (!bboxFits) why.push(`Too big: the part is ${mm(dims[0])} × ${mm(dims[1])} mm, the largest sheet area inside the margin is ${mm(usable[0])} × ${mm(usable[1])} mm.`);
        else why.push('Does not fit inside any sheet: blocked by the sheet outline, its holes or keepouts.');
      }
      return { fits, why, turn };
    }

    // the sets made so far (tests, tools): [{t, members, level, blocks, fill, rings}]
    const setTypes = () => types.slice(nT0).map((ty, i) => ({ t: nT0 + i, members: ty.members, level: ty.level || 0, blocks: ty.blocks || [], fill: infoOf(nT0 + i).fill, rings: ty.rings }));
    /* Debug mode (data.debug, see js/profiler.js): the main functions are replaced by timed copies (they are function declarations, so every
     * call inside the engine goes through the copy). Only when the profiler is on; a normal run is not changed. */
    if (data.debug && Prof && Prof.enabled()) {
      const F = Prof.fn;
      if (!profiledModule) {
        profiledModule = true;
        clip = F('core.clip', clip); offsetPaths = F('core.offsetPaths', offsetPaths); roundGrow = F('core.roundGrow', roundGrow);
        Prof.wrap(CL.Clipper.prototype, 'Execute', 'clipper.Execute');
        Prof.wrap(CL.ClipperOffset.prototype, 'Execute', 'clipper.offset.Execute');
        Prof.wrap(CL.Clipper, 'Minkowski', 'clipper.Minkowski');
        Prof.wrap(CL.Clipper, 'MinkowskiSum', 'clipper.MinkowskiSum');
        if (Mink) for (const k of Object.keys(Mink)) if (typeof Mink[k] === 'function') Mink[k] = F('minkowski.' + k, Mink[k]);
      }
      evaluate = F('core.evaluate', evaluate); placeOne = F('core.placeOne', placeOne); nfp = F('core.nfp', nfp); storedNfp = F('core.storedNfp', storedNfp); outerNfp = F('core.outerNfp', outerNfp);
      ifp = F('core.ifp', ifp); prepAt = F('core.prepAt', prepAt); prepSheet = F('core.prepSheet', prepSheet); outlineNfp = F('core.outlineNfp', outlineNfp);
      innerFit = F('core.innerFit', innerFit); placedFree = F('core.placedFree (free-region cache)', placedFree); bestIn = F('core.bestIn', bestIn);
      limitClip = F('core.limitClip', limitClip); trueFit = F('core.trueFit', trueFit); trueClear = F('core.trueClear', trueClear);
      vetPlacements = F('core.vetPlacements', vetPlacements); retag = F('core.retag', retag); finish = F('core.finish', finish); rebuild = F('core.rebuild', rebuild);
      adopt = F('core.adopt', adopt); adoptSheet = F('core.adoptSheet', adoptSheet); fillGaps = F('core.fillGaps', fillGaps); adoptLayout = F('core.adoptLayout', adoptLayout);
      patterns = F('core.patterns', patterns); setPlan = F('core.setPlan', setPlan); distribute = F('core.distribute', distribute);
      const compact0 = compact; // the phases of the compaction (empty the last sheet, make room, squeeze), timed from the phase messages
      compact = F('core.compact', function (layout, sheetQueue, budgetMs, onImprove, onPhase) {
        let cur = null, ts = 0;
        const flush = () => { if (cur) Prof.add('core.compact:' + cur, Date.now() - ts); cur = null; };
        try { return compact0(layout, sheetQueue, budgetMs, onImprove, (p) => { flush(); cur = p.phase; ts = Date.now(); if (onPhase) onPhase(p); }); } finally { flush(); }
      });
    }
    // For the beam filler (js/tight-fill.js), which builds sheets part by part on this engine's own states: newSheet(si) a fresh
    // state, addPlaced(state, id, t, shape, x, y) puts a prepared shape on it, placedFree(state, shape, ifp) the regions where
    // the shape still fits (cached in the state), thick(ring) false for the numerical needles among them.
    const inner = { newSheet, addPlaced, placedFree, thick };

    return { inner, holeTrees, setHoleTrees, evaluate, compact, emptyOffcut: emptyLayout, distribute, check, adopt, adoptSheet, fillGaps, adoptLayout, refillPlan, transferChain, fitSheet, adoptWhy, patterns, setPatterns, prep, prepAt, prepOf, nfp, outerNfp, ifp, prepSheet, allowedOn, pickOri, freeEdges, stats, angles, oris, nOri, cfg, setTypes, setPlan, nT0 };
  }

  const NestCore = { tightGrow, roundGrow, create, quickClip, quickPays, SCALE, measureOffcut: Off.measureOffcut, largestEmpty: Off.largestEmpty };
  root.NestCore = NestCore;
  if (typeof module !== 'undefined' && module.exports) module.exports = NestCore;
})(typeof self !== 'undefined' ? self : globalThis);
