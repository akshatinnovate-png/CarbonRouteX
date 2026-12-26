/**
 * DEFENCE TESTS
 *
 * One test for each flaw found while preparing this project for a jury. Every
 * one of these failed, or could not have been written, against version 2.0.
 */
import './harness.mjs';
import { suite, test, run, assert, equal, close, greater, atMost } from './harness.mjs';
import { diaryReport, exampleEntries, measureFuel, putEntry, readCsv, readDate, readEntry, writeCsv } from '../src/engines/diary.js';
import { readState } from '../src/diary.js';
import { DIARY } from '../src/diary-text.js';
import { chargeMinutes, findCharger, readPlace } from '../src/engines/charging.js';
import { world, bruteForce } from '../bench/exact.mjs';
import { ENERGY, GRID, OPTIMIZER, PRESETS, SOURCES, VEHICLE_TYPES, gridCurve } from '../src/config.js';
import { gridIntensityAt, intensityAt, lossMultiplier, planCharge, priceAt } from '../src/engines/emissions.js';
import { finalisePlan, normaliseWeights, referenceFrom, scorePlan } from '../src/engines/plan.js';
import { comparePlans, explainCarbon } from '../src/engines/explain.js';
import { againstDiesel, chargingSheet, electrifyNext } from '../src/engines/electric.js';
import { STRESS, balanceLine, dayBill, defaultInputs, judge, money, paybackMonths, planSwitch, presentValue } from '../src/engines/switch.js';
import { quickCheck } from '../src/engines/quickcheck.js';
import { readLink, writeLink } from '../src/check.js';
import { TEXT } from '../src/check-text.js';
import { departureSweep, evaluateTrip } from '../src/engines/personal.js';
import { speedFactor } from '../src/engines/energy.js';
import { Store } from '../src/core/store.js';
import { demoWorkspace } from '../src/core/demo.js';
import { TILE_SIZE, decodePolyline, haversineKm, project } from '../src/render/mercator.js';
import { screenLine } from '../src/render/overlays.js';
import { C, vehicleColor } from '../src/render/palette.js';
import { readFileSync } from 'node:fs';

const W = normaliseWeights(PRESETS.balanced);
const GREEN = normaliseWeights(PRESETS.greenest);

async function storeWith({ stops = 8, types = ['diesel_van'], kg = 100 } = {}) {
  localStorage.removeItem('carbonroute:workspace:v2');
  const s = new Store();
  s.osrm._fetch = async () => { throw new Error('offline'); };
  s.geocode.probe = async () => ({ ok: false });
  await s.init();
  s.workspace.depots.length = 0; s.workspace.vehicles.length = 0; s.workspace.orders.length = 0;
  s.reindex();
  const d = s.addDepot({ name: 'D', lon: 86.2, lat: 22.8 });
  for (const type of types) s.addVehicle({ type, depotId: d.id, energyLevel: 1 });
  for (let i = 0; i < stops; i++) {
    s.addOrder({ lon: 86.2 + Math.sin(i * 2.1) * 0.08, lat: 22.8 + Math.cos(i * 1.3) * 0.07, weightKg: kg, deadline: 1200 });
  }
  return s;
}
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

