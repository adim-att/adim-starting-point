#!/usr/bin/env node
// Release tool. Run it on YOUR computer, never on the server.
//   node tools/release.mjs keygen                      make the release key pair (once)
//   node tools/release.mjs sign <version> ["notes"] [--security "one sentence" [--below <version>]]    after `npm run dist`: checksums + signed update manifest
//   node tools/release.mjs verify <folder> [public.pem]  check a downloaded release (for anyone)
import { readFileSync, mkdirSync, rmSync, copyFileSync, renameSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { keygen, signRelease, verifyRelease, listDist } from './release-lib.mjs';
import { buildSbom } from './sbom-lib.mjs';

const keyDir = process.env.ASP_RELEASE_KEY_DIR || join(homedir(), '.asp-release');
const argv = process.argv.slice(2), flag = (n) => { const i = argv.indexOf(n); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v ?? null; };
const SUPPORT_ENDS = '2031-12-31';   // the last day this product line gets free security updates (Cyber Resilience Act: at least five years). Change it only to LATER dates, and publish the new date on the security page.
const secText = flag('--security'), secBelow = flag('--below');
const [cmd, a, b] = argv;
try {
  if (cmd === 'keygen') {
    const k = keygen(keyDir);
    console.log(`Private key saved to ${keyDir}/release-private.pem. KEEP IT OFFLINE. Back it up on a USB stick. Never upload it anywhere.\n`);
    console.log('Put this line in src/core/config.json as the value of "releaseKeys" (inside the square brackets, in quotes):');
    console.log(k.b64 + '\n');
    console.log('Public key for the website and for inspectors (also saved as release-key.pub):\n' + k.pem);
  } else if (cmd === 'sign') {
    if (!/^\d+\.\d+\.\d+$/.test(a ?? '')) throw new Error('Usage: node tools/release.mjs sign 0.3.0 "what changed"');
    let files = listDist('dist', a); if (!files.length) throw new Error(`No installer for version ${a} in dist/. Run npm run dist first (is "version" in package.json ${a}?).`);
    // the software bill of materials (CycloneDX) is made now and signed together with the installers
    const pkgJson = JSON.parse(readFileSync('package.json', 'utf8')); if (pkgJson.version !== a) throw new Error(`package.json says ${pkgJson.version}, not ${a}.`);
    let runtime = {}; try { const exe = JSON.parse(execFileSync('node', ['-p', "JSON.stringify(require('electron'))"], { encoding: 'utf8' })); runtime = JSON.parse(execFileSync(exe, ['-e', 'console.log(JSON.stringify(process.versions))'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30000 })); } catch (e) { console.log('Note: could not ask Electron for its versions (' + e.message.split('\n')[0] + '). The SBOM will list Electron from package-lock only.'); }
    if (!runtime.electron) runtime = { electron: JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version };
    const sbomFile = join('dist', `adim-starting-point-${a}.cdx.json`);
    writeFileSync(sbomFile, JSON.stringify(buildSbom({ pkg: pkgJson, lock: JSON.parse(readFileSync('package-lock.json', 'utf8')), runtime }), null, 1) + '\n'); files = [...files, sbomFile];
    const base = join('dist', `release-${a}`); rmSync(base, { recursive: true, force: true });
    const dl = join(base, 'downloads'), up = join(base, 'updates'); mkdirSync(dl, { recursive: true }); mkdirSync(up, { recursive: true });
    const r = signRelease({ privateKeyPem: readFileSync(join(keyDir, 'release-private.pem')), files, version: a, notes: b ?? '', supportEnds: SUPPORT_ENDS, security: secText ? { below: secBelow ?? a, text: secText.slice(0, 300) } : null, url: JSON.parse(readFileSync('src/core/config.json', 'utf8')).siteUrl + '/#download', outDir: base });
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
