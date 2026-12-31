// Local storage: one data file, atomic writes, daily snapshots, optional passphrase and recovery key (scrypt + AES-256-GCM).
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, readdirSync, unlinkSync, copyFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { scryptSync, randomBytes, createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';

const KEEP = 14;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

// File format. v1 (0.3.x): the passphrase itself derives the key. v2 (0.4.x): a random data key encrypts the data, and that
// key is stored "wrapped" under each secret that may open the file: the passphrase and, optionally, a recovery key.
const b64 = (b) => Buffer.from(b).toString('base64'), unb64 = (s) => Buffer.from(s, 'base64');
const kek = (secret, salt) => scryptSync(secret, salt, 32, SCRYPT);
function wrap(dek, secret, type) {
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', kek(secret, salt), iv);
  const wrapped = Buffer.concat([c.update(dek), c.final()]);
  return { type, salt: b64(salt), iv: b64(iv), tag: b64(c.getAuthTag()), wrapped: b64(wrapped) };
}
function unwrap(slot, secret) {
  try {
    const d = createDecipheriv('aes-256-gcm', kek(secret, unb64(slot.salt)), unb64(slot.iv)); d.setAuthTag(unb64(slot.tag));
    return Buffer.concat([d.update(unb64(slot.wrapped)), d.final()]);
  } catch { return null; }
}
function seal2(plain, dek, slots) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', dek, iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return JSON.stringify({ asp: 1, enc: 'aes-256-gcm', v: 2, kdf: 'scrypt', keys: slots, iv: b64(iv), tag: b64(c.getAuthTag()), data: b64(data) });
}
function open2(j, dek) {
  const d = createDecipheriv('aes-256-gcm', dek, unb64(j.iv)); d.setAuthTag(unb64(j.tag));
  return Buffer.concat([d.update(unb64(j.data)), d.final()]).toString('utf8');
}
function open1(j, pass) {
  const d = createDecipheriv('aes-256-gcm', kek(pass, unb64(j.salt)), unb64(j.iv)); d.setAuthTag(unb64(j.tag));
  return Buffer.concat([d.update(unb64(j.data)), d.final()]).toString('utf8');
}
const isEncrypted = (text) => { try { return JSON.parse(text)?.enc === 'aes-256-gcm'; } catch { return false; } };

// Recovery key: 25 characters from an alphabet without look-alikes (125 bits), shown as XXXXX-XXXXX-XXXXX-XXXXX-XXXXX.
const RALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const normRecovery = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const looksLikeRecovery = (s) => /^[A-HJ-NP-Z2-9]{25}$/.test(normRecovery(s));
export function newRecoveryKey() { let s = ''; for (const x of randomBytes(25)) s += RALPHA[x & 31]; return s.match(/.{5}/g).join('-'); }

/** Open an encrypted text with a secret (passphrase or recovery key). Returns { obj, dek, via, slots } or throws wrong_passphrase. */
function openAny(text, secret, mem) {
  const j = JSON.parse(text);
  if (j.v === 2) {
    const keys = Array.isArray(j.keys) ? j.keys : [];
    const slotsOf = () => ({ pass: keys.find((k) => k.type === 'pass') || null, recovery: keys.find((k) => k.type === 'recovery') || null });
    if (mem?.dek) { try { return { obj: JSON.parse(open2(j, mem.dek)), dek: mem.dek, via: mem.via, slots: slotsOf() }; } catch {} }
    if (secret) {
      for (const slot of keys) {
        if (slot.type === 'recovery' && !looksLikeRecovery(secret)) continue;
        const dek = unwrap(slot, slot.type === 'recovery' ? normRecovery(secret) : secret);
        if (dek) { try { return { obj: JSON.parse(open2(j, dek)), dek, via: slot.type, slots: slotsOf() }; } catch {} }
      }
    }
  } else {
    if (mem?.pass) { try { return { obj: JSON.parse(open1(j, mem.pass)), dek: null, via: 'pass', slots: null, v1pass: mem.pass }; } catch {} }
    if (secret) { try { return { obj: JSON.parse(open1(j, secret)), dek: null, via: 'pass', slots: null, v1pass: secret }; } catch {} }
  }
  throw new Error(secret ? 'wrong_passphrase' : 'passphrase_required');
}

