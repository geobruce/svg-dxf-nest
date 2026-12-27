/* Report a problem: a window with three steps: describe it, save the debug package, open a new issue on GitHub with the text filled in.
 * A link cannot carry a file, so the package is saved on this device and the user drags it into the issue. The app sends nothing itself.
 * Issues are public: the link has no names of files or parts, only the text typed here, the version, the browser and some counts. */
(function (root) {
  'use strict';
  const REPO = 'https://github.com/geobruce/svg-dxf-nest', LONG = 6000; // (longer addresses are refused by GitHub)

  // info: {version, browser, facts: [text]}; pkg: name of the saved package or ''
  function url(text, info, pkg) {
    text = String(text || '').trim();
    const line = text.split(/\r?\n/)[0].trim(), title = line.length > 80 ? Array.from(line).slice(0, 77).join('') + '…' : line;
    const make = (t) => REPO + '/issues/new?title=' + encodeURIComponent(title) + '&body=' + encodeURIComponent([
      '### What happened', t || '(describe it here)', '',
      '### Debug package', pkg ? 'Drag `' + pkg + '` into this box (it was saved in your downloads folder).' : 'None.', '',
      '### App', '- Version: ' + info.version, '- Browser: ' + info.browser].concat((info.facts || []).map((f) => '- ' + f)).join('\n'));
    let l = Array.from(text), u = make(text);
    while (u.length > LONG && l.length) { l = l.slice(0, Math.floor(l.length * 0.85)); u = make(l.join('') + '…'); }
    return u;
  }

  let box = null;
  // o: {T, info(), save() -> promise of the name of the saved package}
  function open(o) {
    if (box) return;
    const T = o.T, before = document.activeElement;
    const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter(Boolean)); return e; };
    const text = el('textarea', { id: 'repText', rows: 5, placeholder: T('rep.placeholder') }), note = el('p', { className: 'rep-done', hidden: true });
    note.setAttribute('role', 'status');
    const save = el('button', { type: 'button', id: 'repSave', className: 'ghost', textContent: T('rep.save') });
    const go = el('a', { id: 'repGo', className: 'rep-go', target: '_blank', rel: 'noopener noreferrer', textContent: T('rep.go') });
    let pkg = '';
    const link = () => { go.href = url(text.value, o.info(), pkg); };
    text.addEventListener('input', link);
    save.addEventListener('click', async () => {
      save.disabled = true;
      try { const name = await o.save(); if (name) { pkg = name; note.textContent = T('rep.saved', { name }); note.hidden = false; link(); } } finally { save.disabled = false; }
    });
    const x = el('button', { type: 'button', className: 'ghost small gm-x', textContent: '×' }); x.setAttribute('aria-label', T('rep.close')); x.addEventListener('click', close);
    const step = (n, title, ...kids) => el('li', {}, el('b', { textContent: title }), ...kids);
    const lab = el('label', { textContent: T('rep.s1') }); lab.htmlFor = 'repText';
    const dlg = el('div', { className: 'gm rep', tabIndex: -1 },
      el('div', { className: 'gm-head' }, el('b', { id: 'repTitle', textContent: T('rep.title') }), x),
      el('ol', { className: 'rep-body' },
        el('li', {}, lab, text),
        step(2, T('rep.s2'), el('p', { textContent: T('rep.s2.text') }), el('p', { className: 'rep-warn', textContent: T('rep.public') }), save, note),
        step(3, T('rep.s3'), el('p', { textContent: T('rep.s3.text') }), go)));
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'repTitle');
    const back = el('div', { className: 'gm-back' }, dlg);
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const l = [...dlg.querySelectorAll('button, textarea, a')].filter((b) => !b.disabled), a = document.activeElement;
      if (e.shiftKey && (a === l[0] || a === dlg)) { e.preventDefault(); l[l.length - 1].focus(); } else if (!e.shiftKey && a === l[l.length - 1]) { e.preventDefault(); l[0].focus(); }
    });
    box = { back, off: () => { if (before && before.isConnected && before.focus) before.focus(); } };
    link(); document.body.append(back); text.focus();
  }
  function close() { if (!box) return; const b = box; box = null; b.back.remove(); b.off(); }

  root.ReportIssue = { url, open, close, REPO };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ReportIssue;
})(typeof self !== 'undefined' ? self : globalThis);
