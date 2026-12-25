/**
 * ELECTRIC FLEET ENGINE
 *
 * Three questions an operator going electric has to answer, each worked out by
 * re-costing real routes with the same engine that planned them:
 *
 *   1. When should each vehicle charge?
 *   2. Is it actually cleaner and cheaper than the diesel it stands in for?
 *   3. Which diesel vehicle should be replaced first?
 */

import { CHARGING, ENERGY, GRID, VEHICLE_TYPES } from '../config.js';
import { lossMultiplier, planCharge } from './emissions.js';

const isElectric = (r) => VEHICLE_TYPES[r.vehicleType]?.energyType === 'bev';

/** The same round, driven by a different class of vehicle. */
function asType(engine, vehicle, route, typeKey) {
  return engine.evaluateRoute(
    { ...vehicle, id: `${vehicle.id}~${typeKey}`, type: typeKey, energyLevel: 1, available: true },
    route.orderIds, null, route.startMinutes,
  );
}

/** Tonight's charging sheet: one row per electric vehicle with work. */
export function chargingSheet(plan, ctx, policy) {
  return plan.routes.filter((r) => r.orderIds.length && isElectric(r) && r.charge).map((r) => {
    const type = VEHICLE_TYPES[r.vehicleType];
    const { kwh } = r.charge;
    const options = Object.fromEntries(CHARGING.policies.map(({ key }) => {
      const c = planCharge(type, kwh, r.endMinutes, r.startMinutes, key);
      return [key, { ...c, co2: kwh * c.intensity, bill: kwh * c.price }];
    }));
    return {
      vehicle: ctx.vehiclesById.get(r.vehicleId), route: r, policy,
      kwh, gridKwh: kwh * lossMultiplier(), meterKwh: kwh / (1 - GRID.chargerLoss),
      charge: r.charge, options, enRouteStops: r.refuelStops,
    };
  });
}

/**
 * Each electric round against its diesel equivalent. `breakEven` is the grid
 * intensity, at the power station, above which the diesel would be cleaner;
 * `dieselWinsAt` is the mileage it would need to be cleaner on today's grid.
 */
export function againstDiesel(plan, ctx, engine) {
  return plan.routes.filter((r) => r.orderIds.length && isElectric(r)).map((r) => {
    const vehicle = ctx.vehiclesById.get(r.vehicleId);
    const twin = VEHICLE_TYPES[r.vehicleType].dieselTwin;
    const diesel = asType(engine, vehicle, r, twin);
    return {
      vehicle, route: r, diesel, twin: VEHICLE_TYPES[twin].label,
      co2Saved: diesel.co2 - r.co2, costSaved: diesel.cost - r.cost,
      breakEven: r.units > 0 ? diesel.co2 / (r.units * lossMultiplier()) : null,
      // What the diesel manages on this round, and what it would need to win.
      dieselKmPerL: diesel.units > 0 ? diesel.km / diesel.units : null,
      dieselWinsAt: r.co2 > 0 ? (r.km * ENERGY.co2ePerUnit.diesel) / r.co2 : null,
    };
  });
}

/** Every combustion round re-costed as electric, best replacement first. */
export function electrifyNext(plan, ctx, engine) {
  return plan.routes.filter((r) => r.orderIds.length && !isElectric(r)).map((r) => {
    const vehicle = ctx.vehiclesById.get(r.vehicleId);
    const twin = VEHICLE_TYPES[r.vehicleType].evTwin;
    const ev = asType(engine, vehicle, r, twin);
    const blockers = [];
    if (!ev.feasible) blockers.push(ev.violations.find((v) => v.severity === 'hard').label);
    if (ev.refuelStops > 0) blockers.push(`needs ${ev.refuelStops} charging stop${ev.refuelStops > 1 ? 's' : ''} on the road`);
    if (ev.lateOrders > r.lateOrders) blockers.push(`${ev.lateOrders - r.lateOrders} more late deliveries`);
    if (ev.charge && !ev.charge.fits) blockers.push('cannot fully recharge before the next shift');
    return {
      vehicle, route: r, ev, twin: VEHICLE_TYPES[twin].label, feasible: ev.feasible, blockers,
      co2Saved: r.co2 - ev.co2, costSaved: r.cost - ev.cost,
    };
  }).sort((a, b) => (b.feasible - a.feasible) || (a.blockers.length - b.blockers.length) || (b.co2Saved - a.co2Saved));
}
