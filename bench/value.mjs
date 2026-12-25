/**
 * What is weighing carbon actually worth?
 *
 *   node bench/value.mjs [days=24]
 *
 * Many different made-up order books on the real Jamshedpur road network. Each
 * day is planned twice by the same solver: for cost alone, and with
 * CarbonRoute's weights. The fair opponent is the cost-only optimiser, not a
 * person with a notebook.
 */
import '../tests/harness.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { NetworkMatrix } from '../src/engines/matrix.js';
import { PlanEngine, normaliseWeights } from '../src/engines/plan.js';
import { Optimizer } from '../src/engines/optimizer.js';
import { demoWorkspace } from '../src/core/demo.js';
import { PRESETS } from '../src/config.js';
import { rng } from '../src/util/math.js';

const pack = JSON.parse(readFileSync(new URL('../src/data/jamshedpur.json', import.meta.url)));

export async function day(seed, weights) {
  const rand = rng(1000 + seed);
  const ws = demoWorkspace(pack);
  const orders = ws.orders.filter(() => rand() < 0.7).map((o) => ({ ...o, weightKg: Math.round(40 + rand() * 360) }));
  const ctx = {
    depots: ws.depots, depotsById: new Map(ws.depots.map((d) => [d.id, d])),
    vehiclesById: new Map(ws.vehicles.map((v) => [v.id, v])), ordersById: new Map(orders.map((o) => [o.id, o])),
  };
  const matrix = new NetworkMatrix();
  const idx = [0, ...orders.map((o) => ws.orders.findIndex((x) => x.id === o.id) + 1)];
  matrix.points = [ws.depots[0], ...orders];
  matrix.indexById = new Map(matrix.points.map((p, i) => [p.id, i]));
  matrix.durations = idx.map((i) => idx.map((j) => pack.durations[i][j]));
  matrix.distances = idx.map((i) => idx.map((j) => pack.distances[i][j]));
  const optimizer = new Optimizer(new PlanEngine(matrix, ctx), ctx);
  const r = await optimizer.optimize({ vehicles: ws.vehicles, orders, weights: normaliseWeights(weights), compareConventional: true });
  const pick = ({ metrics: m }) => ({ co2: m.co2, cost: m.cost, stops: m.stops, late: m.lateOrders });
  return { hand: pick(r.baseline), cheap: pick(r.conventional), ours: pick(r.plan) };
}

if (!isMainThread) {
  parentPort.on('message', async ([seed, name, w]) => parentPort.postMessage([name, await day(seed, w)]));
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const days = Number(process.argv[2] || 24);
  const sets = process.argv[3] ? JSON.parse(process.argv[3]) : { balanced: PRESETS.balanced, greenest: PRESETS.greenest };
  const jobs = Object.entries(sets).flatMap(([n, w]) => Array.from({ length: days }, (_, i) => [i, n, w]));
  const out = Object.fromEntries(Object.keys(sets).map((k) => [k, []]));
  let left = jobs.length;
  await new Promise((done) => {
    for (let i = 0; i < 4; i++) {
      const wk = new Worker(new URL(import.meta.url), { workerData });
      const next = () => { const j = jobs.pop(); if (j) wk.postMessage(j); else wk.terminate(); };
      wk.on('message', ([n, r]) => { out[n].push(r); if (--left === 0) done(); next(); });
      wk.on('error', (e) => { throw e; });
      next();
    }
  });
  const pc = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}%`;
  console.log(`| Weights | Days | CO₂e vs cost-only: mean | best day | worst day | Cost vs cost-only | Days cleaner | CO₂e vs by hand |\n|---|--:|--:|--:|--:|--:|--:|--:|`);
  for (const [n, rows] of Object.entries(out)) {
    const fair = rows.filter((r) => r.ours.stops === r.cheap.stops && r.ours.stops === r.hand.stops);
    const d = fair.map((r) => r.ours.co2 / r.cheap.co2 - 1).sort((a, b) => a - b);
    const mean = (f) => fair.reduce((a, r) => a + f(r), 0) / fair.length;
    console.log(`| ${n} | ${fair.length} | ${pc(mean((r) => r.ours.co2 / r.cheap.co2 - 1))} | ${pc(d[0])} | ${pc(d[d.length - 1])} | ${pc(mean((r) => r.ours.cost / r.cheap.cost - 1))} | ${d.filter((x) => x < -0.001).length} of ${fair.length} | ${pc(mean((r) => r.ours.co2 / r.hand.co2 - 1))} |`);
  }
}
