/* Square packing challenge (squares.html): how small can a square be that holds n unit squares?
 * This file is only the arithmetic; the search is the app itself. Placements are {x, y, angle} of a square of UNIT mm. */
'use strict';
(function (root) {
  const UNIT = 100;
  // best known sides: https://kingbird.myphotos.cc/packing/squares_in_squares.html, read on 28 December 2026
  const RECORDS = { 5: { side: 2.70710678, proven: true }, 10: { side: 3.70710678, proven: true }, 17: { side: 4.67553009 }, 39: { side: 6.81072208 },
    29: { side: 5.93383346, hard: true }, 69: { side: 8.82719466, hard: true }, 82: { side: 9.53553391, hard: true }, 88: { side: 9.88815305, hard: true } };

  function corners(p) {
    const a = (p.angle || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return [[0, 0], [UNIT, 0], [UNIT, UNIT], [0, UNIT]].map(([x, y]) => [p.x + x * c - y * s, p.y + x * s + y * c]);
  }
  // how deep two squares are in each other, in mm (0 or less: apart)
  function depth(P, Q) {
    let least = Infinity;
    for (const R of [P, Q]) for (let i = 0; i < 2; i++) {
      const nx = -(R[i + 1][1] - R[i][1]) / UNIT, ny = (R[i + 1][0] - R[i][0]) / UNIT;
      const f = (S) => S.map((v) => v[0] * nx + v[1] * ny), a = f(P), b = f(Q);
      least = Math.min(least, Math.min(Math.max(...a), Math.max(...b)) - Math.max(Math.min(...a), Math.min(...b)));
    }
    return least;
  }
  /* The side that is honestly reached, in unit squares: the space the squares really take. The app allows a few thousandths of a
   * millimetre of overlap; here every square is made that much smaller and the side is counted in those smaller squares. */
  function measure(places) {
    const Q = places.map(corners), all = Q.flat(), xs = all.map((v) => v[0]), ys = all.map((v) => v[1]);
    const x = Math.min(...xs), y = Math.min(...ys), size = Math.max(Math.max(...xs) - x, Math.max(...ys) - y);
    let over = 0;
    for (let i = 0; i < Q.length; i++) for (let j = 0; j < i; j++) over = Math.max(over, depth(Q[i], Q[j]));
    return { side: size / (UNIT - over), over, x, y, size };
  }
  // plain rows and columns: where everybody starts
  function grid(n) {
    const k = Math.ceil(Math.sqrt(n));
    return Array.from({ length: n }, (_, i) => ({ x: (i % k) * UNIT, y: Math.floor(i / k) * UNIT, angle: 0 }));
  }
  /* Which side to try next: a share of the way from our best to the record. Found: go on boldly. Not found: a smaller step.
   * null = the steps have become too small to be worth the time. */
  const START = 0.6, LAST = 0.03;
  const after = (share, found) => (found ? Math.min(START, share * 1.5) : share / 2);
  function target(n, best, share) {
    const gap = best - RECORDS[n].side;
    return share < LAST || gap < 0.0004 ? null : best - gap * share;
  }
  const tilt = (p) => { const a = (((p.angle || 0) % 90) + 90) % 90; return Math.min(a, 90 - a); };
  const api = { UNIT, RECORDS, START, corners, depth, measure, grid, after, target, tilt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Squares = api;
})(typeof self !== 'undefined' ? self : globalThis);
