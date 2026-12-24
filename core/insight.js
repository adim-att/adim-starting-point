// Adim Starting Point: insight. Pure functions over the user's OWN data. No network, no AI, no dependencies.
// Everything here only reads: it never changes the data. The window shows the answers and says in plain words why.
// The advice is advice. Nothing in this file blocks, hides or forbids anything.
import { compute, round1 } from './formula.js';
import { plainText } from './richtext.js';
import { M, MN } from './msg.js';

export const DEFAULT_EVERY = { family: 14, near: 30, online: 60 };   // how often to be in touch, in days, when the person has no rhythm of their own
export const LIMITS = { manyOpenForOthers: 7, tightHeadroom: 10, balanceDays: 30, leverageStep: 10 };
const MARK_W = { veryHigh: 4, high: 3, today: 3, ongoing: 1 };
const DAY = 86400000;
const isOpen = (t) => t.state === 'open' || t.state === 'partly';
const purposeOf = (t) => (t.pillar === 'goals' ? t.purpose ?? 'me' : 'me');   // "for others" exists only in Goals
const pad = (n) => String(n).padStart(2, '0');
const localIso = (now) => { const d = new Date(now); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dayMs = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };

/** A tag as it is compared: lower case, one space between words, and a plural "s" taken off ("laptops" matches "laptop"). */
export function normTag(s) {
  let t = String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) t = t.slice(0, -1);
  return t;
}
const tagSet = (arr) => new Map((arr ?? []).map((x) => [normTag(x), x]));
const shared = (a, b) => { const A = tagSet(a), B = tagSet(b); return [...A.keys()].filter((k) => B.has(k)).map((k) => A.get(k)); };

/** The level under which advice starts to say "careful" for an ability: the formula's own urgent thresholds. The user can change each one. */
export function defaultFloor(def, col) {
  const c = typeof col === 'string' ? def.columns.find((x) => x.id === col) : col;
  if (!c) return 40;
  return c.primary ? def.markers.myselfVeryHighBelow : c.critical ? def.markers.criticalVeryHighBelow : def.markers.nonCriticalHighBelow;
}
export const floorsOf = (def, data) => Object.fromEntries(def.columns.map((c) => {
  const own = data.settings?.give?.floors?.[c.id];
  return [c.id, Number.isFinite(+own) && own !== null ? Math.min(100, Math.max(0, +own)) : defaultFloor(def, c)];
}));

