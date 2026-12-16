/* Web worker: evaluates GA individuals (part order + rotations) into a nested layout. */
importScripts('../lib/clipper.js', 'geometry.js', 'nest-core.js');
let core = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    core = NestCore.create(m.data);
    self.postMessage({ type: 'ready' });
  } else if (m.type === 'eval') {
    const t0 = performance.now();
    try {
      const onPartial = m.live ? (layout) => self.postMessage({ type: 'partial', job: m.job, layout }) : null;
      const result = core.evaluate(m.order, m.sheetQueue, onPartial);
      result.ms = performance.now() - t0;
      self.postMessage({ type: 'result', job: m.job, result });
    } catch (err) {
      self.postMessage({ type: 'error', job: m.job, message: String(err && err.stack || err) });
    }
  } else if (m.type === 'compact') {
    try {
      const onImprove = (r) => self.postMessage({ type: 'improve', job: m.job, result: r });
      const result = core.compact(m.layout, m.sheetQueue, m.budget, onImprove);
      self.postMessage({ type: 'compacted', job: m.job, result });
    } catch (err) {
      self.postMessage({ type: 'compacted', job: m.job, error: String(err && err.stack || err) });
    }
  }
};
