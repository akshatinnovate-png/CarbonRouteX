/** Does buying an e-Van pay on each demo day? And what are the EVs worth to the heavy day? */
import '../tests/harness.mjs';
import { readFileSync } from 'node:fs';
import { NetworkMatrix } from '../src/engines/matrix.js';
import { PlanEngine, normaliseWeights } from '../src/engines/plan.js';
import { Optimizer } from '../src/engines/optimizer.js';
import { PRESETS, SWITCH, VEHICLE_TYPES } from '../src/config.js';
import { demoWorkspace } from '../src/core/demo.js';
import { CHARGERS } from '../src/data/chargers.js';
import { findCharger } from '../src/engines/charging.js';
import { defaultInputs, judge, planSwitch, rankOptions } from '../src/engines/switch.js';

const pack = JSON.parse(readFileSync(new URL('../src/data/jamshedpur.json', import.meta.url)));

function setup(day, allDiesel = false) {
  const ws = demoWorkspace(pack, day);
  if (allDiesel) for (const v of ws.vehicles) v.type = VEHICLE_TYPES[v.type].dieselTwin ?? v.type;
  const byId = (list) => new Map(list.map((x) => [x.id, x]));
  const ctx = { depots: ws.depots, depotsById: byId(ws.depots), vehiclesById: byId(ws.vehicles), ordersById: byId(ws.orders) };
  const matrix = new NetworkMatrix();
  matrix.points = [ws.depots[0], ...ws.orders];
  matrix.indexById = new Map(matrix.points.map((p, i) => [p.id, i]));
  Object.assign(matrix, { durations: pack.durations, distances: pack.distances });
  return { ws, ctx, matrix, optimizer: new Optimizer(new PlanEngine(matrix, ctx), ctx) };
}

const terms = { mode: 'new', days: SWITCH.days, years: SWITCH.years, rate: SWITCH.rate };
const weights = normaliseWeights(PRESETS.balanced);
console.log('| Day | Best candidate | Round | Saves a month | Earned back in | Most it is worth | Answer |\n| --- | --- | --- | --- | --- | --- | --- |');
for (const day of ['heavy', 'light']) {
  const { ws, ctx, matrix, optimizer } = setup(day);
  const { plan } = await optimizer.optimize({ vehicles: ws.vehicles, orders: ws.orders, weights });
  const { options } = await planSwitch({ plan, matrix, ctx, vehicles: ws.vehicles, orders: ws.orders, weights });
  const [o] = rankOptions(options.map((x) => ({ ...x, ...judge(x, { ...terms, ...defaultInputs(x.type) }) })));
  console.log(`| ${day} | ${o.vehicle.callsign} | ${o.round.km.toFixed(0)} km, ${o.round.capacityUsedKg} kg | ₹${o.perMonth.toFixed(0)} | `
    + `${(o.payback / 12).toFixed(1)} years | ₹${(o.maxPrice / 1e5).toFixed(2)} lakh | ${o.verdict} |`);
  const inputs = { ...terms, ...defaultInputs(o.type) };
  const known = pack.chargers.map((roads, i) => ({ ...CHARGERS[i], roads }));
  const stop = findCharger(o, known, inputs);
  if (stop?.status === 'found') {
    const at = (m) => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, '0')}`;
    console.log(`  Charger: ${stop.charger.name}, before ${stop.next}, ${stop.detourKm.toFixed(1)} km extra, arrives ${at(stop.arriveAt)}, `
      + `${(stop.from * 100).toFixed(0)}% to ${(stop.to * 100).toFixed(0)}% in ${stop.minutes.toFixed(0)} min, back ${at(stop.backAt)}, can queue ${stop.queue} min a day`);
    const cheaper = { ...o, ...judge(o, { ...inputs, evPrice: Math.floor(o.safePrice) }) };
    console.log(`  At ₹${(o.safePrice / 1e5).toFixed(2)} lakh it can queue ${findCharger(cheaper, known, inputs).queue} min a day`);
  } else console.log('  Charger:', stop?.status ?? 'not needed or not asked');
}
const cheapest = async (allDiesel) => {
  const { ws, optimizer } = setup('heavy', allDiesel);
  let best = Infinity;
  for (let k = 0; k < 6; k++) {
    const { plan } = await optimizer.optimize({ vehicles: ws.vehicles, orders: ws.orders, weights: { cost: 1 }, seed: 7 + k * 101 });
    if (plan.metrics.unserved === 0 && plan.metrics.lateOrders === 0) best = Math.min(best, plan.metrics.cost);
  }
  return best;
};
const [mixed, diesel] = [await cheapest(false), await cheapest(true)];
console.log(`\nHeavy day, cheapest plan found: with two e-Vans ₹${mixed.toFixed(0)}, all diesel ₹${diesel.toFixed(0)}. Difference ₹${(diesel - mixed).toFixed(0)} a day for both.`);
