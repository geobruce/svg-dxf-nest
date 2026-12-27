/* The parts of a finished layout slide together (js/settle.js). */
'use strict';
const NC = require('../js/nest-core.js'), S = require('../js/settle.js'), Locks = require('../js/locks.js');
let bad = 0; const ok = (c, n) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) bad++; };
const rect = (w, h) => [[0, 0], [w, 0], [w, h], [0, h]], T = (w, h, holes) => ({ rings: [rect(w, h)].concat(holes || []), area: w * h });
const cfg = { spacing: 2, margin: 2, rotations: 4, trueShape: true, partInPart: true, tolerance: 0.3, placement: 'gravity', sets: false, fillHoles: false, patterns: false, edgeAlign: false, keepoutGap: 2 };
const run = (types, at, extra, sheet) => {
  const sheets = [Object.assign({ rings: [rect(1000, 500)], area: 500000, bbW: 1000, bbH: 500 }, sheet)], c = Object.assign({}, cfg, extra), counts = types.map(() => 1), queue = [0, 0];
  const core = NC.create({ types, sheets, cfg: c, counts }), job = { types, sheets, cfg: c };
  const lay = core.adoptLayout([{ si: 0, placements: at.map((p, i) => ({ id: i, t: i, angle: 0, flip: false, x: p[0] * 1000, y: p[1] * 1000 })) }], [], queue);
  if (!lay) return { why: core.adoptWhy() };
  const r = S.settle(job, core, lay, queue), by = (l) => { const o = []; for (const p of l.sheets[0].placements) o[p.id] = [p.xi / 1000, p.yi / 1000]; return o; };
  return { r, pos: r && by(r.layout), lay, core, job, queue };
};
const near = (a, b) => Math.abs(a - b) < 0.02;
let x = run([T(100, 400), T(100, 400)], [[2, 2], [300, 2]]);
ok(x.r && near(x.pos[1][0], 104) && near(x.pos[0][0], 2), 'a part slides up to the next one, at the spacing: ' + (x.pos ? x.pos[1] : x.why));
ok(x.r && !S.settle(x.job, x.core, x.r.layout, x.queue), 'nothing more to do the second time');
// two rows that touch: the tall one cannot pass the low one until that goes down
x = run([T(100, 248), T(200, 200), T(100, 248)], [[2, 2], [104, 252], [204, 2]]);
ok(x.r && near(x.pos[2][0], 104), 'rows at spacing slide past each other: ' + (x.pos ? x.pos[2] : x.why));
// the lower part starts at the height of the upper ones: only free after moving down
x = run([T(100, 248), T(100, 100), T(100, 250)], [[2, 2], [104, 252.0], [300, 2]]);
ok(x.r && near(x.pos[2][0], 104) && x.pos[1][1] > 253, 'a row that holds the other one goes to its edge first: ' + JSON.stringify(x.pos || x.why));
x = run([T(100, 400), T(100, 400)], [[2, 2], [600, 2]], {}, { keepouts: [[[300, 0], [320, 0], [320, 500], [300, 500]]] });
ok(x.r && x.pos[1][0] >= 322 - 0.02 && x.pos[1][0] < 323, 'stops at a no-cut zone: ' + (x.pos ? x.pos[1] : x.why));
x = run([T(300, 300), T(100, 300)], [[2, 2], [2, 400 - 0]], { placement: 'gravity-y' });
ok(!x.r, 'nothing invented: ' + (x.why || 'no move'));
x = run([T(300, 100), T(300, 100)], [[2, 2], [2, 380]], { placement: 'gravity-y' });
ok(x.r && near(x.pos[1][1], 104), 'gravity along y: ' + (x.pos ? x.pos[1] : x.why));
// a triangle against a slanted side
x = run([{ rings: [[[0, 0], [200, 0], [0, 200]]], area: 20000 }, { rings: [[[200, 0], [200, 200], [0, 200]]], area: 20000 }], [[2, 2], [400, 2]]);
ok(x.r && near(x.pos[1][0], 2 + 2 * Math.SQRT2), 'slanted sides meet at the spacing: ' + (x.pos ? x.pos[1] : x.why));
console.log(bad ? bad + ' FAILED' : 'settle: ok'); process.exit(bad ? 1 : 0);
