/* Shape wizard: sheets shaped as an L, a U, a triangle or a circle (see DESIGN-JOBS-AND-SHEETS.md).
 *
 * SheetShapes.rings(kind, p) -> {rings: [outer], w, h} | {error: {field, key, v}}
 *   Pure. mm, y down, outline starts at 0,0, no repeated last point. key is an I18n key, v a length in mm or null.
 *   'L'    {W, H, leg, foot, corner: 'tr'|'tl'|'br'|'bl'}   corner = the missing one
 *   'U'    {W, H, left, right, base, open: 'top'|'right'|'bottom'|'left'}
 *          + lenL, lenR (optional): outside length of each leg, bottom included; the longest one is then the overall depth
 *          W, H = overall size on screen. left/right = the two legs in screen order (left and right, or top and bottom).
 *   'tri'  {mode: 'height', base, height, apex} | {mode: 'sides', a, b, c} (a bottom, b left, c right)
 *          | {mode: 'right', a, b} (a bottom, b upright)
 *   'round' {d}   a circle with diameter d, as a polygon that stays inside it (at most 0.1 mm)
 * SheetShapes.defaults(kind), SheetShapes.label(kind, p)
 * SheetShapes.open({kind, p, qty, edit}, onDone)   onDone({kind, p, rings, w, h, qty, name}), only on confirm */
