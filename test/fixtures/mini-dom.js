// Just enough of DOMParser for js/import-svg.js to run in Node (tests only).
// Supports elements, attributes, self-closing tags; drops comments, CDATA, doctype and text.
class El {
  constructor(name, attrs) {
    this.tagName = name;
    this.localName = name.indexOf(':') >= 0 ? name.split(':')[1] : name;
    this.attrs = attrs;
    this.children = [];
  }
  getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
  getAttributeNS(ns, n) { return this.getAttribute(/xlink/.test(ns || '') ? 'xlink:' + n : n); }
}

function decode(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function parseXML(text) {
  text = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!DOCTYPE[^>]*>/gi, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const root = new El('#document', {});
  const stack = [root];
  const all = [];
  const re = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
    const attrs = {};
    const ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let a;
    while ((a = ar.exec(m[3]))) attrs[a[1]] = decode(a[2] != null ? a[2] : a[3]);
    const el = new El(m[2], attrs);
    all.push(el);
    stack[stack.length - 1].children.push(el);
    if (!m[4]) stack.push(el);
  }
  return {
    documentElement: root.children[0] || null,
    querySelectorAll(sel) {
      if (sel !== '[id]') throw new Error('mini-dom: unsupported selector ' + sel);
      return all.filter((e) => e.getAttribute('id') != null);
    },
  };
}

class DOMParser { parseFromString(text) { return parseXML(text); } }

module.exports = { DOMParser, parseXML };
