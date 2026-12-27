/* Turn raw contours from an importer into nestable parts.
 *  - open chains whose end points meet are joined into closed contours (typical for DXF lines/arcs)
 *  - closed contours nest even-odd: an outline is a part, a contour directly inside it is a hole,
 *    and a contour inside that hole is a separate part again (part-in-part drawings);
 *    with opts.nested = 'keep' every outer outline keeps everything inside it as one part instead
 *    (logos, layered drawings): empty holes stay holes, filled holes become cut lines
 *  - a shape that sticks out over the edge of a bigger one drawn on another layer (a pocket the cutter runs out of)
 *    stays with that part as a cut line; on the same layer, or without layers, they are two parts
 *  - part.layers {outer, holes, extras}: the layer each line was drawn on (DXF), left out when there are none
 *  - opts.roles ({layer: role}, see layerRoles): what the lines of a layer are. 'cut' = outlines and holes, as above;
 *    'op' = work on a part (pocket, drill hole): never a part or a hole of its own, stays with the part it lies on, and other
 *    parts keep their distance from it (cutOutline); 'info' = the same, but it does not count for the spacing
 *    (extras[i].info); 'drop' = left out. Without opts.roles every layer is 'cut'
 *  - opts.together: 'groups' = the shapes of one group of the drawing (contour.grp) are one part, 'all' = the whole drawing is
 *    one part (js/joined.js)
 *  - open lines (engraving, ...) travel with the part they are drawn on
 *  - opts.outerAsSheet: when there is exactly one outermost outline, it becomes result.sheet
 *    ({outer, origin, w, h, area, texts?}) and everything inside moves up one level (part outlines are
 *    no longer holes) before the even-odd / keep rules
 *  - opts.texts ([{x, y, h, rot, str, anchor}] as from the DXF importer): each text goes to the smallest part
 *    around its base point (p.texts, in part coordinates); the rest to the sheet or result.looseTexts
 *  - result.nested.single (+ nested.outer {rect, inside}): one outline holds all other shapes */
