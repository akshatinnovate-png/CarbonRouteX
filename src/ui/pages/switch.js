/**
 * EV SWITCH PAGE — a report a fleet owner can print and take to a dealer.
 *
 * The planning is done once. Prices, days and interest are then applied on top,
 * so changing a figure answers at once.
 */

import { SWITCH, VEHICLE_TYPES } from '../../config.js';
import { EV, on, emit } from '../../core/bus.js';
import { DEMO_DAYS, startDemo } from '../../core/demo.js';
import { findCharger, readPlace } from '../../engines/charging.js';
import { balanceLine, defaultInputs, judge, rankOptions } from '../../engines/switch.js';
import { el, mount, raf1, announce } from '../../util/dom.js';
import { clock, kg as fkg, money, num } from '../../util/format.js';
import { lineChart } from '../charts.js';
import { C } from '../../render/palette.js';
import {
  pageWithActions, card, chip, dataTable, empty, field, fieldRow, numberInput, statTile, textInput,
} from '../components.js';

const SUB = 'Which vehicle should go electric, which should not, and what price is worth paying.';
const VERDICT = {
  switch: { label: 'Switch', tone: 'green' },
  close: { label: 'Only at the right price', tone: 'amber' },
  keep: { label: 'Keep it', tone: 'cyan' },
  cannot: { label: 'EV cannot do the work', tone: 'red' },
};

/** Rounded down, so a price limit is never rounded up past what it is worth. */
const lakh = (v) => `₹${num(Math.floor(v / 1000) / 100, 2)} lakh`;
const months = (v) => (v === 0 ? 'From day one' : v > 240 ? 'Never' : v < 24 ? `${Math.ceil(v)} months` : `${num(v / 12, 1)} years`);

