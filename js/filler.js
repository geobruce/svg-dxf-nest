/* Filler parts: parts there can never be enough of (settings per part: item.filler). The nesting does not know them, only the copies that are
 * asked for (quantity). Once the number of sheets stands, the sheets of the layout are filled up with as many extra copies as fit:
 *   gaps   the parts stay where they are, fillers go into the open space around them and in their holes (NestCore, the parts as no-cut zones)
 *   more   the parts of one sheet and one filler more, all of them free to move, packed again by sparrow (SparrowBridge.fitOne) until that
 *          fails. The sheet keeps the parts it had, so the number of sheets cannot change.
 * Sheets with the same parts are solved once. A pose: {t, angle, flip, xi, yi} (microns). Used by js/fill-worker.js and by the app. */
(function (root) {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, use = (g, f) => (typeof root[g] !== 'undefined' ? root[g] : node ? require(f) : null);
  const Locks = use('Locks', './locks.js'), NestCore = use('NestCore', './nest-core.js'), SB = use('SparrowBridge', './sparrow-bridge.js');
  const SC = 1000, FAILS = 3, NEAR = 1.03, SECONDS = 10, GAP_MS = 4000, MAX = 1500;
  const ringArea = (r) => { let s = 0; for (let i = 0, n = r.length; i < n; i++) { const a = r[i], b = r[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; } return Math.abs(s / 2); };
  const poseOf = (p) => ({ t: p.t, angle: p.angle, flip: !!p.flip, xi: p.xi === undefined ? Math.round(p.x) : p.xi, yi: p.yi === undefined ? Math.round(p.y) : p.yi });
  const areaOf = (types, list) => list.reduce((s, p) => s + types[p.t].area, 0);
  // a set of parts as engine placements: ids per type in the order of the types, as the engine counts them
  function numbered(types, list) {
    const counts = types.map(() => 0), next = [];
    for (const p of list) counts[p.t]++;
    let n = 0; counts.forEach((c, t) => { next[t] = n; n += c; });
    return { counts, list: list.map((p) => ({ id: next[p.t]++, t: p.t, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi, xi: p.xi, yi: p.yi })) };
  }

  // job: {types (the fillers too), sheets, cfg}
  function create(job, wasm) {
    const core = NestCore.create({ types: job.types, sheets: job.sheets, cfg: job.cfg, counts: job.types.map(() => 0) });
    const good = (si, list, free) => { const N = numbered(job.types, list); return core.fitSheet(N.list, si, { counts: N.counts, anyAngle: !!free }); };

    /* Fillers in the open space of a sheet: list + as many as fit (list itself when there are none). */
    function gaps(si, list, fillers, ms) {
      const sheet = job.sheets[si], cfg = job.cfg, until = Date.now() + (ms || GAP_MS), used = list.reduce((s, p) => s + ringArea(job.types[p.t].rings[0]), 0);
      const Z = Locks.sheetZones(sheet.keepouts, list.map((p) => Locks.place(job.types[p.t].rings, p)), +cfg.spacing || 0, cfg.keepoutGap === undefined || cfg.keepoutGap === null ? +cfg.spacing || 0 : cfg.keepoutGap);
      const types = fillers.map((t) => job.types[t]), room = types.map((ty) => Math.min(MAX, Math.ceil(1.2 * sheet.area / Math.max(1, ty.area))));
      const order = fillers.map((t, i) => i).sort((a, b) => types[b].area - types[a].area), s2 = Object.assign({}, sheet, { keepouts: Z.keepouts });
      let best = list, bestArea = 0;
      const plans = [['gravity', false], ['gravity-y', false], ['box', true], ['gravity', true]];
      for (const [placement, all] of plans) {
        if (Date.now() > until && best !== list) break;
        // (first a few of each, to see how many there is room for: hundreds that do not fit only cost time)
        const c2 = NestCore.create({ types, sheets: [s2], cfg: Object.assign({}, cfg, { keepoutGap: Z.gap, placement, allRotations: all || cfg.allRotations, seedDrawn: false }), counts: room });
        const start = []; let n = 0; room.forEach((c) => { start.push(n); n += c; });
        let want = 8, res = null;
        for (;;) {
          const list2 = [];
          for (const i of order) for (let k = 0; k < Math.min(want, room[i]); k++) list2.push({ id: start[i] + k, t: i, r: 0 });
          res = c2.evaluate(list2, [0], null, false);
          if (res.unplaced.length || list2.length >= n) break;
          want *= 4;
        }
        const add = res.sheets.length ? res.sheets[0].placements.map((p) => Object.assign(poseOf(p), { t: fillers[p.t] })) : [], a = areaOf(job.types, add);
        if (a > bestArea + 1e-6 && good(si, list.concat(add))) { best = list.concat(add); bestArea = a; }
        if (used > sheet.area) break;
      }
      return best;
    }

    /* One filler more with all parts free to move. st: {n: tries so far, fails: Map(filler -> failed tries)}. Returns {list or null, t, ratio} or null
     * when there is nothing left to try. */
    const packs = new Map(); // (sheets sparrow can pack as one strip)
    function canPack(si) {
      if (!packs.has(si)) { let ok = false; try { ok = !!wasm && !job.sheets[si].fixed && !SB.sheetReason({ types: job.types, sheets: job.sheets, cfg: job.cfg, queue: [si], instances: job.types.map((_, t) => ({ id: t, t })) }); } catch (e) { /* no */ } packs.set(si, ok); }
      return packs.get(si);
    }
    function more(si, list, t, k, o) {
      const add = []; for (let i = 0; i < k; i++) add.push({ t, angle: 0, flip: false, xi: 0, yi: 0 });
      const N = numbered(job.types, list.concat(add)), old = N.list.slice(0, list.length);
      const J = { types: job.types, sheets: job.sheets, cfg: job.cfg, queue: [si], instances: N.list.map((p) => ({ id: p.id, t: p.t })).sort((a, b) => a.id - b.id) };
      const units = J.instances.map((i) => ({ id: i.id, ids: [i.id], t: i.t }));
      const f = SB.fitOne(J, core, wasm, { sheets: [{ si, placements: old }], unplaced: [] }, units, si, { seconds: o.seconds || SECONDS, seed: o.seed, extra: o.extra, free: o.free, counts: N.counts });
      return { list: f.pl ? f.pl.map(poseOf) : null, ratio: f.len === null ? null : f.len / f.L };
    }
    return { gaps, more, canPack, good, core };
  }

  /* Fewest sheets there can be: the parts as if they were liquid, on the largest sheets. (Reached: no search can use fewer.) */
  function fewest(job) {
    const m = Math.max(0, +job.cfg.margin || 0), use1 = (s) => (s.rings.length === 1 && s.rings[0].length === 4 && !(s.keepouts || []).length ? Math.max(0, s.bbW - 2 * m) * Math.max(0, s.bbH - 2 * m) : s.area);
    const room = job.queue.map((si) => Math.min(job.sheets[si].area, use1(job.sheets[si]) || job.sheets[si].area)).sort((a, b) => b - a);
    let need = job.instances.reduce((s, i) => s + job.types[i.t].area, 0), n = 0;
    while (need > 1e-6 && n < room.length) need -= room[n++];
    return n;
  }

  /* The app's side. o: {job, layout (without fillers), workers, make() -> worker, seed, now, best(layout, count), done(why)}. */
  function stage(o) {
    const job = o.job, types = job.fillTypes, fillers = job.fillers, groups = [], byKey = new Map(), nOf = (list) => list.reduce((s, p) => s + (p.extra ? 1 : 0), 0);
    o.layout.sheets.forEach((s, k) => {
      const list = s.placements.map(poseOf), c = types.map(() => 0); list.forEach((p) => c[p.t]++);
      const key = s.si + ':' + c.join(',');
      let g = byKey.get(key);
      if (!g) { byKey.set(key, (g = { si: s.si, base: c, list, area: areaOf(types, list), sheets: [], gapped: false, pack: null, k: 1, fails: new Map(), busy: 0, runs: 0, ver: 0 })); groups.push(g); }
      g.sheets.push(k);
    });
    let stopped = false, ws = [], seq = 0;
    const full = (g) => g.gapped && (!g.pack || fillers.every((t) => (g.fails.get(t) || 0) >= FAILS));
    const sorted = fillers.slice().sort((a, b) => types[b].area - types[a].area);
    function layout() {
      let next = job.total, count = 0;
      const ids = types.map(() => []);
      const sheets = o.layout.sheets.map((s) => {
        const g = groups.find((x) => x.sheets.includes(o.layout.sheets.indexOf(s))), own = types.map(() => []);
        for (const p of s.placements) own[p.t].push(p.id);
        const rings = [], placements = g.list.map((p) => {
          const id = own[p.t].length ? own[p.t].shift() : next++, extra = id >= job.total;
          if (extra) count += s.times || 1;
          rings.push(Locks.place([types[p.t].rings[0]], p)[0]);
          return Object.assign({ id, t: p.t, angle: p.angle, flip: p.flip, r: 0, x: p.xi / SC, y: p.yi / SC, xi: p.xi, yi: p.yi }, extra ? { filler: true } : {});
        }), b = Locks.box(rings);
        return Object.assign({}, s, { placements, bbMM: { minX: b.x0, minY: b.y0, maxX: b.x1, maxY: b.y1 }, bb: { minX: b.x0 * SC, minY: b.y0 * SC, maxX: b.x1 * SC, maxY: b.y1 * SC } });
      });
      return { layout: Object.assign({}, o.layout, { sheets, filled: count, unplaced: o.layout.unplaced }), count };
    }
    function pump() {
      if (stopped) return;
      for (const w of ws) {
        if (w.busy) continue;
        // first the open space of every sheet, then sheets that can take more, the least tried one first
        let g = groups.find((x) => !x.gapped && !x.busy), t = null;
        if (!g) {
          const c = groups.filter((x) => x.gapped && !full(x)).sort((a, b) => a.busy - b.busy || a.runs - b.runs);
          g = c.find((x) => x.busy < FAILS) || null;
          if (g) t = sorted.find((x) => (g.fails.get(x) || 0) < FAILS);
        }
        if (!g) continue;
        w.busy = true; w.g = g; g.busy++; g.runs++;
        w.postMessage(Object.assign({ type: t === null ? 'gaps' : 'more', si: g.si, list: g.list, ver: g.ver, fillers }, t === null ? {} : { t, k: g.k, seed: String((o.seed || 1) + 7919 * ++seq), extra: g.runs % 3 === 2, free: !!job.cfg.freeRotation && g.runs % 2 === 1 }));
      }
      if (!ws.some((w) => w.busy)) { stop(); o.done(); }
    }
    function got(w, m) {
      if (stopped) return;
      if (m.type === 'failed') { console.error('filler: ' + m.message); if (w.g) { w.g.busy--; w.g.gapped = true; w.g.pack = false; } w.busy = false; pump(); return; }
      const g = w.g; w.busy = false; g.busy--;
      if (m.pack !== undefined) g.pack = m.pack;
      const a = m.list ? areaOf(types, m.list) : 0;
      if (m.kind === 'gaps') g.gapped = true;
      else if (!m.list && m.ver === g.ver) {
        if (m.k > 1) g.k = 1;
        else g.fails.set(m.t, (g.fails.get(m.t) || 0) + (m.ratio === null || m.ratio > NEAR ? FAILS : 1)); // (far too long: no use trying again)
      }
      if (a > g.area + 1e-6) {
        g.list = m.list; g.area = a; g.ver++; g.fails.clear();
        g.k = m.kind === 'more' ? Math.min(32, m.k * 2) : 1;
        const r = layout(); o.best(r.layout, r.count);
      }
      pump();
    }
    function stop() { stopped = true; for (const w of ws) w.terminate(); ws = []; }
    const n = Math.max(1, Math.min(o.workers, groups.length * FAILS));
    for (let i = 0; i < n; i++) {
      const w = o.make(); w.busy = false; ws.push(w);
      w.onmessage = (e) => got(w, e.data);
      w.onerror = (e) => { console.error(e); got(w, { type: 'failed', message: String(e && e.message || e) }); };
      w.postMessage({ type: 'init', data: { types, sheets: job.sheets.map((s, si) => (job.sheetDefs && job.sheetDefs[si].locked ? Object.assign({}, s, { fixed: true }) : s)), cfg: job.cfg } });
    }
    pump();
    return { stop, groups, state: () => ({ sheets: groups.length, ready: groups.filter(full).length }) };
  }

  root.Filler = { create, stage, fewest };
  if (node) module.exports = root.Filler;
})(typeof self !== 'undefined' ? self : globalThis);
