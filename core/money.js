// Money: a private planning tool that lives only in your own data. It records the numbers YOU type. It never connects to a bank, never moves money and gives no advice.
// Two modes that share one screen:
//   fluctuation - money comes in and goes out on different days: the balance day by day, the lowest point, and what is safe to spend today.
//   budget      - a steadier month: monthly items, debts, yearly and five-yearly costs, and a stockpile that saves for the big ones.
// Pure code, like model.js: every function takes data and returns new data or a result. All amounts are whole CENTS (integers), so sums never drift.
// The same file runs in the desktop app and on the phone page.

export const MODES = ['fluctuation', 'budget', 'tracker'];
export const REPEATS = ['once', 'monthly', 'weekly', 'daily'];
export const HORIZONS = [30, 60, 90, 180];
export const LISTS = ['monthly', 'annual', 'five', 'debts'];
export const SCOPES = ['personal', 'work'];
export const MAX_TR = 10000, MAX_CATS = 40, MAX_RATES = 12;
export const STREAM_KINDS = ['work', 'family', 'gov', 'other'];   // where income comes from: your work, family, government assistance, anything else
export const MAX_STREAMS = 40, MAX_SYNC = 4000;
// How tightly the four parts (Fluctuation, Budget, Tracker, Tax planner) work together. Each link is a switch; the presets set all of them at once.
export const LINK_KEYS = ['balance', 'taxCard', 'taxFluct', 'incBudget', 'incFluct', 'budFluct', 'incTracker', 'budTracker', 'trFluct'];
export const LINK_PRESETS = {
  separate: { balance: false, taxCard: false, taxFluct: false, incBudget: false, incFluct: false, budFluct: false, incTracker: false, budTracker: false, trFluct: false },
  balanced: { balance: true, taxCard: true, taxFluct: true, incBudget: true, incFluct: true, budFluct: false, incTracker: true, budTracker: true, trFluct: true },
  connected: { balance: true, taxCard: true, taxFluct: true, incBudget: true, incFluct: true, budFluct: true, incTracker: true, budTracker: true, trFluct: true },
};
export const defaultLink = () => ({ ...LINK_PRESETS.balanced, workCount: 'gross' });
export function cleanLink(l) {
  const o = defaultLink(); if (!l || typeof l !== 'object') return o;
  for (const k of LINK_KEYS) if (typeof l[k] === 'boolean') o[k] = l[k];
  o.workCount = l.workCount === 'net' ? 'net' : 'gross';
  return o;
}
/** Which preset the switches match ('custom' when none). */
export const linkPreset = (l) => Object.keys(LINK_PRESETS).find((n) => LINK_KEYS.every((k) => LINK_PRESETS[n][k] === l[k])) ?? 'custom';
export const MAX_FLOWS = 300, MAX_LIST = 200, MAX_DEBTS = 60, MAX_STOCK = 400, MAX_CENTS = 100_000_000_000;   // 1 000 000 000.00
import { cleanTax, cleanLineTax } from './taxdata.js';
const DAY = 86400000;
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const str = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const err = (c) => { throw new Error(c); };

// ---------------------------------------------------------------- amounts and dates
/** "1 100", "1,100.50", "1100,5" or a number -> whole cents. Throws Error('bad_amount'). */
export function toCents(v) {
  if (typeof v === 'number') { if (!Number.isFinite(v)) err('bad_amount'); return Math.round(v * 100); }
  let s = String(v ?? '').trim().replace(/[\s\u00a0']/g, '');
  if (!s) err('bad_amount');
  const lastDot = s.lastIndexOf('.'), lastCom = s.lastIndexOf(',');
  if (lastDot >= 0 && lastCom >= 0) s = lastDot > lastCom ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');   // the last sign is the decimal one
  else if (lastCom >= 0) s = /,\d{1,2}$/.test(s) && s.indexOf(',') === lastCom ? s.replace(',', '.') : s.replace(/,/g, '');   // 1100,5 is a decimal; 1,100 is a thousand
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) err('bad_amount');
  return Math.round(parseFloat(s) * 100);
}
const cents = (v, { positive = true, zero = false } = {}) => {
  const c = typeof v === 'number' && Number.isInteger(v) ? v : toCents(v);
  if (Math.abs(c) > MAX_CENTS) err('bad_amount');
  if (positive && (zero ? c < 0 : c <= 0)) err('bad_amount');
  return c;
};
export const dnum = (s) => { const [y, m, d] = String(s).split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
export const dstr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();   // days in month m (1-12)
export function cleanDay(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d ?? '')); if (!m) return null;
  const y = +m[1], mo = +m[2], da = +m[3];
  return y >= 1900 && y <= 2200 && mo >= 1 && mo <= 12 && da >= 1 && da <= dim(y, mo) ? String(d) : null;
}
export const cleanMonth = (s) => { const m = /^(\d{4})-(\d{2})$/.exec(String(s ?? '')); return m && +m[1] >= 1900 && +m[1] <= 2200 && +m[2] >= 1 && +m[2] <= 12 ? String(s) : null; };
const monthIdx = (ym) => +ym.slice(0, 4) * 12 + (+ym.slice(5, 7) - 1);
const cur = (c, def) => { const x = String(c ?? '').trim().toUpperCase(); if (!x) return def; if (!/^[A-Z]{3,6}$/.test(x)) err('bad_currency'); return x; };
const intIn = (v, lo, hi, code) => { const n = Math.round(+v); if (!(n >= lo && n <= hi)) err(code); return n; };

// ---------------------------------------------------------------- the shape of the data
export function emptyMoney(mode = 'fluctuation', currency = 'EUR') {
  return {
    v: 1, mode, currency,
    fl: { balance: null, cushion: 0, horizon: 60, items: [], done: {} },
    bu: { monthly: [], annual: [], five: [], debts: [], stock: { start: null, puts: [], spends: [] } },
    rates: {},            // 1 unit of a currency = rate units of the main currency, typed by you: { USD: { rate: 0.92, date: '2027-01-01' } }
    tr: emptyTracker(),   // the income and expenses tracker (what really happened)
    inc: [],              // income streams: where money comes from (work, family, government assistance, other). See cleanStream
    link: defaultLink(),  // how the parts work together (Connections)
    sync: { done: {} },   // periods of income streams and Budget lines that were already added to the Tracker (or refused), by 'id@day'
    tax: null,            // the Tax planner for Lithuania (0.14.0): null = never asked. See taxlt.js
  };
}
/** The tracker: lines of what really came in and went out, personal and work, with your own categories. */
export function emptyTracker() { return { cats: { personal: { in: [], out: [] }, work: { in: [], out: [] } }, lines: [], biz: { country: '', kind: '', name: '' } }; }
const toRate = (v) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').trim().replace(/\s/g, '').replace(',', '.')); if (!(n > 0) || n > 1e7 || !Number.isFinite(n)) err('bad_rate'); return Math.round(n * 1e8) / 1e8; };
const optCur = (c) => { const x = String(c ?? '').trim(); return x ? cur(x, '') : ''; };

