/**
 * EMISSIONS ENGINE
 *
 * Converts energy (in carrier units) into estimated CO2e.
 *
 * For liquid and gas fuels the intensity is a constant. For an electric vehicle
 * it is the grid intensity at the hour the battery was CHARGED. Driving moves
 * electrons that were made earlier, so the hour of driving changes nothing
 * directly; the hour of charging does. Plugging in at noon rather than at 19:00
 * is the lever, and on today's Indian grid it is worth about a fifth, not half.
 *
 * Electric figures include what is lost in the power lines and in the charger,
 * so they are comparable with a well-to-wheel fuel figure.
 *
 * All values are estimates from published factors. They are never presented as
 * measurements.
 */

import { CHARGING, ENERGY, GRID, VEHICLE_TYPES } from '../config.js';

const DAY = 1440;
const wrap = (m) => ((m % DAY) + DAY) % DAY;

/** kg CO2 per kWh at the power station, at a clock time. */
export function gridIntensityAt(minutes) {
  const h = wrap(minutes) / 60;
  const i = Math.floor(h), f = h - i;
  const a = ENERGY.gridIntensity[i % 24];
  return a + (ENERGY.gridIntensity[(i + 1) % 24] - a) * f;
}

/** kWh generated for each kWh that reaches a battery. */
export const lossMultiplier = () => 1 / ((1 - GRID.lineLoss) * (1 - GRID.chargerLoss));

/**
 * kg CO2e per carrier unit. For electricity: per kWh IN THE BATTERY when it is
 * charged at `minutes`, losses included.
 */
export function intensityAt(energyType, minutes = 0) {
  if (energyType !== 'bev') return ENERGY.co2ePerUnit[energyType];
  return gridIntensityAt(minutes) * lossMultiplier();
}

/** ₹ per carrier unit. For electricity: per kWh in the battery, at the meter's hourly rate. */
export function priceAt(energyType, minutes = 0) {
  if (energyType !== 'bev') return ENERGY.pricePerUnit[energyType] ?? 0;
  const h = wrap(minutes) / 60;
  const t = ENERGY.tariff;
  return (h >= t.solarFrom && h < t.solarTo ? t.solar : t.other) / (1 - GRID.chargerLoss);
}

/** A public fast charger does not offer the depot's tariff. */
export const publicChargePrice = () => ENERGY.tariff.publicFast / (1 - GRID.chargerLoss);

/* --- charging sessions ------------------------------------------------------
 * A session is an average over the hours it runs, not a single instant. The
 * route evaluator asks for thousands per second, so the day is integrated once.
 */
let table = null;
let tableKey = '';
function integral() {
  const key = `${ENERGY.gridIntensity.join()}|${Object.values(ENERGY.tariff).join()}|${Object.values(GRID).join()}`;
  if (table && key === tableKey) return table;
  const co2 = new Float64Array(2 * DAY + 1), price = new Float64Array(2 * DAY + 1);
  for (let m = 0; m < 2 * DAY; m++) {
    co2[m + 1] = co2[m] + intensityAt('bev', m + 0.5);
    price[m + 1] = price[m] + priceAt('bev', m + 0.5);
  }
  tableKey = key;
  table = { co2, price };
  return table;
}
let checked = 0;

function sessionMean(startMinutes, duration) {
  if (!table || (checked = (checked + 1) & 1023) === 0) integral();
  const from = Math.floor(wrap(startMinutes));
  const len = Math.min(DAY, Math.max(1, Math.round(duration)));
  return {
    intensity: (table.co2[from + len] - table.co2[from]) / len,
    price: (table.price[from + len] - table.price[from]) / len,
  };
}

/** Call after editing ENERGY or GRID at run time (sensitivity runs do). */
export function refreshGrid() { table = null; integral(); }

/**
 * Plan the depot recharge that replaces `kwh` after a route.
 *
 * The vehicle is parked from `returnMinutes` until it leaves again at the same
 * time on the next day it can. Charging has to fit in that gap.
 */
export function planCharge(type, kwh, returnMinutes, departMinutes, policy = CHARGING.default) {
  const duration = (kwh / (1 - GRID.chargerLoss) / (type.chargerKw || 7.4)) * 60;
  let nextDepart = departMinutes + DAY;
  while (nextDepart <= returnMinutes) nextDepart += DAY;
  const latest = nextDepart - duration;
  const fits = latest >= returnMinutes;

  let start = returnMinutes;
  if (fits && policy === 'overnight') {
    let t = returnMinutes - wrap(returnMinutes) + CHARGING.overnightStart;
    if (t < returnMinutes && t + DAY <= latest) t += DAY;
    start = Math.min(Math.max(t, returnMinutes), latest);
  } else if (fits && policy === 'smart') {
    let best = Infinity;
    for (let t = returnMinutes; ; t += 30) {
      const at = Math.min(t, latest);
      const s = sessionMean(at, duration);
      if (s.intensity < best - 1e-9) { best = s.intensity; start = at; }
      if (t >= latest) break;
    }
  }
  return {
    startMinutes: start, minutes: duration, endMinutes: start + duration, kwh, fits,
    nextDepart, ...sessionMean(start, duration),
  };
}

/** kg CO2e for `units` of carrier taken on board at `minutes`. */
export function co2e(vehicleTypeKey, units, minutes) {
  const type = typeof vehicleTypeKey === 'string' ? VEHICLE_TYPES[vehicleTypeKey] : vehicleTypeKey;
  return units * intensityAt(type.energyType, minutes);
}

/** The cleanest hour to plug in within a window (battery-side intensity). */
export function cleanestHour(fromHour = 0, toHour = 23) {
  let best = fromHour, bestV = Infinity;
  for (let h = fromHour; h <= toHour; h++) {
    const v = intensityAt('bev', (h % 24) * 60);
    if (v < bestV) { bestV = v; best = h % 24; }
  }
  return { hour: best, intensity: bestV };
}

/**
 * Attribute a route's emissions across causal buckets so the carbon panel can
 * say *why* a number is what it is rather than only what it is.
 */
export function attributeEmissions(legs) {
  const buckets = { baseline: 0, payload: 0, congestion: 0, terrain: 0 };
  for (const leg of legs) {
    const { factors, emissions } = leg;
    if (!factors) { buckets.baseline += emissions; continue; }
    const total = factors.load * factors.speed * factors.grade;
    if (total <= 0) { buckets.baseline += emissions; continue; }
    const base = emissions / total;
    buckets.baseline += base;
    buckets.payload += base * (factors.load - 1);
    buckets.congestion += base * factors.load * (factors.speed - 1);
    buckets.terrain += base * factors.load * factors.speed * (factors.grade - 1);
  }
  return buckets;
}

export const CARRIER_LABEL = {
  diesel: 'Diesel', cng: 'CNG', bev: 'Grid electricity',
};
