// The user's data and the actions that change it. Pure: every action takes the state and returns a new one.
import { compute } from './formula.js';
import { moneyAct } from './taxlt.js';
import { cleanEvent, calOf, emptyCalendar, mergeCalendar, dayNum, dayStr, minOf, fromMin, MAX_EVENTS } from './calendar.js';

export const MARKERS = ['veryHigh', 'high', 'ongoing', 'today'];
export const STATES = ['open', 'partly', 'done', 'failed'];   // failed: tried, and it cannot be done. It leaves the Board and the Today list, and never counts as finished.
const closed = (t) => t.state === 'done' || t.state === 'failed';
export const DATA_VERSION = 6;   // 2: the calendar (data.calendar). 3: purpose and circles, the people list, the giving floors (data.people, data.profile, settings.give). 4: "also helps" columns on a to-do (todo.also) and the activity log (data.log has more kinds). 5: Money (data.money, settings.syncMoney). 6: the Tax planner for Lithuania (money.tax, and an optional tax part on a Tracker line)
export const PURPOSES = ['me', 'others', 'both'];            // who a to-do is for
export const CIRCLES = ['family', 'near', 'online'];         // family and relatives, people near you (neighbours, friends, colleagues), people you reach online
export const MAX_PEOPLE = 500, MAX_TAGS = 20, MAX_TAG = 40;
export const DUE_KINDS = ['before', 'by', 'on'];
export const MAX_ALSO = 6, MAX_LOG = 1000;   // other columns one to-do may also help; entries kept in the log
export const MAX_TEXT = 8000, MAX_NOTES = 20000, MAX_PINNED = 5; // long enough to paste a script or a list of commands
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
const clamp = (n, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, Number.isFinite(+n) ? +n : lo));
const str = (s, max = 500) => String(s ?? '').slice(0, max);
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);

/** A date for a to-do: 'YYYY', 'YYYY-MM' or 'YYYY-MM-DD' (year, month, day: you choose how exact). Returns the clean value or null. */
export function cleanDate(d) {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(String(d ?? '').trim());
  if (!m) return null;
  const y = +m[1], mo = m[2] ? +m[2] : null, da = m[3] ? +m[3] : null;
  if (y < 1900 || y > 2200 || (mo !== null && (mo < 1 || mo > 12))) return null;
  if (da !== null && (da < 1 || da > new Date(Date.UTC(y, mo, 0)).getUTCDate())) return null;
  return m[1] + (mo ? '-' + m[2] : '') + (da ? '-' + m[3] : '');
}
/** {kind:'before'|'by'|'on', date} or null. Throws Error('bad_date') when something is given but wrong. */
export function cleanDue(d) {
  if (d == null || d === '' || d.date === '' || d.date == null) return null;
  const date = cleanDate(d.date);
  if (!date || !DUE_KINDS.includes(d.kind)) throw new Error('bad_date');
  return { kind: d.kind, date };
}
const localDay = (t) => { const x = new Date(t); return Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()); };
const DAYMS = 86400000;
/** How far away a date is, counted in whole days from today (your local calendar day). */
export function dueInfo(due, now = Date.now()) {
  if (!due) return null;
  const [y, mo, da] = due.date.split('-').map(Number);
  const start = Date.UTC(y, (mo ?? 1) - 1, da ?? 1), end = da ? start : mo ? Date.UTC(y, mo, 0) : Date.UTC(y, 11, 31);
  const today = localDay(now);
  const target = due.kind === 'on' ? start : end;      // "before" and "by": the last day counts; "on": the first day counts
  let days = Math.round((target - today) / DAYMS);
  if (due.kind === 'on' && today >= start && today <= end) days = 0; // "on September 2027" is due all through September
  const status = days < 0 ? 'overdue' : days === 0 ? 'today' : days <= 14 ? 'soon' : 'later';
  return { kind: due.kind, date: due.date, days, status };
}

