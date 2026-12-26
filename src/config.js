/**
 * CarbonRoute — Global configuration.
 *
 * Every physical constant used by the energy, emissions and cost engines lives
 * here so the model is auditable in one place. Geography, roads and travel
 * times are NOT configured here: those come from real OpenStreetMap data via
 * the routing service (see src/services/).
 */

export const APP = {
  name: 'CarbonRoute',
  tagline: 'Logistics Intelligence',
  version: '3.4.0',
  currency: '₹', // INR
  /** Where the map opens before the operator has chosen an operating region. */
  defaultRegion: { label: 'Hyderabad, India', lon: 78.4867, lat: 17.385, zoom: 11 },
};

/* ------------------------------------------------------------------ */
/* Fleet                                                               */
/* ------------------------------------------------------------------ */

/**
 * Vehicle archetypes.
 *  - capacityKg      : payload limit
 *  - energyType      : diesel | cng | bev
 *  - kwhPer100 / lPer100 : baseline consumption at reference speed, empty
 *  - loadSensitivity : extra fraction of consumption at 100% payload
 *  - rangeKm         : usable range on a full tank/charge
 *  - costPerKm       : maintenance + tyres (excl. energy and purchase price)
 *  - driverCostPerHr : crew cost
 *  - refuelMinutes   : time off the road for one fill or charge. Range is not
 *                      a wall — filling stations exist — so this is what a long
 *                      haul actually costs you: time, not impossibility.
 *  - chargerKw       : depot charger power (electric only)
 *  - idlePerHr       : energy units burned per hour with the engine/cabin on
 *  - evTwin / dieselTwin : the like-for-like class used in EV comparisons
 */
// Each class is modelled on a vehicle on sale in India. `consumption` is the
// starting figure; load, speed and idling then push it up on a real round.
// See SOURCES for where each came from.
export const VEHICLE_TYPES = {
  ev_van: { // Tata Ace EV 1000: 21.3 kWh, derated from its certified 161 km
    key: 'ev_van', label: 'e-Van', energyType: 'bev', capacityKg: 1000,
    consumption: 16.5, unit: 'kWh/100km', loadSensitivity: 0.30, rangeKm: 129,
    refuelMinutes: 105, // DC fast charge, 10% to 80%
    chargerKw: 3.3, idlePerHr: 0.6, dieselTwin: 'diesel_van',
    costPerKm: 4.1, driverCostPerHr: 210, maxSpeed: 60, icon: 'van',
  },
  ev_truck: { // Tata Ultra T.7 Electric: 62.5 kWh, about 100 km
    key: 'ev_truck', label: 'e-Truck', energyType: 'bev', capacityKg: 3700,
    consumption: 62.5, unit: 'kWh/100km', loadSensitivity: 0.38, rangeKm: 100,
    refuelMinutes: 120,
    chargerKw: 30, idlePerHr: 1.2, dieselTwin: 'diesel_truck',
    costPerKm: 7.0, driverCostPerHr: 280, maxSpeed: 80, icon: 'truck',
  },
  diesel_truck: { // Tata T.7 Ultra: listed at 8 to 10 km/L
    key: 'diesel_truck', label: 'Diesel Truck', energyType: 'diesel', capacityKg: 4000,
    consumption: 11.1, unit: 'L/100km', loadSensitivity: 0.42, rangeKm: 540,
    refuelMinutes: 25, // pump, payment, walk-round
    idlePerHr: 1.2, evTwin: 'ev_truck',
    costPerKm: 7.2, driverCostPerHr: 280, maxSpeed: 80, icon: 'truck',
  },
  diesel_van: { // Tata Intra V30: listed at 17 to 22 km/L
    key: 'diesel_van', label: 'Diesel Van', energyType: 'diesel', capacityKg: 1300,
    consumption: 5.1, unit: 'L/100km', loadSensitivity: 0.33, rangeKm: 540,
    refuelMinutes: 15, // pump and payment
    idlePerHr: 0.6, evTwin: 'ev_van',
    costPerKm: 4.6, driverCostPerHr: 210, maxSpeed: 80, icon: 'van',
  },
  cng_truck: { // Eicher Pro 2059XP CNG: listed at about 10 km/kg
    key: 'cng_truck', label: 'CNG Truck', energyType: 'cng', capacityKg: 3700,
    consumption: 10.0, unit: 'kg/100km', loadSensitivity: 0.40, rangeKm: 380,
    refuelMinutes: 25, // CNG fill is slower than diesel
    idlePerHr: 1.1, evTwin: 'ev_truck',
    costPerKm: 6.4, driverCostPerHr: 280, maxSpeed: 80, icon: 'truck',
  },
};

