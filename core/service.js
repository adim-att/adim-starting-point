// The app's brain. The window talks to it through rpc(method, payload). No Electron here, so it can be tested alone.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { evaluate } from './verify.js';
import { openStore } from './store.js';
import { newData, apply, view, needsCarryOver, effectiveDef, DATA_VERSION } from './model.js';
import { migrate, MIGRATIONS } from './migrate.js';
import { checkForUpdate } from './update-check.js';
import { toCSV, toJSON, parseImport } from './exporters.js';

export const LICENSE_PUBLIC_KEYS = ['MCowBQYDK2VwAyEAo9gASMc+ZlcWl74CdaFMdl45XPr0FPRdmzdDN8pKjFI='];
export const LICENSE_URL = 'https://license.adim.cc';
const DAY = 86400;
const MUTATING_OK = new Set(['active', 'grace']);

export function createService({ dir, def, publicKeys = LICENSE_PUBLIC_KEYS, licenseUrl = LICENSE_URL, fetchFn = globalThis.fetch, now = () => Date.now(), appVersion = '0.1.0', migrations = MIGRATIONS, config = null, dataVersion = DATA_VERSION }) {
  const cfg = config ?? JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = openStore(dir);
  const licFile = join(dir, 'license.json'), logFile = join(dir, 'network-log.json');
  let data = null;

  const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
  const writeJson = (f, o) => { writeFileSync(f + '.tmp', JSON.stringify(o), { mode: 0o600 }); renameSync(f + '.tmp', f); };
  let lic = readJson(licFile, null);
  if (!lic) { lic = { token: null, deviceId: randomBytes(16).toString('hex'), label: null, lastSeen: 0 }; writeJson(licFile, lic); }
  const sec = () => Math.floor(now() / 1000);
  const saveLic = () => writeJson(licFile, lic);
  const logNet = (what, ok, detail = '') => {
    const l = readJson(logFile, []); l.unshift({ ts: now(), what, ok, detail: String(detail).slice(0, 120) });
    writeJson(logFile, l.slice(0, 60));
  };
  const licState = () => {
    const e = evaluate(publicKeys, lic.token, sec(), lic.lastSeen);
    if (sec() > lic.lastSeen) { lic.lastSeen = sec(); saveLic(); }
    return e;
  };

  async function call(path, body) {
    const url = licenseUrl + path;
    try {
      const r = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
      const j = await r.json().catch(() => ({}));
      logNet(path, r.ok, r.ok ? 'ok' : j.error ?? r.status);
      return { status: r.status, body: j };
    } catch (e) {
      logNet(path, false, 'no connection');
      return { status: 0, body: { error: 'offline' } };
    }
  }
  const takeToken = (j) => { lic.token = j.token; if (typeof j.seller === 'string' && j.seller.trim()) lic.seller = j.seller.trim().slice(0, 300); saveLic(); };
  /** The key as the customer got it (ASP-XXXXX-XXXXX-XXXXX-XXXXX), or null if it is not a key. */
  const fmtKey = (input) => {
    let k = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (k.startsWith('ASP')) k = k.slice(3);
    k = k.replace(/O/g, '0').replace(/[IL]/g, '1');
    return /^[0-9A-HJKMNP-TV-Z]{20}$/.test(k) ? 'ASP-' + k.match(/.{5}/g).join('-') : null;
  };

  function ensureData(passphrase) {
    if (data) return;
    if (!store.exists()) { data = newData(def, now()); data.appVersion = appVersion; store.save(data); return; }
    const loaded = store.load(passphrase);
    const v = Number.isInteger(loaded.dataVersion) ? loaded.dataVersion : 1;
    if (v > dataVersion) throw new Error('data_newer_than_app'); // never touch data written by a newer version
    let d = loaded, changed = false;
    if (v < dataVersion) {
      store.snapshot(`before-migrate-v${v}-to-v${dataVersion}`); // a full copy first, always
      try { d = migrate(loaded, dataVersion, migrations, def); changed = true; } catch (e) { throw new Error('migration_failed'); } // the file on disk is left exactly as it was
    }
    if (d.appVersion !== appVersion) {
      store.snapshot(`before-update-to-${appVersion}`); // a copy of your data from before the new program version first ran
      d.appVersion = appVersion; changed = true;
    }
    data = d; if (changed) store.save(data);
  }
  const needData = () => { if (!data) throw new Error('locked'); };
  const fullView = () => {
    needData();
    const v = view(def, data, now());
    return { ...v, license: licState(), needsCarryOver: needsCarryOver(data, now()), carryItems: data.todos.filter((t) => t.marker === 'today' && t.state !== 'done').length, appVersion };
  };
  const persist = (next) => {
    store.snapshot(); // one automatic snapshot per day
    data = next; store.save(data);
  };
  const mustWrite = () => { if (!MUTATING_OK.has(licState().state)) throw new Error('read_only'); };

  const methods = {
    'app.config': () => cfg,
    async 'update.check'() {
      const st = readJson(join(dir, 'update.json'), { seq: 0 });
      const r = await checkForUpdate({ updatesUrl: cfg.updatesUrl, siteUrl: cfg.siteUrl, keys: cfg.releaseKeys, current: appVersion, fetchFn, lastSeq: st.seq });
      logNet('update check', r.status === 'ok', r.status);
      if (r.status === 'ok') writeJson(join(dir, 'update.json'), { seq: r.seq, ts: now(), latest: r.latest });
      return r;
    },
    boot() {
      if (store.exists() && store.needsPassphrase() && !data) return { locked: true, license: licState() };
      ensureData(); return { locked: false, view: fullView() };
    },
    unlock({ passphrase }) { ensureData(passphrase); return { locked: false, view: fullView(), viaRecovery: store.loadedVia() === 'recovery' }; },
    /** Lock the app now: forget the data and the passphrase in memory. Only possible when a passphrase protects the data file. */
    lock() {
      if (!store.hasPassphrase()) throw new Error('no_passphrase');
      data = null; store.lock(); return { locked: true };
    },
    view: () => fullView(),
    dispatch({ action }) {
      needData(); mustWrite();
      persist(apply(def, data, action, now()));
      return fullView();
    },
    // ----- license
    async 'license.activate'({ key, label }) {
      const r = await call('/v1/activate', { key: String(key ?? '').trim(), deviceId: lic.deviceId, label: label || null });
      if (r.status === 200) { takeToken(r.body); lic.label = label || null; lic.key = fmtKey(key); saveLic(); return { ok: true, view: fullView() }; } // the key stays on this computer so you can look it up or use it to withdraw
      return { ok: false, error: r.body.error ?? 'failed' };
    },
    /** Free trial: asks the server to email a trial key. The key is typed in below, like a purchased one. */
    async 'license.trial'({ email, eu }) {
      const r = await call('/v1/trial', { email: String(email ?? '').trim(), deviceId: lic.deviceId, eu: eu === true });
      if (r.status === 200) return { ok: true };
      const e = r.body.error;
      return { ok: false, error: e === 'bad_request' ? 'bad_email' : e === 'confirm_required' ? 'trial_confirm' : e ?? 'failed' };
    },
    async 'license.refresh'() {
      if (!lic.token) return { ok: false, error: 'no_license' };
      const r = await call('/v1/refresh', { token: lic.token });
      if (r.status === 200) { takeToken(r.body); return { ok: true, view: fullView() }; }
      if (r.status === 403) { lic.token = null; lic.key = null; saveLic(); } // this computer was moved to another one
      return { ok: false, error: r.body.error ?? 'failed' };
    },
    /** Called on start and every few hours: only talks to the server when the token is getting old. */
    async 'license.check'() {
      const s = licState(), soon = !s.expires || s.expires - sec() < 20 * DAY;
      if (lic.token && (soon || s.state !== 'active')) return methods['license.refresh']();
      return { ok: true, view: fullView() };
    },
    async 'license.deactivate'() {
      if (!lic.token) return { ok: false, error: 'no_license' };
      const r = await call('/v1/deactivate', { token: lic.token });
      if (r.status === 200 || r.status === 401 || r.status === 403) { lic.token = null; lic.key = null; saveLic(); return { ok: true, view: fullView() }; }
      return { ok: false, error: r.body.error ?? 'failed' };
    },
    'license.move.request': async ({ email }) => ({ ok: (await call('/v1/move/request', { email })).status === 200 }),
    async 'license.move.confirm'({ email, code, label }) {
      const r = await call('/v1/move/confirm', { email, code, deviceId: lic.deviceId, label: label || null });
      if (r.status === 200) { takeToken(r.body); return { ok: true, view: fullView() }; }
      return { ok: false, error: r.body.error ?? 'failed' };
    },
    /** The stored license key, only if this computer is activated. It never goes into backups or exports. */
    'license.key': () => (lic.token && lic.key ? { ok: true, key: lic.key } : { ok: false }),
    async 'license.withdraw'({ name, email, key, statement }) {
      const r = await call('/v1/withdraw', { name: String(name ?? '').slice(0, 120), email, key: key || lic.key || '', statement: statement || 'I withdraw from the contract.', confirm: true });
      if (r.status === 200) { const rf = await methods['license.refresh'](); return { ok: true, receivedAt: r.body.receivedAt, withinPeriod: r.body.withinPeriod, view: rf.view }; }
      return { ok: false, error: r.body.error ?? 'failed' };
    },
    'license.info': () => ({ ...licState(), deviceId: lic.deviceId.slice(0, 8), licenseUrl, hasKey: !!(lic.token && lic.key), seller: lic.token && lic.seller ? lic.seller : null, networkLog: readJson(logFile, []) }),
    // ----- files (allowed even when the license has lapsed: your data is always yours)
    'export.json': () => { needData(); return toJSON(data); },
    'export.csv': () => { needData(); return toCSV(effectiveDef(def, data), fullView()); },
    'backup.create'() {
      needData();
      const day = new Date(now()).toISOString().slice(0, 10);
      return { filename: `adim-starting-point-backup-${day}.json`, mime: 'application/json', content: store.rawText() };
    },
    'backup.restore'({ text, passphrase }) {
      needData(); mustWrite();
      let obj;
      try { obj = store.decode(text, passphrase); } catch (e) { if (e.message === 'passphrase_required' || e.message === 'wrong_passphrase') throw e; throw new Error('bad_file'); }
      const next = parseImport(obj, def);
      store.snapshot('before-restore'); data = next; store.save(data); return fullView();
    },
    'snapshots.list': () => store.listSnapshots(),
    'snapshots.restore'({ name }) {
      needData(); mustWrite();
      const next = parseImport(store.decode(store.readSnapshot(name)), def); // snapshots of an encrypted file need the passphrase; see note in README
      store.snapshot('before-restore'); data = next; store.save(data); return fullView();
    },
    // Protecting or unprotecting your own data file is always allowed, even when the subscription has lapsed.
    'passphrase.set'({ passphrase, confirm }) {
      needData();
      if (!passphrase || String(passphrase).length < 8) throw new Error('passphrase_short');
      if (confirm !== undefined && String(confirm) !== String(passphrase)) throw new Error('passphrase_mismatch');
      store.setPassphrase(String(passphrase), data); return { ok: true, hasRecovery: store.hasRecovery() };
    },
    'passphrase.remove'() { needData(); store.setPassphrase(null, data); return { ok: true }; },
    'passphrase.state': () => ({ enabled: store.hasPassphrase(), hasRecovery: store.hasRecovery() }),
    /** Make a new recovery key. It is returned once and never stored in readable form. */
    'recovery.create'() { needData(); if (!store.hasPassphrase()) throw new Error('no_passphrase'); return { key: store.createRecovery(data) }; },
    'recovery.remove'() { needData(); store.removeRecovery(data); return { ok: true }; },
  };

  return {
    async rpc(method, payload = {}) {
      const fn = methods[method];
      if (!fn) throw new Error('unknown_method');
      return fn(payload);
    },
    _state: () => data,
  };
}