/** A list of short labels (what someone needs or can give). Takes an array or text separated by commas or lines. Lower case, no repeats, at most MAX_TAGS. */
export function cleanTags(v) {
  const raw = Array.isArray(v) ? v : String(v ?? '').split(/[,;\n]/);
  const out = [];
  for (const x of raw) { const t = String(x ?? '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, MAX_TAG); if (t && !out.includes(t)) out.push(t); if (out.length >= MAX_TAGS) break; }
  return out;
}
const fullDay = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d ?? '')); return m && cleanDate(d) ? String(d) : null; };
const localIso = (t) => { const d = new Date(t), p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
/** One person from the user's own list. Only what is needed: a name, a circle, what they need and can give, how to reach them, a note. */
export function cleanPerson(raw, now, old = null) {
  const r = raw ?? {};
  const name = str(r.name, 80).replace(/\s+/g, ' ').trim(); if (!name) throw new Error('empty');
  if (r.circle != null && !CIRCLES.includes(r.circle)) throw new Error('bad_circle');
  let every = r.every === '' || r.every == null ? null : Math.round(+r.every);
  if (every !== null && !(every >= 1 && every <= 365)) throw new Error('bad_rhythm');
  const last = r.last ? fullDay(r.last) : null; if (r.last && !last) throw new Error('bad_date');
  return { id: old?.id ?? uid(), name, circle: r.circle ?? old?.circle ?? 'near', needs: cleanTags(r.needs ?? old?.needs), offers: cleanTags(r.offers ?? old?.offers),
    reach: str(r.reach ?? old?.reach, 200).trim(), note: str(r.note ?? old?.note, 2000), last, every, created: old?.created ?? now };
}

export function newData(def, now = Date.now()) {
  const ratings = {};
  for (const c of def.columns) ratings[c.id] = { status: 50, prospect: 50 };
  return {
    dataVersion: DATA_VERSION, structureVersion: def.structureVersion, created: now,
    ratings, todos: [], principles: [], notes: [], log: [], calendar: emptyCalendar(), people: [], profile: { offers: [], needs: [] }, money: null,
    settings: { overrides: { weights: {}, dependencies: {}, markers: {}, warningBelow: null }, day: { date: isoDay(now), careerShare: null, resolved: false }, give: { floors: {} }, syncPeople: false, syncMoney: false },
  };
}

/** Move one item of data[key] up or down by one place within its group, or onto the place of another item (a.to). */
function reorder(data, key, a, group) {
  const arr = data[key], i = arr.findIndex((x) => x.id === a.id); if (i < 0) throw new Error('not_found');
  const g = group(arr[i]);
  let j = -1;
  if (a.to) { j = arr.findIndex((x) => x.id === a.to); if (j < 0) throw new Error('not_found'); if (group(arr[j]) !== g) return data; }
  else if (a.dir === -1 || a.dir === 1) { for (let k = i + a.dir; k >= 0 && k < arr.length; k += a.dir) if (group(arr[k]) === g) { j = k; break; } if (j < 0) return data; }
  else throw new Error('bad_order');
  const [item] = arr.splice(i, 1); arr.splice(j, 0, item); return data;
}

/** The definition with the user's own overrides applied. */
export function effectiveDef(def, data) {
  const o = data.settings.overrides, d = structuredClone(def);
  for (const c of d.columns) if (o.weights[c.id] != null) c.weight = clamp(o.weights[c.id]);
  for (const l of d.links) { const v = o.dependencies[l.from + '>' + l.to]; if (v != null) l.dependency = clamp(v, 0, 1); }
  for (const k of Object.keys(d.markers)) if (o.markers[k] != null) d.markers[k] = clamp(o.markers[k]);
  if (o.warningBelow != null) d.warning.below = clamp(o.warningBelow);
  return d;
}

export function defaultCareerShare(def, now) {
  const dow = new Date(now).getUTCDay();
  return dow === 0 || dow === 6 ? 0 : def.time.workingCareerShare;
}

/** The Abilities columns in the order the user arranged them. Default: Myself first, then the order of the definition. */
export function columnOrder(def, data) {
  const saved = Array.isArray(data.settings.columnOrder) ? data.settings.columnOrder : null;
  const base = [...def.columns].sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0)).map((c) => c.id);
  if (!saved) return base;
  const ids = new Set(base), out = saved.filter((id, i) => ids.has(id) && saved.indexOf(id) === i);
  return [...out, ...base.filter((id) => !out.includes(id))];
}

/** Everything the screens need, computed fresh from the data. */
export function view(def, data, now = Date.now()) {
  const d = effectiveDef(def, data);
  const share = data.settings.day.careerShare ?? defaultCareerShare(d, now);
  const r = compute(d, data.ratings, { careerShare: share });
  const doneIds = new Set(data.todos.filter((t) => t.state === 'done').map((t) => t.id));
  const todos = data.todos.map((t) => {
    const also = t.parent ? [] : (t.also ?? []).filter((c) => c !== t.column && r.markers[c] !== undefined);
    const mrank = (m) => (m === 'veryHigh' ? 2 : m === 'high' ? 1 : 0);
    // a to-do that also helps another column gets the more urgent of the markers its columns suggest
    const suggested = [t.column, ...also].filter(Boolean).map((c) => r.markers[c]).sort((a, b) => mrank(b) - mrank(a))[0] ?? null;
    const blocked = !!t.blockedBy && !doneIds.has(t.blockedBy) && data.todos.some((x) => x.id === t.blockedBy);
    const marker = t.marker ?? suggested;
    const pinned = r.warning.active && (t.column === d.warning.column || also.includes(d.warning.column)) && !closed(t);
    const conflicts = Object.values(t.fit ?? {}).includes('conflicts');
    const linkedNotes = ['veryHigh', 'high', 'today'].includes(marker)
      ? data.notes.filter((n) => (n.todoId && n.todoId === t.id) || (n.columnId && n.columnId === t.column)) : [];
    const kids = data.todos.filter((x) => x.parent === t.id);
    const forOthers = t.pillar === 'goals';   // "for others" exists only in Goals: Abilities and Principles are strictly for yourself
    return { ...t, purpose: forOthers ? t.purpose ?? 'me' : 'me', circle: forOthers ? t.circle ?? null : null, personId: forOthers ? t.personId ?? null : null, due: t.due ?? null, dueInfo: closed(t) ? null : dueInfo(t.due, now), marker, manualMarker: t.marker ?? null, suggested, blocked, pinned, conflicts, linkedNotes,
      also, depth: depthOf(data.todos, t), childCount: kids.length, childrenDone: kids.filter((k) => k.state === 'done').length };
  });
  return { def: d, data, computed: r, careerShare: share, todos, day: data.settings.day, now, columnOrder: columnOrder(d, data) };
}

