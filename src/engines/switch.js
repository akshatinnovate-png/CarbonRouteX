/**
 * EV SWITCH ENGINE
 *
 * "If I replace this vehicle with an electric one, does it pay?"
 *
 * Everything else stays put: the electric vehicle takes over one real round
 * from the current plan and only that round is costed again. So the whole
 * difference is the vehicle, not a lucky reshuffle of everybody's work.
 *
 * Only when the electric vehicle cannot do that round is the fleet planned
 * again around it. That search is not exact, so a swap could look good just
 * because its search got lucky. To stop that, every plan found for either
 * fleet is offered to the other, and each keeps the best one it can drive.
 */

import { ENERGY, SWITCH, VEHICLE_TYPES } from '../config.js';
import { publicChargePrice } from './emissions.js';
import { Optimizer } from './optimizer.js';
import { PlanEngine, finalisePlan, referenceFrom } from './plan.js';

const isElectric = (v) => VEHICLE_TYPES[v.type]?.energyType === 'bev';
const plural = (n, one, many) => `${n} more ${n > 1 ? many : one}`;

/** One day's bill, split so that each part can be questioned on its own. */
export function dayBill(plan) {
  const bill = { fuel: 0, electricity: 0, upkeep: 0, driver: 0, total: 0 };
  for (const r of plan.routes) {
    const type = VEHICLE_TYPES[r.vehicleType];
    let energy;
    if (type.energyType === 'bev') {
      const depot = r.charge?.kwh ?? 0;
      energy = depot * (r.charge?.price ?? 0) + (r.units - depot) * publicChargePrice();
      bill.electricity += energy;
    } else {
      energy = r.units * ENERGY.pricePerUnit[type.energyType];
      bill.fuel += energy;
    }
    const upkeep = r.km * type.costPerKm;
    bill.upkeep += upkeep;
    bill.driver += r.cost - energy - upkeep;
    bill.total += r.cost;
  }
  return bill;
}

/** What the new plan would do worse. Empty means the work still gets done. */
function problems(before, after, ev) {
  const a = before.metrics, b = after.metrics;
  const list = [];
  if (b.unserved > a.unserved) list.push(`${plural(b.unserved - a.unserved, 'order', 'orders')} could not be delivered`);
  if (b.lateOrders > a.lateOrders) list.push(plural(b.lateOrders - a.lateOrders, 'late delivery', 'late deliveries'));
  if (b.hardViolations > a.hardViolations) {
    list.push(ev?.violations.find((v) => v.severity === 'hard')?.label ?? 'the round cannot be driven');
  }
  if (ev?.charge && !ev.charge.fits) list.push('it cannot recharge before the next morning');
  return list;
}

/**
 * Test every combustion vehicle that has work in `plan`.
 * @returns {{ options, idle, fuelVehicles, estimated } | null}
 */
