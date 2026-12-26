/**
 * The page behind diary.html. The diary lives in this browser and nowhere else;
 * nothing on this page makes a network request.
 */

import { SWITCH } from './config.js';
import { defaultInputs } from './engines/switch.js';
import {
  LIMITS, NEED, diaryReport, exampleEntries, putEntry, readCsv, readEntry, writeCsv,
} from './engines/diary.js';
import { el, mount } from './util/dom.js';
import { TEXT } from './check-text.js';
import { DIARY } from './diary-text.js';

const KEY = 'carbonroute:diary:v1';
const MONEY = { evPrice: [1000, 1e8], oldPrice: [0, 1e8], resale: [0, 1e8], charger: [0, 1e7], days: [1, 31], years: [1, 15], rate: [0, 40] };
const CARRIERS = ['diesel', 'petrol', 'cng'], MODES = ['new', 'replace'];

const makeVan = (id, name) => ({
  id, name, carrier: 'diesel', mode: 'new', days: SWITCH.days, years: SWITCH.years, rate: SWITCH.rate,
  ...defaultInputs('diesel_van'), entries: [],
});

/** Saved data is read as strictly as a stranger's file: a bad field gets its default. */
export function readState(raw) {
  let saved = {};
  try { saved = JSON.parse(raw) ?? {}; } catch { /* start fresh */ }
  const lang = saved.lang === 'hi' ? 'hi' : 'en';
  const vans = (Array.isArray(saved.vans) ? saved.vans : []).filter((v) => v && typeof v === 'object').slice(0, 50).map((v, i) => {
    const van = makeVan(i + 1, String(v.name ?? '').slice(0, 40) || DIARY[lang].newVan(i + 1));
    if (CARRIERS.includes(v.carrier)) van.carrier = v.carrier;
    if (MODES.includes(v.mode)) van.mode = v.mode;
    for (const [k, [lo, hi]] of Object.entries(MONEY)) if (typeof v[k] === 'number' && v[k] >= lo && v[k] <= hi) van[k] = v[k];
    for (const e of Array.isArray(v.entries) ? v.entries : []) {
      const { entry } = readEntry(e ?? {});
      if (entry) van.entries = putEntry(van.entries, entry);
    }
    return van;
  });
  if (!vans.length) vans.push(makeVan(1, DIARY[lang].newVan(1)));
  const current = Number.isInteger(saved.current) && vans[saved.current] ? saved.current : 0;
  return { lang, vans, current };
}

if (typeof document !== 'undefined' && document.getElementById('diary')) start(document.getElementById('diary'));

