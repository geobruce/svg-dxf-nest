/* Benchmark of the nesting settings, in the real app in a headless browser. Runs fully offline:
 * Node 22+ and an installed Edge or Chrome, no packages.
 *
 *   node benchmark/benchmark.js                 every setting, 3 runs each (about 40 minutes at 30 s per run)
 *   node benchmark/benchmark.js --repeats 1     one run each (about 14 minutes; with --seconds 20 about 10)
 *   node benchmark/benchmark.js --only defaults,rotations-8
 *   node benchmark/benchmark.js --combos --seconds 20   find the fastest combination (about 45 minutes):
 *       round 1: every on/off combination of FACTORS, --repeats runs (3) each
 *       round 2: the 4 best with 8 and 16 threads, --final-repeats runs (8) each
 *   node benchmark/benchmark.js --report <dir>  rebuild report.md from <dir>/results.json
 *   other: --seconds 30  --sheet 200x400 (width x height, mm)  --sheets 2  --copies 2
 *          --browser <path>  --headed  --list
 *
 * Job: meccano.dxf imported `copies` times on `sheets` plain sheets. Per run: the time until the
 * best layout has every part on ONE sheet, a screenshot at 10 s and at the end, and the material
 * use at the end. Results go to benchmark/results-<date>/ (report.md, results.json, shots/).
 * Keep the computer otherwise idle: other load changes the times. */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..');

/* ---------- options ---------- */
const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i < 0 ? def : argv[i + 1]; };
const has = (name) => argv.includes('--' + name);
const [SHEET_W, SHEET_H] = opt('sheet', '200x400').split('x').map(Number);
const JOB = { file: 'meccano.dxf', copies: +opt('copies', 2), sheets: +opt('sheets', 2), w: SHEET_W, h: SHEET_H, seconds: +opt('seconds', 30) };
const REPEATS = +opt('repeats', 3);
const SHOT_AT = 10; // s; the second screenshot is taken at the end

/* ---------- the settings ---------- */
// every run sets all of these, so nothing depends on the app's stored settings. These were the app's
// defaults when the first benchmark was made; kept, so new results can be compared with old ones.
const BASE = {
  units: 'mm', spacing: 2, margin: 2, keepoutGap: null, rotations: 4, placement: 'gravity', trueShape: true, partInPart: true,
  allRotations: false, workers: Math.max(1, Math.min(os.cpus().length - 1, 8)), population: 10, mutation: 10, tolerance: 0.3,
  svgUnits: '0.2645833333', merge: true, live: true, snug: true, sets: true, preRotate: true, seedDrawn: true,
  largestFirst: false, edgeAlign: true, edgeMatch: false, allowMirror: false, cutMode: 'off',
};
const C = (name, group, set, what) => ({ name, group, set, what });
const many = Math.max(1, Math.min(64, os.cpus().length - 1));
const CONFIGS = [
  C('defaults', 'baseline', {}, `The baseline: ${BASE.workers} threads, 4 rotations, gravity left, true shape, tolerance 0.3 mm.`),
  C('placement-top', 'placement', { placement: 'gravity-y' }, 'Gravity top instead of gravity left.'),
  C('placement-box', 'placement', { placement: 'box' }, 'Smallest box instead of gravity left.'),
  C('rotations-1', 'rotations', { rotations: 1 }, 'No rotation.'),
  C('rotations-2', 'rotations', { rotations: 2 }, '0 and 180 degrees only.'),
  C('rotations-8', 'rotations', { rotations: 8 }, 'Every 45 degrees.'),
  C('threads-1', 'threads', { workers: 1 }, '1 worker thread.'),
  C('threads-4', 'threads', { workers: 4 }, '4 worker threads.'),
  C('threads-16', 'threads', { workers: 16 }, '16 worker threads.'),
  C(`threads-${many}`, 'threads', { workers: many }, `${many} worker threads (logical cores minus one).`),
  C('tolerance-0.05', 'tolerance', { tolerance: 0.05 }, 'Fine curves: tolerance 0.05 mm.'),
  C('tolerance-1', 'tolerance', { tolerance: 1 }, 'Coarse curves: tolerance 1 mm.'),
  C('no-part-in-part', 'partInPart', { partInPart: false }, '"Nest parts inside holes" off.'),
  C('bounding-boxes', 'trueShape', { trueShape: false }, '"True-shape nesting" off: parts are rectangles.'),
  C('no-snug', 'snug', { snug: false }, '"Prefer snug fits" off.'),
  C('no-sets', 'sets', { sets: false }, 'Pairing parts into sets off.'),
  C('no-edge-align', 'edgeAlign', { edgeAlign: false }, '"Align part edges to the rotation steps" off.'),
  C('no-pre-rotate', 'preRotate', { preRotate: false }, '"Also try parts turned to their smallest box" off.'),
  C('no-seed-drawn', 'seedDrawn', { seedDrawn: false }, '"Start from the layout as drawn" off.'),
  C('edge-match', 'edgeMatch', { edgeMatch: true }, '"Turn parts to match edges of placed parts" on.'),
  C('all-rotations', 'allRotations', { allRotations: true }, '"Try every rotation per part" on.'),
  C('largest-first', 'largestFirst', { largestFirst: true }, '"Largest parts first" (fixed order) on.'),
  C('population-4', 'population', { population: 4 }, 'Population 4.'),
  C('population-30', 'population', { population: 30 }, 'Population 30.'),
  C('no-live-view', 'live', { live: false }, '"Show placement live" off.'),
];

