/* Quick start tour: takes a new user by the hand through a first nest, on their own parts or an example.
 * Each step points at the real control (it flashes) and waits until the user has used it:
 * add parts -> check the sheet -> Next -> Start nesting -> Compare and export -> Export DXF / SVG.
 * Shown once on the first visit (remembered in localStorage); the ? button in the top bar starts it again.
 * Before it starts, a click outside the welcome popup closes it; once started it follows the user until they
 * finish or exit it (× / Exit tour / Escape).
 * Texts: tour.* in js/i18n/*.js. */
(function () {
  'use strict';
  const T = (k, v) => (window.I18n ? I18n.t(k, v) : k);
  const SEEN = 'svgdxfnest.tourSeen';
  const $ = (id) => document.getElementById(id);
  const visible = (el) => !!el && !el.hidden && el.getClientRects().length > 0;
  const app = () => window.NestApp || {};
  const screen = () => document.body.dataset.screen;
  const partCount = () => (app().items ? app().items().filter((x) => !x.isSheet).length : 0);

  /* target: the control to use (first visible of the list); done(): the step is complete, go on.
   * Steps with next are information only and get a button; clicked: a click on a target completes the step. */
  const STEPS = [
    { key: 'welcome', next: 'tour.start', example: true },
    { key: 'add', target: ['#btnOpen2', '#btnOpen'], done: () => partCount() > 0, example: true },
    { key: 'sheets', target: ['#partSheets'], next: 'tour.next' },
    { key: 'next', target: ['#btnToNest'], done: () => screen() !== 'parts' },
    { key: 'start', target: ['#btnStart2'], done: () => !!(app().run || app().best) },
    { key: 'watch', target: ['#btnToExport', '#btnStop2', '#btnStart2'], done: () => screen() === 'export' },
    { key: 'export', target: ['#btnDXF', '#btnSVG'], area: '.exp-btns', clicked: true },
    { key: 'finish', next: 'tour.done' },
  ];
  const COUNTED = STEPS.length - 2; // the welcome and the finish are not numbered

  const back = document.createElement('div');
  back.id = 'tourBack';
  back.className = 'tour-back';
  back.hidden = true;
  back.innerHTML =
    '<div class="tour-spot" hidden></div>' +
    '<div class="tour" role="dialog" aria-labelledby="tourTitle" aria-describedby="tourBody">' +
      '<button type="button" class="tour-x" data-i18n-aria="tour.close" data-i18n-title="tour.close" aria-label="Close">×</button>' +
      '<div class="tour-count" id="tourCount"></div>' +
      '<h2 id="tourTitle"></h2>' +
      '<p id="tourBody"></p>' +
      '<div class="tour-foot">' +
        '<button type="button" class="link tour-ex" id="tourEx" data-i18n="tour.example">Open an example instead</button>' +
        '<span class="tour-wait" id="tourWait" data-i18n="tour.waiting">Your turn: click the flashing button</span>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="link tour-exit" id="tourExit" data-i18n="tour.exit">Exit tour</button>' +
        '<button type="button" class="primary" id="tourNext"></button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(back);
  const box = back.querySelector('.tour'), spot = back.querySelector('.tour-spot');
  if (window.I18n) I18n.apply(back);

  let idx = 0, clickedTarget = false, timer = 0;

  function targets(step) {
    const all = [];
    for (const sel of step.target || []) { const el = document.querySelector(sel); if (visible(el) && el.getBoundingClientRect().width) all.push(el); }
    return all;
  }
  // what the spotlight frames: the step's area, or its first visible target
  function frame(step) {
    if (step.area) { const a = document.querySelector(step.area); if (visible(a)) return a; }
    return targets(step)[0] || null;
  }

  function place() {
    if (back.hidden) return;
    const step = STEPS[idx], el = frame(step);
    const de = document.documentElement, vw = de.clientWidth || window.innerWidth, vh = de.clientHeight || window.innerHeight, gap = 12, pad = 6;
    const bw = box.offsetWidth, bh = box.offsetHeight;
    let x = (vw - bw) / 2, y = (vh - bh) / 2;
    if (el) {
      const r = el.getBoundingClientRect();
      Object.assign(spot.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px' });
      spot.hidden = false;
      spot.classList.toggle('flash', !step.next);
      back.classList.remove('dim');
      // beside the target where there is room: below, above, left, right; else centred
      const cx = r.left + r.width / 2 - bw / 2, cy = r.top + r.height / 2 - bh / 2;
      if (r.bottom + pad + gap + bh <= vh) { x = cx; y = r.bottom + pad + gap; }
      else if (r.top - pad - gap - bh >= 0) { x = cx; y = r.top - pad - gap - bh; }
      else if (r.left - pad - gap - bw >= 0) { x = r.left - pad - gap - bw; y = cy; }
      else if (r.right + pad + gap + bw <= vw) { x = r.right + pad + gap; y = cy; }
    } else {
      spot.hidden = true;
      back.classList.add('dim');
    }
    box.style.left = Math.max(8, Math.min(vw - bw - 8, x)) + 'px';
    box.style.top = Math.max(8, Math.min(vh - bh - 8, y)) + 'px';
  }

  function render() {
    const s = STEPS[idx];
    $('tourCount').textContent = idx === 0 ? T('tour.welcome.kicker') : idx > COUNTED ? T('tour.finish.kicker') : T('tour.count', { i: idx, n: COUNTED });
    $('tourTitle').textContent = T('tour.' + s.key + '.title');
    $('tourBody').innerHTML = T('tour.' + s.key + '.body'); // our own trusted strings (<b>)
    $('tourNext').hidden = !s.next;
    if (s.next) $('tourNext').textContent = T(s.next);
    $('tourWait').hidden = !!s.next;
    $('tourEx').hidden = !s.example;
    $('tourExit').hidden = idx === 0 || idx === STEPS.length - 1;
    place();
    requestAnimationFrame(place);
  }

  function go(i) {
    idx = Math.max(0, Math.min(STEPS.length - 1, i));
    clickedTarget = false;
    render();
    if (STEPS[idx].next) $('tourNext').focus();
    tick();
  }

  // four times a second: go on once the user did what the step asks, and follow the target around
  function tick() {
    if (back.hidden) return;
    const s = STEPS[idx];
    if ((s.done && s.done()) || (s.clicked && clickedTarget)) { go(idx + 1); return; }
    place();
  }

  function open() {
    back.hidden = false;
    go(0); // with parts already in the list, the steps that are done are skipped once the user starts
    clearInterval(timer);
    timer = setInterval(tick, 250);
  }

  function close() {
    if (back.hidden) return;
    back.hidden = true;
    clearInterval(timer);
    try { localStorage.setItem(SEEN, '1'); } catch (e) { /* private mode: shown again next time */ }
  }

  const inside = (el, list) => list.some((t) => t && t.contains(el));

  /* Before the tour starts (the welcome popup) a click anywhere outside the popup closes it, and does nothing else.
   * Once started, the tour stays with the user until they finish it or exit it (× / Exit tour / Escape):
   * the page stays fully usable underneath, and a click on the flashing control completes its step. */
  document.addEventListener('click', (e) => {
    if (back.hidden || !e.isTrusted) return; // the app's own clicks (file chooser, download link) are not the user's
    const t = e.target;
    if (box.contains(t)) return;
    if (idx === 0) {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    const s = STEPS[idx];
    if (s.clicked && inside(t, targets(s))) clickedTarget = true;
    setTimeout(tick, 0);
  }, true);
  $('tourExit').addEventListener('click', close);
  back.querySelector('.tour-x').addEventListener('click', close);
  $('tourNext').addEventListener('click', () => (idx === STEPS.length - 1 ? close() : go(idx + 1)));
  $('tourEx').addEventListener('click', () => {
    if (idx === 0) go(1);
    if (app().loadExample) app().loadExample('meccano').then(() => tick());
  });
  window.addEventListener('keydown', (e) => { if (!back.hidden && e.key === 'Escape') close(); }, true);
  window.addEventListener('resize', place);
  if (window.I18n) I18n.onChange(() => { I18n.apply(back); if (!back.hidden) render(); });

  const help = $('btnTour');
  if (help) help.addEventListener('click', open);

  window.Tour = { open, close, get isOpen() { return !back.hidden; }, get step() { return STEPS[idx].key; } };

  // first visit: show it, unless a debug package is being reopened
  let seen = false;
  try { seen = localStorage.getItem(SEEN) === '1'; } catch (e) { /* no storage: show it */ }
  const pkg = typeof location !== 'undefined' && location.search && new URLSearchParams(location.search).get('package');
  if (!seen && !pkg && new URLSearchParams(location.search).get('example')!=='staircase') open();
})();
