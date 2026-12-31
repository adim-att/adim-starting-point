#!/usr/bin/env node
// Security routine for EVERY release. Run it on the Lubuntu mini PC (it needs the internet, for npm).
//   node tools/security-check.mjs
// It checks three things and prints a plain verdict. Exit code 1 means: do not release yet.
//   1. Is Electron (which carries Chromium and Node.js) still one of the three newest major versions? Older ones no longer get security fixes.
//   2. Does `npm audit` know of problems in what the program ships or in what builds it?
//   3. Is the support end date still in the future?
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const SUPPORT_ENDS = '2031-12-31';   // keep in step with tools/release.mjs and the security page
const npm = (args) => { try { return execFileSync('npm', args, { encoding: 'utf8', timeout: 120000, maxBuffer: 50e6 }); } catch (e) { return e.stdout ? String(e.stdout) : ''; } };
const major = (v) => parseInt(String(v).split('.')[0], 10);
let bad = 0, warn = 0; const say = (ok, msg) => { console.log(`${ok === true ? 'OK     ' : ok === 'warn' ? 'WARN   ' : 'PROBLEM'}  ${msg}`); if (ok === false) bad++; if (ok === 'warn') warn++; };

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const wanted = String(pkg.devDependencies?.electron ?? '');
const installed = existsSync('node_modules/electron/package.json') ? JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version : null;
console.log(`Adim Starting Point ${pkg.version}: security routine\n`);

// 1. Electron
let versions = []; try { versions = JSON.parse(npm(['view', 'electron', 'versions', '--json'])).filter((v) => /^\d+\.\d+\.\d+$/.test(v)); } catch { /* offline */ }
if (!versions.length) say('warn', 'Could not ask npm for the newest Electron versions (offline?). Check by hand: https://www.electronjs.org/docs/latest/tutorial/electron-timelines');
else {
  const majors = [...new Set(versions.map(major))].sort((a, b) => a - b), newest = majors.at(-1), supported = majors.slice(-3);
  const latestOf = (m) => versions.filter((v) => major(v) === m).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
  if (!installed) say('warn', 'Electron is not installed here (run npm install first).');
  else {
    say(supported.includes(major(installed)), `Electron ${installed} is ${supported.includes(major(installed)) ? 'one of the three supported major versions' : 'NOT supported any more (it gets no security fixes)'} (supported now: ${supported.join(', ')}).`);
    say(installed === latestOf(major(installed)) ? true : 'warn', `The newest ${major(installed)}.x release is ${latestOf(major(installed))}; you have ${installed}.${installed === latestOf(major(installed)) ? '' : ' Update to the newest patch release.'}`);
  }
  if (wanted && !/^\d+\.\d+\.\d+$/.test(wanted)) say('warn', `package.json asks for "${wanted}". Pin an exact version (for example "${latestOf(supported.at(-1))}") so that every build uses the Electron you tested.`);
  console.log(`          (newest Electron: ${latestOf(newest)})`);
  if (installed) say(installed === latestOf(newest) ? true : 'warn', installed === latestOf(newest) ? `Electron ${installed} is the newest release.` : `Electron ${latestOf(newest)} is the newest release; you have ${installed}. Update: sed the version in package.json, then npm install, test, and release.`);
}

// 1b. electron-builder (the tool that makes the installers)
{
  const want = String(pkg.devDependencies?.['electron-builder'] ?? '');
  const have = existsSync('node_modules/electron-builder/package.json') ? JSON.parse(readFileSync('node_modules/electron-builder/package.json', 'utf8')).version : null;
  const newest = String(npm(['view', 'electron-builder', 'version'])).trim();
  if (!newest) say('warn', 'Could not ask npm for the newest electron-builder (offline?).');
  else if (!have) say('warn', 'electron-builder is not installed here (run npm install first).');
  else say(have === newest ? true : 'warn', have === newest ? `electron-builder ${have} is the newest release.` : `electron-builder ${newest} is the newest release; you have ${have}. Update it and run "npm run dist" once to check the installers still build.`);
  if (want && !/^\d+\.\d+\.\d+$/.test(want)) say('warn', `package.json asks for "${want}" for electron-builder. Pin an exact version so every build uses the one you tested.`);
}

// 2. npm audit
for (const [label, extra] of [['what the program ships (runtime)', ['--omit=dev']], ['what builds the installers (build tools)', []]]) {
  const out = npm(['audit', '--json', ...extra]); let j = null; try { j = JSON.parse(out); } catch { /* offline */ }
  if (!j?.metadata) { say('warn', `npm audit gave no answer for ${label}.`); continue; }
  const v = j.metadata.vulnerabilities; const hi = (v.high ?? 0) + (v.critical ?? 0), total = (v.low ?? 0) + (v.moderate ?? 0) + hi;
  say(hi === 0 ? (total ? 'warn' : true) : (label.startsWith('what the program ships') ? false : 'warn'), `npm audit, ${label}: ${total} known problem(s), ${hi} high or critical.${total ? ' Run "npm audit" to see them.' : ''}`);
}

// 3. support end date
const left = Math.round((Date.parse(SUPPORT_ENDS) - Date.now()) / 86400000);
say(left > 0, `Support end date ${SUPPORT_ENDS}: ${left > 0 ? left + ' days left' : 'PASSED'}.`);

console.log(bad ? '\nResult: PROBLEM. Fix the lines marked PROBLEM before you release.' : warn ? '\nResult: no blocking problem, but read the WARN lines.' : '\nResult: all good.');
console.log('Write the date and the result in the release log (RESUME.md or your notes). This record is part of the technical file.');
process.exit(bad ? 1 : 0);
