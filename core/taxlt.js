// The Tax planner for Lithuania (0.14.0). It works inside Money, beside the Fluctuation, the Budget and the Tracker, and is linked to them only as far as the Connections say.
// It adds up the lines you typed in the Tracker (work income and work costs), applies rates that are either YOUR OWN values (manual mode) or the dated values of the
// Lithuania rule pack (taxpack.js, each marked "verified" or "needs confirmation", each changeable by you) and shows four things:
//   what you will probably owe and when, how much to keep aside for it, how much is left to spend now, and how much you have spent since your last balance.
// It is an estimate from numbers you entered and rules dated on a given day. It is not tax advice, prepares no return and connects to nothing. All amounts are integer cents in euro.
import { moneyOp, cleanLine, conv, toCents, parseCsv, parseDate, dateOrderOf, moneyView, MAX_TR, dnum, dstr, defaultLink } from './money.js';
import { cleanTax, cleanProfile, cleanSource, cleanMap, rate, newId, VAT_KINDS, VAT_IDS, MAX_BATCHES, MAX_BULK, MAX_SOURCES, MAX_VAL } from './taxdata.js';
import { PACK_ID, PACK_CHECKED, PACK_VALID_UNTIL, PACK_FIRST_YEAR, VALUES, YEARLY, GROUPS, EXEMPTIONS, SOURCES, packState, packValue } from './taxpack.js';
import { SOURCE_KINDS } from './taxdata.js';

const err = (c) => { throw new Error(c); };
const str = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const dayOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? '')) && !Number.isNaN(Date.parse(d));
const p2 = (n) => String(n).padStart(2, '0');
const div = (a, b) => Math.round((a * 100) / (100 + b));   // the amount without the VAT that is included at rate b percent