suite('Grid and charging physics', () => {
  test('the grid curve reproduces the published average and swing', () => {
    const c = ENERGY.gridIntensity;
    close(c.reduce((a, b) => a + b, 0) / 24, 0.675, 1e-9, 'CEA v22 average');
    close((Math.max(...c) - Math.min(...c)) / Math.max(...c), 0.19, 1e-9, 'CSEP hourly gap');
  });
  test('electricity carries its line and charger losses', () => {
    close(lossMultiplier(), 1 / (0.8336 * 0.85), 1e-9);
    close(intensityAt('bev', 600), gridIntensityAt(600) * lossMultiplier(), 1e-12);
  });
  test('driving hour does not change an electric trip’s intensity; charging hour does', () => {
    const road = { id: 'a', km: 10, minutes: 20, points: [] };
    const at = (departMinutes, chargeMinutes) => evaluateTrip(road, { vehicleKey: 'EV', departMinutes, chargeMinutes });
    equal(at(12 * 60, 1320).intensity, at(19 * 60, 1320).intensity);
    greater(at(600, 19 * 60).co2, at(600, 12 * 60).co2);
    const sweep = departureSweep(road, { vehicleKey: 'EV', fromMinutes: 480 });
    assert(sweep.slots.every((s) => s.intensity === sweep.slots[0].intensity), 'leaving later cannot clean the battery');
  });
  test('a vehicle never charges while it is on the road', () => {
    const type = VEHICLE_TYPES.ev_van;
    for (const policy of ['smart', 'overnight', 'return']) {
      for (const [back, leave] of [[1080, 480], [700, 480], [1500, 480], [3000, 480]]) {
        const c = planCharge(type, 30, back, leave, policy);
        assert(c.startMinutes >= back, `${policy} starts after the return`);
        assert(!c.fits || c.endMinutes <= c.nextDepart + 1e-6, `${policy} ends before the next shift`);
      }
    }
  });
  test('the smart slot is never dirtier than the alternatives', () => {
    for (let back = 480; back < 1900; back += 37) {
      const of = (p) => planCharge(VEHICLE_TYPES.ev_van, 25, back, 480, p).intensity;
      atMost(of('smart'), of('return') + 1e-9); atMost(of('smart'), of('overnight') + 2e-3);
    }
  });
  test('a session longer than the parking time is reported, not hidden', () => {
    const c = planCharge(VEHICLE_TYPES.ev_van, 200, 1300, 480, 'smart');
    equal(c.fits, false);
  });
  test('the solar-hours tariff applies from 09:00 to 16:00', () => {
    close(priceAt('bev', 12 * 60) * 0.85, 7.0, 1e-9); close(priceAt('bev', 20 * 60) * 0.85, 8.7, 1e-9);
  });
  test('electric and combustion engines have different best speeds', () => {
    greater(speedFactor(20, 'diesel'), speedFactor(20, 'bev'));
    close(speedFactor(40, 'bev'), 1, 1e-9); close(speedFactor(62), 1, 1e-9);
  });
  test('every factor states where it came from', () => {
    for (const s of SOURCES) {
      assert(['published', 'reported', 'assumption'].includes(s.status), s.key);
      if (s.status !== 'assumption') assert(/^https:/.test(s.url), `${s.key} has a link`);
    }
  });
});

suite('Books that balance', () => {
  test('an electric route’s legs and idling add up to its total', () => {
    const w = world({ seed: 5, stops: 5, types: ['ev_van'] });
    const r = w.engine.evaluateRoute(w.vehicles[0], w.orders.map((o) => o.id), W);
    const legs = r.legs.reduce((a, l) => a + l.co2, 0);
    greater(r.co2, legs); close(r.co2, r.units * r.chargeIntensity, 1e-9);
    const plan = finalisePlan([r], [], W, w.ctx);
    close(explainCarbon(plan).total, r.co2, 1e-6);
  });
  test('drivers are paid for the whole shift, not only for driving', () => {
    const w = world({ seed: 5, stops: 5, types: ['diesel_van'] });
    const ids = w.orders.map((o) => o.id);
    const before = w.engine.evaluateRoute(w.vehicles[0], ids, W).cost;
    w.orders[4].serviceMinutes += 60; w.engine.invalidate();
    const after = w.engine.evaluateRoute(w.vehicles[0], ids, W).cost;
    greater(after - before, VEHICLE_TYPES.diesel_van.driverCostPerHr * 0.99, 'an extra hour costs an hour’s wage');
  });
  test('litres, kilograms and kilowatt-hours are never added together', () => {
    const w = world({ seed: 5, stops: 4, types: ['ev_van', 'diesel_van'] });
    const plan = w.engine.buildPlan(new Map([['V0', ['O0', 'O1']], ['V1', ['O2', 'O3']]]), W);
    equal(plan.metrics.units, undefined);
    greater(plan.metrics.energy.bev, 0); greater(plan.metrics.energy.diesel, 0);
  });
  test('the fast score is exactly the published score', () => {
    const w = world({ seed: 9, stops: 6, types: ['ev_van', 'diesel_van'] });
    const lists = new Map([['V0', ['O0', 'O3', 'O1']], ['V1', ['O2', 'O4']]]);
    const plan = w.engine.buildPlan(lists, GREEN);
    const ref = referenceFrom(plan);
    const routes = new Map(plan.routes.map((r) => [r.vehicleId, r]));
    close(w.optimizer.quickScore(routes, plan.unserved, GREEN, ref), scorePlan(plan, GREEN, ref).score, 1e-9);
  });
});