export async function planSwitch({
  plan, matrix, ctx, vehicles, orders, weights, startMinutes, chargePolicy,
  iterations = SWITCH.iterations, tries = SWITCH.tries, onProgress,
}) {
  // A typical morning: batteries and tanks full.
  const full = vehicles.filter((v) => v.available).map((v) => ({ ...v, energyLevel: 1 }));
  const lists = new Map(plan.routes.map((r) => [r.vehicleId, r.orderIds]));
  const fleet = (swapId) => {
    const list = full.map((v) => (v.id === swapId ? { ...v, type: VEHICLE_TYPES[v.type].evTwin } : v));
    const own = { ...ctx, vehiclesById: new Map(list.map((v) => [v.id, v])) };
    const engine = new PlanEngine(matrix, own);
    if (chargePolicy) engine.chargePolicy = chargePolicy;
    return { vehicles: list, engine, optimizer: new Optimizer(engine, own) };
  };
  const drive = (f) => f.engine.buildPlan(
    new Map(f.vehicles.map((v) => [v.id, lists.get(v.id) ?? []])), weights, { startMinutes },
  );

  const now = fleet(null);
  const today = drive(now);
  const fuelled = full.filter((v) => !isElectric(v) && VEHICLE_TYPES[v.type]?.evTwin);
  const working = fuelled.filter((v) => lists.get(v.id)?.length);

  /** Plan both fleets afresh and let each use the other's discoveries. */
  const replanned = new Map();
  const replan = async (vehicle, f) => {
    // Two vehicles of one class at one depot are the same question.
    const key = `${vehicle.type}|${vehicle.depotId}`;
    if (replanned.has(key)) return replanned.get(key);
    const pool = [today];
    const ref = referenceFrom(today);
    for (const side of [now, f]) {
      for (let k = 0; k < tries; k++) {
        const found = await side.optimizer.optimize({
          vehicles: side.vehicles, orders, weights, startMinutes, iterations, seed: 7 + k * 101, warmStart: today,
        });
        if (!found) return null;
        pool.push(found.plan);
      }
    }
    const settle = (side) => {
      const best = side.optimizer._bestStart(pool, { vehicles: side.vehicles, orders, weights, startMinutes, ref });
      return finalisePlan([...best.routes.values()], best.unserved, weights, side.engine.ctx, { startMinutes });
    };
    const pair = { before: settle(now), after: settle(f), evId: vehicle.id };
    replanned.set(key, pair);
    return pair;
  };

  const options = [];
  for (const vehicle of working) {
    onProgress?.({ phase: 'switch', done: options.length, total: working.length, message: `Testing ${vehicle.callsign}` });
    const f = fleet(vehicle.id);
    let before = today, after = drive(f), method = 'same';
    let ev = after.routes.find((r) => r.vehicleId === vehicle.id);
    let blockers = problems(before, after, ev);
    const why = blockers;
    if (blockers.length) {
      const pair = await replan(vehicle, f);
      if (!pair) return null;
      ({ before, after } = pair); method = 'replan';
      ev = after.routes.find((r) => r.vehicleId === pair.evId);
      blockers = problems(before, after, ev);
    }
    options.push({
      vehicle, type: vehicle.type, evType: VEHICLE_TYPES[vehicle.type].evTwin, method, why, blockers, ev,
      round: today.routes.find((r) => r.vehicleId === vehicle.id),
      base: { bill: dayBill(before), co2: before.metrics.co2 }, bill: dayBill(after),
      co2PerDay: before.metrics.co2 - after.metrics.co2,
    });
  }
  return {
    options, idle: fuelled.filter((v) => !lists.get(v.id)?.length), fuelVehicles: fuelled.length,
    estimated: matrix.estimated,
  };
}

/* ------------------------------------------------------------------ */
/* Money                                                               */
/* ------------------------------------------------------------------ */

/** What `perMonth` for `months` is worth today when money costs `annualPct`. */
export function presentValue(perMonth, months, annualPct) {
  const i = annualPct / 1200;
  return i > 0 ? (perMonth * (1 - (1 + i) ** -months)) / i : perMonth * months;
}

/** Months to clear `extra` at that interest, or Infinity if it never clears. */
export function paybackMonths(extra, perMonth, annualPct) {
  if (extra <= 0) return 0;
  if (perMonth <= 0) return Infinity;
  const i = annualPct / 1200;
  if (i === 0) return extra / perMonth;
  const left = 1 - (extra * i) / perMonth;
  return left > 0 ? -Math.log(left) / Math.log(1 + i) : Infinity;
}

/** The ways this could go wrong, one at a time. */
export const STRESS = [
  { key: 'fuel', label: 'Fuel gets 10% cheaper', fuel: 0.9 },
  { key: 'mileage', label: 'Your vehicle does 20% more km per litre than we think', fuel: 1 / 1.2 },
  { key: 'power', label: 'Electricity gets 20% dearer', power: 1.2 },
  { key: 'price', label: 'The EV costs 10% more than quoted', evPrice: 1.1 },
  { key: 'days', label: 'It works one day in five less', days: 0.8 },
  { key: 'upkeep', label: 'It saves nothing on upkeep', noUpkeep: true },
  { key: 'driver', label: 'Time saved is worth nothing (monthly salaries)', noDriver: true },
];

