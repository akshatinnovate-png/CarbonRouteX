/** The shipped demo day, planned without a browser. Used by the other benches. */
import '../tests/harness.mjs';
import { readFileSync } from 'node:fs';
import { NetworkMatrix } from '../src/engines/matrix.js';
import { PlanEngine, normaliseWeights } from '../src/engines/plan.js';
import { Optimizer } from '../src/engines/optimizer.js';
import { demoWorkspace } from '../src/core/demo.js';

export async function demoDay(weights) {
  const pack = JSON.parse(readFileSync(new URL('../src/data/jamshedpur.json', import.meta.url)));
  const ws = demoWorkspace(pack);
  const ctx = {
    depots: ws.depots, depotsById: new Map(ws.depots.map((d) => [d.id, d])),
    vehiclesById: new Map(ws.vehicles.map((v) => [v.id, v])), ordersById: new Map(ws.orders.map((o) => [o.id, o])),
  };
  const matrix = new NetworkMatrix();
  matrix.points = [ws.depots[0], ...ws.orders];
  matrix.indexById = new Map(matrix.points.map((p, i) => [p.id, i]));
  Object.assign(matrix, { durations: pack.durations, distances: pack.distances });
  const engine = new PlanEngine(matrix, ctx);
  const w = normaliseWeights(weights);
  const { plan, conventional } = await new Optimizer(engine, ctx)
    .optimize({ vehicles: ws.vehicles, orders: ws.orders, weights: w, compareConventional: true });
  // One fixed city round, in each kind of van.
  const round = ['Sakchi', 'Sidhgora', 'Baridih', 'Agrico', 'Jubilee Park']
    .map((n) => ws.orders.find((o) => o.short === n).id);
  const run = (type) => engine.evaluateRoute({ ...ws.vehicles[0], id: type, type, energyLevel: 1 }, round, w).co2;
  return {
    co2: plan.metrics.co2 / conventional.metrics.co2 - 1,
    cost: plan.metrics.cost / conventional.metrics.cost - 1,
    ev: run('ev_van') / run('diesel_van') - 1,
  };
}