suite('Fair comparisons', () => {
  test('no plan on the frontier wins by leaving parcels behind', async () => {
    const w = world({ seed: 3, stops: 6, types: ['ev_van'] });
    w.orders.forEach((o) => { o.weightKg = 260; });
    const { candidates, frontier } = await w.optimizer.frontier({ ...w, samples: 6 });
    const least = Math.min(...candidates.map((c) => c.metrics.unserved));
    assert(frontier.length > 0 && frontier.every((c) => c.metrics.unserved === least));
  });
  test('nothing is ever worth dropping a delivery for', async () => {
    const w = world({ seed: 4, stops: 2, types: ['diesel_truck'] });
    const { plan } = await w.optimizer.optimize({ ...w, weights: GREEN });
    equal(plan.metrics.unserved, 0);
  });
  test('the baseline never overloads a vehicle to look busy', () => {
    const w = world({ seed: 4, stops: 6, types: ['ev_van'] });
    w.orders.forEach((o) => { o.weightKg = 400; });
    const base = w.optimizer.buildBaseline(w.vehicles, w.orders, W);
    equal(base.metrics.hardViolations, 0); greater(base.metrics.unserved, 0);
  });
  test('plans that deliver different amounts are flagged and compared per delivery', () => {
    const w = world({ seed: 4, stops: 5, types: ['ev_van'] });
    const a = w.engine.buildPlan(new Map([['V0', ['O0', 'O1']]]), W);
    const b = w.engine.buildPlan(new Map([['V0', ['O0', 'O1', 'O2', 'O3']]]), W);
    const c = comparePlans(a, b);
    equal(c.comparable, false);
    assert(c.rows.some((r) => r.key === 'co2PerStop') && /per-delivery/.test(c.verdict));
  });
  test('the result is never worse than hand dispatch or the plan it replaces', async () => {
    for (let seed = 20; seed < 26; seed++) {
      const w = world({ seed, stops: 9, types: ['ev_van', 'diesel_van'] });
      const first = await w.optimizer.optimize({ ...w, weights: W });
      atMost(first.plan.score, first.baseline.score + 1e-9);
      w.matrix.setTrafficMultiplier(1.6);
      const facing = w.engine.buildPlan(new Map(first.plan.routes.map((r) => [r.vehicleId, r.orderIds])), W);
      const second = await w.optimizer.optimize({ ...w, weights: W, warmStart: facing, iterations: 5 });
      atMost(second.plan.score, scorePlan(facing, W, second.reference).score + 1e-9);
    }
  });
});

suite('The optimiser finds the best plan', () => {
  for (const [i, preset] of ['fastest', 'cheapest', 'greenest', 'balanced'].entries()) {
    test(`${preset}: equals the best of every possible plan`, async () => {
      const w = world({ seed: 60 + i, stops: 5, types: ['ev_van', 'diesel_van'] });
      const weights = normaliseWeights(PRESETS[preset]);
      const { best } = bruteForce(w, weights);
      const { plan } = await w.optimizer.optimize({ ...w, weights, iterations: 3000 });
      close(plan.score, best, 1e-9);
    });
  }
  test('the same inputs give the same plan, every time', async () => {
    const once = async () => {
      const w = world({ seed: 77, stops: 14, types: ['ev_van', 'diesel_van', 'ev_truck'] });
      const { plan } = await w.optimizer.optimize({ ...w, weights: W });
      return JSON.stringify(plan.routes.map((r) => r.orderIds));
    };
    equal(await once(), await once());
  });
  test('a hidden tab cannot freeze a solve', async () => {
    const real = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = () => 0; // what a background tab does
    try {
      const w = world({ seed: 77, stops: 8, types: ['ev_van', 'diesel_van'] });
      const { plan } = await w.optimizer.optimize({ ...w, weights: W, iterations: 1500 });
      equal(plan.metrics.unserved, 0);
    } finally { globalThis.requestAnimationFrame = real; }
  });
});

suite('Edits during a live demo', () => {
  test('changing a vehicle’s type changes its numbers', () => quiet(async () => {
    const s = await storeWith();
    await s.optimizeFleet();
    const diesel = s.plan.metrics.co2;
    s.updateVehicle(s.vehicles[0].id, { type: 'ev_van' });
    equal(s.planStale, true);
    await s.optimizeFleet();
    const edited = s.plan.metrics.co2;
    const fresh = await storeWith({ types: ['ev_van'] });
    await fresh.optimizeFleet();
    close(edited, fresh.plan.metrics.co2, 1e-6); greater(diesel, edited);
    equal(s.planStale, false);
  }));
  test('a parcel edited to 5,000 kg is refused by a 900 kg van', () => quiet(async () => {
    const s = await storeWith({ stops: 4, types: ['ev_van'] });
    await s.optimizeFleet();
    s.updateOrder(s.orders[0].id, { weightKg: 5000 });
    await s.optimizeFleet();
    equal(s.plan.metrics.unserved, 1); equal(s.plan.metrics.hardViolations, 0);
  }));
  test('a vehicle taken off the road by hand stays off through a replan', () => quiet(async () => {
    const s = await storeWith({ types: ['ev_van', 'diesel_van'] });
    await s.optimizeFleet();
    s.updateVehicle(s.vehicles[0].id, { available: false });
    s.setScenarioTraffic('plus30');
    await s.replan();
    equal(s.vehicles[0].available, false);
  }));
  test('moving a deadline on day three does not drag it back to day one', () => quiet(async () => {
    const s = await storeWith();
    const o = s.orders[0];
    s.updateOrder(o.id, { deadline: 3 * 1440 });
    await s.optimizeFleet();
    s.setScenarioDeadline(o.id, -60);
    await s.replan();
    equal(o.deadline, 3 * 1440 - 60);
  }));
  test('three plans are kept apart: by hand, cost-only, carbon-aware', () => quiet(async () => {
    const s = await storeWith({ stops: 10, types: ['ev_van', 'diesel_van'] });
    s.applyPreset('greenest');
    await s.optimizeFleet();
    atMost(s.plan.metrics.co2, s.conventional.metrics.co2 + 1e-6);
    atMost(s.conventional.metrics.cost, s.plan.metrics.cost + 1e-6);
  }));
});

