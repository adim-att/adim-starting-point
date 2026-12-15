// Local storage: one data file, atomic writes, daily snapshots, optional passphrase (scrypt + AES-256-GCM).
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, readdirSync, unlinkSync, copyFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { scryptSync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';

const KEEP = 14;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };

function seal(plain, pass) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', scryptSync(pass, salt, 32, SCRYPT), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return JSON.stringify({ asp: 1, enc: 'aes-256-gcm', kdf: 'scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}
function open(text, pass) {
  const j = JSON.parse(text);
  const d = createDecipheriv('aes-256-gcm', scryptSync(pass, Buffer.from(j.salt, 'base64'), 32, SCRYPT), Buffer.from(j.iv, 'base64'));
  d.setAuthTag(Buffer.from(j.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(j.data, 'base64')), d.final()]).toString('utf8');
}
const isEncrypted = (text) => { try { return JSON.parse(text)?.enc === 'aes-256-gcm'; } catch { return false; } };

export function openStore(dir) {
  mkdirSync(join(dir, 'snapshots'), { recursive: true, mode: 0o700 });
  const file = join(dir, 'data.json'), snapDir = join(dir, 'snapshots');
  let pass = null;
  const encodeFor = (obj) => (pass ? seal(JSON.stringify(obj), pass) : JSON.stringify(obj));
  const write = (path, text) => { const tmp = path + '.tmp'; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, path); };

  return {
    exists: () => existsSync(file),
    needsPassphrase: () => existsSync(file) && isEncrypted(readFileSync(file, 'utf8')),
    hasPassphrase: () => pass !== null || (existsSync(file) && isEncrypted(readFileSync(file, 'utf8'))),
    /** Returns the data object. Throws Error('wrong_passphrase') when the passphrase does not fit. */
    load(passphrase) {
      const text = readFileSync(file, 'utf8');
      if (!isEncrypted(text)) return JSON.parse(text);
      if (!passphrase) throw new Error('passphrase_required');
      try { const obj = JSON.parse(open(text, passphrase)); pass = passphrase; return obj; } catch { throw new Error('wrong_passphrase'); }
    },
    save(obj) { write(file, encodeFor(obj)); },
    setPassphrase(newPass, obj) { pass = newPass || null; write(file, encodeFor(obj)); },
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
    /** Decode a backup text (plain or encrypted) with the given passphrase. */
    decode(text, passphrase) {
      if (!isEncrypted(text)) return JSON.parse(text);
      if (!passphrase) throw new Error('passphrase_required');
      try { return JSON.parse(open(text, passphrase)); } catch { throw new Error('wrong_passphrase'); }
    },
    rawText: () => readFileSync(file, 'utf8'),
  };
}
