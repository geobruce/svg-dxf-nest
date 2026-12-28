/* A short explanation when the mouse rests on a button or setting (or when it is reached with the Tab key).
 * The text is the title of the control (or of the label or group around it); the browser's own yellow title is kept away meanwhile.
 * TIPS gives a text to controls without a title, and a shorter one to those whose title is long (the manual shows the long one).
 * On a touch screen: hold a finger on the control. Texts: tip.* in js/i18n/hints.js. */
(function (root) {
  'use strict';
  // selector: key of the text
  const TIPS = {
    '#sn1': 'tip.sn1', '#sn2': 'tip.sn2', '#sn3': 'tip.sn3', '#sn4': 'tip.sn4', '#smClose': 'tip.close', '#btnSettings': 'tip.settings',
    '.lang-toggle': 'tip.lang', '#manageStock': 'tip.manageStock', '#sheetAuto': 'tip.sheetAuto', '#btnStockMenu': 'stock.open.title', '#btnInstall': 'tip.install', '#btnUpdate': 'tip.update', '#btnManual': 'tip.manual', '#btnTour': 'tip.tour',
    '#btnClear': 'tip.clear', '#psFold': 'tip.psFold', '#addSheet [name=w]': 'tip.sheetW', '#addSheet [name=h]': 'tip.sheetH', '#addSheet [name=q]': 'sheet.qty.title', '#addSheet button': 'tip.addSheet',
    '#stockPick': 'tip.stockPick', '#mySheets': 'tip.mySheets', '.shape-btn[data-shape=L]': 'tip.shapeL', '.shape-btn[data-shape=U]': 'tip.shapeU', '.shape-btn[data-shape=tri]': 'tip.shapeTri', '.shape-btn[data-shape=round]': 'tip.shapeRound', '.shape-btn[data-shape=photo]': 'tip.shapePhoto',
    '#matSave': 'tip.matSave', '#matDel': 'tip.matDel', '#matName': 'tip.matName', '#partFilter': 'table.filter.aria', '#btnToNest': 'tip.toNest',
    '#btnExampleMeccano, #btnExample2, #btnExampleChair2, #btnExamplePuzzle2': 'tip.example', '#railSheetsEdit, #railEdit': 'tip.railEdit', '#btnEmptyParts': 'tip.sn1', '#btnReadySheets': 'tip.sn2',
    '#btnStart2': 'tip.start', '#btnStop2': 'btn.pause.title', '#btnToExport': 'tip.toExport', '#pcTime': 'tip.pcTime', '#pcGen': 'tip.pcGen',
    '#btnRestartHere': 'tip.restartHere', '#btnRestartGo': 'tip.restartGo', '#btnRestartKeep': 'tip.restartKeep',
    '#cutterBox': 'tip.cutter', '#advSearch': 'tip.advSearch', '#placement': 'tip.placement', '#trueShape': 'tip.trueShape', '#partInPart': 'tip.partInPart', '#allRotations': 'tip.allRotations', '#workers': 'tip.workers',
    '#population': 'tip.population', '#mutation': 'tip.mutation', '#svgUnits': 'tip.svgUnits', '#merge': 'tip.merge', '#live': 'tip.live',
    '#progressive': 'tip.progressive', '#clipper2': 'tip.clipper2', '#shareNfp': 'tip.shareNfp', '#persistentRepair': 'tip.persistentRepair', '#globalRepair': 'tip.globalRepair', '#sheetFill': 'tip.sheetFill', '#geometrySeed': 'tip.geometrySeed',
    '#profTable th': 'tip.profSort', '#btnProfCopy': 'tip.profCopy', '#prevSection summary': 'tip.prev',
    '#sparrow': 'tip.sparrow', '#fillHoles': 'tip.fillHoles', '#seedDrawn': 'tip.seedDrawn', '#patterns': 'tip.patterns', '#sets': 'tip.sets', '#skelThin': 'tip.skelThin',
    '#parts input[type=checkbox]:not([title])': 'tip.select', '#bulkBar input[type=number]': 'tip.bulkQty', '#bulkBar button.ghost:not([title]), .dt-rm': 'tip.bulkRemove', '#bulkBar button.link': 'tip.bulkClear',
    '#matForm button.primary': 'tip.matOk', '#matCancel, .shp-cancel, .io-cancel': 'tip.cancel', '.shp-choice': 'tip.shapeKind', '[id=shp-in-qty]': 'sheet.qty.title', '[id^=shp-in-]': 'tip.shapeSize', '.shp-ok': 'tip.addSheet',
    '.pho-next': 'tip.phoNext', '.pho input[type=file]': 'tip.phoFile', '.run-tab': 'tip.run', '[data-fx=dia]': 'tip.fxDia', '[data-fx=inset]': 'tip.fxInset', '.se-done': 'tip.seDone',
    '.stk-add button': 'tip.stkAdd', '.stk-add input': 'tip.stkField', '.stk-foot button.ghost': 'tip.stkFile', '.io-use': 'tip.ioUse', '.io-jobname input': 'tip.ioName',
    '.gm-zoom': 'tip.gmZoom', '.gm-ptsin': 'tip.gmPoints', '.gm-gapin': 'ip.join.title', '.gm-x': 'tip.close', '#repText': 'tip.repText', '#repSave': 'tip.repSave', '#repSend': 'tip.repSend',
    '#sheets input.sh-w': 'tip.sheetW', '#sheets input.sh-h': 'tip.sheetH',
    '#stGen': 'tip.stGen', '#stWorkers': 'tip.stWorkers', '#stEval': 'tip.stEval', '#stPlaced': 'tip.stPlaced', '#stSheets': 'tip.stSheets', '#stBy': 'tip.stBy', '#stTime': 'tip.stTime',
  };
  const T = (k) => root.I18n.t(k);
  // the labels and cells around these controls carry the same text
  const AROUND = 'label, .stats > div, .sm-group .mode-toggle, .lang-toggle';
  const entries = Object.entries(TIPS);
  function own(e) {
    for (const [sel, key] of entries) if (e.matches(sel)) return T(key);
    return '';
  }
  // the text for an element, without looking at what is around it
  function textOf(e) {
    if (!e.matches) return '';
    let s = own(e);
    if (!s && e.matches(AROUND)) for (const c of e.querySelectorAll('[id]')) { s = own(c); if (s) break; }
    return s || (e.getAttribute('title') || '').trim();
  }
  function find(start) {
    for (let e = start; e && e !== document.body && e.nodeType === 1; e = e.parentElement) {
      const s = textOf(e);
      if (s) return { el: e, text: s };
      if (e.matches('dialog, [role=dialog], aside, section, main')) return null;
    }
    return null;
  }

  const api = { textOf, find, TIPS };
  root.Hints = api;
  if (!root.document || !document.body || document.documentElement.dataset.page === 'manual') return;

  const box = document.createElement('div');
  box.className = 'hint-pop'; box.id = 'hintPop'; box.setAttribute('role', 'tooltip'); box.hidden = true;
  document.body.appendChild(box);
  let cur = null, timer = 0, lastShown = 0, was = null;
  function hide() {
    clearTimeout(timer); timer = 0;
    if (cur && !box.hidden) lastShown = Date.now();
    if (was) { if (!was.el.getAttribute('title')) was.el.setAttribute('title', was.title); was = null; } // (unless the app wrote a new one)
    cur = null; box.hidden = true;
  }
  function show(f) {
    if (!f.el.isConnected) { hide(); return; }
    box.textContent = f.text; box.hidden = false;
    const r = f.el.getBoundingClientRect(), W = document.documentElement.clientWidth, H = window.innerHeight, w = box.offsetWidth, h = box.offsetHeight;
    let y = r.bottom + 8, up = false;
    if (y + h > H - 6 && r.top - h - 8 > 6) { y = r.top - h - 8; up = true; }
    const x = Math.max(6, Math.min(W - w - 6, r.left + Math.min(r.width, 240) / 2 - w / 2));
    box.style.left = x + 'px'; box.style.top = Math.max(6, Math.min(H - h - 6, y)) + 'px';
    box.style.setProperty('--at', Math.max(12, Math.min(w - 12, r.left + Math.min(r.width, 240) / 2 - x)) + 'px');
    box.classList.toggle('up', up);
  }
  function aim(target, wait) {
    const f = find(target);
    if (!f) { hide(); return; }
    if (cur && cur.el === f.el) return;
    hide();
    cur = f;
    const t = f.el.getAttribute('title');
    if (t) { was = { el: f.el, title: t }; f.el.removeAttribute('title'); }
    timer = setTimeout(() => show(f), wait === undefined ? (Date.now() - lastShown < 400 ? 80 : 450) : wait);
  }
  document.addEventListener('pointerover', (e) => { if (e.pointerType === 'mouse' && !e.buttons) aim(e.target); });
  document.addEventListener('pointerout', (e) => { if (e.pointerType === 'mouse' && !e.relatedTarget) hide(); });
  document.addEventListener('focusin', (e) => { let v = false; try { v = e.target.matches(':focus-visible') && !e.target.matches('input:not([type=checkbox]), textarea'); } catch (x) { /* old browser */ } if (v) aim(e.target, 700); });
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('wheel', hide, { capture: true, passive: true });
  window.addEventListener('blur', hide);
  let press = 0;
  document.addEventListener('pointerdown', (e) => {
    hide(); clearTimeout(press);
    if (e.pointerType === 'touch' && !e.target.closest('main')) { const t = e.target; press = setTimeout(() => aim(t, 0), 600); }
  }, true);
  for (const n of ['pointerup', 'pointercancel']) document.addEventListener(n, () => { clearTimeout(press); }, true);
})(typeof self !== 'undefined' ? self : globalThis);