// ---------------------------------------------------------------- the timeline
// A change to an income stream or to a monthly Budget line counts from the day it is made (or from a day you choose), never backwards: the past keeps the amounts it had.
// `vers` lists the versions, oldest first ({ from, ...the fields that can change }); the top-level fields of the item are always those of the newest version.
const SV_KEYS = ['amount', 'pct', 'repeat', 'day', 'dayTo', 'weekday', 'date'];   // what can change in an income stream
const BV_KEYS = ['amount', 'dir', 'day', 'dayTo'];                                 // what can change in a monthly Budget line
const pick = (o, keys) => { const v = {}; for (const k of keys) if (o[k] !== undefined && o[k] !== null) v[k] = o[k]; return v; };
const sameV = (a, b, keys) => keys.every((k) => (a[k] ?? null) === (b[k] ?? null));
const MIN_DAY = '1900-01-01';
function timeline(next, old, keys, ctx, since) {
  if (!old) { next.since = since ?? ctx.today; next.vers = [{ from: next.since, ...pick(next, keys) }]; return next; }
  if (old.since) next.since = old.since; else delete next.since;
  const vers = (old.vers?.length ? old.vers : [{ from: MIN_DAY, ...pick(old, keys) }]).map((v) => ({ ...v })), last = vers[vers.length - 1];
  if (!sameV(last, next, keys)) {
    const eff = cleanDay(ctx.from) ?? ctx.today;   // a change counts from this day, never before it
    if (eff <= last.from) vers[vers.length - 1] = { from: last.from, ...pick(next, keys) }; else vers.push({ from: eff, ...pick(next, keys) });   // a day at or before the start of the newest version corrects that version
  }
  if (since && since !== old.since) { next.since = since; if (vers.length === 1 || since <= vers[1].from) vers[0].from = since; }
  next.vers = vers.slice(-40);
  return next;
}
/** The fields an item had on a day. Items without a timeline are the same on every day. */
export function versionAt(item, date, keys) {
  if (!item.vers?.length) return item;
  let v = item.vers[0]; for (const x of item.vers) if (x.from <= date) v = x;
  const { from, ...rest } = v;
  return { ...item, ...Object.fromEntries(keys.map((k) => [k, undefined])), ...rest };
}
/** One item per version, each with the days it holds (`start`, `end`), so that the days ahead and the days behind use the amount of their own day. */
function segments(item, keys) {
  const vers = item.vers?.length ? item.vers : [{ from: item.since ?? MIN_DAY, ...pick(item, keys) }];
  return vers.map((v, i) => { const { from, ...rest } = v; return { ...item, ...Object.fromEntries(keys.map((k) => [k, undefined])), ...rest, start: i === 0 ? item.since : v.from, end: i < vers.length - 1 ? dstr(dnum(vers[i + 1].from) - 1) : undefined }; });
}
/** Keep the dated history of an item that is loaded from a file or a backup. The newest version is always what the item itself says. */
function keepTime(x, o, keys, check) {
  const since = cleanDay(x.since); if (since) o.since = since; else delete o.since;
  const v = cleanVers(x.vers, keys, check);
  if (v.length) { v[v.length - 1] = { from: v[v.length - 1].from, ...pick(o, keys) }; o.vers = v; } else if (since) o.vers = [{ from: since, ...pick(o, keys) }]; else delete o.vers;
  return o;
}
/** The Budget as it is on a day: each line with the amount it has that day; lines that have not started yet are left out. */
export function budgetAt(bu, day) {
  const at = (l, keys) => l.filter((x) => !(x.since && x.since > day)).map((x) => versionAt(x, day, keys));
  return { ...bu, monthly: at(bu.monthly, BV_KEYS), annual: at(bu.annual, ['amount']), five: at(bu.five, ['amount']) };
}
function cleanVers(list, keys, check) {
  const out = []; let prev = '';
  for (const v of Array.isArray(list) ? list : []) {
    const from = cleanDay(v?.from); if (!from || from < prev) continue;
    try { const o = { from, ...pick(check(v), keys) }; out.push(o); prev = from; } catch { /* skip a version that is not valid */ }
  }
  return out.slice(-40);
}
/** One money-in or money-out item of the cashflow. */
export function cleanFlow(r, old = null) {
  r = r ?? {};
  const label = str(r.label, 80); if (!label) err('empty');
  const dir = r.dir === 'in' ? 'in' : r.dir === 'out' ? 'out' : err('bad_item');
  const repeat = REPEATS.includes(r.repeat) ? r.repeat : err('bad_item');
  const o = { id: old?.id ?? uid(), label, dir, amount: cents(r.amount), repeat, note: str(r.note, 200) };
  if (repeat === 'once') { o.date = cleanDay(r.date) ?? err('bad_date'); }
  if (repeat === 'monthly') {
    o.day = intIn(r.day, 1, 31, 'bad_day');
    if (r.dayTo != null && r.dayTo !== '') { o.dayTo = intIn(r.dayTo, 1, 31, 'bad_day'); if (o.dayTo < o.day) err('bad_day'); if (o.dayTo === o.day) delete o.dayTo; }
  }
  if (repeat === 'weekly') o.weekday = intIn(r.weekday, 0, 6, 'bad_day');
  const c = optCur(r.currency); if (c) o.currency = c;   // an income or payment in another currency: the rates you typed turn it into your main currency
  return o;
}
/** One income stream: a source of money (work, family, government assistance, other) that can appear as a row of the Budget and as money in of the Fluctuation.
 *  A work stream can follow the Tracker (src 'tracker': the average of your last full months of work income), the others are typed. `pct` is the share you count on (for an uncertain income). */
export function cleanStream(r, old = null) {
  r = r ?? {};
  const kind = STREAM_KINDS.includes(r.kind) ? r.kind : err('bad_item');
  const src = kind === 'work' && r.src === 'tracker' ? 'tracker' : 'typed';
  if (!['once', 'monthly', 'weekly'].includes(r.repeat)) err('bad_item');
  const f = cleanFlow({ ...r, dir: 'in', amount: src === 'tracker' ? '1' : r.amount }, old);
  const pct = r.pct == null || r.pct === '' ? 100 : intIn(r.pct, 10, 100, 'bad_item');
  return { ...f, dir: 'in', kind, src, amount: src === 'tracker' ? 0 : f.amount, pct, toBudget: r.toBudget !== false, toFluct: r.toFluct !== false, toTracker: src === 'typed' && r.toTracker !== false };   // toTracker: each arrival is written into the Tracker by itself
}
/** A line of the budget: monthly (in or out), yearly, five-yearly or a debt. */
export function cleanBudgetItem(list, r, def, old = null) {
  r = r ?? {};
  if (!LISTS.includes(list)) err('bad_list');
  if (list === 'debts') {
    const who = str(r.who, 80); if (!who) err('empty');
    return { id: old?.id ?? uid(), who, amount: cents(r.amount), currency: cur(r.currency, def), priority: r.priority == null || r.priority === '' ? 50 : intIn(r.priority, 1, 99, 'bad_priority'), note: str(r.note, 200) };
  }
  const label = str(r.label, 80); if (!label) err('empty');
  const o = { id: old?.id ?? uid(), label, amount: cents(r.amount), note: str(r.note, 200) };
  if (list === 'monthly') {
    o.dir = r.dir === 'in' ? 'in' : r.dir === 'out' ? 'out' : err('bad_item');
    if (r.day != null && r.day !== '') { o.day = intIn(r.day, 1, 31, 'bad_day'); if (r.dayTo != null && r.dayTo !== '') { const t = intIn(r.dayTo, 1, 31, 'bad_day'); if (t < o.day) err('bad_day'); if (t > o.day) o.dayTo = t; } }
    o.toFluct = r.toFluct === true && !!o.day;        // shown in the Fluctuation on its day (it follows this line: changed with it, gone with it)
    o.toTracker = r.toTracker !== false;              // each month you are asked whether to write it into the Tracker
  }
  if (list === 'annual') o.month = r.month == null || r.month === '' ? null : intIn(r.month, 1, 12, 'bad_month');
  if (list === 'five') { o.when = r.when == null || r.when === '' ? null : cleanMonth(r.when) ?? err('bad_date'); }
  const c = optCur(r.currency); if (c) o.currency = c;
  return o;
}

/** Make sure a money object is complete and clean (an imported backup, a phone file). Returns a new object, or null when there is none. Never throws away valid numbers. */
export function cleanMoney(m) {
  if (m == null) return null;
  if (typeof m !== 'object') err('bad_money');
  const out = emptyMoney(MODES.includes(m.mode) ? m.mode : 'fluctuation', (() => { try { return cur(m.currency, 'EUR'); } catch { return 'EUR'; } })());
  const list = (a, max, fn) => { const r = []; for (const x of Array.isArray(a) ? a : []) { try { r.push(fn(x)); } catch { /* skip a line that is not valid */ } if (r.length >= max) break; } return r; };
  const keep = (x) => ({ id: str(x.id, 20) || uid() });
  const f = m.fl ?? {}, b = m.bu ?? {}, doneIn = { ...(f.done ?? {}) };
  out.fl.items = list(f.items, MAX_FLOWS, (x) => ({ ...cleanFlow(x), ...keep(x) }));
  out.inc = list(m.inc, MAX_STREAMS, (x) => keepTime(x, { ...cleanStream(x), ...keep(x) }, SV_KEYS, (y) => cleanStream({ ...x, ...y })));
  out.link = cleanLink(m.link);
  out.fl.balance = f.balance && cleanDay(f.balance.date) && Number.isInteger(f.balance.amount) && Math.abs(f.balance.amount) <= MAX_CENTS ? { amount: f.balance.amount, date: f.balance.date } : null;
  out.fl.cushion = Number.isInteger(f.cushion) && f.cushion >= 0 && f.cushion <= MAX_CENTS ? f.cushion : 0;
  out.fl.horizon = HORIZONS.includes(f.horizon) ? f.horizon : 60;
  for (const l of LISTS) out.bu[l] = list(b[l], l === 'debts' ? MAX_DEBTS : MAX_LIST, (x) => {
    const o = { ...cleanBudgetItem(l, x, out.currency), ...keep(x) };
    const keys = l === 'monthly' ? BV_KEYS : ['amount'];
    return l === 'debts' ? o : keepTime(x, o, keys, (y) => cleanBudgetItem(l, { ...x, ...y }, out.currency));
  });
  {   // the Fluctuation used to get copies of Budget lines. A copy that is identical to a Budget line now follows that line instead (so that deleting the line removes it from the days ahead)
    const mig = [];
    out.fl.items = out.fl.items.filter((it) => {
      const bl = it.repeat === 'monthly' && out.bu.monthly.find((b) => b.day && !b.toFluct && b.label === it.label && b.dir === it.dir && b.day === it.day && (b.dayTo ?? 0) === (it.dayTo ?? 0) && b.amount === it.amount && (b.currency ?? '') === (it.currency ?? ''));
      if (!bl) return true;
      bl.toFluct = true; mig.push([it.id, bl.id]); return false;
    });
    if (mig.length) for (const [from, to] of mig) for (const k of Object.keys(doneIn)) if (k.startsWith(from + '@')) doneIn[to + k.slice(from.length)] = doneIn[k];
  }
  {   // which periods were already written into the Tracker or refused (so that a line you deleted there is not written again)
    const ids = new Set(['psdrow', ...out.inc.map((i) => i.id), ...out.bu.monthly.map((i) => i.id)]); out.sync = { done: {} };
    const sd = cleanDay(m.sync?.start); if (sd) out.sync.start = sd;
    for (const [k, v] of Object.entries(m.sync?.done ?? {}).slice(0, MAX_SYNC)) if (/^[\w-]{1,20}@\d{4}-\d{2}-\d{2}$/.test(k) && (v === true || v === 'skip') && ids.has(k.split('@')[0])) out.sync.done[k] = v;
  }
  const ok = new Set([...out.fl.items, ...out.inc, ...out.bu.monthly].map((i) => i.id));   // a tick can belong to an item, an income stream or a Budget line that feeds the Fluctuation
  for (const k of Object.keys(doneIn)) if (doneIn[k] === true && /^[\w-]{1,20}@\d{4}-\d{2}-\d{2}$/.test(k) && ok.has(k.split('@')[0])) out.fl.done[k] = true;
  out.rates = {};
  for (const [k, v] of Object.entries(m.rates ?? {}).slice(0, MAX_RATES)) { try { const c = cur(k, ''); if (c && c !== out.currency) out.rates[c] = { rate: toRate(v?.rate), date: cleanDay(v?.date) }; } catch { /* skip a rate that is not valid */ } }
  out.tr = cleanTracker(m.tr);
  out.tax = cleanTax(m.tax);
  // Before the Connections existed the Tax planner had its own "money I have now": it becomes the shared balance once, when it is newer
  if (!m.link && out.tax?.hold && (!out.fl.balance || out.tax.hold.date > out.fl.balance.date)) out.fl.balance = { amount: out.tax.hold.amount, date: out.tax.hold.date };
  const s = b.stock ?? {};
  out.bu.stock.start = cleanMonth(s.start);
  out.bu.stock.puts = list(s.puts, MAX_STOCK, (x) => ({ id: str(x.id, 20) || uid(), month: cleanMonth(x.month) ?? err('bad_date'), amount: cents(x.amount, { zero: true }) }));
  out.bu.stock.spends = list(s.spends, MAX_STOCK, (x) => ({ id: str(x.id, 20) || uid(), month: cleanMonth(x.month) ?? err('bad_date'), amount: cents(x.amount), label: str(x.label, 80) }));
  return out;
}

