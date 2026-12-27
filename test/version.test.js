/* The number the app shows is the number it finds on the server for this version. */
'use strict';
const assert = require('assert');
require('../js/version.js');
assert.strictEqual(AppVersion.number, require('../package.json').version, 'js/version.js and package.json must have the same version');
assert.ok(/^\d+\.\d+\.\d+$/.test(AppVersion.number) && /^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(AppVersion.date) && !isNaN(new Date(AppVersion.date)));
console.log('version: ok');
