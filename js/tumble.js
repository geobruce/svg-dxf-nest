/* Tumble sort: a joke nesting mode. The sheet turns like a fortune wheel, the parts drop in one by
 * one and tumble around under gravity (planck.js = Box2D, loaded only when this mode starts).
 * Pause lets everything settle and freeze: that is the nest.
 *
 *   Tumble.open({ job, onDone(layout), onCancel })
 *
 * job = the object from buildJob() in app.js (partItems, sheetDefs, instances, lookup, cfg).
 * Only the largest sheet is used. Units: 1 physics unit = 100 mm, y points down (like the app),
 * so gravity is +y. A part body has the part's own origin as its local origin, which makes the
 * placement the plain inverse sheet transform times the body transform. */
(function (root) {
  'use strict';
  const Geo = root.Geo || (typeof require !== 'undefined' ? require('./geometry.js') : null);
  const CL = root.ClipperLib || (typeof require !== 'undefined' ? require('../lib/clipper.js') : null);
  let Mink = root.Minkowski || (typeof require !== 'undefined' ? require('./minkowski.js') : null); // else loaded with planck

  const T = (k, v) => (root.I18n ? root.I18n.t(k, v) : k);
  const K = 0.01;            // mm -> physics units
  const CS = 1000;           // Clipper scale: 1 unit = 1 micron
  const MAX_BODIES = 200;
  const H = 1 / 60;          // fixed physics step
  const GRAVITY = 14;        // units/s^2 (about 1.4 m/s^2 in model terms: a gentle, watchable fall)
  const AUTO_W = 0.35;       // rad/s, the gentle constant spin
  const MAX_W = 3;           // rad/s, fastest turning by hand
  const SPAWN_GAP = 0.4;     // s between drops
  const SETTLE_MAX = 4;      // s
  const SLACK = 0.9;         // mm of extra growth on the physics hulls (simplification + penetration)
  const SIMPLIFY = 0.4;      // mm
  const TOL_IN = 1.5;        // mm tolerance of the "is this part inside?" test
  const MAX_TRIES = 3;       // drops per part before giving up

  // ---------- geometry (mm, [x, y] rings) ----------
  const toPath = (r) => r.map((p) => ({ X: Math.round(p[0] * CS), Y: Math.round(p[1] * CS) }));
  const fromPath = (p) => p.map((q) => [q.X / CS, q.Y / CS]);
  function offsetPaths(paths, d, arc) { // paths keep their orientation; d in mm; arc = arc tolerance in mm
    const co = new CL.ClipperOffset(2, (arc || 0.08) * CS);
    co.AddPaths(paths, CL.JoinType.jtRound, CL.EndType.etClosedPolygon);
    const out = new CL.Paths();
    co.Execute(out, d * CS);
    return out;
  }
  function offsetRing(ring, d, arc) { // -> Paths (outer orientation positive)
    const p = toPath(ring);
    if (!CL.Clipper.Orientation(p)) p.reverse();
    return offsetPaths([p], d, arc);
  }
  const pathArea = (p) => Math.abs(CL.Clipper.Area(p));
  function largest(paths) { let b = null, ba = -1; for (const p of paths) { const a = pathArea(p); if (a > ba) { ba = a; b = p; } } return b; }
  function centroid(ring) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, n = ring.length, j = n - 1; i < n; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
    }
    if (Math.abs(a) < 1e-9) { let sx = 0, sy = 0; for (const q of ring) { sx += q[0]; sy += q[1]; } return [sx / ring.length, sy / ring.length]; }
    return [cx / (3 * a), cy / (3 * a)];
  }

  // Convex polygons (<= 8 vertices, units) of an outline grown by grow mm. Holes are ignored.
  // The simplification tolerance grows until there are at most MAX_POLYS pieces (many fixtures make Box2D crawl);
  // the hull is always grown by that tolerance too, so it still contains the real outline.
  const MAX_POLYS = 10;
  function convexPolys(outer, grow) {
    const bb = Geo.bboxOf([outer]);
    const diag = Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
    let res = null;
    for (const tol of [SIMPLIFY, Math.max(1, diag * 0.01), Math.max(2, diag * 0.025), Math.max(4, diag * 0.05), Math.max(8, diag * 0.1)]) {
      res = convexPolys1(outer, grow, tol);
      if (res && res.polys.length <= MAX_POLYS) break;
    }
    return res;
  }
  function convexPolys1(outer, grow, tol) {
    const simp = Geo.simplifyRing(outer, tol);
    const grown = largest(offsetRing(simp, grow + SLACK + tol, 0.3));
    if (!grown) return null;
    let ring = grown;
    const polys = [];
    let parts = null;
    const P = Mink.clean(ring);
    if (P) parts = Mink.convexParts(P);
    if (!parts) parts = [Mink.clean(CL.Clipper.CleanPolygon(ring, 1.5)) || ring].filter(Boolean).map((r) => convexHullPath(r));
    for (const pc of parts) {
      const pts = pc.map((q) => [q.X / CS, q.Y / CS]);
      if (pts.length < 3 || Math.abs(Geo.area(pts)) < 0.5) continue;
      if (pts.length <= 8) polys.push(pts);
      else { // fan of convex pieces of at most 8 vertices (all share vertex 0)
        for (let k = 1; k < pts.length - 1; k += 6) {
          const piece = [pts[0]];
          for (let i = k; i < Math.min(pts.length, k + 7); i++) piece.push(pts[i]);
          if (piece.length >= 3) polys.push(piece);
        }
      }
    }
    if (!polys.length) { // fallback: the convex hull, fanned
      const hull = Geo.convexHull(fromPath(ring));
      for (let k = 1; k < hull.length - 1; k += 6) { const piece = [hull[0]]; for (let i = k; i < Math.min(hull.length, k + 7); i++) piece.push(hull[i]); if (piece.length >= 3) polys.push(piece); }
    }
    return { polys, grown: fromPath(ring) };
  }
  function convexHullPath(r) { return Geo.convexHull(fromPath(r)).map((p) => ({ X: Math.round(p[0] * CS), Y: Math.round(p[1] * CS) })); }

  // ---------- load the physics engine on demand ----------
  let planckPromise = null;
  function loadScript(src, ok) {
    return new Promise((resolve, reject) => {
      if (ok()) { resolve(); return; }
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => (ok() ? resolve() : reject(new Error(src + ' did not load')));
      s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }
  function loadPlanck() { // physics engine + the convex decomposition (the app itself only loads that in the worker)
    if (planckPromise) return planckPromise;
    planckPromise = Promise.all([
      loadScript('lib/planck.min.js', () => !!root.planck),
      loadScript('js/minkowski.js', () => !!root.Minkowski),
    ]).then(() => { Mink = root.Minkowski; return root.planck; }, (e) => { planckPromise = null; throw e; });
    return planckPromise;
  }
  function loadCss() {
    if (document.getElementById('tumbleCss')) return;
    const l = document.createElement('link');
    l.id = 'tumbleCss'; l.rel = 'stylesheet'; l.href = 'css/tumble.css';
    document.head.appendChild(l);
  }

  // ---------- validation with exact geometry ----------
  // placed: [{id, t, ring (outer ring of the part in sheet coordinates, mm), area}]. Returns the ids to drop.
  function validate(placed, sheetDef, cfg) {
    const sp = cfg.spacing / 2, margin = cfg.margin;
    const outerPaths = offsetRing(sheetDef.rings[0], -(margin - sp));      // where a grown part may be
    const obstacles = [];
    for (let i = 1; i < sheetDef.rings.length; i++) obstacles.push(sheetDef.rings[i]);
    for (const k of sheetDef.keepouts || []) obstacles.push(k);
    const obsPaths = obstacles.map((r) => { const p = toPath(r); if (!CL.Clipper.Orientation(p)) p.reverse(); return p; });
    const thick = (paths) => { if (!paths.length) return false; const s = offsetPaths(paths, -0.75); return s.some((p) => pathArea(p) > 0.5 * CS * CS); };
    const bad = new Set();
    const grown = placed.map((p) => {
      const g = offsetRing(p.ring, sp);
      const bb = g.length ? bboxPaths(g) : null;
      return { p, g, bb };
    });
    // inside the usable area, away from holes and keepouts
    for (const e of grown) {
      const c = new CL.Clipper();
      c.AddPaths(e.g, CL.PolyType.ptSubject, true);
      c.AddPaths(outerPaths, CL.PolyType.ptClip, true);
      let out = new CL.Paths();
      c.Execute(CL.ClipType.ctDifference, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      if (thick(out)) { bad.add(e.p.id); continue; }
      if (obsPaths.length && e.bb) {
        const c2 = new CL.Clipper();
        c2.AddPaths(e.g, CL.PolyType.ptSubject, true);
        c2.AddPaths(obsPaths, CL.PolyType.ptClip, true);
        out = new CL.Paths();
        c2.Execute(CL.ClipType.ctIntersection, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
        if (thick(out)) bad.add(e.p.id);
      }
    }
    // overlaps between parts: drop the smaller of each overlapping pair (bigger ones were dropped first)
    const live = grown.filter((e) => !bad.has(e.p.id));
    const pairs = [];
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      if (!a.bb || !b.bb || a.bb.maxX < b.bb.minX || b.bb.maxX < a.bb.minX || a.bb.maxY < b.bb.minY || b.bb.maxY < a.bb.minY) continue;
      const c = new CL.Clipper();
      c.AddPaths(a.g, CL.PolyType.ptSubject, true);
      c.AddPaths(b.g, CL.PolyType.ptClip, true);
      const out = new CL.Paths();
      c.Execute(CL.ClipType.ctIntersection, out, CL.PolyFillType.pftNonZero, CL.PolyFillType.pftNonZero);
      if (thick(out)) pairs.push([a.p, b.p]);
    }
    for (const [a, b] of pairs) {
      if (bad.has(a.id) || bad.has(b.id)) continue;
      bad.add(a.area <= b.area ? a.id : b.id);
    }
    return bad;
  }
  function bboxPaths(paths) {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const p of paths) for (const q of p) { if (q.X < b.minX) b.minX = q.X; if (q.X > b.maxX) b.maxX = q.X; if (q.Y < b.minY) b.minY = q.Y; if (q.Y > b.maxY) b.maxY = q.Y; }
    return b;
  }

  // ---------- the overlay ----------
  let current = null;
  function open(opts) {
    if (current) return;
    const job = opts.job;
    loadCss();
    const dom = buildDom();
    document.body.appendChild(dom.overlay);
    const sess = { dom, opts, job, closed: false, raf: 0, onKey: null, onKeyUp: null };
    current = sess;
    dom.hud.textContent = T('tb.loading');
    loadPlanck().then((planck) => { if (!sess.closed) start(sess, planck); })
      .catch((e) => { dom.hud.textContent = T('tb.startFail', { msg: e.message }); console.error(e); });
    sess.onKey = (e) => onKey(sess, e, true);
    sess.onKeyUp = (e) => onKey(sess, e, false);
    window.addEventListener('keydown', sess.onKey, true);
    window.addEventListener('keyup', sess.onKeyUp, true);
    dom.btnCancel.onclick = () => cancel(sess);
    return { close: () => cancel(sess) };
  }

  function buildDom() {
    const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
    const overlay = el('div'); overlay.id = 'tumbleOverlay';
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-label', T('tb.title'));
    const top = el('div', 'tb-bar');
    top.appendChild(el('span', 'tb-title', '🎡 ' + T('tb.title')));
    const hud = el('div', 'tb-hud'); top.appendChild(hud);
    const btnTurnL = el('button', 'tb-turn', '⟲'); btnTurnL.title = T('tb.turnL');
    const btnTurnR = el('button', 'tb-turn', '⟳'); btnTurnR.title = T('tb.turnR');
    const btnSpin = el('button', 'tb-on', T('tb.spinOn')); btnSpin.title = T('tb.spin.title');
    const btnPause = el('button', 'tb-primary', T('tb.pause')); btnPause.title = T('tb.pause.title');
    const btnDone = el('button', null, T('tb.done')); btnDone.title = T('tb.done.title');
    const btnCancel = el('button', null, T('tb.cancel')); btnCancel.title = T('tb.cancel.title');
    for (const b of [btnTurnL, btnTurnR, btnSpin, btnPause, btnDone, btnCancel]) top.appendChild(b);
    const canvas = el('canvas');
    const bottom = el('div', 'tb-bar bottom');
    const info = el('span'); bottom.appendChild(info);
    const note = el('span', 'tb-note'); note.innerHTML = T('tb.help');
    bottom.appendChild(note);
    overlay.appendChild(top); overlay.appendChild(canvas); overlay.appendChild(bottom);
    return { overlay, hud, info, canvas, btnTurnL, btnTurnR, btnSpin, btnPause, btnDone, btnCancel };
  }

  function onKey(sess, e, down) {
    if (sess.closed) return;
    const k = e.key;
    const mine = k === 'ArrowLeft' || k === 'ArrowRight' || k === ' ' || k === 'Escape' || k === 'p' || k === 'P';
    if (!mine) return;
    e.preventDefault(); e.stopPropagation();
    const S = sess.sim;
    if (k === 'Escape') { if (down) cancel(sess); return; }
    if (!S) return;
    if (k === 'ArrowLeft') S.keys.left = down;
    else if (k === 'ArrowRight') S.keys.right = down;
    else if (down && !e.repeat) {
      if (k === ' ') toggleSpin(sess);
      else togglePause(sess);
    }
  }

  function cancel(sess) {
    if (sess.closed) return;
    teardown(sess);
    if (sess.opts.onCancel) sess.opts.onCancel();
  }
  function teardown(sess) {
    sess.closed = true;
    cancelAnimationFrame(sess.raf);
    window.removeEventListener('keydown', sess.onKey, true);
    window.removeEventListener('keyup', sess.onKeyUp, true);
    if (sess.onResize) window.removeEventListener('resize', sess.onResize);
    sess.dom.overlay.remove();
    sess.sim = null;
    if (current === sess) current = null;
  }

  // ---------- the simulation ----------
  function start(sess, planck) {
    const { job, dom } = sess;
    const cfg = job.cfg;
    // the largest sheet
    let si = 0;
    job.sheetDefs.forEach((s, i) => { if ((s.area || 0) > (job.sheetDefs[si].area || 0)) si = i; });
    const sheetDef = job.sheetDefs[si];
    const outerB = Geo.bboxOf([sheetDef.rings[0]]);
    const C = [(outerB.minX + outerB.maxX) / 2, (outerB.minY + outerB.maxY) / 2]; // wheel centre (sheet mm)
    const sp = cfg.spacing / 2;

    const Vec2 = planck.Vec2;
    const world = new planck.World({ gravity: Vec2(0, GRAVITY) });
    const sheetBody = world.createBody({ type: 'kinematic', position: Vec2(0, 0), angle: 0 });

    // sheet boundary: outline inset by margin - spacing/2, closed loop; holes and keepouts as obstacles
    const physPaths = offsetRing(sheetDef.rings[0], -(cfg.margin - sp));
    const physRing = physPaths.length ? fromPath(largest(physPaths)) : sheetDef.rings[0];
    const toLocalU = (r) => r.map((p) => [(p[0] - C[0]) * K, (p[1] - C[1]) * K]);
    const addLoop = (ringMM) => {
      let r = Geo.simplifyRing(ringMM, 0.2);
      const pts = [];
      for (const p of toLocalU(r)) { const l = pts[pts.length - 1]; if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.012) pts.push(p); }
      while (pts.length > 3 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 0.012) pts.pop();
      if (pts.length < 3) return;
      try { sheetBody.createFixture({ shape: planck.Chain(pts.map((p) => Vec2(p[0], p[1])), true), friction: 0.5, restitution: 0.1 }); } catch (e) { console.warn('tumble: boundary loop skipped', e); }
    };
    addLoop(physRing);
    const obstacles = [];
    for (let i = 1; i < sheetDef.rings.length; i++) obstacles.push(sheetDef.rings[i]);
    for (const kp of sheetDef.keepouts || []) obstacles.push(kp);
    obstacles.forEach(addLoop);
    const ringU = toLocalU(physRing);
    const obsU = obstacles.map(toLocalU);
    const allRingsU = [ringU].concat(obsU);
    // test rings (sheet mm) for "is this part inside the sheet?": a little looser than the physics boundary
    const testOuter = fromPath(largest(offsetRing(physRing, TOL_IN)) || toPath(physRing));
    const testObs = [];
    for (const o of obstacles) for (const p of offsetRing(o, -TOL_IN)) testObs.push(fromPath(p));
    let wheelR = 0; for (const p of ringU) wheelR = Math.max(wheelR, Math.hypot(p[0], p[1]));
    wheelR = Math.max(wheelR, 0.5);

    // the parts: first MAX_BODIES instances
    const insts = job.instances.slice(0, MAX_BODIES);
    const typeCache = new Map();
    const typeInfo = (t) => {
      if (typeCache.has(t)) return typeCache.get(t);
      const it = job.partItems[t], outer = Joined.is(it) ? Shapes.cutOutline(it)[0] : it.outer;
      const cp = convexPolys(outer, sp);
      const info = { it, polys: cp ? cp.polys : [], grown: cp ? cp.grown : outer, outer };
      const c = centroid(info.grown);
      info.cen = [c[0] * K, c[1] * K];
      let rp = 0; for (const p of info.grown) rp = Math.max(rp, Math.hypot(p[0] - c[0], p[1] - c[1]));
      info.rp = rp * K;
      const bb = Geo.bboxOf([outer]);
      info.bullet = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY) < 50; // only small parts: bullets are costly
      const path = new Path2D();
      for (const r of Joined.rings(it)) { r.forEach((p, i) => (i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1]))); path.closePath(); }
      info.path = path;
      typeCache.set(t, info);
      return info;
    };
    const parts = insts.map((ins) => ({ id: ins.id, t: ins.t, info: typeInfo(ins.t), body: null, tries: 0, gaveUp: false, area: job.partItems[ins.t].area }));
    const queue = parts.slice().sort((a, b) => b.area - a.area).map((p) => p);
    const again = [];

    const S = sess.sim = {
      planck, world, sheetBody, sheetDef, si, C, cfg, parts, queue, again, ringU, obsU, allRingsU, testOuter, testObs, wheelR,
      phase: 'run', settle: null, autoSpin: true, userPaused: false, keys: { left: false, right: false }, hold: 0, w: 0,
      dropped: 0, spawnTimer: 0.3, t: 0, rim: 0, doneAfter: false, retryAt: 0, msg: '', outsideNow: 0,
    };

    // buttons
    dom.btnSpin.onclick = () => toggleSpin(sess);
    dom.btnPause.onclick = () => togglePause(sess);
    dom.btnDone.onclick = () => requestDone(sess);
    const hold = (btn, key) => {
      btn.onpointerdown = (e) => { S.keys[key] = true; btn.setPointerCapture && btn.setPointerCapture(e.pointerId); };
      btn.onpointerup = btn.onpointercancel = () => { S.keys[key] = false; };
    };
    hold(dom.btnTurnL, 'left'); hold(dom.btnTurnR, 'right');
    const ctx = dom.canvas.getContext('2d');
    S.ctx = ctx;
    S.hatch = makeHatch();
    const resize = () => {
      const r = dom.canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      dom.canvas.width = Math.max(1, Math.round(r.width * dpr)); dom.canvas.height = Math.max(1, Math.round(r.height * dpr));
      S.dpr = dpr; S.cw = r.width; S.ch = r.height;
    };
    sess.onResize = resize; window.addEventListener('resize', resize); resize();

    const extra = job.instances.length > MAX_BODIES ? ' ' + T('tb.info.max', { max: MAX_BODIES, n: job.instances.length }) : '';
    const sheetNote = job.sheetDefs.length > 1 ? ' ' + T('tb.info.sheets', { n: job.sheetDefs.length }) : '';
    dom.info.textContent = T('tb.info', { w: sheetDef.w.toFixed(0), h: sheetDef.h.toFixed(0) }) + sheetNote + extra + ' ' + T('tb.info.holes');
    updateHud(sess);

    let last = performance.now(), acc = 0, hudT = 0;
    const frame = (now) => {
      if (sess.closed) return;
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      acc += dt;
      let n = 0;
      while (acc >= H && n < 4) { try { step(sess); } catch (e) { console.error(e); } acc -= H; n++; }
      if (n === 4) acc = 0;
      draw(sess);
      hudT += dt; if (hudT > 0.2) { hudT = 0; updateHud(sess); }
      sess.raf = requestAnimationFrame(frame);
    };
    sess.raf = requestAnimationFrame(frame);
  }

  function toggleSpin(sess) { const S = sess.sim; if (!S) return; S.autoSpin = !S.autoSpin; sess.dom.btnSpin.textContent = S.autoSpin ? T('tb.spinOn') : T('tb.spinOff'); sess.dom.btnSpin.classList.toggle('tb-on', S.autoSpin); }
  function togglePause(sess) {
    const S = sess.sim; if (!S) return;
    if (S.phase === 'run') { S.userPaused = true; S.phase = 'settle'; S.settle = { t: 0, mode: 'pause' }; }
    else if (S.phase === 'frozen') { S.phase = 'run'; S.userPaused = false; S.spawnTimer = 0.3; for (const p of S.parts) if (p.body) p.body.setAwake(true); }
    sess.dom.btnPause.textContent = S.phase === 'run' ? T('tb.pause') : S.phase === 'frozen' ? T('tb.resume') : T('tb.settling');
  }
  function requestDone(sess) {
    const S = sess.sim; if (!S) return;
    if (S.phase === 'frozen' && !S.hasOutside) { finish(sess); return; }
    if (S.phase === 'frozen') { finish(sess); return; }
    if (S.phase === 'run') { S.phase = 'settle'; S.settle = { t: 0, mode: 'done' }; S.doneAfter = true; sess.dom.btnPause.textContent = T('tb.settling'); }
    else if (S.phase === 'settle') S.settle.mode = 'done', S.doneAfter = true;
  }

  // ---------- one physics step ----------
  function step(sess) {
    const S = sess.sim;
    const { planck } = S;
    S.t += H;
    // wheel
    if (S.phase !== 'frozen') {
      const dir = (S.keys.right ? 1 : 0) - (S.keys.left ? 1 : 0);
      if (dir && S.phase === 'run') {
        S.hold = Math.min(3, S.hold + H);
        S.w = Math.max(-MAX_W, Math.min(MAX_W, S.w + dir * (1.2 + 3 * S.hold) * H));
      } else {
        S.hold = 0;
        const target = S.phase === 'run' && S.autoSpin ? AUTO_W : 0;
        S.w += (target - S.w) * Math.min(1, (S.phase === 'settle' ? 8 : 2) * H);
        if (S.phase === 'settle' && Math.abs(S.w) < 0.02) S.w = 0;
      }
      S.sheetBody.setAngularVelocity(S.w);
      S.rim += S.w * H;
      // spawning
      if (S.phase === 'run') {
        S.spawnTimer -= H;
        if (S.spawnTimer <= 0 && S.t >= S.retryAt) spawnNext(S);
      }
      const t0 = performance.now();
      S.world.step(H, 8, 3);
      S.stepMs = (S.stepMs || 0) * 0.95 + (performance.now() - t0) * 0.05;
      // anything that left the wheel is dropped in again
      const th = S.sheetBody.getAngle(), cs = Math.cos(-th), sn = Math.sin(-th), check = Math.round(S.t / H) % 20 === 0;
      for (const p of S.parts) {
        if (!p.body) continue;
        const pos = p.body.getPosition();
        if (Math.hypot(pos.x, pos.y) > S.wheelR * 1.8 + 2) { respawn(S, p); continue; }
        if (check && S.phase === 'run') { // squeezed through the wall: centroid well outside the outline
          const c = bodyWorldCentre(S, p), q = [cs * c.x - sn * c.y, sn * c.x + cs * c.y];
          if (!Geo.pointInPolygon(q, S.ringU)) respawn(S, p);
        }
      }
      if (S.phase === 'settle') {
        S.settle.t += H;
        if (S.settle.t > 0.4 && (S.settle.t >= SETTLE_MAX || kineticEnergy(S) < 0.003)) freeze(sess);
      }
    }
  }

  function kineticEnergy(S) { // specific kinetic energy: sum(m v^2 + m (w r)^2) / sum(m), halved
    let e = 0, m = 0;
    for (const p of S.parts) {
      if (!p.body) continue;
      const v = p.body.getLinearVelocity(), w = p.body.getAngularVelocity(), mass = p.body.getMass();
      e += mass * (v.x * v.x + v.y * v.y + w * w * p.info.rp * p.info.rp * 0.5);
      m += mass;
    }
    return m ? e / m / 2 : 0;
  }

  function bodyWorldCentre(S, p) { return p.body.getWorldPoint(S.planck.Vec2(p.info.cen[0], p.info.cen[1])); }

  function findSpawn(S, p) {
    const th = S.sheetBody.getAngle(), c = Math.cos(th), s = Math.sin(th);
    const rp = p.info.rp;
    const bb = Geo.bboxOf([S.ringU]);
    const ext = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY);
    const g = Math.max(ext / 50, rp * 0.5);
    const cand = [];
    for (let x = bb.minX + g / 2; x < bb.maxX; x += g) for (let y = bb.minY + g / 2; y < bb.maxY; y += g) cand.push({ q: [x, y], wy: s * x + c * y, wx: c * x - s * y });
    cand.sort((a, b) => a.wy - b.wy);
    const others = [];
    for (const o of S.parts) if (o !== p && o.body) { const w = bodyWorldCentre(S, o); others.push([w.x, w.y, o.info.rp]); }
    for (const f of [0.9, 0.6, 0.3, 0]) {
      const rho = rp * f;
      let tested = 0;
      for (const k of cand) {
        if (!Geo.pointInPolygon(k.q, S.ringU)) continue;
        let blocked = false;
        for (const o of S.obsU) if (Geo.pointInPolygon(k.q, o)) { blocked = true; break; }
        if (blocked) continue;
        if (rho > 0) {
          const r2 = rho * rho;
          for (const ring of S.allRingsU) {
            for (let i = 0, n = ring.length, j = n - 1; i < n; j = i++) if (Geo.segDist2(k.q, ring[j], ring[i]) < r2) { blocked = true; break; }
            if (blocked) break;
          }
          if (blocked) continue;
        }
        for (const o of others) { const d = Math.hypot(o[0] - k.wx, o[1] - k.wy); if (d < (rp + o[2]) * 0.85) { blocked = true; break; } }
        if (blocked) { if (++tested > 400) break; continue; }
        return { x: k.wx, y: k.wy };
      }
    }
    return null;
  }

  function createBody(S, p, pos) {
    const { planck } = S, Vec2 = planck.Vec2;
    const ang = Math.random() * Math.PI * 2;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const cx = p.info.cen[0], cy = p.info.cen[1];
    const body = S.world.createBody({
      type: 'dynamic', bullet: p.info.bullet, angle: ang,
      position: Vec2(pos.x - (ca * cx - sa * cy), pos.y - (sa * cx + ca * cy)),
      linearDamping: 0.05, angularDamping: 0.15,
      angularVelocity: (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 2),
    });
    let n = 0;
    for (const poly of p.info.polys) {
      try { body.createFixture({ shape: planck.Polygon(poly.map((q) => Vec2(q[0] * K, q[1] * K))), density: 1, friction: 0.45, restitution: 0.12 }); n++; } catch (e) { /* too small or degenerate */ }
    }
    if (!n) { S.world.destroyBody(body); return null; }
    body.setUserData(p);
    return body;
  }

  function spawnNext(S) {
    const p = S.again.length ? S.again[0] : S.queue[0];
    if (!p) { S.spawnTimer = 0.5; return; }
    const pos = findSpawn(S, p);
    if (!pos) { S.retryAt = S.t + 0.3; return; } // no free place at the top: wait
    const body = createBody(S, p, pos);
    if (S.again.length) S.again.shift(); else S.queue.shift();
    if (!body) { p.gaveUp = true; return; }
    p.body = body; p.tries++; S.dropped = Math.max(S.dropped, S.parts.filter((x) => x.tries > 0).length);
    S.spawnTimer = SPAWN_GAP;
  }

  function respawn(S, p) {
    if (p.body) { S.world.destroyBody(p.body); p.body = null; }
    if (p.tries >= MAX_TRIES) { p.gaveUp = true; return; }
    S.again.push(p);
  }

  // part outline in sheet coordinates (mm) and the angle (deg) from the body transform
  function bodyInSheet(S, p) {
    const pos = p.body.getPosition(), a = p.body.getAngle(), th = S.sheetBody.getAngle();
    const c = Math.cos(-th), s = Math.sin(-th);
    const lx = c * pos.x - s * pos.y, ly = s * pos.x + c * pos.y;
    const x = lx / K + S.C[0], y = ly / K + S.C[1];
    let deg = ((a - th) * 180 / Math.PI) % 360; if (deg < 0) deg += 360;
    if (deg >= 359.9999999) deg = 0;
    return { x, y, angle: deg };
  }
  function ringOf(outer, tr) {
    const r = tr.angle * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    return outer.map((q) => [q[0] * c - q[1] * s + tr.x, q[0] * s + q[1] * c + tr.y]);
  }
  function isInside(S, p) { // quick test with the actual outline
    const tr = bodyInSheet(S, p);
    const ring = ringOf(p.info.outer, tr);
    for (const v of ring) {
      if (!Geo.pointInPolygon(v, S.testOuter)) return false;
      for (const o of S.testObs) if (Geo.pointInPolygon(v, o)) return false;
    }
    return true;
  }

  function freeze(sess) {
    const S = sess.sim;
    S.phase = 'frozen'; S.w = 0; S.sheetBody.setAngularVelocity(0);
    for (const p of S.parts) if (p.body) { p.body.setLinearVelocity(S.planck.Vec2(0, 0)); p.body.setAngularVelocity(0); }
    const outside = S.parts.filter((p) => p.body && !isInside(S, p));
    S.hasOutside = outside.length > 0;
    if (S.settle.mode === 'done') { finish(sess); return; }
    if (outside.length) {
      for (const p of outside) respawn(S, p);
      const nOut = outside.length;
      S.msg = () => T('tb.msg.outside', { n: nOut });
      S.phase = 'run'; S.userPaused = false; S.spawnTimer = 0.2; S.hasOutside = false;
      sess.dom.btnPause.textContent = T('tb.pause');
    } else {
      S.msg = () => T('tb.msg.frozen');
      sess.dom.btnPause.textContent = T('tb.resume');
    }
    updateHud(sess);
  }

  // ---------- result ----------
  function finish(sess) {
    const S = sess.sim, job = sess.job;
    const cand = [];
    for (const p of S.parts) {
      if (!p.body) continue;
      if (!isInside(S, p)) continue;
      const tr = bodyInSheet(S, p);
      cand.push({ id: p.id, t: p.t, tr, ring: ringOf(p.info.outer, tr), area: p.area });
    }
    const bad = validate(cand, S.sheetDef, S.cfg);
    const good = cand.filter((c) => !bad.has(c.id));
    const placedIds = new Set(good.map((c) => c.id));
    const unplaced = job.instances.filter((i) => !placedIds.has(i.id));
    const placements = good.map((c) => ({ id: c.id, t: c.t, angle: Math.round(c.tr.angle * 1e4) / 1e4, flip: false, r: 0, x: Math.round(c.tr.x * 1e3) / 1e3, y: Math.round(c.tr.y * 1e3) / 1e3, xi: Math.round(c.tr.x * 1000), yi: Math.round(c.tr.y * 1000) }));
    const bb = Geo.bboxOf(good.length ? good.map((c) => c.ring) : [[[0, 0]]]);
    const bbMM = { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
    const bbU = { minX: Math.round(bb.minX * 1000), minY: Math.round(bb.minY * 1000), maxX: Math.round(bb.maxX * 1000), maxY: Math.round(bb.maxY * 1000) };
    const layout = {
      sheets: placements.length ? [{ si: S.si, bb: bbU, bbMM, placements }] : [],
      unplaced: unplaced.map((i) => i.id),
      unplacedItems: unplaced.map((i) => ({ id: i.id, t: i.t, r: 0 })),
      fitness: unplaced.length * 1e15 + (S.sheetDef.area || 0) * 1e6,
      tumble: true,
    };
    const msg = T('tb.result', { a: placements.length, b: job.instances.length });
    layout.tumbleStatus = msg;
    if (bad.size) layout.tumbleDropped = Array.from(bad);
    teardown(sess);
    if (sess.opts.onDone) sess.opts.onDone(layout, msg);
  }

  // ---------- drawing ----------
  function makeHatch() {
    const c = document.createElement('canvas'); c.width = c.height = 8;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(220,38,38,.12)'; g.fillRect(0, 0, 8, 8);
    g.strokeStyle = '#dc2626'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, 8); g.lineTo(8, 0); g.moveTo(-2, 2); g.lineTo(2, -2); g.moveTo(6, 10); g.lineTo(10, 6); g.stroke();
    return c;
  }
  function ringPath(g, ring, C) { ring.forEach((p, i) => (i ? g.lineTo((p[0] - C[0]) * K, (p[1] - C[1]) * K) : g.moveTo((p[0] - C[0]) * K, (p[1] - C[1]) * K))); g.closePath(); }

  function draw(sess) {
    const S = sess.sim; if (!S) return;
    const g = S.ctx, dpr = S.dpr, W = S.cw, Hh = S.ch;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, Hh);
    const R = S.wheelR * 1.12;
    const sc = Math.min(W, Hh) / (2 * R + 0.6) * 0.98;
    g.translate(W / 2, Hh / 2 + 8); g.scale(sc, sc);
    const lw = 1 / sc;
    const th = S.sheetBody.getAngle();
    // fortune wheel rim
    g.save();
    g.rotate(S.rim * 0.0 + th);
    const rr = S.wheelR * 1.06, nseg = 36;
    for (let i = 0; i < nseg; i++) {
      g.beginPath(); g.arc(0, 0, rr + 0.07, i * 2 * Math.PI / nseg, (i + 1) * 2 * Math.PI / nseg); g.arc(0, 0, rr, (i + 1) * 2 * Math.PI / nseg, i * 2 * Math.PI / nseg, true); g.closePath();
      g.fillStyle = i % 2 ? '#f4b942' : '#e4572e'; g.fill();
    }
    g.restore();
    // the sheet
    g.save();
    g.rotate(th);
    g.beginPath();
    for (const r of S.sheetDef.rings) ringPath(g, r, S.C);
    g.fillStyle = '#e6e8ee'; g.fill('evenodd');
    g.lineWidth = 2 * lw; g.strokeStyle = '#6b7280'; g.stroke();
    // keepouts
    const pat = g.createPattern(S.hatch, 'repeat');
    if (pat && (S.sheetDef.keepouts || []).length) {
      g.save(); g.scale(1, 1);
      g.beginPath(); for (const k of S.sheetDef.keepouts) ringPath(g, k, S.C);
      g.fillStyle = pat; g.fill(); g.lineWidth = 1.5 * lw; g.strokeStyle = '#dc2626'; g.stroke(); g.restore();
    }
    g.restore();
    // the parts
    g.lineJoin = 'round';
    for (const p of S.parts) {
      if (!p.body) continue;
      const pos = p.body.getPosition(), a = p.body.getAngle();
      g.save();
      g.translate(pos.x, pos.y); g.rotate(a); g.scale(K, K);
      g.globalAlpha = 0.92;
      g.fillStyle = p.info.it.color || '#4f8bd6';
      g.fill(p.info.path, 'evenodd');
      g.globalAlpha = 1; g.lineWidth = 1.2 * lw / K; g.strokeStyle = 'rgba(20,24,40,.65)'; g.stroke(p.info.path);
      g.restore();
    }
    // hub
    g.save();
    g.rotate(th);
    g.beginPath(); g.arc(0, 0, 0.22, 0, 2 * Math.PI); g.fillStyle = '#2d3354'; g.fill(); g.lineWidth = 2 * lw; g.strokeStyle = '#ffd166'; g.stroke();
    for (let i = 0; i < 6; i++) { g.beginPath(); g.moveTo(0, 0); g.lineTo(0.2 * Math.cos(i * Math.PI / 3), 0.2 * Math.sin(i * Math.PI / 3)); g.strokeStyle = '#ffd166'; g.lineWidth = 1.5 * lw; g.stroke(); }
    g.restore();
    // pointer at the top (where parts drop in)
    g.beginPath(); g.moveTo(0, -S.wheelR * 1.06 - 0.02); g.lineTo(-0.16, -S.wheelR * 1.06 - 0.3); g.lineTo(0.16, -S.wheelR * 1.06 - 0.3); g.closePath();
    g.fillStyle = '#ffd166'; g.fill(); g.lineWidth = 1.5 * lw; g.strokeStyle = '#7c5a00'; g.stroke();
  }

  function updateHud(sess) {
    const S = sess.sim; if (!S) return;
    const n = S.parts.length;
    let live = 0, inside = 0, gaveUp = 0;
    for (const p of S.parts) {
      if (p.gaveUp) gaveUp++;
      if (!p.body) continue;
      live++;
      const c = bodyWorldCentre(S, p), th = S.sheetBody.getAngle();
      const cs = Math.cos(-th), sn = Math.sin(-th);
      if (Geo.pointInPolygon([cs * c.x - sn * c.y, sn * c.x + cs * c.y], S.ringU)) inside++;
    }
    const dropped = S.parts.filter((p) => p.tries > 0).length;
    const phase = S.phase === 'frozen' ? T('tb.ph.frozen') : S.phase === 'settle' ? T('tb.ph.settling') : S.autoSpin || S.w ? T('tb.ph.spinning') : T('tb.ph.hand');
    const outsideN = live - inside;
    sess.dom.hud.innerHTML = `${T('tb.hud.dropped')} <b>${dropped}/${n}</b> · ${T('tb.hud.inside')} <b>${inside}</b>${outsideN ? ` · ${T('tb.hud.outside', { n: outsideN })}` : ''}${gaveUp ? ` · ${T('tb.hud.gaveUp', { n: gaveUp })}` : ''} · ${phase}${S.msg ? ' · ' + S.msg() : ''}`;
    const done = sess.dom.btnDone;
    const early = !!(dropped < n - gaveUp || outsideN || S.again.length);
    done.textContent = early ? T('tb.doneAnyway') : T('tb.done');
    done.classList.toggle('tb-primary', !early);
    if (S.phase === 'run' && sess.dom.btnPause.textContent !== T('tb.pause')) sess.dom.btnPause.textContent = T('tb.pause');
  }

  root.Tumble = { open, _sim: () => (current && current.sim) || null, _internal: { convexPolys, validate, offsetRing, K } };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Tumble;
})(typeof self !== 'undefined' ? self : globalThis);