// ---------------------------------------------------------------- changing it
const find = (arr, id) => arr.find((x) => x.id === id);
const dropTicks = (m, id) => { for (const k of Object.keys(m.fl.done)) if (k.startsWith(id + '@')) delete m.fl.done[k]; };
function addSynced(m, it, amount, scope, desc) {
  if (m.tr.lines.length >= MAX_TR) err('money_full');
  const l = cleanLine({ date: it.date, dir: it.dir, scope, amount, cat: '', desc: it.src === 'tax' ? (str(desc, 200) || it.label) : it.label, currency: it.currency, tax: it.tax });
  l.sync = it.key; m.tr.lines.push(l); m.sync.done[it.key] = true;
  if (it.src !== 'tax' && (find(m.inc, it.id) || find(m.bu.monthly, it.id))) m.fl.done[it.key] = true;   // it happened: the Fluctuation counts it too and does not ask again
  const ks = Object.keys(m.sync.done); if (ks.length > MAX_SYNC) for (const k of ks.sort((a, b) => a.split('@')[1].localeCompare(b.split('@')[1])).slice(0, ks.length - MAX_SYNC)) delete m.sync.done[k];
}
/** One change. `today` is the local day 'YYYY-MM-DD'. Returns the new money object (the old one is not touched). */
export function moneyOp(m0, op, today) {
  op = op ?? {};
  if (op.kind === 'start') { if (m0) err('already_started'); return emptyMoney(MODES.includes(op.mode) ? op.mode : 'fluctuation', cur(op.currency, 'EUR')); }
  if (op.kind === 'import') return moneyImportPlan(m0, parseMoneyImport(op.text, m0?.currency ?? 'EUR', op.opts)).money;   // lines from a file you chose (see parseImport)
  if (!m0) err('money_off');
  if (op.kind === 'off') return null;   // remove everything in Money (the screen asks first)
  const m = structuredClone(m0); m.tr ??= emptyTracker(); m.rates ??= {}; m.inc ??= []; m.link = cleanLink(m.link); m.sync ??= { done: {} }; m.sync.done ??= {};
  const { fl, bu } = m, tctx = { today, from: op.from };   // tctx: a change counts from `from` (a day you chose) or from today, never before
  const sinceOf = (r) => r?.since === undefined || r.since === '' ? undefined : cleanDay(r.since) ?? err('bad_date');
  switch (op.kind) {
    case 'mode': if (!MODES.includes(op.mode)) err('bad_mode'); m.mode = op.mode; return m;   // switching keeps everything in both modes
    case 'currency': { const c = cur(op.currency, m.currency); if (m.tax?.enabled && c !== 'EUR') err('tax_eur'); m.currency = c; delete m.rates[m.currency]; return m; }
    case 'rate': {   // 1 <currency> = <rate> of your main currency. You type it; the app never looks it up.
      const c = optCur(op.currency); if (!c || c === m.currency) err('bad_currency');
      if (!m.rates[c] && Object.keys(m.rates).length >= MAX_RATES) err('money_full');
      m.rates[c] = { rate: toRate(op.rate), date: op.date ? cleanDay(op.date) ?? err('bad_date') : today }; return m;
    }
    case 'rateDelete': delete m.rates[String(op.currency ?? '').toUpperCase()]; return m;
    case 'balance': {
      const date = op.date ? cleanDay(op.date) ?? err('bad_date') : today;
      fl.balance = { amount: cents(op.amount, { positive: false }), date };
      const floor = dnum(date) - 400; for (const k of Object.keys(fl.done)) if (dnum(k.split('@')[1]) < floor) delete fl.done[k];   // old ticks are no longer needed
      return m;
    }
    case 'incAdd': { if (m.inc.length >= MAX_STREAMS) err('money_full'); m.inc.push(timeline(cleanStream(op.item), null, SV_KEYS, tctx, sinceOf(op.item))); return m; }
    case 'incUpdate': { const i = m.inc.findIndex((x) => x.id === op.id); if (i < 0) err('not_found'); m.inc[i] = timeline(cleanStream(op.item, m.inc[i]), m.inc[i], SV_KEYS, tctx, sinceOf(op.item)); return m; }
    case 'incDelete': { m.inc = m.inc.filter((x) => x.id !== op.id); dropTicks(m, op.id); return m; }   // what was already written into the Tracker stays there: it happened
    case 'link': {   // a preset, or single switches, or how work income is counted
      if (op.preset != null) { if (!LINK_PRESETS[op.preset]) err('bad_item'); Object.assign(m.link, LINK_PRESETS[op.preset]); }
      for (const [k, v] of Object.entries(op.set ?? {})) if (LINK_KEYS.includes(k) && typeof v === 'boolean') m.link[k] = v;
      if (op.workCount != null) m.link.workCount = op.workCount === 'net' ? 'net' : 'gross';
      return m;
    }
    case 'cushion': fl.cushion = cents(op.amount || 0, { zero: true }); return m;
    case 'horizon': if (!HORIZONS.includes(+op.days)) err('bad_horizon'); fl.horizon = +op.days; return m;
    case 'flowAdd': { if (fl.items.length >= MAX_FLOWS) err('money_full'); fl.items.push(cleanFlow(op.item)); return m; }
    case 'flowUpdate': { const i = fl.items.findIndex((x) => x.id === op.id); if (i < 0) err('not_found'); fl.items[i] = cleanFlow(op.item, fl.items[i]); return m; }
    case 'flowDelete': { fl.items = fl.items.filter((x) => x.id !== op.id); dropTicks(m, op.id); return m; }
    case 'flowDone': {
      const [id, date] = String(op.key ?? '').split('@'); if (!(find(fl.items, id) || find(m.inc, id) || find(bu.monthly, id)) || !cleanDay(date)) err('not_found');   // an item, an income stream or a Budget line that feeds the Fluctuation
      if (op.value) fl.done[op.key] = true; else delete fl.done[op.key];
      return m;
    }
    case 'budAdd': { const list = LISTS.includes(op.list) ? op.list : err('bad_list'), l = bu[list]; if (l.length >= (list === 'debts' ? MAX_DEBTS : MAX_LIST)) err('money_full'); const o = cleanBudgetItem(list, op.item, m.currency); l.push(list === 'debts' ? o : timeline(o, null, list === 'monthly' ? BV_KEYS : ['amount'], tctx, sinceOf(op.item))); return m; }
    case 'budUpdate': { const list = LISTS.includes(op.list) ? op.list : err('bad_list'), l = bu[list], i = l.findIndex((x) => x.id === op.id); if (i < 0) err('not_found'); const o = cleanBudgetItem(list, op.item, m.currency, l[i]); l[i] = list === 'debts' ? o : timeline(o, l[i], list === 'monthly' ? BV_KEYS : ['amount'], tctx, sinceOf(op.item)); return m; }
    case 'budDelete': { if (!LISTS.includes(op.list)) err('bad_list'); bu[op.list] = bu[op.list].filter((x) => x.id !== op.id); if (op.list === 'monthly') dropTicks(m, op.id); return m; }   // its days leave the Fluctuation with it; what was written into the Tracker stays
    case 'stockStart': bu.stock.start = cleanMonth(op.month) ?? err('bad_date'); return m;
    case 'stockPut': {   // what you set aside in a month (one entry per month; 0 removes it)
      const month = cleanMonth(op.month) ?? err('bad_date'), amount = cents(op.amount, { zero: true });
      bu.stock.puts = bu.stock.puts.filter((x) => x.month !== month);
      if (amount > 0) { if (bu.stock.puts.length >= MAX_STOCK) err('money_full'); bu.stock.puts.push({ id: uid(), month, amount }); bu.stock.puts.sort((a, b) => a.month.localeCompare(b.month)); }
      if (!bu.stock.start) bu.stock.start = month;
      return m;
    }
    case 'stockSpend': { if (bu.stock.spends.length >= MAX_STOCK) err('money_full'); bu.stock.spends.push({ id: uid(), month: cleanMonth(op.month) ?? err('bad_date'), amount: cents(op.amount), label: str(op.label, 80) }); return m; }
    case 'stockDelete': { if (op.list === 'spends') bu.stock.spends = bu.stock.spends.filter((x) => x.id !== op.id); else bu.stock.puts = bu.stock.puts.filter((x) => x.id !== op.id); return m; }
    case 'copyBudget': { for (const it of bu.monthly) if (it.day) it.toFluct = true; return m; }   // the monthly items that have a day are shown in the Fluctuation (they stay the Budget's: change or delete them there)
    case 'verDelete': case 'verUpdate': {   // the dated history of an income stream or a Budget line: remove or correct an entry made by mistake
      const list = op.list === 'inc' ? null : LISTS.includes(op.list) && op.list !== 'debts' ? op.list : err('bad_list');
      const it = list ? find(bu[list], op.id) : find(m.inc, op.id); if (!it) err('not_found');
      const keys = !list ? SV_KEYS : list === 'monthly' ? BV_KEYS : ['amount'], vs = it.vers?.length ? it.vers.map((v) => ({ ...v })) : null;
      const i = vs ? vs.findIndex((v) => v.from === op.at) : -1; if (i < 0) err('not_found');
      if (op.kind === 'verDelete') { if (vs.length < 2) err('last_version'); vs.splice(i, 1); if (i === 0) vs[0].from = it.since ?? vs[0].from; }
      else {
        const base = { ...it, ...Object.fromEntries(keys.map((k) => [k, undefined])), ...vs[i], ...(op.patch ?? {}) }, full = list ? cleanBudgetItem(list, base, m.currency, it) : cleanStream(base, it), to = op.to ? cleanDay(op.to) ?? err('bad_date') : vs[i].from;
        if ((i > 0 && to <= vs[i - 1].from) || (i < vs.length - 1 && to >= vs[i + 1].from)) err('bad_date');
        vs[i] = { from: to, ...pick(full, keys) }; if (i === 0) it.since = to;
      }
      const top = vs[vs.length - 1]; for (const k of keys) delete it[k]; Object.assign(it, pick(top, keys)); it.vers = vs;
      return m;
    }
    case 'budFluct': { const it = find(bu.monthly, op.id); if (!it) err('not_found'); it.toFluct = !!op.value && !!it.day; if (!it.toFluct) dropTicks(m, it.id); return m; }
    // ----- the tracker
    case 'trAdd': { if (m.tr.lines.length >= MAX_TR) err('money_full'); const l = cleanLine({ ...op.line, plan: cleanDay(op.line?.date) > today, sync: '' }); m.tr.lines.push(l); noteCat(m, l); return m; }   // a line dated after today is a plan: the Fluctuation shows it
    case 'trUpdate': { const i = m.tr.lines.findIndex((x) => x.id === op.id); if (i < 0) err('not_found'); const old = m.tr.lines[i], l = cleanLine({ ...op.line, plan: cleanDay(op.line?.date) > today || old.plan === true, sync: old.sync }, old); m.tr.lines[i] = l; noteCat(m, l); return m; }
    // ----- what the income streams and the Budget write into the Tracker (streams by themselves, Budget lines after you answer)
    case 'syncAuto': { m.sync.start ??= today; for (const a of syncPlan(m, today, { psd: op.psd }).auto) addSynced(m, a, a.amount, a.scope); return m; }
    case 'syncAnswer': {
      m.sync.start ??= today;
      const p = syncPlan(m, today, { psd: op.psd }), it = [...p.ask, ...p.auto].find((x) => x.key === op.key); if (!it) err('not_found');
      if (op.answer === 'skip') { m.sync.done[it.key] = 'skip'; return m; }
      addSynced(m, it, op.amount === undefined || op.amount === '' ? it.amount : cents(op.amount), SCOPES.includes(op.scope) ? op.scope : it.scope, op.desc); return m;
    }
    case 'syncAll': { m.sync.start ??= today; for (const it of syncPlan(m, today, { psd: op.psd }).ask) { if (op.answer === 'skip') m.sync.done[it.key] = 'skip'; else addSynced(m, it, it.amount, it.scope, op.descs?.[it.id]); } return m; }
    case 'trDelete': m.tr.lines = m.tr.lines.filter((x) => x.id !== op.id); return m;
    case 'trClear': m.tr.lines = []; return m;
    case 'catAdd': { const l = catList(m, op.scope, op.dir), n = str(op.name, 60); if (!n) err('empty'); if (!l.some((x) => x.toLowerCase() === n.toLowerCase())) { if (l.length >= MAX_CATS) err('money_full'); l.push(n); } return m; }
    case 'catRename': {
      const l = catList(m, op.scope, op.dir), from = str(op.from, 60), to = str(op.to, 60), i = l.indexOf(from); if (!to) err('empty'); if (i < 0) err('not_found');
      if (l.some((x, k) => k !== i && x.toLowerCase() === to.toLowerCase())) err('already_there');
      l[i] = to; for (const x of m.tr.lines) if (x.cat === from && x.scope === op.scope && x.dir === op.dir) x.cat = to; return m;
    }
    case 'catDelete': { const l = catList(m, op.scope, op.dir), n = str(op.name, 60); const i = l.indexOf(n); if (i >= 0) l.splice(i, 1); return m; }   // lines keep their category text
    case 'catsStarter': {   // suggested categories, written in the language of the window by the window
      for (const sc of SCOPES) for (const d of ['in', 'out']) for (const n of (op.lists?.[sc]?.[d] ?? []).slice(0, MAX_CATS)) { const l = catList(m, sc, d), t = str(n, 60); if (t && l.length < MAX_CATS && !l.some((x) => x.toLowerCase() === t.toLowerCase())) l.push(t); }
      return m;
    }
    case 'biz': m.tr.biz = { country: /^[A-Z]{2}$/.test(String(op.country ?? '')) ? op.country : '', kind: str(op.bkind, 40), name: str(op.name, 120) }; return m;
    default: err('unknown_action');
  }
}
function catList(m, scope, dir) { if (!SCOPES.includes(scope) || !['in', 'out'].includes(dir)) err('bad_item'); return m.tr.cats[scope][dir]; }
function noteCat(m, l) { if (!l.cat) return; const c = m.tr.cats[l.scope][l.dir]; if (c.length < MAX_CATS && !c.some((x) => x.toLowerCase() === l.cat.toLowerCase())) c.push(l.cat); }

