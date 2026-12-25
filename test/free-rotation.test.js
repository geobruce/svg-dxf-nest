/* node test/free-rotation.test.js: cfg.freeRotation ("Free rotations"): any angle is good, limits of a part itself stay */
const assert = require('assert'), NestCore = require('../js/nest-core.js'), GA = require('../js/ga.js');
const ring = [[0, 0], [80, 0], [60, 30], [0, 20]], area = 1700, sheet = { rings: [[[0, 0], [300, 0], [300, 300], [0, 300]]], area: 90000 };
const adopt = (cfg, orient, angle, flip) => {
  const type = { rings: [ring], area }; if (orient) type.orient = orient;
  const core = NestCore.create({ types: [type], sheets: [sheet], counts: [1], cfg: Object.assign({ spacing: 2, margin: 2, rotations: 4, tolerance: 0.05 }, cfg) });
  return !!core.adopt([{ id: 0, t: 0, angle, flip: !!flip, x: 150000, y: 150000 }], [0], {});
};
assert(adopt({}, null, 90) && !adopt({}, null, 37.123), 'without it only the steps');
assert(adopt({ freeRotation: true }, null, 37.123) && adopt({ freeRotation: true }, null, 90), 'any angle');
assert(!adopt({ freeRotation: true }, { rotations: 2 }, 37.123), 'a part with its own rotation count keeps it');
assert(!adopt({ freeRotation: true }, { grain: 0 }, 37.123), 'a part with a grain keeps it');
assert(!adopt({ freeRotation: true }, null, 37.123, true) && adopt({ freeRotation: true }, { flip: true }, 37.123, true), 'mirrored only when that is allowed');
assert(adopt({ freeRotation: true }, { extraAngles: [12], free: true }, 37.123) && !GA.freeTurn({ extraAngles: [12] }), 'a part with an angle from the fit check');
console.log('OK');
