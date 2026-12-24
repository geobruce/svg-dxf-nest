/* Contact-scored beam search that fills ONE sheet (cfg.tightFill, used by js/sheet-fill.js).
 *
 * The order search turns a part by one random gene and takes one spot by the gravity score. Here every listed orientation of
 * a part is tried at every corner of its feasible region, and a spot is judged by how much of the part's outline touches a
 * neighbour or the usable sheet edge. A state is a partly filled sheet; the best few states are extended part by part.
 * It only proposes: the caller checks every sheet on the true outlines (core.fitSheet).
 *
 *   TightFill.create(Core, data, core) -> filler, or null when the job is not for it
 *   filler.fill(pool, si, opts) generator; pool [{id, t}]; yields after every extension; returns up to 8 finished sheets with
 *     different part sets, best first: {placed: [{id, t, angle, flip, x, y}], value}
 *     opts: {rnd, value [by type], hard [by type, 0..1], width, perState, nextParts, rankHard, scoreHard, noise}
 *   filler.calls  feasible regions looked at so far (the work, used by the caller to charge its budget)
 * The same arguments and random stream give the same result.
 */
(function (root) {
  'use strict';
  const CL = root.ClipperLib || (typeof require === 'function' ? require('../lib/clipper.js') : null);
  const Roles = root.PartRoles || (typeof require === 'function' ? require('./part-roles.js') : null);
  const SC = 1000;
  const CELLS = 1200; // raster cells along the longer side of the sheet
  const DEPTH = 8; // microns: deeper overlap of two grown outlines than this is refused (the NFP can be a little off)

  function create(Core, data, core) {
    const inner = core && core.inner;
    if (!inner || !CL || core.cfg.trueShape === false) return null;
    const sheets = new Map();
    const samples = new Map(); // per prepared shape
    const filler = { calls: 0, fill };

    // per sheet kind: the raster of the usable area (1 = taken or outside) and the probe distances
    function stock(si) {
      let K = sheets.get(si);
      if (K) return K;
      const S = core.prepSheet(si);
      if (!S.rings.length) return null;
      const side = Math.max(S.bb.maxX - S.bb.minX, S.bb.maxY - S.bb.minY);
      const res = Math.max(250, side / CELLS);
      K = { si, res, x0: S.bb.minX, y0: S.bb.minY, W: Math.max(1, Math.ceil((S.bb.maxX - S.bb.minX) / res)),
        H: Math.max(1, Math.ceil((S.bb.maxY - S.bb.minY) / res)), lambda: 0.05 * side / SC };
      K.empty = new Uint8Array(K.W * K.H).fill(1);
      paint(K, K.empty, S.rings, 0, 0, 0);
      sheets.set(si, K);
      return K;
    }

    // even-odd scanline fill of rings moved by x, y: the cells whose centre is inside get v
    function paint(K, occ, rings, x, y, v) {
      const { res, x0, y0, W, H } = K;
      let ymin = Infinity, ymax = -Infinity;
      for (const r of rings) for (const p of r) { if (p.Y < ymin) ymin = p.Y; if (p.Y > ymax) ymax = p.Y; }
      const j0 = Math.max(0, Math.ceil((ymin + y - y0) / res - 0.5)), j1 = Math.min(H - 1, Math.floor((ymax + y - y0) / res - 0.5));
      for (let j = j0; j <= j1; j++) {
        const Y = y0 + (j + 0.5) * res - y, xs = [];
        for (const r of rings) for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
          const a = r[k], b = r[i];
          if ((a.Y > Y) !== (b.Y > Y)) xs.push(a.X + (Y - a.Y) / (b.Y - a.Y) * (b.X - a.X));
        }
        xs.sort((a, b) => a - b);
        for (let q = 0; q + 1 < xs.length; q += 2) {
          const i0 = Math.max(0, Math.ceil((xs[q] + x - x0) / res - 0.5)), i1 = Math.min(W - 1, Math.floor((xs[q + 1] + x - x0) / res - 0.5));
          if (i1 >= i0) occ.fill(v, j * W + i0, j * W + i1 + 1);
        }
      }
    }

    // points one cell outside the outline (holes: into the hole), each standing for a length of outline in mm
    function probes(K, B) {
      const key = K.si * 67108864 + B.uid;
      let s = samples.get(key);
      if (s) return s;
      const step = 12 * K.res, d = K.res;
      const px = [], py = [], w = [];
      let len = 0;
      for (const r of B.rings) for (let i = 0; i < r.length; i++) {
        const a = r[i], b = r[(i + 1) % r.length], dx = b.X - a.X, dy = b.Y - a.Y, l = Math.hypot(dx, dy);
        if (!l) continue;
        const n = Math.max(1, Math.round(l / step)), nx = dy / l, ny = -dx / l;
        for (let k = 0; k < n; k++) {
          const u = (k + 0.5) / n;
          px.push(a.X + dx * u + nx * d); py.push(a.Y + dy * u + ny * d); w.push(l / n / SC); len += l / n / SC;
        }
      }
      s = { px: Float64Array.from(px), py: Float64Array.from(py), w: Float64Array.from(w), len };
      if (samples.size > 4000) samples.clear();
      samples.set(key, s);
      return s;
    }

    // length of outline (mm) that touches something when the part is at x, y
    function contact(K, occ, s, x, y) {
      const { px, py, w } = s, { res, x0, y0, W, H } = K;
      let t = 0;
      for (let k = 0; k < px.length; k++) {
        const i = Math.floor((px[k] + x - x0) / res), j = Math.floor((py[k] + y - y0) / res);
        if (i < 0 || j < 0 || i >= W || j >= H || occ[j * W + i]) t += w[k];
      }
      return t;
    }

    const moved = (rings, x, y) => rings.map((r) => r.map((p) => ({ X: p.X + x, Y: p.Y + y })));
    function overlaps(placed, B, x, y) {
      const a = B.bb;
      for (const P of placed) {
        const b = P.prep.bb;
        if (a.minX + x >= b.maxX + P.x || a.maxX + x <= b.minX + P.x || a.minY + y >= b.maxY + P.y || a.maxY + y <= b.minY + P.y) continue;
        const c = new CL.Clipper(), out = new CL.Paths();
        c.AddPaths(moved(P.prep.rings, P.x, P.y), CL.PolyType.ptSubject, true);
        c.AddPaths(moved(B.rings, x, y), CL.PolyType.ptClip, true);
        c.Execute(CL.ClipType.ctIntersection, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
        for (const q of out) {
          let per = 0;
          for (let i = 0, j = q.length - 1; i < q.length; j = i++) per += Math.hypot(q[i].X - q[j].X, q[i].Y - q[j].Y);
          if (per && 2 * Math.abs(CL.Clipper.Area(q)) / per > DEPTH) return true;
        }
      }
      return false;
    }

    // a copy that shares the regions computed so far (they only shrink, and are replaced, never changed in place)
    function copy(ss) {
      const unions = new Map();
      for (const [k, v] of ss.unions) unions.set(k, { n: v.n, paths: v.paths, bb: v.bb });
      return { si: ss.si, S: ss.S, placed: ss.placed.slice(), unions, free: ss.free, bb: Object.assign({}, ss.bb) };
    }

    function* fill(pool, si, opts) {
      const K = stock(si);
      if (!K || !pool.length) return [];
      const o = opts, rnd = o.rnd;
      const width = o.width || 3, perState = o.perState || 4, nextParts = o.nextParts || 20;
      const byType = new Map();
      for (const p of pool) { if (!byType.has(p.t)) byType.set(p.t, []); byType.get(p.t).push(p); }
      const types = [...byType.keys()].sort((a, b) => a - b);
      // opts.joins: pairs that count as one part here (js/part-roles.js), numbered after the types; both parts must be in the pool
      const nReal = data.types.length, joins = o.joins || [];
      const area = (t) => (t < nReal ? data.types[t].area : joins[t - nReal].area);
      const uses = (t) => (t < nReal ? [t] : joins[t - nReal].members.map((m) => m.t));
      const left = (st, t) => {
        if (t < nReal) return (st.used.get(t) || 0) < byType.get(t).length;
        const [a, b] = uses(t), have = (x) => (byType.has(x) ? byType.get(x).length : 0) - (st.used.get(x) || 0);
        return a === b ? have(a) > 1 : have(a) > 0 && have(b) > 0;
      };
      const mean = (list, t) => { const u = uses(t); return u.reduce((s, x) => s + list[x] * area(x), 0) / area(t); };
      joins.forEach((j, i) => { if (uses(nReal + i).every((x) => byType.has(x))) types.push(nReal + i); });
      const bySize = types.slice().sort((a, b) => area(b) - area(a) || a - b);
      const usable = new Map(types.map((t) => [t, core.allowedOn(t, si)]));
      const done = [];
      const keep = (st) => {
        const key = st.placed.map((p) => p.t).sort((a, b) => a - b).join(',');
        const i = done.findIndex((d) => d.key === key);
        if (i >= 0) { if (done[i].value > st.value || (done[i].value === st.value && done[i].score >= st.score)) return; done.splice(i, 1); }
        done.push({ key, placed: st.placed, value: st.value, score: st.score });
        done.sort((a, b) => b.value - a.value || b.score - a.score);
        if (done.length > 8) done.pop();
      };
      const start = { ss: inner.newSheet(si), occ: K.empty, used: new Map(), placed: [], value: 0, score: 0, key: [] };
      // how well t goes with what is on the sheet, less what it could do with a part that is still in the pool (share of its area)
      const G = o.mates && o.mates.gain, nT = data.types.length;
      function partner(st, t) {
        let here = 0, later = 0;
        for (const p of st.placed) here = Math.max(here, G[p.t * nT + t]);
        for (const u of types) if (u < nReal && (st.used.get(u) || 0) + (u === t ? 1 : 0) < byType.get(u).length) later = Math.max(later, G[u * nT + t]);
        return Math.max(-1, Math.min(1, (here - later) / area(t)));
      }
      // pairStart: the first part is one of the strongest pairs, so that its partner is wanted next
      if (o.pairStart && G) {
        const strong = types.filter((t) => t < nReal).map((t) => ({ t, g: Math.max(...types.filter((u) => u < nReal).map((u) => (u !== t || byType.get(t).length > 1 ? G[u * nT + t] : 0))) * (0.5 + rnd()) }))
          .sort((a, b) => b.g - a.g);
        start.only = strong[0].t;
      }
      let beam = [start];
      while (beam.length) {
        const kids = [];
        for (const st of beam) {
          let list = bySize.filter((t) => left(st, t));
          if (st.only !== undefined) list = [st.only];
          const nBig = Math.ceil(nextParts * 0.6);
          if (list.length > nextParts) { // the biggest first, then the rest shuffled; taken until enough of them fit
            const rest = list.slice(nBig);
            for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const x = rest[i]; rest[i] = rest[j]; rest[j] = x; }
            list = list.slice(0, nBig).concat(rest);
          }
          const mine = [];
          let fit = 0;
          for (const t of list) {
            if (fit >= nextParts) break;
            let any = false;
            for (const q of usable.get(t)) {
              const B = core.prep(t, q);
              if (B.area > st.ss.free) continue;
              const inside = core.ifp(si, B);
              if (!inside.length) continue;
              filler.calls++;
              const free = st.ss.placed.length ? inner.placedFree(st.ss, B, inside) : inside;
              if (!free.length) continue;
              const s = probes(K, B);
              let top = null;
              for (const ring of free) {
                if (!inner.thick(ring)) continue;
                for (const v of ring) {
                  const c = contact(K, st.occ, s, v.X, v.Y);
                  const g = 2 * c - (v.X + 0.1 * v.Y) * 1e-7; // the second term only breaks ties: towards one corner
                  if (!top || g > top.g) top = { g, c, x: v.X, y: v.Y };
                }
              }
              if (!top) continue;
              any = true;
              const a = area(t), hard = o.hard ? mean(o.hard, t) * a : 0;
              let frac = top.c / s.len;
              if (o.role) frac += mean(o.role, t);
              if (o.mates && o.reserve && t < nReal) frac += o.reserve * partner(st, t);
              mine.push({
                st, t, B, x: top.x, y: top.y,
                rank: frac + (o.rankHard || 0) * hard / 1e6 + (o.noise ? o.noise * rnd() : 0),
                score: st.score + a + K.lambda * (2 * top.c - s.len) + (o.scoreHard || 0) * hard,
              });
            }
            if (any) fit++;
          }
          if (!mine.length) { keep(st); continue; }
          mine.sort((a, b) => b.rank - a.rank);
          for (let i = 0; i < mine.length && i < perState; i++) kids.push(mine[i]);
        }
        if (!kids.length) break;
        kids.sort((a, b) => b.score - a.score);
        const seen = new Set(), next = [];
        for (const k of kids) {
          if (next.length >= width) break;
          const key = k.st.key.concat(k.t + ':' + k.B.uid + ':' + Math.round(k.x / 8000) + ':' + Math.round(k.y / 8000)).sort();
          const sig = key.join('|');
          if (seen.has(sig)) continue;
          seen.add(sig);
          if (overlaps(k.st.ss.placed, k.B, k.x, k.y)) continue;
          const ss = copy(k.st.ss), occ = k.st.occ.slice(), used = new Map(k.st.used);
          const at = { t: k.t, angle: k.B.angle, flip: !!k.B.flip, x: k.x, y: k.y };
          const added = (k.t < nReal ? [at] : Roles.spread(joins[k.t - nReal], at)).map((p) => {
            const n = used.get(p.t) || 0;
            used.set(p.t, n + 1);
            return { id: byType.get(p.t)[n].id, t: p.t, angle: p.angle, flip: p.flip, x: p.x, y: p.y };
          });
          if (k.t >= nReal) filler.joined = (filler.joined || 0) + 1;
          inner.addPlaced(ss, added[0].id, k.t, k.B, k.x, k.y);
          paint(K, occ, k.B.rings, k.x, k.y, 1);
          next.push({ ss, occ, used, key, score: k.score, value: k.st.value + added.reduce((s, p) => s + (o.value ? o.value[p.t] : area(p.t)), 0),
            placed: k.st.placed.concat(added) });
        }
        // a state whose kids were all left out has ended too: it still counts as a finished sheet
        for (const st of beam) if (st.placed.length) keep(st);
        beam = next;
        yield;
      }
      for (const st of beam) if (st.placed.length) keep(st);
      return done.map((d) => ({ placed: d.placed, value: d.value }));
    }
    return filler;
  }

  const TightFill = { create };
  root.TightFill = TightFill;
  if (typeof module !== 'undefined' && module.exports) module.exports = TightFill;
})(typeof self !== 'undefined' ? self : globalThis);
