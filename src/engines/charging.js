/**
 * CHARGING STOP CHECK
 *
 * The planner knows an electric round needs a fast charge. It assumes the
 * charger is wherever the battery runs low. This asks the harder question: is
 * there a charger we know of that the round can really use?
 *
 * For every charger and every leg it drives the day again with the stop there,
 * and keeps it only if the battery never drops below its reserve and no
 * delivery that was on time becomes late.
 */

import { VEHICLE_TYPES } from '../config.js';
import { publicChargePrice } from './emissions.js';
import { ENERGY_RESERVE } from './plan.js';

/** Fast charging slows down after 80%. Half speed is our guess. */
const FAST_TO = 0.8, SLOW = 0.5;

/** Minutes to go from one battery level to another, both as 0–1. */
export function chargeMinutes(from, to, type) {
  const perShare = type.refuelMinutes / 0.7;
  const fast = Math.max(0, Math.min(to, FAST_TO) - Math.min(from, FAST_TO));
  const slow = Math.max(0, to - Math.max(from, FAST_TO));
  return (fast + slow / SLOW) * perShare;
}

/** Drive `ev` again with its one charge at `charger` during leg `at`. */
function tryStop(ev, type, charger, at, queue) {
  const full = (type.consumption / 100) * type.rangeKm;
  const reserve = full * ENERGY_RESERVE;
  const leg = ev.legs[at];
  const { to, from } = charger.roads;
  const km = [to.metres[leg.fromIdx] / 1000, from.metres[leg.toIdx] / 1000];
  // The same traffic and the same top speed as the leg it replaces.
  const drive = [to.seconds[leg.fromIdx], from.seconds[leg.toIdx]]
    .map((s, k) => Math.max((s / 60) * (leg.congestion ?? 1), (km[k] / type.maxSpeed) * 60));
  if (![...km, ...drive].every(Number.isFinite)) return null;
  const detourKm = Math.max(0, km[0] + km[1] - leg.km);
  const detourMinutes = Math.max(0, drive[0] + drive[1] - leg.minutes);
  const perKm = Math.max(leg.units / Math.max(leg.km, 1e-9), type.consumption / 100);

  const standing = ev.stops.map((s) => s.departure - s.arrival);
  const allStanding = standing.reduce((a, b) => a + b, 0);
  const idle = Math.max(0, ev.units - ev.legs.reduce((a, l) => a + l.units, 0));
  const stopUnits = (i) => (allStanding > 0 ? idle * (standing[i] / allStanding) : 0);

  let before = perKm * km[0], after = perKm * km[1];
  ev.legs.forEach((l, i) => { if (i < at) before += l.units; else if (i > at) after += l.units; });
  ev.stops.forEach((_, i) => { if (i < at) before += stopUnits(i); else after += stopUnits(i); });
  const arrive = full - before;
  const leave = Math.max(arrive, after + reserve);
  if (arrive < reserve || leave > full) return null;

  const minutes = chargeMinutes(arrive / full, leave / full, type);
  const early = ev.refuelEvents.filter((e) => e.kind === 'refuel' && e.atKm <= ev.legs[0].km + 1e-6);
  let clock = ev.stops[0].arrival - ev.legs[0].minutes - early.reduce((a, e) => a + e.minutes, 0);
  let arriveAt = null;
  for (let i = 0; i < ev.legs.length; i++) {
    if (i === at) {
      arriveAt = clock + drive[0];
      clock = arriveAt + queue + minutes + drive[1];
    } else clock += ev.legs[i].minutes;
    const s = ev.stops[i];
    if (!s) break;
    const start = Math.max(clock, s.windowOpen ?? 0);
    if (start - s.deadline > Math.max(0, s.late) + 1e-6) return null;
    clock = start + (s.departure - s.serviceStart);
  }
  return {
    charger, afterStop: at, detourKm, detourMinutes, minutes, arriveAt, backAt: clock,
    from: arrive / full, to: leave / full,
    next: ev.stops[at]?.address ?? null,
  };
}

const lost = (stop) => stop.minutes + stop.detourMinutes;

/**
 * @param option one judged option from the EV Switch Report
 * @param chargers each with `roads`, from OsrmService.roadsTo; null if unknown
 * @returns null when no charge is needed or the question does not apply, else
 *   { status: 'found', ...stop, queue } — `queue` is how long it could wait
 *     there every day before a delivery is late or the EV stops paying back
 *   { status: 'none', looked }
 *   { status: 'unknown' } — there are chargers, but no road distances to them
 *   { status: 'many', stops } — more than one charge, which this cannot check
 */
export function findCharger(option, chargers, inputs) {
  const { ev, blockers } = option;
  if (!ev?.refuelStops || blockers.length || !ev.stops.length) return null;
  if (ev.refuelStops > 1) return { status: 'many', stops: ev.refuelStops };
  const type = VEHICLE_TYPES[option.evType];
  const usable = chargers.filter((c) => c.roads);
  if (chargers.length && !usable.length) return { status: 'unknown' };
  let best = null;
  for (const c of usable) {
    for (let at = 0; at < ev.legs.length; at++) {
      const stop = tryStop(ev, type, c, at, 0);
      if (stop && (!best || lost(stop) < lost(best))) best = stop;
    }
  }
  if (!best) return { status: 'none', looked: usable.length };

  // What the owner can lose a day, in driver time, before the EV stops paying.
  const months = inputs.years * 12, i = inputs.rate / 1200;
  const annuity = i > 0 ? (1 - (1 + i) ** -months) / i : months;
  const spare = option.net / annuity / inputs.days;
  const wage = type.driverCostPerHr / 60;
  // The report already pays for one full-length charge.
  const extra = best.detourKm * (type.costPerKm + (type.consumption / 100) * publicChargePrice())
    + (lost(best) - type.refuelMinutes) * wage;
  const affordable = (spare - extra) / wage;
  let queue = 0;
  while (queue + 5 <= Math.min(affordable, 240) && tryStop(ev, type, best.charger, best.afterStop, queue + 5)) queue += 5;
  return { status: 'found', ...best, queue, pays: affordable >= 0 };
}

/** "22.64, 86.43", as copied from a map. */
export function readPlace(text) {
  const m = /^\s*\(?\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*\)?\s*$/.exec(text ?? '');
  if (!m) return null;
  const lat = Number(m[1]), lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}
