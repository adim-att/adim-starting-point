// The Tax planner's own data (0.14.0): what is stored, how it is cleaned, and the small lists the window offers.
// This file does not depend on money.js (money.js uses it when it cleans a saved file), so it has its own tiny helpers.
import { K } from './msg.js';
import { VALUES, YEARLY } from './taxpack.js';

export const MAX_SOURCES = 30, MAX_BATCHES = 30, MAX_BULK = 2000, MAX_VAL = 1e12;
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const str = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const day = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d ?? '')); if (!m) return null; const t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3] && +m[1] >= 1900 && +m[1] <= 2200 ? String(d) : null; };
const int = (v, lo, hi, def) => { const n = Math.round(+v); return Number.isFinite(n) && n >= lo && n <= hi ? n : def; };

/** How a sale is treated for VAT. The person chooses one for each income line. */
export const VAT_KINDS = [
  { id: 'novat', label: K("No VAT in this amount (I am not a VAT payer)"), rated: false, count: 'countDom' },
  { id: 'dom', label: K("A sale in Lithuania, VAT included in the amount"), rated: true, count: 'countDom' },
  { id: 'b2c', label: K("A sale to a consumer in another EU country, VAT included in the amount"), rated: true, count: 'countB2c' },
  { id: 'b2b', label: K("A service to a business in another EU country (reverse charge: the customer accounts for the VAT)"), rated: false, count: 'countB2b' },
  { id: 'non', label: K("A sale to a customer outside the EU (no Lithuanian VAT)"), rated: false, count: 'countNon' },
  { id: 'exempt', label: K("A VAT-exempt sale"), rated: false, count: 'countExempt' },
];
export const VAT_IDS = VAT_KINDS.map((x) => x.id);
export const PAY_KINDS = ['gpm', 'sodra', 'psd', 'vat'];   // psd = the monthly health insurance, paid during the year

/** Kinds of income source: general names, never a company. The defaults save typing; the person can change every one of them on each line. */
export const SOURCE_KINDS = [
  { id: 'ads', label: K("An advertising network"), purpose: K("Advertising income"), vat: 'b2b', hint: K("Usually paid once a month. If the company that pays you is outside the EU, choose outside the EU instead.") },
  { id: 'market', label: K("A freelance marketplace"), purpose: K("Freelance work through a marketplace"), vat: 'b2b', hint: K("Its statement often shows a fee. Add the amount before the fee as income and the fee as a cost: use the Fee column if the file has one.") },
  { id: 'pod', label: K("A print-on-demand or product platform"), purpose: K("Product sales"), vat: 'non', hint: K("The payout may already be after production costs. Check the statement and enter what the sale was, before costs, if you can.") },
  { id: 'subs', label: K("My own subscriptions or products, sold to consumers"), purpose: K("Subscriptions"), vat: 'b2c', hint: K("Type the VAT rate that is included in the price, if there is any.") },
  { id: 'courses', label: K("My own courses or lessons"), purpose: K("Courses"), vat: 'non', hint: K("Choose how each sale is treated: a customer outside the EU, a consumer in the EU, a business.") },
  { id: 'client', label: K("A client who pays me directly"), purpose: K("Services for a client"), vat: 'dom', hint: K("Choose how the sale is treated for VAT on each line.") },
  { id: 'other', label: K("Another source"), purpose: K("Other income"), vat: 'novat', hint: '' },
];
export const SOURCE_IDS = SOURCE_KINDS.map((x) => x.id);

export const emptyProfile = () => ({
  expenses: 'flat',         // 'flat' (the flat deduction) or 'actual' (documented expenses)
  vatPayer: false,          // registered for VAT
  vatSince: '',             // the day you were registered (optional)
  since: '',                // the month you started this activity, YYYY-MM (optional)
  secondPillar: false,      // you save in a second pension pillar (extra contribution)
  psdMin: true,             // the minimum health insurance is counted (switch off if your health insurance is paid another way)
  exemptVsd: false,         // you told the planner you are exempt from pension insurance (VSD)
  exemptPsd: false,         // you told the planner you are exempt from health insurance (PSD)
});

export function cleanProfile(p) {
  const o = emptyProfile(); p = p ?? {};
  o.expenses = p.expenses === 'actual' ? 'actual' : 'flat';
  for (const k of ['vatPayer', 'secondPillar', 'exemptVsd', 'exemptPsd']) o[k] = p[k] === true;
  o.psdMin = p.psdMin !== false;
  o.vatSince = day(p.vatSince) ?? '';
  o.since = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p.since ?? '')) ? String(p.since) : '';
  return o;
}

