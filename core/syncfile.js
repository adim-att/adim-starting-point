// The sync file: your data, encrypted, for moving between the computer and a phone page through a folder that Dropbox, Nextcloud, Syncthing or any other tool keeps in sync.
// This module uses only the Web Crypto API (crypto.subtle), so the very same code runs in the desktop app and in the phone page.
// The format is written down in SYNC-FORMAT.md (Creative Commons BY-NC-SA 4.0).
export const SYNC_FORMAT = 1;
export const SYNC_FILE = 'adim-starting-point.sync.json';
/** Every write gets its own file name, so a sync tool never has two files with the same name to "replace" or rename. Readers use the highest `rev`, not the name. */
export const syncFileName = (rev) => `adim-starting-point.sync.r${rev}.json`;
export const SYNC_NAME_RE = /^adim-starting-point.*sync.*\.json$/i;
/** The calendar has its own small encrypted file (kind 'calendar'): both the computer and the phone can write it at any time, and the copies are merged. */
export const CAL_FORMAT = 1;
export const calFileName = (rev) => `adim-starting-point-calendar-sync.r${rev}.json`;
export const isCalName = (n) => /calendar/i.test(n) && SYNC_NAME_RE.test(n);
export const KDF_ITER = 600000;                 // PBKDF2-HMAC-SHA256 rounds
const MIN_ITER = 200000, MAX_ITER = 5000000;    // what an opened file may ask for
export const MAX_BYTES = 60 * 1024 * 1024;

const te = new TextEncoder(), td = new TextDecoder();
const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => { const bin = atob(String(s)); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const subtle = () => { const c = globalThis.crypto; if (!c?.subtle) throw new Error('no_webcrypto'); return c.subtle; };

/** The part of the file that is not secret: who has the data now, and which version it is. */
export function cleanState(st) {
  const ok = st && typeof st === 'object' && (st.mode === 'home' || st.mode === 'errand') && Number.isInteger(st.rev) && st.rev >= 1
    && (st.writer === 'desktop' || st.writer === 'phone') && typeof st.updated === 'string' && st.updated.length <= 40;
  if (!ok) throw new Error('bad_sync_file');
  return { mode: st.mode, rev: st.rev, writer: st.writer, updated: st.updated, holder: typeof st.holder === 'string' ? st.holder.slice(0, 40) : null };
}
const aad = (s, kind = 'sync') => te.encode(kind === 'calendar' ? `asp-cal-${CAL_FORMAT}|${s.rev}|${s.mode}|${s.writer}|${s.updated}` : `asp-sync-${SYNC_FORMAT}|${s.rev}|${s.mode}|${s.writer}|${s.updated}`);   // binds the plain state to the encrypted data

async function deriveKey(passphrase, salt, iter) {
  const base = await subtle().importKey('raw', te.encode(String(passphrase).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Encrypt `data` with the passphrase. `state` is {mode, rev, writer, holder?}. Returns the object to save as JSON. */
/** A NEW sync passphrase must have at least this many characters (older files made with 8 can still be opened). */
export const SYNC_MIN = 12;

export async function sealSync(data, passphrase, state, now = Date.now(), kind = 'sync') {
  if (!passphrase || String(passphrase).length < 8) throw new Error('passphrase_short');
  const st = cleanState({ ...state, updated: new Date(now).toISOString() });
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16)), iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt, KDF_ITER);
  const plain = te.encode(JSON.stringify({ data, savedAt: st.updated }));
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad(st, kind) }, key, plain));   // ciphertext followed by the 16-byte tag
  return { app: 'adim-starting-point', format: kind, syncVersion: kind === 'calendar' ? CAL_FORMAT : SYNC_FORMAT, state: st,
    kdf: { alg: 'PBKDF2-SHA256', iter: KDF_ITER, salt: b64(salt) }, cipher: { alg: 'AES-256-GCM', iv: b64(iv) }, payload: b64(ct) };
}

/** Reads only the plain state. Throws Error('bad_sync_file') for anything that is not a sync file. */
export function readSyncState(file, kind = 'sync') {
  if (!file || file.app !== 'adim-starting-point' || file.format !== kind || file.syncVersion !== (kind === 'calendar' ? CAL_FORMAT : SYNC_FORMAT)) throw new Error('bad_sync_file');
  return cleanState(file.state);
}

/** Decrypt. Throws 'bad_sync_file', 'wrong_passphrase' (also when the file was changed) or 'sync_newer_than_app'. */
export async function openSync(file, passphrase, kind = 'sync') {
  const st = readSyncState(file, kind);
  const iter = file.kdf?.iter;
  if (file.kdf?.alg !== 'PBKDF2-SHA256' || !Number.isInteger(iter) || iter < MIN_ITER || iter > MAX_ITER || file.cipher?.alg !== 'AES-256-GCM') throw new Error('bad_sync_file');
  let salt, iv, ct; try { salt = unb64(file.kdf.salt); iv = unb64(file.cipher.iv); ct = unb64(file.payload); } catch { throw new Error('bad_sync_file'); }
  if (salt.length < 8 || iv.length !== 12 || ct.length < 17) throw new Error('bad_sync_file');
  const key = await deriveKey(passphrase, salt, iter);
  let plain; try { plain = await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: aad(st, kind) }, key, ct); } catch { throw new Error('wrong_passphrase'); }
  let o; try { o = JSON.parse(td.decode(plain)); } catch { throw new Error('bad_sync_file'); }
  if (!o || typeof o.data !== 'object') throw new Error('bad_sync_file');
  return { data: o.data, state: st };
}
