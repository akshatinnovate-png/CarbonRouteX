/**
 * THE JAMSHEDPUR DEMO DAY
 *
 * Real places, real roads, made-up orders. The road network ships with the
 * app, so this day plans the same way with no internet connection at all.
 */

import {
  clearSession, clearWorkspace, emptyWorkspace, loadSession, loadWorkspace, saveSession, saveWorkspace,
} from './storage.js';
import { VEHICLE_TYPES } from '../config.js';

const BACKUP = 'carbonroute:workspace:before-demo';
const PACK_URL = new URL('../data/jamshedpur.json', import.meta.url);

export async function fetchDemoPack() {
  const res = await fetch(PACK_URL);
  if (!res.ok) throw new Error(`demo data returned ${res.status}`);
  return res.json();
}

/**
 * Two made-up days on the same real roads. `heavy` is the main demo. `light`
 * is the same stops with parcels at 30% of the weight and no electric vehicles
 * yet, because load is what decides whether an EV pays.
 */
export const DEMO_DAYS = [
  { key: 'heavy', label: 'Heavy goods, 2 EVs already' },
  { key: 'light', label: 'Light parcels, no EVs yet' },
];
const LIGHT = 0.3;

/** A complete workspace built from the pack. Ids are fixed, so plans repeat. */
export function demoWorkspace(pack, day = 'heavy') {
  const light = day === 'light';
  const ws = emptyWorkspace();
  const [depotName, lon, lat] = pack.depot;
  const place = (name) => ({ label: `${name}, Jamshedpur region`, short: name });
  ws.account = { name: 'Demo', org: 'Jamshedpur demo day', createdAt: Date.now() };
  ws.onboarded = true;
  ws.mode = 'LOGISTICS';
  ws.settings.demo = true;
  ws.settings.demoDay = light ? 'light' : 'heavy';
  ws.region = { label: 'Jamshedpur, Jharkhand', lon, lat, zoom: 11 };
  ws.depots = [{
    id: 'W-DEMO', name: `${depotName} depot (demo)`, lon, lat, ...place(depotName),
    dockCount: 4, openMinutes: 420, closeMinutes: 1260, createdAt: Date.now(),
  }];
  const fleet = light ? pack.fleet.map(([name, type, level]) => [
    name.replace('EV', 'VAN'), VEHICLE_TYPES[type].dieselTwin ?? type, level]) : pack.fleet;
  ws.vehicles = fleet.map(([callsign, type, energyLevel], i) => {
    const spec = VEHICLE_TYPES[type];
    return {
      id: `V-DEMO-${i + 1}`, callsign, registration: '', type, typeLabel: spec.label, driver: 'Unassigned',
      capacityKg: spec.capacityKg, energyType: spec.energyType, energyLevel, depotId: 'W-DEMO', lon, lat,
      heading: 0, status: 'idle', available: true, assignedOrders: [], routeId: null, progress: 0,
      telemetry: { odometerKm: 0 }, createdAt: Date.now(),
    };
  });
  ws.orders = pack.stops.map(([name, x, y, weightKg, priority, windowOpen, deadline, serviceMinutes], i) => ({
    id: `ORD-DEMO-${String(i + 1).padStart(2, '0')}`, ref: `DEMO-${101 + i}`, consignee: `Drop near ${name}`,
    goods: 'Demo parcel', notes: '', lon: x, lat: y, ...place(name), priority, weightKg: light ? Math.round(weightKg * LIGHT) : weightKg, windowOpen, deadline,
    serviceMinutes, status: 'pending', assignedVehicle: null, routeId: null, etaMinutes: null, deliveredAt: null,
    createdAt: Date.now(),
  }));
  ws.counters = { depot: 1, vehicle: ws.vehicles.length, order: ws.orders.length };
  return ws;
}

/** Switch this browser to the demo day, keeping whatever was here before. */
export async function startDemo(day = 'heavy', { stay = false } = {}) {
  const pack = await fetchDemoPack();
  const current = loadWorkspace();
  if (!current.settings.demo && (current.account || current.depots.length || current.orders.length)) {
    localStorage.setItem(BACKUP, JSON.stringify({ workspace: current, session: loadSession() }));
  }
  if (!saveWorkspace(demoWorkspace(pack, day))) throw new Error('this browser is not allowing storage');
  saveSession({ name: 'Demo', at: Date.now() });
  if (!stay || !location.hash) { location.replace(location.pathname); return; }
  // Same page, same tab, new day. A bare hash change would not reload.
  history.replaceState(null, '', location.pathname + location.hash);
  location.reload();
}

export const hasBackup = () => { try { return !!localStorage.getItem(BACKUP); } catch { return false; } };

/** Leave the demo and put back what was here before it. */
export function endDemo() {
  const raw = localStorage.getItem(BACKUP);
  clearWorkspace();
  clearSession();
  if (raw) {
    const { workspace, session } = JSON.parse(raw);
    saveWorkspace(workspace);
    if (session) saveSession(session);
    localStorage.removeItem(BACKUP);
  }
  location.replace(location.pathname);
}
