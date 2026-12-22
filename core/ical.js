// Reading and writing .ics files (the calendar file format that Google Calendar, Thunderbird, GNOME Calendar, KDE and Nextcloud all use).
// Pure code, no network, no Node-only calls. A file is only ever read from what the person picked, and its text is only ever shown as text.
import { plainText } from './richtext.js';
import { cleanEvent, isDate, dayNum, dayStr, minOf, fromMin, addDays, weekday, MAX_EVENTS, MAX_DESC, MAX_REMINDERS } from './calendar.js';

const WD = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
const pad = (n, w = 2) => String(n).padStart(w, '0');
export const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

// ---------------------------------------------------------------- time zones (only needed for files that carry absolute times)
const fmts = new Map();
const fmt = (zone) => { let f = fmts.get(zone); if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); fmts.set(zone, f); } return f; };
export const zoneOk = (z) => { try { fmt(z); return true; } catch { return false; } };
const offsetMs = (ts, zone) => { const p = Object.fromEntries(fmt(zone).formatToParts(new Date(ts)).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(ts / 1000) * 1000; };
/** The wall-clock time ('YYYY-MM-DDTHH:MM') that an instant (ms since 1970, UTC) has in `zone`. */
export const wallOf = (ts, zone) => { const p = Object.fromEntries(fmt(zone).formatToParts(new Date(ts)).map((x) => [x.type, x.value])); return `${pad(+p.year, 4)}-${pad(+p.month)}-${pad(+p.day)}T${pad(+p.hour % 24)}:${pad(+p.minute)}`; };
/** The instant (ms) at which `wall` is the time on the clocks of `zone`. */
export const wallToInstant = (wall, zone) => { const g = Date.UTC(+wall.slice(0, 4), +wall.slice(5, 7) - 1, +wall.slice(8, 10), +wall.slice(11, 13) || 0, +wall.slice(14, 16) || 0); const t1 = g - offsetMs(g, zone); return g - offsetMs(t1, zone); };
const utcStamp = (ts) => new Date(ts).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
const compact = (wall) => wall.slice(0, 10).replace(/-/g, '') + (wall.length > 10 ? 'T' + wall.slice(11, 13) + wall.slice(14, 16) + '00' : '');

// ---------------------------------------------------------------- writing
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
const enc = new TextEncoder();
function fold(line) {                                          // lines longer than 75 bytes are continued on the next line, which starts with a space
  if (enc.encode(line).length <= 75) return line;
  let out = '', cur = '', bytes = 0;
  for (const ch of line) { const b = enc.encode(ch).length; if (bytes + b > 75) { out += cur + '\r\n '; cur = ''; bytes = 1; } cur += ch; bytes += b; }
  return out + cur;
}
function ruleText(ev, zone) {
  const r = ev.rrule, p = ['FREQ=' + r.freq];
  if (r.interval > 1) p.push('INTERVAL=' + r.interval);
  if (r.freq === 'WEEKLY' && r.byday.length) p.push('BYDAY=' + r.byday.map((d) => WD[d]).join(','));
  if (r.freq === 'MONTHLY' && r.monthly) p.push(r.monthly.mode === 'nth' ? `BYDAY=${r.monthly.n}${WD[r.monthly.wd]}` : 'BYMONTHDAY=' + r.monthly.day);
  if (r.count) p.push('COUNT=' + r.count);
  else if (r.until) p.push('UNTIL=' + (ev.allDay ? r.until.replace(/-/g, '') : utcStamp(wallToInstant(r.until + 'T23:59', zone))));
  return p.join(';');
}
const trigger = (m) => (m > 0 ? '-' : '') + 'PT' + Math.abs(m) + 'M';
/** One event (or a to-do as an all-day event) as the lines of a VEVENT. */
function vevent(ev, o, zone, nowStamp) {
  const L = ['BEGIN:VEVENT', 'UID:' + ev.uid, 'DTSTAMP:' + nowStamp];
  if (ev.allDay) { L.push('DTSTART;VALUE=DATE:' + compact(ev.start), 'DTEND;VALUE=DATE:' + compact(addDays(ev.end, 1))); }
  else if (!ev.rrule) { L.push('DTSTART:' + utcStamp(wallToInstant(ev.start, zone)), 'DTEND:' + utcStamp(wallToInstant(ev.end, zone))); }
  else { L.push(`DTSTART;TZID=${zone}:${compact(ev.start)}`, `DTEND;TZID=${zone}:${compact(ev.end)}`); }
  if (ev.rrule) {
    L.push('RRULE:' + ruleText(ev, zone));
    if (ev.exdates?.length) L.push(ev.allDay ? 'EXDATE;VALUE=DATE:' + ev.exdates.map(compact).join(',') : `EXDATE;TZID=${zone}:` + ev.exdates.map((d) => compact(d + ev.start.slice(10))).join(','));
  }
  L.push('SUMMARY:' + esc(o.titles ? ev.title : 'Busy'));
  if (o.titles && ev.description) L.push('DESCRIPTION:' + esc(plainText(ev.description)));   // other calendars show the marks (**bold**) as they are, so they get the plain words
  if (o.titles && ev.location) L.push('LOCATION:' + esc(ev.location));
  if (ev.created) L.push('CREATED:' + utcStamp(ev.created));
  if (ev.updated) L.push('LAST-MODIFIED:' + utcStamp(ev.updated));
  if (ev.transparent) L.push('TRANSP:TRANSPARENT');
  if (o.alarms && o.titles) for (const m of ev.reminders ?? []) L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:' + trigger(m), 'END:VALARM');
  L.push('END:VEVENT');
  return L;
}
/** The calendar as .ics text. `events` are the events to write; `todos` (to-do objects with an exact date) are added as all-day entries when includeTodos is on. */
export function toICS(events, { zone = localZone(), titles = true, alarms = true, todos = [], includeTodos = false, now = Date.now(), name = 'Adim Starting Point' } = {}) {
  const stamp = utcStamp(now), o = { titles, alarms };
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Adim Starting Point//Calendar//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:' + esc(name), 'X-WR-TIMEZONE:' + zone];
  for (const ev of events) L.push(...vevent(ev, o, zone, stamp));
  if (includeTodos) for (const t of todos) {
    const d = t.due?.date; if (!isDate(d)) continue;
    L.push(...vevent({ uid: `todo-${t.id}@adim-starting-point`, title: 'To-do: ' + plainText(String(t.text).split('\n')[0]).slice(0, 200), description: '', location: '', allDay: true, start: d, end: d, rrule: null, exdates: [], reminders: [], transparent: true }, o, zone, stamp));
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- reading
const unesc = (s) => String(s ?? '').replace(/\\([nN])/g, '\n').replace(/\\([,;\\])/g, '$1');
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&apos;': "'" };
const htmlToText = (s) => s.replace(/<\s*br\s*\/?>|<\/(p|div|li|h[1-6])>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|nbsp|apos);/g, (m) => ENT[m]).replace(/\n{3,}/g, '\n\n').trim();
const DUR = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
const minutesOf = (v) => { const m = DUR.exec(String(v).trim()); if (!m) return null; const x = (+m[2] || 0) * 10080 + (+m[3] || 0) * 1440 + (+m[4] || 0) * 60 + (+m[5] || 0) + Math.round((+m[6] || 0) / 60); return { neg: m[1] === '-', min: x }; };

/** A date or date-time property as { allDay, s } in the wall-clock time of `zone`. Returns null if it is not understood. */
function readTime(prop, zone, rep) {
  if (!prop) return null;
  const v = String(prop.value).trim(), p = prop.params ?? {};
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m) { const s = `${m[1]}-${m[2]}-${m[3]}`; return isDate(s) ? { allDay: true, s } : null; }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(v); if (!m) return null;
  const wall = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`; if (!isDate(wall.slice(0, 10))) return null;
  if (m[7]) return { allDay: false, s: wallOf(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]), zone) };
  let tz = p.TZID;
  if (tz && !zoneOk(tz)) { const seg = tz.split('/').slice(-2).join('/'); tz = zoneOk(seg) ? seg : null; }
  if (p.TZID && !tz) { rep.assumedLocal++; return { allDay: false, s: wall }; }          // a zone name we do not know: taken as your own time
  return { allDay: false, s: tz ? wallOf(wallToInstant(wall, tz), zone) : wall };
}
/** The RRULE as our rule, or null. `simplified` is set when the file asks for something we cannot repeat exactly. */
function readRule(text, start, allDay, zone, rep) {
  const kv = {}; for (const part of String(text).split(';')) { const i = part.indexOf('='); if (i > 0) kv[part.slice(0, i).toUpperCase()] = part.slice(i + 1); }
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(kv.FREQ)) { rep.simplified++; return null; }
  const r = { freq: kv.FREQ, interval: +kv.INTERVAL || 1, byday: [], monthly: null, count: null, until: null };
  let lossy = !!(kv.BYSETPOS || kv.BYWEEKNO || kv.BYYEARDAY || kv.BYHOUR || kv.BYMINUTE || kv.BYSECOND);
  const days = kv.BYDAY ? kv.BYDAY.split(',').map((x) => /^([+-]?\d)?(MO|TU|WE|TH|FR|SA|SU)$/i.exec(x.trim())).filter(Boolean).map((m) => ({ n: m[1] ? +m[1] : 0, wd: WD.indexOf(m[2].toUpperCase()) })) : [];
  if (r.freq === 'WEEKLY') r.byday = days.map((d) => d.wd);
  if (r.freq === 'MONTHLY') {
    if (days.length === 1 && days[0].n) r.monthly = { mode: 'nth', n: days[0].n, wd: days[0].wd };
    else if (days.length) lossy = true;
    else if (kv.BYMONTHDAY) { const md = kv.BYMONTHDAY.split(',').map(Number); if (md.length > 1) lossy = true; r.monthly = { mode: 'day', day: md[0] }; }
  }
  if (r.freq === 'YEARLY' && (days.length || (kv.BYMONTH && +kv.BYMONTH.split(',')[0] !== +start.slice(5, 7)) || kv.BYMONTHDAY)) lossy = true;
  if (r.freq === 'DAILY' && days.length) lossy = true;
  if (kv.COUNT) r.count = +kv.COUNT;
  else if (kv.UNTIL) { const t = readTime({ value: kv.UNTIL, params: {} }, zone, rep); if (t) r.until = t.s.slice(0, 10); }
  if (lossy) rep.simplified++;
  return r;
}
/** Reads .ics text. Returns { events, report }. The events are clean and ready for the calendar; nothing is stored here. */
export function parseICS(text, { zone = localZone(), now = Date.now() } = {}) {
  if (typeof text !== 'string' || text.length > 12e6) throw new Error('bad_file');
  const rep = { found: 0, imported: 0, cancelled: 0, invalid: 0, simplified: 0, assumedLocal: 0, guestLists: 0, tooMany: 0 };
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  let cur = null, alarm = null, sawCal = false; const raw = [];
  for (const line of lines) {
    const i = line.indexOf(':'); if (i < 1) continue;
    const [n0, ...pp] = line.slice(0, i).split(';'), name = n0.toUpperCase(), value = line.slice(i + 1), params = {};
    for (const p of pp) { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ''); }
    if (name === 'BEGIN') { const v = value.trim().toUpperCase(); if (v === 'VCALENDAR') sawCal = true; else if (v === 'VEVENT') cur = { props: {}, alarms: [] }; else if (v === 'VALARM' && cur) alarm = {}; continue; }
    if (name === 'END') { const v = value.trim().toUpperCase(); if (v === 'VEVENT' && cur) { raw.push(cur); cur = null; } else if (v === 'VALARM' && cur && alarm) { cur.alarms.push(alarm); alarm = null; } continue; }
    if (alarm) { if (name === 'TRIGGER') alarm.trigger = { value, params }; continue; }
    if (cur) (cur.props[name] ??= []).push({ value, params });
  }
  if (!sawCal) throw new Error('bad_file');
  const found = [];
  for (const v of raw) {
    rep.found++;
    const P = (n) => v.props[n]?.[0];
    if (String(P('STATUS')?.value ?? '').toUpperCase() === 'CANCELLED') { rep.cancelled++; continue; }
    const s = readTime(P('DTSTART'), zone, rep); if (!s) { rep.invalid++; continue; }
    const allDay = s.allDay; let start = s.s, end = start;
    const e = readTime(P('DTEND'), zone, rep), du = P('DURATION') ? minutesOf(P('DURATION').value) : null;
    if (e) { end = allDay ? (e.allDay ? addDays(e.s, -1) : e.s.slice(0, 10)) : (e.allDay ? e.s + 'T00:00' : e.s); }
    else if (du && !du.neg) end = allDay ? addDays(start, Math.max(0, Math.ceil(du.min / 1440) - 1)) : fromMin(minOf(start) + du.min);
    if (minOf(end) < minOf(start)) end = start;
    let desc = unesc(P('DESCRIPTION')?.value ?? ''); if (/<\s*(br|p|div|a|b|i|ul|li|span)\b/i.test(desc)) desc = htmlToText(desc);
    const conf = P('X-GOOGLE-CONFERENCE')?.value; if (conf && !desc.includes(conf)) desc = (desc ? desc + '\n' : '') + 'Video call: ' + conf;
    if (v.props.ATTENDEE) rep.guestLists++;
    const rrule = P('RRULE') ? readRule(P('RRULE').value, start, allDay, zone, rep) : null;
    const ex = [];
    for (const x of v.props.EXDATE ?? []) for (const val of x.value.split(',')) { const t = readTime({ value: val, params: x.params }, zone, rep); if (t) ex.push(t.s.slice(0, 10)); }
    const rid = P('RECURRENCE-ID') ? readTime(P('RECURRENCE-ID'), zone, rep) : null;
    const reminders = [];
    for (const a of v.alarms) { const m = a.trigger && a.trigger.params.VALUE !== 'DATE-TIME' ? minutesOf(a.trigger.value) : null; if (m) reminders.push(m.neg ? m.min : -m.min); }
    found.push({ uid: String(P('UID')?.value ?? '').trim(), rid: rid?.s.slice(0, 10) ?? null, ev: { title: unesc(P('SUMMARY')?.value ?? '').replace(/\n/g, ' ') || '(no title)', description: desc.slice(0, MAX_DESC), location: unesc(P('LOCATION')?.value ?? '').replace(/\n/g, ' '), allDay, start, end, rrule, exdates: ex, reminders: reminders.slice(0, MAX_REMINDERS) } });
  }
  // A single changed occurrence of a repeating event comes as its own entry with RECURRENCE-ID: the original day is left out of the series, the changed one stands alone.
  const masters = new Map(); for (const f of found) if (!f.rid && f.uid) masters.set(f.uid, f);
  for (const f of found) if (f.rid) { const m = masters.get(f.uid); if (m?.ev.rrule) m.ev.exdates.push(f.rid); f.uid = f.uid + '#' + f.rid; }
  const events = [], seen = new Set();
  for (const f of found) {
    if (events.length >= MAX_EVENTS) { rep.tooMany++; continue; }
    if (f.uid && seen.has(f.uid)) continue; if (f.uid) seen.add(f.uid);
    try { events.push(cleanEvent({ ...f.ev, uid: f.uid || undefined }, now)); } catch { rep.invalid++; }
  }
  rep.imported = events.length;
  return { events, report: rep };
}