// --combos: the changes that were fastest on their own, in every combination
const FACTORS = [
  { key: 'live', name: 'live', label: 'Show placement live' },
  { key: 'seedDrawn', name: 'drawn', label: 'Start from the layout as drawn' },
  { key: 'sets', name: 'sets', label: 'Pair parts into sets' },
  { key: 'snug', name: 'snug', label: 'Prefer snug fits' },
];
const FINAL_THREADS = [8, 16];
const offName = (set) => FACTORS.filter((f) => set[f.key] === false).map((f) => f.name + '-off').join('+') || 'all-on';
const offText = (set) => FACTORS.filter((f) => set[f.key] === false).map((f) => '"' + f.label + '" off').join(', ') || 'all four on (the baseline)';

/* ---------- local web server and browser ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
function serve() {
  const srv = http.createServer((q, r) => {
    const rel = decodeURIComponent(q.url.split('?')[0]).replace(/^\/$/, '/index.html');
    const f = path.join(ROOT, rel);
    if (!f.startsWith(ROOT + path.sep)) { r.statusCode = 403; return r.end(); }
    fs.readFile(f, (e, d) => {
      if (e) { r.statusCode = 404; return r.end(); }
      r.setHeader('content-type', MIME[path.extname(f)] || 'text/plain; charset=utf-8');
      r.end(d);
    });
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res(srv)));
}

function findBrowser() {
  const env = process.env;
  const list = [opt('browser'), env.BROWSER_PATH];
  for (const dir of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA]) {
    if (dir) list.push(path.join(dir, 'Microsoft/Edge/Application/msedge.exe'), path.join(dir, 'Google/Chrome/Application/chrome.exe'));
  }
  list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  const found = list.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('No Edge or Chrome found; pass --browser <path>');
  return found;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// a browser with a new, empty profile, driven over the DevTools protocol
async function openBrowser(exe) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-bench-'));
  const args = ['--remote-debugging-port=0', '--user-data-dir=' + profile, '--window-size=1400,900', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', // nothing outside this computer can be reached
    'about:blank'];
  if (!has('headed')) args.unshift('--headless=new');
  const proc = cp.spawn(exe, args, { stdio: 'ignore' });
  const close = async () => {
    const gone = new Promise((r) => proc.once('exit', r));
    if (proc.exitCode === null) { proc.kill(); await Promise.race([gone, wait(5000)]); }
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { /* left in the temp folder */ }
  };
  try {
    let page;
    for (let i = 0; i < 100 && !page; i++) {
      await wait(100);
      try {
        const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
        page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
      } catch (e) { /* not up yet */ }
    }
    if (!page) throw new Error('the browser did not start');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('cannot connect to the browser')); });
    let id = 0;
    const pending = new Map(), errors = [];
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) { const p = pending.get(d.id); pending.delete(d.id); if (d.error) p.rej(new Error(d.error.message)); else p.res(d.result); }
      else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    };
    const send = (method, params = {}) => new Promise((res, rej) => { pending.set(++id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
    const run = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const until = async (expression, what) => {
      for (let i = 0; i < 200; i++) { if (await run(expression)) return; await wait(50); }
      throw new Error('timed out waiting for ' + what);
    };
    const shot = async (file) => fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    return { send, run, until, shot, errors, close: async () => { ws.close(); await close(); } };
  } catch (e) { await close(); throw e; }
}

/* ---------- one run ---------- */
async function measure(exe, url, cfg, shot10, shotEnd) {
  const b = await openBrowser(exe);
  try {
    const settings = Object.assign({}, BASE, cfg.set);
    const sheets = [{ id: 'r1', w: JOB.w, h: JOB.h, qty: JOB.sheets, grain: null, koMode: 'none' }];
    await b.send('Runtime.enable');
    await b.send('Page.enable');
    await b.send('Page.navigate', { url });
    await b.until('!!window.NestApp', 'the app');
    const pieces = await b.run(`(async () => {
      I18n.set('en');
      document.querySelector('#modeToggle [data-mode=advanced]').click();
      Object.assign(NestApp.settings, ${JSON.stringify(settings)});
      NestApp.setSheets(${JSON.stringify(sheets)});
      const text = await (await fetch('examples/${JOB.file}')).text();
      for (let i = 0; i < ${JOB.copies}; i++) NestApp.importText('${JOB.file}', text);
      NestApp.renderLists();
      NestApp.commit('benchmark');
      document.getElementById('sn3').click(); // the nest screen
      document.getElementById('toast').hidden = true;
      // the panels over the drawing would hide parts in the screenshots
      document.head.insertAdjacentHTML('beforeend', '<style>#stats, #progChart, #toast { display: none !important }</style>');
      return NestApp.items().reduce((n, x) => n + x.qty, 0);
    })()`);
    await wait(500);
    // timed inside the page, so talking to the browser does not count
    await b.run(`(() => {
      const bench = window.__bench = { first: null, fit: null };
      const t0 = performance.now();
      NestApp.start();
      bench.t0 = t0;
      const timer = setInterval(() => {
        const best = NestApp.best;
        if (!best) return;
        const t = (performance.now() - t0) / 1000;
        if (bench.first === null) bench.first = t;
        if (!best.layout.unplaced.length && best.layout.sheets.length === 1) { bench.fit = t; clearInterval(timer); }
      }, 10);
    })()`);
    const elapsed = async () => (await b.run('(performance.now() - __bench.t0) / 1000'));
    const sleepTo = async (s) => wait(Math.max(0, (s - await elapsed()) * 1000));
    if (JOB.seconds > SHOT_AT) { await sleepTo(SHOT_AT); await b.shot(shot10); }
    await sleepTo(JOB.seconds);
    const r = await b.run(`(() => {
      const best = NestApp.best, l = best && best.layout;
      return {
        first: __bench.first, fit: __bench.fit,
        util: parseFloat(document.getElementById('stUtil').textContent) || null,
        tried: +document.getElementById('stEval').textContent,
        sheetsUsed: l ? l.sheets.length : null,
        unplaced: l ? l.unplaced.length : null,
        onFirst: l && l.sheets.length ? l.sheets[0].placements.length : 0,
        boxes: l ? l.sheets.map((s) => ({ w: s.bbMM.maxX, h: s.bbMM.maxY })) : [],
        area: l ? l.sheets.reduce((a, s) => a + s.placements.reduce((q, p) => q + best.lookup.part(p.t).area, 0), 0) : 0,
      };
    })()`);
    await b.shot(shotEnd);
    await b.run('NestApp.pause()');
    return Object.assign(r, { left: pieces - r.onFirst, pieces, errors: b.errors.slice() });
  } finally { await b.close(); }
}

/* ---------- report ---------- */
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function stats(entry) {
  const runs = entry.runs.filter((r) => !r.failed);
  const fit = median(runs.map((r) => (r.fit === null ? Infinity : r.fit))); // a run that never fits counts as the slowest
  // part area / the rectangle around everything on each used sheet: comparable across placement modes
  const box = runs.map((r) => { const a = r.boxes.reduce((s, x) => s + x.w * x.h, 0); return a ? (100 * r.area) / a : null; }).filter((v) => v !== null);
  return {
    name: entry.name, group: entry.group, what: entry.what, set: entry.set, runs: entry.runs,
    fit: runs.length ? fit : null, fits: runs.filter((r) => r.fit !== null).length, n: runs.length,
    util: median(runs.map((r) => r.util).filter((v) => v !== null)),
    box: median(box), left: median(runs.map((r) => r.left)), tried: median(runs.map((r) => r.tried)),
  };
}
const secs = (v) => (v === null ? '–' : v === Infinity ? `not in ${JOB.seconds} s` : v.toFixed(2) + ' s');
const pct = (v) => (v === null ? '–' : v.toFixed(1) + '%');
const byTime = (a, b) => ((a.fit ?? Infinity) === (b.fit ?? Infinity) ? 0 : (a.fit ?? Infinity) < (b.fit ?? Infinity) ? -1 : 1) || (a.left ?? Infinity) - (b.left ?? Infinity) || (b.util ?? 0) - (a.util ?? 0);

function report(dir) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  Object.assign(JOB, data.job);
  if (data.mode === 'combos') return reportCombos(dir, data);
  const all = data.configs.map(stats);
  const ranked = all.filter((s) => s.n).sort(byTime);
  const base = all.find((s) => s.name === 'defaults');
  const L = [];
  const table = (rows) => {
    L.push(`| Setting | Time to fit on 1 sheet | Runs that fit | Pieces not on sheet 1 | Material use at ${JOB.seconds} s | Box use at ${JOB.seconds} s | Layouts tried |`);
    L.push('|---|---:|---:|---:|---:|---:|---:|');
    for (const s of rows) L.push(`| ${s.name} | ${secs(s.fit)} | ${s.fits}/${s.n} | ${s.left ?? '–'} | ${pct(s.util)} | ${pct(s.box)} | ${s.tried === null ? '–' : Math.round(s.tried)} |`);
    L.push('');
  };
  L.push('# Nesting settings benchmark', '');
  L.push(`**Job:** ${JOB.file} imported ${JOB.copies} times (${data.pieces} pieces) on ${JOB.sheets} sheets of ${JOB.w} × ${JOB.h} mm (width × height), spacing ${BASE.spacing} mm, edge margin ${BASE.margin} mm.  `);
  L.push(`**Computer:** ${data.machine}, headless browser. ${data.date}.  `);
  L.push(`**Method:** each setting differs from \`defaults\` in one thing. Every run uses a fresh browser and lasts ${JOB.seconds} s. Times and percentages are medians over the runs.`, '');
  L.push('- **Time to fit**: from Start until the best layout has every piece on one sheet.');
  L.push(`- **Pieces not on sheet 1**: how many pieces were still on another sheet after ${JOB.seconds} s (0 = everything fits). It separates settings that never fit.`);
  L.push('- **Material use**: the figure the app shows. On the last sheet it counts only the used length in the gravity direction (for "smallest box": the used corner), so it is not comparable between placement modes.');
  L.push('- **Box use**: part area divided by the rectangle around the placed parts. Calculated the same way for every setting.', '');
  const notes = path.join(dir, 'notes.md');
  if (fs.existsSync(notes)) L.push(fs.readFileSync(notes, 'utf8').trim(), '');

  L.push('## Ranking: fastest to fit on one sheet', '');
  table(ranked);
  L.push(`## Best material use after ${JOB.seconds} s`, '');
  table(ranked.slice().sort((a, b) => (b.box ?? 0) - (a.box ?? 0)).slice(0, 8));

  if (base && base.n && Number.isFinite(base.fit)) { // without a time for the defaults there is nothing to compare with
    const rel = ranked.filter((s) => s !== base && s.group !== 'combined');
    // a difference under 20% is within the run-to-run scatter of a random search
    const faster = rel.filter((s) => s.fit < base.fit * 0.8), slower = rel.filter((s) => s.fit > base.fit * 1.25);
    const list = (a) => (a.length ? a.map((s) => `${s.name} (${secs(s.fit)})`).join(', ') : 'none');
    L.push('## Compared with the defaults', '');
    L.push(`Defaults: ${secs(base.fit)}.`, '');
    L.push(`- **Faster** (20% or more): ${list(faster)}`);
    L.push(`- **About the same**: ${list(rel.filter((s) => !faster.includes(s) && !slower.includes(s)))}`);
    L.push(`- **Slower** (25% or more): ${list(slower)}`, '');
  }

  L.push('## The settings and their screenshots', '');
  for (const s of all) {
    L.push(`### ${s.name}`, '');
    L.push(s.what, '');
    L.push(`Changed: \`${JSON.stringify(s.set)}\`  `);
    L.push(`Time to fit per run: ${s.runs.map((r) => (r.failed ? 'failed' : secs(r.fit === null ? Infinity : r.fit))).join(', ')}. Material use ${pct(s.util)}.`, '');
    const first = s.runs.find((r) => !r.failed);
    if (first) {
      const img = (f, label) => (fs.existsSync(path.join(dir, 'shots', f)) ? `<td><img src="shots/${f}" width="420" alt="${s.name} ${label}"><br>${label}</td>` : '');
      L.push(`<table><tr>${img(first.shot10, `${SHOT_AT} s`)}${img(first.shotEnd, `${JOB.seconds} s`)}</tr></table>`, '');
    }
  }
  fs.writeFileSync(path.join(dir, 'report.md'), L.join('\n'));
  return path.join(dir, 'report.md');
}