suite('Electric page', () => {
  test('sheet, diesel comparison and ranking agree with the plan', async () => {
    const w = world({ seed: 8, stops: 8, types: ['ev_van', 'diesel_van'] });
    w.engine.chargePolicy = 'return';
    const plan = w.engine.buildPlan(new Map([['V0', ['O0', 'O1', 'O2', 'O3']], ['V1', ['O4', 'O5', 'O6', 'O7']]]), W);
    const [row] = chargingSheet(plan, w.ctx, 'return');
    close(row.options.return.co2, plan.routes[0].co2, 1e-9);
    const [vs] = againstDiesel(plan, w.ctx, w.engine);
    greater(vs.breakEven, GRID.average, 'an e-van beats a diesel van on today’s grid');
    const [next] = electrifyNext(plan, w.ctx, w.engine);
    equal(next.vehicle.id, 'V1'); greater(next.co2Saved, 0);
  });
  test('at the break-even grid the two really are equal', () => {
    const w = world({ seed: 8, stops: 4, types: ['ev_van'] });
    const plan = w.engine.buildPlan(new Map([['V0', ['O0', 'O1', 'O2', 'O3']]]), W);
    const [vs] = againstDiesel(plan, w.ctx, w.engine);
    close(plan.routes[0].units * vs.breakEven * lossMultiplier(), vs.diesel.co2, 1e-9);
  });
  test('a flat grid removes the charging-hour effect entirely', () => {
    const flat = gridCurve({ hourlyGap: 0 });
    assert(flat.every((v) => Math.abs(v - 0.675) < 1e-12));
  });
});

suite('The Jamshedpur demo day', () => {
  const pack = JSON.parse(readFileSync(new URL('../src/data/jamshedpur.json', import.meta.url)));
  const offline = async (preset = 'balanced') => {
    const s = await storeWith({ stops: 0, types: [] });
    s.workspace = demoWorkspace(pack);
    s.reindex(); s.ctx.depots = s.depots; s.osrm.usePack(pack);
    s.applyPreset(preset);
    await s.optimizeFleet();
    return s;
  };
  test('plans on real roads with the network cable out', () => quiet(async () => {
    const s = await offline();
    equal(s.matrix.estimated, false);
    equal(s.plan.metrics.stops, 24); equal(s.plan.metrics.unserved, 0); equal(s.plan.metrics.lateOrders, 0);
    await new Promise((r) => { setTimeout(r, 50); });
    for (const r of s.plan.routes.filter((x) => x.orderIds.length)) {
      const depot = s.depots[0];
      const geo = await s.osrm.route([depot, ...r.stops, depot]);
      equal(geo.estimated, false); close(geo.km, r.km, 0.01); greater(geo.points.length, r.stops.length);
    }
  }));
  test('saved roads start and end where the stops are', () => {
    const at = [pack.depot, ...pack.stops];
    pack.lines.forEach((row, i) => row.forEach((line, j) => {
      if (i === j) return;
      const pts = decodePolyline(line, 5);
      for (const [p, [, lon, lat]] of [[pts[0], at[i]], [pts[pts.length - 1], at[j]]]) {
        atMost(haversineKm(p.lon, p.lat, lon, lat), 0.05, `${at[i][0]} to ${at[j][0]}`);
      }
    }));
  });
  test('weighing carbon never makes the demo dirtier than cost alone', () => quiet(async () => {
    const opponents = new Set();
    for (const preset of ['balanced', 'greenest']) {
      const s = await offline(preset);
      atMost(s.plan.metrics.co2, s.conventional.metrics.co2 + 1e-6, preset);
      atMost(s.conventional.metrics.cost, s.plan.metrics.cost + 1e-6, preset);
      opponents.add(s.conventional.metrics.cost.toFixed(4));
    }
    equal(opponents.size, 1, 'the cost-only opponent does not depend on your weights');
  }));
});

