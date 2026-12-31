// Group Mode: what is kept on THIS computer, and the group folder.
//   groups.json (in the app's data folder, next to feeds.json): this computer's member keys, one new pair per group, and the folders. It is sealed under the
//   data key when a passphrase protects the app. It is never part of data.json, backups, exports, the phone file or what the AI helper can read.
//   Without a passphrase it is plain text protected only by your computer account (the app says so). Backups of groups.json are made on purpose, see "Back up my group keys".
//   The group folder holds one small signed file per action. It never holds a private key, a passphrase or a plain-text record.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync, statSync, lstatSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { LIM } from './group-log.js';
import { isKey32 } from './group-crypto.js';

const NAME_RE = /^\d{6}-[0-9a-f]{16}\.json$/, DIR_RE = /^asp-group\.[0-9a-f]{32}$/;
const cleanIdentity = (i) => (i && i.sign && i.enc && isKey32(i.sign.pub) && isKey32(i.sign.priv) && isKey32(i.enc.pub) && isKey32(i.enc.priv)
  ? { sign: { pub: i.sign.pub, priv: i.sign.priv }, enc: { pub: i.enc.pub, priv: i.enc.priv } } : null);
export { cleanIdentity };
export const cleanLabel = (s) => String(s ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 40);

/** My own view of group tasks: only a reference (the task's id) and what I decided for myself (a date, a pin). Nothing of the task itself is copied here. */
const cleanLinks = (o) => { const out = {}; if (!o || typeof o !== 'object') return out; for (const [id, v] of Object.entries(o).slice(0, 200)) if (/^[0-9a-f]{64}$/.test(id)) out[id] = { due: /^\d{4}-\d{2}-\d{2}$/.test(String(v?.due ?? '')) ? v.due : null, pin: !!v?.pin }; return out; };
export function createGroupStore({ dir, store }) {
  const file = join(dir, 'groups.json');
  let mem = null;
  const empty = () => ({ v: 1, groups: {}, pending: {} });
  const clean = (o) => {
    const out = empty(); if (!o || typeof o !== 'object') return out;
    for (const [gid, g] of Object.entries(o.groups ?? {})) { const id = cleanIdentity(g?.identity); if (/^[0-9a-f]{32}$/.test(gid) && id && typeof g.folder === 'string') out.groups[gid] = { gid, name: cleanLabel(g.name), label: cleanLabel(g.label), folder: g.folder, identity: id, added: Number(g.added) || 0, seen: /^[0-9a-f]{64}$/.test(String(g.seen ?? '')) ? g.seen : null, links: cleanLinks(g.links) }; }
    for (const [pid, p] of Object.entries(o.pending ?? {})) { const id = cleanIdentity(p?.identity); if (/^[0-9a-f]{16}$/.test(pid) && id) out.pending[pid] = { id: pid, label: cleanLabel(p.label), identity: id, added: Number(p.added) || 0 }; }
    return out;
  };
  const api = {
    /** Throws 'locked' when the data key is not available. */
    load() {
      if (mem) return mem;
      if (!existsSync(file)) { mem = empty(); return mem; }
      try { mem = clean(JSON.parse(store.openText(readFileSync(file, 'utf8')))); } catch (e) { if (e.message === 'side_locked') throw new Error('locked'); throw new Error('groups_unreadable'); }
      return mem;
    },
    exists: () => existsSync(file),
    save() { if (!mem) return; const tmp = file + '.tmp'; writeFileSync(tmp, store.sealText(JSON.stringify(mem)), { mode: 0o600 }); renameSync(tmp, file); },
    /** The app locked: forget the keys held in memory. */
    forget() { mem = null; },
    newPendingId: () => randomBytes(8).toString('hex'),

    // ---- the group folder
    folderOf(base, gid) { return join(resolve(base), `asp-group.${gid}`); },
    /** Folders a group may not use: the folder of Phone and sync (and so the optional ASP cloud account) and the calendar publish folder. A group uses your own sync tool, never ASP's. */
    forbidden: () => [],
    checkFolder(p) {
      const f = String(p ?? ''); if (!f || f.length > 1000 || !isAbsolute(f) || f.includes('\0')) throw new Error('bad_folder');
      const r = resolve(f); let st; try { st = statSync(r); } catch { throw new Error('bad_folder'); } if (!st.isDirectory()) throw new Error('bad_folder');
      for (const x of api.forbidden()) { if (!x) continue; const b = resolve(x); if (r === b || r.startsWith(b + '/') || r.startsWith(b + '\\')) throw new Error('group_folder_is_sync'); }
      return r;
    },
    /** The group folder a person points at: either the asp-group.<id> folder itself, or the folder that contains one (only one, or `gid` names which). */
    findGroupDir(p, gid = null) {
      const r = api.checkFolder(p);
      if (DIR_RE.test(r.split(/[\\/]/).pop())) return r;
      const subs = readdirSync(r, { withFileTypes: true }).filter((d) => d.isDirectory() && DIR_RE.test(d.name) && (!gid || d.name === `asp-group.${gid}`));
      if (subs.length !== 1) throw new Error(subs.length ? 'many_groups' : 'no_group_here');
      return join(r, subs[0].name);
    },
    gidOfDir(d) {
      const m = String(d).split(/[\\/]/).pop().match(/^asp-group\.([0-9a-f]{32})$/); if (!m) throw new Error('bad_folder');
      try { const j = JSON.parse(readFileSync(join(d, 'group.json'), 'utf8')); if (j?.asp !== 'group' || j.gid !== m[1]) throw new Error('bad_folder'); } catch { throw new Error('bad_folder'); }
      return m[1];
    },
    initDir(d, gid) { mkdirSync(join(d, 'ops'), { recursive: true, mode: 0o700 }); writeFileSync(join(d, 'group.json'), JSON.stringify({ asp: 'group', v: 1, gid }), { mode: 0o600 }); },
    /** Every action file in the folder, as text. Only plain files with the expected names and a sane size are read. */
    readOps(d) {
      const ops = join(d, 'ops'); const texts = []; let skipped = 0;
      let list; try { list = readdirSync(ops, { withFileTypes: true }); } catch { return { texts, skipped, reachable: existsSync(d) }; }
      for (const e of list) {
        if (!e.isFile() || !NAME_RE.test(e.name)) { if (!e.name.endsWith('.tmp')) skipped++; continue; }
        if (texts.length >= LIM.ops + 500) { skipped++; continue; }
        try { const p = join(ops, e.name); if (lstatSync(p).size > LIM.file) { skipped++; continue; } texts.push(readFileSync(p, 'utf8')); } catch { skipped++; }
      }
      return { texts, skipped, reachable: true };
    },
    writeOp(d, f) {
      if (!NAME_RE.test(f.name)) throw new Error('bad_name');
      mkdirSync(join(d, 'ops'), { recursive: true, mode: 0o700 }); const p = join(d, 'ops', f.name);
      if (existsSync(p)) return false;
      const tmp = p + '.tmp'; writeFileSync(tmp, f.text, { mode: 0o600 }); renameSync(tmp, p); return true;
    },
  };
  return api;
}
