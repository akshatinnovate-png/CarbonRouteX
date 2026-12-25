/**
 * What if our assumptions are wrong?
 *
 *   node bench/sensitivity.mjs
 *
 * Replans the Jamshedpur demo day with each uncertain figure pushed to the ends
 * of its plausible range, and reports whether the two claims survive: weighing
 * carbon beats cost-only planning, and an e-Van beats a diesel van.
 */
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { ENERGY, GRID, PRESETS, VEHICLE_TYPES, gridCurve } from '../src/config.js';

const CASES = [
  ['As shipped', () => {}],
  ['Grid flat all day', () => { ENERGY.gridIntensity = gridCurve({ hourlyGap: 0 }); }],
  ['Grid 10% dirtier', () => { ENERGY.gridIntensity = gridCurve({ average: GRID.average * 1.1 }); }],
  ['Grid 15% cleaner', () => { ENERGY.gridIntensity = gridCurve({ average: GRID.average * 0.85 }); }],
  ['Charger wastes 24%', () => { GRID.chargerLoss = 0.24; }],
  ['e-Van uses 20% more', () => { VEHICLE_TYPES.ev_van.consumption *= 1.2; VEHICLE_TYPES.ev_van.rangeKm /= 1.2; }],
  ['Diesel van does 22 km/L', () => { VEHICLE_TYPES.diesel_van.consumption = 100 / 22; }],
  ['Diesel van does 17 km/L', () => { VEHICLE_TYPES.diesel_van.consumption = 100 / 17; }],
  ['Diesel van does 22 km/L and traffic never slows its mileage', () => { VEHICLE_TYPES.diesel_van.consumption = 100 / 22; ENERGY.slowPenalty = 0; }],
  ['Diesel costs 20% more', () => { ENERGY.pricePerUnit.diesel *= 1.2; }],
  ['Wages 30% higher', () => { for (const v of Object.values(VEHICLE_TYPES)) v.driverCostPerHr *= 1.3; }],
];

if (!isMainThread) {
  parentPort.on('message', async (i) => {
    CASES[i][1]();
    const { day } = await import('./value.mjs');
    const { demoDay } = await import('./demoday.mjs');
    const demo = await demoDay(PRESETS.balanced);
    let co2 = 0, cost = 0, n = 0;
    for (let s = 0; s < 6; s++) {
      const r = await day(s, PRESETS.balanced);
      if (r.ours.stops !== r.cheap.stops) continue;
      co2 += r.ours.co2 / r.cheap.co2 - 1; cost += r.ours.cost / r.cheap.cost - 1; n++;
    }
    parentPort.postMessage([i, { ...demo, days: co2 / n, daysCost: cost / n }]);
  });
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = [];
  const todo = CASES.map((_, i) => i);
  let left = todo.length;
  await new Promise((done) => {
    const spawn = () => {
      const i = todo.shift();
      if (i === undefined) return;
      const w = new Worker(new URL(import.meta.url)); // a fresh copy of every factor
      w.on('message', ([k, r]) => { out[k] = r; w.terminate(); if (--left === 0) done(); else spawn(); });
      w.on('error', (e) => { throw e; });
      w.postMessage(i);
    };
    for (let k = 0; k < 4; k++) spawn();
  });
  const pc = (x) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}%`;
  console.log('| If… | Demo day CO₂e vs cost-only | 6 other days, mean | e-Van vs diesel van, same round |\n|---|--:|--:|--:|');
  out.forEach((r, i) => console.log(`| ${CASES[i][0]} | ${pc(r.co2)} | ${pc(r.days)} | ${pc(r.ev)} |`));
}
