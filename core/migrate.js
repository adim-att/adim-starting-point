// Moves saved data from an older layout to the current one. Each step is small, pure and tested.
// Rule: a step may only add or reshape data. It never throws data away.
// 1 -> 2: the calendar. Adds data.calendar (not asked yet, no events). Nothing is removed or changed.
// 2 -> 3: who a to-do is for, the people list and the giving floors. Adds data.people (empty), data.profile (empty), settings.give and settings.syncPeople (off).
//         Every to-do gets purpose 'me', no circle and no person, which is what it always was. Nothing is removed or changed.
// 3 -> 4: a to-do can also help other Abilities columns, and the log records more than rating changes. Every to-do gets also: [] (it helps only its own column, which is what it always did).
//         The log keeps what it had. Nothing is removed or changed.
// 4 -> 5: Money. Adds data.money (null: not started) and settings.syncMoney (off). Nothing is removed or changed.
// 5 -> 6: the Tax planner for Lithuania. Money gets tax: null (never asked). A Tracker line may get a tax part later; the lines you have stay as they are. Nothing is removed or changed.
export const MIGRATIONS = [
  { from: 1, to: 2, run: (d) => ({ ...d, calendar: d.calendar && Array.isArray(d.calendar.events) ? d.calendar : { enabled: null, events: [], deleted: [] } }) },
  { from: 2, to: 3, run: (d) => ({
    ...d,
    people: Array.isArray(d.people) ? d.people : [],
    profile: d.profile && typeof d.profile === 'object' ? d.profile : { offers: [], needs: [] },
    todos: (d.todos ?? []).map((t) => ({ purpose: 'me', circle: null, personId: null, ...t })),
    settings: { ...(d.settings ?? {}), give: d.settings?.give ?? { floors: {} }, syncPeople: d.settings?.syncPeople ?? false },
  }) },
  { from: 3, to: 4, run: (d) => ({ ...d, log: Array.isArray(d.log) ? d.log : [], todos: (d.todos ?? []).map((t) => ({ also: [], ...t })) }) },
  { from: 4, to: 5, run: (d) => ({ ...d, money: d.money ?? null, settings: { ...(d.settings ?? {}), syncMoney: d.settings?.syncMoney ?? false } }) },
  { from: 5, to: 6, run: (d) => ({ ...d, money: d.money && typeof d.money === 'object' ? { ...d.money, tax: d.money.tax ?? null } : d.money ?? null }) },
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
