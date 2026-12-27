/* Moving parts by hand on a paused or finished layout (the nesting view): drag a part with the mouse and the others make room while it
 * moves; let go and it stays there (over a dotted zone: into the queue). Or click a part and it sticks to the cursor. Shift + click puts it
 * down on that spot and the parts around it are pushed aside (js/shove.js, in a worker; shown live while Shift is held). A click without
 * Shift puts it in the queue of that sheet: a dotted zone below the sheet. Queued parts get a place on their sheet with "Fit them in", or
 * by themselves before the search resumes; until then they stay where they were, so the layout on screen is always a valid one.
 *
 *   HandPlace.create(ctx) -> {redraw, update, stop, get queued, fitIn(done)}
 * ctx: svg, status() -> {best, idle} (idle: the best layout is on screen and nothing searches), offsets(layout, lookup), toWorld(e),
 *   showTo(bottom) (the view reaches down to there), apply(layout, {label, name, sheet, moved, out, left}), T, toast. */
(function (root) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const el = (n, a, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); if (p) p.appendChild(e); return e; };
  const inRing = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
  const path = (rings) => rings.map((r) => 'M' + r.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L') + 'Z').join('');
  const LIVE_MS = 200, FINAL_MS = 5000, QUEUE_MS = 5000;

  function create(ctx) {
    const { svg, T } = ctx, SB = root.SparrowBridge, Locks = root.Locks;
    const root_ = el('g', { id: 'handLayer' }, svg), zones = el('g', {}, root_), sheetG = el('g', {}, root_), ghosts = el('g', {}, root_);
    const tip = document.createElement('div'); tip.className = 'hand-tip'; tip.hidden = true; document.body.appendChild(tip);
    const bar = document.createElement('div'); bar.className = 'hand-bar'; bar.hidden = true; svg.parentNode.appendChild(bar);
    let carry = null;      // {id, t, unit, pose {angle, flip}, grab [x, y] in part coordinates, from (sheet or -1), angles}
    let held = null;       // {id, k}: the locked part that was clicked
    let queue = [];        // [{id, k}] for the layout `of`
    let of = null, at = null, shift = false, sticky = false, busy = '', preview = null, down = null, dragging = false, seq = 0;

    // ---------- the worker ----------
    let worker = null, wJob = null, waiting = null, next = null;
    function ask(job, op, msg, cb) {
      if (!worker || wJob !== job) {
        drop();
        worker = new Worker('js/nest-worker.js'); wJob = job;
        worker.onmessage = (e) => {
          const m = e.data;
          if (m.type !== 'shoved' || !waiting || m.seq !== waiting.seq) return;
          const w = waiting; waiting = null;
          if (m.info.error) console.error(m.info.error);
          w.cb(m.info);
          if (!waiting && next) { const n = next; next = null; send(n); }
        };
        worker.onerror = (e) => { console.error(e); const w = waiting; drop(); if (w) w.cb({ ok: false, why: 'error' }); };
        const counts = job.types.map(() => 0); for (const i of job.instances) counts[i.t]++;
        worker.postMessage({ type: 'init', data: { types: job.types, sheets: job.sheets, cfg: job.cfg, counts } });
      }
      if (msg.layout && job.total > job.free) { // the engine does not know the locked parts (they are no-cut zones to it)
        const k = msg.k, before = msg.layout.sheets.slice(0, k).filter((s) => s.placements.some((p) => p.id < job.free)).length, cb0 = cb;
        msg = Object.assign({}, msg, { layout: Locks.bare(msg.layout, job, k), k: before });
        if (msg.warm) msg.warm = msg.warm.filter((p) => p.id < job.free);
        cb = (info) => { if (info.layout) { const f = Locks.full(info.layout, job); info = Object.assign({}, info, { layout: f, k: info.k === undefined ? undefined : f.at[info.k] }); } cb0(info); };
      }
      const r = { op, msg, cb, seq: ++seq, queue: job.queue };
      if (waiting) next = r; else send(r); // (only the newest question waits)
    }
    function send(r) { waiting = r; worker.postMessage(Object.assign({ type: 'shove', op: r.op, seq: r.seq, sheetQueue: r.queue }, r.msg)); }
    function drop() { if (worker) worker.terminate(); worker = null; wJob = null; waiting = null; next = null; }

    // ---------- what is where ----------
    const now = () => { const s = ctx.status(); return s.idle && s.best ? s.best : null; };
    function geo(b) { // the sheets and the zones below them
      const o = ctx.offsets(b.layout, b.lookup), H = Math.max(...b.layout.sheets.map((s) => b.lookup.sheet(s.si).h));
      return Object.assign(o, { gap: H * 0.03, zone: H * 0.24, sheets: b.layout.sheets.map((s, i) => { const sh = b.lookup.sheet(s.si); return { x: o.offs[i], y: o.ys ? o.ys[i] : 0, w: sh.w, h: sh.h, rings: sh.rings, keepouts: sh.keepouts }; }) });
    }
    function spot(b, x, y) {
      const G = geo(b);
      for (let k = 0; k < G.sheets.length; k++) {
        const s = G.sheets[k];
        if (x < s.x || x > s.x + s.w) continue;
        if (y >= s.y && y <= s.y + s.h) return { k, zone: false, x: x - s.x, y: y - s.y };
        if (y > s.y + s.h && y <= s.y + s.h + G.gap * 2 + G.zone) return { k, zone: true };
      }
      return null;
    }
    const bares = new WeakMap(), bareOf = (b) => { if (!(b.job.total > b.job.free || b.layout.filled)) return b.layout; if (!bares.has(b.layout)) bares.set(b.layout, Locks.bare(b.layout, b.job)); return bares.get(b.layout); };
    const isLocked = (b, id) => id >= b.job.free;
    const unitsOn = (b) => { const m = new Map(); for (const r of SB.rootsOf(b.job, bareOf(b)).values()) { m.set(r.id, r); for (const q of r.members) m.set(q.id, r); } return m; };
    const placed = (b, id) => { for (let k = 0; k < b.layout.sheets.length; k++) { const p = b.layout.sheets[k].placements.find((q) => q.id === id); if (p) return { k, p }; } return null; };
    const poseM = (pose, g) => { const M = SB.poseOf(pose.angle, pose.flip, 0, 0); return [M[0], M[1], M[2], M[3], at.x - (M[0] * g[0] + M[2] * g[1]), at.y - (M[1] * g[0] + M[3] * g[1])]; };
    const nameOf = (b, t) => (b.job.partItems && b.job.partItems[t] ? b.job.partItems[t].name : '');

    // the part under a point of a sheet: its id, or -1 (the smallest one when several are there)
    function partAt(b, s) {
      let area = Infinity, id = -1;
      for (const p of b.layout.sheets[s.k].placements) {
        const a = p.angle * Math.PI / 180, dx = s.x - p.x, dy = s.y - p.y, u = dx * Math.cos(a) + dy * Math.sin(a), v = -dx * Math.sin(a) + dy * Math.cos(a), q = [p.flip ? -u : u, v], it = b.lookup.part(p.t);
        if (Joined.covers(it, q[0], q[1]) && it.area < area) { area = it.area; id = p.id; }
      }
      return id;
    }
    const restAt = (b, x, y) => { // the type of the part without a place there, or -1
      const rest = geo(b).rest;
      if (rest) for (const fr of rest.frames) for (const p of fr.parts) if (!p.members && x >= rest.x0 + fr.x + p.x && x <= rest.x0 + fr.x + p.x + p.w && y >= p.y && y <= p.y + p.h) return p.t;
      return -1;
    };
    function pick(b, x, y, touch, drag) {
      held = null;
      const s = spot(b, x, y);
      if (s && s.zone) { // a part in the zone: out of the queue
        const hit = [...zones.querySelectorAll('[data-queued]')].find((n) => { const q = n.getAttribute('data-box').split(' ').map(Number); return x >= q[0] && x <= q[2] && y >= q[1] && y <= q[3]; });
        if (hit) { const id = +hit.getAttribute('data-queued'); queue = queue.filter((q) => q.id !== id); redraw(); }
        return;
      }
      let id = -1, t = 0, pose = null, from = -1, grab = null, si = 0;
      if (s) {
        id = partAt(b, s);
        if (id < 0) { redraw(); return; }
        if (isLocked(b, id)) { held = { id, k: s.k }; redraw(); return; }
        const r = unitsOn(b).get(id); // a part in a hole comes along with the part around it
        id = r.id; t = r.t; from = s.k; si = b.layout.sheets[s.k].si;
        const p = b.layout.sheets[s.k].placements.find((q) => q.id === id), M = SB.poseOf(p.angle, !!p.flip, p.x, p.y), dx = s.x - p.x, dy = s.y - p.y;
        pose = { angle: p.angle, flip: !!p.flip };
        grab = touch ? null : [M[0] * dx + M[1] * dy, M[2] * dx + M[3] * dy];
      } else { // one of the parts without a place, next to the sheets
        t = restAt(b, x, y);
        if (t < 0) return;
        id = b.layout.unplaced.find((i) => b.job.instances[i].t === t && !queue.some((q) => q.id === i));
        if (id === undefined) return;
        pose = { angle: 0, flip: false };
      }
      if (!grab) { const o = Joined.points(b.lookup.part(t)), X = o.map((q) => q[0]), Y = o.map((q) => q[1]); grab = [(Math.min(...X) + Math.max(...X)) / 2, (Math.min(...Y) + Math.max(...Y)) / 2]; }
      const unit = unitsOn(b).get(id) || { id, t, members: [] };
      carry = { id, t, unit, pose, grab, from, angles: null };
      at = { x, y }; preview = null;
      const mine = carry;
      ask(b.job, 'angles', { t, si }, (info) => {
        if (carry !== mine || !info.ok) return;
        carry.angles = info.angles;
        if (from < 0 && info.angles.length) carry.pose = Object.assign({}, info.angles[0]);
        redraw();
      });
      if (!drag) { const G = geo(b); ctx.showTo(G.height + G.gap * 2 + G.zone); }
      redraw();
    }
    function cancel() { carry = null; preview = null; sticky = false; dragging = false; next = null; redraw(); }
    function turn() {
      if (!carry || !carry.angles || !carry.angles.length) return;
      const A = carry.angles.slice().sort((a, b) => a.flip - b.flip || a.angle - b.angle), p = carry.pose;
      const i = A.findIndex((a) => a.flip === p.flip && a.angle > p.angle + 1e-6);
      const j = i >= 0 ? i : A.findIndex((a) => a.flip !== p.flip);
      carry.pose = Object.assign({}, A[j >= 0 ? j : 0]);
      preview = null; live(); redraw();
    }
    const inserting = () => shift || sticky || dragging;

    // the pose of the part in the hand on sheet k, in microns
    const poseOn = (G, k) => { const M = poseM(carry.pose, carry.grab); return { angle: carry.pose.angle, flip: carry.pose.flip, x: Math.round((M[4] - G.sheets[k].x) * 1000), y: Math.round((M[5] - G.sheets[k].y) * 1000) }; };
    function live() {
      const b = now();
      if (!carry || !b || !inserting() || busy) { if (preview) { preview = null; } return; }
      const s = spot(b, at.x, at.y);
      if (!s || s.zone) { preview = null; return; }
      const mine = carry, pose = poseOn(geo(b), s.k), key = JSON.stringify([s.k, pose]);
      if (preview && preview.key === key) return;
      ask(b.job, 'insert', { layout: b.layout, k: s.k, id: carry.id, pose, ms: LIVE_MS, final: false, warm: preview && preview.of === s.k && preview.info.ok ? preview.info.layout.sheets[preview.info.k].placements.map((p) => ({ id: p.id, angle: p.angle, flip: p.flip, x: p.xi, y: p.yi })) : null }, (info) => {
        if (carry !== mine || now() !== b || !inserting() || busy) return;
        preview = { key, info, of: s.k };
        redraw();
      });
    }

    function drop_(b, x, y) {
      const s = spot(b, x, y);
      if (!s) { cancel(); return; }
      if (!inserting() || s.zone) {
        if (s.k !== carry.from) { queue = queue.filter((q) => q.id !== carry.id); queue.push({ id: carry.id, k: s.k }); }
        else queue = queue.filter((q) => q.id !== carry.id); // (put back on its own sheet)
        cancel();
        return;
      }
      const mine = carry, k = s.k;
      busy = T('hand.busy'); next = null; redraw();
      ask(b.job, 'insert', { layout: b.layout, k, id: carry.id, pose: poseOn(geo(b), k), ms: FINAL_MS, final: true }, (info) => {
        busy = '';
        if (now() !== b || carry !== mine) { redraw(); return; }
        if (!info.ok) { ctx.toast(T(info.why === 'sheet' ? 'hand.noSheet' : 'hand.full')); if (dragging) { cancel(); return; } preview = { key: '', info, of: k }; redraw(); return; }
        const m = carry;
        queue = remap(b.layout, info.layout, queue.filter((q) => q.id !== m.id)); of = info.layout; carry = null; preview = null; sticky = false; dragging = false;
        ctx.apply(info.layout, { name: nameOf(b, m.t), sheet: Series.no(info.layout, info.k), moved: info.moved.length, out: info.out.length });
      });
    }
    // queue entries for a new layout: a sheet may be gone (empty) or have another number
    function remap(from, to, list) {
      const at_ = from.sheets.map((s) => { const ids = new Set(s.placements.map((p) => p.id)); let best = -1, n = 0; to.sheets.forEach((q, i) => { const c = q.si === s.si ? q.placements.filter((p) => ids.has(p.id)).length : 0; if (c > n) { n = c; best = i; } }); return best; });
      return list.filter((q) => at_[q.k] >= 0).map((q) => ({ id: q.id, k: at_[q.k] }));
    }
    // give the queued parts their place, sheet by sheet; done() at the end
    function fitIn(done) {
      const b = now();
      if (!b || busy || !queue.length) { if (done) done(); return; }
      cancel();
      let cur = b.layout, todo = queue.slice(), left = [], got = 0, moved = 0;
      const step = () => {
        if (now() !== b) { busy = ''; redraw(); return; }
        if (!todo.length) {
          busy = ''; queue = left;
          if (got) { of = cur; ctx.apply(cur, { queued: got, moved, left: left.length, out: 0 }); } else { ctx.toast(T('hand.queueNone')); redraw(); }
          if (done) done();
          return;
        }
        const k = todo[0].k, ids = todo.filter((q) => q.k === k).map((q) => q.id);
        busy = T('hand.busyQueue', { sheet: Series.no(b.layout, k) }); redraw();
        ask(b.job, 'queue', { layout: cur, k, ids, ms: QUEUE_MS * Math.min(3, ids.length) }, (info) => {
          const ok = info.done || [];
          got += ok.length; moved += (info.moved || []).length;
          left = left.concat(ids.filter((i) => !ok.includes(i)).map((id) => ({ id, k })));
          todo = todo.filter((q) => q.k !== k);
          if (info.ok) { todo = remap(cur, info.layout, todo); left = remap(cur, info.layout, left); cur = info.layout; }
          step();
        });
      };
      step();
    }

    // ---------- drawing ----------
    function redraw() {
      const b = now();
      zones.textContent = ''; ghosts.textContent = '';
      if (b && of !== b.layout) { of = b.layout; queue = []; held = null; if (!busy) { carry = null; preview = null; } }
      svg.classList.toggle('can-pick', !!b && !carry);
      svg.classList.toggle('carrying', !!b && !!carry);
      if (b && (carry || queue.length)) {
        const G = geo(b), fs = G.zone * 0.27;
        const use = (p, t, M, cls) => el('use', { href: '#pt' + t, transform: `matrix(${M.join(' ')})`, class: cls || '' }, p);
        const units = unitsOn(b);
        // the part's old place is drawn as an empty spot
        const away = (id) => {
          const w = placed(b, id), r = units.get(id);
          if (!w || !r) return;
          const g = el('g', { transform: `translate(${G.sheets[w.k].x} ${G.sheets[w.k].y})` }, zones);
          for (const i of [id].concat(r.members.map((m) => m.id))) { const p = b.layout.sheets[w.k].placements.find((q) => q.id === i), it = b.lookup.part(p.t); el('path', { d: path([it.outer]), transform: `matrix(${SB.poseOf(p.angle, !!p.flip, p.x, p.y).join(' ')})`, class: 'hand-away' }, g); }
        };
        for (const q of queue) away(q.id);
        if (carry) away(carry.id);
        // the zones below the sheets
        const over = carry && spot(b, at.x, at.y);
        G.sheets.forEach((s, k) => {
          if (G.times && !G.times[k]) return; // (the same as an earlier one, drawn once)
          const mine = queue.filter((q) => q.k === k);
          if (!carry && !mine.length) return;
          const y = s.y + s.h + G.gap, on = over && over.k === k && (over.zone || !inserting());
          el('rect', { x: s.x, y, width: s.w, height: G.zone, class: 'hand-zone' + (on ? ' on' : '') }, zones);
          const tx = el('text', { x: s.x + fs * 0.6, y: y + fs * 1.2, 'font-size': fs, class: 'hand-zone-t' }, zones);
          tx.textContent = T('hand.zone', { sheet: Series.no(b.layout, k) });
          let x = s.x + fs * 0.6;
          for (const q of mine) {
            const t = b.job.instances[q.id].t, o = Joined.points(b.lookup.part(t)), X = o.map((v) => v[0]), Y = o.map((v) => v[1]), x0 = Math.min(...X), y0 = Math.min(...Y), w = Math.max(...X) - x0, h = Math.max(...Y) - y0;
            const f = Math.min(1, (G.zone - fs * 1.9) / h, s.w * 0.3 / w), top = y + fs * 1.6;
            use(zones, t, [f, 0, 0, f, x - x0 * f, top - y0 * f]).setAttribute('data-queued', q.id);
            zones.lastChild.setAttribute('data-box', [x, top, x + w * f, top + h * f].join(' '));
            x += w * f + fs * 0.6;
          }
        });
        if (carry) {
          const inf = preview && preview.info;
          const M = poseM(carry.pose, carry.grab), bad = inserting() && inf && !inf.ok, g = el('g', { class: 'hand-ghost' + (bad ? ' bad' : '') }, ghosts);
          use(g, carry.t, M);
          for (const m of carry.unit.members) use(g, m.t, SB.mul(M, m.rel));
        }
      }
      drawSheet(b);
      drawTip(b); drawBar(b);
    }
    /* The sheet as it will be: the parts keep their elements and slide to their new place (a transition in the style sheet), also back when
     * the part in the hand moves on or finds no room. */
    let shown = null; // {b, k, id, uses: Map(part id -> element), at: Map(part id -> transform)}
    function drawSheet(b) {
      const on = b && carry && inserting() && preview;
      if (!on) { if (shown) { sheetG.textContent = ''; shown = null; } return; }
      const G = geo(b), k = preview.of, inf = preview.info, was = b.layout.sheets[k].placements;
      const css = (p) => { const M = SB.poseOf(p.angle, !!p.flip, p.x, p.y).map((v) => +v.toFixed(5)); return `matrix(${M.join(',')})`; };
      const mine = new Set([carry.id].concat(carry.unit.members.map((m) => m.id)));
      if (!shown || shown.b !== b || shown.k !== k || shown.id !== carry.id) {
        sheetG.textContent = '';
        const s = G.sheets[k], g = el('g', { transform: `translate(${s.x} ${s.y})`, class: 'hand-preview' }, sheetG);
        el('path', { d: path(s.rings), class: 'sheet-shape', 'fill-rule': 'evenodd' }, g);
        if (s.keepouts && s.keepouts.length) el('path', { d: path(s.keepouts), class: 'keepout-shape' }, g);
        shown = { b, k, id: carry.id, uses: new Map(), at: new Map() };
        for (const p of was) if (!mine.has(p.id)) { const u = el('use', { href: '#pt' + p.t }, g); u.style.transform = css(p); shown.uses.set(p.id, u); shown.at.set(p.id, u.style.transform); }
        sheetG.getBoundingClientRect(); // (the places now, so that the first push is seen as a movement too)
      }
      const to = new Map((inf.ok ? inf.layout.sheets[inf.k].placements : was).map((p) => [p.id, p])), hot = new Set(inf.ok ? inf.moved : []);
      for (const [id, u] of shown.uses) {
        const p = to.get(id), t = p && css(p);
        if (t && t !== shown.at.get(id)) { u.style.transform = t; shown.at.set(id, t); }
        u.setAttribute('class', hot.has(id) ? 'hand-moved' : '');
      }
    }
    function drawTip(b) {
      tip.hidden = !b || !carry || at.touch || at.px === undefined;
      if (tip.hidden) return;
      const inf = preview && preview.info;
      tip.textContent = busy || (inserting() ? (inf && !inf.ok ? T(inf.why === 'sheet' ? 'hand.tip.sheet' : 'hand.tip.full') : T(dragging ? 'hand.tip.drag' : 'hand.tip.insert')) : T('hand.tip.shift'));
      tip.style.left = Math.min(at.px + 18, innerWidth - 270) + 'px'; tip.style.top = Math.min(at.py + 20, innerHeight - 90) + 'px';
    }
    let barKey = '';
    function drawBar(b) {
      const show = !!b && (carry || held || queue.length || busy);
      bar.hidden = !show;
      if (!show) { barKey = ''; return; }
      const key = [busy, !!carry, sticky, queue.length, carry && carry.angles && carry.angles.length, held && held.id, root.I18n && I18n.lang].join('|');
      if (key === barKey) return;
      barKey = key; bar.textContent = '';
      const btn = (text, fn, cls, title) => { const e = document.createElement('button'); e.type = 'button'; e.className = cls || 'ghost small'; e.textContent = text; if (title) e.title = title; e.addEventListener('click', fn); bar.appendChild(e); return e; };
      if (busy) { const s = document.createElement('span'); s.textContent = busy; bar.appendChild(s); return; }
      if (carry) {
        const m = btn(T('hand.insert'), () => { sticky = !sticky; live(); redraw(); }, 'ghost small' + (sticky ? ' on' : ''), T('hand.insert.title')); m.setAttribute('aria-pressed', sticky);
        if (carry.angles && carry.angles.length > 1) btn(T('hand.turn'), turn);
        if (carry.from >= 0 && ctx.lock) {
          btn('🔒 ' + T('lock.part'), () => { const c = carry; cancel(); ctx.lock([c.id].concat(c.unit.members.map((m) => m.id)), true, nameOf(b, c.t)); }, '', T('lock.part.title')).className = 'ghost small';
          btn(T('lock.sheet'), () => { const k = carry.from; cancel(); ctx.lockSheet(k, true); }, '', T('lock.sheet.title')).className = 'ghost small';
        }
        btn(T('hand.cancel'), cancel);
      } else if (held) {
        const s = document.createElement('span'), p = placed(b, held.id); s.textContent = '🔒 ' + T('lock.is', { name: nameOf(b, p.p.t) }); bar.appendChild(s);
        btn(T('lock.off'), () => { const h = held; held = null; redraw(); ctx.lock([h.id], false, nameOf(b, p.p.t)); });
        btn(T('lock.sheetOff'), () => { const h = held; held = null; redraw(); ctx.lockSheet(h.k, false); });
        btn(T('lock.sheet'), () => { const h = held; held = null; redraw(); ctx.lockSheet(h.k, true); }, '', T('lock.sheet.title')).className = 'ghost small';
        btn(T('lock.close'), () => { held = null; redraw(); });
      } else {
        const s = document.createElement('span'); s.textContent = T('hand.waiting', { n: queue.length }); bar.appendChild(s);
        btn(T('hand.fit'), () => fitIn(), 'primary small');
        btn(T('hand.clear'), () => { queue = []; redraw(); });
      }
    }

    // ---------- mouse, touch, keys ----------
    let raf = 0;
    const soon = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; live(); redraw(); }); };
    svg.addEventListener('pointerdown', (e) => {
      down = e.isPrimary && !e.button ? { x: e.clientX, y: e.clientY } : null;
      const b = now();
      if (!down || !b || carry || busy || e.pointerType === 'touch') return;
      // the mouse on a part: dragging moves the part. Next to the parts, with the middle button or by touch it moves the view
      const w = ctx.toWorld(e), s = spot(b, w.x, w.y);
      if (s ? s.zone || partAt(b, s) < 0 || isLocked(b, partAt(b, s)) : restAt(b, w.x, w.y) < 0) return;
      e.editorHandled = true; down.part = w;
      try { svg.setPointerCapture(e.pointerId); } catch (_) { /* the pointer is gone already */ }
    }, true);
    svg.addEventListener('pointermove', (e) => {
      if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) {
        const from = down.part, b = now();
        down = null; // (else the view is being moved)
        if (from && b && !busy && !carry) { dragging = true; pick(b, from.x, from.y, false, true); if (!carry) dragging = false; }
      }
      if (!carry || busy || e.pointerType === 'touch') return;
      const w = ctx.toWorld(e);
      at = { x: w.x, y: w.y, px: e.clientX, py: e.clientY }; shift = e.shiftKey; soon();
    });
    svg.addEventListener('pointercancel', () => { down = null; if (dragging && !busy) cancel(); });
    svg.addEventListener('pointerup', (e) => {
      if (dragging && carry && !busy) {
        const b = now(), w = ctx.toWorld(e);
        at = { x: w.x, y: w.y, px: e.clientX, py: e.clientY };
        if (b) drop_(b, w.x, w.y); else cancel();
        return;
      }
      if (!down) return;
      down = null;
      const b = now();
      if (!b || busy || e.editorHandled) return;
      const w = ctx.toWorld(e), touch = e.pointerType === 'touch';
      if (!carry) { pick(b, w.x, w.y, touch); if (carry) { at = { x: w.x, y: w.y, px: e.clientX, py: e.clientY, touch }; redraw(); } return; }
      shift = e.shiftKey; at = { x: w.x, y: w.y, px: e.clientX, py: e.clientY, touch };
      drop_(b, w.x, w.y);
    });
    svg.addEventListener('contextmenu', (e) => { if (carry && !busy) { e.preventDefault(); cancel(); } });
    root.addEventListener('keydown', (e) => {
      if (held && e.key === 'Escape') { held = null; redraw(); }
      if (!carry || busy) return;
      if (e.key === 'Shift' && !shift) { shift = true; soon(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
      else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !/^(INPUT|SELECT|TEXTAREA)$/.test(e.target && e.target.tagName)) turn();
    });
    root.addEventListener('keyup', (e) => { if (e.key === 'Shift' && shift) { shift = false; if (carry) soon(); } });
    root.addEventListener('blur', () => { shift = false; });

    return { redraw, fitIn, stop: () => { carry = null; preview = null; sticky = false; dragging = false; busy = ''; drop(); redraw(); }, get queued() { return queue.length; }, get busy() { return !!busy; }, state: () => ({ carry, queue, preview, busy }) };
  }
  root.HandPlace = { create };
})(typeof self !== 'undefined' ? self : globalThis);
