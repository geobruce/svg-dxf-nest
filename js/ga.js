/* Genetic algorithm over part order + rotation genes (same scheme as SVGnest/Deepnest). */
(function (root) {
  'use strict';
  function GA(instances, opts) {
    this.instances = instances;   // [{id, t, area}]
    this.nRot = Math.max(1, opts.rotations | 0);
    this.size = Math.max(2, opts.population | 0);
    this.mut = Math.max(0, Math.min(1, (opts.mutation || 10) / 100));
    this.generation = 0;
    const base = { order: instances.slice().sort((a, b) => b.area - a.area).map((i) => i.id), rot: {} };
    for (const i of instances) base.rot[i.id] = 0;
    this.population = [base];
    while (this.population.length < this.size) this.population.push(this.mutate(base, Math.max(this.mut, 0.3)));
  }
  GA.prototype.rand = function (n) { return Math.floor(Math.random() * n); };
  GA.prototype.clone = function (ind) { return { order: ind.order.slice(), rot: Object.assign({}, ind.rot) }; };
  GA.prototype.mutate = function (ind, rate) {
    const c = this.clone(ind);
    const r = rate === undefined ? this.mut : rate;
    for (let i = 0; i < c.order.length; i++) {
      if (Math.random() < r && i + 1 < c.order.length) { const t = c.order[i]; c.order[i] = c.order[i + 1]; c.order[i + 1] = t; }
      if (Math.random() < r && this.nRot > 1) c.rot[c.order[i]] = this.rand(this.nRot);
    }
    return c;
  };
  GA.prototype.mate = function (a, b) {
    const cut = Math.round(Math.min(Math.max(Math.random(), 0.1), 0.9) * (a.order.length - 1));
    const mk = (p, q) => {
      const head = p.order.slice(0, cut);
      const seen = new Set(head);
      const order = head.concat(q.order.filter((id) => !seen.has(id)));
      const rot = {};
      for (const id of order) rot[id] = seen.has(id) ? p.rot[id] : q.rot[id];
      return { order, rot };
    };
    return [mk(a, b), mk(b, a)];
  };
  GA.prototype.pick = function (exclude) {
    // rank-weighted roulette (population sorted best first)
    const pop = this.population.filter((p) => p !== exclude);
    const w = 1 / pop.length;
    let r = Math.random(), lower = 0, weight = 2 * w;
    for (let i = 0; i < pop.length; i++) {
      const upper = lower + weight;
      if (r > lower && r < upper) return pop[i];
      lower = upper;
      weight = Math.max(0, 2 * w * ((pop.length - i - 1) / pop.length));
    }
    return pop[0];
  };
  GA.prototype.next = function () {
    this.population.sort((a, b) => a.fitness - b.fitness);
    const np = [this.population[0]];
    while (np.length < this.size) {
      const a = this.pick(), b = this.pick(a);
      const kids = this.mate(a, b);
      np.push(this.mutate(kids[0]));
      if (np.length < this.size) np.push(this.mutate(kids[1]));
    }
    this.population = np;
    this.generation++;
  };
  root.GA = GA;
  if (typeof module !== 'undefined' && module.exports) module.exports = GA;
})(typeof self !== 'undefined' ? self : globalThis);
