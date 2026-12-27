/* The link of "Report a problem" (js/report-issue.js). */
'use strict';
const R = require('../js/report-issue.js');
let bad = 0; const ok = (c, n) => { console.log((c ? 'ok   ' : 'FAIL ') + n); if (!c) bad++; };
const info = { version: '1.2.3', browser: 'Test/1', facts: ['Pieces: 5'] };
let u = new URL(R.url('It stops & waits #1\nsecond line', info, 'nest-debug-1.zip'));
ok(u.origin + u.pathname === 'https://github.com/geobruce/svg-dxf-nest/issues/new', 'goes to a new issue of the repository');
ok(u.searchParams.get('title') === 'It stops & waits #1', 'the first line is the title');
const b = u.searchParams.get('body');
ok(b.includes('second line') && b.includes('nest-debug-1.zip') && b.includes('Version: 1.2.3') && b.includes('Pieces: 5'), 'text, package, version and counts');
ok(new URL(R.url('', info, '')).searchParams.get('body').includes('None.'), 'without text or package');
ok(R.url('é😀'.repeat(4000), info, 'x.zip').length <= 6000 && new URL(R.url('é😀'.repeat(4000), info, 'x.zip')).searchParams.get('body').includes('Version'), 'a long text is cut, the rest stays');
console.log(bad ? bad + ' FAILED' : 'report-issue: ok'); process.exit(bad ? 1 : 0);
