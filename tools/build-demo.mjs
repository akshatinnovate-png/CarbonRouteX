/**
 * Builds src/data/jamshedpur.json — the road network behind the demo day.
 *
 *   node --use-env-proxy tools/build-demo.mjs
 *
 * The places are real and were looked up on OpenStreetMap. The orders, weights
 * and vehicles are made up. The roads come from OSRM: one /table request for
 * times and distances, then a few long /route requests whose legs between them
 * cover every ordered pair of stops once.
 */
import { writeFileSync } from 'node:fs';
import { CHARGERS } from '../src/data/chargers.js';
import { decodePolyline, encodePolyline } from '../src/render/mercator.js';

const OSRM = 'https://router.project-osrm.org';
const DEPOT = ['Adityapur', 86.1590356, 22.7826736];
// name, lon, lat, kg, priority, window opens, deadline, minutes at the door
const STOPS = [
  ['Tata Main Hospital', 86.1814155, 22.8011423, 120, 'critical', 480, 600, 10],
  ['Telco Main Hospital', 86.2558816, 22.7683839, 140, 'critical', 480, 630, 10],
  ['Sakchi', 86.2086087, 22.8056277, 260, 'high', 540, 720, 8],
  ['Bistupur', 86.1768457, 22.7971927, 180, 'high', 540, 720, 6],
  ['Kadma', 86.1653564, 22.8098649, 90, 'standard', 480, 1080, 6],
  ['Sonari', 86.1693038, 22.8136029, 110, 'standard', 480, 1080, 6],
  ['Mango', 86.2231192, 22.8254724, 320, 'high', 540, 780, 8],
  ['Mango Bus Stand', 86.2116742, 22.8153862, 150, 'standard', 480, 1080, 6],
  ['Sidhgora', 86.2302396, 22.7989389, 130, 'standard', 480, 1080, 6],
  ['Baridih', 86.2409070, 22.7942310, 170, 'standard', 480, 1080, 6],
  ['Agrico', 86.2227387, 22.7992499, 80, 'standard', 480, 1080, 6],
  ['NIT Jamshedpur', 86.1478023, 22.7758993, 200, 'high', 540, 780, 8],
  ['Tatanagar Station', 86.2011172, 22.7682803, 240, 'high', 480, 660, 8],
  ['Jubilee Park', 86.1968878, 22.8120077, 60, 'standard', 480, 1080, 6],
  ['Keenan Stadium', 86.1907981, 22.8056931, 90, 'standard', 480, 1080, 6],
  ['City Centre Mall', 86.1793589, 22.7847984, 280, 'high', 600, 780, 10],
  ['Parsudih', 86.2154572, 22.7556816, 100, 'standard', 480, 1080, 6],
  ['Karandih', 86.2004887, 22.7501349, 110, 'standard', 480, 1080, 6],
  ['Govindpur', 86.2607250, 22.7427980, 190, 'standard', 480, 1080, 6],
  ['Gamharia', 86.1033806, 22.8094522, 420, 'high', 540, 780, 12],
  ['Seraikela', 85.9197320, 22.8232012, 380, 'standard', 540, 1020, 12],
  ['Chandil', 86.0153432, 22.9158478, 460, 'standard', 540, 1020, 12],
  ['Ghatshila', 86.5070340, 22.6650418, 520, 'standard', 540, 1020, 12],
  ['Musabani', 86.4096680, 22.5586862, 350, 'standard', 540, 1020, 12],
];
const FLEET = [
  ['EV 01', 'ev_van', 1], ['EV 02', 'ev_van', 1],
  ['VAN 03', 'diesel_van', 0.9], ['VAN 04', 'diesel_van', 0.9], ['TRUCK 05', 'diesel_truck', 0.9],
];

const points = [DEPOT, ...STOPS].map(([name, lon, lat]) => ({ name, lon, lat }));
const n = points.length;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const get = async (url) => {
  for (let i = 0; ; i++) {
    const res = await fetch(url);
    if (res.ok) return res.json();
    if (i === 3) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    await wait(3000 * (i + 1));
  }
};
const at = (i) => `${points[i].lon},${points[i].lat}`;

