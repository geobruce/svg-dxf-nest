/* Report a problem: one window. With a mailbox (js/report-mailbox.js) the report is sent from here, with or without the drawings;
 * saving the debug package and a new issue on GitHub are the other way. Without a mailbox that is the only way: a link cannot carry
 * a file, so the user drags the package into the issue. Issues are public: the link has no names of files or parts, only the text
 * typed here, the version, the browser and some counts. */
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
  // o: {T, info(), save() -> promise of the name of the saved package, mailbox: address or '', text: first text,
  //     build({text, email, drawings}) -> promise of the .zip to send, send(blob) -> promise of the number of the report}
  function open(o) {
    if (box) return;
    const T = o.T, before = document.activeElement;
    const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter(Boolean)); return e; };
    const text = el('textarea', { id: 'repText', rows: 5, placeholder: T('rep.placeholder'), value: o.text || '' }), note = el('p', { className: 'rep-done', hidden: true });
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
    const lab = el('label', { textContent: T('rep.s1') }); lab.htmlFor = 'repText';
    const p = (key, cls) => el('p', { className: cls || '', textContent: T(key) }), step = (title, ...kids) => el('li', {}, el('b', { textContent: title }), ...kids);
    const byHand = [step(T('rep.s2'), p('rep.s2.text'), p('rep.public', 'rep-warn'), save, note), step(T('rep.s3'), p('rep.s3.text'), go)];
    const body = o.mailbox ? el('div', { className: 'rep-body one' }) : el('ol', { className: 'rep-body' }, el('li', {}, lab, text), ...byHand);
    if (o.mailbox) sendForm();
    function sendForm() {
      const mail = el('input', { id: 'repMail', type: 'email', autocomplete: 'email', placeholder: T('rep.mail.ph') }), mailLab = el('label', { textContent: T('rep.mail') }); mailLab.htmlFor = 'repMail';
      const draw = el('input', { id: 'repDraw', type: 'checkbox', checked: true }), what = el('p', { className: 'hint' }), state = el('p', { className: 'rep-state', hidden: true });
      const send = el('button', { type: 'button', id: 'repSend', className: 'primary', textContent: T('rep.send') });
      const other = el('details', { className: 'rep-other' }, el('summary', { textContent: T('rep.other') }), el('ol', { className: 'rep-body' }, ...byHand));
      const say = () => { what.textContent = T(draw.checked ? 'rep.with' : 'rep.without'); };
      state.setAttribute('role', 'status'); draw.addEventListener('change', say); say();
      send.addEventListener('click', async () => {
        send.disabled = true; state.hidden = false; state.className = 'rep-state'; state.textContent = T('rep.sending');
        try {
          const id = await o.send(await o.build({ text: text.value.trim(), email: mail.value.trim(), drawings: draw.checked }));
          if (!body.isConnected) return;
          const done = el('button', { type: 'button', id: 'repDone', className: 'primary', textContent: T('rep.close') }); done.addEventListener('click', close);
          const ok = el('div', { className: 'rep-ok' }, el('b', { textContent: T('rep.thanks') }), el('p', { textContent: T('rep.number', { id }) })); ok.setAttribute('role', 'status');
          body.replaceChildren(ok, done); done.focus();
        } catch (e) {
          console.warn(e);
          state.className = 'rep-state bad'; state.textContent = T('rep.err.' + (['too-big', 'too-many', 'full'].includes(e && e.code) ? e.code : 'failed'));
          if (e && e.code === 'too-big') { draw.checked = false; say(); } else if (!(e && e.code === 'too-many')) other.open = true;
          send.disabled = false;
        }
      });
      body.append(el('div', {}, lab, text), el('div', {}, mailLab, mail), el('div', {}, el('label', { className: 'check' }, draw, el('span', { textContent: T('rep.draw') })), what),
        el('p', { className: 'hint', textContent: T('rep.private') }), el('div', { className: 'rep-send' }, send, state), other);
    }
    const dlg = el('div', { className: 'gm rep', tabIndex: -1 }, el('div', { className: 'gm-head' }, el('b', { id: 'repTitle', textContent: T('rep.title') }), x), body);
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'repTitle');
    const back = el('div', { className: 'gm-back' }, dlg);
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const l = [...dlg.querySelectorAll('button, textarea, a, input, summary')].filter((b) => !b.disabled && b.getClientRects().length), a = document.activeElement;
      if (e.shiftKey && (a === l[0] || a === dlg)) { e.preventDefault(); l[l.length - 1].focus(); } else if (!e.shiftKey && a === l[l.length - 1]) { e.preventDefault(); l[0].focus(); }
    });
    box = { back, off: () => { if (before && before.isConnected && before.focus) before.focus(); } };
    link(); document.body.append(back); text.focus();
  }
  function close() { if (!box) return; const b = box; box = null; b.back.remove(); b.off(); }

  // the text of a report that was opened (report.json of its package): from a stranger, so only ever as plain text
  function describe(r) {
    const t = (v) => (v === undefined || v === null || v === '' ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
    return [t(r.text) || '-', '', r.email ? 'Email: ' + t(r.email) : '', 'Version: ' + t(r.version), 'Browser: ' + t(r.browser)]
      .concat((Array.isArray(r.facts) ? r.facts : []).map(t), (Array.isArray(r.errors) ? r.errors : []).map((e) => 'Error: ' + t(e))).join('\n').replace(/\n{3,}/g, '\n\n').slice(0, 20000);
  }
  function show(r, T) {
    if (box) close();
    const b = document.createElement('button'), pre = document.createElement('pre'), head = document.createElement('b'), dlg = document.createElement('div'), h = document.createElement('div'), back = document.createElement('div');
    head.textContent = T('rep.opened'); pre.textContent = describe(r); pre.className = 'rep-text'; b.type = 'button'; b.className = 'ghost small gm-x'; b.textContent = '×'; b.setAttribute('aria-label', T('rep.close'));
    b.addEventListener('click', close); h.className = 'gm-head'; h.append(head, b); dlg.className = 'gm rep'; dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.append(h, pre);
    back.className = 'gm-back'; back.append(dlg); back.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    box = { back, off() {} }; document.body.append(back); b.focus();
  }

  root.ReportIssue = { url, open, close, show, describe, REPO };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.ReportIssue;
})(typeof self !== 'undefined' ? self : globalThis);