(function (root) {
  'use strict';
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);
  const Curves = root.Curves || (typeof require !== 'undefined' ? require('./curves.js') : null);

  // Contours may carry .curve (the exact arcs / Béziers, see curves.js): joined chains get the joined curve,
  // as long as one of their pieces has curves (straight pieces are added as lines)
  const Joined = root.Joined || (typeof require !== 'undefined' ? require('./joined.js') : null);

  function joinOpen(contours, tol) {
    const closed = [], open = [], openCurve = [], openLayer = [], openGrp = [];
    const t2 = tol * tol;
    for (const c of contours) {
      if (c.pts.length < 2) continue;
      if (c.closed) { if (c.pts.length >= 3) closed.push(c); continue; }
      if (c.pts.length > 2 && Geo.dist2(c.pts[0], c.pts[c.pts.length - 1]) <= t2) {
        const o = { pts: c.pts.slice(0, -1), closed: true, layer: c.layer, grp: c.grp };
        if (c.curve && Curves) o.curve = Curves.withClosed(c.curve, true);
        closed.push(o);
      } else { open.push(c.pts.slice()); openCurve.push(c.curve || null); openLayer.push(c.layer); openGrp.push(c.grp); }
    }
    const anyCurve = !!Curves && openCurve.some(Boolean);
    const curveOf = (i) => openCurve[i] || Curves.polyline(open[i], false);
    // spatial hash of open-chain end points
    const cell = Math.max(tol * 4, 1e-6);
    const key = (p) => Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell);
    const grid = new Map();
    const add = (i, end) => {
      const p = end ? open[i][open[i].length - 1] : open[i][0];
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      const k = cx + ',' + cy;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([i, end]);
    };
    open.forEach((_, i) => { add(i, false); add(i, true); });
    const used = new Uint8Array(open.length);
    const find = (p, self) => {
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      let best = null, bd = t2;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const l = grid.get((cx + dx) + ',' + (cy + dy));
        if (!l) continue;
        for (const [i, end] of l) {
          if (used[i] || i === self) continue;
          const q = end ? open[i][open[i].length - 1] : open[i][0];
          const d = Geo.dist2(p, q);
          if (d <= bd) { bd = d; best = [i, end]; }
        }
      }
      return best;
    };
    const stillOpen = [];
    for (let i = 0; i < open.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let chain = open[i].slice();
      let curve = anyCurve ? curveOf(i) : null, curved = !!openCurve[i];
      // grow forward then backward
      for (let dir = 0; dir < 2; dir++) {
        for (;;) {
          const tail = chain[chain.length - 1];
          if (chain.length > 2 && Geo.dist2(tail, chain[0]) <= t2) break;
          const f = find(tail, -1);
          if (!f) break;
          used[f[0]] = 1;
          const seg = f[1] ? open[f[0]].slice().reverse() : open[f[0]];
          for (let k = 1; k < seg.length; k++) chain.push(seg[k]);
          if (curve) { const c = curveOf(f[0]); curve = Curves.concat(curve, f[1] ? Curves.reverse(c) : c); curved = curved || !!openCurve[f[0]]; }
        }
        chain.reverse();
        if (curve) curve = Curves.reverse(curve);
      }
      const o = { pts: chain, closed: false, layer: openLayer[i], grp: openGrp[i] };
      if (chain.length > 3 && Geo.dist2(chain[0], chain[chain.length - 1]) <= t2) {
        chain.pop();
        o.closed = true;
        if (curve && curved) o.curve = Curves.withClosed(curve, true);
        closed.push(o);
      } else {
        if (curve && curved) o.curve = curve;
        stillOpen.push(o);
      }
    }
    return { closed, open: stillOpen };
  }

  function dedupeRing(pts) {
    const out = [];
    for (const p of pts) {
      if (!out.length || Geo.dist2(out[out.length - 1], p) > 1e-12) out.push(p);
    }
    while (out.length > 2 && Geo.dist2(out[0], out[out.length - 1]) < 1e-12) out.pop();
    return out;
  }

  function samplePoints(pts) {
    const n = pts.length;
    return [pts[0], pts[Math.floor(n / 3)], pts[Math.floor((2 * n) / 3)]];
  }

  function inside(inner, outer) {
    let votes = 0;
    for (const p of samplePoints(inner.pts)) if (Geo.pointInPolygon(p, outer.pts)) votes++;
    return votes >= 2;
  }

  /* The layers of a drawing with what their lines are: [{layer ('' = none), n (lines), role, guess}]. The role is guessed
   * from the name, given ({layer: role}) goes first. */
  const ROLES = ['cut', 'op', 'info', 'drop'];
  const OP_NAME = /pocket|(^|[^a-z])scor(e|ing)(?![a-z])|drill|bor(e|ing)(?![a-z])|counter.?(bore|sink)|groove|dado|rabbet|rebate|engrav|chamfer|v.?carve|(^|[^a-z])(boor|boren|boringen|kamer|groef|sponning|graveren|gravure|poche|per[cç]age|rainure|taladr\w*|cajera|ranura|tasche|bohr\w*|nut)(?![a-z])/i;
  const INFO_NAME = /(^|[^a-z])(info\w*|texts?|tekst\w*|labels?|notes?|annot\w*|dims?|dimensions?|remarks?|comments?|title.?block|maten|maatvoering|cotes?|cotas?)(?![a-z])/i;
  const layerKey = (l) => (l == null || l === '0' ? '' : String(l));
  function layerRoles(contours, given) {
    const by = new Map();
    for (const c of contours) { const k = layerKey(c.layer); by.set(k, (by.get(k) || 0) + 1); }
    const list = [...by].map(([layer, n]) => {
      const guess = INFO_NAME.test(layer) ? 'info' : OP_NAME.test(layer) ? 'op' : 'cut';
      return { layer, n, guess, role: guess };
    });
    if (list.length && !list.some((l) => l.guess === 'cut')) for (const l of list) l.role = l.guess = 'cut'; // (something must be the outline)
    if (given) for (const l of list) if (Object.prototype.hasOwnProperty.call(given, l.layer) && ROLES.includes(given[l.layer])) l.role = given[l.layer];
    return list;
  }

  function buildParts(contours, opts) {
    opts = opts || {};
    const tol = opts.joinTolerance || 0.05;
    const roleOf = (c) => (opts.roles && opts.roles[layerKey(c.layer)]) || 'cut';
    const stays = []; // lines of 'op' and 'info' layers
    if (opts.roles) {
      for (const role of ['op', 'info']) {
        const l = contours.filter((c) => roleOf(c) === role);
        if (!l.length) continue;
        const q = joinOpen(l, tol);
        for (const c of q.closed.concat(q.open)) stays.push({ pts: c.closed ? dedupeRing(c.pts) : c.pts, closed: !!c.closed, curve: c.curve || null, layer: c.layer, info: role === 'info' });
      }
      contours = contours.filter((c) => roleOf(c) === 'cut');
    }
    const j = joinOpen(contours, tol);
    const closed = j.closed.map((c) => ({ pts: dedupeRing(c.pts), curve: c.curve || null, layer: c.layer, grp: c.grp })).filter((c) => c.pts.length >= 3);
    for (const c of closed) { c.area = Math.abs(Geo.area(c.pts)); c.bb = Geo.bbox(c.pts); }
    const minArea = opts.minArea || 1e-4;
    let cs = closed.filter((c) => c.area > minArea).sort((a, b) => b.area - a.area);
    // containment tree
    for (let i = 0; i < cs.length; i++) {
      const c = cs[i];
      c.children = [];
      c.parent = null;
      for (let k = i - 1; k >= 0; k--) { // smallest container first (sorted by area desc)
        const o = cs[k];
        if (o.area <= c.area) continue;
        if (c.bb.minX < o.bb.minX || c.bb.maxX > o.bb.maxX || c.bb.minY < o.bb.minY || c.bb.maxY > o.bb.maxY) continue;
        if (inside(c, o)) { c.parent = o; o.children.push(c); break; }
      }
    }
    for (const c of cs) c.depth = c.parent ? c.parent.depth + 1 : 0; // parents come first (area desc)
    // one outline around everything else: it may be the sheet the drawing was laid out on
    const tops0 = cs.filter((c) => c.depth === 0);
    const single = tops0.length === 1 && cs.length > 1;
    const outerInfo = tops0.length === 1 ? { rect: isRect(tops0[0].pts, 0.1), inside: tops0[0].children.length } : null;
    let sheet = null;
    if (opts.outerAsSheet && tops0.length === 1) {
      const s = tops0[0];
      sheet = { outer: s.pts, bb: s.bb };
      cs = cs.filter((c) => c !== s);
      for (const c of cs) { if (c.parent === s) c.parent = null; c.depth--; }
    }
    const riders = takeRiders(cs);
    if (riders.length) { const gone = new Set(riders.map((x) => x.c)); cs = cs.filter((c) => !gone.has(c)); }
    const keep = opts.nested === 'keep';
    const topOf = (c) => { while (c.parent) c = c.parent; return c; };
    let tops, idx, parts;
    if (!keep) {
      // even-odd: depth 0 is a part outline, depth 1 a hole in it, depth 2 a separate part
      // lying inside that hole (cut free, e.g. part-in-part layouts), depth 3 its hole, ...
      tops = cs.filter((c) => c.depth % 2 === 0);
      parts = tops.map((t) => ({ outer: t.pts, holes: [], extras: [], bb: Object.assign({}, t.bb), cv: { outer: t.curve, holes: [], extras: [] }, ly: { outer: t.layer, holes: [], extras: [] } }));
      idx = new Map(tops.map((t, i) => [t, i]));
      for (const c of cs) if (c.depth % 2 === 1) { const p = parts[idx.get(c.parent)]; p.holes.push(c.pts); p.cv.holes.push(c.curve); p.ly.holes.push(c.layer); }
    } else {
      // keep each outer outline whole: everything inside it stays with it. An empty hole is still a
      // hole (other parts may nest in it); a hole with shapes inside, and those shapes, become cut
      // lines of the part, and the nesting treats that area as solid so nothing lands on them.
      tops = cs.filter((c) => c.depth === 0);
      parts = tops.map((t) => ({ outer: t.pts, holes: [], extras: [], bb: Object.assign({}, t.bb), cv: { outer: t.curve, holes: [], extras: [] }, ly: { outer: t.layer, holes: [], extras: [] } }));
      idx = new Map(tops.map((t, i) => [t, i]));
      for (const c of cs) {
        if (c.depth === 0) continue;
        const p = parts[idx.get(topOf(c))];
        if (c.depth === 1 && !c.children.length) { p.holes.push(c.pts); p.cv.holes.push(c.curve); p.ly.holes.push(c.layer); }
        else { p.extras.push({ pts: c.pts, closed: true }); p.cv.extras.push(c.curve); p.ly.extras.push(c.layer); }
      }
    }
    for (const { c, host } of riders) { const hp = parts[idx.get(host)]; hp.extras.push({ pts: c.pts, closed: true }); hp.cv.extras.push(c.curve); hp.ly.extras.push(c.layer); }
    let dropped = 0;
    for (const o of j.open) {
      // open geometry belongs to the smallest closed contour containing its first point;
      // if that is a hole, it travels with the part the hole belongs to
      let host = null, ha = Infinity;
      const p = o.pts[0];
      for (const t of cs) {
        if (t.area >= ha || p[0] < t.bb.minX || p[0] > t.bb.maxX || p[1] < t.bb.minY || p[1] > t.bb.maxY) continue;
        if (Geo.pointInPolygon(p, t.pts)) { host = t; ha = t.area; }
      }
      if (host) host = keep ? topOf(host) : host.depth % 2 === 1 ? host.parent : host;
      if (host) { const hp = parts[idx.get(host)]; hp.extras.push({ pts: o.pts, closed: false }); hp.cv.extras.push(o.curve || null); hp.ly.extras.push(o.layer); } else dropped++;
    }
    for (const c of stays) {
      const host = stayHost(c, tops);
      if (!host) { if (!c.info) dropped++; continue; }
      const hp = parts[idx.get(host)], e = { pts: c.pts, closed: c.closed };
      if (c.info) e.info = true;
      hp.extras.push(e); hp.cv.extras.push(c.curve); hp.ly.extras.push(c.layer);
    }
    // texts (information only, never cut) go with the smallest part around their base point
    const looseTexts = [];
    if (opts.texts && opts.texts.length) {
      for (const t of opts.texts) {
        const host = hostOf([t.x, t.y], cs, keep, topOf);
        if (host) (parts[idx.get(host)].texts = parts[idx.get(host)].texts || []).push(t);
        else if (sheet && Geo.pointInPolygon([t.x, t.y], sheet.outer)) (sheet.texts = sheet.texts || []).push(t);
        else looseTexts.push(Object.assign({}, t));
      }
    }
    const shText = (t, bx, by) => { const o = Object.assign({}, t, { x: t.x - bx, y: t.y - by }); delete o.layer; return o; };
    // normalise each part to its own origin
    for (const p of parts) {
      const bx = p.bb.minX, by = p.bb.minY;
      const sh = (pts) => pts.map((q) => [q[0] - bx, q[1] - by]);
      p.outer = sh(p.outer);
      p.holes = p.holes.map(sh);
      p.extras = p.extras.map((e) => (e.info ? { pts: sh(e.pts), closed: e.closed, info: true } : { pts: sh(e.pts), closed: e.closed }));
      // exact curves per ring (null = straight lines only), in part coordinates; left out when there are none
      const cv = p.cv;
      delete p.cv;
      if (Curves && (cv.outer || cv.holes.some(Boolean) || cv.extras.some(Boolean))) {
        const shc = (c) => (c ? Curves.translate(c, -bx, -by) : null);
        p.curves = { outer: shc(cv.outer), holes: cv.holes.map(shc), extras: cv.extras.map(shc) };
      }
      const ly = p.ly;
      delete p.ly;
      const named = (l) => (l == null || l === '' || l === '0' ? null : l);
      if ([ly.outer].concat(ly.holes, ly.extras).some(named)) p.layers = { outer: named(ly.outer), holes: ly.holes.map(named), extras: ly.extras.map(named) };
      if (p.texts) p.texts = p.texts.map((t) => shText(t, bx, by));
      p.origin = [bx, by];
      p.w = p.bb.maxX - p.bb.minX; p.h = p.bb.maxY - p.bb.minY;
      p.area = Math.abs(Geo.area(p.outer)) - p.holes.reduce((s, h) => s + Math.abs(Geo.area(h)), 0);
      delete p.bb;
    }
    // shapes lying inside a hole of another shape (depth >= 2): the importer asks whether to keep
    // those drawings whole or split them into separate parts
    const inHoles = cs.filter((c) => c.depth >= 2).length;
    const maxDepth = cs.reduce((m, c) => Math.max(m, c.depth), 0);
    const nested = { inHoles, maxDepth, outlines: cs.filter((c) => c.depth === 0).length };
    // shapes that stay together as one part: opts.together = 'groups' (as grouped in the drawing) or 'all' (the whole drawing)
    const byGroup = new Map();
    tops.forEach((t, i) => { const k = opts.together === 'all' ? 'all' : t.grp == null ? 'one ' + i : t.grp; if (!byGroup.has(k)) byGroup.set(k, []); byGroup.get(k).push(i); });
    nested.groups = new Set(tops.filter((t, i) => t.grp != null && tops.some((u, k) => k !== i && u.grp === t.grp)).map((t) => t.grp)).size;
    if ((opts.together === 'all' || opts.together === 'groups') && byGroup.size < parts.length) parts = [...byGroup.values()].map((l) => (l.length > 1 ? Joined.make(l.map((i) => ({ p: parts[i] }))) : parts[l[0]]));
    // single: one outline with everything else inside it (the "is it your sheet?" question applies);
    // outer: is that outline a rectangle, and how many shapes sit directly inside it
    if (single) { nested.single = true; nested.outer = outerInfo; }
    const res = { parts, droppedOpen: dropped, nested };
    if (sheet) {
      const bx = sheet.bb.minX, by = sheet.bb.minY;
      res.sheet = { outer: sheet.outer.map((q) => [q[0] - bx, q[1] - by]), origin: [bx, by], w: sheet.bb.maxX - bx, h: sheet.bb.maxY - by, area: Math.abs(Geo.area(sheet.outer)) };
      if (sheet.texts) res.sheet.texts = sheet.texts.map((t) => shText(t, bx, by));
    }
    if (opts.texts) res.looseTexts = looseTexts;
    return res;
  }

  // The part a line of an 'op' or 'info' layer lies on: the outline that holds most of it (of equals the smallest)
  function stayHost(c, tops) {
    const b = Geo.bbox(c.pts), n = c.pts.length, probe = [[(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]];
    for (let i = 0; i < n - (c.closed ? 0 : 1); i++) { const p = c.pts[i], q = c.pts[(i + 1) % n]; for (const t of [0.02, 0.25, 0.5, 0.75, 0.98]) probe.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    let host = null, most = 0;
    for (const t of tops) {
      if (b.minX > t.bb.maxX || b.maxX < t.bb.minX || b.minY > t.bb.maxY || b.maxY < t.bb.minY) continue;
      let hits = probe.reduce((s, p) => s + (Geo.pointInPolygon(p, t.pts) ? 1 : 0), 0);
      if (!hits && c.closed && t.pts.some((p) => Geo.pointInPolygon(p, c.pts))) hits = 0.5; // (work that covers the part)
      if (hits > most || (hits && hits === most && t.area < host.area)) { most = hits; host = t; }
    }
    return host;
  }

  /* The outline other parts keep their distance from: the part's own, grown with the work that sticks out over its edge (a
   * pocket the cutter runs out of) and with holes made smaller by work that reaches into them. Lines of 'info' layers do not
   * count. p: {outer, holes, extras} -> rings [outer, ...holes]; the same arrays when nothing sticks out. */
  const outlineOf = new WeakMap();
  function cutOutline(p) {
    const plain = () => [p.outer].concat(p.holes || []);
    const joined = Joined.is(p), of = Joined.roles(p), work = (p.extras || []).filter((e, i) => !e.info && e.pts.length > 1 && !of.has(i));
    const C = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
    if ((!work.length && !joined) || !C) return plain();
    const old = outlineOf.get(p.extras);
    if (old && old.outer === p.outer && old.holes === p.holes) return old.rings;
    if (joined) { const rings = Joined.outline(p, work); outlineOf.set(p.extras, { outer: p.outer, holes: p.holes, rings }); return rings; }
    const K = 1e4, path = (r) => r.map((q) => ({ X: Math.round(q[0] * K), Y: Math.round(q[1] * K) })), back = (r) => r.map((q) => [q.X / K, q.Y / K]);
    const NZ = C.PolyFillType.pftNonZero, up = (r) => (C.Clipper.Orientation(r) ? r : r.slice().reverse());
    const op = (type, subj, clip) => { const c = new C.Clipper(), out = new C.Paths(); c.AddPaths(subj, C.PolyType.ptSubject, true); if (clip.length) c.AddPaths(clip, C.PolyType.ptClip, true); c.Execute(type, out, NZ, NZ); return out; };
    const areaOf = (l) => l.reduce((s, r) => s + C.Clipper.Area(r), 0) / (K * K);
    const outer = [up(path(p.outer))], holes = (p.holes || []).map((h) => [up(path(h))]), grow = [], bite = holes.map(() => []);
    for (const e of work) {
      let shape;
      if (e.closed && e.pts.length > 2) shape = [up(path(e.pts))];
      else { const o = new C.ClipperOffset(), out = new C.Paths(); o.AddPath(path(e.pts), C.JoinType.jtMiter, C.EndType.etOpenButt); o.Execute(out, 0.01 * K); shape = out; } // (an open line: a very thin strip)
      // drawn on the edge itself is not over it: at least a twentieth of a mm along a tenth of its length, for a line 1 mm
      let run = 0; for (let i = 1; i < e.pts.length; i++) run += Math.hypot(e.pts[i][0] - e.pts[i - 1][0], e.pts[i][1] - e.pts[i - 1][1]);
      const least = e.closed ? 0.005 * run : 0.02;
      if (areaOf(op(C.ClipType.ctDifference, shape, outer)) > least) grow.push(...shape);
      holes.forEach((h, i) => { if (areaOf(op(C.ClipType.ctIntersection, shape, h)) > least) bite[i].push(...shape); });
    }
    let rings;
    if (!grow.length && !bite.some((b) => b.length)) rings = plain();
    else {
      const all = grow.length ? op(C.ClipType.ctUnion, outer.concat(grow), []) : outer;
      const big = all.reduce((a, b) => (C.Clipper.Area(b) > C.Clipper.Area(a) ? b : a));
      rings = [grow.length ? back(big) : p.outer];
      (p.holes || []).forEach((h, i) => {
        if (!bite[i].length) rings.push(h);
        else for (const q of op(C.ClipType.ctDifference, holes[i], bite[i])) if (C.Clipper.Area(q) > K * K) rings.push(back(q));
      });
    }
    outlineOf.set(p.extras, { outer: p.outer, holes: p.holes, rings });
    return rings;
  }

  // Shapes that cross the edge of a bigger outline on another layer: [{c, host}], with whatever lies inside them.
  // Points are pulled in a little, so that shapes that only touch do not count.
  function takeRiders(cs) {
    const tops = cs.filter((c) => c.depth === 0), out = [], taken = new Set();
    if (!tops.some((c) => c.layer != null && c.layer !== tops[0].layer)) return out;
    for (let i = tops.length - 1; i > 0; i--) { // smallest first
      const c = tops[i], m = [(c.bb.minX + c.bb.maxX) / 2, (c.bb.minY + c.bb.maxY) / 2], n = c.pts.length;
      let probe = null, host = null, most = 0;
      for (let k = i - 1; k >= 0; k--) {
        const o = tops[k];
        if (o.layer == null || c.layer == null || o.layer === c.layer || o.area <= c.area || c.bb.minX >= o.bb.maxX || c.bb.maxX <= o.bb.minX || c.bb.minY >= o.bb.maxY || c.bb.maxY <= o.bb.minY) continue;
        if (!probe) {
          probe = [m];
          c.pts.forEach((p, q) => { const e = c.pts[(q + 1) % n]; for (const t of [0, 0.25, 0.5, 0.75]) { const x = p[0] + (e[0] - p[0]) * t, y = p[1] + (e[1] - p[1]) * t; probe.push([x + (m[0] - x) * 0.02, y + (m[1] - y) * 0.02]); } });
        }
        const hits = probe.reduce((s, p) => s + (Geo.pointInPolygon(p, o.pts) ? 1 : 0), 0);
        if (hits > most) { most = hits; host = o; }
      }
      if (host) { taken.add(c); out.push({ c, host }); }
    }
    const root = (c) => { while (c.parent) c = c.parent; return c; };
    const by = new Map(out.map((x) => [x.c, x]));
    for (const x of out) while (by.has(x.host)) x.host = by.get(x.host).host; // a rider on a rider goes to the part below
    if (out.length) for (const c of cs) if (c.parent && taken.has(root(c))) out.push({ c, host: by.get(root(c)).host });
    return out;
  }

  // smallest closed contour containing p, mapped to the part it belongs to
  function hostOf(p, cs, keep, topOf) {
    let host = null, ha = Infinity;
    for (const t of cs) {
      if (t.area >= ha || p[0] < t.bb.minX || p[0] > t.bb.maxX || p[1] < t.bb.minY || p[1] > t.bb.maxY) continue;
      if (Geo.pointInPolygon(p, t.pts)) { host = t; ha = t.area; }
    }
    if (!host) return null;
    return keep ? topOf(host) : host.depth % 2 === 1 ? host.parent : host;
  }

  // a rectangle: four corners (all points within tol of the bounding box edges, each box corner hit)
  function isRect(pts, tol) {
    const b = Geo.bbox(pts);
    if (!(b.maxX - b.minX > tol && b.maxY - b.minY > tol)) return false;
    const onEdge = (p) => Math.abs(p[0] - b.minX) <= tol || Math.abs(p[0] - b.maxX) <= tol || Math.abs(p[1] - b.minY) <= tol || Math.abs(p[1] - b.maxY) <= tol;
    if (!pts.every(onEdge)) return false;
    const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];
    if (!corners.every((c) => pts.some((p) => Math.abs(p[0] - c[0]) <= tol && Math.abs(p[1] - c[1]) <= tol))) return false;
    return Math.abs(Math.abs(Geo.area(pts)) - (b.maxX - b.minX) * (b.maxY - b.minY)) <= tol * 2 * ((b.maxX - b.minX) + (b.maxY - b.minY));
  }

  function signature(p) {
    const r = (v) => Math.round(v * 20) / 20;
    let per = 0;
    for (let i = 0; i < p.outer.length; i++) per += Math.sqrt(Geo.dist2(p.outer[i], p.outer[(i + 1) % p.outer.length]));
    let s = [r(p.area), r(per), r(p.w), r(p.h), p.holes.length, p.extras.length, p.outer.length].concat(Joined.is(p) ? 'j' + p.join.length : []).join('|');
    if (p.layers) s += '|' + [p.layers.outer].concat(p.layers.holes, p.layers.extras).map(String).sort().join('\u0002'); // (a drill hole is not a through hole)
    // parts with different labels (texts kept as information) are different parts
    return p.texts && p.texts.length ? s + '|' + p.texts.map((t) => t.str).sort().join('\u0001') : s;
  }

  /* How part p lies compared with part rep (same signature): {a} when p is rep turned by a (0, 90,
   * 180 or 270 degrees, corners compared, outlines normalised to their box), 'mirror' when only a
   * mirror image matches (an S and a Z tetromino: not the same part), null when the shapes differ
   * (a T and an S tetromino have the same area, perimeter, box and point count). */
  const SAME_TOL = 0.06, SAME_MAXPTS = 4000;
  function norm(pts) {
    let x0 = Infinity, y0 = Infinity;
    for (const q of pts) { if (q[0] < x0) x0 = q[0]; if (q[1] < y0) y0 = q[1]; }
    return { pts: pts.map((q) => [q[0] - x0, q[1] - y0]), x0, y0 };
  }
  function samePts(A, B) {
    // every point of B is close to a point of A (same counts: the signature checks them); bucketed
    const cell = 1, grid = new Map(), key = (x, y) => x + ',' + y;
    for (const q of A) { const k = key(Math.floor(q[0] / cell), Math.floor(q[1] / cell)); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); }
    for (const q of B) {
      const cx = Math.floor(q[0] / cell), cy = Math.floor(q[1] / cell);
      let ok = false;
      for (let dx = -1; dx <= 1 && !ok; dx++) for (let dy = -1; dy <= 1 && !ok; dy++) {
        const L = grid.get(key(cx + dx, cy + dy));
        if (L) for (const r of L) if (Math.abs(r[0] - q[0]) <= SAME_TOL && Math.abs(r[1] - q[1]) <= SAME_TOL) { ok = true; break; }
      }
      if (!ok) return false;
    }
    return true;
  }
  const turn = (pts, a) => pts.map(([x, y]) => (a === 90 ? [-y, x] : a === 180 ? [-x, -y] : a === 270 ? [y, -x] : [x, y]));
  // the corners of a ring: points on a straight run (where a polyline happened to start) left out
  function corners(pts) {
    const n = pts.length, out = [];
    for (let i = 0; i < n; i++) {
      const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
      const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu < 1e-9 || lv < 1e-9) continue;
      if (Math.abs(ux * vy - uy * vx) / (lu * lv) < 1e-4 && ux * vx + uy * vy > 0) continue;
      out.push(b);
    }
    return out.length >= 3 ? out : pts;
  }
  // the holes and cut lines lie in the same places too (two panels of one size can be drilled differently):
  // compared by their boxes, because a turned circle starts at another point
  function sameInside(rep, p, a, N) {
    const box = (pts) => { const b = Geo.bbox(pts); return [b.minX, b.minY, b.maxX, b.maxY]; };
    const o = norm(corners(p.outer)), tol = 0.15;
    const same = (A, B, la, lb) => {
      const left = B.map((r, i) => box(r.map((q) => [q[0] - o.x0, q[1] - o.y0])).concat(lb ? lb[i] : null));
      return A.every((r, n) => {
        const b = box(turn(r, a).map((q) => [q[0] - N.x0, q[1] - N.y0]));
        const i = left.findIndex((c) => c[4] === (la ? la[n] : null) && b.every((v, k) => Math.abs(v - c[k]) <= tol));
        if (i >= 0) left.splice(i, 1);
        return i >= 0;
      });
    };
    const L = rep.layers || {}, M = p.layers || {};
    return same(rep.holes, p.holes, L.holes, M.holes) && same(rep.extras.map((e) => e.pts), p.extras.map((e) => e.pts), L.extras, M.extras);
  }
  function sameShape(rep, p) {
    const R = corners(rep.outer), P = norm(corners(p.outer)).pts;
    if (R.length !== P.length) return null;
    for (const a of [0, 180, 90, 270]) { const N = norm(turn(R, a)); if (samePts(N.pts, P) && sameInside(rep, p, a, N)) return { a }; }
    if (samePts(norm(R.map(([x, y]) => [-x, y])).pts, P)) return 'mirror';
    return null;
  }
  /* Which parts are copies of each other: [{k, a}] per part, k = index of its type (in order of
   * first appearance), a = angle of the copy against the type's first part. Same signature and
   * the same corners (turned by a multiple of 90 degrees) = same part; mirror images and other
   * shapes with the same signature are different parts. Outlines too big to compare (more than
   * SAME_MAXPTS points) are merged on the signature alone, angle unknown (a: null). */
  function classify(parts) {
    const reps = []; // {s, p, k}
    let nk = 0;
    return parts.map((p) => {
      const s = signature(p);
      for (const R of reps) {
        if (R.s !== s) continue;
        if (p.outer.length > SAME_MAXPTS) return { k: R.k, a: null };
        const m = sameShape(R.p, p);
        if (m && m !== 'mirror') return { k: R.k, a: m.a };
      }
      reps.push({ s, p, k: nk });
      return { k: nk++, a: 0 };
    });
  }

  /* Merge identical parts into one entry with a quantity. drawn: where each copy was drawn, in file
   * order: [x, y, angle] = the first part's outline turned by angle, then moved by (x, y), lies
   * where the copy is in the drawing; null for a copy whose angle is unknown. */
  function mergeIdentical(parts) {
    const cls = classify(parts);
    const out = [];
    parts.forEach((p, i) => {
      const { k, a } = cls[i];
      let entry = null;
      if (p.origin) {
        if (a === null) entry = null;
        else if (!out[k]) entry = [p.origin[0], p.origin[1], 0];
        else { // where the first part's frame is when its turned outline sits at this copy's box
          const n = norm(turn(out[k].outer, a));
          entry = [p.origin[0] - n.x0, p.origin[1] - n.y0, a];
        }
      }
      if (!out[k]) { p.qty = 1; p.drawn = [entry]; out[k] = p; }
      else { out[k].qty++; if (out[k].drawn) out[k].drawn.push(entry); }
    });
    return out;
  }

  // smallest width over all directions, largest distance between two points, and the area of a ring
  function measure(ring) {
    const p = ring.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (list) => {
      const h = [];
      for (const q of list) {
        while (h.length > 1 && (h[h.length - 1][0] - h[h.length - 2][0]) * (q[1] - h[h.length - 2][1]) - (h[h.length - 1][1] - h[h.length - 2][1]) * (q[0] - h[h.length - 2][0]) <= 0) h.pop();
        h.push(q);
      }
      h.pop();
      return h;
    };
    const h = half(p).concat(half(p.slice().reverse()));
    let width = Infinity, reach = 0, area = 0;
    h.forEach((a, i) => {
      const b = h[(i + 1) % h.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let far = 0;
      for (const q of h) { reach = Math.max(reach, Math.hypot(q[0] - a[0], q[1] - a[1])); if (l) far = Math.max(far, Math.abs((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0])) / l); }
      if (l) width = Math.min(width, far);
    });
    ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; });
    return { width: h.length > 2 ? width : 0, reach, area: Math.abs(area) / 2 };
  }
  /* The holes that matter for nesting: those in which some part of the job could lie with the spacing around it. The others are
   * left out of the outline the engine works with (the part counts as solid there); drawing and export keep every hole. Only
   * what can never fit is left out: a part fits a hole only when its area, smallest width and reach do. Parts under a ten
   * thousandth of the sheet do not count: scraps in a drawing (a line of 1 x 4 mm) would keep every screw hole.
   *   outlines: rings per part [outer, ...holes]; returns the same with fewer holes (unchanged entries are the same array) */
  function usefulHoles(outlines, spacing, sheetArea) {
    if (!outlines.some((r) => r.length > 1)) return outlines;
    const parts = outlines.map((r) => measure(r[0])).filter((m) => m.area >= 1e-4 * sheetArea);
    const gap = 2 * Math.max(0, spacing) - 1e-6;
    return outlines.map((rings) => {
      const keep = rings.filter((r, i) => { if (!i) return true; const h = measure(r); return parts.some((p) => p.area <= h.area && p.width + gap <= h.width && p.reach + gap <= h.reach); });
      return keep.length === rings.length ? rings : keep;
    });
  }

  root.Shapes = { usefulHoles, buildParts, layerRoles, cutOutline, joinOpen, mergeIdentical, classify, signature, dedupeRing, isRect };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Shapes;
})(typeof self !== 'undefined' ? self : globalThis);