// fastest first: fewest runs that miss, then the median time, then material use
const rankCombos = (a, b) => (a.n - a.fits) / a.n - (b.n - b.fits) / b.n || byTime(a, b);

function reportCombos(dir, data) {
  const stage = (k) => data.configs.filter((c) => c.stage === k).map((c) => Object.assign(stats(c), { threads: c.set.workers }));
  const first = stage(1), last = stage(2).filter((x) => x.n).sort(rankCombos);
  const worst = (x) => Math.max(...x.runs.filter((r) => !r.failed).map((r) => (r.fit === null ? Infinity : r.fit)));
  const L = ['# Fastest combination of settings', ''];
  L.push(`**Job:** ${JOB.file} imported ${JOB.copies} times (${data.pieces} pieces) on ${JOB.sheets} sheets of ${JOB.w} × ${JOB.h} mm, spacing ${BASE.spacing} mm, edge margin ${BASE.margin} mm.  `);
  L.push(`**Computer:** ${data.machine}, headless browser. ${data.date}. Every run lasts ${JOB.seconds} s.`, '');
  L.push('Ranked by: fewest runs that miss, then median time to fit everything on one sheet, then material use.', '');
  const table = (rows) => {
    L.push('| Switched off | Threads | Runs that fit | Median time to fit | Slowest run | Material use |', '|---|---:|---:|---:|---:|---:|');
    for (const x of rows) L.push(`| ${offName(x.set)} | ${x.threads} | ${x.fits}/${x.n} | ${secs(x.fit)} | ${secs(worst(x))} | ${pct(x.util)} |`);
    L.push('');
  };
  if (last.length) {
    const w = last[0];
    L.push('## Winner', '', `**${offText(w.set)}, ${w.threads} threads**: median ${secs(w.fit)}, fits in ${w.fits} of ${w.n} runs, material use ${pct(w.util)}.`, '');
    const notes = path.join(dir, 'notes.md');
    if (fs.existsSync(notes)) L.push(fs.readFileSync(notes, 'utf8').trim(), '');
    L.push('## Round 2: the finalists', '');
    table(last);
  }
  L.push('## What each setting does on average (round 1)', '');
  L.push('All round 1 runs with the setting on against all with it off.', '');
  L.push('| Setting | On: median time | On: runs that fit | Off: median time | Off: runs that fit |', '|---|---:|---:|---:|---:|');
  for (const f of FACTORS) {
    const cell = (on) => {
      const runs = first.filter((x) => x.set[f.key] === on).flatMap((x) => x.runs).filter((r) => !r.failed);
      return runs.length ? `${secs(median(runs.map((r) => (r.fit === null ? Infinity : r.fit))))} | ${runs.filter((r) => r.fit !== null).length}/${runs.length}` : '– | –';
    };
    L.push(`| ${f.label} | ${cell(true)} | ${cell(false)} |`);
  }
  L.push('', '## Round 1: every combination', '');
  table(first.filter((x) => x.n).sort(rankCombos));
  L.push('## Screenshots of the finalists (first run)', '');
  for (const x of last) {
    const r = x.runs.find((q) => !q.failed);
    const img = (p, label) => (fs.existsSync(path.join(dir, 'shots', p)) ? `<td><img src="shots/${p}" width="420" alt="${label}"><br>${label}</td>` : '');
    L.push(`### ${offName(x.set)}, ${x.threads} threads`, '', `<table><tr>${img(r.shot10, SHOT_AT + ' s')}${img(r.shotEnd, JOB.seconds + ' s')}</tr></table>`, '');
  }
  fs.writeFileSync(path.join(dir, 'report.md'), L.join('\n'));
  return path.join(dir, 'report.md');
}

