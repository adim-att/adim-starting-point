// Optional: remember the Nextcloud login on THIS phone, locked with your sync passphrase.
// Nothing here runs unless you tick "Remember on this phone". The app password (with the address, user name and folder) is encrypted
// in your browser with AES-256-GCM, using a key made from your sync passphrase (PBKDF2-SHA256, 600,000 rounds, a random salt), and the
// result is kept in this browser's local storage. The passphrase itself is never stored, and nothing here is sent anywhere.
// Without the sync passphrase the stored text cannot be read. A weak passphrase can be guessed by someone who has your phone, so make it a good one.
const te = new TextEncoder(), td = new TextDecoder();
export const SAVED_KEY = 'asp-phone-nc-saved';
const AAD = te.encode('asp-nc-1'), ITER = 600000;
const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const store = (s) => s ?? globalThis.localStorage;

async function keyFor(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', te.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITER, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
/** Is there a saved login? (Only the fact that it exists and which cloud it is for: the address and user name are already kept in plain text by the page.) */
export function savedLoginExists(s) {
  try { const o = JSON.parse(store(s).getItem(SAVED_KEY) || 'null'); return !!(o && o.v === 1 && o.ct); } catch { return false; }
}
/** Encrypts { server, user, folder, pass } with the sync passphrase and stores it. Throws if the browser will not store it. */
export async function saveLogin({ server, user, folder = '', pass }, passphrase, s) {
  if (!server || !user || !pass || !passphrase) throw new Error('saved_login_incomplete');
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, await keyFor(passphrase, salt), te.encode(JSON.stringify({ server, user, folder, pass }))));
  try { store(s).setItem(SAVED_KEY, JSON.stringify({ v: 1, kdf: 'PBKDF2-SHA256', iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct) })); } catch { throw new Error('cloud_storage'); }
}
/** Decrypts the saved login. A wrong passphrase (or a changed stored text) throws 'wrong_passphrase'. */
export async function loadLogin(passphrase, s) {
  let o; try { o = JSON.parse(store(s).getItem(SAVED_KEY) || 'null'); } catch { o = null; }
  if (!o || o.v !== 1 || !o.ct) throw new Error('no_saved_login');
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(o.iv), additionalData: AAD }, await keyFor(passphrase, unb64(o.salt)), unb64(o.ct));
    const v = JSON.parse(td.decode(pt)); if (!v?.server || !v?.user || !v?.pass) throw new Error('x');
    return { server: v.server, user: v.user, folder: v.folder ?? '', pass: v.pass };
  } catch { throw new Error('wrong_passphrase'); }
}
export function forgetLogin(s) { try { store(s).removeItem(SAVED_KEY); } catch { /* nothing to remove */ } }