/* ------------------------------------------------------------------ */
/* Personal mobility                                                   */
/* ------------------------------------------------------------------ */

/**
 * Personal vehicle archetypes for PERSONAL mode.
 *
 * These are ordinary road vehicles, not fleet assets: no payload, no depot, no
 * duty cycle. Consumption figures are per 100 km at a typical urban-mixed
 * speed, and the emissions maths is the same well-to-wheel model the fleet
 * uses — an electric car's CO2e depends on the grid at the hour you CHARGE it,
 * not the hour you drive it.
 */
export const PERSONAL_VEHICLES = {
  CAR: {
    key: 'CAR', label: 'Car', icon: 'car', energyType: 'petrol',
    consumption: 7.4, unit: 'L/100km', avgSpeedFactor: 1.0, occupancy: 1.6,
    costPerKm: 1.9, note: 'Petrol hatchback or sedan',
  },
  EV: {
    key: 'EV', label: 'Electric car', icon: 'ev', energyType: 'bev',
    consumption: 16.5, unit: 'kWh/100km', avgSpeedFactor: 1.0, occupancy: 1.6,
    costPerKm: 1.1, note: 'Battery electric — grid intensity applies',
  },
  MOTORCYCLE: {
    key: 'MOTORCYCLE', label: 'Motorcycle', icon: 'moto', energyType: 'petrol',
    consumption: 3.1, unit: 'L/100km', avgSpeedFactor: 1.06, occupancy: 1.1,
    costPerKm: 0.7, note: 'Filters through traffic; slightly faster in town',
  },
  BIKE: {
    key: 'BIKE', label: 'Bicycle', icon: 'bike', energyType: 'human',
    consumption: 0, unit: '—', avgSpeedFactor: 0.32, occupancy: 1,
    costPerKm: 0, note: 'Zero tailpipe emissions; speed modelled on the road network',
  },
  OTHER: {
    key: 'OTHER', label: 'Other', icon: 'grid', energyType: 'petrol',
    consumption: 6.0, unit: 'L/100km', avgSpeedFactor: 1.0, occupancy: 1.5,
    costPerKm: 1.6, note: 'Generic road vehicle — adjust consumption to match yours',
  },
};

/**
 * The four route choices offered in PERSONAL mode.
 *
 * Three of these are superlatives about one number, so they are decided by
 * that number alone: an option labelled "Lowest emissions" that returned
 * anything other than the lowest-emission road would be lying in its own
 * title. Only BALANCED is a weighted trade-off, and it is the only one whose
 * label admits to being one.
 */
export const PERSONAL_OPTIONS = [
  { key: 'FASTEST', label: 'Fastest', blurb: 'Least time on the road',
    metric: 'minutes' },
  { key: 'CHEAPEST', label: 'Lowest cost', blurb: 'Least money spent getting there',
    metric: 'cost' },
  { key: 'GREENEST', label: 'Lowest emissions', blurb: 'Least CO\u2082e released',
    metric: 'co2' },
  { key: 'BALANCED', label: 'Balanced', blurb: 'A weighted trade-off across all four',
    weights: { time: 0.32, cost: 0.24, emissions: 0.28, distance: 0.16 } },
];

/* ------------------------------------------------------------------ */
/* Energy & emissions factors                                          */
/* ------------------------------------------------------------------ */