const find = (arr, id) => arr.find((x) => x.id === id);
export const MAX_DEPTH = 5; // up to 5 levels of sub-items under a top-level to-do
const depthOf = (todos, t) => { let d = 0, c = t; while (c?.parent && d < 20) { c = todos.find((x) => x.id === c.parent); d++; } return d; };
const childrenOf = (todos, id) => todos.filter((x) => x.parent === id);
const subtree = (todos, id) => { const out = [], walk = (i) => { for (const c of childrenOf(todos, i)) { out.push(c.id); walk(c.id); } }; walk(id); return out; };
const height = (todos, id) => { const k = childrenOf(todos, id); return k.length ? 1 + Math.max(...k.map((c) => height(todos, c.id))) : 0; };
const logAdd = (data, entry, now) => {
  data.log.unshift({ id: uid(), ts: now, undone: false, ...entry });
  // Keep the log a sensible size: drop the oldest plain activity first, a rating change that can still be undone last.
  while (data.log.length > MAX_LOG) { let i = data.log.length - 1; while (i > 0 && data.log[i].kind === 'impact' && !data.log[i].undone) i--; data.log.splice(i, 1); }
};
const clip = (s, n = 160) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
/** The other columns a to-do also helps: only Abilities columns, no repeats, never the main column, and only on a top-level Abilities to-do. */
export function cleanAlso(list, colIds, t) {
  if (!t || t.pillar !== 'abilities' || t.parent || !t.column) return [];
  const out = [];
  for (const id of Array.isArray(list) ? list : []) if (colIds.has(id) && id !== t.column && !out.includes(id)) out.push(id);
  return out.slice(0, MAX_ALSO);
}
const note = (data, kind, t, now, extra = {}) => logAdd(data, { kind, todoId: t.id, text: clip(t.text), pillar: t.pillar, column: t.column ?? null, ...extra }, now);

