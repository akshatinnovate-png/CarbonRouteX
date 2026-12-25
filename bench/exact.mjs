/**
 * Does the optimiser find the true best plan under the FULL objective — time,
 * cost, carbon, distance, reliability, deadlines, charging hours and all?
 *
 *   node bench/exact.mjs [cases=24]
 *
 * On small problems every possible plan can be listed. This lists them all
 * (every assignment, every visiting order), scores each one, and compares the
 * very best with what the optimiser returns.
 */
import '../tests/harness.mjs';
import { fileURLToPath } from 'node:url';
import { NetworkMatrix } from '../src/engines/matrix.js';
import { PlanEngine, normaliseWeights, referenceFrom } from '../src/engines/plan.js';
import { Optimizer } from '../src/engines/optimizer.js';
import { PRESETS } from '../src/config.js';
import { rng } from '../src/util/math.js';
import { straightLineMatrix } from '../src/services/osrm.js';

export function world({ seed, stops, types }) {
  const rand = rng(seed);
  const depot = { id: 'D', lon: 86.2, lat: 22.8, openMinutes: 420, closeMinutes: 1260 };
  const vehicles = types.map((type, i) => ({
    id: `V${i}`, callsign: `V${i}`, type, depotId: 'D', energyLevel: 0.9, available: true,
  }));
  const orders = Array.from({ length: stops }, (_, i) => ({
    id: `O${i}`, lon: 86.2 + (rand() - 0.5) * 0.25, lat: 22.8 + (rand() - 0.5) * 0.2,
    weightKg: 80 + Math.round(rand() * 250), priority: ['standard', 'high', 'critical'][i % 3],
    windowOpen: 480, deadline: 600 + Math.round(rand() * 300), serviceMinutes: 6, status: 'pending',
  }));
  const ctx = {
    depots: [depot], depotsById: new Map([['D', depot]]),
    vehiclesById: new Map(vehicles.map((v) => [v.id, v])),
    ordersById: new Map(orders.map((o) => [o.id, o])),
  };
  const matrix = new NetworkMatrix();
  matrix.points = [depot, ...orders];
  matrix.indexById = new Map(matrix.points.map((p, i) => [p.id, i]));
  Object.assign(matrix, straightLineMatrix(matrix.points));
  const engine = new PlanEngine(matrix, ctx);
  return { vehicles, orders, ctx, matrix, engine, optimizer: new Optimizer(engine, ctx) };
}

/** Score of the best plan that exists, by listing every one of them. */
export function bruteForce(w, weights) {
  const base = w.optimizer.buildBaseline(w.vehicles, w.orders, weights);
  const ref = referenceFrom(base);
  let best = Infinity, count = 0;
  const lists = w.vehicles.map(() => []);
  const place = (k) => {
    if (k === w.orders.length) {
      const routes = new Map(w.vehicles.map((v, i) => [v.id, w.engine.evaluateRoute(v, lists[i], weights)]));
      count++;
      best = Math.min(best, w.optimizer.quickScore(routes, [], weights, ref));
      return;
    }
    // Inserting order k at every position of every vehicle's list visits each
    // distinct plan exactly once.
    for (const list of lists) {
      for (let i = 0; i <= list.length; i++) {
        list.splice(i, 0, w.orders[k].id);
        place(k + 1);
        list.splice(i, 1);
      }
    }
  };
  place(0);
  return { best, count };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cases = Number(process.argv[2] || 24);
  const presets = Object.keys(PRESETS);
  const fleets = [['ev_van', 'diesel_van'], ['ev_van', 'ev_van', 'diesel_truck'], ['ev_truck', 'diesel_van']];
  let hits = 0, plans = 0, worst = 0;
  for (let i = 0; i < cases; i++) {
    const w = world({ seed: 100 + i, stops: 6, types: fleets[i % 3] });
    const weights = normaliseWeights(PRESETS[presets[i % 4]]);
    const { best, count } = bruteForce(w, weights);
    const { plan } = await w.optimizer.optimize({ ...w, weights });
    const gap = plan.score / best - 1;
    plans += count; worst = Math.max(worst, gap);
    if (gap < 1e-9) hits++;
    else console.log(`case ${i} (${presets[i % 4]}, ${fleets[i % 3].join('+')}): ${(gap * 100).toFixed(3)}% above the best`);
  }
  console.log(`${hits} of ${cases} cases: the optimiser returned the best plan that exists.`);
  console.log(`${plans.toLocaleString('en-IN')} plans checked one by one. Worst gap ${(worst * 100).toFixed(3)}%.`);
  if (worst > 0.01) process.exitCode = 1; // CI fails if it ever drifts past 1%
}
