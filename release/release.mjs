#!/usr/bin/env node
// Release tool. Run it on YOUR computer, never on the server.
//   node tools/release.mjs keygen                      make the release key pair (once)
//   node tools/release.mjs sign <version> ["notes"]    after `npm run dist`: checksums + signed update manifest
//   node tools/release.mjs verify <folder> [public.pem]  check a downloaded release (for anyone)
import { readFileSync, mkdirSync, rmSync, copyFileSync, renameSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { keygen, signRelease, verifyRelease, listDist } from './release-lib.mjs';

const keyDir = process.env.ASP_RELEASE_KEY_DIR || join(homedir(), '.asp-release');
const [cmd, a, b] = process.argv.slice(2);
try {
  if (cmd === 'keygen') {
    const k = keygen(keyDir);
    console.log(`Private key saved to ${keyDir}/release-private.pem. KEEP IT OFFLINE. Back it up on a USB stick. Never upload it anywhere.\n`);
    console.log('Put this line in src/core/config.json as the value of "releaseKeys" (inside the square brackets, in quotes):');
    console.log(k.b64 + '\n');
    console.log('Public key for the website and for inspectors (also saved as release-key.pub):\n' + k.pem);
  } else if (cmd === 'sign') {
    if (!/^\d+\.\d+\.\d+$/.test(a ?? '')) throw new Error('Usage: node tools/release.mjs sign 0.3.0 "what changed"');
    const files = listDist('dist', a); if (!files.length) throw new Error(`No installer for version ${a} in dist/. Run npm run dist first (is "version" in package.json ${a}?).`);
    const base = join('dist', `release-${a}`); rmSync(base, { recursive: true, force: true });
    const dl = join(base, 'downloads'), up = join(base, 'updates'); mkdirSync(dl, { recursive: true }); mkdirSync(up, { recursive: true });
    const r = signRelease({ privateKeyPem: readFileSync(join(keyDir, 'release-private.pem')), files, version: a, notes: b ?? '', url: JSON.parse(readFileSync('src/core/config.json', 'utf8')).siteUrl + '/#download', outDir: base });
    for (const f of files) copyFileSync(f, join(dl, basename(f)));
    for (const n of ['SHA256SUMS', 'SHA256SUMS.sig']) renameSync(join(base, n), join(dl, n));
    for (const n of ['latest.json', 'latest.json.sig']) renameSync(join(base, n), join(up, n));
    if (existsSync(join(keyDir, 'release-key.pub'))) copyFileSync(join(keyDir, 'release-key.pub'), join(dl, 'release-key.pub'));
    const v = verifyRelease({ publicKeyPem: readFileSync(join(keyDir, 'release-key.pub')), dir: dl });
    if (!v.allOk) throw new Error('Self-check of the signed release failed. Do not upload it.');
    console.log(r.sums + `\nSigned and self-checked. Two folders are ready in ${base}:\n  downloads/  -> upload to the "downloads" folder of asp.adim.cc (installers, SHA256SUMS, SHA256SUMS.sig, release-key.pub)\n  updates/    -> upload to the "updates" folder of asp.adim.cc (latest.json, latest.json.sig). Upload this LAST, after the installers.`);
  } else if (cmd === 'verify') {
    const r = verifyRelease({ publicKeyPem: readFileSync(b ?? join(a, 'release-key.pub')), dir: a });
    console.log(r.sigOk ? 'Signature on SHA256SUMS: VALID' : 'Signature on SHA256SUMS: INVALID');
    for (const f of r.files) console.log(`${f.ok === null ? 'not downloaded' : f.ok ? 'OK            ' : 'MISMATCH      '}  ${f.name}`);
    process.exit(r.allOk ? 0 : 1);
  } else console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 5).join('\n'));
} catch (e) { console.error('Error: ' + e.message); process.exit(1); }