/**
 * Where every factor comes from. `status` is one of:
 *   published  — a figure from the named document
 *   reported   — a figure from press coverage of an official order
 *   assumption — our own engineering estimate, open to challenge
 * The same table is rendered in the app (Electric tab) and in docs/EVIDENCE.md.
 */
export const SOURCES = [
  { key: 'grid', label: 'Indian grid, annual average', value: '0.675 kg CO₂/kWh', status: 'published',
    source: 'CEA CO₂ Baseline Database v22.0, Table S, FY 2025-26 weighted average. Checked in the official PDF',
    url: 'https://cea.nic.in/api/cdm-report-version/view-pdf/en/82' },
  { key: 'swing', label: 'Dirtiest vs cleanest hour', value: '19% gap', status: 'published',
    source: 'CSEP, Moving to a Cleaner Future (Jan 2025). The size of the gap is theirs; the hour-by-hour shape is our assumption',
    url: 'https://csep.org/wp-content/uploads/2025/01/Moving-to-a-Cleaner-Future-Is-Indias-Electricity-Grid-on-Track-PPT-style-research-output_19.01.2025.pdf' },
  { key: 'td', label: 'Lost in power lines', value: '16.64%', status: 'published',
    source: 'Ministry of Power, Lok Sabha answer: 3.55% transmission + 13.09% distribution, FY 2023-24',
    url: 'https://sundayguardianlive.com/news/indias-power-sector-bleeds-loses-1664-energy-136604/' },
  { key: 'charger', label: 'Lost while charging', value: '15%', status: 'assumption',
    source: 'Within ADAC tests: 5–7% on a wallbox, 13–24% on a slow socket like the e-Van uses',
    url: 'https://insideevs.com/features/711659/ev-charger-efficiency-losses/' },
  { key: 'diesel', label: 'Diesel, well-to-wheel', value: '3.24 kg CO₂e/L', status: 'published',
    source: 'EN 16258:2012', url: 'https://www.mdpi.com/2076-3417/16/12/5820' },
  { key: 'petrol', label: 'Petrol, well-to-wheel', value: '2.88 kg CO₂e/L', status: 'published',
    source: 'EN 16258:2012', url: 'https://www.duoinlog.eu/wp-content/uploads/2014/02/Guide-Allocation-of-CO2-emissions.pdf' },
  { key: 'cng', label: 'CNG, well-to-wheel', value: '3.79 kg CO₂e/kg', status: 'published',
    source: 'GLEC Framework 2025, spark-ignition engine, as listed by Climatiq', url: 'https://www.climatiq.io/data/emission-factor/e354688c-34c2-80fb-9e8a-1e0d086d6402' },
  { key: 'tariff', label: 'EV charging tariff', value: '₹7.00 (09–16 h), ₹8.70 otherwise', status: 'reported',
    source: 'JSERC order for JBVNL from 1 April 2026. Other suppliers in the city may differ',
    url: 'https://thejharkhandstory.co.in/jharkhand-power-tariff-hiked-by-6-12-domestic-users-to-pay-55-paise-more/' },
  { key: 'dieselPrice', label: 'Diesel price', value: '₹101.31/L', status: 'reported',
    source: 'Jamshedpur, 21 October 2026', url: 'https://www.mypetrolprice.com/220/Diesel-price-in-Jamshedpur' },
  { key: 'evan', label: 'e-Van', value: '21.3 kWh, 1,000 kg, 129 km', status: 'reported',
    source: 'Tata Ace EV 1000 battery and payload. Certified for 161 km; we cut that by a fifth before load and traffic cut it further',
    url: 'https://smalltrucks.tatamotors.com/ace-ev-1000' },
  { key: 'derate', label: 'Real range vs certified', value: 'about 65–77%', status: 'reported',
    source: 'Tata lists the Ace Pro EV at 155 km certified and 100–120 km real-world. A loaded e-Van here lands in the same band',
    url: 'https://smalltrucks.tatamotors.com/ace-pro-ev' },
  { key: 'dvan', label: 'Diesel Van', value: '5.1 L/100 km, 1,300 kg', status: 'reported',
    source: 'Tata Intra V30, listed at 17–22 km/L. A listing, not a road test',
    url: 'https://www.trucksbuses.com/compare-scv-pick-ups-mini-trucks-vans/tata-ace-gold-diesel-vs-tata-intra-v30' },
  { key: 'etruck', label: 'e-Truck', value: '62.5 kWh, 3,700 kg, 100 km', status: 'reported',
    source: 'Tata Ultra T.7 Electric listings', url: 'https://trucks.cardekho.com/en/trucks/tata/ultra-t-7-electric' },
  { key: 'dtruck', label: 'Diesel Truck', value: '11.1 L/100 km, 4,000 kg', status: 'reported',
    source: 'Tata T.7 Ultra, listed at 8–10 km/L', url: 'https://trucksbuses.com/trucks/cargo-truck/tata-ultra-t7/mileage' },
  { key: 'ctruck', label: 'CNG Truck', value: '10 kg/100 km, 3,700 kg', status: 'reported',
    source: 'Eicher Pro 2059XP CNG listings', url: 'https://trucks.cardekho.com/en/trucks/eicher/pro-2059xp-cng' },
  { key: 'prices', label: 'Vehicle prices (EV Switch)', value: 'e-Van ₹11.3 lakh, Diesel Van ₹8.08 lakh', status: 'reported',
    source: 'Middle of the ex-showroom ranges on listing sites, December 2026. We could not confirm them with a dealer. Type in a real quote',
    url: 'https://www.91trucks.com/trucks/tata/ace-ev-1000' },
  { key: 'truckPrices', label: 'Truck prices (EV Switch)', value: 'e-Truck ₹16.05 lakh, Diesel ₹16 lakh, CNG ₹17.91 lakh', status: 'reported',
    source: 'Listing sites. The e-Truck looks low next to its diesel twin, so do not rely on it without a quote',
    url: 'https://trucks.cardekho.com/en/trucks/tata/ultra-t-7-electric' },
  { key: 'loan', label: 'Interest, resale and charger (EV Switch)', value: '10% a year, half the new price, ₹15,000 or ₹5 lakh', status: 'assumption',
    source: 'Our starting figures. Every one can be changed on the EV Switch page', url: null },
  { key: 'curves', label: 'Effect of load, traffic and idling', value: 'see energy.js', status: 'assumption',
    source: 'Our own curves. They matter most to the diesel comparison, so each round also shows the mileage at which diesel would win', url: null },
  { key: 'wages', label: 'Wages and upkeep', value: '₹210–280 an hour, ₹4–7 a km', status: 'assumption',
    source: 'Typical figures, not taken from any company', url: null },
];