/**
 * @param inputs { mode: 'new'|'replace', evPrice, oldPrice, resale, charger, days, years, rate }
 *   new     — a vehicle is being bought anyway, so only the difference counts
 *   replace — a working vehicle is sold, so its resale value counts
 */
export function money(option, inputs, stress = {}) {
  const { base } = option;
  const d = (k) => base.bill[k] - option.bill[k];
  const fuel = d('fuel') * (stress.fuel ?? 1);
  const power = option.bill.electricity * (stress.power ?? 1) - base.bill.electricity * (stress.power ?? 1);
  const upkeep = stress.noUpkeep ? Math.min(0, d('upkeep')) : d('upkeep');
  const driver = stress.noDriver ? Math.min(0, d('driver')) : d('driver');
  const days = inputs.days * (stress.days ?? 1);
  const perDay = fuel - power + upkeep + driver;
  const perMonth = perDay * days;
  const months = inputs.years * 12;
  const instead = inputs.mode === 'replace' ? inputs.resale : inputs.oldPrice;
  const extra = inputs.evPrice * (stress.evPrice ?? 1) + inputs.charger - instead;
  const worth = presentValue(perMonth, months, inputs.rate);
  return {
    parts: { fuel, power: -power, upkeep, driver }, perDay, perMonth, extra,
    payback: paybackMonths(extra, perMonth, inputs.rate),
    net: worth - extra,
    /** The most this EV is worth to this fleet. */
    maxPrice: Math.max(0, worth + instead - inputs.charger),
    /** Fuel price, as a share of today's, at which the two come out equal. */
    fuelBreakEven: d('fuel') > 0
      ? (extra / presentValue(1, months, inputs.rate) / days + power - upkeep - driver) / d('fuel') : null,
  };
}

/**
 * switch — pays back in time, and still does in every stress test
 * close  — pays back in time, but at least one stress test breaks it
 * keep   — does not pay back in time
 * cannot — the fleet could not do its work
 */
export function judge(option, inputs) {
  const result = money(option, inputs);
  const tests = STRESS.map((s) => ({ ...s, ...money(option, inputs, s) }));
  const all = money(option, inputs, Object.assign({}, ...STRESS, { fuel: 0.9 / 1.2 }));
  /** Pay less than this and it still pays back if any one of those goes wrong. */
  const safePrice = Math.min(result.maxPrice / 1.1, ...tests.map((t) => t.maxPrice));
  const verdict = option.blockers.length ? 'cannot'
    : !(result.net > 0) ? 'keep'
      : tests.every((t) => t.net > 0) ? 'switch' : 'close';
  // Same kind of driving, just more of it: how long the round has to be to pay.
  const needed = result.extra / presentValue(1, inputs.years * 12, inputs.rate) / inputs.days;
  const kmNeeded = option.method === 'same' && result.perDay > 0 && needed > 0
    ? (option.round.km * needed) / result.perDay : null;
  return { ...result, tests, all, verdict, safePrice, kmNeeded };
}

const RANK = { switch: 0, close: 1, keep: 2, cannot: 3 };
export const rankOptions = (rows) => [...rows].sort((a, b) => RANK[a.verdict] - RANK[b.verdict] || b.net - a.net);

/** What is still owed after each month, interest included. Positive is profit. */
export function balanceLine({ extra, perMonth }, { years, rate }) {
  const points = [{ x: 0, y: -extra }];
  for (let m = 1; m <= years * 12; m++) points.push({ x: m, y: points[m - 1].y * (1 + rate / 1200) + perMonth });
  return points;
}

/** Starting figures for one kind of vehicle. Every one can be typed over. */
export function defaultInputs(type) {
  const evType = VEHICLE_TYPES[type].evTwin;
  const oldPrice = SWITCH.price[type];
  return {
    evPrice: SWITCH.price[evType], oldPrice, resale: Math.round(oldPrice * SWITCH.resaleShare), charger: SWITCH.charger[evType],
  };
}