async function findCombination(data, bench, dir) {
  const finalRepeats = +opt('final-repeats', 8);
  const combos = [];
  for (let m = 0; m < 1 << FACTORS.length; m++) {
    const set = { workers: FINAL_THREADS[0] };
    FACTORS.forEach((f, i) => { set[f.key] = !(m & (1 << i)); });
    combos.push(Object.assign(C(offName(set), 'round1', set, offText(set)), { stage: 1 }));
  }
  console.log(`round 1: ${combos.length} combinations x ${REPEATS} runs`);
  await bench(combos, REPEATS);
  const top = data.configs.map((c) => Object.assign(stats(c), { threads: c.set.workers })).filter((x) => x.n).sort(rankCombos).slice(0, 4).map((x) => x.set);
  if (!top.some((t) => offName(t) === 'all-on')) top.push(combos[0].set); // the defaults, as the reference
  const finals = [];
  for (const set of top) for (const workers of FINAL_THREADS) {
    finals.push(Object.assign(C(`${offName(set)}+${workers}t`, 'round2', Object.assign({}, set, { workers }), offText(set)), { stage: 2 }));
  }
  console.log(`round 2: ${finals.length} finalists x ${finalRepeats} runs, about ${Math.ceil(finals.length * finalRepeats * (JOB.seconds + 3) / 60)} minutes`);
  await bench(finals, finalRepeats);
}

