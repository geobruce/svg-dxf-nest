#!/usr/bin/env node
/* Records the film of the real app at the top of the manual: the kitchen drawings, from the drop to the export of all jobs.
 *   node tools/animations/app-video.js [--stills dir]    about five minutes; needs Chrome (CHROME) and ffmpeg (FFMPEG)
 * Writes docs/media/kitchen-run.mp4, .jpg (the picture before it plays) and .json (the steps with their times, shown under the film).
 * Unlike the animations of make.js this one shows the interface: run it again after a visible change. What is clicked is in `story`; buttons
 * are found by id, class or text key, so most changes need no edit. The drawings: debug/kitchen/*.dxf (or --kitchen dir), not in the repository. */
'use strict';
const fs = require('fs'), path = require('path'), { spawn } = require('child_process'), { open, sl } = require('./chrome');
const ROOT = path.join(__dirname, '..', '..'), OUT = path.join(ROOT, 'docs', 'media'), argv = process.argv.slice(2);
const val = (n) => { const i = argv.indexOf('--' + n); return i >= 0 ? argv[i + 1] : ''; };
const DIR = path.resolve(val('kitchen') || path.join(ROOT, 'debug', 'kitchen')), FPS = 15, W = 1600, H = 900, JOB_SECONDS = 4.5;

// the mouse pointer (a headless page has none), a ring at every click and the files that are being dragged
const POINTER = `if(!window.__p){const p=window.__p=document.createElement('div');p.id='filmPointer';p.style.cssText='position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;will-change:transform';
  p.innerHTML='<div class="f" style="position:absolute;left:14px;top:16px;display:none"></div><i style="position:absolute;left:-19px;top:-19px;width:38px;height:38px;border-radius:50%;border:4px solid #d0672c;box-sizing:border-box;opacity:0"></i><svg width="26" height="32" viewBox="0 0 13 16" style="position:absolute;left:0;top:0;filter:drop-shadow(0 1px 2px #0006)"><path d="M0 0v13l3.2-3 2.1 5 2.2-.9-2.1-4.9H10z" fill="#111" stroke="#fff"/></svg>';
  document.documentElement.append(p);}`;

