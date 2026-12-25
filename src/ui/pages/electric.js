/**
 * ELECTRIC PAGE — charging, diesel comparison and what to replace next.
 */

import { CHARGING, ENERGY, GRID, SOURCES } from '../../config.js';
import { EV, on } from '../../core/bus.js';
import { el, mount, raf1, announce } from '../../util/dom.js';
import { clock, dur, kg as fkg, money, num, pct } from '../../util/format.js';
import { againstDiesel, chargingSheet, electrifyNext } from '../../engines/electric.js';
import { lineChart } from '../charts.js';
import { C } from '../../render/palette.js';
import { page, card, empty, statTile, dataTable, chip } from '../components.js';

const SUB = 'When to charge, whether it beats diesel, and which vehicle to replace first.';

export function electricPage(store) {
  const root = el('div.page-root');

  const render = raf1(() => {
    const { plan, ctx, planEngine } = store;
    const policy = planEngine?.chargePolicy ?? CHARGING.default;
    if (!plan) {
      mount(root, page('Electric', SUB, el('div.stack', null,
        empty('No plan yet.', 'Run the optimiser and this page will work out the charging.'),
        evidence())));
      return;
    }
    const sheet = chargingSheet(plan, ctx, policy);
    const versus = againstDiesel(plan, ctx, planEngine);
    const next = electrifyNext(plan, ctx, planEngine);
    const sum = (rows, f) => rows.reduce((a, r) => a + f(r), 0);
    const saved = sum(versus, (r) => r.co2Saved);
    const dieselTotal = sum(versus, (r) => r.diesel.co2);

    mount(root, page('Electric', SUB, el('div.stack', null,
      el('div.tile-row', null,
        statTile('Electric rounds', num(versus.length), { sub: `of ${num(plan.metrics.vehiclesUsed)}` }),
        statTile('Drawn from the meter', num(sum(sheet, (r) => r.meterKwh), 0), { sub: 'kWh' }),
        statTile('CO₂e against diesel', versus.length ? `${saved >= 0 ? '−' : '+'}${pct(Math.abs(saved) / Math.max(dieselTotal, 1e-9), 0)}` : '—',
          { tone: saved >= 0 ? 'green' : 'red' }),
        statTile('Saved against diesel', versus.length ? money(sum(versus, (r) => r.costSaved)) : '—', { sub: 'per day' })),
      el('div.grid-2', null, chargingCard(sheet, policy), gridCard(sheet)),
      versusCard(versus),
      nextCard(next),
      evidence())));
  });

  function chargingCard(sheet, policy) {
    const total = (key, f) => sheet.reduce((a, r) => a + r.options[key][f], 0);
    return card('Charging sheet', el('span.eyebrow', { text: 'AT THE DEPOT' }),
      el('div.stack-sm', null,
        el('div.segmented', { role: 'group', 'aria-label': 'Charging policy' },
          ...CHARGING.policies.map((p) => el('button', {
            type: 'button', text: p.label, 'aria-pressed': String(p.key === policy),
            disabled: store.optimizing,
            onclick: async () => {
              store.setChargePolicy(p.key);
              announce(`Charging policy: ${p.label}`);
              await store.optimizeFleet({ trigger: `Charging policy — ${p.label}` });
            },
          }))),
        sheet.length ? dataTable(sheet, [
          { key: 'v', label: 'Vehicle', name: true, get: (r) => r.vehicle?.callsign ?? '—' },
          { key: 'back', label: 'Back at', right: true, get: (r) => clock(r.route.endMinutes) },
          { key: 'start', label: 'Plug in', right: true, get: (r) => clock(r.charge.startMinutes) },
          { key: 'len', label: 'For', right: true, get: (r) => dur(r.charge.minutes, { compact: true }) },
          { key: 'kwh', label: 'Meter kWh', right: true, get: (r) => num(r.meterKwh, 1) },
          { key: 'co2', label: 'CO₂e', right: true, get: (r) => fkg(r.kwh * r.charge.intensity, 1) },
          { key: 'bill', label: 'Bill', right: true, get: (r) => money(r.kwh * r.charge.price) },
        ], { caption: 'Charging sheet' }) : empty('No electric vehicle has work in this plan.'),
        sheet.length ? el('ul.drivers', null, ...CHARGING.policies.map((p) => el('li', { dataset: { sign: p.key === policy ? '+' : '=' } },
          el('span.sign', { text: p.key === policy ? '✓' : '•' }),
          el('span', null,
            el('span.d-label', { text: p.label }),
            el('span.d-detail', { text: `${fkg(total(p.key, 'co2'), 1)} CO₂e · ${money(total(p.key, 'bill'))}` }))))) : null,
        el('p.basis', {
          text: 'A vehicle can only charge while it is parked, so one that works all day cannot use the clean midday '
            + 'hours unless it comes home early or stands by a day. A session is averaged over every hour it runs.',
        })));
  }

  function gridCard(sheet) {
    const canvas = el('canvas', { 'aria-hidden': 'true' });
    const curve = ENERGY.gridIntensity;
    requestAnimationFrame(() => lineChart(canvas, [
      { points: curve.map((v, h) => ({ x: h, y: v })), color: C.success, width: 2, fill: true },
    ], {
      height: 190, xLabel: 'Hour of day', yLabel: 'kg CO₂ / kWh', xDomain: [0, 23], yDomain: [0, 0.9],
      xFormat: (v) => `${String(Math.round(v)).padStart(2, '0')}:00`, yFormat: (v) => v.toFixed(2),
    }));
    const spread = sheet.length
      ? 1 - sheet.reduce((a, r) => a + r.options.smart.co2, 0) / Math.max(1e-9, sheet.reduce((a, r) => a + r.options.overnight.co2, 0)) : 0;
    return card('The grid, hour by hour', el('span.eyebrow', { text: 'AT THE POWER STATION' }),
      el('div.stack-sm', null,
        el('div.chart-wrap', null, canvas),
        el('p', {
          text: `India's grid averages ${num(GRID.average, 3)} kg a unit. Its cleanest hour is about ${pct(GRID.hourlyGap, 0)} `
            + `below its dirtiest. ${spread > 0.005 ? `For this fleet, the cleanest slot it can reach cuts charging emissions by ${pct(spread, 1)} compared with overnight.` : ''}`,
        }),
        el('p.basis', {
          text: `Then ${pct(GRID.lineLoss, 1)} is lost in power lines and ${pct(GRID.chargerLoss, 0)} in the charger, and we count both. `
            + 'The average and the size of the gap are published; the exact hourly shape is our assumption, and eastern India may be flatter.',
        })));
  }

  function versusCard(rows) {
    if (!rows.length) return card('Against diesel', null, empty('No electric rounds to compare.'));
    return card('Against diesel, round for round', el('span.eyebrow', { text: 'SAME STOPS, SAME ORDER, SAME TRAFFIC' }),
      el('div.stack-sm', null,
        dataTable(rows, [
          { key: 'v', label: 'Vehicle', name: true, get: (r) => r.vehicle?.callsign ?? '—' },
          { key: 'twin', label: 'Instead of', name: true, get: (r) => r.twin },
          { key: 'ev', label: 'Electric CO₂e', right: true, get: (r) => fkg(r.route.co2, 1) },
          { key: 'd', label: 'Diesel CO₂e', right: true, get: (r) => fkg(r.diesel.co2, 1) },
          { key: 's', label: 'CO₂e saved', right: true, get: (r) => pct(r.co2Saved / Math.max(r.diesel.co2, 1e-9), 0) },
          { key: 'c', label: 'Money saved', right: true, get: (r) => money(r.costSaved) },
          { key: 'm', label: 'Diesel does', right: true, get: (r) => `${num(r.dieselKmPerL, 1)} km/L` },
          { key: 'w', label: 'Diesel wins above', right: true, get: (r) => `${num(r.dieselWinsAt, 1)} km/L` },
          { key: 'b', label: 'Break-even grid', right: true, get: (r) => `${num(r.breakEven, 2)} kg/kWh` },
        ], { caption: 'Electric rounds against their diesel equivalents' }),
        el('p.basis', {
          text: 'Our diesel mileage is modelled for a loaded round in traffic, so we show the figure that would prove us wrong: '
            + `if a diesel really does better than "wins above", it is the cleaner choice. Break-even grid is how dirty the grid would have to be. Today's average is ${num(GRID.average, 3)}. `
            + 'Running emissions only: making the battery and the vehicle is not included, and neither is the purchase price.',
        })));
  }

  function nextCard(rows) {
    if (!rows.length) return card('Replace next', null, empty('Every vehicle with work is already electric.'));
    return card('Which vehicle to electrify next', el('span.eyebrow', { text: 'BY CARBON SAVED PER DAY' }),
      el('div.stack-sm', null,
        dataTable(rows, [
          { key: 'v', label: 'Vehicle', name: true, get: (r) => r.vehicle?.callsign ?? '—' },
          { key: 't', label: 'Replace with', name: true, get: (r) => r.twin },
          { key: 'km', label: 'Round', right: true, get: (r) => `${num(r.route.km, 0)} km` },
          { key: 'co2', label: 'CO₂e saved', right: true, get: (r) => (r.feasible ? fkg(r.co2Saved, 1) : '—') },
          { key: 'cost', label: 'Money saved', right: true, get: (r) => (r.feasible ? money(r.costSaved) : '—') },
          { key: 'ok', label: 'Works today?', render: (r) => (r.blockers.length > 0
            || r.co2Saved <= 0
            ? el('span', null, chip(!r.blockers.length ? 'Not cleaner yet' : r.feasible ? 'With limits' : 'No', r.feasible ? 'amber' : 'red'), el('small', { text: ` ${r.blockers.join('; ')}` }))
            : chip('Yes', 'green')) },
        ], { caption: 'Electrification ranking' }),
        el('p.basis', { text: 'Each round is re-costed with an electric vehicle of the matching class, starting full. Savings are for this one day of work and leave out what the vehicle costs: the EV Switch page adds that.' })));
  }

  function evidence() {
    const tone = { published: 'green', reported: 'cyan', assumption: 'amber' };
    return card('Where our numbers come from', el('span.eyebrow', { text: 'CHECK US' }),
      dataTable(SOURCES, [
        { key: 'l', label: 'Figure', name: true, get: (s) => s.label },
        { key: 'v', label: 'Value used', get: (s) => s.value },
        { key: 'st', label: 'Status', render: (s) => chip(s.status, tone[s.status]) },
        { key: 's', label: 'Source', render: (s) => (s.url
          ? el('a', { href: s.url, target: '_blank', rel: 'noopener', text: s.source }) : el('span', { text: s.source })) },
      ], { caption: 'Sources for every factor' }));
  }

  for (const e of [EV.PLAN_CHANGED, EV.OPT_DONE, EV.OPT_START, EV.SETTINGS_CHANGED]) on(e, render);
  render();
  return root;
}