(function (root) {
  'use strict';
  const EPS = 1e-6, MIN_H = 1e-3, MAX_QTY = 9999;
  const KINDS = ['L', 'U', 'tri', 'round'];
  const CORNERS = ['tr', 'tl', 'br', 'bl'];
  const OPENS = ['top', 'right', 'bottom', 'left'];
  const MODES = ['height', 'sides', 'right'];
  const TRI_FIELDS = { height: ['base', 'height', 'apex'], sides: ['a', 'b', 'c'], right: ['a', 'b'] };

  /* ---------- texts ---------- */
  // key: [en, nl, fr, es]
  const TEXTS = {
    'title': ['Shaped sheet', 'Plaat met vorm', 'Feuille de forme', 'Lámina con forma'],
    'title.edit': ['Change sheet', 'Plaat wijzigen', 'Modifier la feuille', 'Cambiar lámina'],
    'close': ['Close', 'Sluiten', 'Fermer', 'Cerrar'],
    'cancel': ['Cancel', 'Annuleren', 'Annuler', 'Cancelar'],
    'add': ['Add sheet', 'Plaat toevoegen', 'Ajouter la feuille', 'Añadir lámina'],
    'save': ['Save', 'Opslaan', 'Enregistrer', 'Guardar'],
    'kinds': ['Shape', 'Vorm', 'Forme', 'Forma'],
    'kind.L': ['L shape', 'L-vorm', 'Forme en L', 'Forma en L'],
    'kind.U': ['U shape', 'U-vorm', 'Forme en U', 'Forma en U'],
    'kind.tri': ['Triangle', 'Driehoek', 'Triangle', 'Triángulo'],
    'kind.round': ['Circle', 'Cirkel', 'Cercle', 'Círculo'],
    'preview': ['Drawing', 'Tekening', 'Dessin', 'Dibujo'],
    'qty': ['Quantity', 'Aantal', 'Quantité', 'Cantidad'],
    'corner': ['Missing corner', 'Ontbrekende hoek', 'Coin manquant', 'Esquina que falta'],
    'corner.tr': ['Top right', 'Rechtsboven', 'En haut à droite', 'Arriba a la derecha'],
    'corner.tl': ['Top left', 'Linksboven', 'En haut à gauche', 'Arriba a la izquierda'],
    'corner.br': ['Bottom right', 'Rechtsonder', 'En bas à droite', 'Abajo a la derecha'],
    'corner.bl': ['Bottom left', 'Linksonder', 'En bas à gauche', 'Abajo a la izquierda'],
    'open': ['Open side', 'Open kant', 'Côté ouvert', 'Lado abierto'],
    'open.top': ['Top', 'Boven', 'Haut', 'Arriba'],
    'open.right': ['Right', 'Rechts', 'Droite', 'Derecha'],
    'open.bottom': ['Bottom', 'Onder', 'Bas', 'Abajo'],
    'open.left': ['Left', 'Links', 'Gauche', 'Izquierda'],
    'mode': ['What did you measure?', 'Wat heb je gemeten?', 'Qu\u2019avez-vous mesuré ?', '¿Qué has medido?'],
    'mode.height': ['Base and height', 'Basis en hoogte', 'Base et hauteur', 'Base y altura'],
    'mode.sides': ['Three sides', 'Drie zijden', 'Trois côtés', 'Tres lados'],
    'mode.right': ['Right angle', 'Rechte hoek', 'Angle droit', 'Ángulo recto'],
    'f.W': ['Width', 'Breedte', 'Largeur', 'Ancho'],
    'f.H': ['Height', 'Hoogte', 'Hauteur', 'Alto'],
    'f.leg': ['Width of the upright leg', 'Breedte van het staande been', 'Largeur de la branche verticale', 'Ancho del brazo vertical'],
    'f.foot': ['Height of the foot', 'Hoogte van de voet', 'Hauteur du pied', 'Alto del pie'],
    'f.lenL': ['Length of the left leg', 'Lengte linkerbeen', 'Longueur branche gauche', 'Largo del brazo izquierdo'],
    'f.lenR': ['Length of the right leg', 'Lengte rechterbeen', 'Longueur branche droite', 'Largo del brazo derecho'],
    'f.lenTop': ['Length of the top leg', 'Lengte bovenste been', 'Longueur branche du haut', 'Largo del brazo superior'],
    'f.lenBottom': ['Length of the bottom leg', 'Lengte onderste been', 'Longueur branche du bas', 'Largo del brazo inferior'],
    'f.left': ['Width of the left leg', 'Breedte linkerbeen', 'Largeur branche gauche', 'Ancho del brazo izquierdo'],
    'f.right': ['Width of the right leg', 'Breedte rechterbeen', 'Largeur branche droite', 'Ancho del brazo derecho'],
    'f.legTop': ['Width of the top leg', 'Breedte bovenste been', 'Largeur branche du haut', 'Ancho del brazo superior'],
    'f.legBottom': ['Width of the bottom leg', 'Breedte onderste been', 'Largeur branche du bas', 'Ancho del brazo inferior'],
    'f.base.top': ['Thickness of the bottom', 'Dikte van de onderkant', 'Épaisseur du bas', 'Grosor de la parte de abajo'],
    'f.base.bottom': ['Thickness of the top', 'Dikte van de bovenkant', 'Épaisseur du haut', 'Grosor de la parte de arriba'],
    'f.base.left': ['Thickness of the right side', 'Dikte van de rechterkant', 'Épaisseur du côté droit', 'Grosor del lado derecho'],
    'f.base.right': ['Thickness of the left side', 'Dikte van de linkerkant', 'Épaisseur du côté gauche', 'Grosor del lado izquierdo'],
    'f.base': ['Base', 'Basis', 'Base', 'Base'],
    'f.height': ['Height', 'Hoogte', 'Hauteur', 'Altura'],
    'f.apex': ['Top point, from the left', 'Toppunt, vanaf links', 'Sommet, depuis la gauche', 'Vértice, desde la izquierda'],
    'f.a': ['Bottom side', 'Onderste zijde', 'Côté du bas', 'Lado de abajo'],
    'f.b': ['Left side', 'Linkerzijde', 'Côté gauche', 'Lado izquierdo'],
    'f.c': ['Right side', 'Rechterzijde', 'Côté droit', 'Lado derecho'],
    'f.ra': ['Bottom side', 'Onderste zijde', 'Côté du bas', 'Lado de abajo'],
    'f.rb': ['Upright side', 'Staande zijde', 'Côté vertical', 'Lado vertical'],
    'f.d': ['Diameter', 'Diameter', 'Diamètre', 'Diámetro'],
    'err.num': ['Type a number.', 'Vul een getal in.', 'Saisissez un nombre.', 'Escribe un número.'],
    'err.pos': ['Must be more than 0.', 'Moet groter zijn dan 0.', 'Doit être supérieur à 0.', 'Debe ser mayor que 0.'],
    'err.leg': ['Must be less than the width ({v}).', 'Moet kleiner zijn dan de breedte ({v}).', 'Doit être inférieur à la largeur ({v}).', 'Debe ser menor que el ancho ({v}).'],
    'err.foot': ['Must be less than the height ({v}).', 'Moet kleiner zijn dan de hoogte ({v}).', 'Doit être inférieur à la hauteur ({v}).', 'Debe ser menor que el alto ({v}).'],
    'err.legs': ['Both legs together must be less than {v}.', 'Beide benen samen moeten kleiner zijn dan {v}.', 'Les deux branches ensemble doivent faire moins de {v}.', 'Los dos brazos juntos deben medir menos de {v}.'],
    'err.base': ['Must be less than {v}.', 'Moet kleiner zijn dan {v}.', 'Doit être inférieur à {v}.', 'Debe ser menor que {v}.'],
    'err.sides': ['Too long. It must be shorter than the other two sides together ({v}).', 'Te lang. Moet korter zijn dan de twee andere zijden samen ({v}).', 'Trop long. Doit être plus court que les deux autres côtés ensemble ({v}).', 'Demasiado largo. Debe ser más corto que los otros dos lados juntos ({v}).'],
    'err.qty': ['Type a whole number from 1 to 9999.', 'Vul een heel getal van 1 tot 9999 in.', 'Saisissez un nombre entier de 1 à 9999.', 'Escribe un número entero de 1 a 9999.'],
  };
  const LANGS = ['en', 'nl', 'fr', 'es'];
  const TABLES = {};
  LANGS.forEach((l, i) => { TABLES[l] = {}; for (const k in TEXTS) TABLES[l]['shp.' + k] = TEXTS[k][i]; });

  let registered = false;
  function register() {
    if (registered || !root.I18n) return;
    registered = true;
    for (const l of LANGS) root.I18n.add(l, TABLES[l]);
  }
  register();
  function T(key, vars) {
    register();
    const k = 'shp.' + key;
    if (root.I18n) return root.I18n.t(k, vars);
    const s = TABLES.en[k] || k;
    return vars ? s.replace(/\{(\w+)\}/g, (m, n) => (vars[n] != null ? vars[n] : m)) : s;
  }

  /* ---------- geometry ---------- */
  const round = (v) => Math.round(v * 1e6) / 1e6;
  const fail = (field, key, v) => ({ error: { field, key: 'shp.' + key, v: v == null ? null : v } });

  function positive(p, fields) {
    for (const f of fields) if (!Number.isFinite(p[f])) return fail(f, 'err.num');
    for (const f of fields) if (f !== 'apex' && !(p[f] > EPS)) return fail(f, 'err.pos');
    return null;
  }

  // drop repeated and collinear points, give a fixed turning direction, move to 0,0
  function finish(points) {
    const pts = points.slice();
    for (let i = 0; i < pts.length && pts.length > 2;) {
      const a = pts[(i + pts.length - 1) % pts.length], b = pts[i], c = pts[(i + 1) % pts.length];
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const scale = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]);
      if (Math.abs(cross) <= 1e-12 * scale) { pts.splice(i, 1); i = 0; } else i++;
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    if (area < 0) pts.reverse();
    const x0 = Math.min(...pts.map((q) => q[0])), y0 = Math.min(...pts.map((q) => q[1]));
    const ring = pts.map((q) => [round(q[0] - x0), round(q[1] - y0)]);
    return { rings: [ring], w: Math.max(...ring.map((q) => q[0])), h: Math.max(...ring.map((q) => q[1])) };
  }

  // the L with the top right corner missing, mirrored to the asked corner
  function mapL(p) {
    const mx = p.corner === 'tl' || p.corner === 'bl', my = p.corner === 'br' || p.corner === 'bl';
    return (x, y) => [mx ? p.W - x : x, my ? p.H - y : y];
  }
  // a U is worked out open to the top (cw across the opening, ch deep) and then turned
  const sideways = (open) => open === 'left' || open === 'right';
  function frameU(p) {
    const side = sideways(p.open), depth = side ? p.W : p.H;
    const lenL = p.lenL == null ? depth : p.lenL, lenR = p.lenR == null ? depth : p.lenR;
    const cw = side ? p.H : p.W, ch = Math.max(lenL, lenR);
    const map = p.open === 'bottom' ? (x, y) => [x, ch - y]
      : p.open === 'left' ? (x, y) => [y, x]
        : p.open === 'right' ? (x, y) => [ch - y, x]
          : (x, y) => [x, y];
    return { side, cw, ch, lenL, lenR, map };
  }

  function triPoints(p) {
    if (p.mode === 'sides') {
      const x = (p.a * p.a + p.b * p.b - p.c * p.c) / (2 * p.a);
      return [[0, 0], [p.a, 0], [x, -Math.sqrt(Math.max(0, p.b * p.b - x * x))]];
    }
    if (p.mode === 'right') return [[0, 0], [p.a, 0], [0, -p.b]];
    return [[0, 0], [p.base, 0], [p.apex, -p.height]];
  }

  function rings(kind, p) {
    p = p || {};
    let e;
    if (kind === 'L') {
      if ((e = positive(p, ['W', 'H', 'leg', 'foot']))) return e;
      if (!(p.W - p.leg > EPS)) return fail('leg', 'err.leg', p.W);
      if (!(p.H - p.foot > EPS)) return fail('foot', 'err.foot', p.H);
      const m = mapL(p), y = p.H - p.foot;
      return finish([m(0, 0), m(p.leg, 0), m(p.leg, y), m(p.W, y), m(p.W, p.H), m(0, p.H)]);
    }
    if (kind === 'U') {
      if ((e = positive(p, [sideways(p.open) ? 'H' : 'W'].concat('lenL' in p || 'lenR' in p ? ['lenL', 'lenR'] : [sideways(p.open) ? 'W' : 'H'], ['left', 'right', 'base'])))) return e;
      const f = frameU(p), y = f.ch - p.base;
      if (!(f.cw - p.left - p.right > EPS)) return fail(p.left >= p.right ? 'left' : 'right', 'err.legs', f.cw);
      const short = Math.min(f.lenL, f.lenR); // each leg sticks out above the bottom
      if (!(short - p.base > EPS)) return fail('base', 'err.base', short);
      const m = f.map, x = f.cw - p.right, yl = f.ch - f.lenL, yr = f.ch - f.lenR;
      return finish([m(0, yl), m(p.left, yl), m(p.left, y), m(x, y), m(x, yr), m(f.cw, yr), m(f.cw, f.ch), m(0, f.ch)]);
    }
    if (kind === 'tri') {
      const mode = MODES.includes(p.mode) ? p.mode : 'height';
      if ((e = positive(p, TRI_FIELDS[mode]))) return e;
      if (mode === 'sides') {
        const s = ['a', 'b', 'c'].sort((i, j) => p[j] - p[i]); // longest first
        const others = p[s[1]] + p[s[2]];
        if (!(others - p[s[0]] > EPS)) return fail(s[0], 'err.sides', others);
      }
      const pts = triPoints(Object.assign({}, p, { mode }));
      if (!(-pts[2][1] > MIN_H)) {
        return mode === 'sides' ? fail(['a', 'b', 'c'].sort((i, j) => p[j] - p[i])[0], 'err.sides', p.a + p.b + p.c - Math.max(p.a, p.b, p.c)) : fail(mode === 'right' ? 'b' : 'height', 'err.pos');
      }
      return finish(pts);
    }
    if (kind === 'round') {
      if ((e = positive(p, ['d']))) return e;
      const r = p.d / 2, n = 4 * Math.max(12, Math.min(90, Math.ceil(Math.PI / Math.acos(Math.max(0, 1 - 0.1 / r)) / 4)));
      return finish(Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n; return [r * Math.cos(a), r * Math.sin(a)]; }));
    }
    return fail('kind', 'err.num');
  }

  // round numbers in the unit on screen
  function defaults(kind) {
    const k = root.Units && root.Units.isInch() ? 1.016 : 1;
    const n = (v) => round(v * k);
    if (kind === 'L') return { W: n(1000), H: n(600), leg: n(400), foot: n(300), corner: 'tr' };
    if (kind === 'U') return { W: n(1000), H: n(600), lenL: n(600), lenR: n(600), left: n(250), right: n(250), base: n(250), open: 'top' };
    if (kind === 'round') return { d: n(1000) };
    return { mode: 'height', base: n(1000), height: n(600), apex: n(500), a: n(1000), b: n(800), c: n(700) };
  }

  const num = (mm) => (root.Units ? root.Units.inp(mm, 1) : String(round(mm)));
  const unit = () => (root.Units ? root.Units.label() : 'mm');
  const withUnit = (mm) => num(mm) + ' ' + unit();

  function label(kind, p) {
    const name = kind === 'L' || kind === 'U' ? kind : T('kind.' + kind);
    const r = rings(kind, p);
    if (kind === 'round' && !r.error) return `${name} ${num(p.d)} ${unit()}`;
    return r.error ? name : `${name} ${num(r.w)} × ${num(r.h)} ${unit()}`;
  }

  /* ---------- dimensions on the drawing ---------- */
  // {f: field, a, b: points in outline coordinates, n: direction the line is pushed away from the shape, or null (inside)}
  function dims(kind, p) {
    const out = [];
    if (kind === 'L') {
      const m = mapL(p), o = m(0, 0);
      const dir = (x, y) => { const q = m(x, y); return [Math.sign(q[0] - o[0]), Math.sign(q[1] - o[1])]; };
      const add = (f, a, b, n) => out.push({ f, a: m(...a), b: m(...b), n: dir(...n) });
      add('W', [0, p.H], [p.W, p.H], [0, 1]);
      add('H', [0, 0], [0, p.H], [-1, 0]);
      add('leg', [0, 0], [p.leg, 0], [0, -1]);
      add('foot', [p.W, p.H - p.foot], [p.W, p.H], [1, 0]);
    } else if (kind === 'U') {
      const f = frameU(p), m = f.map, o = m(0, 0);
      const dir = (x, y) => { const q = m(x, y); return [Math.sign(q[0] - o[0]), Math.sign(q[1] - o[1])]; };
      const add = (field, a, b, n) => out.push({ f: field, a: m(...a), b: m(...b), n: n && dir(...n) });
      const mid = (p.left + f.cw - p.right) / 2;
      add(f.side ? 'H' : 'W', [0, f.ch], [f.cw, f.ch], [0, 1]);
      const yl = f.ch - f.lenL, yr = f.ch - f.lenR;
      add('lenL', [0, yl], [0, f.ch], [-1, 0]);
      add('lenR', [f.cw, yr], [f.cw, f.ch], [1, 0]);
      add('left', [0, yl], [p.left, yl], [0, -1]);
      add('right', [f.cw - p.right, yr], [f.cw, yr], [0, -1]);
      add('base', [mid, f.ch - p.base], [mid, f.ch], null);
    } else if (kind === 'round') {
      out.push({ f: 'd', a: [0, p.d / 2], b: [p.d, p.d / 2], n: null });
    } else {
      const v = triPoints(p), A = v[0], B = v[1], C = v[2];
      const x0 = Math.min(0, C[0]);
      // outward normal of the edge a-b of the triangle
      const out3 = (a, b, other) => {
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
        const s = -dy * (other[0] - a[0]) + dx * (other[1] - a[1]) > 0 ? -1 : 1;
        return [(-dy / l) * s, (dx / l) * s];
      };
      if (p.mode === 'sides') {
        out.push({ f: 'a', a: A, b: B, n: [0, 1] });
        out.push({ f: 'b', a: A, b: C, n: out3(A, C, B) });
        out.push({ f: 'c', a: C, b: B, n: out3(C, B, A) });
      } else if (p.mode === 'right') {
        out.push({ f: 'a', a: A, b: B, n: [0, 1] });
        out.push({ f: 'b', a: C, b: A, n: [-1, 0] });
      } else {
        out.push({ f: 'base', a: A, b: B, n: [0, 1] });
        out.push({ f: 'height', a: [x0, C[1]], b: [x0, 0], n: [-1, 0], from: [C, A] });
        out.push({ f: 'apex', a: [0, C[1]], b: C, n: [0, -1], from: [A, C] });
      }
    }
    return out;
  }

  /* ---------- dialog ---------- */
  const NS = 'http://www.w3.org/2000/svg';
  let cur = null;

  const h = (tag, attrs, parent, text) => {
    const e = document.createElement(tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  };
  const s = (tag, attrs, parent, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  };

  function icon(kind, p) {
    const r = rings(kind, p);
    const svg = s('svg', { viewBox: `-6 -6 ${r.w + 12} ${r.h + 12}`, class: 'shp-ico', 'aria-hidden': 'true', focusable: 'false' });
    s('path', { d: 'M' + r.rings[0].map((q) => q.join(' ')).join('L') + 'Z' }, svg);
    return svg;
  }
  const ICON = {
    L: (corner) => icon('L', { W: 100, H: 72, leg: 42, foot: 34, corner }),
    U: (open) => {
      const side = open === 'left' || open === 'right';
      return icon('U', { W: side ? 72 : 100, H: side ? 100 : 72, left: 28, right: 28, base: 28, open });
    },
    round: () => icon('round', { d: 84 }),
    tri: (mode) => icon('tri', mode === 'right' ? { mode: 'right', a: 100, b: 72 } : { mode: 'height', base: 100, height: 72, apex: mode === 'sides' ? 30 : 50 }),
  };

  // a row of picture buttons that behaves as radio buttons (or tabs): one tab stop, arrow keys move
  function choices(parent, role, values, value, make, pick) {
    const row = h('div', { class: 'shp-choices', role: role === 'tab' ? 'tablist' : 'radiogroup' }, parent);
    values.forEach((v, i) => {
      const on = v === value;
      const b = h('button', { type: 'button', role, class: 'shp-choice' + (on ? ' on' : ''), tabindex: on ? '0' : '-1', 'data-v': v }, row);
      b.setAttribute(role === 'tab' ? 'aria-selected' : 'aria-checked', String(on));
      make(b, v);
      b.addEventListener('click', () => pick(v));
      b.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        pick(values[(i + d + values.length) % values.length]);
      });
    });
    return row;
  }

  const fieldsOf = (kind, p) => (kind === 'L' ? ['W', 'H', 'leg', 'foot'] : kind === 'U' ? [sideways(p.open) ? 'H' : 'W', 'lenL', 'lenR', 'left', 'right', 'base'] : kind === 'round' ? ['d'] : TRI_FIELDS[p.mode]);

  function fieldName(kind, p, f) {
    if (kind === 'U') {
      const turned = { left: 'f.legTop', right: 'f.legBottom', lenL: 'f.lenTop', lenR: 'f.lenBottom' };
      if (sideways(p.open) && turned[f]) return T(turned[f]);
      if (f === 'base') return T('f.base.' + p.open);
    }
    if (kind === 'tri' && p.mode === 'right') return T(f === 'a' ? 'f.ra' : 'f.rb');
    return T('f.' + f);
  }

  // the numbers of the current tab, from what is typed; an untouched field keeps its exact value
  function params() {
    const kind = cur.kind, v = cur.vals[kind], p = {};
    if (kind === 'L') p.corner = v.corner;
    else if (kind === 'U') p.open = v.open;
    else if (kind === 'tri') p.mode = v.mode;
    for (const f of fieldsOf(kind, v)) p[f] = v[f].mm;
    return p;
  }

  function parse(text) {
    const t = String(text).trim().replace(',', '.');
    if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(t)) return NaN;
    return root.Units ? root.Units.parse(t) : parseFloat(t);
  }
  const qtyValue = () => {
    const t = cur.qty.trim();
    const n = /^\d+$/.test(t) ? Number(t) : 0;
    return n >= 1 && n <= MAX_QTY ? n : null;
  };

  function renderTabs() {
    cur.dom.tabs.textContent = '';
    const row = choices(cur.dom.tabs, 'tab', KINDS, cur.kind, (b, k) => {
      b.appendChild(k === 'L' ? ICON.L('tr') : k === 'U' ? ICON.U('top') : k === 'tri' ? ICON.tri('height') : ICON.round());
      h('span', {}, b, T('kind.' + k));
    }, (k) => {
      if (k === cur.kind) return;
      cur.kind = k; renderTabs(); renderForm(); update();
      cur.dom.tabs.querySelector('.on').focus();
    });
    row.setAttribute('aria-label', T('kinds'));
  }

  // picture buttons for the orientation / the way of measuring
  function renderOrient(parent) {
    const kind = cur.kind, v = cur.vals[kind];
    const key = kind === 'L' ? 'corner' : kind === 'U' ? 'open' : 'mode';
    const values = kind === 'L' ? CORNERS : kind === 'U' ? OPENS : MODES;
    const group = h('div', { class: 'shp-group shp-' + key }, parent);
    h('div', { class: 'shp-lbl' }, group, T(key));
    const row = choices(group, 'radio', values, v[key], (b, val) => {
      const name = T(key + '.' + val);
      b.appendChild(ICON[kind](val));
      if (kind === 'tri') h('span', {}, b, name);
      else { b.setAttribute('aria-label', `${T(key)}: ${name}`); b.title = name; }
    }, (val) => {
      if (v[key] === val) return;
      if (kind === 'U' && sideways(v.open) !== sideways(val)) [v.W, v.H] = [v.H, v.W]; // turned a quarter: the same U
      v[key] = val; renderForm(); update();
      cur.dom.form.querySelector(`.shp-${key} .on`).focus();
    });
    row.setAttribute('aria-label', T(key));
  }

  function addField(parent, f, name, value, suffix, mode, onInput) {
    const box = h('div', { class: 'shp-field', 'data-f': f }, parent);
    const id = 'shp-in-' + f;
    h('label', { for: id, class: 'shp-lbl' }, box, name);
    const wrap = h('div', { class: 'shp-inwrap' }, box);
    const input = h('input', { id, type: 'text', inputmode: mode, autocomplete: 'off', 'data-f': f, 'aria-describedby': id + '-err' }, wrap);
    input.value = value;
    if (suffix) h('span', { class: 'shp-unit', 'aria-hidden': 'true' }, wrap, suffix);
    h('div', { id: id + '-err', class: 'shp-err', 'aria-live': 'polite' }, box);
    input.addEventListener('input', () => { onInput(input.value); update(); });
    input.addEventListener('focus', () => { cur.focus = f; highlight(); });
    input.addEventListener('blur', () => { if (cur && cur.focus === f) { cur.focus = null; highlight(); } });
    return input;
  }

  function renderForm() {
    const kind = cur.kind, v = cur.vals[kind], form = cur.dom.form;
    form.textContent = '';
    cur.focus = null;
    if (kind !== 'round') renderOrient(form);
    const grid = h('div', { class: 'shp-fields' }, form);
    for (const f of fieldsOf(kind, v)) {
      // the apex can lie left of the base: phone number pads have no minus sign
      addField(grid, f, fieldName(kind, v, f), v[f].text, unit(), f === 'apex' ? 'text' : 'decimal', (text) => { v[f] = { text, mm: parse(text) }; });
    }
    addField(grid, 'qty', T('qty'), cur.qty, '', 'numeric', (text) => { cur.qty = text; });
  }

  function update() {
    const p = params(), res = rings(cur.kind, p), qty = qtyValue();
    cur.res = res;
    if (!res.error) cur.shown[cur.kind] = { p, res };
    const bad = res.error;
    for (const box of cur.dom.form.querySelectorAll('.shp-field')) {
      const f = box.getAttribute('data-f');
      let msg = '';
      if (bad && bad.field === f) msg = T(bad.key.slice(4), bad.v == null ? undefined : { v: withUnit(bad.v) });
      if (f === 'qty' && qty == null) msg = T('err.qty');
      box.classList.toggle('bad', !!msg);
      box.querySelector('.shp-err').textContent = msg;
      box.querySelector('input').setAttribute('aria-invalid', String(!!msg));
    }
    cur.dom.ok.disabled = !!bad || qty == null;
    draw();
  }

  function draw() {
    const svg = cur.dom.svg;
    const W = svg.clientWidth, H = svg.clientHeight;
    if (W < 20 || H < 20) return;
    // while something is wrong: the last good shape of this orientation / way of measuring, else an example
    let shown = cur.shown[cur.kind];
    const v = cur.vals[cur.kind];
    if (!shown || shown.p.mode !== (cur.kind === 'tri' ? v.mode : undefined) || shown.p.corner !== (cur.kind === 'L' ? v.corner : undefined) || shown.p.open !== (cur.kind === 'U' ? v.open : undefined)) {
      const p = Object.assign(defaults(cur.kind), cur.kind === 'L' ? { corner: v.corner } : cur.kind === 'U' ? { open: v.open } : cur.kind === 'tri' ? { mode: v.mode } : null);
      if (cur.kind === 'U' && (v.open === 'left' || v.open === 'right')) Object.assign(p, { W: p.H, H: p.W });
      shown = { p, res: rings(cur.kind, p) };
    }
    const { p, res } = shown;
    svg.textContent = '';
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.classList.toggle('stale', !!cur.res.error);
    svg.setAttribute('aria-label', `${T('preview')}: ${label(cur.kind, p)}`);

    // outline coordinates of the dimensions: the same shift as finish() applied to the outline
    const list = dims(cur.kind, p);
    let ox = 0, oy = 0;
    if (cur.kind === 'tri') { const v = triPoints(p); ox = -Math.min(...v.map((q) => q[0])); oy = -Math.min(...v.map((q) => q[1])); }
    const mx = 62, my = 52;
    const k = Math.max(1e-9, Math.min((W - 2 * mx) / res.w, (H - 2 * my) / res.h));
    const x0 = (W - res.w * k) / 2, y0 = (H - res.h * k) / 2;
    const at = (q) => [x0 + (q[0] + ox) * k, y0 + (q[1] + oy) * k];
    s('path', { class: 'shp-outline', d: 'M' + res.rings[0].map((q) => (x0 + q[0] * k) + ' ' + (y0 + q[1] * k)).join('L') + 'Z' }, svg);

    const f2 = (v) => Math.round(v * 100) / 100;
    const seg = (a, b) => `M${f2(a[0])} ${f2(a[1])}L${f2(b[0])} ${f2(b[1])}`;
    const move = (q, n, d) => [q[0] + n[0] * d, q[1] + n[1] * d];
    for (const d of list) {
      const g = s('g', { class: 'shp-dim', 'data-f': d.f }, svg);
      const A = at(d.a), B = at(d.b), n = d.n || [0, 0], off = d.n ? 22 : 0;
      const a = move(A, n, off), b = move(B, n, off);
      if (d.n) s('path', { class: 'shp-ext', d: seg(move(A, n, 3), move(A, n, off + 5)) + seg(move(B, n, 3), move(B, n, off + 5)) }, g);
      // where the height and the top point are measured from, when that is not a corner of the line itself
      if (d.from) s('path', { class: 'shp-ext shp-guide', d: d.f === 'height' ? seg(at(d.from[0]), A) + seg(at(d.from[1]), B) : seg(at(d.from[0]), A) }, g);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const u = len > 0.5 ? [(b[0] - a[0]) / len, (b[1] - a[1]) / len] : [1, 0];
      const head = Math.min(7, len / 2.5);
      const arrow = (tip, dir) => `M${f2(tip[0])} ${f2(tip[1])}L${f2(tip[0] + dir[0] * head - dir[1] * head * 0.45)} ${f2(tip[1] + dir[1] * head + dir[0] * head * 0.45)}L${f2(tip[0] + dir[0] * head + dir[1] * head * 0.45)} ${f2(tip[1] + dir[1] * head - dir[0] * head * 0.45)}Z`;
      s('path', { class: 'shp-line', d: seg(a, b) }, g);
      s('path', { class: 'shp-head', d: arrow(a, u) + arrow(b, [-u[0], -u[1]]) }, g);
      s('path', { class: 'shp-hit', d: seg(a, b) }, g);
      let ang = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
      if (ang >= 89.5) ang -= 180; else if (ang < -90.5) ang += 180;
      // beside the line: outwards, or to the right of a line inside the shape
      const side = d.n ? n : Math.abs(u[0]) > Math.abs(u[1]) ? [0, -1] : [1, 0];
      const t = move([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], side, 11);
      s('text', { x: f2(t[0]), y: f2(t[1]), transform: `rotate(${f2(ang)} ${f2(t[0])} ${f2(t[1])})` }, g, withUnit(p[d.f]));
      g.addEventListener('click', () => {
        const input = cur && cur.dom.form.querySelector(`input[data-f="${d.f}"]`);
        if (input) { input.focus(); input.select(); }
      });
    }
    highlight();
  }

  function highlight() {
    if (!cur) return;
    for (const g of cur.dom.svg.querySelectorAll('.shp-dim')) {
      const on = g.getAttribute('data-f') === cur.focus;
      g.classList.toggle('on', on);
      if (on) cur.dom.svg.appendChild(g); // on top of the others
    }
  }

  function close(done) {
    if (!cur) return;
    const c = cur;
    cur = null;
    window.removeEventListener('resize', c.onResize);
    if (c.observer) c.observer.disconnect();
    c.dom.back.remove();
    if (c.before && c.before.isConnected && c.before.focus) c.before.focus();
    if (done) c.onDone(done);
  }

  function confirm() {
    if (!cur || cur.dom.ok.disabled) return;
    const p = params(), res = rings(cur.kind, p), qty = qtyValue();
    if (res.error || qty == null) return;
    close({ kind: cur.kind, p, rings: res.rings, w: res.w, h: res.h, qty, name: label(cur.kind, p) });
  }

  function onKey(e) {
    if (!cur) return;
    e.stopPropagation(); // the page's own shortcuts stay off while the dialog is open
    if (e.key === 'Escape') { e.preventDefault(); close(null); }
    else if (e.key === 'Enter' && !e.isComposing && !(e.target.closest && e.target.closest('button'))) { e.preventDefault(); confirm(); }
    else if (e.key === 'Tab') {
      const all = [...cur.dom.back.querySelectorAll('button, input')].filter((x) => !x.disabled && x.tabIndex >= 0);
      const first = all[0], last = all[all.length - 1], a = document.activeElement;
      if (e.shiftKey && (a === first || !all.includes(a))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && a === last) { e.preventDefault(); first.focus(); }
    }
  }

  function open(opts, onDone) {
    opts = opts || {};
    register();
    close(null);
    const kind = KINDS.includes(opts.kind) ? opts.kind : 'L';
    const vals = {};
    for (const k of KINDS) {
      const p = Object.assign(defaults(k), k === kind ? opts.p : null);
      if (k === 'U' && k === kind && opts.p) { const f = frameU(opts.p); p.lenL = f.lenL; p.lenR = f.lenR; }
      const v = {};
      for (const key in p) v[key] = typeof p[key] === 'string' ? p[key] : { mm: p[key], text: root.Units ? root.Units.inp(p[key], 2) : String(p[key]) };
      vals[k] = v;
    }

    const back = h('div', { class: 'gm-back shp-back' });
    const dlg = h('div', { class: 'gm shp', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'shp-title', tabindex: '-1' }, back);
    const head = h('div', { class: 'gm-head' }, dlg);
    h('b', { id: 'shp-title' }, head, T(opts.edit ? 'title.edit' : 'title'));
    const x = h('button', { type: 'button', class: 'icon gm-x shp-x', 'aria-label': T('close'), title: T('close') }, head, '×');
    const tabs = h('div', { class: 'shp-tabs' }, dlg);
    const body = h('div', { class: 'shp-body' }, dlg);
    const form = h('div', { class: 'shp-form' }, body);
    const view = h('div', { class: 'shp-view' }, body);
    const svg = s('svg', { class: 'shp-svg', role: 'img' }, view);
    const foot = h('div', { class: 'shp-foot' }, dlg);
    const cancel = h('button', { type: 'button', class: 'ghost shp-cancel' }, foot, T('cancel'));
    const ok = h('button', { type: 'button', class: 'primary shp-ok' }, foot, T(opts.edit ? 'save' : 'add'));

    cur = {
      kind, vals, qty: String(opts.qty >= 1 ? Math.floor(opts.qty) : 1), shown: {}, res: null, focus: null, onDone,
      before: document.activeElement, dom: { back, tabs, form, svg, ok },
      onResize: () => { if (cur) draw(); }, observer: null,
    };
    x.addEventListener('click', () => close(null));
    cancel.addEventListener('click', () => close(null));
    ok.addEventListener('click', confirm);
    back.addEventListener('pointerdown', (e) => { if (e.target === back) { e.preventDefault(); close(null); } });
    back.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    renderTabs();
    renderForm();
    update();
    window.addEventListener('resize', cur.onResize);
    if (root.ResizeObserver) { cur.observer = new root.ResizeObserver(cur.onResize); cur.observer.observe(view); }
    // on a touch screen a focused field would open the keyboard at once
    const touch = root.matchMedia && root.matchMedia('(pointer: coarse)').matches;
    const first = form.querySelector('.shp-fields input');
    if (touch) dlg.focus(); else { first.focus(); first.select(); }
  }

  root.SheetShapes = { rings, defaults, label, open, isOpen: () => !!cur, texts: TABLES };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.SheetShapes;
})(typeof self !== 'undefined' ? self : globalThis);