(async () => {
  const files = fs.readdirSync(DIR).filter((f) => /\.dxf$/i.test(f)).sort().map((f) => path.join(DIR, f));
  if (!files.length) throw new Error('no drawings in ' + DIR);
  const c = await open({ root: ROOT }), film = [], steps = [];
  await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1.2, mobile: false });
  await c.go('/index.html', 'window.NestApp');
  await c.run(`localStorage.setItem('svgdxfnest.tourSeen','1');const t=document.getElementById('tourBack');if(t)t.hidden=true;${POINTER} return 1`);

  const grab = async () => Buffer.from((await c.send('Page.captureScreenshot', { format: 'jpeg', quality: 93 })).data, 'base64');
  const add = (img, n) => film.push({ img, n: n || 1 });
  const hold = async (s) => add(await grab(), Math.max(1, Math.round(s * FPS)));
  const step = (text) => steps.push({ frame: film.reduce((a, f) => a + f.n, 0), text });
  let poster = null, at = [W * 0.75, H * 0.8];
  const put = (x, y, ring) => c.run(`const p=window.__p;p.style.transform='translate(${x}px,${y}px)';const i=p.querySelector('i');i.style.opacity=${ring || 0};i.style.transform='scale(${1.5 - (ring || 0) * 0.8})';return 1`);
  const glide = async (x, y, s, each) => { const [a, b] = at, n = Math.max(3, Math.round((s || 0.6) * FPS)); for (let i = 1; i <= n; i++) { const k = i / n, e = k * k * (3 - 2 * k); at = [a + (x - a) * e, b + (y - b) * e]; await put(...at); await (each || ((u, v) => c.mouse('mouseMoved', u, v, { buttons: 0, button: 'none' })))(...at); add(await grab()); } };
  // the middle of a control: js that gives the element
  const find = async (js, wait) => { for (let i = 0; i < (wait || 40); i++) { const r = await c.run(`const T=(k)=>I18n.t(k),$=(s)=>document.querySelector(s),all=(s)=>[...document.querySelectorAll(s)],e=(${js});if(!e||e.disabled||!e.getClientRects().length)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.left+Math.min(r.width/2,140),r.top+r.height/2]`); if (r) return r; await sl(250); } throw new Error('not on the page: ' + js); };
  const press = async () => { await c.mouse('mousePressed', ...at); await c.mouse('mouseReleased', ...at); for (const r of [1, 0.7, 0.35, 0]) { await put(...at, r); add(await grab()); } };
  const click = async (js, s) => { await glide(...await find(js), s); await hold(0.25); await press(); };
  const type = async (js, text) => { await click(js); await c.run('document.activeElement.select();return 1'); for (const ch of text) { await c.send('Input.insertText', { text: ch }); add(await grab(), 3); } await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }); await hold(0.4); };
  const LABEL = (key) => `all('.io-jobset label').find(l=>l.offsetWidth&&l.textContent.startsWith(T('${key}').split('{')[0].trim()))?.querySelector('input')`;

  // ---------- the story ----------
  step(`Drop all ${files.length} drawings on the app at once`);
  await put(W + 40, H * 0.7); at = [W + 40, H * 0.7]; await hold(0.8);
  await c.run(`const f=window.__p.querySelector('.f');f.style.display='block';f.innerHTML=[0,1,2].map(i=>'<div style="position:absolute;left:'+(i*7)+'px;top:'+(i*7)+'px;width:58px;height:74px;border:2px solid #626d71;border-radius:6px;background:#fff;font:700 16px/74px system-ui;text-align:center;color:#626d71;box-shadow:0 2px 6px #0003">DXF</div>').join('')+'<div style="position:absolute;left:56px;top:72px;padding:1px 9px;border-radius:12px;background:#b4845f;color:#fff;font:700 15px/22px system-ui">${files.length}</div>';return 1`);
  const data = { items: [], files, dragOperationsMask: 1 }, drag = (type) => (x, y) => c.send('Input.dispatchDragEvent', { type, x, y, data });
  await drag('dragEnter')(W - 5, H * 0.7);
  await glide(...await find(`all('.drop-zone').find(e=>e.getClientRects().length)`), 1.4, (x, y) => drag('dragOver')(Math.min(x, W - 5), y)); await hold(0.4);
  await drag('drop')(...at); await c.run(`window.__p.querySelector('.f').style.display='none';return 1`);
  await find(`all('.io-opt')[0]`, 80); await sl(1500); await hold(1.2);

  step('Every drawing in its own preview: the outer line is the sheet, the shapes inside are the parts');
  await click(`all('.io-file-card')[5]`); await hold(0.8); await click(`all('.io-file-card')[9]`, 0.5); await hold(0.8);
  step('The app makes one job per material, from the file names');
  await click(`all('.io-opt')[0]`); await hold(1.2);
  step('Set the spacing once and use it for all jobs');
  await click(`all('.io-job summary')[0]`); await hold(0.6);
  await type(LABEL('io.job.spacing'), '8'); await type(LABEL('io.job.margin'), '10');
  await click(`all('.io-jobset .link').find(b=>b.offsetWidth&&b.textContent===T('io.job.all'))`); await hold(0.6);
  await click(`$('.io-use')`); await sl(1500); await hold(1);
  step('Four jobs, each with its own parts and sheets');
  for (const i of [1, 2, 3, 0]) { await click(`all('.job-card')[${i}].querySelector('button')`, 0.45); await sl(300); await hold(0.6); }
  step('Next: nesting. The sheets, with the parts around them');
  await click(`$('#btnToNest')`); await sl(800); await hold(1);

  step('Nest all jobs: one after the other (played faster than it runs)');
  await click(`all('.job-act button').find(b=>b.textContent===T('jobs.all'))`);
  await glide(W * 0.52, H * 0.93, 0.5);
  const t0 = Date.now(), perJob = []; let last = -1;
  for (;;) {
    const s = await c.run(`return {j:[...document.querySelectorAll('.job-card')].findIndex(e=>e.classList.contains('on')),run:!!NestApp.run}`);
    if (s.run) { if (s.j !== last) { perJob.push([]); last = s.j; } perJob[perJob.length - 1].push(await grab()); }
    else { await sl(1200); if (!await c.run('return !!NestApp.run')) break; }
    if (Date.now() - t0 > 480000) throw new Error('the jobs take too long');
    await sl(200);
  }
  const real = Math.round((Date.now() - t0) / 1000);
  // more pictures of the start of a job, where most happens
  for (const l of perJob) { const n = Math.min(l.length, Math.round(JOB_SECONDS * FPS)); for (let i = 0; i < n; i++) add(l[Math.round((l.length - 1) * Math.pow(n > 1 ? i / (n - 1) : 1, 1.6))]); }
  await hold(1.5);
  step('Look at the result of every job');
  for (const i of [0, 1, 2, 3]) { await click(`all('.job-card')[${i}].querySelector('button')`, 0.45); await sl(500); await hold(1.1); if (i === 2) poster = film[film.length - 1].img; }
  step('Compare and export: all jobs in one .zip, with a DXF and an SVG for each job');
  await c.run(`window.__dl=[];const cl=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download)window.__dl.push(this.download);else cl.call(this)};return 1`);
  await click(`$('#btnToExport')`); await sl(700); await hold(1.2);
  await click(`$('#btnExportJobs')`); await sl(2500); await hold(2.5);
  const got = await c.run(`return {files:window.__dl,jobs:[...document.querySelectorAll('.job-card')].map(e=>e.innerText.replace(/\\s+/g,' '))}`);
  await c.close();
  if (!got.files.some((f) => /\.zip$/.test(f))) throw new Error('nothing was exported');

  // ---------- the film ----------
  const total = film.reduce((a, f) => a + f.n, 0), still = val('stills');
  if (still) { fs.mkdirSync(still, { recursive: true }); let n = 0; film.forEach((f, i) => { if (f.n > 5) fs.writeFileSync(path.join(still, String(n++).padStart(3, '0') + '.jpg'), f.img); }); }
  fs.mkdirSync(OUT, { recursive: true });
  const p = spawn(process.env.FFMPEG || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'slow', '-crf', '25', '-tune', 'animation', '-vf', 'scale=in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p', '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-g', '45', '-movflags', '+faststart', '-an', path.join(OUT, 'kitchen-run.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, no) => { p.on('error', no); p.on('close', (k) => (k ? no(new Error('ffmpeg ' + k)) : ok())); });
  for (const f of film) for (let i = 0; i < f.n; i++) if (!p.stdin.write(f.img)) await new Promise((r) => p.stdin.once('drain', r));
  p.stdin.end(); await done;
  fs.writeFileSync(path.join(OUT, 'kitchen-run.jpg'), poster);
  fs.writeFileSync(path.join(OUT, 'kitchen-run.json'), JSON.stringify({ seconds: Math.round(total / FPS), nesting: real, steps: steps.map((s) => ({ t: +(s.frame / FPS).toFixed(1), text: s.text })) }, null, 1) + '\n');
  console.log(`kitchen-run.mp4: ${(total / FPS).toFixed(0)} s, ${Math.round(fs.statSync(path.join(OUT, 'kitchen-run.mp4')).size / 1024)} KB; nesting took ${real} s\n${got.jobs.join('\n')}\n${got.files.join()}`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