/* ---------- main ---------- */
// every setting that was clearly faster than the defaults, together (the best one per group)
function combined(data) {
  const all = data.configs.map(stats);
  const base = all.find((s) => s.name === 'defaults');
  if (!base || !base.n || !Number.isFinite(base.fit)) return null;
  const best = new Map();
  for (const s of all.slice().sort(byTime)) if (s.group !== 'baseline' && s.fits === s.n && s.n && s.fit < base.fit * 0.8 && !best.has(s.group)) best.set(s.group, s);
  if (best.size < 2) return null;
  const set = Object.assign({}, ...[...best.values()].map((s) => s.set));
  return C('combined-fastest', 'combined', set, `Every change that was faster on its own, together: ${[...best.values()].map((s) => s.name).join(' + ')}.`);
}

async function main() {
  if (has('report')) { console.log('wrote', report(path.resolve(opt('report')))); return; }
  if (has('list')) { for (const c of CONFIGS) console.log(c.name.padEnd(18), c.what); return; }
  if (typeof WebSocket === 'undefined') throw new Error('Node 22 or newer is needed');
  const only = opt('only');
  const configs = only ? CONFIGS.filter((c) => only.split(',').includes(c.name)) : CONFIGS;
  if (!configs.length) throw new Error('no setting matches --only; see --list');
  const exe = findBrowser();
  const srv = await serve();
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const d = new Date(), two = (n) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const dir = path.join(__dirname, `${has('combos') ? 'combos' : 'results'}-${date}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  const data = { job: JOB, date, machine: `${os.cpus()[0].model.trim()}, ${os.cpus().length} logical cores, ${os.type()} ${os.release()}`, pieces: null, mode: has('combos') ? 'combos' : 'single', configs: [] };
  if (!has('combos')) console.log(`${configs.length} settings x ${REPEATS} runs, about ${Math.ceil(configs.length * REPEATS * (JOB.seconds + 3) / 60)} minutes -> ${dir}`);

  const bench = async (list, repeats = REPEATS) => {
    const entries = list.map((c) => Object.assign({}, c, { runs: [] }));
    data.configs.push(...entries);
    // round by round, so a slow spell of the computer does not hit one setting only
    for (let k = 1; k <= repeats; k++) for (const e of entries) {
      const stem = `${e.stage ? 'round' + e.stage + '-' : ''}${e.name}-run${k}`, shot10 = `${stem}-${SHOT_AT}s.png`, shotEnd = `${stem}-${JOB.seconds}s.png`;
      let r;
      try {
        r = await measure(exe, url, e, path.join(dir, 'shots', shot10), path.join(dir, 'shots', shotEnd));
        data.pieces = r.pieces;
        console.log(`run ${k}/${repeats}  ${e.name.padEnd(34)} fit ${secs(r.fit === null ? Infinity : r.fit).padEnd(12)} left ${String(r.left).padEnd(3)} use ${pct(r.util)}${r.errors.length ? '  PAGE ERRORS: ' + r.errors[0] : ''}`);
      } catch (err) {
        r = { failed: String(err.message || err) };
        console.log(`run ${k}/${repeats}  ${e.name.padEnd(34)} FAILED: ${r.failed}`);
      }
      e.runs.push(Object.assign(r, { shot10, shotEnd }));
      fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(data, null, 1)); // kept if interrupted
    }
  };
  try {
    if (has('combos')) await findCombination(data, bench, dir);
    else {
      await bench(configs);
      const c = !only && combined(data);
      if (c) await bench([c]);
    }
  } finally { srv.close(); }
  console.log('wrote', report(dir));
}

main().catch((e) => { console.error(e.message || e); process.exitCode = 1; });