/** Grid shape: relative demand for fossil plant by hour. Shape only — it is
 *  rescaled below so its mean and its swing match the published figures. */
const GRID_SHAPE = [
  0.78, 0.78, 0.77, 0.77, 0.76, 0.74, 0.68, 0.60, 0.52, 0.45, 0.40, 0.37,
  0.36, 0.37, 0.41, 0.48, 0.58, 0.70, 0.82, 0.86, 0.85, 0.83, 0.81, 0.79,
];

export const GRID = {
  average: 0.675,        // kg CO2 per kWh leaving the power stations
  hourlyGap: 0.19,       // (dirtiest hour − cleanest hour) / dirtiest hour
  lineLoss: 0.1664,      // generated but never reaches the meter
  chargerLoss: 0.15,     // drawn from the meter but never reaches the battery
};

/** Rescale the shape to a given mean and swing. Exported for sensitivity runs. */
export function gridCurve({ average = GRID.average, hourlyGap = GRID.hourlyGap } = {}) {
  const mean = GRID_SHAPE.reduce((a, b) => a + b, 0) / 24;
  const hi = Math.max(...GRID_SHAPE) / mean - 1;
  const lo = Math.min(...GRID_SHAPE) / mean - 1;
  // Solve (hi' − lo') / hi' = gap for the amplitude k in 1 + k·(shape − 1).
  const k = hourlyGap / ((hi - lo) - hourlyGap * hi);
  return GRID_SHAPE.map((v) => average * (1 + k * (v / mean - 1)));
}

