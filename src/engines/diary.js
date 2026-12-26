/**
 * THE VAN DIARY
 *
 * Everything else here repeats one day for years. This uses the owner's own
 * days: how far, how heavy, and what went in the tank. Each one is driven again
 * with an electric van, so a quiet Tuesday and a festival rush both count.
 *
 * Mileage is measured the way a garage does it, between two full tanks. Until
 * there are two, there is no answer: a part-filled tank proves nothing.
 */

import { VEHICLE_TYPES } from '../config.js';
import { intensityAt } from './emissions.js';
import { evDay, modelledDiesel, oddMileage } from './quickcheck.js';
import { judge } from './switch.js';

export const NEED = { days: 7, good: 14, fills: 2 };
export const LIMITS = { km: [0, 600], load: [0, 5000], litres: [0.1, 300], rupees: [1, 50000] };
const MAX_DAYS = 1000;

/** '2026-12-26', '26/12/2026' or '26-12-2026' to the first form, else null. */
export function readDate(text) {
  const s = String(text ?? '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s), y, mo, d;
  if (m) [, y, mo, d] = m;
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [, d, mo, y] = m;
  else return null;
  const date = new Date(Date.UTC(+y, +mo - 1, +d));
  if (date.getUTCMonth() !== +mo - 1 || date.getUTCDate() !== +d || +y < 2015) return null;
  return date.toISOString().slice(0, 10);
}

/** One trusted entry, or which field is wrong. Fuel is both figures or neither. */
export function readEntry(raw, today) {
  const num = (key, optional) => {
    const v = raw[key];
    if (v === '' || v == null) return optional ? null : NaN;
    const n = Number(String(v).replace(/[₹,\s]/g, ''));
    return n >= LIMITS[key][0] && n <= LIMITS[key][1] ? n : NaN;
  };
  const date = readDate(raw.date);
  if (!date || (today && date > today)) return { error: 'date' };
  const e = { date, km: num('km'), load: num('load') };
  for (const key of ['km', 'load']) if (Number.isNaN(e[key])) return { error: key };
  const litres = num('litres', true), rupees = num('rupees', true);
  if (Number.isNaN(litres) || (litres == null && rupees != null)) return { error: 'litres' };
  if (Number.isNaN(rupees) || (rupees == null && litres != null)) return { error: 'rupees' };
  if (litres != null) {
    const price = rupees / litres;
    if (price < 40 || price > 250) return { error: 'price' };
    Object.assign(e, { litres, rupees, full: raw.full === true || /^(yes|y|true|1|full)$/i.test(String(raw.full ?? '').trim()) });
  }
  return { entry: e };
}

/** Add a day. A second entry for one date replaces the first. */
export const putEntry = (entries, entry) => [...entries.filter((e) => e.date !== entry.date), entry]
  .sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-MAX_DAYS);

const HEAD = ['date', 'km', 'load', 'litres', 'rupees', 'full'];
export const writeCsv = (entries) => [HEAD.join(','), ...entries.map((e) => HEAD
  .map((k) => (k === 'full' ? (e.litres ? (e.full ? 'yes' : 'no') : '') : e[k] ?? '')).join(','))].join('\r\n');

/** Reads what writeCsv makes, or a sheet with the same headings in any order. */
export function readCsv(text, today) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  const cut = (l) => l.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
  const head = cut(lines[0] ?? '').map((h) => h.toLowerCase());
  if (!['date', 'km', 'load'].every((h) => head.includes(h))) return { entries: [], bad: [1] };
  let entries = [];
  const bad = [];
  lines.slice(1, MAX_DAYS + 1).forEach((line, i) => {
    if (!line.replace(/[,;\s]/g, '')) return;
    const cells = cut(line);
    // An unquoted "1,200" would slide every later figure one column along.
    const { entry } = cells.length > head.length ? {} : readEntry(Object.fromEntries(HEAD.map((h) => [h, cells[head.indexOf(h)]])), today);
    if (entry) entries = putEntry(entries, entry); else bad.push(i + 2);
  });
  return { entries, bad };
}

/** Measured between the first full tank and the last. Fuel goes in after the day's driving. */
export function measureFuel(entries) {
  const full = entries.flatMap((e, i) => (e.litres && e.full ? [i] : []));
  if (full.length < NEED.fills) return { fills: full.length };
  const days = entries.slice(full[0] + 1, full.at(-1) + 1);
  const sum = (key) => days.reduce((a, e) => a + (e[key] ?? 0), 0);
  const km = sum('km'), litres = sum('litres');
  if (!(km > 0)) return { fills: full.length };
  return { fills: full.length, km, litres, kmPerUnit: km / litres, price: sum('rupees') / litres, days };
}

