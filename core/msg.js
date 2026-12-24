// Adim Starting Point: texts made by the logic (core) that the window shows in the user's language.
// The logic does not know the language. It hands over a message: { k: 'English text with {x}', v: { x: ... } }, and the window translates it
// (ui/i18n.js tm()). A message with a number has two English forms: { k: one, k2: other, n, v }. A text the user wrote is { raw: '...' }.
// plain() gives the English text back (used by tests and for texts that go to an AI program, which are always English).

export const M = (k, v = {}) => ({ k, v });
export const MN = (one, other, n, v = {}) => ({ k: one, k2: other, n, v });
export const R = (raw) => ({ raw: String(raw ?? '') });

export function plain(m) {
  if (m == null) return '';
  if (typeof m === 'string') return m;
  if (typeof m === 'number' || typeof m === 'boolean') return String(m);
  if (Array.isArray(m)) return m.map(plain).join('\n');
  if ('raw' in m) return m.raw;
  const tpl = 'n' in m && m.n !== 1 ? m.k2 : m.k;
  const vars = 'n' in m ? { n: m.n, ...m.v } : m.v;
  return tpl.replace(/\{([A-Za-z0-9_]+)\}/g, (x, name) => (vars && name in vars ? plain(vars[name]) : x));
}

/** Marks an English text that is kept in a table and turned into a message later: K('before'). It is the text itself; the translation check finds it by this mark. */
export const K = (s) => s;
