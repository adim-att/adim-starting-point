// Update check. Fetches two small static files from the website, verifies the signature with the release
// public key built into the app, and says whether a newer version exists. It never downloads or installs anything.
import { createPublicKey, verify } from 'node:crypto';

export function cmpVersion(a, b) {
  const p = (s) => String(s).split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0) ? 1 : -1; }
  return 0;
}

export function verifyManifest(keysB64, text, sigB64) {
  for (const k of keysB64) {
    try {
      const pub = createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' });
      if (verify(null, Buffer.from(text, 'utf8'), pub, Buffer.from(String(sigB64).trim(), 'base64'))) return true;
    } catch { /* next key */ }
  }
  return false;
}

/** Returns { status, ... }. status: not_configured | offline | bad_signature | bad_manifest | stale | ok */
export async function checkForUpdate({ updatesUrl, siteUrl, keys, current, fetchFn, lastSeq = 0 }) {
  if (!keys?.length) return { status: 'not_configured' };
  let text, sig;
  try {
    const get = async (f) => { const r = await fetchFn(`${updatesUrl}/${f}`, { signal: AbortSignal.timeout(8000), redirect: 'error' }); if (!r.ok) throw new Error(String(r.status)); return (await r.text()).slice(0, 20000); };
    [text, sig] = await Promise.all([get('latest.json'), get('latest.json.sig')]);
  } catch { return { status: 'offline' }; }
  if (!verifyManifest(keys, text, sig)) return { status: 'bad_signature' };
  let m; try { m = JSON.parse(text); } catch { return { status: 'bad_manifest' }; }
  const okFiles = Array.isArray(m.files) && m.files.every((f) => /^[\w.-]+$/.test(f.name) && /^[0-9a-f]{64}$/.test(f.sha256));
  if (m?.app !== 'adim-starting-point' || !/^\d+\.\d+\.\d+$/.test(m.version) || !Number.isInteger(m.seq) || !okFiles) return { status: 'bad_manifest' };
  if (m.seq < lastSeq) return { status: 'stale' };
  const url = typeof m.url === 'string' && m.url.startsWith(siteUrl) ? m.url : `${siteUrl}/#download`;
  // optional security notice, signed together with everything else: versions BELOW `below` have a known security problem that the newest version fixes
  const sec = m.security && typeof m.security === 'object' && /^\d+\.\d+\.\d+$/.test(String(m.security.below)) && typeof m.security.text === 'string' ? { below: m.security.below, text: m.security.text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 300), affected: cmpVersion(current, m.security.below) < 0 } : null;
  const supportEnds = typeof m.supportEnds === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.supportEnds) ? m.supportEnds : null;
  return { status: 'ok', seq: m.seq, security: sec, supportEnds, current, latest: m.version, available: cmpVersion(m.version, current) > 0, notes: String(m.notes ?? '').slice(0, 600), url, released: m.released ?? null, files: m.files };
}
