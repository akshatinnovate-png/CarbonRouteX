/**
 * OPTIMIZATION ENGINE
 *
 *   INPUT -> CONSTRAINTS -> CANDIDATE GENERATION -> ROUTE EVALUATION
 *         -> OBJECTIVE FUNCTION -> OPTIMIZATION -> VALIDATION -> SELECTED PLAN
 *
 * Two phases:
 *
 * 1. CONSTRUCTION — regret-2 insertion. Orders are inserted one at a time into
 *    the (vehicle, position) slot that costs least, but processed in order of
 *    *regret*: the order whose second-best option is much worse than its best
 *    goes first, because that is the one we would most regret leaving late.
 *    This produces a feasible, sensible plan in a fraction of a second.
 *
 * 2. IMPROVEMENT — simulated annealing. About half the moves are small
 *    (relocate a run of stops, swap, reverse, exchange route tails); the rest
 *    are "ruin and recreate": tear a cluster of neighbouring stops out of the
 *    plan and rebuild it greedily. Only the routes a move touches are
 *    re-evaluated. The search restarts from its best plan with a new seed.
 *
 * bench/ measures the result against published benchmark problems with known
 * best answers and, on small cases, against every possible plan.
 *
 * The whole run is cooperative: it yields to the browser every few
 * milliseconds so the map keeps animating at 60fps while the fleet is being
 * re-planned. That is deliberate — an optimiser that freezes the command centre
 * is useless in an operations room.
 */

import { OPTIMIZER, PRIORITY, SIM, VEHICLE_TYPES, PRESETS } from '../config.js';
import { clamp, rng, shuffle } from '../util/math.js';
import { finalisePlan, referenceFrom, scorePlan, normaliseWeights } from './plan.js';
import { haversineKm } from '../render/mercator.js';

/**
 * Yield to the browser. requestAnimationFrame stops completely in a hidden tab,
 * which would freeze a solve the moment the operator switched windows, so a
 * timer races it.
 */
const nextFrame = () => new Promise((resolve) => {
  let done = false;
  const go = () => { if (!done) { done = true; resolve(); } };
  requestAnimationFrame(go);
  setTimeout(go, 60);
});

export class Optimizer {
  constructor(planEngine, ctx) {
    this.plan = planEngine;
    this.ctx = ctx;
    this.running = false;
    this.cancelled = false;
  }

  cancel() { this.cancelled = true; }

  /* ---------------------------------------------------------------- */
  /* Baseline — deliberately naive, for honest counterfactuals         */
  /* ---------------------------------------------------------------- */

  /**
   * "What dispatch does without us": assign each order to the nearest depot's
   * next available vehicle round-robin, and visit stops in the order they were
   * booked. No sequencing, no load balancing, no carbon awareness.
   */
  buildBaseline(vehicles, orders, weights, startMinutes = SIM.dayStartMinutes) {
    const usable = vehicles.filter((v) => v.available);
    const assignment = new Map(usable.map((v) => [v.id, []]));
    if (!usable.length) return finalisePlan([], orders.map((o) => o.id), weights, this.ctx, { label: 'Baseline', baseline: true });

    const loads = new Map(usable.map((v) => [v.id, 0]));
    for (const o of orders) {
      // Nearest depot, then the least-loaded vehicle at that depot with room.
      let bestDepot = null, bestD = Infinity;
      for (const d of this.ctx.depots) {
        const dd = haversineKm(d.lon, d.lat, o.lon, o.lat);
        if (dd < bestD) { bestD = dd; bestDepot = d; }
      }
      const pool = usable.filter((v) => v.depotId === bestDepot.id);
      const candidates = (pool.length ? pool : usable)
        .filter((v) => loads.get(v.id) + o.weightKg <= VEHICLE_TYPES[v.type].capacityKg)
        .sort((a, b) => loads.get(a.id) - loads.get(b.id));
      // Nobody at that depot has room: try the others, but never overload a
      // vehicle. A baseline that broke the law would flatter every comparison.
      const chosen = candidates[0] || usable
        .filter((v) => loads.get(v.id) + o.weightKg <= VEHICLE_TYPES[v.type].capacityKg)
        .sort((a, b) => loads.get(a.id) - loads.get(b.id))[0];
      if (!chosen) continue;
      assignment.get(chosen.id).push(o.id);
      loads.set(chosen.id, loads.get(chosen.id) + o.weightKg);
    }
    const plan = this.plan.buildPlan(assignment, weights, { label: 'Baseline dispatch', baseline: true, startMinutes });
    plan.id = 'PLAN-BASELINE';
    return plan;
  }

  /* ---------------------------------------------------------------- */
  /* Phase 1 — regret-2 insertion                                      */
  /* ---------------------------------------------------------------- */

