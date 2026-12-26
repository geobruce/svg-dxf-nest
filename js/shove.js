/* Parts put down by hand on a finished or paused layout. Built on the overlap-and-separate step (js/separate.js): the part that
 * is put down stays exactly where it is (pin), the parts it overlaps are pushed aside.
 *
 *   Shove.insert(core, job, msg)  msg: {layout, sheetQueue, k (sheet), id (unit: a part with everything in its holes), pose {angle, flip, x, y}
 *                                 (x, y in microns), ms, final, warm}. The others are only pushed (first straight out of the way, then a little
 *                                 further, or on from warm: the answer for the spot before, [{id, angle, flip, x, y}]), then they may go anywhere on the sheet, and with `final` one of them may leave for another sheet.
 *   Shove.queue(core, job, msg)   msg: {layout, sheetQueue, k, ids, ms}: the parts get a place on sheet k, wherever: a gap first, else the
 *                                 whole sheet is rearranged. One by one; info.done / info.left: which ones did and did not get in.
 *   Shove.angles(core, job, msg)  msg: {t, si}: the orientations the part may take on that sheet, [{angle, flip}].
 * insert and queue return {ok, layout, k (where the sheet is now), pose, moved: [ids], out: [ids], why}. Every layout went through
 * NestCore.adoptSheet: true outlines, spacing, margin, no-cut zones, grain, every part exactly once. The layout given is never changed. */
