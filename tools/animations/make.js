#!/usr/bin/env node
/* Makes the animations of the manual (docs/media/<name>.webp and a still <name>.jpg), in headless Chrome and with ffmpeg.
 *   node tools/animations/make.js                 all of them; nestings that are not recorded yet are made first
 *   node tools/animations/make.js holes lock      only these
 *   node tools/animations/make.js --fresh         record the nestings again (after a change of the nesting itself), about ten minutes
 *   node tools/animations/make.js --stills [dir]  only a few pictures of each scene, to look at
 *   node tools/animations/make.js --view          a page with a button per scene
 * What they show is in scenes.js, the nestings in record.js. Needs Chrome (CHROME) and ffmpeg (FFMPEG). The kitchen and the staircase are
 * drawings that are not in the repository: they are read from debug/kitchen/*.dxf (or --kitchen dir) and examples/staircase.zip; without
 * them the scenes that use them are skipped. Recordings are kept in debug/animations. */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const { open } = require('./chrome'), { RECORDINGS, record } = require('./record');
const ROOT = path.join(__dirname, '..', '..'), DATA = path.join(ROOT, 'debug', 'animations'), OUT = path.join(ROOT, 'docs', 'media');
const argv = process.argv.slice(2), has = (n) => argv.includes('--' + n), val = (n) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : ''; };
const FPS = 15, FFMPEG = process.env.FFMPEG || 'ffmpeg', LANES = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4)));
const KITCHEN = path.resolve(val('kitchen') || path.join(ROOT, 'debug', 'kitchen'));
const names = argv.filter((a, i) => !a.startsWith('--') && !['--kitchen', '--stills'].includes(argv[i - 1]));

function ffmpeg(args, frames) { return new Promise((ok, no) => { const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'ignore', 'inherit'] }); p.on('error', no); p.on('close', (c) => (c ? no(new Error('ffmpeg ' + c)) : ok())); p.stdin.on('error', () => {}); (async () => { for await (const f of frames) if (!p.stdin.write(f)) await new Promise((r) => p.stdin.once('drain', r)); p.stdin.end(); })().catch(no); }); }

(async () => {
  fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
  const scenes = new Function(fs.readFileSync(path.join(__dirname, 'scenes.js'), 'utf8') + ';return SCENES')();
  let list = names.length ? names : Object.keys(scenes);
  for (const n of list) if (!scenes[n]) throw new Error('no scene ' + n + ' (there are: ' + Object.keys(scenes).join(', ') + ')');
  // the nestings, one after the other: each uses all threads
  const need = [...new Set(list.flatMap((n) => scenes[n].data || []))].filter((n) => has('fresh') || !fs.existsSync(path.join(DATA, n + '.json')));
  if (need.length) {
    const dir = path.join(DATA, 'kitchen'); fs.mkdirSync(dir, { recursive: true });
    const dxf = fs.existsSync(KITCHEN) ? fs.readdirSync(KITCHEN).filter((f) => /\.dxf$/i.test(f)) : [];
    fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify(dxf)); for (const f of dxf) fs.copyFileSync(path.join(KITCHEN, f), path.join(dir, f));
    const c = await open({ root: ROOT, extra: { '/kitchen/': dir } });
    for (const n of need) {
      const t0 = Date.now();
      try { const d = await record(c, n); if (!d.frames.length || !d.parts.length) throw new Error('no layout'); fs.writeFileSync(path.join(DATA, n + '.json'), JSON.stringify(d)); console.log(`recorded ${n} (${Math.round((Date.now() - t0) / 1000)} s)`); } catch (e) { console.log(`NOT recorded: ${n}: ${e.message.slice(0, 200)}`); }
    }
    await c.close();
  }
  list = list.filter((n) => { const miss = (scenes[n].data || []).filter((d) => !fs.existsSync(path.join(DATA, d + '.json'))); if (miss.length) console.log(`skipped ${n}: no recording ${miss.join(', ')}`); return !miss.length; });
  // the pictures, a few scenes at the same time
  const extra = { '/data/': DATA }, queue = list.slice(); let bad = 0;
  if (has('view')) {
    const http = require('http'); http.createServer((q, r) => { const u = q.url.split('?')[0], f = u.startsWith('/data/') ? path.join(DATA, path.basename(u)) : path.join(__dirname, path.basename(u) || 'stage.html'); fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : 'text/html' }); r.end(d); }); }).listen(5520, '127.0.0.1', () => console.log('http://127.0.0.1:5520/stage.html'));
    return;
  }
  await Promise.all(Array.from({ length: Math.min(LANES, queue.length) }, async () => {
    const c = await open({ root: __dirname, extra, width: 960, height: 600 });
    await c.go('/stage.html', 'window.Stage||typeof Stage!=="undefined"');
    while (queue.length) {
      const n = queue.shift(), t0 = Date.now();
      try {
        const T = await c.run(`return Stage.open('${n}')`), shot = async (t) => Buffer.from(await c.run(`return Stage.shot('${n}',${t})`), 'base64');
        if (has('stills')) { const dir = path.resolve(val('stills') || path.join(DATA, 'stills')); fs.mkdirSync(dir, { recursive: true }); await ffmpeg(['-f', 'image2pipe', '-framerate', '1', '-i', '-', '-vf', 'scale=640:-1,tile=3x2', '-frames:v', '1', path.join(dir, n + '.png')], (async function* () { for (let i = 0; i < 6; i++) yield shot((T - 0.05) * (i + 0.4) / 6); })()); console.log(n); continue; }
        const N = Math.round(T * FPS), all = []; for (let i = 0; i < N; i++) all.push(await shot(i / FPS));
        await ffmpeg(['-f', 'image2pipe', '-framerate', String(FPS), '-i', '-', '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '62', '-compression_level', '5', '-loop', '0', '-an', path.join(OUT, n + '.webp')], all);
        await ffmpeg(['-f', 'image2pipe', '-i', '-', '-frames:v', '1', '-q:v', '4', path.join(OUT, n + '.jpg')], [await shot(scenes[n].poster || T - 1)]);
        console.log(`${n}: ${N} pictures, ${Math.round(fs.statSync(path.join(OUT, n + '.webp')).size / 1024)} KB, ${Math.round((Date.now() - t0) / 1000)} s`);
      } catch (e) { bad++; console.log(`FAIL ${n}: ${e.message.slice(0, 600)}`); }
    }
    await c.close();
  }));
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