// ---------------------------------------------------------------- the tracker: lines of what really happened
/** One line: a day, money in or out, an amount (always above zero), a category you chose, personal or work, and a few words. */
export function cleanLine(r, old = null) {
  r = r ?? {};
  const o = { id: old?.id ?? uid(), date: cleanDay(r.date) ?? err('bad_date'), dir: r.dir === 'in' ? 'in' : r.dir === 'out' ? 'out' : err('bad_item'),
    scope: SCOPES.includes(r.scope) ? r.scope : 'personal', amount: cents(r.amount), cat: str(r.cat, 60), desc: str(r.desc, 200) };
  const c = optCur(r.currency); if (c) o.currency = c;
  if (r.plan === true) o.plan = true;         // written before its day: the Fluctuation shows it as a plan
  if (r.sync) o.sync = str(r.sync, 40);        // written by an income stream or a Budget line (which period)
  const t = cleanLineTax(r.tax, o.dir); if (t) o.tax = t;   // what the money was for and how VAT treats it (Tax planner; lines without it are valid)
  return o;
}
function cleanTracker(t) {
  const out = emptyTracker(); t = t ?? {};
  for (const sc of SCOPES) for (const d of ['in', 'out']) { const seen = new Set(); for (const n of Array.isArray(t.cats?.[sc]?.[d]) ? t.cats[sc][d] : []) { const x = str(n, 60); if (x && !seen.has(x.toLowerCase()) && out.cats[sc][d].length < MAX_CATS) { seen.add(x.toLowerCase()); out.cats[sc][d].push(x); } } }
  for (const x of Array.isArray(t.lines) ? t.lines : []) { try { out.lines.push({ ...cleanLine(x), id: str(x.id, 20) || uid() }); } catch { /* skip a line that is not valid */ } if (out.lines.length >= MAX_TR) break; }
  out.biz = { country: /^[A-Z]{2}$/.test(String(t.biz?.country ?? '')) ? t.biz.country : '', kind: str(t.biz?.kind, 40), name: str(t.biz?.name, 120) };
  return out;
}