/** The to-dos that are worth doing next: open, not waiting for something, not a parent whose sub-items are still open. Each comes with the reasons. */
export function nextSteps(v, limit = 5) {
  const all = v.todos, byParent = new Map();
  for (const t of all) if (t.parent) (byParent.get(t.parent) ?? byParent.set(t.parent, []).get(t.parent)).push(t);
  const waiting = new Map();                                   // blocker id -> the to-dos that wait directly for it
  for (const t of all) if (t.blockedBy && isOpen(t)) (waiting.get(t.blockedBy) ?? waiting.set(t.blockedBy, []).get(t.blockedBy)).push(t.id);
  const unblocks = (id) => { const seen = new Set(), q = [...(waiting.get(id) ?? [])]; while (q.length) { const x = q.pop(); if (seen.has(x) || x === id) continue; seen.add(x); q.push(...(waiting.get(x) ?? [])); } return seen.size; };
  const ranked = [];
  all.forEach((t, i) => {
    if (!isOpen(t) || t.unattainable || t.blocked) return;
    if ((byParent.get(t.id) ?? []).some(isOpen)) return;     // its sub-items come first
    const reasons = []; let score = 0;
    const mk = MARK_W[t.marker] ?? 0;
    if (mk) { score += mk; reasons.push(t.marker === 'veryHigh' ? M('Very High priority') : t.marker === 'high' ? M('High priority') : t.marker === 'today' ? M('Marked for today') : M('Ongoing')); }
    const di = t.dueInfo;
    if (di?.status === 'overdue') { score += 4 + Math.min(2, Math.floor(-di.days / 7)); reasons.push(MN('overdue by {n} day', 'overdue by {n} days', -di.days)); }
    else if (di?.status === 'today') { score += 3; reasons.push(M('due today')); }
    else if (di?.status === 'soon') { score += 2; reasons.push(MN('due in {n} day', 'due in {n} days', di.days)); }
    const u = unblocks(t.id);
    if (u) { score += 2 * Math.min(u, 3); reasons.push(MN('unblocks {n} other to-do', 'unblocks {n} other to-dos', u)); }
    if (t.conflicts) { score -= 3; reasons.push(M('conflicts with one of your principles')); }
    ranked.push({ id: t.id, text: plainText(t.text).replace(/\s+/g, ' '), score, reasons, column: t.column ?? null, purpose: purposeOf(t), circle: t.circle ?? null, personId: t.personId ?? null, order: i });
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.slice(0, limit).map(({ order, ...r }) => r);
}

/** What happens to the overall numbers if one ability gets a bit better? The one with the biggest effect is the bottleneck. Also: which abilities are held back by another one. */
export function leverage(v) {
  const def = v.def, base = v.computed, step = LIMITS.leverageStep, name = Object.fromEntries(def.columns.map((c) => [c.id, c.name]));
  const rows = def.columns.map((c) => {
    const ratings = structuredClone(v.data.ratings), r = ratings[c.id] ?? { status: 0, prospect: 0 };
    r.status = Math.min(100, r.status + step); r.prospect = Math.min(100, r.prospect + step); ratings[c.id] = r;
    const after = compute(def, ratings, { careerShare: v.careerShare });
    const gain = ((after.overall.status - base.overall.status) + (after.overall.prospect - base.overall.prospect)) / 2;
    return { id: c.id, name: c.name, gain: round1(gain), effective: round1(base.effective[c.id].status), feeds: def.links.filter((l) => l.from === c.id).map((l) => name[l.to]) };
  });
  rows.sort((a, b) => b.gain - a.gain || a.effective - b.effective);
  const first = base.warning.active ? { id: base.warning.column, name: name[base.warning.column], why: base.warning.message } : (rows[0]?.gain > 0 ? { id: rows[0].id, name: rows[0].name, why: M('A {step}-point improvement here raises your overall numbers the most (about {gain} points).', { step, gain: rows[0].gain }) } : null);
  const heldBack = [];
  for (const c of def.columns) {
    const own = v.data.ratings[c.id]?.status ?? 0, eff = base.effective[c.id].status, lost = own - eff;
    if (lost >= 1) heldBack.push({ id: c.id, name: c.name, lost: round1(lost), by: def.links.filter((l) => l.to === c.id && base.effective[l.from].status < own).map((l) => name[l.from]) });
  }
  heldBack.sort((a, b) => b.lost - a.lost);
  return { step, first, rows, heldBack };
}

/** What was finished and what is open, for yourself and for others, over the last days. Only information: there is no score and nobody is ranked. */
export function balance(data, now, days = LIMITS.balanceDays) {
  const since = now - days * DAY, zero = () => ({ me: 0, others: 0, both: 0 });
  const done = zero(), open = zero(), circ = { family: { done: 0, open: 0 }, near: { done: 0, open: 0 }, online: { done: 0, open: 0 }, unset: { done: 0, open: 0 } };
  for (const t of data.todos) {
    const p = purposeOf(t), isDone = t.state === 'done' && t.done >= since, isO = isOpen(t) && !t.unattainable;
    if (isDone) done[p]++; if (isO) open[p]++;
    if (p !== 'me') { const k = t.circle && circ[t.circle] ? t.circle : 'unset'; if (isDone) circ[k].done++; if (isO) circ[k].open++; }
  }
  const total = done.me + done.others + done.both;
  return { days, done, open, byCircle: circ, othersShare: total ? Math.round(((done.others + done.both) / total) * 100) : null };
}

/** Advice about how much more you can take on for others, from your own floors. It never blocks anything. */
export function capacity(v, data) {
  const def = v.def, floors = floorsOf(def, data);
  const cols = def.columns.map((c) => { const s = v.computed.effective[c.id].status; return { id: c.id, name: c.name, status: round1(s), floor: floors[c.id], headroom: round1(s - floors[c.id]) }; });
  const mine = v.todos.filter((t) => purposeOf(t) !== 'me' && isOpen(t) && !t.unattainable);
  const openOthers = mine.length, overdueOthers = mine.filter((t) => t.dueInfo?.status === 'overdue').length;
  const reasons = []; let level = 'comfortable';
  if (v.computed.warning.active) { level = 'pause'; reasons.push(M('Myself is below its warning level. The formula says to look after that first, before taking on more for others.')); }
  const below = cols.filter((c) => c.headroom < 0 && c.id !== v.computed.warning.column);
  for (const c of below) { if (level === 'comfortable') level = 'careful'; reasons.push(M('{name} ({status}) is below your floor of {floor}.', { name: M(c.name), status: c.status, floor: c.floor })); }
  const tight = cols.filter((c) => c.headroom >= 0 && c.headroom < LIMITS.tightHeadroom && c.id !== v.computed.warning.column);
  for (const c of tight) { if (level === 'comfortable') level = 'careful'; reasons.push(M('{name} ({status}) is only {headroom} above your floor of {floor}.', { name: M(c.name), status: c.status, headroom: c.headroom, floor: c.floor })); }
  if (level !== 'comfortable' && openOthers >= LIMITS.manyOpenForOthers) reasons.push(M('You already have {n} open to-dos for others. Finishing or moving some may help more than adding new ones.', { n: openOthers }));
  if (overdueOthers) reasons.push(MN('{n} to-do for others is overdue. It is kinder to the other person to say so early if you cannot do it.', '{n} to-dos for others are overdue. It is kinder to the other person to say so early if you cannot do it.', overdueOthers));
  const headline = level === 'pause' ? M('Look after yourself first') : level === 'careful' ? M('Be careful about taking on more') : M('You have room to help');
  if (level === 'comfortable') reasons.push(openOthers ? MN('All your abilities are comfortably above your floors, and you have {n} open to-do for others.', 'All your abilities are comfortably above your floors, and you have {n} open to-dos for others.', openOthers) : M('All your abilities are comfortably above your floors, and nothing is planned for others yet.'));
  return { level, headline, reasons, columns: cols, openOthers, overdueOthers, advisory: M('This is advice only. Nothing is blocked.') };
}

/** Who is due to hear from you. A person without a last contact counts from the day they were added. */
export function rhythm(data, now) {
  const today = dayMs(localIso(now));
  const rows = (data.people ?? []).map((p) => {
    const base = p.last ?? localIso(p.created ?? now), since = Math.round((today - dayMs(base)) / DAY), every = p.every ?? DEFAULT_EVERY[p.circle] ?? 30;
    return { id: p.id, name: p.name, circle: p.circle, never: !p.last, since, every, overdueBy: since - every, due: since >= every };
  });
  rows.sort((a, b) => b.overdueBy - a.overdueBy || a.name.localeCompare(b.name));
  return rows;
}

/** Matches between what you can give and what people need, from your own notes. Introductions are only suggestions: ask both people before you share what one of them needs. */
export function matches(data, cap = 10) {
  const people = data.people ?? [], me = data.profile ?? { offers: [], needs: [] };
  const canHelp = [], canHelpMe = [], introductions = [];
  for (const p of people) {
    const a = shared(me.offers, p.needs), b = shared(p.offers, me.needs);
    if (a.length) canHelp.push({ personId: p.id, name: p.name, tags: a });
    if (b.length) canHelpMe.push({ personId: p.id, name: p.name, tags: b });
  }
  for (const needy of people) for (const giver of people) {
    if (needy.id === giver.id) continue;
    const t = shared(needy.needs, giver.offers);
    if (t.length) introductions.push({ needId: needy.id, needName: needy.name, offerId: giver.id, offerName: giver.name, tags: t });
  }
  introductions.sort((a, b) => b.tags.length - a.tags.length || a.needName.localeCompare(b.needName));
  const by = (a, b) => b.tags.length - a.tags.length || a.name.localeCompare(b.name);
  return { canHelp: canHelp.sort(by).slice(0, cap), canHelpMe: canHelpMe.sort(by).slice(0, cap), introductions: introductions.slice(0, cap) };
}

/** Everything the Insight screen shows. v is the result of view(). */
export function insight(v, now = Date.now()) {
  const data = v.data;
  return { next: nextSteps(v), leverage: leverage(v), balance: balance(data, now), capacity: capacity(v, data), rhythm: rhythm(data, now), matches: matches(data), floors: floorsOf(v.def, data) };
}