  async construct({ vehicles, orders, weights, startMinutes, ref, onProgress, rand }) {
    const usable = vehicles.filter((v) => v.available);
    const assignment = new Map(usable.map((v) => [v.id, []]));
    const routes = new Map(usable.map((v) => [v.id, this.plan.evaluateRoute(v, [], weights, startMinutes)]));
    const pending = orders.slice();
    const unserved = [];

    // Priority first: a critical order should claim the good slots.
    const priorityRank = { critical: 0, high: 1, standard: 2, economy: 3 };
    pending.sort((a, b) => (priorityRank[a.priority] - priorityRank[b.priority]) || (a.deadline - b.deadline));

    let processed = 0;
    let sliceStart = performance.now();

    while (pending.length) {
      if (this.cancelled) break;
      // Evaluate the best and second-best insertion for every pending order.
      let bestOrderIdx = -1, bestRegret = -Infinity, bestMove = null;
      for (let i = 0; i < pending.length; i++) {
        const order = pending[i];
        const options = this._insertionOptions(order, usable, assignment, routes, weights, startMinutes, ref);
        if (!options.length) continue;
        options.sort((a, b) => a.delta - b.delta);
        const regret = options.length > 1 ? options[1].delta - options[0].delta : options[0].delta * 0.5;
        // Scale regret by priority so urgent freight wins ties.
        const scaled = regret * (1 + (3 - priorityRank[order.priority]) * 0.22);
        if (scaled > bestRegret) { bestRegret = scaled; bestOrderIdx = i; bestMove = options[0]; }
      }
      if (bestOrderIdx === -1) {
        // Nothing can be inserted anywhere without a hard violation.
        unserved.push(...pending.map((o) => o.id));
        break;
      }
      const order = pending.splice(bestOrderIdx, 1)[0];
      const list = assignment.get(bestMove.vehicleId);
      list.splice(bestMove.position, 0, order.id);
      routes.set(bestMove.vehicleId, bestMove.route);
      processed++;

      if (performance.now() - sliceStart > OPTIMIZER.timeSliceMs) {
        onProgress?.({ phase: 'construct', done: processed, total: orders.length });
        await nextFrame();
        sliceStart = performance.now();
      }
    }
    return { assignment, routes, unserved };
  }

  /** All feasible (vehicle, position) insertions for one order, with deltas. */
  _insertionOptions(order, vehicles, assignment, routes, weights, startMinutes, ref) {
    const options = [];
    // Identical empty vehicles are interchangeable, so only one is tried.
    const seenEmpty = new Set();
    for (const vehicle of vehicles) {
      const current = assignment.get(vehicle.id);
      const type = VEHICLE_TYPES[vehicle.type];
      if (!current.length) {
        const twin = `${vehicle.type}|${vehicle.depotId}|${vehicle.energyLevel}`;
        if (seenEmpty.has(twin)) continue;
        seenEmpty.add(twin);
      }
      const load = current.reduce((a, id) => a + this.ctx.ordersById.get(id).weightKg, 0);
      if (load + order.weightKg > type.capacityKg) continue;       // hard capacity gate
      const before = routes.get(vehicle.id);
      const beforeCost = this._routeCost(before, weights, ref);
      for (const pos of this._promisingPositions(vehicle, current, order.id, 6)) {
        const next = current.slice();
        next.splice(pos, 0, order.id);
        const route = this.plan.evaluateRoute(vehicle, next, weights, startMinutes);
        if (route.violations.some((v) => v.severity === 'hard')) continue;
        options.push({
          vehicleId: vehicle.id, position: pos, route,
          delta: this._routeCost(route, weights, ref) - beforeCost,
        });
      }
    }
    return options;
  }

  /**
   * The positions in a route where an order adds the least road, cheapest
   * first. Reading the matrix is hundreds of times cheaper than costing a
   * route, so this decides which few insertions deserve a full evaluation.
   */
  _promisingPositions(vehicle, list, orderId, keep) {
    const n = list.length;
    if (n + 1 <= keep) return Array.from({ length: n + 1 }, (_, i) => i);
    const m = this.plan.matrix;
    const depot = m.idx(vehicle.depotId);
    const o = m.idx(orderId);
    if (depot < 0 || o < 0 || !m.distances) return Array.from({ length: n + 1 }, (_, i) => i);
    const cost = (a, b) => m.distances[a][b] + m.durations[a][b] * 8;
    const ranked = [];
    let prev = depot;
    for (let i = 0; i <= n; i++) {
      const next = i < n ? m.idx(list[i]) : depot;
      ranked.push([cost(prev, o) + cost(o, next) - cost(prev, next), i]);
      prev = next;
    }
    ranked.sort((a, b) => a[0] - b[0]);
    return ranked.slice(0, keep).map((x) => x[1]);
  }

  /** Route-level scalarisation, consistent with the global objective. */
  _routeCost(route, weights, ref) {
    if (!route) return 0;
    return weights.time * (route.minutes / ref.minutes)
      + weights.cost * (route.cost / ref.cost)
      + weights.emissions * (route.co2 / ref.co2)
      + weights.distance * (route.km / ref.km)
      + weights.reliability * (1 - route.reliability)
      + (route.lateWeighted / ref.minutes) * OPTIMIZER.lateMinutePenalty;
  }