suite('EV Switch Report', () => {
  const pack = JSON.parse(readFileSync(new URL('../src/data/jamshedpur.json', import.meta.url)));
  const terms = { mode: 'new', days: 26, years: 5, rate: 10 };
  const reportFor = async (day) => {
    const s = await storeWith({ stops: 0, types: [] });
    s.workspace = demoWorkspace(pack, day);
    s.reindex(); s.ctx.depots = s.depots; s.osrm.usePack(pack);
    return { s, report: await s.makeSwitchReport() };
  };
  const days = {};
  const get = (day) => (days[day] ??= reportFor(day));
  const small = async (types, kg, stops = 4) => {
    const w = world({ seed: 5, stops, types });
    for (const o of w.ctx.ordersById.values()) o.weightKg = kg;
    w.engine.invalidate();
    const ids = [...w.ctx.ordersById.keys()];
    const plan = w.engine.buildPlan(new Map(types.map((_, i) => [`V${i}`, i ? [] : ids])), W);
    return { w, plan, report: await planSwitch({
      plan, matrix: w.engine.matrix, ctx: w.ctx, vehicles: [...w.ctx.vehiclesById.values()],
      orders: [...w.ctx.ordersById.values()], weights: W, iterations: 300, tries: 1,
    }) };
  };

  test('the day bill adds up to what the planner charged', () => quiet(async () => {
    for (const day of ['heavy', 'light']) {
      const { s, report } = await get(day);
      const b = dayBill(s.plan);
      close(b.fuel + b.electricity + b.upkeep + b.driver, s.plan.metrics.cost, 1e-6);
      close(b.total, s.plan.metrics.cost, 1e-6);
      for (const o of report.options) {
        const p = money(o, { ...terms, ...defaultInputs(o.type) }).perDay;
        close(p, o.base.bill.total - o.bill.total, 1e-6, `${o.vehicle.callsign} parts sum to the difference`);
      }
    }
  }));
  test('payback, present value and the balance line agree with each other', () => {
    for (const [extra, perMonth, rate] of [[337000, 9000, 10], [100000, 5000, 0], [500000, 12000, 14]]) {
      const n = paybackMonths(extra, perMonth, rate);
      close(presentValue(perMonth, n, rate), extra, 1e-4);
      const line = balanceLine({ extra, perMonth }, { years: 15, rate });
      assert(line[Math.floor(n)].y <= 0 && line[Math.ceil(n)].y >= 0, 'the line crosses zero at the payback month');
    }
    equal(paybackMonths(1000, 0, 10), Infinity); equal(paybackMonths(1e6, 100, 10), Infinity); equal(paybackMonths(-5, 1, 10), 0);
  });
  test('at the highest price worth paying, nobody gains', () => quiet(async () => {
    const { report } = await get('light');
    for (const o of report.options) {
      const inputs = { ...terms, ...defaultInputs(o.type) };
      const { maxPrice, safePrice, fuelBreakEven } = judge(o, inputs);
      close(money(o, { ...inputs, evPrice: maxPrice }).net, 0, 1e-3);
      close(money(o, inputs, { fuel: fuelBreakEven }).net, 0, 1e-3);
      equal(judge(o, { ...inputs, evPrice: safePrice - 1 }).verdict, 'switch');
      assert(judge(o, { ...inputs, evPrice: safePrice + 100 }).verdict !== 'switch', 'safe price is a real limit');
    }
  }));
  test('"Switch" is only said when every stress test passes', () => quiet(async () => {
    const { report } = await get('light');
    for (const evPrice of [600000, 900000, 1130000, 1500000]) {
      for (const o of report.options) {
        const j = judge(o, { ...terms, ...defaultInputs(o.type), evPrice });
        equal(j.tests.length, STRESS.length);
        if (j.verdict === 'switch') assert(j.net > 0 && j.tests.every((t) => t.net > 0));
        if (j.verdict === 'keep') atMost(j.net, 0);
      }
    }
  }));
  test('when the EV can do the round, nobody else’s work moves', async () => {
    const { report, plan } = await small(['diesel_van', 'diesel_van'], 100);
    const [o] = report.options;
    equal(o.method, 'same'); equal(o.ev.orderIds.join(), plan.routes[0].orderIds.join());
    equal(report.idle.length, 1);
  });
  test('an overloaded EV is never waved through', async () => {
    const { report } = await small(['diesel_van'], 300);
    const [o] = report.options;
    equal(o.method, 'replan'); greater(o.blockers.length, 0);
    equal(judge(o, { ...terms, ...defaultInputs(o.type), evPrice: 1 }).verdict, 'cannot', 'however cheap it is');
  });
  test('making a report leaves the live plan and fleet alone', () => quiet(async () => {
    const { s } = await get('heavy');
    const before = JSON.stringify([s.vehicles, s.orders, s.plan.metrics]);
    const { plan } = s;
    const again = await s.makeSwitchReport();
    equal(JSON.stringify([s.vehicles, s.orders, s.plan.metrics]), before);
    assert(s.plan === plan && !s.optimizing);
    const [a, b] = [(await get('heavy')).report, again].map((r) => JSON.stringify(r.options.map((o) => o.bill)));
    equal(a, b, 'and says the same thing twice');
  }));
  test('load decides the two demo days', () => quiet(async () => {
    const verdicts = async (day) => (await get(day)).report.options
      .map((o) => judge(o, { ...terms, ...defaultInputs(o.type) }).verdict);
    assert((await verdicts('heavy')).every((v) => v === 'keep'), 'heavy goods: do not buy');
    assert((await verdicts('light')).includes('close'), 'light parcels: at the right price');
  }));

  test('a charging stop keeps the battery and every promise', () => quiet(async () => {
    const { report } = await get('light');
    const o = report.options.map((x) => ({ ...x, inputs: { ...terms, ...defaultInputs(x.type) } }))
      .map((x) => ({ ...x, ...judge(x, x.inputs) })).sort((a, b) => b.net - a.net)[0];
    const stop = findCharger(o, report.chargers, o.inputs);
    equal(stop.status, 'found');
    assert(stop.from >= 0.1 && stop.to <= 1 && stop.to > stop.from, 'battery stays within its limits');
    assert(stop.queue > 0, 'some queue can be afforded');
    // A charger nobody could reach, and no charger at all, must not count.
    const [c] = report.chargers, far = (side) => ({ ...side, metres: side.metres.map((m) => m + 9e4) });
    equal(findCharger(o, [{ ...c, roads: { to: far(c.roads.to), from: far(c.roads.from) } }], o.inputs).status, 'none');
    // Straight lines once made a 20 km detour look like 1 km. No roads, no answer.
    equal(findCharger(o, [{ ...c, roads: null }], o.inputs).status, 'unknown');
    const leg = o.ev.legs[stop.afterStop];
    close(stop.detourKm, Math.max(0, (c.roads.to.metres[leg.fromIdx] + c.roads.from.metres[leg.toIdx]) / 1000 - leg.km), 1e-9);
    equal(findCharger(o, [], o.inputs).status, 'none');
    // Every order due before the van could finish charging: the stop must be refused.
    const strict = { ...o, ev: { ...o.ev, stops: o.ev.stops.map((s) => ({ ...s, deadline: s.serviceStart - (s.serviceStart > stop.arriveAt ? 200 : 0), late: 0 })) } };
    equal(findCharger(strict, report.chargers, o.inputs).status, 'none');
    // Money tighter than the wait leaves no queue to spare.
    equal(findCharger({ ...o, net: 0 }, report.chargers, o.inputs).queue <= stop.queue, true);
    equal(findCharger({ ...o, blockers: ['x'] }, report.chargers, o.inputs), null);
  }));

  test('charging slows after 80%, and map positions are read safely', () => {
    const van = VEHICLE_TYPES.ev_van;
    close(chargeMinutes(0.1, 0.8, van), van.refuelMinutes, 1e-9);
    close(chargeMinutes(0.8, 0.9, van), 2 * chargeMinutes(0.7, 0.8, van), 1e-9);
    equal(readPlace('22.6402, 86.4309').lon, 86.4309);
    for (const bad of ['', null, 'here', '122.6, 86', '22.6', '<b>1,2</b>']) equal(readPlace(bad), null);
  });
});