export const ENERGY = {
  // Well-to-wheel CO2e per unit of energy carrier. See SOURCES.
  co2ePerUnit: {
    diesel: 3.24,  // kg CO2e per litre
    petrol: 2.88,  // kg CO2e per litre
    human: 0,      // a bicycle has no tailpipe and no fuel chain to account for
    cng: 3.79,     // kg CO2e per kg
  },
  // Price per unit of energy carrier. Electricity is priced by the hour below.
  pricePerUnit: { diesel: 101.31, cng: 89.58, petrol: 106.19, human: 0 },
  /** Metered price of electricity, ₹/kWh. */
  tariff: { solar: 7.00, other: 8.70, solarFrom: 9, solarTo: 16, publicFast: 18 },
  unitLabel: { diesel: 'L', cng: 'kg', bev: 'kWh', petrol: 'L', human: '' },
  /** kg CO2 per kWh at the power station, by hour of day. */
  gridIntensity: gridCurve(),
  /** Combustion engines are most efficient near 60 km/h. */
  optimalSpeed: 62,
  /** How strongly slow traffic hurts them. 1 = our curve, 0 = not at all. */
  slowPenalty: 1,
  /** Electric drivetrains are not: with no idling and regenerative braking the
   *  best speed is far lower, and drag takes over sooner. */
  optimalSpeedBev: 40,
  /** Share of a stop during which the engine or cabin load is left running. */
  idleShare: 0.25,
};

/**
 * When a depot-based electric vehicle recharges.
 *   smart    — the cleanest slot that fits while it is parked
 *   overnight— a fixed 22:00 start
 *   return   — plugged in the moment it is back
 * A vehicle that is out on the road cannot charge, whatever the policy says.
 */
export const CHARGING = {
  policies: [
    { key: 'smart', label: 'Cleanest slot while parked' },
    { key: 'overnight', label: 'Overnight, from 22:00' },
    { key: 'return', label: 'As soon as it returns' },
  ],
  default: 'smart',
  overnightStart: 22 * 60,
};

/**
 * EV Switch Report. Prices are the middle of the ranges on listing sites and
 * are only a starting point: the page asks for a real quote.
 */
export const SWITCH = {
  price: { ev_van: 1130000, diesel_van: 808000, ev_truck: 1605000, diesel_truck: 1600000, cng_truck: 1791000 },
  charger: { ev_van: 15000, ev_truck: 500000 },
  resaleShare: 0.5,       // a working vehicle, as a share of a new one
  days: 26, years: 5, rate: 10,
  iterations: 6000, tries: 2,
};

/* ------------------------------------------------------------------ */
/* Optimisation                                                        */
/* ------------------------------------------------------------------ */

export const OBJECTIVES = [
  { key: 'time', label: 'Time', unit: 'min', accent: '#0d8f8f' },
  { key: 'cost', label: 'Cost', unit: APP.currency, accent: '#b08423' },
  { key: 'emissions', label: 'Emissions', unit: 'kg', accent: '#0f8a6a' },
  { key: 'distance', label: 'Distance', unit: 'km', accent: '#04434b' },
  { key: 'reliability', label: 'Reliability', unit: '%', accent: '#c2742a' },
];

export const PRESETS = {
  fastest:      { time: 0.62, cost: 0.10, emissions: 0.06, distance: 0.10, reliability: 0.12 },
  cheapest:     { time: 0.10, cost: 0.60, emissions: 0.08, distance: 0.14, reliability: 0.08 },
  greenest:     { time: 0.08, cost: 0.10, emissions: 0.62, distance: 0.12, reliability: 0.08 },
  // Weighted so that, over many test days, it is cleaner than a cost-only plan
  // for almost no extra money. bench/value.mjs measures exactly that.
  balanced:     { time: 0.08, cost: 0.36, emissions: 0.40, distance: 0, reliability: 0.16 },
};