const table = await get(`${OSRM}/table/v1/driving/${points.map((_, i) => at(i)).join(';')}?annotations=duration,distance`);

// Some looked-up places are the middle of a town, not a kerb. Move each to the
// nearest road the router found for it, so every line starts where a stop is.
[DEPOT, ...STOPS].forEach((p, i) => {
  const [lon, lat] = table.sources[i].location;
  p[1] = lon; p[2] = lat; points[i].lon = lon; points[i].lat = lat;
});

// An Euler circuit of the complete directed graph: every ordered pair, once.
const left = points.map((_, i) => points.map((__, j) => j).filter((j) => j !== i));
const stack = [0], walk = [];
while (stack.length) {
  const v = stack[stack.length - 1];
  if (left[v].length) stack.push(left[v].pop()); else walk.push(stack.pop());
}
walk.reverse();

/** Drop points that move the line by less than `tol` metres. */
function simplify(pts, tol = 12) {
  if (pts.length < 3) return pts;
  const k = Math.cos((pts[0].lat * Math.PI) / 180) * 111320;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  const dx = (b.lon - a.lon) * k, dy = (b.lat - a.lat) * 110574, len2 = dx * dx + dy * dy;
  let far = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const px = (pts[i].lon - a.lon) * k, py = (pts[i].lat - a.lat) * 110574;
    const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
    const d = Math.hypot(px - t * dx, py - t * dy);
    if (d > far) { far = d; idx = i; }
  }
  return far <= tol ? [a, b] : [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)];
}

const lines = points.map(() => points.map(() => ''));
let worst = 0;
const CHUNK = 40;
for (let s = 0; s < walk.length - 1; s += CHUNK) {
  const part = walk.slice(s, s + CHUNK + 1);
  const json = await get(`${OSRM}/route/v1/driving/${part.map(at).join(';')}`
    + '?overview=false&steps=true&geometries=polyline6&continue_straight=false');
  json.routes[0].legs.forEach((leg, k) => {
    const [i, j] = [part[k], part[k + 1]];
    const pts = leg.steps.flatMap((st) => decodePolyline(st.geometry, 6));
    lines[i][j] = encodePolyline(simplify(pts), 5);
    worst = Math.max(worst, Math.abs(leg.distance - table.distances[i][j]));
  });
  await wait(1200);
}

// Roads to and from each listed charger near the demo, for the charging check.
const chargers = [];
for (const c of CHARGERS) {
  const t = await get(`${OSRM}/table/v1/driving/${c.lon},${c.lat};${points.map((_, i) => at(i)).join(';')}?annotations=duration,distance`);
  const column = (m) => m.slice(1).map((r) => Math.round(r[0])), row = (m) => m[0].slice(1).map(Math.round);
  chargers.push({
    lon: c.lon, lat: c.lat,
    to: { seconds: column(t.durations), metres: column(t.distances) },
    from: { seconds: row(t.durations), metres: row(t.distances) },
  });
  await wait(1200);
}

const missing = lines.flat().filter((l) => !l).length - n;
if (missing) throw new Error(`${missing} pairs have no road`);
const json = {
  about: 'Demo day in Jamshedpur. Places and roads are real (OpenStreetMap, routed by OSRM). Orders, weights and vehicles are made up.',
  attribution: '© OpenStreetMap contributors, ODbL. Routing by Project OSRM.',
  fetched: new Date().toISOString().slice(0, 10),
  depot: DEPOT, stops: STOPS, fleet: FLEET,
  durations: table.durations.map((r) => r.map(Math.round)),
  distances: table.distances.map((r) => r.map(Math.round)),
  chargers, lines,
};
writeFileSync(new URL('../src/data/jamshedpur.json', import.meta.url), JSON.stringify(json));
console.log(`${n} places, ${n * (n - 1)} roads. Largest table/route distance mismatch: ${Math.round(worst)} m.`);
