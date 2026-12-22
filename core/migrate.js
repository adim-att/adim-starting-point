// Moves saved data from an older layout to the current one. Each step is small, pure and tested.
// Rule: a step may only add or reshape data. It never throws data away.
// 1 -> 2: the calendar. Adds data.calendar (not asked yet, no events). Nothing is removed or changed.
export const MIGRATIONS = [
  { from: 1, to: 2, run: (d) => ({ ...d, calendar: d.calendar && Array.isArray(d.calendar.events) ? d.calendar : { enabled: null, events: [], deleted: [] } }) },
];

export function migrate(data, target, migrations = MIGRATIONS, def = null) {
  let d = structuredClone(data);
  let v = Number.isInteger(d.dataVersion) ? d.dataVersion : 1;
  if (v > target) throw new Error('data_newer_than_app');
  while (v < target) {
    const step = migrations.find((m) => m.from === v);
    if (!step) throw new Error('migration_missing');
    d = step.run(d, def);
    if (!d || typeof d !== 'object') throw new Error('migration_failed');
    d.dataVersion = step.to; v = step.to;
  }
  return d;
}
