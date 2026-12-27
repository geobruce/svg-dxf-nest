/* Web worker: fills the sheets of a finished layout up with filler parts (js/filler.js).
 * In: init {data: {types, sheets, cfg}}; gaps {si, list, fillers, ver}: fillers in the open space; more {si, list, t, k, seed, ...}: k more of filler t, all
 * parts free to move. Out: filled {kind, list (or null), pack (this sheet can be packed again), ratio, t, k, ver}, failed {message}. */
importScripts('profiler.js', '../lib/clipper.js', 'geometry.js', 'minkowski.js', 'ga.js', 'polyomino.js', 'ring-pattern.js', 'offcut.js', 'nest-core.js', 'sparrow-bridge.js', 'locks.js', 'filler.js');
const post = self.postMessage.bind(self);
self.postMessage = (m, t) => { if (!(m && m.type === 'solver-log')) post(m, t); }; // (the solver logs through postMessage)
let F = null, ready = null;
async function init(data) {
  let wasm = null;
  try { // (without sparrow only the open space is filled)
    wasm = await import('../lib/sparrow/sparrow_web.js');
    const res = await fetch('../lib/sparrow/sparrow_web_bg.wasm');
    if (!res.ok) throw new Error(res.status);
    await wasm.default({ module_or_path: await res.arrayBuffer() });
  } catch (e) { wasm = null; }
  F = Filler.create(data, wasm);
}
self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === 'init') { ready = init(m.data); await ready; return; }
    await ready;
    if (m.type === 'gaps') post({ type: 'filled', kind: 'gaps', list: F.gaps(m.si, m.list, m.fillers), pack: F.canPack(m.si), ver: m.ver });
    else {
      const r = F.more(m.si, m.list, m.t, m.k, m);
      post({ type: 'filled', kind: 'more', list: r.list ? F.gaps(m.si, r.list, m.fillers, 1000) : null, ratio: r.ratio, t: m.t, k: m.k, ver: m.ver });
    }
  } catch (err) { post({ type: 'failed', message: String(err && err.message || err) }); }
};
