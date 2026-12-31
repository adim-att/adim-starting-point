// Group Mode: the small cryptography layer. Only what Node already has (node:crypto). No new dependency.
//   Ed25519   signs every action.        X25519 + HKDF-SHA256 + AES-256-GCM   hands a key to one member ("wrap").
//   AES-256-GCM (the group's epoch key)   hides the content of an action from anybody who only has the folder.
// Everything here is pure and has no file access, so it is tested on its own.
import { generateKeyPairSync, createPublicKey, createPrivateKey, sign, verify, createHash, randomBytes, createCipheriv, createDecipheriv, diffieHellman, hkdfSync, scryptSync } from 'node:crypto';

export const b64 = (b) => Buffer.from(b).toString('base64');
export const unb64 = (s) => Buffer.from(String(s), 'base64');
export const sha256hex = (data) => createHash('sha256').update(data).digest('hex');
export const randomHex = (n) => randomBytes(n).toString('hex');

/** Canonical JSON: keys sorted, no spaces, only strings, safe integers, booleans, null, arrays and plain objects. Throws on anything else, so two computers always sign and hash the very same bytes. */
export function canon(v) {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'string') return JSON.stringify(v);
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'number') { if (!Number.isSafeInteger(v)) throw new Error('canon_number'); return String(v); }
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (t === 'object') {
    const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && proto !== null) throw new Error('canon_object');
    return '{' + Object.keys(v).sort().map((k) => { if (v[k] === undefined) throw new Error('canon_undefined'); return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
  }
  throw new Error('canon_type');
}

const SPKI_ED = Buffer.from('302a300506032b6570032100', 'hex'), SPKI_X = Buffer.from('302a300506032b656e032100', 'hex');
const PK8_ED = Buffer.from('302e020100300506032b657004220420', 'hex'), PK8_X = Buffer.from('302e020100300506032b656e04220420', 'hex');
const rawPub = (k) => k.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
const rawPriv = (k) => k.privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(-32);
const pubKey = (raw, spki) => createPublicKey({ key: Buffer.concat([spki, raw]), format: 'der', type: 'spki' });
const privKey = (raw, pk8) => createPrivateKey({ key: Buffer.concat([pk8, raw]), format: 'der', type: 'pkcs8' });
/** Canonical base64 only: a second spelling of the same bytes would be a second file with another hash for the same signed action. */
export const canonB64 = (s) => typeof s === 'string' && s.length <= 200000 && /^[A-Za-z0-9+/]*={0,2}$/.test(s) && b64(unb64(s)) === s;
const isB64Len = (s, n) => canonB64(s) && unb64(s).length === n;
export const isKey32 = (s) => isB64Len(s, 32);

/** A new member identity for ONE group: a signing pair and an encryption pair (base64 raw bytes). A new identity per group, so groups cannot be linked by a shared key. */
export function newIdentity() {
  const e = generateKeyPairSync('ed25519'), x = generateKeyPairSync('x25519');
  return { sign: { pub: b64(rawPub(e)), priv: b64(rawPriv(e)) }, enc: { pub: b64(rawPub(x)), priv: b64(rawPriv(x)) } };
}
export const memberId = (signPub) => sha256hex(unb64(signPub)).slice(0, 32);
/** What two people compare out loud: 20 hex characters (80 bits) of the hash of both public keys, in groups of four. */
export const fingerprint = (signPub, encPub) => sha256hex(Buffer.concat([unb64(signPub), unb64(encPub)])).slice(0, 20).toUpperCase().match(/.{4}/g).join(' ');

export function signBytes(signPriv, bytes) { return b64(sign(null, Buffer.from(bytes), privKey(unb64(signPriv), PK8_ED))); }
export function verifyBytes(signPub, bytes, sig) {
  try { if (!isKey32(signPub) || typeof sig !== 'string' || unb64(sig).length !== 64) return false; return verify(null, Buffer.from(bytes), pubKey(unb64(signPub), SPKI_ED), unb64(sig)); } catch { return false; }
}

export const newKey = () => randomBytes(32);
const aadBuf = (aad) => Buffer.from(typeof aad === 'string' ? aad : canon(aad), 'utf8');

/** Seal a JSON value under a 32-byte key. `aad` is authenticated but not hidden. */
export function sealJson(key, value, aad) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(aadBuf(aad));
  const ct = Buffer.concat([c.update(canon(value), 'utf8'), c.final()]);
  return { iv: b64(iv), ct: b64(ct), tag: b64(c.getAuthTag()) };
}
/** Returns the value, or null when the key, the data or the aad do not fit (never throws). */
export function openJson(key, box, aad) {
  try {
    if (!box || typeof box !== 'object' || !isB64Len(box.iv, 12) || !isB64Len(box.tag, 16) || typeof box.ct !== 'string') return null;
    const d = createDecipheriv('aes-256-gcm', key, unb64(box.iv)); d.setAAD(aadBuf(aad)); d.setAuthTag(unb64(box.tag));
    return JSON.parse(Buffer.concat([d.update(unb64(box.ct)), d.final()]).toString('utf8'));
  } catch { return null; }
}

const wrapKey = (shared, info) => Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), Buffer.from('asp-group-wrap-v1|' + info), 32));
/** Hand a secret (a Buffer or a JSON value) to one member: only the holder of `encPub`'s private key can open it. */
export function wrapFor(encPub, value, info) {
  const eph = generateKeyPairSync('x25519');
  const key = wrapKey(diffieHellman({ privateKey: eph.privateKey, publicKey: pubKey(unb64(encPub), SPKI_X) }), info);
  const box = sealJson(key, value, info);
  return { e: b64(rawPub(eph)), ...box };
}
export function unwrapFor(encPriv, w, info) {
  try {
    if (!w || typeof w !== 'object' || !isKey32(w.e)) return null;
    const key = wrapKey(diffieHellman({ privateKey: privKey(unb64(encPriv), PK8_X), publicKey: pubKey(unb64(w.e), SPKI_X) }), info);
    return openJson(key, w, info);
  } catch { return null; }
}

/** A secret kept under a passphrase (for the "back up my group keys" file). scrypt + AES-256-GCM. */
export function sealWithPassphrase(value, pass) {
  const salt = randomBytes(16);
  return { salt: b64(salt), ...sealJson(scryptKey(pass, salt), value, 'asp-group-identity-backup-1') };
}
const scryptKey = (pass, salt) => scryptSync(String(pass).normalize('NFKC'), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
export function openWithPassphrase(box, pass) {
  try { if (!box || !isB64Len(box.salt, 16)) return null; return openJson(scryptKey(pass, unb64(box.salt)), box, 'asp-group-identity-backup-1'); } catch { return null; }
}
