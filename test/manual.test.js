/* The manual and the explanations under the mouse: every text exists in four languages, every animation and link in the manual exists. */
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert'), vm = require('vm');
const ROOT = path.join(__dirname, '..'), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const hints = read('js/hints.js'), texts = read('js/i18n/hints.js'), index = read('index.html');
const added = {}, I18n = { add: (l, o) => Object.assign(added[l] = added[l] || {}, o), t: (k) => k, apply() {}, lang: 'en' };
const ctx = { I18n, document: { documentElement: { dataset: { page: 'manual' } }, addEventListener() {} }, console, addEventListener() {} };
ctx.window = ctx.self = ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(texts, ctx); vm.runInContext(hints, ctx);
const langs = Object.keys(added); assert.deepStrictEqual(langs.slice().sort(), ['en', 'es', 'fr', 'nl']);
const keys = Object.values(ctx.Hints.TIPS).filter((k) => /^tip\./.test(k)); assert(keys.length > 30, 'there are explanations');
for (const l of langs) { for (const k of keys) assert(added[l][k], `${k} in ${l}`); assert.deepStrictEqual(Object.keys(added[l]).sort(), Object.keys(added.en).sort()); }
assert(index.includes('js/hints.js') && index.includes('js/i18n/hints.js') && index.includes('href="manual.html"'));

const man = read('manual.html'), ids = new Set([...man.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
for (const [, h] of man.matchAll(/href="#([^"]+)"/g)) assert(ids.has(h), 'chapter ' + h);
for (const [, f] of man.matchAll(/(?:src|srcset|href)="((?!https?:|#|\.\/)[^"]+)"/g)) assert(fs.existsSync(path.join(ROOT, f)), 'file ' + f);
const scenes = Object.keys(new Function(read('tools/animations/scenes.js') + ';return SCENES')()), used = [...man.matchAll(/data-name="([^"]+)"/g)].map((m) => m[1]);
assert.deepStrictEqual(used.slice().sort(), scenes.sort(), 'every animation is in the manual once');
assert(!man.includes('__Q__'));
for (const n of ['kitchen-run', 'how-it-works']) { const film = JSON.parse(read(`docs/media/${n}.json`)); assert(film.steps.length > 5 && film.steps.every((s, i) => s.text && s.t < film.seconds && (!i || s.t > film.steps[i - 1].t)), 'steps of the film'); assert(!/^\s*docs\/media\/\*\.mp4/m.test(read('.gitignore')) || read('.gitignore').includes(`!docs/media/${n}.mp4`), 'git ignores the film'); }
console.log('manual: ok', keys.length, 'explanations,', used.length, 'animations');
