/* The manual: search, the marked chapter, pausing an animation, and the list of every button and setting. That list is read from the
 * page of the app (index.html) and its texts, so it needs no upkeep. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id), main = document.querySelector('main'), T = (k) => I18n.t(k);

  // ---------- every button and setting ----------
  const GROUPS = [['Top bar', '.topbar .steps-nav, #btnSettings'], ['Settings menu', '#settingsMenu'], ['Parts screen: files', '.files-pane'], ['Parts screen: sheets', '#partSheets'], ['Parts screen: list', '.table-tools, .screen-foot'],
    ['Nesting screen: view', '.center'], ['Nesting screen: start and progress', '#panelNest .run-top, #panelNest .run-box'], ['Nesting screen: clearances', '#step3'], ['Nesting screen: advanced', '#step4'], ['Export screen', '#panelExport']];
  const LONG = { btnDXF: 'export.dxf.title', btnSVG: 'export.svg.title', sparrow: 'steps.opt.sparrow.title', fillHoles: 'steps.opt.fillHoles.title', seedDrawn: 'steps.opt.seedDrawn.title', patterns: 'steps.opt.patterns.title', sets: 'steps.opt.sets.title', skelThin: 'steps.opt.thin.title' };
  function nameOf(e) {
    const l = e.closest('label') || e, own = l.matches('[data-i18n]') ? l : l.querySelector('[data-i18n]');
    for (const s of [own && T(own.getAttribute('data-i18n')), e.getAttribute('data-i18n-aria') && T(e.getAttribute('data-i18n-aria')), e.getAttribute('data-i18n-placeholder') && T(e.getAttribute('data-i18n-placeholder')), e.getAttribute('aria-label'), e.textContent]) if (s && s.trim()) return s.trim();
    return '';
  }
  async function reference() {
    const doc = new DOMParser().parseFromString(await (await fetch('index.html')).text(), 'text/html'), out = document.createDocumentFragment(), seen = new Set();
    I18n.apply(doc);
    for (const [title, sel] of GROUPS) {
      const rows = [];
      for (const root of doc.querySelectorAll(sel)) for (const e of (root.matches('button') ? [root] : root.querySelectorAll('button, input, select, a.btn-link, summary'))) {
        if (e.closest('.dbg, .examples select') || e.type === 'hidden' || (e.hidden && e.type === 'file') || e.matches('[data-lang], .unit-toggle *, .mode-toggle button, .gm-x, #smClose, .pc-fold')) continue;
        const f = Hints.find(e), name = nameOf(e), text = LONG[e.id] ? T(LONG[e.id]) : f && f.text, key = title + name;
        if (name && text && name !== text && !seen.has(key)) { seen.add(key); rows.push([name, text]); }
      }
      if (!rows.length) continue;
      const h = document.createElement('h3'), w = document.createElement('div'), t = document.createElement('table');
      h.textContent = title; w.className = 'tw'; w.appendChild(t);
      for (const [a, b] of rows) { const r = t.insertRow(); r.insertCell().textContent = a; r.insertCell().textContent = b; }
      out.append(h, w);
    }
    $('ref').replaceChildren(out);
  }
  reference().catch((e) => { console.error(e); });

  // ---------- search ----------
  const sections = [...main.querySelectorAll('section')], links = new Map([...document.querySelectorAll('nav a')].map((a) => [a.getAttribute('href').slice(1), a]));
  $('find').addEventListener('input', () => {
    const words = $('find').value.toLowerCase().split(/\s+/).filter(Boolean); let n = 0;
    for (const s of sections) { const t = s.textContent.toLowerCase(), hit = words.every((w) => t.includes(w)); s.hidden = !hit; links.get(s.id).parentElement.hidden = !hit; if (hit) n++; }
    $('none').hidden = !!n;
  });

  // ---------- which chapter is on screen ----------
  const mark = () => { let cur = sections[0]; for (const s of sections) if (!s.hidden && s.getBoundingClientRect().top < 140) cur = s; if (innerHeight + scrollY > document.documentElement.scrollHeight - 4) cur = sections[sections.length - 1]; for (const [id, a] of links) a.classList.toggle('on', id === cur.id); };
  addEventListener('scroll', mark, { passive: true }); mark();

  // ---------- animations: a click pauses (the still picture), another one plays; on paper the still picture ----------
  const still = (img, on) => { const s = img.previousElementSibling; if (s) s.media = on ? 'all' : '(prefers-reduced-motion: reduce)'; };
  for (const img of main.querySelectorAll('figure img')) img.addEventListener('click', () => still(img, img.previousElementSibling.media !== 'all'));
  addEventListener('beforeprint', () => { for (const i of main.querySelectorAll('figure img')) { i.loading = 'eager'; still(i, true); } });
  addEventListener('afterprint', () => { for (const i of main.querySelectorAll('figure img')) still(i, false); });
})();
