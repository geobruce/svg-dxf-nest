/* Display units. Everything inside the app is millimetres; lengths are converted only where they are shown or typed.
 *
 *   Units.set('mm' | 'in'), Units.get(), Units.isInch(), Units.label()  -> 'mm' | 'in'
 *   Units.toUser(mm) / Units.fromUser(v)      exact conversion (no rounding)
 *   Units.fmt(mm, {digits})                   text of a length in the current unit, no unit name (digits: mm 1, in 3 by default)
 *   Units.fmtU(mm, o)                         same, with the unit name: "12.5 mm" / "0.492 in"
 *   Units.size(w, h, o)                       "120.0 × 80.0 mm"
 *   Units.area(mm2)                           "12 cm²" / "1.9 in²"
 *   Units.inp(mm, d)                          text for an <input>: rounded to d decimals in mm (d + 2 in inches), trailing zeros trimmed
 *   Units.parse(text)                         typed text -> mm (NaN if it is not a number)
 *   Units.step(mmStep)                        matching <input step> in the current unit
 *   Units.applyLabels(root)                   fills every .u-len element with the unit name */
(function (root) {
  'use strict';
  const MM = 25.4;
  let mode = 'mm';
  const STEPS = { 0.05: 0.001, 0.1: 0.01, 0.5: 0.05, 1: 0.05, 5: 0.1 };

  const api = {
    MM_PER_IN: MM,
    set(m) { mode = m === 'in' ? 'in' : 'mm'; return mode; },
    get() { return mode; },
    isInch() { return mode === 'in'; },
    label() { return mode; },
    toUser(mm) { return mode === 'in' ? mm / MM : mm; },
    fromUser(v) { return mode === 'in' ? Math.round(v * MM * 1e6) / 1e6 : v; }, // typed values only: trims float dust (48 in = 1219.2)
    fmt(mm, o) {
      const d = o && o.digits != null ? o.digits : (mode === 'in' ? 3 : 1);
      return api.toUser(mm).toFixed(d);
    },
    fmtU(mm, o) { return api.fmt(mm, o) + ' ' + mode; },
    size(w, h, o) { return api.fmt(w, o) + ' × ' + api.fmt(h, o) + ' ' + mode; },
    area(mm2, o) {
      if (mode === 'in') return (mm2 / (MM * MM)).toFixed(o && o.digits != null ? o.digits : 1) + ' in²';
      const v = mm2 / 100;
      return v.toFixed(o && o.digits != null ? o.digits : (v < 10 ? 1 : 0)) + ' cm²';
    },
    inp(mm, d) {
      if (!isFinite(mm)) return '';
      const n = (d == null ? 3 : d) + (mode === 'in' ? 2 : 0);
      return String(+api.toUser(mm).toFixed(n));
    },
    parse(text) { const v = parseFloat(text); return isFinite(v) ? api.fromUser(v) : NaN; },
    step(mmStep) {
      if (mode !== 'in') return mmStep;
      return STEPS[mmStep] || Math.max(0.001, Math.round(mmStep / MM * 1000) / 1000);
    },
    applyLabels(r) {
      for (const e of (r || document).querySelectorAll('.u-len')) e.textContent = mode;
    },
  };
  root.Units = api;
})(typeof self !== 'undefined' ? self : globalThis);