// ---------------------------------------------------------------- other currencies
/** `amount` in `currency` turned into the main currency with the rate you typed. null when there is no rate for it. */
export const conv = (m, amount, currency) => { if (!currency || currency === m.currency) return amount; const r = m.rates?.[currency]; return r ? Math.round(amount * r.rate) : null; };
/** A copy of Money where every income or payment in another currency is turned into the main currency. Lines without a rate are left out and named in `missing`. Debts stay as they are. */
export function flat(m) {
  const missing = new Set();
  const one = (x) => { const a = conv(m, x.amount, x.currency); if (a === null) { missing.add(x.currency); return null; } if (a === x.amount) return x; const vers = x.vers?.map((v) => v.amount === undefined ? v : { ...v, amount: conv(m, v.amount, x.currency) ?? v.amount }); return { ...x, amount: a, ...(vers ? { vers } : {}), orig: { amount: x.amount, currency: x.currency } }; };
  const many = (l) => l.map(one).filter(Boolean);
  return { m: { ...m, fl: { ...m.fl, items: many(m.fl.items) }, bu: { ...m.bu, monthly: many(m.bu.monthly), annual: many(m.bu.annual), five: many(m.bu.five) } }, missing: [...missing] };
}

// ---------------------------------------------------------------- import from a file, export of the tracker
// A small JSON file: { "format": "asp-money-import", "version": 1, "currency": "EUR", "mode": "budget",
//   "monthly": [{label, dir, amount, day, dayTo, currency, note}], "annual": [{label, amount, month, currency, note}], "five": [{label, amount, when, currency, note}],
//   "debts": [{who, amount, currency, priority, note}], "flows": [{label, dir, amount, repeat, day, dayTo, weekday, date, currency, note}],
//   "transactions": [{date, type or dir, amount, currency, category, scope, description}], "categories": {personal:{in:[],out:[]}, work:{in:[],out:[]}},
//   "rates": {"USD": 0.92}, "business": {country, kind, name}, "copyMonthlyToFluctuation": true }.
// Amounts are plain numbers. Every line goes through the same checks as a line typed by hand. A CSV file (date, type, category, amount, description, and optionally currency and scope) imports into the tracker.
export const IMPORT_FORMAT = 'asp-money-import';
const IMPORT_MAX_TEXT = 5_000_000;
const lk = (x) => String(x ?? '').toLowerCase();
const impKey = {
  monthly: (x) => `${x.label}|${x.dir}|${x.amount}`, annual: (x) => `${x.label}|${x.amount}|${x.month}`, five: (x) => `${x.label}|${x.amount}`,
  debts: (x) => `${x.who}|${x.amount}|${x.currency}`, flows: (x) => `${x.label}|${x.dir}|${x.amount}|${x.repeat}|${x.day ?? x.date ?? x.weekday ?? ''}|${x.dayTo ?? ''}`,
  tr: (x) => `${x.date}|${x.dir}|${x.amount}|${x.currency ?? ''}|${x.scope}|${lk(x.cat)}|${lk(x.desc)}`,
};
export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] ?? '', delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; }
    else f += c;
  }
  row.push(f); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