/** Middle 90% of the average, from redrawing the same days many times. */
function spread(values, draws = 600) {
  let seed = 20260105;
  const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const means = Array.from({ length: draws }, () => {
    let total = 0;
    for (let i = 0; i < values.length; i++) total += values[Math.floor(next() * values.length)];
    return total / values.length;
  }).sort((a, b) => a - b);
  return [means[Math.floor(draws * 0.05)], means[Math.ceil(draws * 0.95) - 1]];
}

/**
 * @param van { carrier, days, years, rate, mode, evPrice, oldPrice, resale, charger, entries }
 * @returns { ready: false, worked, fills } or the same shape as the 2-minute
 *   check, plus what was measured, each day's costs and how sure we can be.
 */
export function diaryReport(van) {
  const worked = van.entries.filter((e) => e.km > 0);
  const fuel = measureFuel(van.entries);
  if (worked.length < NEED.days || !fuel.kmPerUnit) return { ready: false, worked: worked.length, fills: fuel.fills };

  const old = VEHICLE_TYPES.diesel_van;
  const rows = worked.map((e) => {
    const ev = evDay(e);
    const spent = (e.km / fuel.kmPerUnit) * fuel.price;
    const upkeep = e.km * old.costPerKm;
    return { ...e, ev, spent, upkeep, saved: spent + upkeep - ev.electricity - ev.upkeep - ev.waiting };
  });
  const mean = (f) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
  const heavy = rows.filter((r) => r.ev.tooHeavy).length;
  const blockers = [];
  if (heavy) blockers.push('load');
  if (rows.some((r) => !r.ev.fits)) blockers.push('charge');
  const km = mean((r) => r.km);
  const option = {
    type: 'diesel_van', evType: 'ev_van', method: 'same', blockers, round: { km },
    base: { bill: { fuel: mean((r) => r.spent), electricity: 0, upkeep: mean((r) => r.upkeep), driver: 0 } },
    bill: { fuel: 0, electricity: mean((r) => r.ev.electricity), upkeep: mean((r) => r.ev.upkeep), driver: mean((r) => r.ev.waiting) },
  };
  const range = spread(rows.map((r) => r.saved)).map((v) => v * van.days);
  const guess = van.carrier === 'diesel' ? fuel.days.reduce((a, e) => a + modelledDiesel(e), 0) : null;
  const co2 = mean((r) => (r.km / fuel.kmPerUnit) * intensityAt(van.carrier) - r.ev.co2);
  return {
    ...judge(option, van), ready: true, early: rows.length < NEED.good, worked: rows.length, fills: fuel.fills,
    km, load: Math.max(...rows.map((r) => r.load)), capacityKg: VEHICLE_TYPES.ev_van.capacityKg, blockers, heavy,
    chargeDays: rows.filter((r) => r.ev.stops > 0).length, rows, range,
    mileage: fuel.kmPerUnit, price: fuel.price, oddMileage: oddMileage(van.carrier, fuel.kmPerUnit),
    /** How far our own model was from the real tank. +0.1 means it guessed 10% too much. */
    modelError: guess == null ? null : guess / fuel.litres - 1,
    co2PerYear: co2 * van.days * 12,
  };
}

/** Four made-up weeks, always labelled as such, to show what the diary does. */
export function exampleEntries(today) {
  const end = Date.parse(today), entries = [];
  let sinceFill = 0;
  for (let i = 27; i >= 0; i--) {
    const date = new Date(end - i * 864e5);
    if (date.getUTCDay() === 0) continue;
    const km = 92 + ((i * 37) % 41) - (date.getUTCDay() === 6 ? 30 : 0), load = 480 + ((i * 53) % 9) * 45;
    sinceFill += km;
    const e = { date: date.toISOString().slice(0, 10), km, load };
    if (!entries.length || sinceFill > 330) {
      const litres = Math.round((sinceFill / 13.4) * 10) / 10;
      Object.assign(e, { litres, rupees: Math.round(litres * 101.3), full: true });
      sinceFill = 0;
    }
    entries.push(e);
  }
  return entries;
}