/** Apply one action. Returns the new data. Throws Error(code) for bad input. */
export function apply(def, data0, action, now = Date.now()) {
  const data = structuredClone(data0);
  if (!data.calendar || !Array.isArray(data.calendar.events)) data.calendar = emptyCalendar();
  if (!Array.isArray(data.calendar.deleted)) data.calendar.deleted = [];
  if (!Array.isArray(data.people)) data.people = [];                                                   // data from a version before the people list
  if (!data.profile || typeof data.profile !== 'object') data.profile = { offers: [], needs: [] };
  if (data.money === undefined) data.money = null;                                                       // data from a version before Money
  for (const t of data.todos) if (t.pillar !== 'goals' && (t.purpose && t.purpose !== 'me' || t.circle || t.personId)) { t.purpose = 'me'; t.circle = null; t.personId = null; }   // "for others" belongs in Goals only
  const colIds = new Set(def.columns.map((c) => c.id));
  const pillars = new Set(def.pillars.map((p) => p.id));
  const a = action;
  switch (a.type) {
    case 'setRating': {
      if (!colIds.has(a.column)) throw new Error('bad_column');
      const r = data.ratings[a.column];
      const before = {}, after = {};
      for (const f of ['status', 'prospect']) if (a[f] != null) { before[f] = r[f]; r[f] = clamp(a[f]); after[f] = r[f]; }
      if (Object.keys(before).some((f) => before[f] !== after[f])) {
        const last = data.log[0];
        if (last && last.kind === 'rating' && last.column === a.column && now - last.ts < 10 * 60 * 1000) { for (const f of Object.keys(before)) { if (!(f in last.before)) last.before[f] = before[f]; last.after[f] = after[f]; } last.ts = now; }   // several nudges in a row are one line
        else logAdd(data, { kind: 'rating', column: a.column, before, after }, now);
      }
      return data;
    }
    case 'addTodo': {
      const parent = a.parent ? find(data.todos, a.parent) : null;
      if (a.parent && !parent) throw new Error('not_found');
      if (parent && depthOf(data.todos, parent) + 1 > MAX_DEPTH) throw new Error('too_deep');
      const pillar = parent ? parent.pillar : a.pillar, column = parent ? parent.column : a.column;
      if (!pillars.has(pillar)) throw new Error('bad_pillar');
      if (column && !colIds.has(column)) throw new Error('bad_column');
      const text = str(a.text, MAX_TEXT).trim(); if (!text) throw new Error('empty');
      if (a.marker && !MARKERS.includes(a.marker)) throw new Error('bad_marker');
      const due = cleanDue(a.due);
      if (a.purpose && a.purpose !== 'me' && pillar !== 'goals') throw new Error('goals_only');
      const purpose = pillar !== 'goals' ? 'me' : a.purpose == null ? (parent?.purpose ?? 'me') : a.purpose;                       // a sub-item is for the same people as the item above it, unless you say otherwise
      if (!PURPOSES.includes(purpose)) throw new Error('bad_purpose');
      const who = purpose === 'me' ? null : (a.personId ? find(data.people, a.personId) : a.personId === undefined && parent?.personId ? find(data.people, parent.personId) : null);
      if (purpose !== 'me' && a.personId && !who) throw new Error('not_found');
      if (a.circle != null && !CIRCLES.includes(a.circle)) throw new Error('bad_circle');
      const circle = purpose === 'me' ? null : (who?.circle ?? a.circle ?? (a.circle === undefined ? parent?.circle : null) ?? null);
      data.todos.push({ id: uid(), parent: parent?.id ?? null, pillar, column: pillar === 'abilities' ? (column ?? null) : null, text, marker: a.marker ?? null,
        state: 'open', notes: str(a.notes, MAX_NOTES), fit: {}, impact: null, blockedBy: null, unattainable: false, due, created: now, done: null, purpose, circle, personId: who?.id ?? null, also: [] });
      const made = data.todos[data.todos.length - 1];
      if ('also' in a) made.also = cleanAlso(a.also, colIds, made);
      note(data, 'added', made, now);
      return data;
    }
    case 'indentTodo': {
      const t = find(data.todos, a.id); if (!t) throw new Error('not_found');
      const sibs = data.todos.filter((x) => x.parent === t.parent && x.pillar === t.pillar && x.column === t.column);
      // The screen says which item it shows right above this one (a.under). Fall back to the previous open sibling in the data.
      let prev = a.under ? sibs.find((x) => x.id === a.under && x.id !== t.id) : null;
      if (!prev) { const i = sibs.findIndex((x) => x.id === t.id); prev = sibs.slice(0, Math.max(i, 0)).reverse().find((x) => !closed(x)) ?? null; }
      if (!prev) throw new Error('no_previous');
      if (depthOf(data.todos, prev) + 1 + height(data.todos, t.id) > MAX_DEPTH) throw new Error('too_deep');
      data.todos = data.todos.filter((x) => x.id !== t.id); t.parent = prev.id; t.also = []; data.todos.push(t); return data;   // a sub-item has no other columns of its own
    }
    case 'outdentTodo': {
      const t = find(data.todos, a.id); if (!t) throw new Error('not_found');
      const p = t.parent && find(data.todos, t.parent); if (!p) throw new Error('already_top');
      data.todos = data.todos.filter((x) => x.id !== t.id); t.parent = p.parent ?? null;
      data.todos.splice(data.todos.findIndex((x) => x.id === p.id) + 1, 0, t); return data;
    }
    case 'moveTodo': {
      const t = find(data.todos, a.id); if (!t) throw new Error('not_found');
      const sibs = data.todos.filter((x) => x.parent === t.parent && x.pillar === t.pillar && x.column === t.column);
      const i = sibs.findIndex((x) => x.id === t.id);
      let o = a.with ? sibs.find((x) => x.id === a.with && x.id !== t.id) : null; // the neighbour shown on screen
      if (!o) o = sibs[i + (a.dir < 0 ? -1 : 1)];
      if (!o) return data;
      const ia = data.todos.findIndex((x) => x.id === t.id), ib = data.todos.findIndex((x) => x.id === o.id);
      [data.todos[ia], data.todos[ib]] = [data.todos[ib], data.todos[ia]]; return data;
    }
    case 'placeTodo': {   // drag and drop: put a to-do just above or just below another one in the same list
      const t = find(data.todos, a.id), o = find(data.todos, a.target); if (!t || !o) throw new Error('not_found');
      if (t.id === o.id) return data;
      if (t.parent !== o.parent || t.pillar !== o.pillar || t.column !== o.column) throw new Error('bad_target');
      data.todos.splice(data.todos.indexOf(t), 1);
      const j = data.todos.indexOf(o); data.todos.splice(a.after ? j + 1 : j, 0, t); return data;
    }
    case 'updateTodo': {
      const t = find(data.todos, a.id); if (!t) throw new Error('not_found');
      const p = a.patch ?? {};
      if ('text' in p) { t.text = str(p.text, MAX_TEXT).trim() || t.text; }
      if ('notes' in p) t.notes = str(p.notes, MAX_NOTES);
      if ('noAi' in p) { if (p.noAi) t.noAi = true; else delete t.noAi; }   // “keep this away from any AI”
      if ('due' in p) t.due = cleanDue(p.due);
      if ('unattainable' in p) t.unattainable = t.pillar === 'goals' && !!p.unattainable;
      if ('marker' in p) { if (p.marker && !MARKERS.includes(p.marker)) throw new Error('bad_marker'); t.marker = p.marker || null; }
      if ('column' in p || 'pillar' in p) {
        const np = 'pillar' in p ? p.pillar : t.pillar, nc = 'column' in p ? p.column || null : t.column;
        if (!pillars.has(np)) throw new Error('bad_pillar'); if (nc && !colIds.has(nc)) throw new Error('bad_column');
        const col = np === 'abilities' ? nc : null;
        if (np !== t.pillar || col !== t.column) {
          const from = t.column ?? null;
          t.parent = null;
          for (const x of [t, ...subtree(data.todos, t.id).map((i) => find(data.todos, i))]) { x.pillar = np; x.column = col; if (np !== 'goals') { x.unattainable = false; x.purpose = 'me'; x.circle = null; x.personId = null; } }
          if (col !== from || np !== 'abilities') note(data, 'moved', t, now, { from });
        }
      }
      if ('also' in p || 'column' in p || 'pillar' in p) t.also = cleanAlso('also' in p ? p.also : t.also, colIds, t);   // never the main column; none on a sub-item or outside Abilities
      if ('blockedBy' in p) t.blockedBy = p.blockedBy && p.blockedBy !== t.id && find(data.todos, p.blockedBy) ? p.blockedBy : null;
      if ('purpose' in p) { if (!PURPOSES.includes(p.purpose)) throw new Error('bad_purpose'); if (p.purpose !== 'me' && t.pillar !== 'goals') throw new Error('goals_only'); t.purpose = p.purpose; if (p.purpose === 'me') { t.circle = null; t.personId = null; } }
      if ('personId' in p && (t.purpose ?? 'me') !== 'me') {
        const who = p.personId ? find(data.people, p.personId) : null; if (p.personId && !who) throw new Error('not_found');
        t.personId = who?.id ?? null; if (who) t.circle = who.circle;                                   // a linked person decides the circle
      }
      if ('circle' in p && (t.purpose ?? 'me') !== 'me' && !t.personId) {
        if (p.circle && !CIRCLES.includes(p.circle)) throw new Error('bad_circle');
        t.circle = p.circle || null;
      }
      if ('impact' in p) {
        const i = p.impact;
        t.impact = i && colIds.has(i.column) && +i.points ? { column: i.column, field: ['status', 'prospect', 'both'].includes(i.field) ? i.field : 'status', points: clamp(i.points, -100, 100) } : null;
      }
      if ('fit' in p) t.fit = Object.fromEntries(Object.entries(p.fit ?? {}).filter(([k, v]) => find(data.principles, k) && ['fits', 'conflicts'].includes(v)));
      return data;
    }
    case 'setState': {
      const t = find(data.todos, a.id); if (!t) throw new Error('not_found');
      if (!STATES.includes(a.state)) throw new Error('bad_state');
      const was = t.state; t.state = a.state; t.done = a.state === 'done' ? now : null; t.failedAt = a.state === 'failed' ? now : null;
      if (was !== a.state && (a.state === 'done' || a.state === 'failed' || (a.state === 'open' && (was === 'done' || was === 'failed')))) note(data, a.state === 'open' ? 'reopened' : a.state, t, now);
      if (a.state === 'failed' && t.marker === 'today') t.marker = null;
      if (a.state === 'done' && was !== 'done' && t.impact) {
        const r = data.ratings[t.impact.column], fields = t.impact.field === 'both' ? ['status', 'prospect'] : [t.impact.field];
        const before = {}, after = {};
        for (const f of fields) { before[f] = r[f]; r[f] = clamp(r[f] + t.impact.points); after[f] = r[f]; }
        logAdd(data, { kind: 'impact', todoId: t.id, text: t.text, column: t.impact.column, before, after }, now);
      }
      return data;
    }
    case 'clearDone': {
      // Remove finished to-dos (or, with which:'failed', the ones marked as failed), but never one that still has an unfinished sub-item under it.
      const target = a.which === 'failed' ? 'failed' : 'done', keep = new Set();
      for (const t of data.todos) if (t.state !== target) for (let c = t; c && !keep.has(c.id); c = find(data.todos, c.parent)) keep.add(c.id);
      const removed = data.todos.filter((t) => !keep.has(t.id)).length;
      if (removed) logAdd(data, { kind: 'cleared', which: target, count: removed }, now);
      data.todos = data.todos.filter((t) => keep.has(t.id));
      for (const t of data.todos) if (t.blockedBy && !find(data.todos, t.blockedBy)) t.blockedBy = null;
      for (const n of data.notes) if (n.todoId && !find(data.todos, n.todoId)) n.todoId = null;
      for (const e of data.calendar.events) if (e.todoId && !find(data.todos, e.todoId)) { e.todoId = null; e.updated = now; }
      return data;
    }
    case 'deleteTodo': {
      const gone = new Set([a.id, ...subtree(data.todos, a.id)]);
      { const t0 = find(data.todos, a.id); if (t0) note(data, 'deleted', t0, now, { count: gone.size }); }
      data.todos = data.todos.filter((t) => !gone.has(t.id));
      for (const t of data.todos) if (gone.has(t.blockedBy)) t.blockedBy = null;
      for (const n of data.notes) if (gone.has(n.todoId)) n.todoId = null;
      for (const e of data.calendar.events) if (gone.has(e.todoId)) { e.todoId = null; e.updated = now; }
      return data;
    }
    case 'undoLog': {
      const e = find(data.log, a.id); if (!e || e.undone || e.kind !== 'impact') throw new Error('not_found');
      const r = data.ratings[e.column]; for (const f of Object.keys(e.before)) r[f] = e.before[f];
      e.undone = true;
      const t = find(data.todos, e.todoId); if (t) { t.state = 'open'; t.done = null; }
      return data;
    }
    case 'clearLog': { data.log = []; return data; }   // the activity list only; a rating change that was undone or can no longer be undone leaves with it
    case 'addPrinciple': { const text = str(a.text, 300).trim(); if (!text) throw new Error('empty'); data.principles.push({ id: uid(), text }); return data; }
    case 'updatePrinciple': { const p = find(data.principles, a.id); if (!p) throw new Error('not_found'); p.text = str(a.text, 300).trim() || p.text; return data; }
    case 'deletePrinciple':
      data.principles = data.principles.filter((p) => p.id !== a.id);
      for (const t of data.todos) delete t.fit?.[a.id];
      return data;
    case 'addNote': {
      const title = str(a.title, 120).trim(); if (!title) throw new Error('empty');
      data.notes.push({ id: uid(), title, text: str(a.text, MAX_NOTES), todoId: a.todoId && find(data.todos, a.todoId) ? a.todoId : null, columnId: a.columnId && colIds.has(a.columnId) ? a.columnId : null, created: now, pinned: false, ...(a.noAi ? { noAi: true } : {}) });
      return data;
    }
    case 'updateNote': {
      const n = find(data.notes, a.id); if (!n) throw new Error('not_found'); const p = a.patch ?? {};
      if ('title' in p) n.title = str(p.title, 120).trim() || n.title;
      if ('text' in p) n.text = str(p.text, MAX_NOTES);
      if ('noAi' in p) { if (p.noAi) n.noAi = true; else delete n.noAi; }
      if ('todoId' in p) n.todoId = p.todoId && find(data.todos, p.todoId) ? p.todoId : null;
      if ('columnId' in p) n.columnId = p.columnId && colIds.has(p.columnId) ? p.columnId : null;
      if ('pinned' in p) {
        if (p.pinned && !n.pinned && data.notes.filter((x) => x.pinned).length >= MAX_PINNED) throw new Error('too_many_pins');
        n.pinned = !!p.pinned;
      }
      return data;
    }
    case 'deleteNote': data.notes = data.notes.filter((n) => n.id !== a.id); return data;
    // Changing the order of notes and principles. 'dir' moves one place up (-1) or down (1) within its group; 'to' puts it where another item is (drag and drop).
    case 'moveNote': return reorder(data, 'notes', a, (n) => !!n.pinned); // pinned notes are one group, the others another
    case 'movePrinciple': return reorder(data, 'principles', a, () => 0);
    case 'setColumnOrder': {
      // The order of the Abilities columns on the Board. null brings back the default order.
      if (a.order == null) { delete data.settings.columnOrder; return data; }
      if (!Array.isArray(a.order)) throw new Error('bad_order');
      const seen = [], add = (id) => { if (colIds.has(id) && !seen.includes(id)) seen.push(id); };
      a.order.forEach(add); def.columns.forEach((c) => add(c.id)); // columns you left out keep their place at the end
      data.settings.columnOrder = seen; return data;
    }
    case 'setCareerShare': data.settings.day = { ...data.settings.day, careerShare: a.value == null ? null : clamp(a.value) }; return data;
    case 'setOverrides': {
      const o = data.settings.overrides, p = a.patch ?? {};
      for (const k of ['weights', 'dependencies', 'markers']) if (p[k]) o[k] = { ...o[k], ...Object.fromEntries(Object.entries(p[k]).map(([kk, v]) => [kk, v === null ? null : +v])) };
      if ('warningBelow' in p) o.warningBelow = p.warningBelow === null ? null : clamp(p.warningBelow);
      return data;
    }
    case 'resetOverrides': data.settings.overrides = newData(def).settings.overrides; return data;
    case 'newDay': {
      // Called once per calendar day. keepToday: carry unfinished Today items over (true) or clear their marker (false).
      const today = isoDay(now);
      if (data.settings.day.date === today) return data;
      if (a.keepToday === false) for (const t of data.todos) if (t.marker === 'today' && !closed(t)) t.marker = null;
      for (const t of data.todos) if (t.marker === 'today' && closed(t)) t.marker = null;
      data.settings.day = { date: today, careerShare: null, resolved: true };
      return data;
    }

    // ----- the calendar
    case 'calendarEnable': data.calendar.enabled = !!a.value; return data;
    case 'addEvent': {
      if (data.calendar.events.length >= MAX_EVENTS) throw new Error('too_many_events');
      const ev = cleanEvent(a.event, now); if (ev.todoId && !find(data.todos, ev.todoId)) ev.todoId = null;
      data.calendar.events.push(ev); return data;
    }
    case 'updateEvent': {
      const i = data.calendar.events.findIndex((x) => x.id === a.id); if (i < 0) throw new Error('not_found');
      const old = data.calendar.events[i], ev = cleanEvent({ ...old, ...(a.patch ?? {}) }, now, old); if (ev.todoId && !find(data.todos, ev.todoId)) ev.todoId = null;
      data.calendar.events[i] = ev; return data;
    }
    case 'deleteEvent': {
      if (!data.calendar.events.some((x) => x.id === a.id)) throw new Error('not_found');
      data.calendar.events = data.calendar.events.filter((x) => x.id !== a.id); data.calendar.deleted.push({ id: a.id, ts: now }); return data;
    }
    // One day of a repeating event: leave it out ("this event only"), or change it ("this event only": it becomes a normal event of its own).
    case 'deleteOccurrence': {
      const old = data.calendar.events.find((x) => x.id === a.id); if (!old) throw new Error('not_found');
      if (!old.rrule) return apply(def, data, { type: 'deleteEvent', id: a.id }, now);
      const i = data.calendar.events.indexOf(old); data.calendar.events[i] = cleanEvent({ ...old, exdates: [...old.exdates, a.date] }, now, old); return data;
    }
    case 'updateOccurrence': {
      const old = data.calendar.events.find((x) => x.id === a.id); if (!old?.rrule) throw new Error('not_found');
      const span = minOf(old.end) - minOf(old.start), start = old.allDay ? a.date : a.date + old.start.slice(10);
      const one = cleanEvent({ ...old, uid: undefined, start, end: old.allDay ? dayStr(dayNum(a.date) + (dayNum(old.end) - dayNum(old.start))) : fromMin(minOf(start) + span), ...(a.patch ?? {}), rrule: null, exdates: [] }, now);
      if (one.todoId && !find(data.todos, one.todoId)) one.todoId = null;
      const i = data.calendar.events.indexOf(old); data.calendar.events[i] = cleanEvent({ ...old, exdates: [...old.exdates, a.date] }, now, old); data.calendar.events.push(one); return data;
    }
    // This day and all the ones after it.
    case 'deleteFollowing': {
      const old = data.calendar.events.find((x) => x.id === a.id); if (!old) throw new Error('not_found');
      if (!old.rrule || dayNum(a.date) <= dayNum(old.start)) return apply(def, data, { type: 'deleteEvent', id: a.id }, now);
      const i = data.calendar.events.indexOf(old);
      data.calendar.events[i] = cleanEvent({ ...old, rrule: { ...old.rrule, count: null, until: dayStr(dayNum(a.date) - 1) }, exdates: old.exdates.filter((d) => d < a.date) }, now, old); return data;
    }
    case 'updateFollowing': {
      const old = data.calendar.events.find((x) => x.id === a.id); if (!old?.rrule) throw new Error('not_found');
      if (dayNum(a.date) <= dayNum(old.start)) return apply(def, data, { type: 'updateEvent', id: a.id, patch: a.patch }, now);
      const i = data.calendar.events.indexOf(old), span = minOf(old.end) - minOf(old.start), start = old.allDay ? a.date : a.date + old.start.slice(10);
      const next = cleanEvent({ ...old, uid: undefined, start, end: old.allDay ? dayStr(dayNum(a.date) + (dayNum(old.end) - dayNum(old.start))) : fromMin(minOf(start) + span), exdates: old.exdates.filter((d) => d >= a.date), ...(a.patch ?? {}) }, now);
      if (next.todoId && !find(data.todos, next.todoId)) next.todoId = null;
      data.calendar.events[i] = cleanEvent({ ...old, rrule: { ...old.rrule, count: null, until: dayStr(dayNum(a.date) - 1) }, exdates: old.exdates.filter((d) => d < a.date) }, now, old);
      data.calendar.events.push(next); return data;
    }
    // Events that were read from a file. One that is already here (same uid) is skipped, so reading the same file twice adds nothing.
    case 'importEvents': {
      const have = new Set(data.calendar.events.map((x) => x.uid));
      for (const raw of Array.isArray(a.events) ? a.events : []) {
        if (data.calendar.events.length >= MAX_EVENTS) break;
        let ev; try { ev = cleanEvent(raw, now); } catch { continue; }
        if (have.has(ev.uid)) continue; have.add(ev.uid); ev.todoId = null; data.calendar.events.push(ev);
      }
      return data;
    }
    case 'clearCalendar': { for (const e of data.calendar.events) data.calendar.deleted.push({ id: e.id, ts: now }); data.calendar.events = []; return data; }
    case 'mergeCalendar': { const m = mergeCalendar(data.calendar, a.remote ?? {}, now); data.calendar.events = m.events; data.calendar.deleted = m.deleted; return data; }

    // ----- people (kept only in your own data file; see transparency page) and who a to-do is for
    case 'addPerson': {
      if (data.people.length >= MAX_PEOPLE) throw new Error('too_many_people');
      data.people.push(cleanPerson(a.person, now)); return data;
    }
    case 'addPeople': {                                          // several at once (an imported contacts file). The same name with the same way to reach them is skipped.
      const key = (p) => (p.name + '|' + p.reach).toLowerCase(), have = new Set(data.people.map(key));
      for (const raw of Array.isArray(a.people) ? a.people : []) {
        if (data.people.length >= MAX_PEOPLE) break;
        let p; try { p = cleanPerson(raw, now); } catch { continue; }
        if (have.has(key(p))) continue; have.add(key(p)); data.people.push(p);
      }
      return data;
    }
    case 'updatePerson': {
      const i = data.people.findIndex((x) => x.id === a.id); if (i < 0) throw new Error('not_found');
      const p = cleanPerson({ ...data.people[i], ...(a.patch ?? {}) }, now, data.people[i]); data.people[i] = p;
      for (const t of data.todos) if (t.personId === p.id) t.circle = p.circle;
      return data;
    }
    case 'deletePerson': {
      if (!find(data.people, a.id)) throw new Error('not_found');
      data.people = data.people.filter((x) => x.id !== a.id);
      for (const t of data.todos) if (t.personId === a.id) t.personId = null;                          // the to-do stays, with its circle
      return data;
    }
    case 'markContacted': {
      const p = find(data.people, a.id); if (!p) throw new Error('not_found');
      const day = a.date ? fullDay(a.date) : localIso(now); if (!day) throw new Error('bad_date');
      p.last = day; return data;
    }
    case 'setProfile': {                                         // what you can give and what you need yourself, as short labels
      if ('offers' in a) data.profile.offers = cleanTags(a.offers);
      if ('needs' in a) data.profile.needs = cleanTags(a.needs);
      return data;
    }
    case 'setGive': {                                            // your own floors for giving advice (null = the formula's default), and whether the people list goes into the phone file
      if (!data.settings.give) data.settings.give = { floors: {} };
      for (const [id, v] of Object.entries(a.floors ?? {})) {
        if (!colIds.has(id)) throw new Error('bad_column');
        if (v === null || v === '') delete data.settings.give.floors[id]; else data.settings.give.floors[id] = clamp(v);
      }
      if ('syncPeople' in a) data.settings.syncPeople = !!a.syncPeople;
      return data;
    }
    case 'money': { data.money = moneyAct(data.money, a.op, a.today ?? localIso(now)); return data; }   // every change of the Money screen; nothing about it goes into the activity log
    case 'setMoneySync': data.settings.syncMoney = !!a.value; return data;                             // whether Money goes into the phone file (off unless you turn it on)
    case 'moneyToTodo': {   // a Money line becomes a to-do in the Money column. Only the words you give, never amounts, and it is kept away from the AI helper.
      const text = str(a.text, 300).trim(); if (!text) throw new Error('empty');
      const out = apply(def, data, { type: 'addTodo', pillar: 'abilities', column: 'abilities.money', text, due: a.due ?? null, marker: a.marker ?? null }, now);
      const made = out.todos[out.todos.length - 1]; made.noAi = true; return out;
    }
    case 'moneyToCalendar': {   // a reminder in the calendar: a title and a day, repeating monthly if you want. Kept away from the AI helper.
      const title = str(a.title, 200).trim(); if (!title) throw new Error('empty');
      const day = cleanDate(a.date); if (!day || day.length !== 10) throw new Error('bad_date');
      const ev = cleanEvent({ title, allDay: true, start: day, end: day, rrule: a.monthly ? { freq: 'MONTHLY', interval: 1, monthly: { mode: 'day', day: +day.slice(8, 10) } } : null, reminders: [], noAi: true, color: 'amber' }, now);
      if (data.calendar.events.length >= MAX_EVENTS) throw new Error('too_many_events');
      data.calendar.events.push(ev); return data;
    }
    default: throw new Error('unknown_action');
  }
}

/** Does a new day need the "carry over unfinished Today items?" question? */
export function needsCarryOver(data, now = Date.now()) {
  return data.settings.day.date !== isoDay(now) && data.todos.some((t) => t.marker === 'today' && !closed(t));
}
