// Release signing helpers (used by release.mjs and by the tests). The PRIVATE key never goes in the app folder.
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
export const publicB64 = (pub) => (pub.type === 'public' ? pub : createPublicKey(pub)).export({ type: 'spki', format: 'der' }).toString('base64');

export function keygen(dir) {
  const priv = join(dir, 'release-private.pem');
  if (existsSync(priv)) throw new Error(`A key already exists in ${dir}. Refusing to overwrite it.`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  writeFileSync(join(dir, 'release-key.pub'), pem);
  return { b64: publicB64(publicKey), pem };
}

/** Writes SHA256SUMS(+.sig, raw binary for openssl) and latest.json(+.sig, base64 for the app) into outDir. */
export function signRelease({ privateKeyPem, files, version, notes = '', url, outDir, now = Date.now(), security = null, supportEnds = null }) {
  const key = createPrivateKey(privateKeyPem);
  const list = files.map((p) => ({ name: p.split('/').pop(), sha256: sha256File(p), size: statSync(p).size })).sort((a, b) => a.name.localeCompare(b.name));
  const sums = list.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n';
  const manifest = JSON.stringify({ app: 'adim-starting-point', version, seq: Math.floor(now / 1000), released: new Date(now).toISOString().slice(0, 10), notes, url, ...(supportEnds ? { supportEnds } : {}), ...(security ? { security } : {}), files: list }, null, 2) + '\n';
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'SHA256SUMS'), sums);
  writeFileSync(join(outDir, 'SHA256SUMS.sig'), sign(null, Buffer.from(sums), key));
  writeFileSync(join(outDir, 'latest.json'), manifest);
  writeFileSync(join(outDir, 'latest.json.sig'), sign(null, Buffer.from(manifest), key).toString('base64') + '\n');
  return { list, sums, manifest };
}

/** For inspectors: checks the signature on SHA256SUMS and every listed file that is present next to it. */
export function verifyRelease({ publicKeyPem, dir }) {
  const pub = createPublicKey(publicKeyPem);
  const sums = readFileSync(join(dir, 'SHA256SUMS'));
  const sigOk = verify(null, sums, pub, readFileSync(join(dir, 'SHA256SUMS.sig')));
  const files = sums.toString().trim().split('\n').map((l) => { const [h, n] = l.split(/\s{2}/); const p = join(dir, n); return { name: n, expected: h, present: existsSync(p), ok: existsSync(p) ? sha256File(p) === h : null }; });
  return { sigOk, files, allOk: sigOk && files.every((f) => f.ok !== false) };
}
export const listDist = (dir, version = '') => readdirSync(dir).filter((f) => /\.(deb|AppImage)$/.test(f) && (!version || f.includes(version))).map((f) => join(dir, f));
