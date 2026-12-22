// The calendar questions the screens can ask. The desktop service and the phone page both use this one file, so they answer the same way.
// Nothing here touches the network or the disk: the caller supplies how to read the data, how to save a change, and what the license allows.
import { apply } from './model.js';
import { calOf, eventsInRange, tasksInRange, dueReminders, occurrencesOf, dayNum } from './calendar.js';
import { toICS, parseICS, localZone, wallOf } from './ical.js';
import { buildShare, newPassword } from './share.js';
import { richRuns, plainText } from './richtext.js';

/**
 * get(): the data. put(next): save a changed copy. canEdit(): throws if editing is not allowed. canShare(): throws if sharing is not allowed.
 * remind(): true if reminders may fire. view(): the full screen view. def, now(): as in the service.
 */
export function calendarRpc({ def, get, put, canEdit, canShare, remind, view, now = Date.now }) {
  const zone = () => localZone();
  return {
    'calendar.range'({ from, to }) { const d = get(); return { events: eventsInRange(d, String(from), String(to)), tasks: tasksInRange(d.todos, String(from), String(to)), now: wallOf(now(), zone()) }; },
    /** Reminders that came due. None once the license has ended, and none on the phone page: after that the calendar only shows and exports. */
    'calendar.due'() { return { items: remind() ? dueReminders(get(), wallOf(now(), zone())) : [] }; },
    'calendar.import'({ text }) {
      canEdit(); if (String(text ?? '').length > 40e6) throw new Error('too_big');
      const { events, report } = parseICS(String(text ?? ''), { zone: zone(), now: now() });
      const have = new Set(calOf(get()).events.map((e) => e.uid)), dup = events.filter((e) => have.has(e.uid)).length;
      put(apply(def, get(), { type: 'importEvents', events }, now()));
      return { report: { ...report, duplicates: dup, added: events.length - dup }, view: view() };
    },
    /** The calendar as an .ics file (Google Calendar, Thunderbird, GNOME Calendar, KDE and Nextcloud read it). Always allowed, also when the subscription has ended. */
    'export.ics'({ includeTodos } = {}) {
      const d = get(), day = new Date(now()).toISOString().slice(0, 10);
      return { filename: `adim-starting-point-calendar-${day}.ics`, mime: 'text/calendar', content: toICS(calOf(d).events, { zone: zone(), titles: true, alarms: true, todos: d.todos, includeTodos: !!includeTodos, now: now() }) };
    },
    /** A file to send to someone who does not use this app (see share.js). `pick` ({occ:[{eventId,date}], tasks:[id]}) says what goes into a calendar file. */
    async 'share.build'(o) {
      canShare();
      const d = get(); let ics = '';
      if (o?.format === 'ics') {
        const evs = [];
        for (const p of o.pick?.occ ?? []) {
          const ev = calOf(d).events.find((x) => x.id === p.eventId); if (!ev) continue;
          const oc = occurrencesOf(ev, dayNum(p.date), dayNum(p.date)).find((x) => x.date === p.date); if (!oc) continue;
          evs.push(ev.rrule ? { ...ev, rrule: null, exdates: [], start: oc.start, end: oc.end, uid: ev.uid + '#' + oc.date } : ev);
        }
        const ids = new Set(o.pick?.tasks ?? []);
        ics = toICS(evs, { zone: zone(), titles: true, alarms: false, todos: d.todos.filter((t) => ids.has(t.id)), includeTodos: true, now: now() });
      }
      const s = (v, n) => String(v ?? '').slice(0, n);
      return buildShare({ format: o?.format, password: o?.password ?? null, heading: s(o?.heading, 200),
        items: Array.isArray(o?.items) ? o.items.slice(0, 200).map((i) => ({ kind: i.kind === 'task' ? 'task' : 'event', title: s(i.title, 400), when: s(i.when, 200), where: s(i.where, 400), notes: s(i.notes, 20000) })) : [],
        name: s(o?.name, 200), png: typeof o?.png === 'string' ? o.png : null, jpeg: typeof o?.jpeg === 'string' ? o.jpeg : null, w: Number(o?.w) || 0, h: Number(o?.h) || 0, ics, now: now() });
    },
    'share.password': () => newPassword(),
    /** The formatting marks of some texts, as runs to draw and as plain words (for the picture and the PDF). */
    'share.rich'(o) { const t = Array.isArray(o?.texts) ? o.texts.slice(0, 400) : []; return { items: t.map((x) => ({ runs: richRuns(String(x ?? '').slice(0, 20000)), plain: plainText(String(x ?? '').slice(0, 20000)) })) }; },
    'calendar.delete.all'() { canEdit(); put(apply(def, get(), { type: 'clearCalendar' }, now())); return view(); },
  };
}