  /* ---------------------------------------------------------------- */
  /* Phase 2 — simulated annealing                                     */
  /* ---------------------------------------------------------------- */

  /**
   * The plan score without building a plan. Identical to
   * scorePlan(finalisePlan(...)) — a test holds the two together — but cheap
   * enough to call on every one of the search's iterations.
   */
  quickScore(routes, unserved, weights, ref) {
    let minutes = 0, km = 0, co2 = 0, cost = 0, stops = 0, lateOrders = 0, lateWeighted = 0;
    let hard = 0, reliability = 0, active = 0;
    for (const r of routes.values()) {
      minutes += r.minutes; km += r.km; co2 += r.co2; cost += r.cost;
      stops += r.stops.length; lateOrders += r.lateOrders; lateWeighted += r.lateWeighted;
      if (!r.feasible) for (const v of r.violations) if (v.severity === 'hard') hard++;
      if (r.orderIds.length) { active++; reliability += r.reliability; }
    }
    let dropped = 0;
    for (const id of unserved) dropped += PRIORITY[this.ctx.ordersById.get(id)?.priority]?.weight ?? 1;
    const rel = active ? reliability / active : 1;
    const onTime = stops ? (stops - lateOrders) / stops : 1;
    return weights.time * (minutes / ref.minutes) + weights.cost * (cost / ref.cost)
      + weights.emissions * (co2 / ref.co2) + weights.distance * (km / ref.km)
      + weights.reliability * (1 - rel * onTime)
      + (lateWeighted / ref.minutes) * OPTIMIZER.lateMinutePenalty
      + dropped * OPTIMIZER.unservedPenalty + hard * OPTIMIZER.hardPenalty;
  }

  async improve({ assignment, routes, unserved, vehicles, weights, startMinutes, ref, iterations, onProgress, rand }) {
    const usable = vehicles.filter((v) => v.available);
    if (usable.length === 0) return { assignment, routes, unserved, history: [] };

    const search = this._searchContext(usable, assignment, unserved);
    let state = { lists: cloneAssignment(assignment), routes: new Map(routes), unserved: [...unserved] };
    let current = this.quickScore(state.routes, state.unserved, weights, ref);
    let best = current;
    let bestState = snapshot(state);
    const history = [{ iteration: 0, score: current, best }];

    // A small round is cheap to search, so search it several times from hot.
    const small = [...state.lists.values()].flat().length + state.unserved.length <= 12;
    const rounds = small ? 4 : Math.max(1, OPTIMIZER.restarts);
    const perRound = Math.max(1, Math.round(iterations / rounds));
    let sliceStart = performance.now();
    let it = 0;

    for (let round = 0; round < rounds && !this.cancelled; round++) {
      if (round > 0) { state = snapshot(bestState); current = best; }
      // Later rounds start cooler: they refine the best plan, not rediscover it.
      const t0 = OPTIMIZER.startTemp * Math.min(best, 2) * (small ? 1 + round * 3 : round === 0 ? 1 : 0.35);
      const t1 = OPTIMIZER.endTemp * Math.min(best, 2);
      for (let k = 0; k < perRound; k++, it++) {
        if (this.cancelled) break;
        const temp = t0 * Math.pow(t1 / t0, k / perRound);
        const move = rand() < OPTIMIZER.ruinShare
          ? this._ruinAndRecreate(state, search, { weights, startMinutes, ref, rand })
          : this._localMove(state, search, rand);

        if (move) {
          const undo = [];
          let changed = false;
          for (const [vid, list] of move.lists) {
            undo.push([vid, state.routes.get(vid)]);
            const route = move.routes?.get(vid)
              || this.plan.evaluateRoute(this.ctx.vehiclesById.get(vid), list, weights, startMinutes);
            if (route !== state.routes.get(vid)) changed = true;
            state.routes.set(vid, route);
          }
          const dropped = move.unserved || state.unserved;
          const candidate = changed || move.unserved
            ? this.quickScore(state.routes, dropped, weights, ref) : Infinity;
          const delta = candidate - current;
          if (delta <= 0 || rand() < Math.exp(-delta / temp)) {
            for (const [vid, list] of move.lists) state.lists.set(vid, list);
            state.unserved = dropped;
            current = candidate;
            if (candidate < best - 1e-9) { best = candidate; bestState = snapshot(state); }
          } else {
            for (const [vid, r] of undo) state.routes.set(vid, r);
          }
        }

        if ((it & 63) === 0) history.push({ iteration: it, score: current, best, temp });
        if (performance.now() - sliceStart > OPTIMIZER.timeSliceMs) {
          onProgress?.({ phase: 'anneal', done: it, total: iterations, score: current, best, temp });
          await nextFrame();
          sliceStart = performance.now();
        }
      }
    }

    history.push({ iteration: iterations, score: best, best });
    return { assignment: bestState.lists, routes: bestState.routes, unserved: bestState.unserved, history };
  }

