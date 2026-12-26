/**
 * The page behind check.html. Nothing typed here is sent anywhere: the answers
 * live in the part of the link after #, which browsers do not send to servers.
 */

import { ENERGY, SWITCH } from './config.js';
import { defaultInputs } from './engines/switch.js';
import { quickCheck } from './engines/quickcheck.js';
import { el, mount } from './util/dom.js';
import { TEXT } from './check-text.js';

const START = {
  lang: 'en', km: '', load: '', fuelSpend: '', days: SWITCH.days, carrier: 'diesel',
  mode: 'new', years: SWITCH.years, rate: SWITCH.rate, ...defaultInputs('diesel_van'),
};
const LIMITS = {
  km: [1, 400], load: [0, 5000], fuelSpend: [100, 500000], days: [1, 31], years: [1, 15], rate: [0, 40],
  evPrice: [1000, 1e8], oldPrice: [0, 1e8], resale: [0, 1e8], charger: [0, 1e7],
};
const CHOICES = { lang: ['en', 'hi'], carrier: ['diesel', 'petrol', 'cng'], mode: ['new', 'replace'] };

const inRange = (key, v) => typeof v === 'number' && Number.isFinite(v) && v >= LIMITS[key][0] && v <= LIMITS[key][1];

/** Read a shared link. Anything out of range is ignored, never trusted. */
export function readLink(hash) {
  const a = { ...START };
  for (const [k, v] of new URLSearchParams(hash.replace(/^#/, ''))) {
    if (!Object.hasOwn(START, k)) continue;
    if (LIMITS[k] && v !== '' && inRange(k, Number(v))) a[k] = Number(v);
    else if (CHOICES[k]?.includes(v)) a[k] = v;
  }
  return a;
}
export const writeLink = (a) => new URLSearchParams(
  Object.entries(a).filter(([k, v]) => v !== '' && v !== START[k]).map(([k, v]) => [k, String(v)]),
).toString();

if (typeof document !== 'undefined' && document.getElementById('check')) start(document.getElementById('check'));

function start(host) {
  const a = readLink(location.hash);
  const answerHost = el('section.answer', { 'aria-live': 'polite' });
  let t;

  const changed = () => {
    history.replaceState(null, '', `${location.pathname}#${writeLink(a)}`);
    renderAnswer();
  };

  const question = (key, { suffix, hint } = {}) => {
    const note = el('small', { text: hint ?? '' });
    const input = el('input', {
      type: 'number', inputmode: 'decimal', value: String(a[key]), min: String(LIMITS[key][0]), max: String(LIMITS[key][1]), step: 'any',
      oninput: () => {
        const v = input.valueAsNumber;
        const ok = inRange(key, v);
        a[key] = ok ? v : '';
        const wrong = !ok && input.value !== '';
        input.setAttribute('aria-invalid', String(wrong));
        note.textContent = wrong ? t.range(LIMITS[key][0], LIMITS[key][1]) : hint ?? '';
        changed();
      },
    });
    return el('label', null, el('span', { text: t.ask[key] }),
      el('span.box', null, input, suffix ? el('i', { text: suffix }) : null), note);
  };

  const choose = (key, labels, name) => el('div.choose', { role: 'group', 'aria-label': name },
    ...CHOICES[key].map((v) => el('button', {
      type: 'button', text: labels[v], 'aria-pressed': String(a[key] === v),
      onclick: () => { a[key] = v; render(); changed(); },
    })));

  function render() {
    t = TEXT[a.lang];
    const open = host.querySelector('details')?.open ?? false;
    document.documentElement.lang = a.lang;
    document.title = t.pageTitle;
    mount(host,
      el('header', null,
        el('a.brand', { href: 'index.html', text: 'CarbonRoute' }),
        choose('lang', { en: 'English', hi: 'हिन्दी' }, 'Language')),
      el('h1', { text: t.title }), el('p.lede', { text: t.lede }),
      el('form', { onsubmit: (e) => e.preventDefault() },
        question('km', { suffix: t.km }),
        question('load', { suffix: t.kg, hint: t.hint.load }),
        question('fuelSpend', { suffix: '₹' }),
        choose('carrier', t.carrier, t.fuelType),
        question('days'),
        el('details', { open },
          el('summary', { text: t.more }),
          choose('mode', t.mode, t.modeName),
          question('evPrice', { suffix: '₹', hint: t.hint.evPrice }),
          a.mode === 'new' ? question('oldPrice', { suffix: '₹', hint: t.hint.oldPrice }) : question('resale', { suffix: '₹', hint: t.hint.guess }),
          question('charger', { suffix: '₹', hint: t.hint.guess }),
          question('years'), question('rate', { suffix: '%' }))),
      answerHost,
      el('footer', null, el('p', { text: t.limits }), el('p', { text: t.privacy }), el('p', null, el('a', { href: a.lang === 'hi' ? 'diary.html#hi' : 'diary.html', text: t.diary })), el('p', null, el('a', { href: 'index.html', text: t.full }))));
    renderAnswer();
  }

  function renderAnswer() {
    const needed = Object.keys(LIMITS).filter((k) => k !== (a.mode === 'new' ? 'resale' : 'oldPrice'));
    if (needed.some((k) => a[k] === '')) {
      answerHost.dataset.tone = '';
      mount(answerHost, el('p', { text: t.waiting }));
      return;
    }
    const r = quickCheck(a);
    const said = t.answer(r, a);
    answerHost.dataset.tone = r.verdict;
    const row = (label, value) => el('div', null, el('b', { text: value }), el('span', { text: label }));
    mount(answerHost,
      el('h2', { text: said.title }), el('p', { text: said.text }),
      r.oddMileage ? el('p.warn', { text: t.odd(r.mileage) }) : null,
      r.verdict === 'cannot' ? null : el('div.numbers', null,
        row(r.perMonth >= 0 ? t.saves : t.costs, t.money(Math.abs(r.perMonth))),
        row(t.back, t.time(r.payback)),
        row(t.most, t.lakh(r.maxPrice)),
        row(t.co2, `${r.co2PerYear >= 0 ? '−' : '+'}${t.tonnes(Math.abs(r.co2PerYear) / 1000)}`)),
      r.verdict !== 'cannot' && r.stops ? el('p.warn', { text: t.stop(r.stops) }) : null,
      r.verdict === 'cannot' ? null : el('details', null, el('summary', { text: t.wrong(r.tests.filter((x) => x.net > 0).length, r.tests.length) }),
        el('ul', null, ...r.tests.map((x) => el('li', { dataset: { ok: String(x.net > 0) }, text: `${x.net > 0 ? '✓' : '✗'} ${t.stress[x.key]}` })))),
      el('a.share', {
        href: `https://wa.me/?text=${encodeURIComponent(`${said.title}\n${said.text}\n${location.href}`)}`,
        target: '_blank', rel: 'noopener', text: t.share,
      }));
  }

  window.addEventListener('hashchange', () => { Object.assign(a, readLink(location.hash)); render(); });
  render();
}
