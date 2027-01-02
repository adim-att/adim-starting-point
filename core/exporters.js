import { DATA_VERSION } from './model.js';
import { migrate } from './migrate.js';
import { cleanMoney } from './money.js';
const q = (v) => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? "'" + s : s; }; // stops spreadsheet formula injection
const cell = (v) => `"${q(v).replace(/"/g, '""')}"`;
const row = (a) => a.map(cell).join(',');
const date = (t) => (t ? new Date(t).toISOString().slice(0, 10) : '');

export function toJSON(data) {
  return { filename: `adim-starting-point-${new Date().toISOString().slice(0, 10)}.json`, mime: 'application/json', content: JSON.stringify({ app: 'adim-starting-point', exportVersion: 1, data }, null, 2) };
}
export function toCSV(def, v) {
  const name = Object.fromEntries(def.columns.map((c) => [c.id, c.name]));
  const lines = [row(['Section', 'Pillar', 'Column', 'Text', 'Marker', 'State', 'Level', 'Unattainable', 'Status', 'Prospect', 'Effective status', 'Effective prospect', 'Notes', 'Date', 'For', 'Circle', 'Also helps'])];
  for (const c of def.columns) {
    const r = v.data.ratings[c.id], e = v.computed.effective[c.id];
    lines.push(row(['Rating', 'abilities', c.name, '', '', '', '', '', r.status, r.prospect, e.status.toFixed(1), e.prospect.toFixed(1), '', '', '', '', '']));
  }
  for (const t of v.todos) lines.push(row(['To-do', t.pillar, name[t.column] ?? '', t.text, t.marker ?? '', t.state, t.depth ?? 0, t.unattainable ? 'yes' : '', '', '', '', '', t.notes, t.due ? `${t.due.kind} ${t.due.date}` : '', { me: 'me', others: 'others', both: 'both' }[t.purpose] ?? 'me', t.circle ?? '', (t.also ?? []).map((id) => name[id]).filter(Boolean).join('; ')]));
  for (const p of v.data.principles) lines.push(row(['Principle', 'principles', '', p.text, '', '', '', '', '', '', '', '', '', '', '', '', '']));
  for (const n of v.data.notes) lines.push(row(['Note', '', name[n.columnId] ?? '', n.title, '', '', '', '', '', '', '', '', n.text, '', '', '', '']));
  return { filename: `adim-starting-point-${new Date().toISOString().slice(0, 10)}.csv`, mime: 'text/csv', content: '﻿' + lines.join('\r\n') + '\r\n' };
}
/** Validates an exported or backup file and returns the data inside. Throws Error('bad_file') on anything odd. */
export function parseImport(obj, def) {
  const data = obj?.app === 'adim-starting-point' ? obj.data : obj;
  const ok = data && typeof data === 'object' && Number.isInteger(data.dataVersion) && data.dataVersion <= DATA_VERSION
    && data.ratings && typeof data.ratings === 'object' && Array.isArray(data.todos) && Array.isArray(data.principles) && Array.isArray(data.notes) && Array.isArray(data.log) && data.settings?.overrides;
  if (!ok) throw new Error('bad_file');
  const ids = new Set(def.columns.map((c) => c.id));
  for (const id of ids) if (!data.ratings[id]) data.ratings[id] = { status: 50, prospect: 50 };
  for (const id of Object.keys(data.ratings)) if (!ids.has(id)) { /* a column from another structure version: kept, ignored by the formula */ }
  const out = data.dataVersion < DATA_VERSION ? migrate(data, DATA_VERSION) : data;
  try { out.money = cleanMoney(out.money); } catch { throw new Error('bad_file'); }   // Money is checked like everything else that comes from a file
  return out;   // an older backup or phone file gets the newer layout (the calendar part) added
}