const p2 = (n) => String(n).padStart(2, '0');
export function parseDate(s, order) {
  s = String(s ?? '').trim(); let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s))) return cleanDay(`${m[1]}-${p2(m[2])}-${p2(m[3])}`);
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/.exec(s))) { const y = m[3].length === 2 ? '20' + m[3] : m[3], [d, mo] = order === 'mdy' ? [m[2], m[1]] : [m[1], m[2]]; return cleanDay(`${y}-${p2(mo)}-${p2(d)}`); }
  return null;
}
export const dateOrderOf = (vals) => { let dmy = false, mdy = false; for (const v of vals) { const m = /^(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/.exec(String(v ?? '').trim()); if (m) { if (+m[1] > 12) dmy = true; if (+m[2] > 12) mdy = true; } } return mdy && !dmy ? 'mdy' : 'dmy'; };
const dirOf = (v) => { const x = lk(v).trim(); return /^(in|income|credit|deposit|\+|revenue|received)$/.test(x) ? 'in' : /^(out|expense|expenses|debit|withdrawal|-|cost|paid|spending)$/.test(x) ? 'out' : null; };
const scopeOf = (v) => { const x = lk(v).trim(); return /^(work|business|biz|company|freelance)$/.test(x) ? 'work' : /^(personal|private|home)$/.test(x) ? 'personal' : null; };
/** The lines of a CSV file: the first row names the columns (date, type, category, amount, description; currency and scope are optional). */
function csvLines(text, opts) {
  const rows = parseCsv(text); if (rows.length < 2) err('bad_import');
  const H = { date: /^(date|day|datum)$/i, dir: /^(type|direction|in\/out)$/i, cat: /^(category|cat)$/i, amount: /^(amount|sum|value)$/i, desc: /^(description|desc|details|memo|note|notes|payee)$/i, cur: /^(currency|ccy)$/i, scope: /^(scope|for|personal\/work|account)$/i };
  const head = rows[0].map((x) => String(x).trim()), col = {}; head.forEach((x, i) => { for (const [k, re] of Object.entries(H)) if (col[k] === undefined && re.test(x)) col[k] = i; });
  if (col.date === undefined || col.amount === undefined) err('bad_import');
  const order = opts.dateOrder === 'mdy' || opts.dateOrder === 'dmy' ? opts.dateOrder : dateOrderOf(rows.slice(1).map((r) => r[col.date]));
  const out = []; let skipped = 0;
  for (const r of rows.slice(1, MAX_TR + 1)) {
    let amt = r[col.amount]; try { toCents(amt); } catch { amt = r[col.amount + 1]; }   // some spreadsheets keep the currency sign in the Amount column and the number in the next one
    out.push({ date: parseDate(r[col.date], order), dir: dirOf(r[col.dir]), amount: amt, currency: r[col.cur], cat: r[col.cat], scope: scopeOf(r[col.scope]) ?? opts.scope, desc: r[col.desc] });
  }
  return { raw: out, skipped };
}
function finishLine(x, scopeDefault) {
  let a; try { a = typeof x.amount === 'number' ? Math.round(x.amount * 100) : toCents(x.amount); } catch { err('bad_amount'); }
  const dir = x.dir === 'in' || x.dir === 'out' ? x.dir : a < 0 ? 'out' : 'in';
  if (!a) err('bad_amount');
  return cleanLine({ date: x.date, dir, amount: Math.abs(a), currency: x.currency, cat: x.cat, scope: SCOPES.includes(x.scope) ? x.scope : scopeDefault, desc: x.desc });
}
/** Reads and checks the text of an import file (JSON, or CSV for the tracker). Throws Error('bad_import') when it is neither. Lines that are not valid are counted in `skipped`, not imported.
 *  opts: { scope: 'personal' | 'work' (for CSV lines without a scope column), dateOrder: 'auto' | 'dmy' | 'mdy' } */
export function parseMoneyImport(text, def = 'EUR', opts = {}) {
  if (typeof text !== 'string' || text.length > IMPORT_MAX_TEXT) err('bad_import');
  const scope = SCOPES.includes(opts.scope) ? opts.scope : 'personal';
  const out = { currency: def, mode: 'budget', monthly: [], annual: [], five: [], debts: [], flows: [], tr: [], cats: emptyTracker().cats, rates: {}, biz: null, skipped: 0, copy: false };
  const t = text.replace(/^\uFEFF/, '').trimStart();
  // In a file an amount written as a number is in whole currency units (1100 is one thousand one hundred euros); inside the app amounts are cents.
  const U = (x) => { if (x && typeof x === 'object' && typeof x.amount === 'number') { try { return { ...x, amount: toCents(x.amount) }; } catch { return x; } } return x; };
  let raws;
  if (t.startsWith('{')) {
    let j; try { j = JSON.parse(t); } catch { err('bad_import'); }
    if (!j || typeof j !== 'object' || j.format !== IMPORT_FORMAT || j.version !== 1) err('bad_import');
    out.currency = j.currency ? cur(j.currency, def) : def; out.mode = MODES.includes(j.mode) ? j.mode : 'budget'; out.copy = j.copyMonthlyToFluctuation !== false;
    for (const l of LISTS) for (const x of (Array.isArray(j[l]) ? j[l] : []).slice(0, 400)) { try { out[l].push(cleanBudgetItem(l, U(x), out.currency)); } catch { out.skipped++; } }
    for (const x of (Array.isArray(j.flows) ? j.flows : []).slice(0, 400)) { try { out.flows.push(cleanFlow(U(x))); } catch { out.skipped++; } }
    for (const [k, v] of Object.entries(j.rates ?? {}).slice(0, MAX_RATES)) { try { const c = cur(k, ''); if (c && c !== out.currency) out.rates[c] = toRate(typeof v === 'object' ? v?.rate : v); } catch { out.skipped++; } }
    for (const sc of SCOPES) for (const d of ['in', 'out']) for (const n of (Array.isArray(j.categories?.[sc]?.[d]) ? j.categories[sc][d] : []).slice(0, MAX_CATS)) { const x = str(n, 60); if (x) out.cats[sc][d].push(x); }
    if (j.business && typeof j.business === 'object') out.biz = { country: /^[A-Z]{2}$/.test(String(j.business.country ?? '')) ? j.business.country : '', kind: str(j.business.kind, 40), name: str(j.business.name, 120) };
    const order = opts.dateOrder === 'mdy' || opts.dateOrder === 'dmy' ? opts.dateOrder : 'dmy';
    raws = (Array.isArray(j.transactions) ? j.transactions : []).slice(0, MAX_TR).map((x) => ({ date: parseDate(x?.date, order), dir: dirOf(x?.dir ?? x?.type), amount: x?.amount, currency: x?.currency, cat: x?.category ?? x?.cat, scope: scopeOf(x?.scope), desc: x?.description ?? x?.desc }));
  } else raws = csvLines(t, { scope, dateOrder: opts.dateOrder }).raw;
  for (const x of raws) { try { out.tr.push(finishLine(x, scope)); } catch { out.skipped++; } }
  return out;
}
/** Adds what parseMoneyImport found to Money (starts Money if it is not started). Lines already there are not doubled. Returns { money, counts }. */
export function moneyImportPlan(m0, imp) {
  let m = m0 ? structuredClone(m0) : emptyMoney(imp.mode, imp.currency); m.tr ??= emptyTracker(); m.rates ??= {};
  const hasMoney = imp.monthly.length + imp.annual.length + imp.five.length + imp.debts.length + imp.flows.length + Object.keys(imp.rates).length > 0;
  if (m0 && hasMoney && imp.currency !== m0.currency) err('currency_differs');
  const counts = { monthly: 0, annual: 0, five: 0, debts: 0, flows: 0, tr: 0, cats: 0, rates: 0, same: 0 };
  const put = (list, max, kind, inc = kind) => { const have = new Set(list.map(impKey[kind])); return (x) => {
    if (have.has(impKey[kind](x))) { counts.same++; return; }
    if (list.length >= max) err('money_full'); list.push(x); have.add(impKey[kind](x)); counts[inc]++; }; };
  for (const l of LISTS) imp[l].forEach(put(m.bu[l], l === 'debts' ? MAX_DEBTS : MAX_LIST, l));
  imp.flows.forEach(put(m.fl.items, MAX_FLOWS, 'flows'));
  for (const [c, r] of Object.entries(imp.rates)) if (!m.rates[c] && Object.keys(m.rates).length < MAX_RATES) { m.rates[c] = { rate: r, date: null }; counts.rates++; }
  const cat = (sc, d, n) => { const l = m.tr.cats[sc][d]; if (n && l.length < MAX_CATS && !l.some((x) => lk(x) === lk(n))) { l.push(n); counts.cats++; } };
  for (const sc of SCOPES) for (const d of ['in', 'out']) for (const n of imp.cats[sc][d]) cat(sc, d, n);
  imp.tr.forEach(put(m.tr.lines, MAX_TR, 'tr'));
  for (const x of imp.tr) cat(x.scope, x.dir, x.cat);
  if (imp.biz && !m.tr.biz.kind && !m.tr.biz.name) m.tr.biz = imp.biz;
  if (imp.copy && imp.monthly.length) { const before = m.bu.monthly.filter((x) => x.toFluct).length; m = moneyOp(m, { kind: 'copyBudget' }); counts.flows += m.bu.monthly.filter((x) => x.toFluct).length - before; }
  return { money: m, counts };
}
/** The tracker lines of a period as a CSV file (for a spreadsheet or an accountant) or as an import file (JSON) that this app can read again. */
export function trExport(m, q = {}, format = 'csv') {
  const tr = m.tr ?? emptyTracker(), from = cleanDay(q.from) ?? '0000-01-01', to = cleanDay(q.to) ?? '9999-12-31', scope = SCOPES.includes(q.scope) ? q.scope : null;
  const lines = tr.lines.filter((x) => x.date >= from && x.date <= to && (!scope || x.scope === scope)).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const dec = (c) => (c / 100).toFixed(2);
  if (format === 'json') {
    return JSON.stringify({ format: IMPORT_FORMAT, version: 1, currency: m.currency, categories: tr.cats, business: tr.biz,
      transactions: lines.map((x) => ({ date: x.date, type: x.dir === 'in' ? 'Income' : 'Expense', scope: x.scope, category: x.cat, amount: +dec(x.amount), currency: x.currency ?? m.currency, description: x.desc })) }, null, 1);
  }
  const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\n\r;]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const rows = [['Date', 'Type', 'Scope', 'Category', 'Amount', 'Currency', 'Description'], ...lines.map((x) => [x.date, x.dir === 'in' ? 'Income' : 'Expense', x.scope === 'work' ? 'Work' : 'Personal', x.cat, dec(x.amount), x.currency ?? m.currency, x.desc])];
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- the tracker: totals for a month, a year or any period
/** The totals of what really happened, for the window. q: { kind: 'month' | 'year' | 'range', month: 'YYYY-MM', year: 'YYYY', from, to, scope: 'all' | 'personal' | 'work' }. Amounts are in the main currency. */
export function trReport(m, today, q = {}) {
  const tr = m.tr ?? emptyTracker(), scope = SCOPES.includes(q.scope) ? q.scope : 'all';
  const yr = /^\d{4}$/.test(String(q.year ?? '')) ? String(q.year) : today.slice(0, 4), ym = cleanMonth(q.month) ?? today.slice(0, 7);
  let kind = q.kind, from, to;
  if (kind === 'year') { from = `${yr}-01-01`; to = `${yr}-12-31`; }
  else if (kind === 'range') { from = cleanDay(q.from) ?? `${yr}-01-01`; to = cleanDay(q.to) ?? today; if (to < from) [from, to] = [to, from]; }
  else { kind = 'month'; from = `${ym}-01`; to = `${ym}-31`; }
  const tot = { personal: { in: 0, out: 0 }, work: { in: 0, out: 0 } }, cat = new Map(), grid = new Map(), monthly = Array.from({ length: 12 }, () => ({ in: 0, out: 0 }));
  const lines = []; let skipped = 0, count = 0; const missing = new Set(), years = new Set();
  for (const x of tr.lines) {
    years.add(x.date.slice(0, 4));
    if (x.date < from || x.date > to || (scope !== 'all' && x.scope !== scope)) continue;
    const a = conv(m, x.amount, x.currency); if (a === null) { skipped++; missing.add(x.currency); continue; }
    count++; tot[x.scope][x.dir] += a;
    const k = `${x.dir}|${x.scope}|${x.cat}`, e = cat.get(k) ?? { dir: x.dir, scope: x.scope, cat: x.cat, amount: 0, count: 0 }; e.amount += a; e.count++; cat.set(k, e);
    if (kind === 'year') { const g = grid.get(k) ?? { dir: x.dir, scope: x.scope, cat: x.cat, months: Array(12).fill(0), total: 0 }; g.months[+x.date.slice(5, 7) - 1] += a; g.total += a; grid.set(k, g); monthly[+x.date.slice(5, 7) - 1][x.dir] += a; }
    lines.push({ ...x, main: a });
  }
  lines.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const sum = (sc, d) => sc === 'all' ? tot.personal[d] + tot.work[d] : tot[sc][d];
  const rows = (d) => [...cat.values()].filter((e) => e.dir === d).sort((a, b) => b.amount - a.amount);
  const inn = sum(scope, 'in'), out = sum(scope, 'out');
  // the plan for the period: each Budget line with the amount it had on its day in each month (timeline); a line counts from the day it started
  const fm = flat(m).m, months = kind === 'month' ? [ym] : kind === 'year' ? Array.from({ length: 12 }, (_, i) => `${yr}-${String(i + 1).padStart(2, '0')}`) : [];
  let pe = 0, pi = 0; const planned = {};
  for (const mo of months) for (const x of fm.bu.monthly) {
    const day = `${mo}-${String(Math.min(dim(+mo.slice(0, 4), +mo.slice(5, 7)), x.day ?? 1)).padStart(2, '0')}`; if (x.since && day < x.since) continue;
    const v = versionAt(x, day, BV_KEYS); if (v.dir === 'out') { pe += v.amount; planned[lk(x.label)] = (planned[lk(x.label)] ?? 0) + v.amount; } else pi += v.amount;
  }
  const plan = months.length && pe ? { expenses: pe, income: pi, byCat: planned, actualOut: tot.personal.out, diff: pe - tot.personal.out } : null;
  return { kind, from, to: kind === 'month' ? `${ym}-${new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate()}` : to, month: ym, year: yr, scope, in: inn, out, net: inn - out,
    by: { personal: { ...tot.personal, net: tot.personal.in - tot.personal.out }, work: { ...tot.work, net: tot.work.in - tot.work.out } },
    cats: { in: rows('in'), out: rows('out') }, grid: kind === 'year' ? { rows: [...grid.values()].sort((a, b) => b.total - a.total), monthly } : null, plan,
    lines: lines.slice(0, 400), moreLines: Math.max(0, lines.length - 400), count, skipped, missing: [...missing], total: tr.lines.length, years: [...years].sort(), catList: tr.cats, biz: tr.biz };
}

/** Everything the Money screen needs, worked out in one go. `q` is what the tracker should show (see trReport). */
const WEEKS = 52 / 12;
/** The average monthly work income in your Tracker over the last three full months (fewer when you started later). Lines in a currency without a rate are left out. */
export function workAverage(m, today) {
  const cm = monthIdx(today.slice(0, 7)); let first = null, total = 0;
  for (const x of m.tr?.lines ?? []) {
    if (x.scope !== 'work' || x.dir !== 'in') continue;
    const a = conv(m, x.amount, x.currency); if (a === null) continue;
    const mi = monthIdx(x.date.slice(0, 7)); if (first === null || mi < first) first = mi;
    if (mi >= cm - 3 && mi < cm) total += a;
  }
  const n = first === null ? 0 : Math.min(3, cm - first);
  return { avg: n > 0 ? Math.round(total / n) : 0, months: n };
}
/** What the income streams add to the Fluctuation (as money in) and to the Budget (as rows of the monthly list), worked out fresh each time; nothing is stored.
 *  Each stream has a timeline: a change counts from the day it was made, so the days behind keep their own amount and the days ahead use the new one.
 *  ctx.taxRate (a share between 0 and 1, from the Tax planner) is needed for "net of the tax set aside" and for the tax row; ctx.psdMonthly adds the minimum health insurance to the Budget. */
export function streamPlan(m, today, ctx = {}) {
  const l = m.link ?? defaultLink(), out = { flows: [], rows: [], items: [], missing: [], grossBudget: 0 };
  const net = l.workCount === 'net' && typeof ctx.taxRate === 'number';
  for (const s of m.inc ?? []) {
    const w = s.src === 'tracker' ? workAverage(m, today) : null;
    const calc = (v) => {
      const base = w ? w.avg : conv(m, v.amount, s.currency); if (base === null) return null;
      const gross = Math.round((base * v.pct) / 100), eff = w && net ? Math.round(gross * (1 - ctx.taxRate)) : gross;
      return { gross, eff, monthly: v.repeat === 'weekly' ? Math.round(eff * WEEKS) : v.repeat === 'monthly' ? eff : 0 };
    };
    const now = versionAt(s, today, SV_KEYS), c = calc(now);
    if (!c) { out.missing.push(s.currency); continue; }
    out.items.push({ id: s.id, amount: c.eff, gross: c.gross, net: !!w && net, monthly: c.monthly, months: w ? w.months : null, inFluct: !!(s.toFluct && l.incFluct && c.eff > 0), inBudget: !!(s.toBudget && l.incBudget && now.repeat !== 'once' && c.eff > 0 && !(s.since > today)) });
    if (s.toFluct && l.incFluct) for (const seg of segments(s, SV_KEYS)) {
      const k = calc(seg); if (!k || k.eff <= 0) continue;
      out.flows.push({ id: s.id, label: s.label, dir: 'in', amount: k.eff, repeat: seg.repeat, day: seg.day, dayTo: seg.dayTo, weekday: seg.weekday, date: seg.date, start: seg.start, end: seg.end, src: 'stream', kind: s.kind });
    }
    if (c.eff <= 0 || !s.toBudget || !l.incBudget || now.repeat === 'once' || s.since > today) continue;
    out.rows.push({ id: s.id, label: s.label, dir: 'in', amount: c.monthly, day: now.day, dayTo: now.dayTo, virtual: true, src: 'stream', kind: s.kind });
    if (w) out.grossBudget += c.gross;
  }
  if (typeof ctx.taxRate === 'number' && ctx.taxRate > 0 && l.workCount === 'gross' && out.grossBudget > 0) out.rows.push({ id: 'taxrow', label: 'Tax to set aside (estimate)', dir: 'out', amount: Math.round(out.grossBudget * ctx.taxRate), virtual: true, src: 'tax' });
  if (ctx.psdMonthly > 0) out.rows.push({ id: 'psdrow', label: 'Health insurance (PSD), monthly minimum', dir: 'out', amount: ctx.psdMonthly, day: 31, virtual: true, src: 'tax' });   // paid every month by the last day of the month (Tax planner on)
  return out;
}
/** What the income streams and the Budget would write into the Tracker now: periods whose day has come, from the day the stream or line started counting (never before the day this began).
 *  `auto`: income of a stream you count on fully (written by itself). `ask`: everything else (you answer: add, change the amount, or not this time).
 *  A period already written or refused (m.sync.done), or that you already wrote by hand in the same month with the same name, is not listed. ctx.psd: the months of health insurance to ask about (from the Tax planner). */
export function syncPlan(m, today, ctx = {}) {
  const l = m.link ?? defaultLink(), done = m.sync?.done ?? {}, out = { auto: [], ask: [] };
  const floor = dstr(dnum(today) - 400), start = m.sync?.start ?? today, tn = dnum(today);
  const lo = (it) => [start, floor, it.since ?? ''].reduce((a, b) => (a > b ? a : b));
  const mine = (dir, date, label) => (m.tr?.lines ?? []).some((x) => x.dir === dir && x.date.slice(0, 7) === date.slice(0, 7) && lk(x.desc) === lk(label));
  if (l.incTracker) for (const s of m.inc ?? []) {
    if (s.src !== 'typed' || s.toTracker === false) continue;
    for (const g of segments(s, SV_KEYS)) {
      const amount = Math.round((g.amount * g.pct) / 100); if (!(amount > 0)) continue;
      for (const o of occurrences({ id: s.id, label: s.label, dir: 'in', amount, repeat: g.repeat, day: g.day, dayTo: g.dayTo, weekday: g.weekday, date: g.date, start: g.start, end: g.end }, dnum(lo(s)) - 1, tn)) {
        if (done[o.key] || mine('in', o.date, s.label)) continue;
        (g.pct === 100 ? out.auto : out.ask).push({ key: o.key, id: s.id, label: s.label, dir: 'in', date: o.date, amount, currency: s.currency, scope: s.kind === 'work' ? 'work' : 'personal', src: 'stream' });
      }
    }
  }
  if (l.budTracker) for (const x of m.bu?.monthly ?? []) {
    if (x.toTracker === false) continue;
    for (const g of segments(x, BV_KEYS)) for (const o of occurrences({ id: x.id, label: x.label, dir: g.dir, amount: g.amount, repeat: 'monthly', day: g.day ?? 31, dayTo: g.dayTo, start: g.start, end: g.end }, dnum(lo(x)) - 1, tn)) {
      if (done[o.key] || mine(g.dir, o.date, x.label)) continue;
      out.ask.push({ key: o.key, id: x.id, label: x.label, dir: g.dir, date: o.date, amount: g.amount, currency: x.currency, scope: 'personal', src: 'budget' });
    }
  }
  if (l.budTracker && ctx.psd?.amount > 0) for (const mo of ctx.psd.months ?? []) {
    const key = `psdrow@${mo.date}`; if (done[key]) continue;
    out.ask.push({ key, id: 'psdrow', label: 'Health insurance (PSD)', dir: 'out', date: mo.date, amount: ctx.psd.amount, scope: 'work', src: 'tax', tax: { pay: 'psd' } });
  }
  out.ask.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label)); out.ask = out.ask.slice(0, 60);
  return out;
}
/** What the Tracker plans for the Fluctuation: lines you wrote before their day (plans), as money in or out on that day. From their day on they count as happened. Lines an income stream or the Budget wrote are not plans. */
function trackerPlan(m, today) {
  const flows = [], done = {}, bal = m.fl.balance?.date;
  if (!bal) return { flows, done };
  for (const x of m.tr.lines) {
    if (x.plan !== true || x.sync || x.date <= bal) continue;
    const a = conv(m, x.amount, x.currency); if (a === null) continue;
    flows.push({ id: x.id, label: x.desc || x.cat || '·', dir: x.dir, amount: a, repeat: 'once', date: x.date, src: 'tracker' });
    if (x.date <= today) done[`${x.id}@${x.date}`] = true;
  }
  return { flows, done };
}
/** Everything the Money screen shows. `ctx` (from the Tax planner): { taxRate, taxFlows, psdMonthly, psd } — see taxMoneyView. */
export function moneyView(m, today, q, ctx = {}) {
  const { m: f, missing } = flat(m), eq = {}, link = m.link ?? defaultLink();
  for (const l of [f.fl.items, f.bu.monthly, f.bu.annual, f.bu.five]) for (const x of l) if (x.orig) eq[x.id] = x.amount;   // what a line in another currency is worth in the main currency
  const plan = streamPlan(m, today, ctx);
  for (const c of plan.missing) if (!missing.includes(c)) missing.push(c);
  const same = (b) => f.fl.items.some((x) => x.label === b.label && x.dir === b.dir && x.day === b.day && x.amount === b.amount);
  const fed = f.bu.monthly.filter((x) => x.day && (link.budFluct || x.toFluct) && !same(x));   // Budget lines shown in the Fluctuation: drawn from the line itself, so they change and disappear with it
  const fromBudget = fed.flatMap((x) => segments(x, BV_KEYS).map((g) => ({ id: x.id, label: x.label, dir: g.dir, amount: g.amount, repeat: 'monthly', day: g.day, ...(g.dayTo ? { dayTo: g.dayTo } : {}), start: g.start, end: g.end, src: 'budget' })));
  const tp = link.trFluct ? trackerPlan(m, today) : { flows: [], done: {} };
  const fl2 = { ...f.fl, items: [...f.fl.items, ...plan.flows, ...(ctx.taxFlows ?? []), ...fromBudget, ...tp.flows], done: { ...f.fl.done, ...tp.done } };
  const nowBu = budgetAt({ ...f.bu, monthly: [...f.bu.monthly, ...plan.rows] }, today);
  return { cash: cashflow(fl2, today), sum: budgetSummary(nowBu), stock: stockpile({ ...f.bu, monthly: [...f.bu.monthly, ...plan.rows] }, today.slice(0, 7), today), missing, eq, rates: m.rates ?? {}, tr: trReport(m, today, q), streams: plan.items, vrows: plan.rows.map((r) => r), fromBudget: fed.map((x) => x.label), trPlanned: tp.flows.length, link,
    sync: syncPlan(m, today, { psd: ctx.psd }), started: m.sync?.start ?? null };
}

