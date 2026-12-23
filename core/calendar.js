// The calendar: events, repeating events, reminders, merging, and the dated to-dos shown next to them. Pure functions, no Electron, no Node-only calls:
// the very same file runs in the desktop app and in the phone page.
//
// Times are "wall clock" times of the person's own zone, written 'YYYY-MM-DD' (all day) or 'YYYY-MM-DDTHH:MM' (with a time).
// All arithmetic is done on those wall-clock values, so "every Monday at 10:00" stays at 10:00 across the daylight-saving change.
// A zone (IANA name, e.g. Europe/Vilnius) is only needed when a file with absolute times is read or written (ical.js).

export const MAX_EVENTS = 20000, MAX_TITLE = 300, MAX_DESC = 20000, MAX_LOC = 300, MAX_REMINDERS = 5, MAX_EXDATES = 500;
export const COLORS = ['green', 'blue', 'purple', 'amber', 'red', 'gray'];
export const FREQS = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
export const TOMBSTONE_DAYS = 90;                 // how long a deleted event is remembered, so that a second device learns about the deletion
const DAY = 86400000, MIN_REMIND = -1439, MAX_REMIND = 40320;   // a reminder is "minutes before the start"; negative = after the start (used for all-day events: -540 = 09:00 on the day)
const pad = (n, w = 2) => String(n).padStart(w, '0');
const str = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);

// ---------------------------------------------------------------- dates
/** Day number (days since 1970-01-01) of 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM'. */
export const dayNum = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / DAY); };
export const dayStr = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && +s.slice(0, 4) >= 1900 && +s.slice(0, 4) <= 2200 && dayStr(dayNum(s)) === s;
export const isDateTime = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) && isDate(s.slice(0, 10)) && +s.slice(11, 13) < 24 && +s.slice(14, 16) < 60;
/** Minutes since 1970-01-01 00:00 of a wall-clock value (a plain date counts as 00:00). */
export const minOf = (s) => dayNum(s) * 1440 + (s.length > 10 ? +s.slice(11, 13) * 60 + +s.slice(14, 16) : 0);
export const fromMin = (m) => `${dayStr(Math.floor(m / 1440))}T${pad(Math.floor((m % 1440) / 60))}:${pad(m % 60)}`;
export const addDays = (s, n) => dayStr(dayNum(s) + n) + (s.length > 10 ? s.slice(10) : '');
/** Monday = 0 ... Sunday = 6 */
export const weekday = (n) => (new Date(n * DAY).getUTCDay() + 6) % 7;
const daysIn = (y, m0) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

