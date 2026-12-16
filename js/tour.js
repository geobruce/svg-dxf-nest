/* Quick start tour: a small popup that walks through the four steps (parts, sheets, nest, export),
 * pointing at the part of the screen each step is about, or opens an example instead.
 * Shown once on the first visit (remembered in localStorage); the ? button in the top bar opens it again.
 * Clicking anywhere outside the popup, or Escape, closes it. Texts: tour.* in js/i18n/*.js. */
(function () {
  'use strict';
  const T = (k, v) => (window.I18n ? I18n.t(k, v) : k);
  const SEEN = 'svgdxfnest.tourSeen';
  const $ = (id) => document.getElementById(id);

  // target: what the step points at (the first selector that is on screen), or none
  const STEPS = [
    { key: 'welcome' },
    { key: 'add', target: ['#btnOpen2', '#btnOpen'] },
    { key: 'check', target: ['.table-pane', '#rail'] },
    { key: 'sheets', target: ['#btnToNest', '#sn2'] },
    { key: 'nest', target: ['#sn3'] },
    { key: 'export', target: ['#sn4'] },
  ];

  const back = document.createElement('div');
  back.id = 'tourBack';
  back.className = 'tour-back';
  back.hidden = true;
  back.innerHTML =
    '<div class="tour-spot" hidden></div>' +
    '<div class="tour" role="dialog" aria-modal="true" aria-labelledby="tourTitle" aria-describedby="tourBody">' +
      '<button type="button" class="tour-x" data-i18n-aria="tour.close" data-i18n-title="tour.close" aria-label="Close">×</button>' +
      '<div class="tour-count" id="tourCount"></div>' +
      '<h2 id="tourTitle"></h2>' +
      '<p id="tourBody"></p>' +
      '<div class="tour-dots" id="tourDots" aria-hidden="true"></div>' +
      '<div class="tour-foot">' +
        '<button type="button" class="link tour-ex" id="tourEx" data-i18n="tour.example">Open an example instead</button>' +
        '<span class="spacer"></span>' +
        '<button type="button" class="ghost tour-back-btn" id="tourPrev" data-i18n="tour.back">Back</button>' +
        '<button type="button" class="primary" id="tourNext"></button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(back);
  const box = back.querySelector('.tour'), spot = back.querySelector('.tour-spot');
  if (window.I18n) I18n.apply(back);

  let idx = 0, lastFocus = null;

  function targetOf(step) {
    for (const sel of step.target || []) {
      const el = document.querySelector(sel);
      if (el && el.getClientRects().length) { const r = el.getBoundingClientRect(); if (r.width && r.height) return el; }
    }
    return null;
  }

  function place() {
    if (back.hidden) return;
    const el = targetOf(STEPS[idx]);
    const de = document.documentElement, vw = de.clientWidth || window.innerWidth, vh = de.clientHeight || window.innerHeight, gap = 12, pad = 6;
    const bw = box.offsetWidth, bh = box.offsetHeight;
    let x = (vw - bw) / 2, y = (vh - bh) / 2;
    if (el) {
      const r = el.getBoundingClientRect();
      Object.assign(spot.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px' });
      spot.hidden = false;
      back.classList.remove('dim');
      // beside the target where there is room: below, above, right, left; else centred
      const cx = r.left + r.width / 2 - bw / 2, cy = r.top + r.height / 2 - bh / 2;
      if (r.bottom + pad + gap + bh <= vh) { x = cx; y = r.bottom + pad + gap; }
      else if (r.top - pad - gap - bh >= 0) { x = cx; y = r.top - pad - gap - bh; }
      else if (r.right + pad + gap + bw <= vw) { x = r.right + pad + gap; y = cy; }
      else if (r.left - pad - gap - bw >= 0) { x = r.left - pad - gap - bw; y = cy; }
    } else {
      spot.hidden = true;
      back.classList.add('dim');
    }
    box.style.left = Math.max(8, Math.min(vw - bw - 8, x)) + 'px';
    box.style.top = Math.max(8, Math.min(vh - bh - 8, y)) + 'px';
  }

  function render() {
    const s = STEPS[idx], last = idx === STEPS.length - 1, first = idx === 0;
    $('tourCount').textContent = first ? T('tour.welcome.kicker') : T('tour.count', { i: idx, n: STEPS.length - 1 });
    $('tourTitle').textContent = T('tour.' + s.key + '.title');
    $('tourBody').innerHTML = T('tour.' + s.key + '.body'); // our own trusted strings (<b>)
    $('tourNext').textContent = first ? T('tour.start') : last ? T('tour.done') : T('tour.next');
    $('tourPrev').hidden = first;
    const dots = $('tourDots');
    dots.innerHTML = '';
    for (let i = 1; i < STEPS.length; i++) {
      const d = document.createElement('span');
      if (i === idx) d.className = 'on';
      dots.appendChild(d);
    }
    dots.hidden = first;
    place();
    requestAnimationFrame(place);
  }

  function go(i) { idx = Math.max(0, Math.min(STEPS.length - 1, i)); render(); }

  function open(at) {
    lastFocus = document.activeElement;
    back.hidden = false;
    go(at || 0);
    $('tourNext').focus();
  }

  function close() {
    if (back.hidden) return;
    back.hidden = true;
    try { localStorage.setItem(SEEN, '1'); } catch (e) { /* private mode: shown again next time */ }
    if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus();
  }

  // any click outside the popup closes the tour (also on the highlighted spot)
  back.addEventListener('click', (e) => { if (!box.contains(e.target)) close(); });
  back.querySelector('.tour-x').addEventListener('click', close);
  $('tourNext').addEventListener('click', () => (idx === STEPS.length - 1 ? close() : go(idx + 1)));
  $('tourPrev').addEventListener('click', () => go(idx - 1));
  $('tourEx').addEventListener('click', () => {
    close();
    if (window.NestApp && NestApp.loadExample) NestApp.loadExample('meccano');
  });
  window.addEventListener('keydown', (e) => {
    if (back.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowRight' && idx < STEPS.length - 1) go(idx + 1);
    else if (e.key === 'ArrowLeft' && idx > 0) go(idx - 1);
    else if (e.key === 'Tab') { // keep the focus inside the popup
      const f = [...box.querySelectorAll('button:not([hidden])')];
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  }, true);
  window.addEventListener('resize', place);
  if (window.I18n) I18n.onChange(() => { I18n.apply(back); if (!back.hidden) render(); });

  const help = $('btnTour');
  if (help) help.addEventListener('click', () => open(0));

  window.Tour = { open, close, get isOpen() { return !back.hidden; } };

  // first visit: show it, unless a debug package is being reopened
  let seen = false;
  try { seen = localStorage.getItem(SEEN) === '1'; } catch (e) { /* no storage: show it */ }
  const pkg = typeof location !== 'undefined' && location.search && new URLSearchParams(location.search).get('package');
  if (!seen && !pkg) open(0);
})();