export function cleanSource(s, old = null) {
  s = s ?? {};
  const name = str(s.name, 60); if (!name) throw new Error('empty');
  const o = { id: old?.id ?? (str(s.id, 20) || uid()), name, kind: SOURCE_IDS.includes(s.kind) ? s.kind : 'other', vat: VAT_IDS.includes(s.vat) ? s.vat : 'novat', rate: rate(s.rate), purpose: str(s.purpose, 80), map: cleanMap(s.map) };
  o.cur = /^[A-Z]{3,6}$/.test(String(s.cur ?? '').toUpperCase()) ? String(s.cur).toUpperCase() : '';
  return o;
}
export function cleanMap(m) {
  const o = {}; m = m ?? {};
  for (const k of ['date', 'amount', 'fee', 'desc', 'ref', 'currency']) { const v = str(m[k], 60); if (v) o[k] = v; }
  o.order = m.order === 'dmy' || m.order === 'mdy' ? m.order : 'auto';
  return o;
}
/** A VAT rate in percent, 0 to 40, at most two decimals. */
export function rate(v) { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 && n <= 40 ? Math.round(n * 100) / 100 : 0; }

/** The tax part of a tracker line: what the money was for, and how VAT treats it. Lines without it are valid (they are "not marked yet"). */
export function cleanLineTax(t, dir) {
  if (!t || typeof t !== 'object') return undefined;
  const o = {};
  if (dir === 'in') {
    if (VAT_IDS.includes(t.vat)) o.vat = t.vat;
    const r = rate(t.rate); if (r) o.rate = r;
    if (t.purpose) o.purpose = str(t.purpose, 80);
  } else {
    if (t.ded === 'yes' || t.ded === 'no') o.ded = t.ded;
    const r = rate(t.rate); if (r) o.rate = r;
    if (t.vatBack === true) o.vatBack = true;
    if (PAY_KINDS.includes(t.pay)) { o.pay = t.pay; const y = /^\d{4}$/.test(String(t.year ?? '')) ? String(t.year) : ''; if (y) o.year = y; delete o.ded; delete o.vatBack; delete o.rate; }
  }
  if (t.src) o.src = str(t.src, 20);
  if (t.ref) o.ref = str(t.ref, 60);
  if (t.batch) o.batch = str(t.batch, 20);
  return Object.keys(o).length ? o : undefined;
}

/** The whole tax planner record stored in Money (money.tax). null = never asked. */
export function cleanTax(t) {
  if (t == null || typeof t !== 'object') return null;
  const o = { v: 1, asked: true, done: t.done === true || (t.consent != null && typeof t.consent === 'object'), enabled: t.enabled === true, mode: t.mode === 'manual' ? 'manual' : 'pack', profile: cleanProfile(t.profile), vals: {}, consent: null, sources: [], hold: null, keep: 0, last: null, batches: [] };
  for (const [k, v] of Object.entries(t.vals ?? {}).slice(0, 80)) {
    const [base, yr] = k.split('.');
    if (yr !== undefined ? !(YEARLY[base] && /^\d{4}$/.test(yr)) : !VALUES[base]) continue;
    const unit = (VALUES[base] ?? YEARLY[base]).unit;
    if (unit === 'bool') { if (typeof v === 'boolean') o.vals[k] = v; }
    else if (unit === 'choice') { if ((VALUES[base].choices ?? []).some((c) => c[0] === v)) o.vals[k] = v; }
    else if (unit === 'text') { if (/^\d{2}-\d{2}$/.test(String(v))) o.vals[k] = String(v); }
    else if (Number.isFinite(+v) && v !== '' && v !== null && Math.abs(+v) <= MAX_VAL) o.vals[k] = +v;
  }
  for (const [k, v] of Object.entries(t.vals ?? {})) if (/^deadline\.\d{4}$/.test(k) && day(v)) o.vals[k] = v;   // a day you typed for one year
  if (t.consent && typeof t.consent === 'object' && /^\d{4}$/.test(String(t.consent.year)) && t.consent.pack) o.consent = { year: String(t.consent.year), pack: str(t.consent.pack, 40), at: day(t.consent.at) ?? '' };
  const seen = new Set();
  for (const s of Array.isArray(t.sources) ? t.sources : []) { try { const c = cleanSource(s); if (!seen.has(c.id)) { seen.add(c.id); o.sources.push(c); } } catch { /* skip */ } if (o.sources.length >= MAX_SOURCES) break; }
  if (t.hold && Number.isInteger(t.hold.amount) && Math.abs(t.hold.amount) <= MAX_VAL && day(t.hold.date)) o.hold = { amount: t.hold.amount, date: t.hold.date };
  o.keep = Number.isInteger(t.keep) && t.keep >= 0 && t.keep <= MAX_VAL ? t.keep : 0;
  if (t.last && day(t.last.at)) o.last = { at: t.last.at, n: int(t.last.n, 1, 100000, 1), total: Number.isInteger(t.last.total) ? t.last.total : 0, what: str(t.last.what, 120), src: str(t.last.src, 20) };
  for (const b of Array.isArray(t.batches) ? t.batches.slice(0, MAX_BATCHES) : []) if (b && day(b.at)) o.batches.push({ id: str(b.id, 20) || uid(), at: b.at, n: int(b.n, 0, 100000, 0), total: Number.isInteger(b.total) ? b.total : 0, what: str(b.what, 120), src: str(b.src, 20) });
  return o;
}
export const newId = uid;
