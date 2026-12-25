/**
 * How good is the optimiser, measured against answers we did not produce?
 *
 *   node bench/run.mjs            all published problems, in parallel
 *   node bench/run.mjs CMT1 3     one problem, three seeds
 *
 * Runs the app's own engine — unmodified — on published vehicle-routing
 * problems whose best-known answers have been established by researchers over
 * decades. Only distance is weighted, because that is what those answers
 * minimise. A gap of 1% means our plan drives 1% further than the best known.
 */
import '../tests/harness.mjs';
import fs from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NetworkMatrix } from '../src/engines/matrix.js';
import { PlanEngine } from '../src/engines/plan.js';
import { Optimizer } from '../src/engines/optimizer.js';
import { OPTIMIZER, VEHICLE_TYPES } from '../src/config.js';

/** Best-known total distances from CVRPLIB (http://vrp.atd-lab.inf.puc-rio.br). */
const BEST = {
  'E-n13-k4': 247, 'B-n31-k5': 672, 'A-n32-k5': 784,
  CMT1: 524.61, CMT2: 835.26, CMT3: 826.14, 'X-n101-k25': 27591,
};
/** Vehicles allowed: the count used by the best-known answer. */
const FLEET = { CMT1: 5, CMT2: 10, CMT3: 8, 'X-n101-k25': 26 };

export function readInstance(name) {
  const text = fs.readFileSync(new URL(`./instances/${name}.vrp`, import.meta.url), 'utf8');
  const field = (k) => text.match(new RegExp(`${k}\\s*:?\\s*([^\\n]+)`))?.[1].trim();
  const section = (k) => {
    const lines = text.slice(text.indexOf(k)).split('\n').slice(1);
    const out = [];
    for (const l of lines) { if (!/^\s*[-\d]/.test(l)) break; out.push(l.trim().split(/\s+/).map(Number)); }
    return out;
  };
  const n = Number(field('DIMENSION'));
  const capacity = Number(field('CAPACITY'));
  const demand = section('DEMAND_SECTION').map((r) => r[1]);
  let dist;
  if (text.includes('NODE_COORD_SECTION')) {
    const xy = section('NODE_COORD_SECTION').map((r) => [r[1], r[2]]);
    const whole = !name.startsWith('CMT'); // CMT answers use unrounded distances
    dist = xy.map((a) => xy.map((b) => {
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      return whole ? Math.floor(d + 0.5) : d;
    }));
  } else {
    // Lower-triangular explicit weights, no diagonal.
    const flat = section('EDGE_WEIGHT_SECTION').flat();
    dist = Array.from({ length: n }, () => Array(n).fill(0));
    let k = 0;
    for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) { dist[i][j] = dist[j][i] = flat[k++]; }
  }
  return { name, n, capacity, demand, dist, vehicles: FLEET[name] || Number(name.match(/-k(\d+)/)?.[1]) };
}

export async function solve(name, seed) {
  const p = readInstance(name);
  const type = 'ev_van';
  const scale = VEHICLE_TYPES[type].capacityKg / p.capacity;
  const depot = { id: 'D', lon: 0, lat: 0, openMinutes: 0, closeMinutes: 1440 };
  const vehicles = Array.from({ length: p.vehicles }, (_, i) => ({
    id: `V${i}`, callsign: `V${i}`, type, depotId: 'D', energyLevel: 1, available: true,
  }));
  const orders = p.demand.slice(1).map((d, i) => ({
    id: `O${i + 1}`, weightKg: d * scale - 1e-9, priority: 'standard', lon: 0, lat: 0,
    windowOpen: 0, deadline: 1e9, serviceMinutes: 0, status: 'pending',
  }));
  const ctx = {
    depots: [depot], depotsById: new Map([['D', depot]]),
    vehiclesById: new Map(vehicles.map((v) => [v.id, v])),
    ordersById: new Map(orders.map((o) => [o.id, o])),
  };
  const matrix = new NetworkMatrix();
  matrix.points = [depot, ...orders];
  matrix.indexById = new Map(matrix.points.map((q, i) => [q.id, i]));
  // One benchmark unit becomes 10 m, so a round fits in a day and is never
  // interrupted by a charging stop.
  matrix.distances = p.dist.map((r) => r.map((d) => d * 10));
  matrix.durations = p.dist.map((r) => r.map((d) => d));
  const optimizer = new Optimizer(new PlanEngine(matrix, ctx), ctx);
  const t0 = performance.now();
  const { plan } = await optimizer.optimize({
    vehicles, orders, seed,
    weights: { time: 0, cost: 0, emissions: 0, distance: 1, reliability: 0 },
    iterations: OPTIMIZER.maxIterations,
  });
  return {
    name, seed, stops: p.n - 1, unserved: plan.metrics.unserved,
    distance: plan.metrics.km * 100, best: BEST[name],
    gap: (plan.metrics.km * 100) / BEST[name] - 1, ms: performance.now() - t0,
  };
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain && process.send) {
  process.on('message', async ({ name, seed }) => { process.send(await solve(name, seed)); process.exit(0); });
} else if (isMain) {
  const only = process.argv[2];
  const seeds = Number(process.argv[3] || 5);
  const names = only ? [only] : Object.keys(BEST);
  const jobs = names.flatMap((name) => Array.from({ length: seeds }, (_, i) => ({ name, seed: 7 + i })));
  const results = [];
  const worker = async () => {
    while (jobs.length) {
      const job = jobs.shift();
      results.push(await new Promise((resolve, reject) => {
        const child = fork(fileURLToPath(import.meta.url));
        child.once('message', resolve); child.once('error', reject); child.send(job);
      }));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log('| Problem | Stops | Best known | CarbonRoute, app seed | Gap | Mean gap | Worst gap | Time |');
  console.log('|---|--:|--:|--:|--:|--:|--:|--:|');
  const pct = (v) => `${(Math.abs(v) < 5e-5 ? 0 : v * 100).toFixed(1)}%`;
  for (const name of names) {
    const rs = results.filter((r) => r.name === name).sort((a, b) => a.seed - b.seed);
    const mean = rs.reduce((a, r) => a + r.gap, 0) / rs.length;
    const bad = rs.filter((r) => r.unserved).length;
    console.log(`| ${name} | ${rs[0].stops} | ${rs[0].best} | ${rs[0].distance.toFixed(name.startsWith('CMT') ? 1 : 0)} | ${pct(rs[0].gap)} | ${pct(mean)} | ${pct(Math.max(...rs.map((r) => r.gap)))} | ${(rs.reduce((a, r) => a + r.ms, 0) / rs.length / 1000).toFixed(1)} s |${bad ? ` ${bad} run(s) left stops unserved` : ''}`);
  }
}