// ---------------------------------------------------------------- fluctuation: the days ahead
/** The days (after `fromExcl`, up to and including `toIncl`, as day numbers) on which an item happens. Cautious for a range of days: money in comes on the LAST day, money out goes on the FIRST. */
export function occurrences(item, fromExcl, toIncl) {
  const sign = item.dir === 'in' ? 1 : -1, out = [];
  const push = (n) => { if (n > fromExcl && n <= toIncl && !(item.start && n < dnum(item.start)) && !(item.end && n > dnum(item.end))) out.push({ key: `${item.id}@${dstr(n)}`, id: item.id, label: item.label, amount: sign * item.amount, dir: item.dir, repeat: item.repeat, date: dstr(n), ...(item.src ? { src: item.src } : {}) }); };
  if (item.repeat === 'once') push(dnum(item.date));
  else if (item.repeat === 'daily') for (let n = fromExcl + 1; n <= toIncl; n++) push(n);
  else if (item.repeat === 'weekly') for (let n = fromExcl + 1; n <= toIncl; n++) { if (new Date(n * DAY).getUTCDay() === item.weekday) push(n); }
  else if (item.repeat === 'monthly') {
    const a = new Date(fromExcl * DAY), b = new Date(toIncl * DAY);
    for (let y = a.getUTCFullYear(), mo = a.getUTCMonth() + 1; y < b.getUTCFullYear() || (y === b.getUTCFullYear() && mo <= b.getUTCMonth() + 1); mo === 12 ? (y++, mo = 1) : mo++) {
      const d = Math.min(dim(y, mo), item.dir === 'in' && item.dayTo ? item.dayTo : item.day);
      push(dnum(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`));
    }
  }
  return out;
}

/** The balance day by day. Returns null until a starting balance has been entered.
 *  Rules (written down so nobody is surprised): what happened up to the day of the balance is already in it. After that, an item counts when you tick it ("it happened").
 *  An item not ticked yet whose day has come: money OUT is counted as paid today (cautious), money IN is not counted until you tick it. Later items are projected on their day. */
export function cashflow(fl, today, horizon = fl.horizon) {
  if (!fl.balance) return null;
  const bn = dnum(fl.balance.date), tn = dnum(today), end = tn + horizon;
  const occs = fl.items.flatMap((it) => occurrences(it, bn, end)).sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);
  let base = fl.balance.amount;
  for (const o of occs) if (fl.done[o.key]) base += o.amount;
  const open = occs.filter((o) => !fl.done[o.key]);
  const toConfirm = open.filter((o) => dnum(o.date) <= tn && o.repeat !== 'daily' && o.src !== 'tax');   // a payment the Tax planner projects is never asked about. A daily item is never asked about: daily money out counts as spent, daily money in is not counted
  const later = open.filter((o) => dnum(o.date) > tn);
  const start = base + open.filter((o) => dnum(o.date) <= tn && o.amount < 0).reduce((s, o) => s + o.amount, 0);
  let run = start, lowest = { date: today, amount: start }, firstBelow = start < fl.cushion ? today : null;
  const days = [];
  for (const o of later) {
    run += o.amount;
    const last = days[days.length - 1];
    if (last && last.date === o.date) { last.items.push(o); last.balance = run; } else days.push({ date: o.date, items: [o], balance: run });
  }
  for (const d of days) { if (d.balance < lowest.amount) lowest = { date: d.date, amount: d.balance }; if (!firstBelow && d.balance < fl.cushion) firstBelow = d.date; }
  return { balance: fl.balance, start, toConfirm, days, lowest, safe: lowest.amount - fl.cushion, firstBelow, end: dstr(end), horizon };
}

// ---------------------------------------------------------------- budget and stockpile
const sum = (a) => a.reduce((s, x) => s + x.amount, 0);
/** Totals of the budget. needSetAside = what must be put aside each month for the yearly (1/12) and five-yearly (1/60) costs. */
export function budgetSummary(bu) {
  const inc = sum(bu.monthly.filter((x) => x.dir === 'in')), out = sum(bu.monthly.filter((x) => x.dir === 'out'));
  const annual = sum(bu.annual), five = sum(bu.five);
  const perAnnual = Math.round(annual / 12), perFive = Math.round(five / 60), need = perAnnual + perFive;
  const debts = {}; for (const d of bu.debts) debts[d.currency] = (debts[d.currency] ?? 0) + d.amount;
  return { income: inc, expenses: out, net: inc - out, annual, five, perAnnual, perFive, need, neededIncome: out + need, extra: inc - out - need, debtTotals: debts,
    debts: [...bu.debts].sort((a, b) => a.priority - b.priority || b.amount - a.amount) };
}
/** What you should have put aside in a month: the annual costs (a twelfth) and the quinquennial costs (a sixtieth) that counted in that month, each with the amount it had then. */
const needIn = (bu, ym) => { const last = `${ym}-31`, at = budgetAt(bu, last); return Math.round(sum(at.annual) / 12) + Math.round(sum(at.five) / 60); };
/** Is the stockpile keeping up? `todayMonth` is 'YYYY-MM'. Returns null when the stockpile has not been started. The months behind keep the amounts they had (timeline). */
export function stockpile(bu0, todayMonth, today = `${todayMonth}-28`) {
  const bu = budgetAt(bu0, today), s = bu0.stock, sm = budgetSummary(bu);
  if (!s.start) return { started: false, need: sm.need, extra: sm.extra };
  const months = Math.max(0, monthIdx(todayMonth) - monthIdx(s.start) + 1);
  let required = 0; for (let k = 0; k < months; k++) { const i = monthIdx(s.start) + k; required += needIn(bu0, `${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}`); }
  const put = sum(s.puts), spent = sum(s.spends), balance = put - spent, gap = put - required;
  const nextYear = [];
  for (const it of bu.annual) if (it.month) { const cm = +todayMonth.slice(5, 7); let y = +todayMonth.slice(0, 4); if (it.month < cm) y++; nextYear.push({ ...it, due: `${y}-${String(it.month).padStart(2, '0')}` }); }
  for (const it of bu.five) if (it.when && monthIdx(it.when) >= monthIdx(todayMonth) && monthIdx(it.when) < monthIdx(todayMonth) + 12) nextYear.push({ ...it, due: it.when });
  nextYear.sort((a, b) => a.due.localeCompare(b.due));
  const upcoming = sum(nextYear);
  return { started: true, start: s.start, months, need: sm.need, required, put, spent, balance, gap, status: gap >= 0 ? (gap === 0 ? 'on' : 'ahead') : 'behind',
    thisMonth: s.puts.find((p) => p.month === todayMonth)?.amount ?? 0, extra: sm.extra, nextYear, upcoming, covered: balance >= upcoming, shortBy: Math.max(0, upcoming - balance) };
}
