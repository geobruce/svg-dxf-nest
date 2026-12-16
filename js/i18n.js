/* Tiny i18n layer: string tables per language (js/i18n/xx.js call I18n.add), no build step.
 *
 *   I18n.lang                  current language code ('en' | 'nl' | 'fr' | 'es')
 *   I18n.set(code)             switch language (for this visit only): re-applies the page, calls onChange listeners
 *   I18n.t(key, vars, lang?)   text for a key. {name} in the text is replaced from vars. When vars.n is a number the
 *                              plural forms key.one / key.other are tried first. Falls back: current language -> en -> the key.
 *   I18n.apply(root)           translates the elements under root that carry
 *                                data-i18n="key"              text (if the element has child elements, only its first
 *                                                             non-blank text node is replaced, so inputs and spans stay)
 *                                data-i18n-title / -placeholder / -aria   the title / placeholder / aria-label attribute
 *                                data-i18n-html="key"         innerHTML, only for our own trusted strings (<b>, <a>, <br>)
 *   I18n.onChange(fn)          fn(lang) is called after every language switch
 *   I18n.add(lang, table)      register strings (used by js/i18n/*.js)
 */
(function (root) {
  'use strict';
  const LANGS = ['en', 'nl', 'fr', 'es'];
  const tables = {};
  const listeners = [];

  function detect() {
    const nav = String((root.navigator && (root.navigator.language || (root.navigator.languages || [])[0])) || 'en').slice(0, 2).toLowerCase();
    return LANGS.includes(nav) ? nav : 'en';
  }
  let lang = detect();
  if (root.document && root.document.documentElement) root.document.documentElement.lang = lang;

  function add(code, table) { tables[code] = Object.assign(tables[code] || {}, table); }

  // plural category: French counts 0 and 1 as singular, the others only 1
  function cat(code, n) { return (code === 'fr' ? Math.abs(n) < 2 : n === 1) ? 'one' : 'other'; }

  function raw(code, key, vars) {
    const tb = tables[code];
    if (!tb) return undefined;
    if (vars && typeof vars.n === 'number') {
      const p = tb[key + '.' + cat(code, vars.n)];
      if (p !== undefined) return p;
    }
    return tb[key];
  }

  function t(key, vars, code) {
    code = code || lang;
    let s = raw(code, key, vars);
    if (s === undefined && code !== 'en') s = raw('en', key, vars);
    if (s === undefined) s = key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m));
    return s;
  }

  function setText(el, text) {
    if (!el.children.length) { el.textContent = text; return; }
    // the element holds inputs / spans: replace its first non-blank text node (or add one in front)
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.nodeValue.trim()) {
        const m = /^(\s*)[\s\S]*?(\s*)$/.exec(n.nodeValue);
        n.nodeValue = m[1] + text + m[2];
        return;
      }
    }
    el.insertBefore(el.ownerDocument.createTextNode(text), el.firstChild);
  }

  function apply(rootEl) {
    const r = rootEl || root.document;
    if (!r || !r.querySelectorAll) return;
    for (const el of r.querySelectorAll('[data-i18n]')) setText(el, t(el.getAttribute('data-i18n')));
    for (const el of r.querySelectorAll('[data-i18n-html]')) el.innerHTML = t(el.getAttribute('data-i18n-html'));
    for (const [attr, dest] of [['data-i18n-title', 'title'], ['data-i18n-placeholder', 'placeholder'], ['data-i18n-aria', 'aria-label']]) {
      for (const el of r.querySelectorAll('[' + attr + ']')) el.setAttribute(dest, t(el.getAttribute(attr)));
    }
  }

  function set(code) {
    if (!LANGS.includes(code)) return;
    lang = code;
    if (root.document && root.document.documentElement) root.document.documentElement.lang = code;
    apply(root.document);
    for (const fn of listeners.slice()) { try { fn(code); } catch (e) { console.error(e); } }
  }

  function onChange(fn) { listeners.push(fn); }

  root.I18n = { get lang() { return lang; }, LANGS, add, t, set, apply, onChange };
})(typeof self !== 'undefined' ? self : globalThis);