(function (root) {
  'use strict';
  const Separate = root.Separate || (typeof require !== 'undefined' ? require('./separate.js') : null);
  const { GAP } = Separate;
  const rng = (a) => () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const copy = (U) => U.map((u) => Object.assign({}, u));

  function setup(core, job, msg, ids, seed) {
    const { layout, k } = msg;
    if (!layout || !layout.sheets[k]) return { error: 'no such sheet' };
    const own = ids.filter((id) => layout.sheets[k].placements.some((p) => p.id === id));
    const T = Separate._units(core, job, layout, k, { extras: ids.filter((id) => !own.includes(id)) }, null);
    if (T.error) return T;
    const sep = Separate.search(core, T.si, 0, rng(seed), Date.now, null, job);
    for (const u of T.units.concat(T.extras)) {
      u.B0 = u.B;
      u.list = Separate._hostList(core, job, T.si, u, sep.anglesOf(u.t), T.units.includes(u));
      if (T.units.includes(u)) tolerate(sep, u, u.x, u.y);
    }
    return Object.assign(T, { sep });
  }
  // the clearance to the edge the search asks on top (GAP) is not there for a part that only just fits: up to that much is let through
  function tolerate(sep, u, x, y) {
    const D = [];
    sep.cost([u], 0, u.B, x, y, Infinity, new Float64Array([1]), Infinity, D);
    if (D.length && D[0][1] <= GAP + 10) u.tol = D[0][1];
  }
  // the allowed place on the sheet nearest to x, y: the edge of the allowed region, then in small rings around that point
  function ontoSheet(sep, u, x, y) {
    const one = new Float64Array([1]), free = (X, Y, D) => sep.cost([u], 0, u.B, X, Y, Infinity, one, Infinity, D) === 0, D = [];
    if (free(x, y, D)) return [x, y];
    if (!D.length) return null;
    const px = D[0][2], py = D[0][3];
    for (let r = GAP + 2; r < 3000; r *= 1.5) for (let k = 0; k < 16; k++) {
      const X = Math.round(px + r * Math.cos(k * Math.PI / 8)), Y = Math.round(py + r * Math.sin(k * Math.PI / 8));
      if (free(X, Y)) return [X, Y];
    }
    // it only just fits (as high as the sheet, say): on the edge of the allowed region, the check of the whole layout decides
    tolerate(sep, u, px, py);
    return free(px, py) ? [px, py] : null;
  }
  // the parts whose place or angle changed
  const movedOf = (U, from) => U.filter((u) => { const o = from.get(u.id); return !u.pin && (!o || o.B !== u.B || Math.hypot(o.x - u.x, o.y - u.y) > 50); }).map((u) => u.id);
  // the engine does not take a part out of a set: the sets the leaving parts belong to are loose from now on
  function loosen(layout, k, out) {
    const O = new Set(out), S = layout.sheets[k], gone = new Set(S.placements.filter((p) => O.has(p.id) && p.g != null).map((p) => p.g));
    const placements = S.placements.map((p) => { if (!O.has(p.id) && !gone.has(p.g)) return p; const q = Object.assign({}, p); for (const f of Object.keys(q)) if (/^g/.test(f)) delete q[f]; return q; });
    return Object.assign({}, layout, { sheets: layout.sheets.map((s, i) => (i === k ? Object.assign({}, s, { placements }) : s)) });
  }

  function insert(core, job, msg) {
    const t0 = Date.now(), end = t0 + (msg.ms || 300), { k, pose } = msg;
    const T = setup(core, job, msg, [msg.id], 7);
    if (T.error) return { ok: false, why: 'gone', error: T.error };
    const { sep, si } = T, all = T.units.concat(T.extras), pin = all.find((u) => u.id === msg.id);
    if (!pin) return { ok: false, why: 'gone' };
    // the angle: one of the part's own, or the one it has
    const same = (B) => B && !!B.flip === !!pose.flip && Math.abs(((B.angle - pose.angle) % 360 + 540) % 360 - 180) < 1e-6;
    pin.B = same(pin.B0) ? pin.B0 : (pin.list || sep.anglesOf(pin.t)).find(same);
    if (!pin.B || !core.ifp(si, pin.B).length) return { ok: false, why: 'sheet' };
    if (!pin.B0) pin.B0 = pin.B;
    // onto the sheet: margin and no-cut zones. The nearest allowed place
    const at = ontoSheet(sep, pin, Math.round(pose.x), Math.round(pose.y));
    if (!at) return { ok: false, why: 'sheet' };
    pin.x = at[0]; pin.y = at[1];
    pin.pin = true;
    const where = { angle: pin.B.angle, flip: !!pin.B.flip, x: pin.x, y: pin.y };
    const from = new Map(T.units.map((u) => [u.id, { B: u.B, x: u.x, y: u.y }]));
    const size = all.reduce((s, u) => s + Math.min(u.B.bb.maxX - u.B.bb.minX, u.B.bb.maxY - u.B.bb.minY), 0) / all.length;
    // what was pushed further than needed goes back: to where it was, else as far as it can along the way
    const back = (U) => {
      const one = new Float64Array(U.length * U.length).fill(1), free = (i, B, x, y) => sep.cost(U, i, B, x, y, Infinity, one, 1e-9) === 0;
      for (let round = 0, any = true; round < 4 && any; round++) {
        any = false;
        for (let i = 0; i < U.length; i++) {
          const u = U[i], o = from.get(u.id);
          if (u.pin || !o || (u.B === o.B && u.x === o.x && u.y === o.y)) continue;
          if (free(i, o.B, o.x, o.y)) { u.B = o.B; u.x = o.x; u.y = o.y; any = true; continue; }
          if (u.B !== o.B) continue;
          for (let f = 0.9; f > 0.05; f *= 0.7) {
            const x = Math.round(u.x + (o.x - u.x) * f), y = Math.round(u.y + (o.y - u.y) * f);
            if (Math.hypot(x - u.x, y - u.y) > 200 && free(i, u.B, x, y)) { u.x = x; u.y = y; any = true; break; }
          }
        }
      }
    };
    const give = (U, out) => {
      back(U);
      const L = out.length ? loosen(msg.layout, k, out) : msg.layout;
      const layout = core.adoptSheet(L, k, Separate._placements(U), msg.sheetQueue, { prev: msg.layout, out, anyAngle: true });
      return layout ? { ok: true, layout, k: layout.adoptedSheet, pose: where, moved: movedOf(U, from), out, ms: Date.now() - t0 } : null;
    };
    // [how far the others may go (null: anywhere, any angle), share of the time, rounds without progress]
    const stages = [[0, 0.25, 6], [size * 0.5, 0.35, 10], [size * 1.5, 0.5, 14], [null, msg.final ? 0.5 : 1, 60]];
    // while the part is dragged: on from where the others were a moment ago, so they follow it instead of jumping
    const warm = msg.warm && copy(all);
    if (warm) {
      const W = new Map(msg.warm.map((p) => [p.id, p]));
      for (const u of warm) {
        const p = W.get(u.id);
        if (!p || u.pin) continue;
        const fits = (B) => B && !!B.flip === !!p.flip && Math.abs(B.angle - p.angle) < 1e-6, B = fits(u.B) ? u.B : (u.list || sep.anglesOf(u.t)).find(fits);
        if (B) { u.B = B; u.x = p.x; u.y = p.y; }
      }
      stages.unshift([size * 0.2, 0.35, 8, warm]);
    }
    for (const [near, share, patience, start] of stages) {
      const now = Date.now();
      if (now >= end) break;
      const U = start || copy(all);
      sep.setNear(near);
      if (sep.separate(U, Infinity, now + (end - now) * share, patience)) { const r = give(U, []); if (r) return r; }
    }
    if (!msg.final) return { ok: false, why: 'full', pose: where };
    // no room for all of them: one of the parts in the way goes to another sheet, the closest ones first
    const mid = (u) => [u.x + (u.B.bb.minX + u.B.bb.maxX) / 2, u.y + (u.B.bb.minY + u.B.bb.maxY) / 2], [mx, my] = mid(pin);
    const near = T.units.filter((u) => !u.pin && !u.kids.length).sort((a, b) => { const p = mid(a), q = mid(b); return Math.hypot(p[0] - mx, p[1] - my) - Math.hypot(q[0] - mx, q[1] - my); }).slice(0, 8);
    // each of them alone, then two at a time, again and again until the time is up
    const tries = near.map((u) => [u.id]), n0 = tries.length;
    for (let i = 0; i < Math.min(5, n0); i++) for (let j = 0; j < i; j++) tries.push([near[j].id, near[i].id]);
    for (let i = 0; tries.length && Date.now() < end; i++) {
      const out = tries[i % tries.length], U = all.filter((u) => !out.includes(u.id));
      if (out.dead) { if (tries.every((t) => t.dead)) break; continue; }
      for (const n of [size * 0.5, null]) {
        sep.setNear(n);
        const V = copy(U), now = Date.now();
        if (sep.separate(V, Infinity, Math.min(end, now + 900), 25)) { const r = give(V, out); if (r) return r; out.dead = true; break; } // (dead: there is room, but no other sheet takes the part)
      }
    }
    return { ok: false, why: 'full', pose: where };
  }

  function queue(core, job, msg) {
    const done = [], left = [], moved = new Set();
    let { layout, k } = msg;
    const each = (msg.ms || 4000) / Math.max(1, msg.ids.length);
    for (const id of msg.ids) {
      const m = { layout, k, sheetQueue: msg.sheetQueue }, T = setup(core, job, m, [id], 11 + id), u = !T.error && T.extras[0];
      if (!u) { left.push(id); continue; }
      let L = null;
      // a gap that is there already (a part with others in its holes goes as one piece: the search below)
      if (!u.kids.length) L = core.fillGaps(layout, k, [{ id, t: u.t, r: 0 }], msg.sheetQueue, { prev: layout });
      const list = u.list || T.sep.anglesOf(u.t), from = new Map(T.units.map((q) => [q.id, { B: q.B, x: q.x, y: q.y }]));
      const end = Date.now() + each, rnd = rng(id + 3), S = T.sep.S;
      while (!L && list.length && Date.now() < end) {
        const V = copy(T.units.concat([u])), x = V[V.length - 1];
        x.B = list[Math.floor(rnd() * list.length)];
        if (!x.B0) x.B0 = x.B;
        x.x = Math.round(S.minX - x.B.bb.minX + rnd() * Math.max(0, S.maxX - S.minX - (x.B.bb.maxX - x.B.bb.minX)));
        x.y = Math.round(S.minY - x.B.bb.minY + rnd() * Math.max(0, S.maxY - S.minY - (x.B.bb.maxY - x.B.bb.minY)));
        if (!T.sep.separate(V, Infinity, end, 60)) continue;
        L = core.adoptSheet(layout, k, Separate._placements(V), msg.sheetQueue, { prev: layout, anyAngle: true });
        if (L) for (const q of movedOf(V.slice(0, -1), from)) moved.add(q);
      }
      if (!L) { left.push(id); continue; }
      done.push(id); layout = L; k = L.adoptedSheet;
    }
    return { ok: done.length > 0, layout, k, done, left, moved: [...moved], out: [], why: done.length ? '' : 'full' };
  }

  const angles = (core, job, msg) => ({ ok: true, angles: core.allowedOn(msg.t, msg.si).map((o) => core.oris[msg.t][o]).filter((o) => !o.extra).map((o) => ({ angle: o.angle, flip: !!o.flip })) });

  const Shove = { insert, queue, angles, GAP };
  root.Shove = Shove;
  if (typeof module !== 'undefined' && module.exports) module.exports = Shove;
})(typeof self !== 'undefined' ? self : globalThis);
