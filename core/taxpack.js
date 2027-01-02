// The Lithuania rule pack for the Tax planner (0.14.0): every number the planner may use for a person who works in Lithuania under an individual activity certificate
// ("individuali veikla pagal pažymą"). It is plain data, so that the numbers, their sources and the dates are in ONE place, easy to check and to update.
//
// Each value says whether it was checked against an official source ("verified") or still needs a person to confirm it ("confirm"), and which official pages it comes from.
// The planner shows this next to every number. A person may change any value (their own value then wins). Nothing here is fetched from the internet.
//
// HOW TO UPDATE (the checklist is TAX-PLANNER-LAW-WATCH.md, kept with the maintainer notes):
//   1. open each source below, 2. compare the value, 3. change `v`, `status` and `checked`, 4. change PACK.checked and PACK.validUntil, 5. change PACK.id (every person is then asked again to confirm),
//   6. run  node tools/taxpack-check.mjs  and  npm test.
import { K } from './msg.js';

export const PACK_ID = 'lt-certificate-2027-01';
export const PACK_CHECKED = '2027-01-02';      // the day the values were last compared with the official pages
export const PACK_VALID_UNTIL = '2027-12-31';  // after this day the pack is not used any more: the planner goes back to "your own values" and says so
export const PACK_FIRST_YEAR = 2026;        // the rules in the pack are for income from this year on. Earlier years had other rates and limits, so they are never estimated
export const PACK_REVIEW_DAYS = 120;           // after this many days the planner asks you to check the pages again (a notice, the numbers stay)

/** Official pages. `url` is empty when only the title of the document is known: search for it on the site named in `site`. */
export const SOURCES = {
  vmi_exp: { site: 'vmi.lt', url: 'https://www.vmi.lt/evmi/en/kokias-i%C5%A1laidas-ir-kokia-tvarka-galite-atimti-i%C5%A1-individualios-veiklos-pajam%C5%B3-', title: K("State Tax Inspectorate (VMI): deducting expenses, individual activity under a certificate") },
  vmi_rates: { site: 'vmi.lt', url: 'https://www.vmi.lt/evmi/kokius-mokes%C4%8Dius-reikia-mok%C4%97ti-', title: K("State Tax Inspectorate (VMI): which taxes you pay (income tax rates and limits)") },
  vmi_pdf: { site: 'vmi.lt', url: '', title: K("VMI guide: Taxation of the income of permanent residents of Lithuania from 2026-01-01 (PDF)") },
  sodra_rates: { site: 'sodra.lt', url: 'https://www.sodra.lt', title: K("Sodra: insurance contributions of self-employed people") },
  vdu_law: { site: 'e-seimas.lrs.lt', url: '', title: K("Law approving the indicators of the State Social Insurance Fund budget for 2026, article 4 (VDU)") },
  wage_decree: { site: 'e-seimas.lrs.lt', url: 'https://e-seimas.lrs.lt/portal/legalAct/lt/TAD/be209fe1753d11f1a305c23ba1643967', title: K("Government decree No. 509 of 1 July 2026: minimum monthly wage from 2027") },
  vmi_vat: { site: 'vmi.lt', url: 'https://www.vmi.lt', title: K("VMI: value added tax (registration limit, returns, deadlines)") },
  sodra_law: { site: 'sodra.lt', url: '', title: K("Law on State Social Insurance, article 11 (who is exempt from contributions)") },
};

/** The four groups of values that a person must confirm. `group` on a value points to one of these. */
export const GROUPS = {
  ceiling: K("The 2027 contribution ceiling (it depends on the 2027 VDU)"),
  exemptions: K("The conditions for not paying, or paying less, Sodra contributions"),
  base: K("What the income tax limits of 20,000 and 42,500 euros are measured on"),
  vat_change: K("How VAT turnover is counted from 1 January 2027 (a change that was proposed)"),
};

const V = (v, src, extra = {}) => ({ v, status: 'verified', src, ...extra });
const C = (v, group, src, extra = {}) => ({ v, status: 'confirm', group, src, ...extra });