// ---------------------------------------------------------------- cleaning
/** The repeat rule: {freq, interval, byday (weekly), monthly: {mode:'day', day} | {mode:'nth', n, wd}, count, until}. Returns a clean rule or null. */
export function cleanRule(r) {
  if (!r || typeof r !== 'object' || !FREQS.includes(r.freq)) return null;
  const out = { freq: r.freq, interval: Math.min(99, Math.max(1, Math.floor(+r.interval) || 1)), byday: [], monthly: null, count: null, until: null };
  if (r.freq === 'WEEKLY') out.byday = [...new Set((Array.isArray(r.byday) ? r.byday : []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort((a, b) => a - b);
  if (r.freq === 'MONTHLY' && r.monthly) {
    const m = r.monthly;
    if (m.mode === 'nth' && [1, 2, 3, 4, 5, -1].includes(+m.n) && Number.isInteger(+m.wd) && +m.wd >= 0 && +m.wd <= 6) out.monthly = { mode: 'nth', n: +m.n, wd: +m.wd };
    else if (m.mode === 'day' && Number.isInteger(+m.day) && ((+m.day >= 1 && +m.day <= 31) || +m.day === -1)) out.monthly = { mode: 'day', day: +m.day };
  }
  if (r.count != null && r.count !== '') { const c = Math.floor(+r.count); if (c >= 1 && c <= 9999) out.count = c; }
  if (out.count == null && r.until && isDate(r.until)) out.until = r.until;
  return out;
}
const cleanReminders = (a) => [...new Set((Array.isArray(a) ? a : []).map(Math.round).filter((x) => Number.isFinite(x) && x >= MIN_REMIND && x <= MAX_REMIND))].sort((x, y) => x - y).slice(0, MAX_REMINDERS);

/** Checks and cleans an event. `prev` (the old event) keeps id, uid and creation time. Throws Error('empty' | 'bad_date' | 'bad_event'). */
export function cleanEvent(e, now = Date.now(), prev = null) {
  if (!e || typeof e !== 'object') throw new Error('bad_event');
  const title = str(e.title, MAX_TITLE).trim(); if (!title) throw new Error('empty');
  const allDay = !!e.allDay;
  const okS = allDay ? isDate(e.start) : isDateTime(e.start), okE = allDay ? isDate(e.end) : isDateTime(e.end);
  if (!okS || !okE) throw new Error('bad_date');
  if (minOf(e.end) < minOf(e.start)) throw new Error('bad_date');
  const id = prev?.id ?? uid();
  const rrule = cleanRule(e.rrule);
  return {
    id, uid: prev?.uid ?? (typeof e.uid === 'string' && e.uid.trim() ? str(e.uid, 200) : id + '@adim-starting-point'),
    title, description: str(e.description, MAX_DESC), location: str(e.location, MAX_LOC).replace(/[\r\n]+/g, ' '),
    allDay, start: e.start, end: e.end, rrule,
    exdates: rrule ? [...new Set((Array.isArray(e.exdates) ? e.exdates : []).filter(isDate))].sort().slice(0, MAX_EXDATES) : [],
    reminders: cleanReminders(e.reminders), color: COLORS.includes(e.color) ? e.color : 'green',
    todoId: typeof e.todoId === 'string' && e.todoId ? e.todoId.slice(0, 40) : null,
    ...(e.noAi === true ? { noAi: true } : {}),   // “keep this away from any AI”
    created: prev?.created ?? now, updated: now,
  };
}
export const emptyCalendar = () => ({ enabled: null, events: [], deleted: [] });
/** The calendar part of the data, always complete (older data has none). */
export const calOf = (data) => { const c = data?.calendar; return c && Array.isArray(c.events) ? { enabled: c.enabled ?? null, events: c.events, deleted: Array.isArray(c.deleted) ? c.deleted : [] } : emptyCalendar(); };

// ---------------------------------------------------------------- repeating events
/** The days (day numbers) on which a repeating event starts, in order, up to and including `limit`. */
function* repeatDays(ev, limit) {
  const r = ev.rrule, s0 = dayNum(ev.start), step = r.interval || 1, until = r.until ? dayNum(r.until) : Infinity, max = r.count ?? Infinity;
  const y0 = +ev.start.slice(0, 4), m0 = +ev.start.slice(5, 7) - 1, d0 = +ev.start.slice(8, 10), wd0 = weekday(s0);
  let produced = 0;
  for (let k = 0; k < 200000; k++) {
    let list = [], begin;                                   // `begin` is the first day of this period: when it is past the limit, nothing more can come
    if (r.freq === 'DAILY') { begin = s0 + k * step; list = [begin]; }
    else if (r.freq === 'WEEKLY') { begin = s0 - wd0 + k * 7 * step; list = (r.byday.length ? r.byday : [wd0]).map((x) => begin + x); }
    else if (r.freq === 'MONTHLY') {
      const mi = m0 + k * step, y = y0 + Math.floor(mi / 12), m = mi % 12, n = daysIn(y, m), first = Math.round(Date.UTC(y, m, 1) / DAY), mon = r.monthly ?? { mode: 'day', day: d0 };
      begin = first;
      if (mon.mode === 'nth') {
        let d;
        if (mon.n === -1) { const last = first + n - 1; d = last - ((weekday(last) - mon.wd + 7) % 7); }
        else { d = first + ((mon.wd - weekday(first) + 7) % 7) + (mon.n - 1) * 7; if (d >= first + n) d = null; }
        if (d != null) list = [d];
      } else { const day = mon.day === -1 ? n : mon.day; if (day <= n) list = [first + day - 1]; }
    } else {
      const y = y0 + k * step; begin = Math.round(Date.UTC(y, 0, 1) / DAY);
      if (!(m0 === 1 && d0 === 29 && daysIn(y, 1) < 29)) list = [Math.round(Date.UTC(y, m0, d0) / DAY)];
    }
    if (begin > limit || begin > until) return;
    for (const d of list.filter((x) => x >= s0).sort((a, b) => a - b)) { if (d > until || d > limit) return; if (++produced > max) return; yield d; }
  }
}
/** The occurrences of one event that touch the days fromDay..toDay (day numbers, inclusive). [{start, end, date}] where date is the day the occurrence starts. */
export function occurrencesOf(ev, fromDay, toDay) {
  const span = ev.allDay ? dayNum(ev.end) - dayNum(ev.start) : Math.floor(minOf(ev.end) / 1440) - dayNum(ev.start), dur = minOf(ev.end) - minOf(ev.start);
  const make = (d) => {
    const date = dayStr(d), start = ev.allDay ? date : date + ev.start.slice(10);
    return { start, end: ev.allDay ? dayStr(d + (dayNum(ev.end) - dayNum(ev.start))) : fromMin(minOf(start) + dur), date };
  };
  const out = [], touches = (d, sp) => d + sp >= fromDay && d <= toDay;
  if (!ev.rrule) { const d = dayNum(ev.start); if (touches(d, span)) out.push(make(d)); return out; }
  const skip = new Set(ev.exdates ?? []);
  for (const d of repeatDays(ev, toDay)) { if (skip.has(dayStr(d))) continue; if (touches(d, span)) out.push(make(d)); }
  return out;
}

/** Everything in the calendar between two dates ('YYYY-MM-DD', inclusive), sorted. */
export function eventsInRange(data, from, to) {
  const f = dayNum(from), t = dayNum(to), out = [];
  for (const ev of calOf(data).events) for (const o of occurrencesOf(ev, f, t))
    out.push({ key: ev.id + '|' + o.date, eventId: ev.id, title: ev.title, start: o.start, end: o.end, allDay: ev.allDay, color: ev.color, location: ev.location, description: ev.description, recurring: !!ev.rrule, date: o.date, todoId: ev.todoId, reminders: ev.reminders });
  return out.sort((a, b) => minOf(a.start) - minOf(b.start) || (b.allDay - a.allDay) || a.title.localeCompare(b.title));
}
/** To-dos with an exact day, within the range. Only a full date (year, month and day) can be placed on a day. */
export function tasksInRange(todos, from, to) {
  const f = dayNum(from), t = dayNum(to), out = [];
  for (const x of todos ?? []) { const d = x.due?.date; if (!d || d.length !== 10 || !isDate(d)) continue; const n = dayNum(d); if (n >= f && n <= t) out.push({ id: x.id, text: str(x.text, 200), date: d, kind: x.due.kind, state: x.state, marker: x.marker ?? null }); }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

// ---------------------------------------------------------------- reminders
/** Reminders that came due in the last `lookBackMin` minutes and whose event has not ended. `nowWall` is the current wall-clock time ('YYYY-MM-DDTHH:MM'). */
export function dueReminders(data, nowWall, lookBackMin = 45) {
  const nowM = minOf(nowWall), today = dayNum(nowWall), out = [];
  for (const ev of calOf(data).events) {
    if (!ev.reminders?.length) continue;
    for (const o of occurrencesOf(ev, today - 1, today + 29)) {
      const startM = minOf(o.start), endM = ev.allDay ? minOf(o.end) + 1440 : Math.max(minOf(o.end), startM);
      if (endM < nowM) continue;
      for (const r of ev.reminders) { const at = startM - r; if (at <= nowM && at > nowM - lookBackMin) out.push({ key: `${ev.id}|${o.date}|${r}`, eventId: ev.id, title: ev.title, start: o.start, allDay: ev.allDay, minutes: r, at }); }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------- merging two copies of the calendar (the phone and the computer)
/** Newest edit wins, per event. A deletion wins over an older edit. Returns { events, deleted, changed }, where `changed` says whether the result differs from `local`. */
export function mergeCalendar(local, remote, now = Date.now()) {
  const L = calOf({ calendar: local }), R = calOf({ calendar: remote });
  const dead = new Map();
  for (const t of [...L.deleted, ...R.deleted]) if (t && typeof t.id === 'string' && Number.isFinite(t.ts)) dead.set(t.id, Math.max(dead.get(t.id) ?? 0, t.ts));
  const best = new Map();
  for (const e of [...L.events, ...R.events]) { if (!e || typeof e.id !== 'string') continue; const o = best.get(e.id); if (!o || (e.updated ?? 0) > (o.updated ?? 0)) best.set(e.id, e); }
  const events = [];
  for (const e of best.values()) if (!(dead.has(e.id) && dead.get(e.id) >= (e.updated ?? 0))) events.push(e);
  const keep = now - TOMBSTONE_DAYS * DAY, deleted = [...dead].filter(([, ts]) => ts >= keep).map(([id, ts]) => ({ id, ts }));
  const sig = (c) => c.events.map((e) => e.id + ':' + (e.updated ?? 0)).sort().join(',') + '|' + c.deleted.map((t) => t.id + ':' + t.ts).sort().join(',');
  const merged = { events: events.slice(0, MAX_EVENTS), deleted };
  return { ...merged, changed: sig(merged) !== sig(L) };
}