// ---------------------------------------------------------------- a day that is a holiday or a weekend moves a deadline to the next working day
const FIXED_HOLIDAYS = new Set(['01-01', '02-16', '03-11', '05-01', '06-24', '07-06', '08-15', '11-01', '11-02', '12-24', '12-25', '12-26']);
/** The next working day on or after a day (weekends and the fixed public holidays of Lithuania are skipped; Easter is not, it never falls on a deadline we use). */
export function nextWorkingDay(iso) {
  let n = dnum(iso);
  for (let i = 0; i < 10; i++) { const d = new Date(n * 86400000), wd = d.getUTCDay(), md = `${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; if (wd === 0 || wd === 6 || FIXED_HOLIDAYS.has(md)) n++; else break; }
  return new Date(n * 86400000).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- the values in use: yours first, then the pack (if it is in use), else nothing
function resolver(tax, today) {
  const state = packState(today), usePack = tax.mode === 'pack' && state !== 'expired', used = new Map(), missing = new Set();
  const get = (key, year) => {
    const k = YEARLY[key] ? `${key}.${year}` : key;
    let r = null;
    if (k in tax.vals) r = { key, k, v: tax.vals[k], from: 'you', status: 'you', group: null, src: [] };
    else if (usePack) { const p = packValue(key, year); if (p) r = { key, k, v: p.v, from: 'pack', status: p.status, group: p.group ?? null, src: p.src ?? [], note: p.note }; }
    if (r) used.set(k, r);
    return r;
  };
  /** the value, or undefined (and the key is noted as missing when it is needed) */
  const val = (key, year, need = false) => { const r = get(key, year); if (!r && need) missing.add(YEARLY[key] ? `${key}.${year}` : key); return r?.v; };
  return { get, val, used, missing, usePack, state };
}

function monthsActive(year, today, since) {
  const ty = +today.slice(0, 4), tm = +today.slice(5, 7), y = +year;
  const startM = since && +since.slice(0, 4) === y ? +since.slice(5, 7) : since && +since.slice(0, 4) > y ? 13 : 1;
  const endM = y < ty ? 12 : y === ty ? tm : 0;
  return Math.max(0, endM - startM + 1);
}
const payYear = (line) => line.tax?.year || (line.tax?.pay === 'psd' ? line.date.slice(0, 4) : line.tax?.pay === 'vat' ? (+line.date.slice(5, 7) <= 1 ? String(+line.date.slice(0, 4) - 1) : line.date.slice(0, 4)) : (+line.date.slice(5, 7) <= 5 ? String(+line.date.slice(0, 4) - 1) : line.date.slice(0, 4)));

/** Income tax for one profit. `limBase` is what the limits are compared with (the profit, or the income). */
function gpmOf(P, limBase, R, year) {
  const lo = R.val('gpmLow', year, true), hi = R.val('gpmHigh', year, true), L1 = R.val('limit1', year, true), L2 = R.val('limit2', year, true);
  if ([lo, hi, L1, L2].some((x) => x === undefined) || P <= 0) return 0;
  if (limBase <= L2) { const eff = limBase <= L1 ? lo / 100 : lo / 100 + ((hi - lo) / 100) * ((limBase - L1) / (L2 - L1)); return Math.round(P * eff); }
  // above the limit: the normal rate, and higher bands above 36 and 60 VDU of total income (this planner knows only the income you typed here)
  const vdu = R.val('vdu', year), v2 = R.val('band2Vdu', year), v3 = R.val('band3Vdu', year), p2r = R.val('band2Pct', year), p3r = R.val('band3Pct', year);
  if (vdu && v2 && v3 && p2r && p3r) { const b2 = v2 * vdu, b3 = v3 * vdu; return Math.round((hi / 100) * Math.min(P, b2) + (p2r / 100) * (Math.max(b2, Math.min(P, b3)) - b2) + (p3r / 100) * Math.max(0, P - b3)); }
  return Math.round((hi / 100) * P);
}

/** One income year, worked out. Returns the numbers and the lines behind them. */
function yearCalc(m, tax, R, year, today) {
  const pr = tax.profile, y = { year, income: 0, vatOut: 0, vatIn: 0, turnover: 0, actual: 0, nonDed: 0, paid: { gpm: 0, sodra: 0, vat: 0, psd: 0 }, unmarkedIn: 0, unmarkedOut: 0, skipped: 0, missingCur: new Set(), inCount: 0, outCount: 0 };
  for (const x of m.tr.lines) {
    if (x.scope !== 'work') continue;
    const t = x.tax, a = conv(m, x.amount, x.currency);
    if (x.dir === 'out' && t?.pay) { if (payYear(x) !== year) continue; if (a === null) { y.skipped++; y.missingCur.add(x.currency); continue; } y.paid[t.pay] += a; if (t.pay === 'psd') y.paid.sodra += a; continue; }   // the monthly health insurance is part of what you paid to Sodra for the year

    if (x.date.slice(0, 4) !== year) continue;
    if (a === null) { y.skipped++; y.missingCur.add(x.currency); continue; }
    if (x.dir === 'in') {
      y.inCount++;
      const kind = t?.vat ?? null, r = pr.vatPayer && VAT_KINDS.find((k) => k.id === kind)?.rated ? (t?.rate ?? 0) : 0, net = r ? div(a, r) : a;
      if (!kind) y.unmarkedIn++;
      y.income += net; y.vatOut += a - net;
      const ck = VAT_KINDS.find((k) => k.id === kind)?.count ?? 'countDom';
      if (!pr.vatPayer && R.val(ck, year) !== false) y.turnover += net;
      if (pr.vatPayer) y.turnover += net;
    } else {
      y.outCount++;
      const r = pr.vatPayer && t?.vatBack ? (t?.rate ?? 0) : 0, iv = r ? a - div(a, r) : 0;
      y.vatIn += iv;
      if (t?.ded === 'yes') y.actual += a - iv; else if (t?.ded === 'no') y.nonDed += a; else y.unmarkedOut++;
    }
  }
  const flatPct = R.val('flatPct', year, pr.expenses === 'flat'), flat = flatPct === undefined ? 0 : Math.round((y.income * flatPct) / 100);
  y.flatPct = flatPct ?? 0; y.flat = flat; y.expenses = pr.expenses === 'flat' ? flat : y.actual;
  y.profit = Math.max(0, y.income - y.expenses);
  const limBase = R.val('limitBase', year, true), lb = (b) => (b === 'income' ? y.income : y.profit);
  y.gpm = gpmOf(y.profit, lb(limBase ?? 'profit'), R, year);
  const other = (limBase ?? 'profit') === 'income' ? 'profit' : 'income';
  y.gpmAlt = gpmOf(y.profit, lb(other), R, year); y.altBase = other;
  // Sodra: the base is a share of the taxable income (before the contributions), with a ceiling on pension insurance
  const share = R.val('baseShare', year, true), vsdP = R.val('vsdPct', year, true), psdP = R.val('psdPct', year, true), B = share === undefined ? 0 : Math.round((y.profit * share) / 100);
  const vdu = R.val('vdu', year), cv = R.val('ceilingVdu', year), ceil = vdu && cv ? Math.round(vdu * cv) : Infinity, pc = R.val('psdCeiling', year);
  const extra = pr.secondPillar ? (R.val('vsdExtra', year) ?? 0) : 0;
  y.vsd = pr.exemptVsd || vsdP === undefined ? 0 : Math.round((Math.min(B, ceil) * (vsdP + extra)) / 100);
  let psd = pr.exemptPsd || psdP === undefined ? 0 : Math.round((pc === true ? Math.min(B, ceil) : B) * psdP / 100);
  y.psdMin = 0; y.psdMonthly = 0; y.psdNext = null;
  if (pr.psdMin && !pr.exemptPsd && psdP !== undefined) { const mw = R.val('minWage', year, true), months = monthsActive(year, today, pr.since); if (mw !== undefined) { y.psdMonthly = Math.round((psdP / 100) * mw); y.psdMin = y.psdMonthly * months; psd = Math.max(psd, y.psdMin); } }
  y.psd = psd; y.sodra = y.vsd + y.psd; y.sodraBase = B; y.ceiling = ceil === Infinity ? null : ceil;
  y.vat = pr.vatPayer ? y.vatOut - y.vatIn : 0;
  // what is left to pay
  y.owedGpm = y.gpm - y.paid.gpm; y.owedSodra = y.sodra - y.paid.sodra; y.owedVat = y.vat - y.paid.vat;
  const dl = tax.vals[`deadline.${year}`] ?? (() => { const md = R.val('gpmDeadline', year, true); return md ? nextWorkingDay(`${+year + 1}-${md}`) : null; })();
  // the health insurance is paid every month, by the last day of the month (this date needs confirmation with Sodra): the first month not yet covered by what you paid
  if (y.psdMonthly > 0 && year === today.slice(0, 4)) {
    const startM = pr.since && pr.since.slice(0, 4) === year ? +pr.since.slice(5, 7) : 1, covered = Math.floor(y.paid.psd / y.psdMonthly), mm = startM + covered;
    if (mm <= 12) { const last = new Date(Date.UTC(+year, mm, 0)).toISOString().slice(0, 10); y.psdNext = { month: `${year}-${p2(mm)}`, date: last, amount: y.psdMonthly, overdue: last < today }; }
  }
  // the health insurance of the months still to pay is paid every month (last day of the month), not with the yearly payment: the yearly payment is what is left
  y.psdSched = y.psdMonthly > 0 && year === today.slice(0, 4) ? Math.max(0, Math.min(y.psdMin - y.paid.psd, y.owedSodra)) : 0;
  y.owedSodraYear = y.owedSodra - y.psdSched;
  y.due = dl; y.overdue = !!dl && dl < today && (y.owedGpm > 0 || y.owedSodraYear > 0);
  y.compare = { flat, actual: y.actual, better: flat >= y.actual ? 'flat' : 'actual' };
  y.missingCur = [...y.missingCur];
  return y;
}

/** The end of a VAT period and the payment day, for the period before today's and today's. */
function vatDue(R, today) {
  const months = R.val('vatMonths', today.slice(0, 4), true), day = R.val('vatDay', today.slice(0, 4), true); if (!months || !day) return null;
  const y = +today.slice(0, 4), mo = +today.slice(5, 7), idx = Math.floor((mo - 1) / months);
  for (const i of [idx - 1, idx]) {
    const last = y * 12 + (i + 1) * months - 1, yy = Math.floor(last / 12), mm = (last % 12) + 1;   // the last month of period i
    const ny = mm === 12 ? yy + 1 : yy, nm = mm === 12 ? 1 : mm + 1, d = nextWorkingDay(`${ny}-${p2(nm)}-${p2(Math.min(28, Math.max(1, Math.round(day))))}`);
    if (d >= today) return { date: d, periodEnd: `${yy}-${p2(mm)}` };
  }
  return null;
}

// ---------------------------------------------------------------- everything the window shows
export function taxView(m, today) {
  const tax = m?.tax;
  if (!tax) return { asked: false, enabled: false, eligible: m?.currency === 'EUR' };
  if (!tax.enabled) return { asked: true, enabled: false, eligible: m.currency === 'EUR', setupDone: !!tax.done, profile: tax.profile, mode: tax.mode };   // off: what you entered is kept, and the window can turn it on again as it was
  const year = today.slice(0, 4), R = resolver(tax, today);
  const shared = (m.link?.balance ?? true) && !!m.fl.balance;   // one balance for the Fluctuation, the Budget and the planner (Connections); otherwise the planner keeps its own
  const hold = shared ? { amount: m.fl.balance.amount, date: m.fl.balance.date } : tax.hold;
  const consentOk = !!tax.consent && tax.consent.year === year && (tax.mode === 'manual' || tax.consent.pack === PACK_ID);
  const base = { lists: { vat: VAT_KINDS.map((k) => ({ id: k.id, label: k.label, rated: k.rated })), kinds: SOURCE_KINDS }, groupText: GROUPS, vatStd: R.val('vatStd', year) ?? 0, asked: true, enabled: true, eligible: m.currency === 'EUR', mode: tax.mode, profile: tax.profile, packState: R.state, expired: tax.mode === 'pack' && R.state === 'expired', review: tax.mode === 'pack' && R.state === 'review',
    pack: { id: PACK_ID, checked: PACK_CHECKED, validUntil: PACK_VALID_UNTIL }, consentOk, consentYear: year, consent: tax.consent, sources: tax.sources, last: tax.last, batches: tax.batches, keep: tax.keep, hold, shared, today };
  // the years with work lines, payments or the current year
  // Years before PACK_FIRST_YEAR are never estimated (the rates and limits were different then, and their deadlines have passed): their lines are only counted and reported
  const yrs = new Set([year]); let firstYear = +year, older = 0;
  for (const x of m.tr.lines) if (x.scope === 'work') { const y = x.tax?.pay ? payYear(x) : x.date.slice(0, 4); if (+y < PACK_FIRST_YEAR) { older++; continue; } yrs.add(y); firstYear = Math.min(firstYear, +y); }
  const list = [...yrs].filter((y) => +y >= Math.max(firstYear, +year - 3)).sort();
  const years = list.map((y) => yearCalc(m, tax, R, y, today));
  const vat = tax.profile.vatPayer ? vatDue(R, today) : null;
  // the amounts still to pay (never offset against each other: a year that was overpaid is shown as "may be owed back")
  const pos = (n) => Math.max(0, n), reserve = { gpm: 0, sodra: 0, vat: 0 }, back = { gpm: 0, sodra: 0, vat: 0 };
  for (const y of years) { reserve.gpm += pos(y.owedGpm); reserve.sodra += pos(y.owedSodra); reserve.vat += pos(y.owedVat); back.gpm += pos(-y.owedGpm); back.sodra += pos(-y.owedSodra); back.vat += pos(-y.owedVat); }
  reserve.total = reserve.gpm + reserve.sodra + reserve.vat; back.total = back.gpm + back.sodra + back.vat;
  const open = years.filter((y) => y.owedGpm > 0 || y.owedSodraYear > 0).sort((a, b) => String(a.due).localeCompare(String(b.due)));
  const next = open[0] ? { year: open[0].year, date: open[0].due, gpm: pos(open[0].owedGpm), sodra: pos(open[0].owedSodraYear), total: pos(open[0].owedGpm) + pos(open[0].owedSodraYear), overdue: open[0].overdue } : null;   // the yearly payment: without the health insurance that is paid monthly
  // money in hand: the balance you typed, plus every line after its day
  let held = null, spent = null;
  if (hold) {
    let d = 0; const sp = { personal: 0, work: 0, since: hold.date, count: 0, skipped: 0 };
    for (const x of m.tr.lines) {
      if (x.date <= hold.date) continue;
      const a = conv(m, x.amount, x.currency); if (a === null) { sp.skipped++; continue; }
      d += x.dir === 'in' ? a : -a;
      if (x.dir === 'out' && !x.tax?.pay) { sp[x.scope] += a; sp.count++; }
    }
    held = hold.amount + d; spent = sp;
  }
  const free = held === null ? null : held - reserve.total - tax.keep;
  // the VAT limit: for a person who is not registered
  const cy = years.find((y) => y.year === year);
  const nextPsd = cy?.psdNext ?? null, psdMonthly = cy?.psdMonthly ?? 0;
  const thr = R.val('vatThreshold', year), vatLimit = !tax.profile.vatPayer && thr && cy ? { turnover: cy.turnover, limit: thr, pct: Math.round((cy.turnover / thr) * 100) } : null;
  const counts = { unmarkedIn: years.reduce((s, y) => s + y.unmarkedIn, 0), unmarkedOut: tax.profile.expenses === 'actual' ? years.reduce((s, y) => s + y.unmarkedOut, 0) : 0, skipped: years.reduce((s, y) => s + y.skipped, 0), older, firstYear: PACK_FIRST_YEAR, missingCur: [...new Set(years.flatMap((y) => y.missingCur))] };
  const confirm = [...R.used.values()].filter((u) => u.status === 'confirm');
  const groups = [...new Set(confirm.map((u) => u.group).filter(Boolean))];
  if (tax.profile.exemptVsd || tax.profile.exemptPsd) groups.push('exemptions');
  const ready = R.missing.size === 0;
  const out = { ...base, ready, missing: [...R.missing].sort().map((k) => { const [b, y] = k.split('.'); return { k, label: (VALUES[b] ?? YEARLY[b])?.label ?? k, year: y ?? '' }; }), years, reserve, back, next, nextVat: vat, held, spent, free, nextPsd, psdMonthly, vatLimit, counts, confirmGroups: [...new Set(groups)], confirmValues: confirm.map((u) => u.k), used: [...R.used.values()].map((u) => ({ k: u.k, key: u.key, v: u.v, from: u.from, status: u.status, group: u.group })) };
  if (!consentOk) { out.years = []; out.reserve = { gpm: 0, sodra: 0, vat: 0, total: 0 }; out.back = out.reserve; out.next = null; out.nextVat = null; out.free = null; out.held = null; out.spent = null; out.vatLimit = null; out.nextPsd = null; out.psdMonthly = 0; out.hideNumbers = true; }
  return out;
}

/** Every value of the pack (and your own changes) for the values screen, for the current year and the next. */
export function taxValues(tax, today) {
  const R = resolver(tax ?? { mode: 'manual', vals: {} }, today), y = +today.slice(0, 4), rows = [];
  const entry = (key, year) => {
    const def = VALUES[key] ?? YEARLY[key], k = YEARLY[key] ? `${key}.${year}` : key, mine = tax && k in tax.vals, p = R.usePack ? packValue(key, year) : null;
    rows.push({ k, key, year: YEARLY[key] ? year : null, label: def.label, unit: def.unit, choices: def.choices ?? null, yours: mine ? tax.vals[k] : null, hasYours: !!mine, pack: p ? { v: p.v, status: p.status, group: p.group ?? null, src: p.src ?? [], note: p.note ?? '' } : null });
  };
  for (const key of Object.keys(VALUES)) entry(key);
  for (const key of Object.keys(YEARLY)) for (const yr of [y - 1, y, y + 1]) entry(key, String(yr));
  return { rows, sources: SOURCES, groups: GROUPS, exemptions: EXEMPTIONS, state: R.state, usePack: R.usePack };
}

/** The share of your work income that the estimate says goes to tax (income tax and Sodra), for the current year, or the last one with income. Null when there is no estimate. */
function taxRate(tv) {
  for (const y of [...tv.years].reverse()) if (y.income > 0) { const r = (y.gpm + y.sodra) / y.income; return Math.min(0.6, Math.max(0, r)); }
  return null;
}
/** The payments the planner expects in the next `horizon` days, as money out on their day (not stored: drawn fresh each time, nothing is added to your lines).
 *  The health insurance every month (last day of the month), the yearly income tax and Sodra on their date, the VAT. Labels are texts of the window. */
export function taxProjection(tv, today, horizon) {
  const end = dstr(dnum(today) + horizon), out = [];
  const push = (id, date, amount, label) => { if (amount > 0 && date && date <= end) out.push({ id, label, dir: 'out', amount, repeat: 'once', date, src: 'tax' }); };
  const n = tv.nextPsd;
  if (n) { const yr = n.month.slice(0, 4); for (let mo = +n.month.slice(5, 7); mo <= 12; mo++) push('txp' + yr + p2(mo), new Date(Date.UTC(+yr, mo, 0)).toISOString().slice(0, 10), n.amount, 'Health insurance (PSD)'); }
  for (const y of tv.years) { const a = Math.max(0, y.owedGpm) + Math.max(0, y.owedSodraYear); if (a > 0 && y.due) push('txy' + y.year, y.due, a, 'Income tax and Sodra (yearly payment)'); }
  if (tv.nextVat && tv.reserve.vat > 0) push('txvat', tv.nextVat.date, tv.reserve.vat, 'VAT payment');
  return out;
}
const PSD_LINE = /psd|health insur|sveikatos draud|تأمين صحي/i;   // a Budget line you typed yourself for the health insurance
/** The months of health insurance the Budget can ask about (from the first month not yet paid up to this month), or null. */
export function psdInfo(tv, today) {
  const n = tv.nextPsd; if (!tv.enabled || !tv.ready || tv.hideNumbers || !n || !(n.amount > 0)) return null;
  const months = [], yr = n.month.slice(0, 4);
  for (let mo = +n.month.slice(5, 7); mo <= +today.slice(5, 7); mo++) { const date = new Date(Date.UTC(+yr, mo, 0)).toISOString().slice(0, 10); if (date <= today) months.push({ month: `${yr}-${p2(mo)}`, date }); }
  return { amount: n.amount, months };
}
/** The Money view with the tax planner added (the desktop app and the phone page both use this). Connections decide what flows where. */
export function taxMoneyView(m, today, q) {
  const tax = taxView(m, today), link = m.link ?? defaultLink();
  const live = !!tax.enabled && !!tax.ready && !tax.hideNumbers;
  const rate = live ? taxRate(tax) : null;
  const netOn = link.workCount === 'net' && rate !== null && link.incFluct && (m.inc ?? []).some((s) => s.src === 'tracker' && s.toFluct);   // work income is already counted after the tax set-aside: the payments are not shown again
  const psdLine = m.bu.monthly.filter((x) => x.dir === 'out' && PSD_LINE.test(x.label)), psdManual = psdLine.length > 0;   // you wrote the health insurance in the Budget yourself: it is not added again
  let proj = live && link.taxFluct && !netOn ? taxProjection(tax, today, m.fl.horizon) : [];
  if (psdManual && psdLine.some((x) => x.day && (link.budFluct || x.toFluct))) proj = proj.filter((x) => !x.id.startsWith('txp'));   // and it is already in the days ahead
  const v = moneyView(m, today, q, { taxRate: rate, taxFlows: proj, psdMonthly: live && !psdManual ? tax.psdMonthly : 0, psd: psdManual ? null : psdInfo(tax, today) });
  if (tax.enabled) { tax.link = link; tax.netOn = netOn; tax.rate = rate; }
  if (tax.enabled && v.cash && !tax.hideNumbers && link.taxCard) {
    const bn = v.cash.balance.date, P = proj.filter((x) => x.date > bn && x.date <= v.cash.end).reduce((s, x) => s + x.amount, 0);   // what the chart already takes off
    tax.fluct = { safe: v.cash.safe, afterReserve: v.cash.safe - Math.max(0, tax.reserve.total - P), balance: v.cash.balance.amount, projected: P };
  }
  return { ...v, tax };
}

// ---------------------------------------------------------------- reading a statement file or a pasted list (nothing is sent anywhere)
const GUESS = { date: /date|day|datum|period|paid|created/i, amount: /amount|gross|sum|total|earn|revenue|payout|sales|value|price|income/i, fee: /fee|commission|charge|cost/i, desc: /desc|memo|item|title|product|project|note|detail|campaign|name/i, ref: /^(id|ref|reference|transaction|invoice|order|txn|payment id)|[ _]id$/i, currency: /currency|ccy/i };
/** The columns of a CSV file and a guess of which is which, so that you only confirm. */
export function taxCsvInspect(text) {
  if (typeof text !== 'string' || text.length > 5_000_000) err('bad_import');
  const rows = parseCsv(text.replace(/^\uFEFF/, '')); if (rows.length < 2) err('bad_import');
  const headers = rows[0].map((x) => str(x, 60)), map = {};
  for (const [k, re] of Object.entries(GUESS)) { const i = headers.findIndex((h, j) => h && re.test(h) && !Object.values(map).includes(h) && (k !== 'desc' || true)); if (i >= 0) map[k] = headers[i]; }
  const di = headers.indexOf(map.date);
  return { headers, sample: rows.slice(1, 4).map((r) => r.map((x) => str(x, 40))), rows: rows.length - 1, map: { ...map, order: di >= 0 ? dateOrderOf(rows.slice(1).map((r) => r[di])) : 'dmy' } };
}
const amt = (v) => { const s = String(v ?? '').replace(/[^\d.,\-\s]/g, '').trim(); if (!s) return null; try { return toCents(s); } catch { return null; } };
const fmtA = (c) => (c / 100).toFixed(2);
/** The rows of a CSV file, using the columns you chose. Negative amounts (refunds) are counted and left out. */
export function taxParseFile(text, mapIn) {
  const map = cleanMap(mapIn), ins = taxCsvInspect(text), rows = parseCsv(text.replace(/^\uFEFF/, '')), H = ins.headers;
  const col = (k) => (map[k] ? H.indexOf(map[k]) : -1), ci = { date: col('date'), amount: col('amount'), fee: col('fee'), desc: col('desc'), ref: col('ref'), currency: col('currency') };
  if (ci.date < 0 || ci.amount < 0) err('bad_import');
  const order = map.order === 'auto' ? dateOrderOf(rows.slice(1).map((r) => r[ci.date])) : map.order, out = []; let skipped = 0, negatives = 0;
  for (const r of rows.slice(1, MAX_BULK + 1)) {
    const date = parseDate(r[ci.date], order), a = amt(r[ci.amount]);
    if (!date || a === null || a === 0) { skipped++; continue; }
    if (a < 0) { negatives++; continue; }
    const f = ci.fee >= 0 ? amt(r[ci.fee]) : null;
    out.push({ date, amount: fmtA(a), fee: f && f > 0 ? fmtA(f) : '', desc: ci.desc >= 0 ? str(r[ci.desc], 120) : '', ref: ci.ref >= 0 ? str(r[ci.ref], 60) : '', currency: ci.currency >= 0 ? str(r[ci.currency], 6).toUpperCase() : '' });
  }
  return { rows: out, skipped, negatives, total: rows.length - 1 };
}
/** A list typed or pasted, one line per payment: "2027-01-15 120.50 what it was". Lines that do not start with a date and an amount are counted and left out. */
export function taxParsePaste(text, order = 'auto') {
  if (typeof text !== 'string' || text.length > 400_000) err('bad_import');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean), dates = lines.map((l) => /^\S+/.exec(l)?.[0]), ord = order === 'dmy' || order === 'mdy' ? order : dateOrderOf(dates);
  const out = []; let skipped = 0, negatives = 0;
  for (const l of lines.slice(0, MAX_BULK)) {
    const m = /^(\S+)[\s;,\t]+(-?[\p{Sc}]?\s?[\d][\d.,\s]*)(?:[\s;,\t]+(.*))?$/u.exec(l); const date = m ? parseDate(m[1], ord) : null, a = m ? amt(m[2]) : null;
    if (!date || a === null || a === 0) { skipped++; continue; }
    if (a < 0) { negatives++; continue; }
    out.push({ date, amount: fmtA(a), fee: '', desc: str(m[3], 120), ref: '', currency: '' });
  }
  return { rows: out, skipped, negatives, total: lines.length };
}

// ---------------------------------------------------------------- adding many lines at once
/** Adds the rows as Tracker lines (work income, and a work cost for each fee). `op.common`: { src, vat, rate, purpose, currency, cat, feeCat }. Returns the new Money and the counts. */
function bulkRun(m0, op, today) {
  const m = structuredClone(m0), tax = m.tax, com = op.common ?? {}, rows = Array.isArray(op.rows) ? op.rows.slice(0, MAX_BULK) : err('bad_import');
  const src = tax.sources.find((s) => s.id === com.src), srcId = src?.id ?? '';
  const vat = VAT_IDS.includes(com.vat) ? com.vat : (src?.vat ?? 'novat'), kind = VAT_KINDS.find((k) => k.id === vat), rt = kind?.rated && tax.profile.vatPayer ? rate(com.rate ?? src?.rate) : 0;
  const purpose = str(com.purpose ?? src?.purpose, 80), id = newId(), have = new Set();
  for (const x of m.tr.lines) if (x.dir === 'in' && x.scope === 'work') have.add(x.tax?.ref ? `${x.tax.src ?? ''}|ref|${x.tax.ref}` : `${x.tax?.src ?? ''}|${x.date}|${x.amount}|${x.currency ?? ''}|${x.desc.toLowerCase()}`);
  const c = { add: 0, fees: 0, same: 0, skipped: 0, total: 0, feeTotal: 0 }, cat = str(com.cat ?? src?.name ?? '', 60), feeCat = str(com.feeCat, 60);
  for (const r of rows) {
    try {
      const cur = str(r.currency || com.currency || src?.cur, 6).toUpperCase(), ref = str(r.ref, 60), desc = str(r.desc || r.purpose || purpose, 200);
      const line = cleanLine({ date: r.date, dir: 'in', scope: 'work', amount: r.amount, currency: cur && cur !== m.currency ? cur : '', cat, desc, tax: { vat: VAT_IDS.includes(r.vat) ? r.vat : vat, rate: r.rate ?? rt, purpose, src: srcId, ref, batch: id } });
      const key = ref ? `${srcId}|ref|${ref}` : `${srcId}|${line.date}|${line.amount}|${line.currency ?? ''}|${line.desc.toLowerCase()}`;
      if (have.has(key)) { c.same++; continue; }
      if (m.tr.lines.length + 2 > MAX_TR) err('money_full');
      have.add(key); m.tr.lines.push(line); c.add++; c.total += conv(m, line.amount, line.currency) ?? 0;
      const fee = r.fee ? amt(r.fee) : null;
      if (fee && fee > 0) { m.tr.lines.push(cleanLine({ date: r.date, dir: 'out', scope: 'work', amount: fmtA(fee), currency: line.currency, cat: feeCat, desc: str(`${desc}`, 200), tax: { ded: 'yes', src: srcId, ref: '', batch: id } })); c.fees++; c.feeTotal += conv(m, fee, line.currency) ?? 0; }
    } catch (e) { if (e.message === 'money_full') throw e; c.skipped++; }
  }
  for (const sc of ['in', 'out']) { const n = sc === 'in' ? cat : feeCat; if (n) { const l = m.tr.cats.work[sc]; if (l.length < 40 && !l.some((x) => x.toLowerCase() === n.toLowerCase())) l.push(n); } }
  if (c.add) {
    const what = str(op.label || src?.name || purpose, 120);
    tax.last = { at: today, n: c.add, total: c.total, what, src: srcId };
    tax.batches = [{ id, at: today, n: c.add, total: c.total, what, src: srcId }, ...tax.batches].slice(0, MAX_BATCHES);
  }
  return { m, counts: c, batch: id };
}
/** What adding would do, without changing anything (the window asks you first). */
export function taxBulkPlan(m, op, today) { if (!m?.tax) err('tax_off'); const { counts } = bulkRun(m, op, today); return counts; }

// ---------------------------------------------------------------- the changes
const keyOk = (k) => { const [b, y] = String(k ?? '').split('.'); if (y === undefined) return !!VALUES[b]; return (!!YEARLY[b] && /^\d{4}$/.test(y)) || (b === 'deadline' && /^\d{4}$/.test(y)); };
function parseVal(k, v) {
  const b = k.split('.')[0], def = VALUES[b] ?? YEARLY[b];
  if (b === 'deadline') { if (!dayOk(v)) err('bad_date'); return String(v); }
  if (def.unit === 'bool') return v === true || v === 'true';
  if (def.unit === 'choice') { if (!(def.choices ?? []).some((c) => c[0] === v)) err('bad_item'); return v; }
  if (def.unit === 'text') { if (!/^\d{2}-\d{2}$/.test(String(v))) err('bad_date'); return String(v); }
  if (def.unit === 'eur') { const c = toCents(v); if (c <= 0 || c > MAX_VAL) err('bad_amount'); return c; }
  const n = parseFloat(String(v).trim().replace(/\s/g, '').replace(',', '.')); if (!Number.isFinite(n) || n < 0 || n > 1e6) err('bad_amount'); return Math.round(n * 1e4) / 1e4;
}

/** Every change of the Money screen. Changes that belong to the Tax planner start with "tax". */
export function moneyAct(m0, op, today) {
  const k = op?.kind;
  if (typeof k === 'string' && k.startsWith('tax')) return taxOp(m0, op, today);
  const sync = typeof k === 'string' && k.startsWith('sync') && m0;
  const m = moneyOp(m0, sync ? { ...op, psd: m0.bu.monthly.some((x) => x.dir === 'out' && PSD_LINE.test(x.label)) ? null : psdInfo(taxView(m0, today), today) } : op, today);
  if (m?.tax?.enabled && (k === 'trAdd' || k === 'trUpdate')) {   // the last addition is kept, so that you can see when you last added something and what it was
    const l = k === 'trAdd' ? m.tr.lines[m.tr.lines.length - 1] : m.tr.lines.find((x) => x.id === op.id);
    if (k === 'trAdd' && l && l.scope === 'work') m.tax.last = { at: today, n: 1, total: (l.dir === 'in' ? 1 : -1) * (conv(m, l.amount, l.currency) ?? 0), what: str(l.desc || l.cat, 120), src: l.tax?.src ?? '' };
  }
  return m;
}

export function taxOp(m0, op, today) {
  if (!m0) err('money_off');
  const m = structuredClone(m0); m.tr ??= { cats: { personal: { in: [], out: [] }, work: { in: [], out: [] } }, lines: [], biz: { country: '', kind: '', name: '' } };
  const k = op.kind;
  if (k === 'taxAnswer') {   // the first question: yes turns the planner on (it still asks you to confirm before it shows numbers), no remembers the answer
    if (op.enabled) { if (m.currency !== 'EUR') err('tax_eur'); m.tax = cleanTax({ ...(m.tax ?? {}), enabled: true }); } else m.tax = cleanTax({ ...(m.tax ?? {}), enabled: false });
    return m;
  }
  if (!m.tax) err('tax_off');
  const t = m.tax;
  switch (k) {
    case 'taxOff': t.enabled = false; return m;
    case 'taxOn': { if (m.currency !== 'EUR') err('tax_eur'); if (!t.done) err('tax_off'); t.enabled = true; return m; }   // turn it on again exactly as it was: the setup, values, sources, balance and batches are kept                       // switch the planner off; what you entered stays
    case 'taxErase': m.tax = null; return m;                          // remove the planner's own settings (the lines in the Tracker stay)
    case 'taxSetup': { if (m.currency !== 'EUR') err('tax_eur'); t.mode = op.mode === 'manual' ? 'manual' : 'pack'; t.profile = cleanProfile(op.profile); t.enabled = true; t.done = true; return m; }
    case 'taxConsent': t.consent = op.yes ? { year: today.slice(0, 4), pack: PACK_ID, at: today } : null; return m;
    case 'taxVal': { if (!keyOk(op.key)) err('bad_item'); if (op.value === null || op.value === '' || op.value === undefined) delete t.vals[op.key]; else t.vals[op.key] = parseVal(op.key, op.value); return m; }
    case 'taxValsClear': t.vals = {}; return m;
    case 'taxSource': {
      const i = op.id ? t.sources.findIndex((s) => s.id === op.id) : -1; if (op.id && i < 0) err('not_found');
      let s; try { s = cleanSource(op.item, i >= 0 ? t.sources[i] : null); } catch { err('empty'); }
      if (i >= 0) t.sources[i] = s; else { if (t.sources.length >= MAX_SOURCES) err('money_full'); t.sources.push(s); }
      return m;
    }
    case 'taxSourceDelete': t.sources = t.sources.filter((s) => s.id !== op.id); return m;
    case 'taxHold': {
      if (op.fromFluctuation) { if (!m.fl.balance) err('not_found'); t.hold = { amount: m.fl.balance.amount, date: m.fl.balance.date }; return m; }
      const date = op.date ? (dayOk(op.date) ? op.date : err('bad_date')) : today, a = toCents(op.amount);
      if (Math.abs(a) > MAX_VAL) err('bad_amount'); t.hold = { amount: a, date }; return m;
    }
    case 'taxHoldClear': t.hold = null; return m;
    case 'taxKeep': { const a = toCents(op.amount || '0'); if (a < 0 || a > MAX_VAL) err('bad_amount'); t.keep = a; return m; }
    case 'taxBulk': { const r = bulkRun(m, op, today); if (!r.counts.add) err('already_there'); return r.m; }
    case 'taxBatchUndo': {
      const b = t.batches.find((x) => x.id === op.id); if (!b) err('not_found');
      m.tr.lines = m.tr.lines.filter((x) => x.tax?.batch !== op.id); t.batches = t.batches.filter((x) => x.id !== op.id);
      if (t.last && t.last.at === b.at && t.last.what === b.what && t.last.n === b.n) t.last = t.batches[0] ? { at: t.batches[0].at, n: t.batches[0].n, total: t.batches[0].total, what: t.batches[0].what, src: t.batches[0].src } : null;
      return m;
    }
    default: err('unknown_action');
  }
}