suite('The 2-minute check', () => {
  const base = { km: 60, load: 500, fuelSpend: 14000, days: 26, carrier: 'diesel', years: 5, rate: 10, mode: 'new', ...defaultInputs('diesel_van') };
  test('is close to the full report on the same van, and never rosier', () => quiet(async () => {
    const s = await storeWith({ stops: 0, types: [] });
    const pack = JSON.parse(readFileSync(new URL('../src/data/jamshedpur.json', import.meta.url)));
    s.workspace = demoWorkspace(pack, 'light');
    s.reindex(); s.ctx.depots = s.depots; s.osrm.usePack(pack);
    for (const o of (await s.makeSwitchReport()).options) {
      const slow = judge(o, base);
      const quick = quickCheck({ ...base, km: o.round.km, load: o.round.capacityUsedKg, fuelSpend: slow.parts.fuel * 26 });
      console.log(`    ${o.vehicle.callsign}: full ₹${slow.perMonth.toFixed(0)}, quick ₹${quick.perMonth.toFixed(0)} a month`);
      equal(quick.stops, o.ev.refuelStops);
      // Close, and if anything stricter: a short form must not oversell.
      atMost(Math.abs(quick.perMonth / slow.perMonth - 1), 0.10);
      atMost(quick.perMonth, slow.perMonth * 1.02);
    }
  }));
  test('more fuel burnt never makes the EV look worse', () => {
    let last = -Infinity;
    for (let f = 2000; f <= 60000; f += 2000) { const r = quickCheck({ ...base, fuelSpend: f }); greater(r.net, last); last = r.net; }
  });
  test('too heavy is a no at any price', () => {
    equal(quickCheck({ ...base, load: 1001, evPrice: 1000 }).verdict, 'cannot');
    assert(quickCheck({ ...base, load: 1000 }).verdict !== 'cannot');
  });
  test('a mistyped fuel bill is questioned', () => {
    assert(quickCheck({ ...base, fuelSpend: 1400 }).oddMileage && !quickCheck(base).oddMileage);
  });
  test('a shared link gives back the same answers and ignores nonsense', () => {
    const a = { ...readLink(''), km: 72, load: 640, fuelSpend: 15500, lang: 'hi', carrier: 'cng', mode: 'replace', resale: 250000 };
    equal(JSON.stringify(readLink(`#${writeLink(a)}`)), JSON.stringify(a));
    const bad = readLink('#km=-5&load=abc&days=99&lang=xx&carrier=__proto__&toString=1&rate=Infinity');
    equal(JSON.stringify(bad), JSON.stringify(readLink('')));
  });
  test('both languages say everything, for every answer', () => {
    const keys = (o) => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : [k]));
    equal(keys(TEXT.en).join(), keys(TEXT.hi).join());
    const seen = new Set();
    for (const x of [{ load: 1200 }, { km: 10, fuelSpend: 2500 }, { evPrice: 700000 }, { km: 100, fuelSpend: 26000 }]) {
      const a = { ...base, ...x }, r = quickCheck(a);
      seen.add(r.verdict);
      for (const l of ['en', 'hi']) { const s = TEXT[l].answer(r, a); assert(s.title && !/undefined|NaN|Infinity/.test(s.title + s.text)); }
    }
    equal([...seen].sort().join(), 'cannot,close,keep,switch');
  });
});

