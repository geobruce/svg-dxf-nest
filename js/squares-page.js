/* The page of the square packing challenge. The app runs unseen in a frame; every attempt is a new nesting of n squares on one
 * sheet that is a little smaller than our best so far. */
'use strict';
(() => {
  const S = Squares, $ = (id) => document.getElementById(id), wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const f4 = (v) => v.toFixed(4), pct = (v, n) => '+' + ((v / S.RECORDS[n].side - 1) * 100).toFixed(2) + '%';
  let n = 17, best = null, run = 0; // run: number of the search that is going on, 0 = none
  let serial = 0;

  function draw(canvas, places, box) { // box: {x, y, size} in mm
    const g = canvas.getContext('2d'), W = canvas.width, z = (W - 4) / box.size;
    g.clearRect(0, 0, W, W); g.fillStyle = '#fffdf8'; g.fillRect(0, 0, W, W);
    g.lineWidth = 2; g.lineJoin = 'round'; g.strokeStyle = '#2b3133';
    for (const p of places) {
      g.beginPath(); S.corners(p).forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](2 + (x - box.x) * z, 2 + (y - box.y) * z)); g.closePath();
      g.fillStyle = S.tilt(p) > 0.05 ? '#dba06f' : '#aab0ad'; g.fill(); g.stroke();
    }
    g.strokeRect(1, 1, W - 2, W - 2);
  }
  function showBest() {
    draw($('best'), best.places, best.box);
    $('bestSide').textContent = f4(best.side); $('record').textContent = f4(S.RECORDS[n].side) + (S.RECORDS[n].proven ? ' (proven best)' : '');
    $('gap').textContent = pct(best.side, n);
  }
  function note(text, good) { const li = document.createElement('li'); li.textContent = text; if (good) li.className = 'good'; $('log').prepend(li); }
  function say(text) { $('state').textContent = text; }

  function pick(k) {
    stop(); n = k;
    for (const b of document.querySelectorAll('[data-n]')) b.setAttribute('aria-pressed', String(+b.dataset.n === n));
    const places = S.grid(n), m = S.measure(places); best = { places, side: m.side, box: m };
    $('log').replaceChildren(); $('title').textContent = `${n} squares`; showBest(); draw($('now'), [], { x: 0, y: 0, size: 1 });
    say(`Plain rows need a side of ${m.side}. Can it be smaller?`);
    history.replaceState(null, '', '?n=' + n);
  }

  async function load(me) { // a fresh app for every attempt
    const old = $('engine'), fr = document.createElement('iframe');
    fr.id = 'engine'; fr.title = 'The nesting app'; fr.tabIndex = -1; fr.setAttribute('aria-hidden', 'true'); fr.inert = true; fr.src = 'index.html';
    old.replaceWith(fr);
    for (let i = 0; i < 300; i++) { await wait(100); if (run !== me) return null; const w = fr.contentWindow; if (w && w.NestApp && fr.contentDocument.readyState === 'complete') return w; }
    throw new Error('the app did not load');
  }
  async function attempt(side, seconds, me) { // the places of all n squares, or null when they did not fit in time
    const w = await load(me); if (!w) return null;
    const A = w.NestApp, U = S.UNIT;
    await A.importText('square.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="${U}mm" height="${U}mm" viewBox="0 0 ${U} ${U}"><path d="M0 0H${U}V${U}H0Z"/></svg>`);
    for (let i = 0; i < 50 && !A.items().length; i++) {
      await wait(100); if (run !== me) return null;
      const use = w.document.querySelector('.io-use'); if (use && use.offsetWidth) use.click();
    }
    const it = A.items()[0]; if (!it) throw new Error('the square was not imported');
    it.qty = n; it.isSheet = false;
    Object.assign(A.settings, { spacing: 0, margin: 0, freeRotation: true, rotations: 8, tolerance: 0.01, offcutMin: 0 });
    A.setSheets([{ w: side * U, h: side * U, qty: 1 }]); A.renderLists(); await wait(100); if (run !== me) return null;
    A.start();
    const t0 = performance.now(), box = { x: 0, y: 0, size: side * U }; let shown = null;
    while (performance.now() - t0 < seconds * 1000) {
      await wait(120); if (run !== me) return null;
      const L = A.best && A.best.layout; if (!L || L.start) continue;
      const places = L.sheets.flatMap((s) => s.placements).map((p) => ({ x: p.x, y: p.y, angle: p.angle || 0 }));
      if (L !== shown) { shown = L; draw($('now'), places, box); }
      say(`Trying ${f4(side)}: ${places.length} of ${n} fit (${Math.ceil(seconds - (performance.now() - t0) / 1000)} s left)`);
      if (places.length === n) { A.pause(); return places; }
    }
    A.pause(); return null;
  }

  async function search() {
    const me = run = ++serial, seconds = n <= 10 ? 15 : 40; let share = S.START, t;
    $('go').textContent = 'Stop';
    try {
      while (run === me && (t = S.target(n, best.side, share)) !== null) {
        $('nowSide').textContent = f4(t); draw($('now'), [], { x: 0, y: 0, size: 1 }); say(`Trying ${f4(t)}…`);
        const places = await attempt(t, seconds, me); if (run !== me) return;
        const m = places && S.measure(places), found = !!m && m.side < best.side - 1e-6;
        if (found) { best = { places, side: m.side, box: m }; showBest(); }
        note(found ? `${f4(m.side)}: all ${n} fit (${pct(m.side, n)})` : `${f4(t)}: not found in ${seconds} s`, found);
        share = S.after(share, found);
      }
      if (run === me) say(t === null && best.side - S.RECORDS[n].side < 0.0004 ? `Practically the record: only ${f4(best.side - S.RECORDS[n].side)} above it.` : `Done: ${f4(best.side)}, ${pct(best.side, n)} from the record. The search uses chance: another go may do better.`);
    } catch (e) { if (run === me) say('Something went wrong: ' + e.message); }
    if (run === me) stop(true);
  }
  function stop(quiet) {
    if (!run) return;
    run = 0; $('go').textContent = 'Search'; if (!quiet) say('Stopped.');
    const fr = $('engine'), none = document.createElement('iframe'); none.id = 'engine'; none.hidden = true; fr.replaceWith(none); // ends its threads
  }
  function save() {
    const q = best.places.map((p) => `<path d="M${S.corners(p).map(([x, y]) => (x - best.box.x).toFixed(3) + ' ' + (y - best.box.y).toFixed(3)).join('L')}Z" fill="${S.tilt(p) > 0.05 ? '#dba06f' : '#aab0ad'}"/>`).join('');
    const z = best.box.size.toFixed(3), a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="${z}mm" height="${z}mm" viewBox="0 0 ${z} ${z}"><g stroke="#2b3133" stroke-width="1"><path d="M0 0H${z}V${z}H0Z" fill="#fffdf8"/>${q}</g></svg>`], { type: 'image/svg+xml' }));
    a.download = `${n}-squares-${f4(best.side)}.svg`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  for (const k of Object.keys(S.RECORDS)) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.n = k; b.textContent = k; b.addEventListener('click', () => pick(+k));
    $(S.RECORDS[k].hard ? 'hard' : 'easy').append(b);
  }
  $('go').addEventListener('click', () => (run ? stop() : search())); $('save').addEventListener('click', save);
  const asked = +new URLSearchParams(location.search).get('n'); pick(S.RECORDS[asked] ? asked : 17);
})();