/** Values that do not depend on the year. unit: pct, eur (cents), n (a number), bool, choice. */
export const VALUES = {
  flatPct: { label: K("Flat deduction instead of documented expenses (percent of income)"), unit: 'pct', ...V(30, ['vmi_exp']) },
  gpmLow: { label: K("Income tax rate on a small profit (percent)"), unit: 'pct', ...V(5, ['vmi_rates', 'vmi_pdf']) },
  gpmHigh: { label: K("Normal income tax rate (percent)"), unit: 'pct', ...V(20, ['vmi_rates', 'vmi_pdf']) },
  limit1: { label: K("Profit up to which the low rate applies"), unit: 'eur', ...V(2000000, ['vmi_rates', 'vmi_pdf']) },
  limit2: { label: K("Profit above which the normal rate applies fully"), unit: 'eur', ...V(4250000, ['vmi_rates', 'vmi_pdf']) },
  limitBase: { label: K("The limits are measured on"), unit: 'choice', choices: [['profit', K("Profit (income minus expenses)")], ['income', K("Income")]], ...C('profit', 'base', ['vmi_rates'], { note: K("The tax office page says profit. The text of the law says income. Confirm with the VMI calculator. The planner shows both results.") }) },
  band2Pct: { label: K("Income tax rate above 36 VDU of total income (percent)"), unit: 'pct', ...V(25, ['vmi_pdf']) },
  band3Pct: { label: K("Income tax rate above 60 VDU of total income (percent)"), unit: 'pct', ...V(32, ['vmi_pdf']) },
  band2Vdu: { label: K("First higher band starts at (VDU)"), unit: 'n', ...V(36, ['vmi_pdf']) },
  band3Vdu: { label: K("Second higher band starts at (VDU)"), unit: 'n', ...V(60, ['vmi_pdf']) },
  vsdPct: { label: K("Pension insurance (VSD) rate (percent)"), unit: 'pct', ...V(12.52, ['vmi_pdf', 'sodra_rates'], { note: K("Rests on the VMI guide. Sodra's own table could not be read.") }) },
  vsdExtra: { label: K("Extra pension contribution if you save in a second pension pillar (percentage points)"), unit: 'pct', ...V(3, ['vmi_pdf']) },
  psdPct: { label: K("Health insurance (PSD) rate (percent)"), unit: 'pct', ...V(6.98, ['vmi_pdf', 'sodra_rates']) },
  baseShare: { label: K("Share of your taxable income that the contributions are calculated on (percent)"), unit: 'pct', ...V(90, ['vmi_pdf'], { note: K("Rests on the VMI guide only.") }) },
  ceilingVdu: { label: K("Contribution ceiling (VDU)"), unit: 'n', ...V(43, ['sodra_rates']) },
  psdCeiling: { label: K("The ceiling also applies to health insurance (PSD)"), unit: 'bool', ...C(false, 'ceiling', ['sodra_rates'], { note: K("The planner applies the ceiling to pension insurance (VSD) only. Confirm with Sodra.") }) },
  gpmDeadline: { label: K("Income tax and contributions are due on (month-day; moved to the next working day)"), unit: 'text', ...V('05-01', ['vmi_pdf', 'vmi_rates'], { note: K("For income of 2026 the day is 3 May 2027, because 1 May is a holiday and 2 May is a Sunday.") }) },
  vatThreshold: { label: K("VAT registration limit (turnover in a calendar year)"), unit: 'eur', ...V(4500000, ['vmi_vat']) },
  vatStd: { label: K("Standard VAT rate (percent)"), unit: 'pct', ...V(21, ['vmi_vat']) },
  vatMonths: { label: K("VAT return period (months: 1, 3 or 6)"), unit: 'n', ...V(6, ['vmi_vat'], { note: K("Registered VAT payers file half-yearly by default. Change it if yours is different.") }) },
  vatDay: { label: K("VAT return and payment are due on this day of the next month"), unit: 'n', ...V(25, ['vmi_vat']) },
  countDom: { label: K("Sales in Lithuania count towards the VAT limit"), unit: 'bool', ...C(true, 'vat_change', ['vmi_vat']) },
  countB2c: { label: K("Sales to consumers in other EU countries count towards the VAT limit"), unit: 'bool', ...C(true, 'vat_change', ['vmi_vat']) },
  countB2b: { label: K("Services to EU businesses (reverse charge) count towards the VAT limit"), unit: 'bool', ...C(false, 'vat_change', ['vmi_vat']) },
  countNon: { label: K("Sales to customers outside the EU count towards the VAT limit"), unit: 'bool', ...C(false, 'vat_change', ['vmi_vat']) },
  countExempt: { label: K("VAT-exempt sales count towards the VAT limit"), unit: 'bool', ...C(false, 'vat_change', ['vmi_vat']) },
};

/** Values that change every year (key.YYYY). Amounts are cents. */
export const YEARLY = {
  vdu: { label: K("Average monthly wage used by the state (VDU)"), unit: 'eur', years: {
    2026: V(231215, ['vdu_law']),
    2027: C(252215, 'ceiling', ['vdu_law'], { note: K("The figure came from an unofficial answer. No law text was opened.") }) } },
  minWage: { label: K("Minimum monthly wage (used for the minimum health insurance)"), unit: 'eur', years: {
    2026: V(115300, ['sodra_rates']),
    2027: V(124500, ['wage_decree']) } },
};

/** Things that were found but are not turned into numbers: the person decides. They are listed with the exemption question in the setup. */
export const EXEMPTIONS = [
  { text: K("The first year of self-employment"), status: 'confirm', group: 'exemptions', src: ['sodra_law'] },
  { text: K("People who draw a pension"), status: 'confirm', group: 'exemptions', src: ['sodra_law'] },
  { text: K("People whose health insurance is paid by the state or another way"), status: 'confirm', group: 'exemptions', src: ['sodra_law'] },
];

export const VALUE_KEYS = Object.keys(VALUES);
export const YEARLY_KEYS = Object.keys(YEARLY);

/** 'ok', 'review' (the pack is older than PACK_REVIEW_DAYS) or 'expired' (after PACK_VALID_UNTIL: the pack is not used). */
export function packState(today) {
  if (today > PACK_VALID_UNTIL) return 'expired';
  const days = (Date.parse(today) - Date.parse(PACK_CHECKED)) / 86400000;
  return days > PACK_REVIEW_DAYS ? 'review' : 'ok';
}

/** The pack value for a key (and a year for yearly keys), or null. */
export function packValue(key, year) {
  if (VALUES[key]) return VALUES[key];
  const y = YEARLY[key]?.years?.[year];
  return y ? { ...YEARLY[key], ...y } : null;
}
