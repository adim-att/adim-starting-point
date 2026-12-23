// The user's data and the actions that change it. Pure: every action takes the state and returns a new one.
import { compute } from './formula.js';
import { cleanEvent, calOf, emptyCalendar, mergeCalendar, dayNum, dayStr, minOf, fromMin, MAX_EVENTS } from './calendar.js';

export const MARKERS = ['veryHigh', 'high', 'ongoing', 'today'];
export const STATES = ['open', 'partly', 'done', 'failed'];   // failed: tried, and it cannot be done. It leaves the Board and the Today list, and never counts as finished.
const closed = (t) => t.state === 'done' || t.state === 'failed';
export const DATA_VERSION = 2;   // 2: the calendar (data.calendar)
export const DUE_KINDS = ['before', 'by', 'on'];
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

export function newData(def, now = Date.now()) {
  const ratings = {};
  for (const c of def.columns) ratings[c.id] = { status: 50, prospect: 50 };
  return {
    dataVersion: DATA_VERSION, structureVersion: def.structureVersion, created: now,
    ratings, todos: [], principles: [], notes: [], log: [], calendar: emptyCalendar(),
    settings: { overrides: { weights: {}, dependencies: {}, markers: {}, warningBelow: null }, day: { date: isoDay(now), careerShare: null, resolved: false } },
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
    const suggested = t.column ? r.markers[t.column] : null;
    const blocked = !!t.blockedBy && !doneIds.has(t.blockedBy) && data.todos.some((x) => x.id === t.blockedBy);
    const marker = t.marker ?? suggested;
    const pinned = r.warning.active && t.column === d.warning.column && !closed(t);
    const conflicts = Object.values(t.fit ?? {}).includes('conflicts');
    const linkedNotes = ['veryHigh', 'high', 'today'].includes(marker)
      ? data.notes.filter((n) => (n.todoId && n.todoId === t.id) || (n.columnId && n.columnId === t.column)) : [];
    const kids = data.todos.filter((x) => x.parent === t.id);
    return { ...t, due: t.due ?? null, dueInfo: closed(t) ? null : dueInfo(t.due, now), marker, manualMarker: t.marker ?? null, suggested, blocked, pinned, conflicts, linkedNotes,
      depth: depthOf(data.todos, t), childCount: kids.length, childrenDone: kids.filter((k) => k.state === 'done').length };
  });
  return { def: d, data, computed: r, careerShare: share, todos, day: data.settings.day, now, columnOrder: columnOrder(d, data) };
}

const find = (arr, id) => arr.find((x) => x.id === id);
export const MAX_DEPTH = 5; // up to 5 levels of sub-items under a top-level to-do
const depthOf = (todos, t) => { let d = 0, c = t; while (c?.parent && d < 20) { c = todos.find((x) => x.id === c.parent); d++; } return d; };
const childrenOf = (todos, id) => todos.filter((x) => x.parent === id);
const subtree = (todos, id) => { const out = [], walk = (i) => { for (const c of childrenOf(todos, i)) { out.push(c.id); walk(c.id); } }; walk(id); return out; };
const height = (todos, id) => { const k = childrenOf(todos, id); return k.length ? 1 + Math.max(...k.map((c) => height(todos, c.id))) : 0; };
const logAdd = (data, entry, now) => data.log.unshift({ id: uid(), ts: now, undone: false, ...entry });

/** Apply one action. Returns the new data. Throws Error(code) for bad input. */
export function apply(def, data0, action, now = Date.now()) {
  const data = structuredClone(data0);
  if (!data.calendar || !Array.isArray(data.calendar.events)) data.calendar = emptyCalendar();
  if (!Array.isArray(data.calendar.deleted)) data.calendar.deleted = [];
  const colIds = new Set(def.columns.map((c) => c.id));
  const pillars = new Set(def.pillars.map((p) => p.id));
  const a = action;
  switch (a.type) {
    case 'setRating': {
      if (!colIds.has(a.column)) throw new Error('bad_column');
      const r = data.ratings[a.column];
      for (const f of ['status', 'prospect']) if (a[f] != null) r[f] = clamp(a[f]);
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
      data.todos.push({ id: uid(), parent: parent?.id ?? null, pillar, column: pillar === 'abilities' ? (column ?? null) : null, text, marker: a.marker ?? null,
        state: 'open', notes: str(a.notes, MAX_NOTES), fit: {}, impact: null, blockedBy: null, unattainable: false, due, created: now, done: null });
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
      data.todos = data.todos.filter((x) => x.id !== t.id); t.parent = prev.id; data.todos.push(t); return data;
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
          t.parent = null;
          for (const x of [t, ...subtree(data.todos, t.id).map((i) => find(data.todos, i))]) { x.pillar = np; x.column = col; if (np !== 'goals') x.unattainable = false; }
        }
      }
      if ('blockedBy' in p) t.blockedBy = p.blockedBy && p.blockedBy !== t.id && find(data.todos, p.blockedBy) ? p.blockedBy : null;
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
      data.todos = data.todos.filter((t) => keep.has(t.id));
      for (const t of data.todos) if (t.blockedBy && !find(data.todos, t.blockedBy)) t.blockedBy = null;
      for (const n of data.notes) if (n.todoId && !find(data.todos, n.todoId)) n.todoId = null;
      for (const e of data.calendar.events) if (e.todoId && !find(data.todos, e.todoId)) { e.todoId = null; e.updated = now; }
      return data;
    }
    case 'deleteTodo': {
      const gone = new Set([a.id, ...subtree(data.todos, a.id)]);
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
    case 'addPrinciple': { const text = str(a.text, 300).trim(); if (!text) throw new Error('empty'); data.principles.push({ id: uid(), text }); return data; }
    case 'updatePrinciple': { const p = find(data.principles, a.id); if (!p) throw new Error('not_found'); p.text = str(a.text, 300).trim() || p.text; return data; }
    case 'deletePrinciple':
      data.principles = data.principles.filter((p) => p.id !== a.id);
      for (const t of data.todos) delete t.fit?.[a.id];
      return data;
    case 'addNote': {
      const title = str(a.title, 120).trim(); if (!title) throw new Error('empty');
      data.notes.push({ id: uid(), title, text: str(a.text, MAX_NOTES), todoId: a.todoId && find(data.todos, a.todoId) ? a.todoId : null, columnId: a.columnId && colIds.has(a.columnId) ? a.columnId : null, created: now, pinned: false });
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
    default: throw new Error('unknown_action');
  }
}

/** Does a new day need the "carry over unfinished Today items?" question? */
export function needsCarryOver(data, now = Date.now()) {
  return data.settings.day.date !== isoDay(now) && data.todos.some((t) => t.marker === 'today' && !closed(t));
}
