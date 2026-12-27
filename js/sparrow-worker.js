/* Web worker: the sparrow strip packing solver (WebAssembly, lib/sparrow) on the job, next to the nesting workers.
 * Messages in:
 *   init {data}   the same data as nest-worker.js (types, sheets, cfg, counts): the engine that checks sparrow's layouts, and the
 *                 solver itself is loaded (the wasm file is fetched as bytes, so the server needs no wasm MIME type).
 *   solve {layout, seconds, seed, bestFitness, sheetQueue}   one run (see SparrowBridge.solve): sparrow gets the parts of the
 *                 job as a strip, the parts that lie in holes in `layout` travel with their host.
 *   solveSheet {layout, task, seconds, seed, bestFitness, sheetQueue}   one run for a job that needs several sheets (see
 *                 SparrowBridge.solveSheet): the units of one sheet of `layout` and a few more as a strip.
 *   solveStrip {layout, seconds, tries, seed, bestFitness, sheetQueue}   the strip method (SparrowBridge.solveStrip): all parts as one long
 *                 strip, cut off per sheet; answers with layout {result} (a whole layout) when one is complete
 *   solveRepeat {layout, t, si, n, seconds, seed, bestFitness, sheetQueue}   many copies of one part: how many fit on one sheet, and that sheet
 *                 repeated (SparrowBridge.solveRepeat); answers with layout {result}
 *   merge {cur, merge, sheetQueue}   a finished sheet into a layout that has changed meanwhile (SparrowBridge.mergeSheet)
 * Messages out: ready (the solver is loaded), improve {result} (a layout checked and adopted by the engine, better than
 * bestFitness, while the run goes on), sheet {result, merge} (the same for solveSheet: the whole layout, and what merge needs),
 * solved {info} (the run is over), merged {result} (the layout of merge, or null), failed {message} (no SIMD in this browser, a
 * file that did not load, input sparrow refuses: the app stops using sparrow for the run).
 * A run is synchronous, so the worker hears nothing while it runs: stopping means terminate(). */
importScripts('profiler.js', '../lib/clipper.js', 'geometry.js', 'minkowski.js', 'ga.js', 'polyomino.js', 'ring-pattern.js', 'offcut.js', 'nest-core.js', 'sparrow-bridge.js');
const post = self.postMessage.bind(self);
// the solver logs through postMessage ({type: 'solver-log'}): not wanted by the app
self.postMessage = (m, t) => { if (!(m && m.type === 'solver-log')) post(m, t); };
let core = null, job = null, wasm = null, loading = null;
async function load() {
  const mod = await import('../lib/sparrow/sparrow_web.js');
  const res = await fetch('../lib/sparrow/sparrow_web_bg.wasm');
  if (!res.ok) throw new Error('lib/sparrow/sparrow_web_bg.wasm: ' + res.status + ' ' + res.statusText);
  await mod.default({ module_or_path: await res.arrayBuffer() });
  return mod;
}
let profAt = 0;
const profTick = () => {
  if (!Profiler.enabled()) return;
  const now = Date.now();
  if (now - profAt > 2000) { profAt = now; post({ type: 'profile', data: Profiler.snapshot() }); }
};
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      if (m.data.debug) { Profiler.enable(); Profiler.reset(); SparrowBridge._profile(Profiler); }
      core = NestCore.create(m.data);
      const instances = [];
      (m.data.counts || []).forEach((n, t) => { for (let k = 0; k < n; k++) instances.push({ id: instances.length, t }); });
      job = { types: m.data.types, sheets: m.data.sheets, cfg: m.data.cfg, instances };
      loading = load();
      wasm = await loading;
      if (Profiler.enabled()) wasm = Object.assign({}, wasm, { run: Profiler.fn('sparrow.wasm.run (the solver)', wasm.run) }); // (the module object itself cannot be changed)
      post({ type: 'ready' });
    } else if (m.type === 'solve') {
      if (!wasm) wasm = await loading;
      post({ type: 'solved', info: SparrowBridge.solve(job, core, wasm, m, post) });
    } else if (m.type === 'solveSheet') {
      if (!wasm) wasm = await loading;
      post({ type: 'solved', info: SparrowBridge.solveSheet(job, core, wasm, m, post) });
    } else if (m.type === 'solveStrip') {
      if (!wasm) wasm = await loading;
      post({ type: 'solved', info: SparrowBridge.solveStrip(job, core, wasm, m, post) });
    } else if (m.type === 'solveAll') {
      if (!wasm) wasm = await loading;
      post({ type: 'solved', info: SparrowBridge.solveAll(job, core, wasm, m, post) });
    } else if (m.type === 'solveRepeat') {
      if (!wasm) wasm = await loading;
      post({ type: 'solved', info: SparrowBridge.solveRepeat(job, core, wasm, m, post) });
    } else if (m.type === 'merge') {
      post({ type: 'merged', result: SparrowBridge.mergeSheet(core, m) });
    }
  } catch (err) {
    post({ type: 'failed', message: String(err && err.message || err) });
  } finally { profTick(); }
};