suite('The Van Diary', () => {
  const TODAY = '2026-12-26';
  const van = (entries, x = {}) => ({ carrier: 'diesel', days: 26, years: 5, rate: 10, mode: 'new', ...defaultInputs('diesel_van'), entries, ...x });
  const day = (i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
  const same = (n, km, load, kmpl = 14, price = 100) => Array.from({ length: n }, (_, i) => ({
    date: day(i), km, load, ...(i % 5 === 0 ? { litres: (km * 5) / kmpl, rupees: ((km * 5) / kmpl) * price, full: true } : {}),
  }));

  test('identical days give the same answer as the 2-minute check', () => {
    const { diesel } = ENERGY.pricePerUnit;
    const r = diaryReport(van(same(21, 70, 600, 14, diesel)));
    const q = quickCheck({ ...van([]), km: 70, load: 600, fuelSpend: (70 / 14) * diesel * 26 });
    close(r.perMonth, q.perMonth, 1e-6); close(r.maxPrice, q.maxPrice, 1e-3); close(r.co2PerYear, q.co2PerYear, 1e-3);
    equal(r.verdict, q.verdict);
    close(r.range[0], r.range[1], 1e-6);
  });
  test('mileage comes from full tank to full tank', () => {
    const f = (litres, full) => ({ litres, rupees: litres * 100, full });
    const e = [{ date: day(0), km: 500, load: 1, ...f(9, true) }, { date: day(1), km: 100, load: 1 }, { date: day(2), km: 50, load: 1, ...f(5, false) },
      { date: day(3), km: 130, load: 1, ...f(15, true) }, { date: day(4), km: 400, load: 1, ...f(3, false) }];
    const m = measureFuel(e);
    equal(m.km, 280); equal(m.litres, 20); close(m.kmPerUnit, 14, 1e-9);
    equal(measureFuel(e.slice(1)).kmPerUnit, undefined);
  });
  test('it says nothing until it has seen enough', () => {
    equal(diaryReport(van([])).ready, false);
    equal(diaryReport(van(same(6, 70, 600))).ready, false);
    equal(diaryReport(van(same(20, 70, 600).map(({ date, km, load }) => ({ date, km, load })))).ready, false);
    assert(diaryReport(van(same(7, 70, 600))).early && !diaryReport(van(same(14, 70, 600))).early);
  });
  test('one overloaded day is a no, and days off do not count as work', () => {
    const e = same(14, 90, 600); e[3].load = 1100;
    const r = diaryReport(van(e));
    equal(r.verdict, 'cannot'); equal(r.heavy, 1);
    const rest = same(14, 90, 600); rest[4].km = 0;
    equal(diaryReport(van(rest)).worked, 13);
  });
  test('the likely range holds the average, and is the same each time', () => {
    const r = diaryReport(van(exampleEntries(TODAY)));
    assert(r.ready && !r.early && r.range[0] < r.perMonth && r.perMonth < r.range[1]);
    equal(r.range.join(), diaryReport(van(exampleEntries(TODAY))).range.join());
    close(r.rows.reduce((a, x) => a + x.saved, 0) / r.rows.length * 26, r.perMonth, 1e-6);
  });
  test('impossible days are refused', () => {
    equal(readDate('29/02/2028'), '2028-02-29');
    for (const d of ['31/02/2026', '2026-13-01', '', null, 'today', '1/1/26']) equal(readDate(d), null);
    const ok = { date: TODAY, km: '60', load: '1,000', litres: '10', rupees: '₹950', full: 'Yes' };
    equal(readEntry(ok, TODAY).entry.load, 1000); equal(readEntry(ok, TODAY).entry.full, true);
    for (const [x, error] of [[{ date: '2026-12-27' }, 'date'], [{ km: -1 }, 'km'], [{ km: '' }, 'km'], [{ load: 'heavy' }, 'load'], [{ litres: '' }, 'litres'],
      [{ rupees: '' }, 'rupees'], [{ rupees: 95 }, 'price'], [{ km: Infinity }, 'km']]) equal(readEntry({ ...ok, ...x }, TODAY).error, error);
  });
  test('a sheet comes back exactly as it went out, and bad lines are named', () => {
    const e = exampleEntries(TODAY);
    const back = readCsv(writeCsv(e), TODAY);
    equal(back.bad.length, 0); equal(back.entries.length, e.length);
    close(diaryReport(van(back.entries)).perMonth, diaryReport(van(e)).perMonth, 1e-9);
    const mixed = readCsv('\uFEFFLoad;Date;KM\n500;25/12/2026;80\n\n500;40/12/2026;80\n1,200;24/12/2026;80', TODAY);
    equal(mixed.entries.length, 1); equal(mixed.bad.join(), '4,5');
    equal(readCsv('hello', TODAY).bad.join(), '1');
    equal(putEntry(putEntry([], { date: TODAY, km: 1 }), { date: TODAY, km: 2 }).length, 1);
  });
  test('damaged saved data never stops the page', () => {
    for (const raw of [null, '', '{', '[]', '5', '{"vans":5}', '{"vans":[null,3]}', '{"current":9,"vans":[{"entries":[null,{"date":"x"}],"evPrice":"free","carrier":"__proto__"}]}']) {
      const s = readState(raw);
      assert(s.vans[s.current] && s.vans[s.current].entries.length === 0 && s.vans[s.current].carrier === 'diesel');
    }
    const s = { lang: 'hi', current: 1, vans: [van([]), { ...van(exampleEntries(TODAY)), name: 'JH05' }] };
    const r = readState(JSON.stringify(s));
    equal(r.current, 1); equal(r.vans[1].name, 'JH05'); equal(JSON.stringify(r.vans[1].entries), JSON.stringify(s.vans[1].entries));
  });
  test('the diary says everything in both languages', () => {
    const keys = (o) => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : [k]));
    equal(keys(DIARY.en).join(), keys(DIARY.hi).join());
    assert(DIARY.en.limits !== TEXT.en.limits && DIARY.hi.limits !== TEXT.hi.limits);
  });
});