export function switchPage(store) {
  const root = el('div.page-root.switch-page');
  const answerHost = el('div.stack');
  const inputsHost = el('div');
  const resultsHost = el('div.stack');
  let shape = '';
  let autoRan = false;

  const settings = () => {
    const saved = store.settings.switchReport ?? {};
    return {
      mode: saved.mode ?? 'new', days: saved.days ?? SWITCH.days, years: saved.years ?? SWITCH.years,
      rate: saved.rate ?? SWITCH.rate, prices: saved.prices ?? {}, chargers: saved.chargers ?? [],
    };
  };
  const inputsFor = (type) => {
    const { prices, ...rest } = settings();
    return { ...rest, ...defaultInputs(type), ...prices[type] };
  };
  const save = (change) => {
    store.settings.switchReport = { ...settings(), ...change };
    store.persist();
    renderResults();
  };

  const run = async () => {
    announce('Making the EV Switch Report');
    const report = await store.makeSwitchReport();
    if (report) announce('EV Switch Report ready');
  };

  const render = raf1(() => {
    const report = store.switchReport;
    const busy = store.optimizing;
    mount(root, pageWithActions('EV Switch Report', SUB, [
      report ? el('button.btn.btn--sm', { type: 'button', text: 'Print or save as PDF', onclick: () => window.print() }) : null,
      el('button.btn.btn--sm.btn--primary', {
        type: 'button', disabled: busy, text: busy ? 'Working…' : report ? 'Make it again' : 'Make the report', onclick: run,
      }),
    ], el('div.stack', null, store.isDemo ? demoCard() : null, answerHost, inputsHost, resultsHost)));
    renderInputs();
    renderResults();
    // The demo should show its answer without being asked.
    if (store.isDemo && !report && !busy && !autoRan && store.plan && !store.planStale) { autoRan = true; run(); }
  });

  function demoCard() {
    const day = store.settings.demoDay ?? 'heavy';
    return el('div.switch-demo.no-print', null,
      el('div.segmented', { role: 'group', 'aria-label': 'Demo day' },
        ...DEMO_DAYS.map((d) => el('button', {
          type: 'button', text: d.label, 'aria-pressed': String(d.key === day), disabled: store.optimizing,
          onclick: () => {
            if (d.key === day) return;
            startDemo(d.key, { stay: true })
              .catch((err) => emit(EV.TOAST, { message: `The demo could not open: ${err.message}.`, tone: 'bad' }));
          },
        }))),
      el('p', { text: 'Same stops, same real roads. The orders and vehicles are made up. Watch how much the load changes the answer.' }));
  }

  /* ---------------------------------------------------------------- */

  function renderInputs() {
    const types = [...new Set((store.switchReport?.options ?? []).map((o) => o.type))];
    const s = settings();
    const next = `${types.join()}|${s.mode}`;
    // Rebuilding while someone types would throw away their cursor.
    if (next === shape && inputsHost.firstChild) return;
    shape = next;
    if (!types.length) { mount(inputsHost); return; }

    const number = (value, onValue, opts) => {
      const input = numberInput({ value, min: 0, ...opts });
      input.input.addEventListener('input', () => {
        const v = input.input.valueAsNumber;
        if (Number.isFinite(v) && v >= (opts?.min ?? 0) && v <= (opts?.max ?? Infinity)) onValue(v);
      });
      return input;
    };
    const price = (type, key) => number(inputsFor(type)[key], (v) => {
      const { prices } = settings();
      save({ prices: { ...prices, [type]: { ...prices[type], [key]: v } } });
    }, { step: 1000, max: 1e8, suffix: '₹' });

    mount(inputsHost, card('Your figures', el('span.eyebrow', { text: 'CHANGE ANYTHING' }),
      el('div.stack-sm', null,
        el('div.segmented', { role: 'group', 'aria-label': 'What you are deciding' },
          ...[['new', 'I am buying a vehicle anyway'], ['replace', 'I would sell a working one']].map(([key, text]) => el('button', {
            type: 'button', text, 'aria-pressed': String(s.mode === key), onclick: () => { save({ mode: key }); renderInputs(); },
          }))),
        ...types.map((type) => el('div', null,
          el('h4.switch-type', { text: `${VEHICLE_TYPES[type].label} to ${VEHICLE_TYPES[VEHICLE_TYPES[type].evTwin].label}` }),
          fieldRow(
            field('Electric vehicle price', price(type, 'evPrice'), { hint: 'Starts at a listing price. Use a real quote.' }),
            s.mode === 'new'
              ? field(`New ${VEHICLE_TYPES[type].label.toLowerCase()} price`, price(type, 'oldPrice'), { hint: 'What you would buy instead.' })
              : field('Your old one would sell for', price(type, 'resale'), { hint: 'Starts at half the new price: our guess.' }),
            field('Charger and wiring', price(type, 'charger'), { hint: 'Our guess. Ask an electrician.' })))),
        fieldRow(
          field('Working days a month', number(s.days, (days) => save({ days }), { min: 1, max: 31 })),
          field('Years you would keep it', number(s.years, (years) => save({ years }), { min: 1, max: 15 })),
          field('Loan interest', number(s.rate, (rate) => save({ rate }), { min: 0, max: 40, step: 0.5, suffix: '% a year' }))))));
  }

  /* ---------------------------------------------------------------- */

  function renderResults() {
    const report = store.switchReport;
    if (!report?.options.length) mount(resultsHost);
    if (!report) {
      mount(answerHost, store.optimizing
        ? empty('Testing each vehicle…', 'Every fuel vehicle’s round is being driven again with an electric one.')
        : empty('No report yet.', 'Add your vehicles and a normal day of orders, then make the report.'));
      return;
    }
    if (!report.options.length) {
      mount(answerHost, empty(report.fuelVehicles ? 'No fuel vehicle has work in this plan.' : 'There is no fuel vehicle left to replace.',
        report.fuelVehicles ? 'Your electric vehicles are doing all of it.' : 'Every available vehicle is already electric.'));
      return;
    }
    const rows = rankOptions(report.options.map((o) => ({ ...o, inputs: inputsFor(o.type), ...judge(o, inputsFor(o.type)) })));
    const [top] = rows;
    const outdated = store.planStale || store.plan !== report.plan;
    mount(answerHost,
      outdated ? el('p.switch-note', { text: 'The fleet, the orders or the plan have changed since this report. Make it again.' }) : null,
      report.estimated ? el('p.switch-note', { text: 'Road distances here are straight-line estimates, because the road service could not be reached. Do not buy on this.' }) : null,
      answer(top));
    mount(resultsHost,
      chargerCard(top, report),
      vehiclesCard(rows, report),
      top.verdict === 'cannot' ? null : el('div.grid-2', null, moneyCard(top), stressCard(top)),
      limits());
  }

  function answer(o) {
    const { label } = VEHICLE_TYPES[o.evType];
    const name = o.vehicle.callsign;
    const { years } = o.inputs;
    const [title, text] = {
      switch: [`Go electric on ${name}`,
        `The ${label} earns back its extra cost in ${months(o.payback).toLowerCase()}, and still pays back within ${years} years in every single test below.`],
      close: [`${name} can go electric, at the right price`,
        `Pay under ${lakh(o.safePrice)} and it pays back within ${years} years even if one thing below goes wrong. At ${lakh(o.inputs.evPrice)} it fails ${o.tests.filter((t) => t.net <= 0).length} of the ${o.tests.length} tests below.`],
      keep: ['Do not buy an EV for this fleet yet', `${name} is the best candidate, and it still does not pay back within ${years} years. ${reason(o)}`],
      cannot: ['Do not buy an EV for this fleet yet', `The electric versions cannot do this day’s work. ${reason(o)}`],
    }[o.verdict];
    return el('section.switch-answer', { dataset: { tone: VERDICT[o.verdict].tone } },
      el('h2', { text: title }), el('p', { text }),
      o.verdict === 'cannot' ? null : el('div.tile-row', null,
        statTile(o.perMonth >= 0 ? 'Saved a month' : 'Extra cost a month', money(Math.abs(o.perMonth)), { tone: o.perMonth >= 0 ? 'green' : 'red' }),
        statTile(o.extra >= 0 ? 'Extra to buy' : 'Cheaper to buy by', lakh(Math.abs(o.extra)), { sub: 'with charger' }),
        statTile('Earned back in', months(o.payback), { sub: 'with interest' }),
        statTile('Most it is worth', lakh(o.maxPrice), { tone: 'gold' })));
  }

  function chargerCard(o, report) {
    const own = settings().chargers;
    const stop = findCharger(o, report.chargers, o.inputs);
    if (!stop) return null;
    const pct = (x) => `${Math.round(x * 100)}%`;
    const body = [];
    if (stop.status === 'found') {
      const c = stop.charger;
      body.push(
        el('p.switch-stop', { text: `${c.name}${c.kw ? `, ${c.kw} kW` : ''}. ${stop.next ? `On the way to ${stop.next.split(',')[0]}` : 'On the way home'}, ${stop.detourKm < 0.5 ? 'no extra distance' : `about ${num(stop.detourKm)} km extra`}.` }),
        el('div.tile-row', null,
          statTile('Arrives there', clock(stop.arriveAt), { sub: `battery at ${pct(stop.from)}` }),
          statTile('Charges for', `${num(Math.ceil(stop.minutes))} min`, { sub: `up to ${pct(stop.to)}` }),
          statTile('Can wait in a queue', stop.queue ? `${stop.queue} min` : 'No time', { sub: 'every day', tone: stop.queue ? 'green' : 'red' })),
        el('p.basis', null,
          c.url ? el('span', null, 'Listed by ', el('a', { href: c.url, target: '_blank', rel: 'noopener', text: c.source }), `, seen ${c.seen}. `) : 'You added this charger. ',
          'With a longer queue, a delivery is late or the EV stops paying back in time. Call before you buy: ask if it works, if it fits this vehicle’s plug, and how busy it gets.'));
    } else if (stop.status === 'none') {
      body.push(el('p.switch-stop', { text: `${stop.looked
        ? `We know ${stop.looked} ${stop.looked === 1 ? 'charger' : 'chargers'} near here, and none fits this round.`
        : 'We do not know any charger near here.'} Do not buy until you find one that fits.` }));
    } else if (stop.status === 'unknown') {
      body.push(el('p.switch-stop', { text: 'The road service could not be reached, so we could not check a charging stop. Make the report again when you are online.' }));
    } else body.push(el('p.switch-stop', { text: `This round needs ${stop.stops} charges on the road. We can only check one, so plan these by hand first.` }));

    const name = textInput({ placeholder: 'Name', maxlength: 60 });
    const place = textInput({ placeholder: '22.6402, 86.4309' });
    const problem = el('p.switch-problem', { role: 'alert' });
    const change = async (chargers) => {
      save({ chargers });
      await store.findChargers();
      renderResults();
      announce('Charger list updated');
    };
    const add = () => {
      const at = readPlace(place.value);
      if (!at) { problem.textContent = 'Paste the two numbers a map gives you, like 22.6402, 86.4309.'; place.focus(); return; }
      change([...own, { name: name.value.trim() || 'Your charger', ...at }]);
    };
    body.push(el('details.no-print', null, el('summary', { text: 'I know another charger' }),
      el('div.stack-sm', null,
        fieldRow(field('Charger name', name), field('Position from a map', place)), problem,
        el('div.tile-row', null,
          el('button.btn.btn--sm', { type: 'button', text: 'Add charger', onclick: add }),
          own.length ? el('button.btn.btn--sm', { type: 'button', text: `Remove the ${own.length} I added`, onclick: () => change([]) }) : null))));
    const chips = { found: ['Found one', 'green'], none: ['None found', 'red'], many: ['Check by hand', 'amber'], unknown: ['Not checked', 'amber'] };
    return card('Can it charge on the way?', chip(...chips[stop.status]), el('div.stack-sm', null, ...body));
  }

  function reason(o) {
    const parts = [];
    if (o.method === 'replan') {
      const { capacityKg, label } = VEHICLE_TYPES[o.evType];
      const heavy = o.round.capacityUsedKg > capacityKg;
      parts.push(heavy ? `It carries ${num(o.round.capacityUsedKg)} kg, and the ${label} takes only ${num(capacityKg)} kg.` : `On its own round: ${o.why[0]}.`);
      if (o.blockers.length) parts.push(`Planning the whole fleet around it did not fix that: ${o.blockers.join('; ')}.`);
      else if (o.perMonth <= 0) parts.push(`With the fleet planned around it, running costs go up by ${money(-o.perMonth)} a month.`);
      else parts.push(`With the fleet planned around it, it saves ${money(o.perMonth)} a month.`);
    } else if (o.blockers.length) parts.push(`${o.blockers.join('; ')}.`);
    else if (o.verdict === 'keep' && o.kmNeeded) {
      const reach = VEHICLE_TYPES[o.evType].rangeKm * 0.9;
      parts.push(o.kmNeeded <= reach
        ? `It drives only ${num(o.round.km)} km a day. It would need about ${num(Math.ceil(o.kmNeeded))} km.`
        : `At ${num(o.round.km)} km a day it saves ${money(o.perMonth)} a month, and driving further than one charge allows would not fix that.`);
    } else if (o.perMonth <= 0) parts.push(`It would cost ${money(-o.perMonth)} more a month to run.`);
    else parts.push(`It does ${num(o.round.km)} km a day with ${num(o.round.capacityUsedKg)} kg and saves ${money(o.perMonth)} a month.`);
    if (!o.blockers.length && o.ev?.refuelStops) {
      parts.push(`It needs ${o.ev.refuelStops} fast-charging stop${o.ev.refuelStops > 1 ? 's' : ''} on the road, already in the cost.`);
    }
    return parts.join(' ');
  }

  function vehiclesCard(rows, report) {
    return card('Vehicle by vehicle', el('span.eyebrow', { text: 'BEST FIRST' }),
      el('div.stack-sm', null,
        dataTable(rows, [
          { key: 'v', label: 'Vehicle', name: true, get: (o) => o.vehicle.callsign },
          { key: 'a', label: 'Answer', render: (o) => chip(VERDICT[o.verdict].label, VERDICT[o.verdict].tone) },
          { key: 's', label: 'Saves a month', right: true, get: (o) => (o.verdict === 'cannot' ? '—' : money(o.perMonth)) },
          { key: 'p', label: 'Earned back in', right: true, get: (o) => (o.verdict === 'cannot' ? '—' : months(o.payback)) },
          { key: 'm', label: 'Pay at most', right: true, get: (o) => (o.verdict === 'cannot' ? '—' : lakh(o.maxPrice)) },
          { key: 'c', label: 'CO₂e a year', right: true,
            get: (o) => (o.verdict === 'cannot' ? '—' : `${o.co2PerDay >= 0 ? '−' : '+'}${fkg(Math.abs(o.co2PerDay) * o.inputs.days * 12, 0)}`) },
          { key: 'w', label: 'Why', render: (o) => el('span.switch-why', { text: reason(o) }) },
        ], { caption: 'Each fuel vehicle and whether to replace it' }),
        report.idle.length ? el('p', {
          text: `${report.idle.map((v) => v.callsign).join(', ')} had no work in this plan. Before buying anything, ask whether you need ${report.idle.length > 1 ? 'them' : 'it'}.`,
        }) : null,
        el('p.basis', {
          text: 'Each answer is for one purchase. Savings do not add up: after buying one, put it in the fleet and make the report again. '
            + 'If the EV can do the round, nothing else in the plan is moved. If it cannot, the whole fleet is planned again around it.',
        })));
  }

  function moneyCard(o) {
    const canvas = el('canvas', { 'aria-hidden': 'true' });
    const line = balanceLine(o, o.inputs);
    const end = line[line.length - 1].y;
    const lo = Math.min(0, ...line.map((p) => p.y)), hi = Math.max(0, ...line.map((p) => p.y));
    const room = (hi - lo) * 0.08 || 1;
    requestAnimationFrame(() => lineChart(canvas, [
      { points: [{ x: 0, y: 0 }, { x: line.length - 1, y: 0 }], color: C.faint, width: 1, dashed: true },
      { points: line, color: end >= 0 ? C.success : C.danger, width: 2.4 },
    ], {
      height: 210, xLabel: 'Months after buying', yDomain: [lo - room, hi + room], xDomain: [0, line.length - 1],
      yFormat: (v) => `₹${num(v / 1e5, 1)}L`,
    }));
    const part = (label, v) => el('li', { dataset: { sign: v >= 0 ? '+' : '-' } },
      el('span.sign', { text: v >= 0 ? '+' : '−' }),
      el('span', null, el('span.d-label', { text: label }), el('span.d-detail', { text: `${money(Math.abs(v))} a day` })));
    return card(`${o.vehicle.callsign}: the money`, el('span.eyebrow', { text: 'INTEREST INCLUDED' }),
      el('div.stack-sm', null,
        el('div.chart-wrap', null, canvas),
        el('p', { text: end >= 0
          ? `Above the dashed line, the EV has paid for itself. After ${o.inputs.years} years you are ${lakh(end)} ahead.`
          : `The line never reaches zero. After ${o.inputs.years} years you are still ${lakh(-end)} behind.` }),
        el('ul.drivers', null, part('Fuel not bought', o.parts.fuel), part('Electricity', o.parts.power),
          part('Upkeep', o.parts.upkeep), part('Driver time', o.parts.driver))));
  }

  function stressCard(o) {
    const verdict = (t) => chip(t.net > 0 ? 'Still pays' : 'Does not pay', t.net > 0 ? 'green' : 'red');
    return card('What if we are wrong?', el('span.eyebrow', { text: 'ONE AT A TIME' }),
      el('div.stack-sm', null,
        dataTable([{ label: 'Everything as entered', ...o }, ...o.tests, { label: 'All seven at once', ...o.all }], [
          { key: 'l', label: 'If', name: true, get: (t) => t.label },
          { key: 'p', label: 'Earned back in', right: true, get: (t) => months(t.payback) },
          { key: 'v', label: `Within ${o.inputs.years} years`, render: verdict },
        ], { caption: 'Stress tests' }),
        el('p.basis', {
          text: `We only say "Switch" when every single line pays back.${o.fuelBreakEven > 0
            ? ` The two cost the same if fuel is ${num(Math.abs(1 - o.fuelBreakEven) * 100)}% ${o.fuelBreakEven < 1 ? 'cheaper' : 'dearer'} than today.` : ''}`,
        })));
  }

  function limits() {
    return card('Before you sign', null, el('ul.switch-limits', null,
      ...['This is one day of work, repeated. Try a quiet day and a busy day before deciding.',
        'Fuel and battery use are modelled, not measured. Compare the fuel figure with your own bills first.',
        'Not counted: insurance, road tax, subsidies, a new battery, and what either vehicle sells for at the end.',
        'Listing prices can be old or wrong. Get a written quote and the battery warranty terms.',
      ].map((text) => el('li', { text }))));
  }

  for (const e of [EV.PLAN_CHANGED, EV.OPT_DONE, EV.OPT_START, EV.ENTITIES_CHANGED]) on(e, render);
  on(EV.VIEW_CHANGED, () => { if (store.switchReport) render(); });
  render();
  return root;
}
