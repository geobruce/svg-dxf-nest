#!/usr/bin/env node
/* Makes the film "How the nesting works" of the manual: docs/media/how-it-works.mp4, .jpg and .json (its chapters).
 *   node tools/animations/explain-video.js               the film, about a minute
 *   node tools/animations/explain-video.js --stills dir  a picture every two seconds, to look at
 * What it shows is in explain.js, the worked example in explain-data.json (explain-data.js), the staircase in debug/animations/stairs.json (make.js). */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process'), { open } = require('./chrome');
const ROOT = path.join(__dirname, '..', '..'), OUT = path.join(ROOT, 'docs', 'media'), i = process.argv.indexOf('--stills'), STILLS = i > 0 ? process.argv[i + 1] : '', FPS = 20, POSTER = 85;
(async () => {
  const lanes = Math.max(1, Math.min(6, Math.floor(os.cpus().length / 3))), tabs = await Promise.all(Array.from({ length: lanes }, async () => { const c = await open({ root: __dirname, extra: { '/data/': path.join(ROOT, 'debug', 'animations') } }); await c.go('/explain.html', 'typeof Stage!=="undefined"&&Stage.explain'); c.info = await c.run('return Stage.explain()'); return c; }));
  const info = tabs[0].info, shot = async (c, t) => Buffer.from(await c.run(`Stage.frame('explain',${t});return C.toDataURL('image/jpeg',0.95).slice(23)`), 'base64');
  if (STILLS) { fs.mkdirSync(STILLS, { recursive: true }); const T = []; for (let t = 1; t < info.seconds; t += 2) T.push(t); await Promise.all(tabs.map(async (c) => { while (T.length) { const t = T.shift(); fs.writeFileSync(path.join(STILLS, String(t).padStart(3, '0') + '.jpg'), await shot(c, t)); } })); }
  else {
    const N = Math.round(info.seconds * FPS), p = spawn(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-vf', 'scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264', '-preset', 'slow', '-crf', '29', '-tune', 'animation', '-g', '80', '-movflags', '+faststart', '-an', path.join(OUT, 'how-it-works.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((ok, no) => { p.on('error', no); p.on('close', (k) => (k ? no(new Error('ffmpeg ' + k)) : ok())); }), ready = new Map(); let next = 0, out = 0;
    const flush = async () => { while (ready.has(out)) { const b = ready.get(out); ready.delete(out++); if (!p.stdin.write(b)) await new Promise((r) => p.stdin.once('drain', r)); } }; let chain = Promise.resolve();
    await Promise.all(tabs.map(async (c) => { while (next < N) { const n = next++; ready.set(n, await shot(c, n / FPS)); chain = chain.then(flush); if (ready.size > 60) await chain; } })); await chain; await flush(); p.stdin.end(); await done;
    fs.writeFileSync(path.join(OUT, 'how-it-works.jpg'), await shot(tabs[0], POSTER)); fs.writeFileSync(path.join(OUT, 'how-it-works.json'), JSON.stringify({ seconds: info.seconds, steps: info.chapters }, null, 1) + '\n');
    console.log(`how-it-works.mp4: ${info.seconds} s, ${Math.round(fs.statSync(path.join(OUT, 'how-it-works.mp4')).size / 1024)} KB`);
  }
  await Promise.all(tabs.map((c) => c.close())); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