suite('a map that keeps up', () => {
  const at = (zoom, shift = 0) => {
    const k = TILE_SIZE * 2 ** zoom, c = project(86.2, 22.8);
    return { k, ox: Math.round(720 - c.x * k) + shift, oy: Math.round(405 - c.y * k), width: 1440, height: 810 };
  };
  const line = Array.from({ length: 400 }, (_, i) => ({ lon: 86.1 + i * 0.0005, lat: 22.8 + Math.sin(i / 20) * 0.02 }));
  test('a route line lands where the map says, and both ends survive thinning', () => {
    const v = at(11), pts = screenLine(v, line);
    assert(pts.length < line.length, 'points under a pixel apart are dropped');
    for (const [got, want] of [[pts[0], line[0]], [pts[pts.length - 1], line[line.length - 1]]]) {
      const p = project(want.lon, want.lat);
      close(got.x, p.x * v.k + v.ox, 1e-6); close(got.y, p.y * v.k + v.oy, 1e-6);
    }
  });
  test('the same view reuses the line, a new view or a longer line does not', () => {
    const a = screenLine(at(11), line);
    assert(screenLine(at(11), line) === a);
    const b = screenLine(at(11, 40), line);
    assert(b !== a); close(b[0].x - a[0].x, 40, 1e-6);
    line.push({ lon: 86.4, lat: 22.9 });
    assert(screenLine(at(11, 40), line) !== b);
    equal(screenLine(at(11, 90000), line), null);
  });
  test('ten vehicles get ten colours, none of them the warning or selection colour', () => {
    const colours = Array.from({ length: 10 }, (_, i) => vehicleColor(i));
    equal(new Set(colours).size, 10);
    assert(![C.gold, C.goldBright, C.danger].some((c) => colours.includes(c)));
  });
});

assert(OPTIMIZER.unservedPenalty > 1, 'config');
run();