export const OPTIMIZER = {
  maxIterations: 12000,     // annealing steps
  restarts: 1,
  wholeRounds: 0.1,         // share of tear-downs that clear whole rounds (mixed fleets)
  opponentTries: 4,         // independent searches for the cost-only comparison
  timeSliceMs: 12,          // work per animation frame — keeps the UI fluid
  // Temperatures are fractions of the starting score, so the search behaves
  // the same for a 5-stop round and a 1,300 km haul. Tuned in bench/.
  startTemp: 0.01,
  endTemp: 0.00005,
  ruinShare: 0.8,           // share of moves that tear out and rebuild a cluster
  serviceMinutesPerStop: 6,
  serviceMinutesPerKg: 0.0016,   // extra dock-loading minutes per kg
  depotLoadMinutes: 12,
  lateMinutePenalty: 4.2,   // per late minute, as a share of baseline fleet time
  // Both are in units of "one whole baseline plan", so no saving in time, cost
  // or carbon can ever pay for dropping a delivery or breaking a hard limit.
  unservedPenalty: 5,
  hardPenalty: 10,
  paretoSamples: 22,        // weight vectors sampled for the frontier
};

export const TRAFFIC = {
  levels: [
    { key: 'clear',  label: 'Clear',    mult: 0.86, color: '#14b8a6' },
    { key: 'normal', label: 'Normal',   mult: 1.00, color: '#0d8f8f' },
    { key: 'busy',   label: 'Busy',     mult: 1.22, color: '#d4a843' },
    { key: 'heavy',  label: 'Heavy',    mult: 1.58, color: '#c2742a' },
    { key: 'severe', label: 'Severe',   mult: 2.15, color: '#b4342f' },
  ],
  // Time-of-day demand curve driving the base congestion (index = hour).
  diurnal: [
    0.20, 0.15, 0.12, 0.12, 0.16, 0.28, 0.48, 0.72, 0.92, 0.85, 0.66, 0.58,
    0.60, 0.62, 0.64, 0.70, 0.84, 0.97, 1.00, 0.88, 0.66, 0.48, 0.34, 0.26,
  ],
};

export const SIM = {
  dayStartMinutes: 8 * 60,     // 08:00 operational window open
  dayEndMinutes: 20 * 60,      // 20:00 close
  /**
   * Planning horizon, in days.
   *
   * All times in the model are minutes from 00:00 on day one, NOT minutes past
   * midnight, so a deadline can legitimately read 2280 (day two, 14:00). Long
   * haul is measured in days: Ranchi to Delhi is roughly 1,300 km, which no
   * lawful truck completes inside one shift.
   */
  horizonDays: 6,
  /** Legally-ish bounded driving before a long rest. */
  maxDrivingMinutesPerDay: 10 * 60,
  tickMs: 1000 / 30,
  defaultSpeedMultiplier: 60,  // 1 real second = 60 simulated seconds
  speeds: [0, 15, 60, 240, 900],
};

export const RENDER = {
  maxDpr: 2,
  flowSpeed: 0.055,
};

export const LAYERS = [
  { key: 'routes',     label: 'Planned routes',    on: true },
  { key: 'vehicles',   label: 'Vehicles',          on: true },
  { key: 'deliveries', label: 'Deliveries',        on: true },
  { key: 'depots',     label: 'Depots',            on: true },
  { key: 'labels',     label: 'Stop labels',       on: true },
  { key: 'emissions',  label: 'Emissions heatmap', on: false },
  { key: 'incidents',  label: 'Incidents',         on: true },
  { key: 'risk',       label: 'Risk / exceptions', on: false },
];

export const PRIORITY = {
  critical: { key: 'critical', label: 'Critical', weight: 3.2, color: '#b4342f' },
  high:     { key: 'high',     label: 'High',     weight: 2.0, color: '#c2742a' },
  standard: { key: 'standard', label: 'Standard', weight: 1.0, color: '#0d8f8f' },
  economy:  { key: 'economy',  label: 'Economy',  weight: 0.6, color: '#8aa1ab' },
};