function start(host) {
  const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  const load = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  let state = readState(load());
  let canSave = true, example = null, said = '', undo = null, t, w;
  let draft = { date: today() };
  const answerHost = el('section.answer', { 'aria-live': 'polite' });
  const daysHost = el('section.days'), status = el('p.status', { role: 'status' });

  const van = () => example ?? state.vans[state.current];
  const persist = () => {
    if (example) return;
    try { localStorage.setItem(KEY, JSON.stringify(state)); canSave = true; } catch { canSave = false; }
  };
  const nice = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString(w.locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const tell = (text, action = null) => { said = text; undo = action; showStatus(); };
  const showStatus = () => mount(status, said, undo ? el('button', { type: 'button', text: w.undo, onclick: undo }) : null);
  const edit = (date) => {
    const e = van().entries.find((x) => x.date === date);
    draft = e ? { ...e, filled: !!e.litres } : { date };
  };

  const box = (input, suffix) => el('span.box', null, input, suffix ? el('i', { text: suffix }) : null);
  const ask = (text, input, suffix, hint) => el('label', null, el('span', { text }), box(input, suffix), el('small', { text: hint ?? '' }));
  const choose = (name, keys, labels, value, pick) => el('div.choose', { role: 'group', 'aria-label': name },
    ...keys.map((k) => el('button', { type: 'button', text: labels[k], 'aria-pressed': String(value === k), onclick: () => pick(k) })));

  function dayForm() {
    const wrong = el('p.wrong', { role: 'alert' });
    const inputs = {};
    const number = (key, suffix) => {
      inputs[key] = el('input', {
        type: 'number', inputmode: 'decimal', step: 'any', min: String(LIMITS[key][0]), max: String(LIMITS[key][1]), value: String(draft[key] ?? ''),
        oninput: () => { draft[key] = inputs[key].value; inputs[key].removeAttribute('aria-invalid'); wrong.textContent = ''; },
      });
      return ask(w.ask[key], inputs[key], suffix);
    };
    inputs.date = el('input', {
      type: 'date', value: draft.date, max: today(),
      onchange: () => { edit(inputs.date.value || today()); render(); },
    });
    const tick = (key, text, hint) => {
      const input = el('input', { type: 'checkbox', checked: !!draft[key], onchange: () => { draft[key] = input.checked; if (key === 'filled') { if (input.checked) draft.full ??= true; render(); } } });
      return el('label.tick', null, input, el('span', { text }), hint ? el('small', { text: hint }) : null);
    };
    const exists = van().entries.some((e) => e.date === draft.date);
    return el('form.day', {
      novalidate: true,
      onsubmit: (ev) => {
        ev.preventDefault();
        const { entry, error } = readEntry(draft.filled ? { ...draft, litres: draft.litres || NaN } : { date: draft.date, km: draft.km, load: draft.load }, today());
        if (error) {
          wrong.textContent = w.wrong[error];
          const at = inputs[error === 'price' ? 'rupees' : error];
          at?.setAttribute('aria-invalid', 'true'); at?.focus();
          return;
        }
        van().entries = putEntry(van().entries, entry);
        persist();
        tell(w.saved(nice(entry.date)));
        edit(today());
        render();
      },
    },
    ask(w.ask.date, inputs.date), number('km', t.km), number('load', t.kg),
    tick('filled', w.filled),
    draft.filled ? el('div.fuel', null, number('litres', w.unit[van().carrier]), number('rupees', '₹'), tick('full', w.full, w.fullHint)) : null,
    wrong, el('button.save', { type: 'submit', text: exists ? w.change : w.save }), status);
  }

  function vanDetails() {
    const v = van();
    const money = (key, suffix, hint) => {
      const [lo, hi] = MONEY[key];
      const note = el('small', { text: hint ?? '' });
      const input = el('input', {
        type: 'number', inputmode: 'decimal', step: 'any', min: String(lo), max: String(hi), value: String(v[key]),
        oninput: () => {
          const n = input.valueAsNumber, ok = n >= lo && n <= hi;
          input.setAttribute('aria-invalid', String(!ok));
          note.textContent = ok ? hint ?? '' : t.range(lo, hi);
          if (ok) { v[key] = n; persist(); renderAnswer(); }
        },
      });
      return el('label', null, el('span', { text: t.ask[key] }), box(input, suffix), note);
    };
    const name = el('input', { type: 'text', maxlength: 40, value: v.name, oninput: () => { v.name = name.value.trim() || w.newVan(v.id); persist(); }, onchange: () => render() });
    const pick = (key) => (value) => { v[key] = value; persist(); render(); };
    return el('details.setup', { open: host.querySelector('details.setup')?.open ?? false }, el('summary', { text: `${v.name}: ${t.more.toLowerCase()}` }),
      ask(w.vanName, name), choose(t.fuelType, CARRIERS, t.carrier, v.carrier, pick('carrier')),
      choose(t.modeName, MODES, t.mode, v.mode, pick('mode')),
      money('evPrice', '₹', t.hint.evPrice), v.mode === 'new' ? money('oldPrice', '₹', t.hint.oldPrice) : money('resale', '₹', t.hint.guess),
      money('charger', '₹', t.hint.guess), money('days'), money('years'), money('rate', '%'),
      example ? null : el('button.quiet', {
        type: 'button', text: w.removeVan,
        onclick: () => {
          if (!window.confirm(w.sureVan(v.name, v.entries.length))) return;
          state.vans.splice(state.current, 1);
          if (!state.vans.length) state.vans.push(makeVan(1, w.newVan(1)));
          state.current = 0; persist(); edit(today()); tell(''); render();
        },
      }));
  }

  function files() {
    const v = van();
    const picker = el('input', {
      type: 'file', accept: '.csv,text/csv', hidden: true,
      onchange: async () => {
        const file = picker.files[0];
        if (!file) return;
        const { entries, bad } = file.size > 1e6 ? { entries: [], bad: [1] } : readCsv(await file.text(), today());
        const before = v.entries;
        for (const e of entries) v.entries = putEntry(v.entries, e);
        persist(); edit(today());
        tell(w.loaded(entries.length, bad), entries.length ? () => { v.entries = before; persist(); tell(''); render(); } : null);
        render();
        status.scrollIntoView({ block: 'center' });
      },
    });
    return el('details.files', null, el('summary', { text: w.files }), el('p', { text: w.filesNote }), picker,
      el('button.quiet', {
        type: 'button', text: w.down,
        onclick: () => {
          const url = URL.createObjectURL(new Blob([writeCsv(v.entries)], { type: 'text/csv' }));
          el('a', { href: url, download: `${v.name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')}-${today()}.csv` }).click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        },
      }),
      example ? null : el('button.quiet', { type: 'button', text: w.up, onclick: () => picker.click() }));
  }

  function render() {
    t = TEXT[state.lang]; w = DIARY[state.lang];
    document.documentElement.lang = state.lang;
    document.title = w.pageTitle;
    const go = (i) => { state.current = i; persist(); edit(today()); tell(''); render(); };
    const showExample = (on) => {
      example = on ? { ...makeVan(0, w.newVan(1)), entries: exampleEntries(today()) } : null;
      edit(today()); tell(''); render(); window.scrollTo(0, 0);
    };
    const select = el('select', { 'aria-label': w.van, onchange: () => go(Number(select.value)) },
      ...state.vans.map((v, i) => el('option', { value: String(i), text: v.name, selected: i === state.current })));
    mount(host,
      el('header', null, el('a.brand', { href: 'index.html', text: 'CarbonRoute' }),
        choose('Language', ['en', 'hi'], { en: 'English', hi: 'हिन्दी' }, state.lang, (l) => { state.lang = l; persist(); tell(''); render(); })),
      el('h1', { text: w.title }), el('p.lede', { text: w.lede }),
      example ? el('div.example', null, el('p', { text: w.exampleOn }), el('button', { type: 'button', text: w.exampleOff, onclick: () => showExample(false) }))
        : el('div.vans', null, select, el('button.quiet', {
          type: 'button', text: w.addVan, disabled: state.vans.length >= 50,
          onclick: () => { const id = Math.max(...state.vans.map((v) => v.id)) + 1; state.vans.push(makeVan(id, w.newVan(id))); go(state.vans.length - 1); },
        })),
      canSave ? null : el('p.warn', { text: w.noStore }),
      example ? null : dayForm(), answerHost,
      !example && !van().entries.length ? el('button.quiet.try', { type: 'button', text: w.example, onclick: () => showExample(true) }) : null,
      daysHost, vanDetails(), files(),
      el('footer', null, el('p', { text: w.limits }), el('p', { text: w.privacy }), el('p', null, el('a', { href: `check.html#lang=${state.lang}`, text: w.back }))));
    showStatus();
    renderAnswer();
  }

  function renderAnswer() {
    const v = van(), r = diaryReport(v);
    renderDays(v, r);
    if (!r.ready) {
      answerHost.dataset.tone = '';
      const bar = (n, all, text) => el('div.step', null, el('span', { text: text(Math.min(n, all), all) }), el('progress', { max: String(all), value: String(Math.min(n, all)), 'aria-label': text(Math.min(n, all), all) }));
      mount(answerHost, el('h2', { text: w.notYet }), el('p', { text: w.notYetText }),
        bar(r.worked, NEED.days, w.needDays), bar(r.fills, NEED.fills, w.needFills));
      return;
    }
    const answer = t.answer(r, { ...v, km: r.km, load: r.load });
    answerHost.dataset.tone = r.verdict;
    const cell = (value, label) => el('div', null, el('b', { text: value }), el('span', { text: label }));
    const cannot = r.verdict === 'cannot';
    mount(answerHost,
      el('p.basis', { text: `${v.name}. ${example ? w.madeUp(r.worked) : r.early ? w.early(r.worked) : w.sure(r.worked)}` }),
      el('h2', { text: answer.title }), el('p', { text: r.heavy ? w.heavy(r.heavy, r.worked, r.capacityKg) : answer.text }),
      r.oddMileage ? el('p.warn', { text: t.odd(r.mileage) }) : null,
      el('div.numbers', null,
        cannot ? null : cell(w.rangeText(...r.range), w.range),
        cannot ? null : cell(t.time(r.payback), t.back),
        cannot ? null : cell(t.lakh(r.maxPrice), t.most),
        cell(w.perUnit(r.mileage, v.carrier), w.mileage)),
      cannot ? null : el('p.small', { text: w.rangeNote }),
      !cannot && r.chargeDays ? el('p.warn', { text: w.charge(r.chargeDays, r.worked) }) : null,
      r.modelError == null || example ? null : el('p.warn', { text: w.model(r.modelError) }),
      cannot ? null : el('details', null, el('summary', { text: t.wrong(r.tests.filter((x) => x.net > 0).length, r.tests.length) }),
        el('ul', null, ...r.tests.map((x) => el('li', { dataset: { ok: String(x.net > 0) }, text: `${x.net > 0 ? '✓' : '✗'} ${t.stress[x.key]}` })))),
      el('button.share', { type: 'button', text: w.print, onclick: () => window.print() }),
      el('a.share.plain', {
        href: `https://wa.me/?text=${encodeURIComponent([example ? w.exampleOn : null, answer.title, r.heavy ? w.heavy(r.heavy, r.worked, r.capacityKg) : answer.text, example ? null : w.shareText(r.worked)].filter(Boolean).join('\n'))}`,
        target: '_blank', rel: 'noopener', text: w.share,
      }));
  }

  function renderDays(v, r) {
    if (!v.entries.length) { mount(daysHost); return; }
    const costs = new Map((r.rows ?? []).map((x) => [x.date, x]));
    const act = (text, date, fn) => el('button.quiet', { type: 'button', text, 'aria-label': `${text}: ${nice(date)}`, onclick: fn });
    mount(daysHost, el('h2', { text: w.days }), el('div.scroll', { tabindex: '0', role: 'region', 'aria-label': w.days }, el('table', null,
      el('thead', null, el('tr', null, ...[w.day, w.drove, w.fuelCost, w.evCost, w.diff].map((h) => el('th', { scope: 'col', text: h })), example ? null : el('th.act'))),
      el('tbody', null, ...[...v.entries].reverse().map((e) => {
        const c = costs.get(e.date);
        const rupees = (x) => (c ? t.money(Math.round(x)) : '–');
        return el('tr', null,
          el('td', null, nice(e.date), e.full ? el('small', { text: `⛽ ${e.litres} ${w.unit[v.carrier]}` }) : e.litres ? el('small', { text: `${e.litres} ${w.unit[v.carrier]}` }) : null),
          el('td', null, `${e.km} ${t.km}`, el('small', { text: `${e.load} ${t.kg}` })),
          el('td', { text: rupees(c?.spent) }), el('td', { text: rupees(c?.ev.electricity) }),
          el('td', { dataset: { up: String((c?.saved ?? 0) >= 0) }, text: c ? `${c.saved < 0 ? '−' : ''}${t.money(Math.abs(Math.round(c.saved)))}` : '–' }),
          example ? null : el('td.act', null,
            act(w.edit, e.date, () => { edit(e.date); tell(''); render(); host.querySelector('.day').scrollIntoView(); }),
            act(w.remove, e.date, () => {
              const before = v.entries;
              v.entries = before.filter((x) => x !== e); persist();
              edit(today());
              tell(w.removed, () => { v.entries = before; persist(); edit(today()); tell(''); render(); });
              render(); status.scrollIntoView({ block: 'center' });
            })));
      })))), r.ready ? el('p.small', { text: w.daysNote }) : null);
  }

  // Another tab may have saved a newer diary. Never write an old copy over it.
  window.addEventListener('storage', (e) => { if (e.key === KEY && !example) { state = readState(e.newValue); edit(today()); render(); } });
  if (location.hash === '#hi') state.lang = 'hi';
  if (location.hash === '#example') { w = DIARY[state.lang]; example = { ...makeVan(0, w.newVan(1)), entries: exampleEntries(today()) }; }
  render();
}
