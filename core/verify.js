import { createPublicKey, verify } from 'node:crypto';
const DAY = 86400, OFFLINE_GRACE = 14 * DAY;

/** Returns the token payload if the signature matches one of the built-in public keys, else null. */
export function verifyToken(publicKeysB64, token) {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  for (const k of publicKeysB64) {
    try {
      const pub = createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' });
      if (verify(null, Buffer.from(body), pub, Buffer.from(sig, 'base64url'))) {
        const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        return p && p.v === 1 ? p : null;
      }
    } catch { /* try next key */ }
  }
  return null;
}

/** state: 'active' | 'grace' | 'lapsed' | 'unlicensed'. lastSeen stops a turned-back clock from extending a license. */
export function evaluate(publicKeys, token, nowSec, lastSeen = 0) {
  const now = Math.max(nowSec, lastSeen);
  const p = token ? verifyToken(publicKeys, token) : null;
  if (!p) return { state: 'unlicensed', now };
  const info = { now, plan: p.plan, periodEnd: p.pe, expires: p.exp, deviceId: p.did };
  if (now <= p.exp) return { state: p.state, ...info };
  if (p.state !== 'lapsed' && now <= p.exp + OFFLINE_GRACE) return { state: 'grace', ...info, offline: true };
  return { state: 'lapsed', ...info };
}