export function openStore(dir) {
  mkdirSync(join(dir, 'snapshots'), { recursive: true, mode: 0o700 });
  const file = join(dir, 'data.json'), snapDir = join(dir, 'snapshots');
  let dek = null, slots = {}, via = null, v1pass = null; // held in memory only while unlocked
  const encodeFor = (obj) => (dek ? seal2(JSON.stringify(obj), dek, [slots.pass, slots.recovery].filter(Boolean)) : JSON.stringify(obj));
  const write = (path, text) => { const tmp = path + '.tmp'; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, path); };
  const diskKeys = () => { try { const j = JSON.parse(readFileSync(file, 'utf8')); return j.v === 2 && Array.isArray(j.keys) ? j.keys : []; } catch { return []; } };
  const mem = () => ({ dek, via, pass: v1pass });

  return {
    exists: () => existsSync(file),
    needsPassphrase: () => existsSync(file) && isEncrypted(readFileSync(file, 'utf8')),
    hasPassphrase: () => dek !== null || v1pass !== null || (existsSync(file) && isEncrypted(readFileSync(file, 'utf8'))),
    hasRecovery: () => existsSync(file) && diskKeys().some((k) => k.type === 'recovery'),
    /** How the file was opened last: 'pass', 'recovery', or null. */
    loadedVia: () => via,
    /** Returns the data object. The secret may be the passphrase or the recovery key. Throws Error('wrong_passphrase') when nothing fits. */
    load(secret) {
      const text = readFileSync(file, 'utf8');
      if (!isEncrypted(text)) return JSON.parse(text);
      if (!secret) throw new Error('passphrase_required');
      const r = openAny(text, secret, null);
      via = r.via;
      if (r.dek) { dek = r.dek; slots = r.slots; v1pass = null; }
      else { // an older (0.3.x) file: it becomes a v2 file the next time it is saved
        dek = randomBytes(32); slots = { pass: wrap(dek, r.v1pass, 'pass'), recovery: null }; v1pass = r.v1pass;
      }
      return r.obj;
    },
    save(obj) { write(file, encodeFor(obj)); },
    /** Forget the keys held in memory. The next start (or unlock) needs the passphrase or the recovery key again. */
    lock() { dek = null; slots = {}; via = null; v1pass = null; },
    /** Set, change or (with null) remove the passphrase. Removing it also removes the recovery key: the file becomes plain. */
    setPassphrase(newPass, obj) {
      if (!newPass) { dek = null; slots = {}; via = null; v1pass = null; write(file, JSON.stringify(obj)); return; }
      if (!dek) dek = randomBytes(32);
      slots = { ...slots, pass: wrap(dek, newPass, 'pass') }; v1pass = null; via = 'pass';
      write(file, encodeFor(obj));
    },
    /** Make a new recovery key (replacing any older one). Returns the key text; only its wrapped form is stored. */
    createRecovery(obj) {
      if (!dek) throw new Error('no_passphrase');
      const key = newRecoveryKey();
      slots = { ...slots, recovery: wrap(dek, normRecovery(key), 'recovery') };
      write(file, encodeFor(obj)); return key;
    },
    removeRecovery(obj) { if (!dek) throw new Error('no_passphrase'); slots = { ...slots, recovery: null }; write(file, encodeFor(obj)); },
    /** One snapshot per day (kept 14), plus named ones such as before-update or before-restore. */
    snapshot(label = '') {
      if (!existsSync(file)) return null;
      const day = new Date().toISOString().slice(0, 10);
      const name = label ? `${day}-${label}-${Date.now()}.json` : `${day}.json`;
      if (!label && existsSync(join(snapDir, name))) return null;
      copyFileSync(file, join(snapDir, name));
      const auto = readdirSync(snapDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      for (const f of auto.slice(0, Math.max(0, auto.length - KEEP))) unlinkSync(join(snapDir, f));
      const named = readdirSync(snapDir).filter((f) => f.endsWith('.json') && !/^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      for (const f of named.slice(0, Math.max(0, named.length - 20))) unlinkSync(join(snapDir, f)); // keep the last 20 named ones (before-update, before-restore)
      return name;
    },
    listSnapshots: () => readdirSync(snapDir).filter((f) => f.endsWith('.json')).sort().reverse(),
    readSnapshot: (name) => { if (!/^[\w.-]+\.json$/.test(name)) throw new Error('bad_name'); return readFileSync(join(snapDir, name), 'utf8'); },
    /** Decode a backup or snapshot text (plain or encrypted). While unlocked, the keys already in memory are tried first. */
    decode(text, secret) {
      if (!isEncrypted(text)) return JSON.parse(text);
      return openAny(text, secret, mem()).obj;
    },
    rawText: () => readFileSync(file, 'utf8'),
    /** For small side files that must not leave in backups (group keys). Sealed under a key derived from the data key when a passphrase protects the data; otherwise plain text, protected only by the computer account. */
    sealText(text) {
      if (!dek) return JSON.stringify({ asp: 'side', v: 1, enc: false, text: String(text) });
      const k = Buffer.from(hkdfSync('sha256', dek, Buffer.alloc(0), Buffer.from('asp-side-file-v1'), 32)), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', k, iv);
      const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
      return JSON.stringify({ asp: 'side', v: 1, enc: true, iv: b64(iv), tag: b64(c.getAuthTag()), ct: b64(ct) });
    },
    /** Returns the text, or throws Error('side_locked') when it is sealed and the data key is not in memory, or Error('side_bad') when it cannot be read. */
    openText(raw) {
      let j; try { j = JSON.parse(raw); } catch { throw new Error('side_bad'); }
      if (!j || j.asp !== 'side' || j.v !== 1) throw new Error('side_bad');
      if (!j.enc) { if (typeof j.text !== 'string') throw new Error('side_bad'); return j.text; }
      if (!dek) throw new Error('side_locked');
      try {
        const k = Buffer.from(hkdfSync('sha256', dek, Buffer.alloc(0), Buffer.from('asp-side-file-v1'), 32)), d = createDecipheriv('aes-256-gcm', k, unb64(j.iv)); d.setAuthTag(unb64(j.tag));
        return Buffer.concat([d.update(unb64(j.ct)), d.final()]).toString('utf8');
      } catch { throw new Error('side_bad'); }
    },
  };
}
