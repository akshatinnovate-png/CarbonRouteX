/**
 * THE 2-MINUTE CHECK
 *
 * The EV Switch Report needs a day of orders. Most owners will not type one in
 * for somebody they have never met. This asks four things they already know.
 *
 * Fuel is taken from the owner's own spending, not from our mileage model, so
 * the largest figure in the answer is a measured one. The electric side is
 * still our estimate. The money and the seven stress tests are the same code.
 */

import { CHARGING, ENERGY, VEHICLE_TYPES } from '../config.js';
import { edgeEnergy } from './energy.js';
import { intensityAt, lossMultiplier, planCharge, publicChargePrice } from './emissions.js';
import { judge } from './switch.js';

/** Average moving speed in town. Our assumption. */
const TOWN_KMH = 25;
/** Leaves at 08:00 and is parked again by 20:00. Our assumption. */
const LEAVE = 8 * 60, BACK = 20 * 60;
const RESERVE = 0.10, FAST_CHARGE = 0.70;
/** Outside this, the owner has probably mistyped something. km per L or kg. */
const PLAUSIBLE = { diesel: [7, 25], petrol: [6, 22], cng: [8, 30] };

/** One day of the same work in the electric van: what it needs and costs. */
export function evDay({ km, load }) {
  const ev = VEHICLE_TYPES.ev_van;
  // The van empties as it delivers, so on average it carries half its load.
  const { units } = edgeEnergy(ev, { lengthKm: km, grade: 0 }, TOWN_KMH, load / 2 / ev.capacityKg);
  const full = (ev.consumption / 100) * ev.rangeKm;
  const stops = Math.max(0, Math.ceil((units - full * (1 - RESERVE)) / (full * FAST_CHARGE)));
  const onRoad = Math.min(units, stops * full * FAST_CHARGE);
  const atBase = units - onRoad;
  const charge = planCharge(ev, atBase, BACK, LEAVE, CHARGING.default);
  return {
    units, stops, onRoad, atBase, fits: charge.fits, tooHeavy: load > ev.capacityKg,
    electricity: atBase * charge.price + onRoad * publicChargePrice(),
    upkeep: km * ev.costPerKm,
    waiting: (stops * ev.refuelMinutes) / 60 * ev.driverCostPerHr,
    co2: atBase * charge.intensity + onRoad * ENERGY.gridIntensity[13] * lossMultiplier(),
  };
}

/** What our own mileage model says a diesel van burns on that day, in litres. */
export function modelledDiesel({ km, load }) {
  const van = VEHICLE_TYPES.diesel_van;
  return edgeEnergy(van, { lengthKm: km, grade: 0 }, TOWN_KMH, load / 2 / van.capacityKg).units;
}

export const oddMileage = (carrier, kmPerUnit) => !(kmPerUnit >= PLAUSIBLE[carrier][0] && kmPerUnit <= PLAUSIBLE[carrier][1]);

/** @param a { km, load, fuelSpend, days, carrier, years, rate, mode, evPrice, oldPrice, resale, charger } */
export function quickCheck(a) {
  const ev = VEHICLE_TYPES.ev_van, old = VEHICLE_TYPES.diesel_van;
  const day = evDay(a);
  const fuel = a.fuelSpend / a.days;
  const fuelUnits = fuel / ENERGY.pricePerUnit[a.carrier];
  const mileage = a.km / fuelUnits;

  const blockers = [];
  if (day.tooHeavy) blockers.push('load');
  if (!day.fits) blockers.push('charge');
  const option = {
    type: 'diesel_van', evType: 'ev_van', method: 'same', blockers,
    round: { km: a.km },
    base: { bill: { fuel, electricity: 0, upkeep: a.km * old.costPerKm, driver: 0 } },
    bill: { fuel: 0, electricity: day.electricity, upkeep: day.upkeep, driver: day.waiting },
  };
  const co2 = fuelUnits * intensityAt(a.carrier) - day.co2;
  return {
    ...judge(option, a), stops: day.stops, mileage, oddMileage: oddMileage(a.carrier, mileage),
    capacityKg: ev.capacityKg, blockers, co2PerYear: co2 * a.days * 12,
  };
}