  /** Lookups the search needs thousands of times: loads, limits, neighbours. */
  _searchContext(vehicles, assignment, unserved) {
    const ids = [...unserved];
    for (const list of assignment.values()) ids.push(...list);
    const weight = new Map(ids.map((id) => [id, this.ctx.ordersById.get(id)?.weightKg ?? 0]));
    const m = this.plan.matrix;
    const near = new Map(ids.map((id) => {
      const i = m.idx(id);
      const others = ids.filter((x) => x !== id);
      if (i >= 0 && m.distances) {
        others.sort((a, b) => (m.distances[i][m.idx(a)] ?? Infinity) - (m.distances[i][m.idx(b)] ?? Infinity));
      }
      return [id, others.slice(0, 40)];
    }));
    return {
      mixed: new Set(vehicles.map((v) => v.type)).size > 1,
      vehicles, ids, weight, near, index: m.indexById,
      capacity: new Map(vehicles.map((v) => [v.id, VEHICLE_TYPES[v.type].capacityKg])),
    };
  }

  /**
   * Ruin and recreate, after Christiaens & Vanden Berghe (2020), "Slack
   * Induction by String Removals": pull a run of consecutive stops out of each
   * of a few neighbouring routes, then put every stop back where it costs least.
   */
  _ruinAndRecreate(state, search, { weights, startMinutes, ref, rand }) {
    const { ids, near, weight, capacity, vehicles, index } = search;
    if (!ids.length) return null;
    const m = this.plan.matrix;
    const D = m.distances, T = m.durations;
    const road = (i, j) => D[i][j] + T[i][j] * 8;

    let busy = 0, placed = 0;
    for (const l of state.lists.values()) if (l.length) { busy++; placed += l.length; }
    const longest = Math.max(1, Math.min(10, placed / Math.max(busy, 1)));
    const maxStrings = Math.max(1, (4 * 8) / (1 + longest) - 1);
    let strings = 1 + Math.floor(rand() * maxStrings);

    const owner = new Map();
    for (const [vid, l] of state.lists) for (const id of l) owner.set(id, vid);
    const pool = state.unserved;
    const seed = pool.length && rand() < 0.4
      ? pool[Math.floor(rand() * pool.length)] : ids[Math.floor(rand() * ids.length)];

    const removed = new Set(pool.length <= 6 ? pool : pool.filter(() => rand() < 6 / pool.length));
    const lists = new Map();
    // In a mixed fleet, sometimes clear whole rounds: which vehicle does which
    // round matters as much as the order inside it.
    if (search.mixed && rand() < OPTIMIZER.wholeRounds) {
      const busyIds = [...state.lists.keys()].filter((id) => state.lists.get(id).length);
      for (let k = 0; k < 2 && busyIds.length; k++) {
        const [vid] = busyIds.splice(Math.floor(rand() * busyIds.length), 1);
        for (const x of state.lists.get(vid)) removed.add(x);
        lists.set(vid, []);
      }
      strings = 0;
    }
    for (const id of [seed, ...near.get(seed)]) {
      if (strings <= 0) break;
      const vid = owner.get(id);
      if (!vid || lists.has(vid)) continue;
      const list = state.lists.get(vid);
      const len = 1 + Math.floor(rand() * Math.min(list.length, longest));
      const at = list.indexOf(id);
      const lo = Math.max(0, at - len + 1), hi = Math.min(at, list.length - len);
      const from = lo + Math.floor(rand() * (hi - lo + 1));
      for (const x of list.slice(from, from + len)) removed.add(x);
      lists.set(vid, [...list.slice(0, from), ...list.slice(from + len)]);
      strings--;
    }
    if (!removed.size) return null;

    const routes = new Map();
    for (const [vid, list] of lists) {
      routes.set(vid, this.plan.evaluateRoute(this.ctx.vehiclesById.get(vid), list, weights, startMinutes));
    }
    const loads = new Map(vehicles.map((v) => [v.id,
      (lists.get(v.id) || state.lists.get(v.id)).reduce((a, id) => a + weight.get(id), 0)]));

    // Put them back at random, heaviest first, or farthest from the depot
    // first; variety matters more than any one rule being right.
    const order = [...removed];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]];
    }
    const rule = rand();
    if (rule > 0.4 && rule < 0.8) order.sort((a, b) => weight.get(b) - weight.get(a));
    else if (rule >= 0.8) {
      const d = index.get(vehicles[0].depotId);
      const sign = rule < 0.93 ? 1 : -1;
      order.sort((a, b) => sign * (D[d][index.get(b)] - D[d][index.get(a)]));
    }

    const left = pool.filter((id) => !removed.has(id));
    for (const id of order) {
      const o = index.get(id);
      const kg = weight.get(id);
      // Rank every slot in the fleet by added road, which is just arithmetic,
      // and fully cost only the best few of each vehicle type.
      const shortlist = new Map();
      const seenEmpty = new Set();
      for (const v of vehicles) {
        if (loads.get(v.id) + kg > capacity.get(v.id)) continue;
        const list = lists.get(v.id) || state.lists.get(v.id);
        if (!list.length) {
          const twin = `${v.type}|${v.depotId}|${v.energyLevel}`;
          if (seenEmpty.has(twin)) continue;
          seenEmpty.add(twin);
        }
        const depot = index.get(v.depotId);
        let bestAt = 0, bestAdd = Infinity, prev = depot;
        for (let i = 0; i <= list.length; i++) {
          const next = i < list.length ? index.get(list[i]) : depot;
          if (rand() >= 0.01) { // an occasional blind spot escapes ruts
            const add = road(prev, o) + road(o, next) - road(prev, next);
            if (add < bestAdd) { bestAdd = add; bestAt = i; }
          }
          prev = next;
        }
        if (bestAdd === Infinity) continue;
        const group = shortlist.get(v.type) || [];
        group.push({ add: bestAdd, at: bestAt, v, list });
        shortlist.set(v.type, group);
      }
      let bestDelta = Infinity, pick = null;
      for (const group of shortlist.values()) {
        if (group.length > 2) group.sort((x, y) => x.add - y.add);
        for (let g = 0; g < Math.min(2, group.length); g++) {
          const { v, at, list } = group[g];
          const next = list.slice();
          next.splice(at, 0, id);
          const route = this.plan.evaluateRoute(v, next, weights, startMinutes);
          if (!route.feasible) continue;
          const delta = this._routeCost(route, weights, ref)
            - this._routeCost(routes.get(v.id) || state.routes.get(v.id), weights, ref);
          if (delta < bestDelta) { bestDelta = delta; pick = { vid: v.id, next, route }; }
        }
      }
      if (!pick) { left.push(id); continue; }
      lists.set(pick.vid, pick.next);
      routes.set(pick.vid, pick.route);
      loads.set(pick.vid, loads.get(pick.vid) + kg);
    }
    return { lists, routes, unserved: left };
  }

  /** One small change. Returns the new stop lists, or null if it is pointless. */
  _localMove(state, search, rand) {
    const { vehicles, weight, capacity } = search;
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const all = vehicles.map((v) => v.id);
    const busy = all.filter((id) => state.lists.get(id).length);
    if (!busy.length) return null;
    const load = (list) => list.reduce((a, id) => a + weight.get(id), 0);
    const fits = (vid, list) => load(list) <= capacity.get(vid);
    if (search.mixed && rand() < 0.15) {
      // HAND OVER: two vehicles trade whole rounds.
      const a = pick(busy), b = pick(all);
      if (a === b) return null;
      const la = state.lists.get(a), lb = state.lists.get(b);
      return fits(a, lb) && fits(b, la) ? { lists: new Map([[a, lb.slice()], [b, la.slice()]]) } : null;
    }
    const roll = rand();

    if (roll < 0.35) {
      // RELOCATE a run of one to three stops, possibly reversed.
      const from = pick(busy), to = pick(all);
      const src = state.lists.get(from);
      const i = Math.floor(rand() * src.length);
      const run = src.slice(i, i + 1 + Math.floor(rand() * Math.min(3, src.length - i)));
      if (rand() < 0.4) run.reverse();
      const rest = src.filter((id) => !run.includes(id));
      const target = from === to ? rest : state.lists.get(to);
      const j = Math.floor(rand() * (target.length + 1));
      const next = [...target.slice(0, j), ...run, ...target.slice(j)];
      if (from === to) return new Set(next).size ? { lists: new Map([[from, next]]) } : null;
      return fits(to, next) ? { lists: new Map([[from, rest], [to, next]]) } : null;
    }
    if (roll < 0.60 && busy.length > 1) {
      // SWAP one stop between two vehicles.
      const a = pick(busy), b = pick(busy);
      if (a === b) return null;
      const la = state.lists.get(a).slice(), lb = state.lists.get(b).slice();
      const i = Math.floor(rand() * la.length), j = Math.floor(rand() * lb.length);
      [la[i], lb[j]] = [lb[j], la[i]];
      return fits(a, la) && fits(b, lb) ? { lists: new Map([[a, la], [b, lb]]) } : null;
    }
    if (roll < 0.75 && all.length > 1) {
      // 2-OPT*: two vehicles exchange the rest of their rounds.
      const a = pick(busy), b = pick(all);
      if (a === b) return null;
      const la = state.lists.get(a), lb = state.lists.get(b);
      const i = Math.floor(rand() * (la.length + 1)), j = Math.floor(rand() * (lb.length + 1));
      const na = [...la.slice(0, i), ...lb.slice(j)], nb = [...lb.slice(0, j), ...la.slice(i)];
      return fits(a, na) && fits(b, nb) ? { lists: new Map([[a, na], [b, nb]]) } : null;
    }
    // 2-OPT: reverse a stretch of one round.
    const vid = pick(busy);
    const list = state.lists.get(vid);
    if (list.length < 2) return null;
    const i = Math.floor(rand() * (list.length - 1));
    const j = i + 1 + Math.floor(rand() * (list.length - i - 1));
    return { lists: new Map([[vid, [...list.slice(0, i), ...list.slice(i, j + 1).reverse(), ...list.slice(j + 1)]]]) };
  }

  /* ---------------------------------------------------------------- */
  /* VALIDATION                                                        */
  /* ---------------------------------------------------------------- */

  /**
   * The annealer is allowed to *visit* infeasible states — that freedom is how
   * it escapes local optima — so the plan it hands back must be validated and,
   * if necessary, repaired before it can be published.
   *
   * Repair strategy: while a route breaks a hard constraint, eject its least
   * valuable stop (lowest priority, latest deadline) and try to reinsert it
   * elsewhere. Anything that cannot be placed lands in `unserved`, where the
   * alert system will surface it rather than it disappearing quietly.
   */
  validate({ assignment, routes, unserved }, weights, startMinutes) {
    const repairs = [];
    const priorityRank = { critical: 0, high: 1, standard: 2, economy: 3 };
    const out = [...unserved];

    for (const [vehicleId, orderIds] of assignment) {
      const vehicle = this.ctx.vehiclesById.get(vehicleId);
      if (!vehicle) continue;
      let list = [...orderIds];
      let route = routes.get(vehicleId) || this.plan.evaluateRoute(vehicle, list, weights, startMinutes);
      let guard = list.length + 2;
      while (list.length && route.violations.some((v) => v.severity === 'hard') && guard-- > 0) {
        // Eject the stop we would least regret losing.
        const ranked = list
          .map((id) => this.ctx.ordersById.get(id))
          .filter(Boolean)
          .sort((a, b) => (priorityRank[b.priority] - priorityRank[a.priority]) || (b.deadline - a.deadline));
        const victim = ranked[0];
        if (!victim) break;
        list = list.filter((id) => id !== victim.id);
        route = this.plan.evaluateRoute(vehicle, list, weights, startMinutes);
        repairs.push({ orderId: victim.id, from: vehicleId, reason: 'hard constraint violation' });
        out.push(victim.id);
      }
      assignment.set(vehicleId, list);
      routes.set(vehicleId, route);
    }

    // Try to place everything ejected somewhere legal before giving up on it.
    for (let i = out.length - 1; i >= 0; i--) {
      const order = this.ctx.ordersById.get(out[i]);
      if (!order) { out.splice(i, 1); continue; }
      let place = null;
      for (const [vehicleId, list] of assignment) {
        const vehicle = this.ctx.vehiclesById.get(vehicleId);
        if (!vehicle || !vehicle.available) continue;
        const load = list.reduce((a, id) => a + (this.ctx.ordersById.get(id)?.weightKg || 0), 0);
        if (load + order.weightKg > VEHICLE_TYPES[vehicle.type].capacityKg) continue;
        for (let pos = 0; pos <= list.length; pos++) {
          const trial = list.slice();
          trial.splice(pos, 0, order.id);
          const r = this.plan.evaluateRoute(vehicle, trial, weights, startMinutes);
          if (r.violations.some((v) => v.severity === 'hard')) continue;
          const added = r.lateWeighted * 1e4 + r.km - (routes.get(vehicleId)?.lateWeighted ?? 0) * 1e4 - (routes.get(vehicleId)?.km ?? 0);
          if (!place || added < place.added) place = { added, vehicleId, trial, r };
        }
      }
      if (place) {
        assignment.set(place.vehicleId, place.trial);
        routes.set(place.vehicleId, place.r);
        out.splice(i, 1);
      }
    }

    return { assignment, routes, unserved: out, repairs };
  }

  /* ---------------------------------------------------------------- */
  /* Public entry point                                                */
  /* ---------------------------------------------------------------- */

  /**
   * Full optimisation run.
   * @returns {{ plan, baseline, history, stats }}
   */
  async optimize({
    vehicles, orders, weights, startMinutes = SIM.dayStartMinutes,
    iterations = OPTIMIZER.maxIterations, onProgress, label = 'Optimised plan',
    baseline = null, seed = 7, warmStart = null, compareConventional = false,
  }) {
    this.cancelled = false;
    this.running = true;
    const t0 = performance.now();
    const w = normaliseWeights(weights);
    const rand = rng(seed);
    // Orders and vehicles are edited in place between runs. Start clean rather
    // than trust that every edit remembered to say so.
    this.plan.invalidate();
    this.plan.evaluations = 0;
    try {
      const openOrders = orders.filter((o) => o.status !== 'delivered' && o.status !== 'cancelled');
      const base = baseline || this.buildBaseline(vehicles, openOrders, w, startMinutes);
      const ref = referenceFrom(base);

      onProgress?.({ phase: 'analyse', done: 0, total: 1, message: `Analysing ${openOrders.length} orders across ${vehicles.filter((v) => v.available).length} vehicles` });
      await nextFrame();

      const built = await this.construct({ vehicles, orders: openOrders, weights: w, startMinutes, ref, onProgress, rand });
      if (this.cancelled) return null;

      // Begin from the best plan already in hand, so the result can never be
      // worse than the naive baseline or, on a replan, the plan being replaced.
      const start = this._bestStart([built, base, warmStart], { vehicles, orders: openOrders, weights: w, startMinutes, ref });
      const improved = await this.improve({
        ...start, vehicles, weights: w, startMinutes, ref, iterations, onProgress, rand,
      });
      if (this.cancelled) return null;

      const publish = (solution, weightsUsed, name) => {
        const fixed = this.validate(solution, weightsUsed, startMinutes);
        const p = finalisePlan([...fixed.routes.values()], fixed.unserved, w, this.ctx, { label: name, startMinutes });
        p.repairs = fixed.repairs;
        const scored = scorePlan(p, w, ref);
        p.score = scored.score;
        p.scoreBreakdown = scored;
        p.reference = ref;
        return p;
      };
      let plan = publish(improved, w, label);

      // What a competent cost-minimising planner would have done. Separates the
      // saving any good routing tool finds from the part carbon weighting adds.
      let conventional = null;
      if (compareConventional) {
        const cw = normaliseWeights({ time: 0, cost: 0.95, emissions: 0, distance: 0, reliability: 0.05 });
        // Planned from scratch, knowing nothing of the user's weights. Cost alone
        // is a bumpier search than a blend, so the opponent gets several tries
        // and keeps its best: a weak opponent would flatter us.
        let alt = null, altScore = Infinity;
        for (let k = 0; k < OPTIMIZER.opponentTries; k++) {
          const crand = rng(seed + 1 + k * 101);
          const cbuilt = await this.construct({ vehicles, orders: openOrders, weights: cw, startMinutes, ref, rand: crand });
          if (this.cancelled) return null;
          const s0 = this._bestStart([cbuilt, base], { vehicles, orders: openOrders, weights: cw, startMinutes, ref });
          const tried = await this.improve({
            ...s0, vehicles, weights: cw, startMinutes, ref, iterations: Math.round(iterations * 0.75), rand: crand,
          });
          if (this.cancelled) return null;
          const score = this.quickScore(tried.routes, tried.unserved, cw, ref);
          if (score < altScore) { alt = tried; altScore = score; }
        }
        conventional = publish(alt, cw, 'Cost-only optimiser');
        // Each search may stumble on the better answer to the other's question.
        // Let both plans use it, so neither row is ever beaten by accident.
        const same = (x, y) => x.metrics.unserved === y.metrics.unserved && x.metrics.lateOrders === y.metrics.lateOrders;
        if (conventional.score < plan.score - 1e-12) {
          plan = { ...conventional, label };
        } else if (same(plan, conventional) && plan.metrics.cost < conventional.metrics.cost) {
          conventional = { ...plan, label: 'Cost-only optimiser' };
        }
        conventional.id = 'PLAN-COST-ONLY';
      }

      const baseScored = scorePlan(base, w, ref);
      base.score = baseScored.score;
      base.scoreBreakdown = baseScored;
      base.reference = ref;

      const stats = {
        elapsedMs: Math.round(performance.now() - t0),
        routeEvaluations: this.plan.evaluations,
        matrixSize: this.plan.matrix.size,
        matrixEstimated: this.plan.matrix.estimated,
        iterations,
        improvement: base.score > 0 ? (base.score - plan.score) / base.score : 0,
      };
      return { plan, baseline: base, conventional, history: improved.history, stats, reference: ref };
    } finally {
      this.running = false;
    }
  }

  /**
   * Pick the best of several starting plans under the current conditions.
   * Accepts { assignment, routes, unserved } or a published plan.
   */
  _bestStart(candidates, { vehicles, orders, weights, startMinutes, ref }) {
    const open = new Set(orders.map((o) => o.id));
    let best = null, bestScore = Infinity;
    for (const c of candidates) {
      if (!c) continue;
      const lists = c.assignment || new Map(c.routes.map((r) => [r.vehicleId, r.orderIds]));
      const assignment = new Map(), routes = new Map();
      const placed = new Set();
      for (const v of vehicles) {
        if (!v.available) continue;
        const list = (lists.get(v.id) || []).filter((id) => open.has(id) && !placed.has(id));
        list.forEach((id) => placed.add(id));
        assignment.set(v.id, list);
        routes.set(v.id, this.plan.evaluateRoute(v, list, weights, startMinutes));
      }
      const unserved = [...open].filter((id) => !placed.has(id));
      const score = this.quickScore(routes, unserved, weights, ref);
      if (score < bestScore) { bestScore = score; best = { assignment, routes, unserved }; }
    }
    return best;
  }

  /* ---------------------------------------------------------------- */
  /* PARETO ENGINE                                                     */
  /* ---------------------------------------------------------------- */

  /**
   * Sample the weight simplex, optimise at each sample, and return the
   * non-dominated set across (cost, time, CO2e). These are real solutions —
   * each one can be selected and becomes the live fleet plan.
   */
  async frontier({ vehicles, orders, startMinutes, onProgress, samples = OPTIMIZER.paretoSamples, baseline }) {
    this.cancelled = false;
    const weightVectors = sampleWeights(samples);
    const candidates = [];
    const openOrders = orders.filter((o) => o.status !== 'delivered' && o.status !== 'cancelled');
    this.plan.invalidate();
    const base = baseline || this.buildBaseline(vehicles, openOrders, PRESETS.balanced, startMinutes);
    const ref = referenceFrom(base);
    const pool = [];

    for (let i = 0; i < weightVectors.length; i++) {
      if (this.cancelled) break;
      const w = weightVectors[i];
      onProgress?.({ phase: 'pareto', done: i, total: weightVectors.length, weights: w });
      const built = await this.construct({ vehicles, orders: openOrders, weights: w, startMinutes, ref, rand: rng(11 + i) });
      if (this.cancelled) break;
      // Short anneal per sample — the frontier needs breadth, not depth — but
      // start from whatever plan found so far already suits these weights best.
      const start = this._bestStart([built, base, ...pool], { vehicles, orders: openOrders, weights: w, startMinutes, ref });
      const improved = await this.improve({
        ...start, vehicles, weights: w, startMinutes, ref,
        iterations: Math.round(OPTIMIZER.maxIterations * 0.22), rand: rng(101 + i),
      });
      const repaired = this.validate(improved, w, startMinutes);
      const plan = finalisePlan([...repaired.routes.values()], repaired.unserved, w, this.ctx, { label: `Candidate ${i + 1}`, startMinutes });
      plan.id = `CAND-${String(i + 1).padStart(2, '0')}`;
      plan.weights = w;
      plan.reference = ref;
      candidates.push(plan);
      pool.push(plan);
    }

    // A plan found under one set of weights sometimes serves another better.
    // Give each weight vector the best plan anyone found.
    const improvedBy = candidates.map((c) => {
      let pick = c, score = scorePlan(c, c.weights, ref).score;
      for (const other of candidates) {
        const sc = scorePlan(other, c.weights, ref).score;
        if (sc < score - 1e-9) { score = sc; pick = other; }
      }
      return pick;
    });
    candidates.forEach((c, i) => {
      const pick = improvedBy[i];
      if (pick === c) return;
      c.routes = pick.routes; c.unserved = pick.unserved; c.metrics = pick.metrics; c.repairs = pick.repairs;
    });

    // Only plans that deliver as much as the best one compete. Otherwise a plan
    // could look cheap and clean simply by leaving parcels behind.
    const served = Math.min(...candidates.map((c) => c.metrics.unservedWeighted + c.metrics.hardViolations * 1e3));
    const complete = candidates.filter((c) => c.metrics.unservedWeighted + c.metrics.hardViolations * 1e3 <= served + 1e-9);
    const front = paretoFront(complete, [
      (p) => p.metrics.cost,
      (p) => p.metrics.minutes,
      (p) => p.metrics.co2,
      (p) => p.metrics.lateWeighted,
    ]);
    for (const c of candidates) c.onFrontier = front.includes(c);
    return { candidates, frontier: front, baseline: base, reference: ref };
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function cloneAssignment(map) {
  const out = new Map();
  for (const [k, v] of map) out.set(k, v.slice());
  return out;
}

const snapshot = (s) => ({ lists: new Map(s.lists), routes: new Map(s.routes), unserved: [...s.unserved] });

/** Evenly-ish spread weight vectors over the 5-objective simplex. */
export function sampleWeights(n) {
  const out = [];
  // Always include the named presets so the frontier contains recognisable
  // anchors the user can reason about.
  for (const p of Object.values(PRESETS)) out.push(normaliseWeights(p));
  const rand = rng(4242);
  const keys = ['time', 'cost', 'emissions', 'distance', 'reliability'];
  // Corner-biased Dirichlet-ish sampling: most useful trade-offs live near
  // the edges of the simplex, not in the middle.
  while (out.length < n) {
    const dominant = keys[Math.floor(rand() * keys.length)];
    const w = {};
    let total = 0;
    for (const k of keys) {
      const v = k === dominant ? 0.35 + rand() * 0.55 : rand() * 0.3;
      w[k] = v; total += v;
    }
    for (const k of keys) w[k] /= total;
    out.push(w);
  }
  return out.slice(0, n);
}

/** Non-dominated subset under "smaller is better" on every accessor. */
export function paretoFront(items, accessors) {
  const front = [];
  for (const a of items) {
    let dominated = false;
    for (const b of items) {
      if (a === b) continue;
      let allLE = true, anyLT = false;
      for (const f of accessors) {
        const fa = f(a), fb = f(b);
        if (fb > fa + 1e-9) { allLE = false; break; }
        if (fb < fa - 1e-9) anyLT = true;
      }
      if (allLE && anyLT) { dominated = true; break; }
    }
    if (!dominated) front.push(a);
  }
  return front;
}

export { clamp, shuffle };
