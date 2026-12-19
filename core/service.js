// The app's brain. The window talks to it through rpc(method, payload). No Electron here, so it can be tested alone.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import { evaluate } from './verify.js';
import { openStore } from './store.js';
import { newData, apply, view, needsCarryOver, effectiveDef, DATA_VERSION } from './model.js';
import { migrate, MIGRATIONS } from './migrate.js';
import { checkForUpdate } from './update-check.js';
import { toCSV, toJSON, parseImport } from './exporters.js';
import { sealSync, openSync, readSyncState, syncFileName, SYNC_NAME_RE, SYNC_MIN, MAX_BYTES } from './syncfile.js';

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
  // Errand mode (sync through a folder): which folder, which version we last saw, and whether the data is out on the phone right now.
  const syFile = join(dir, 'sync.json');
  let sy = readJson(syFile, { folder: null, lastRev: 0, errand: false });
  const saveSy = () => writeJson(syFile, sy);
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
  /** What to give back when the server said no. A maintenance answer carries the server's own message and expected end time. */
  const fail = (r) => ({ ok: false, error: r.body.error ?? 'failed', ...(r.body.error === 'maintenance' ? { message: String(r.body.message ?? '').slice(0, 300), until: Number(r.body.until) || null } : {}) });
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
    return { ...v, sync: { configured: !!sy.folder, errand: !!sy.errand }, license: licState(), needsCarryOver: needsCarryOver(data, now()), carryItems: data.todos.filter((t) => t.marker === 'today' && t.state !== 'done').length, appVersion };
  };
  const persist = (next) => {
    store.snapshot(); // one automatic snapshot per day
    data = next; store.save(data);
  };
  const mustWrite = () => { if (!MUTATING_OK.has(licState().state)) throw new Error('read_only'); if (sy.errand) throw new Error('errand_on'); };

  // ----- sync folder helpers
  /** The newest sync file in the folder (judged by the plain state in it), or {none:true}, or {error}. */
  function scanFolder() {
    let names; try { names = readdirSync(sy.folder); } catch { return { error: 'folder_missing' }; }
    let best = null; const all = [];
    for (const n of names) {
      if (!SYNC_NAME_RE.test(n)) continue;
      try {
        const f = join(sy.folder, n), st = statSync(f); if (!st.isFile() || st.size > MAX_BYTES) continue;
        const file = JSON.parse(readFileSync(f, 'utf8')), state = readSyncState(file);
        all.push(n);
        if (!best || state.rev > best.state.rev || (state.rev === best.state.rev && st.mtimeMs > best.mtime)) best = { name: n, file, state, mtime: st.mtimeMs };
      } catch { /* not a sync file: ignore */ }
    }
    return best ? { ...best, all } : { none: true, all };
  }
  function syncStatus() {
    if (!sy.folder) return { status: 'off', errand: false, lastRev: sy.lastRev };
    const r = scanFolder(), base = { folder: sy.folder, errand: !!sy.errand, lastRev: sy.lastRev };
    if (r.error) return { ...base, status: 'folder_missing', remote: null };
    const st = r.state ?? null;
    const remote = st && { mode: st.mode, rev: st.rev, writer: st.writer, updated: st.updated, holder: st.holder };
    const phoneBack = !!st && st.mode === 'home' && st.writer === 'phone' && st.rev > sy.lastRev;
    const status = phoneBack ? 'apply' : sy.errand || (st && st.mode === 'errand' && st.rev > sy.lastRev) ? 'errand' : 'home';
    return { ...base, status, remote, file: r.name ?? null, copies: r.all?.length ?? 0 };
  }
  const writeSync = (obj) => { const f = join(sy.folder, syncFileName(obj.state.rev)); writeFileSync(f + '.tmp', JSON.stringify(obj), { mode: 0o600 }); renameSync(f + '.tmp', f); };
  /** Deletes older sync files in the folder. Only files whose name matches and that really are sync files; the newest one always stays. Returns how many were removed. */
  function tidy() {
    if (!sy.folder) return 0;
    const r = scanFolder(); if (r.error || !r.name) return 0;
    let n = 0;
    for (const name of r.all) if (name !== r.name) { try { unlinkSync(join(sy.folder, name)); n++; } catch { /* ignore */ } }
    return n;
  }
  const syncPass = (p, strict = false) => { const x = String(p ?? ''); if (x.length < (strict ? SYNC_MIN : 8)) throw new Error(strict ? 'sync_passphrase_short' : 'passphrase_short'); return x; };   // new sync files need 12+; older 8-character files can still be opened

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
      return fail(r);
    },
    /** Free trial: asks the server to email a trial key. The key is typed in below, like a purchased one. */
    async 'license.trial'({ email, eu }) {
      const r = await call('/v1/trial', { email: String(email ?? '').trim(), deviceId: lic.deviceId, eu: eu === true });
      if (r.status === 200) return { ok: true };
      const e = r.body.error;
      return { ...fail(r), error: e === 'bad_request' ? 'bad_email' : e === 'confirm_required' ? 'trial_confirm' : e ?? 'failed' };
    },
    async 'license.refresh'() {
      if (!lic.token) return { ok: false, error: 'no_license' };
      const r = await call('/v1/refresh', { token: lic.token });
      if (r.status === 200) { takeToken(r.body); return { ok: true, view: fullView() }; }
      if (r.status === 403) { lic.token = null; lic.key = null; saveLic(); } // this computer was moved to another one
      return fail(r);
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
      return fail(r);
    },
    'license.move.request': async ({ email }) => ({ ok: (await call('/v1/move/request', { email })).status === 200 }),
    async 'license.move.confirm'({ email, code, label }) {
      const r = await call('/v1/move/confirm', { email, code, deviceId: lic.deviceId, label: label || null });
      if (r.status === 200) { takeToken(r.body); return { ok: true, view: fullView() }; }
      return fail(r);
    },
    /** The stored license key, only if this computer is activated. It never goes into backups or exports. */
    'license.key': () => (lic.token && lic.key ? { ok: true, key: lic.key } : { ok: false }),
    async 'license.withdraw'({ name, email, key, statement }) {
      const r = await call('/v1/withdraw', { name: String(name ?? '').slice(0, 120), email, key: key || lic.key || '', statement: statement || 'I withdraw from the contract.', confirm: true });
      if (r.status === 200) { const rf = await methods['license.refresh'](); return { ok: true, receivedAt: r.body.receivedAt, withinPeriod: r.body.withinPeriod, view: rf.view }; }
      return fail(r);
    },
    'license.info': () => ({ ...licState(), deviceId: lic.deviceId.slice(0, 8), licenseUrl, hasKey: !!(lic.token && lic.key), seller: lic.token && lic.seller ? lic.seller : null, networkLog: readJson(logFile, []) }),
    // ----- cloud.adim.cc account for paying subscribers (the server makes it; Nextcloud emails the link to choose a password)
    async 'cloud.status'() {
      if (!lic.token) return { ok: false, error: 'no_license' };
      const r = await call('/v1/cloud/status', { token: lic.token });
      return r.status === 200 ? { ok: true, ...r.body } : fail(r);
    },
    async 'cloud.create'({ name }) {
      if (!lic.token) return { ok: false, error: 'no_license' };
      const r = await call('/v1/cloud/create', { token: lic.token, name: String(name ?? '').trim().toLowerCase().slice(0, 40) });
      return r.status === 200 ? { ok: true, user: r.body.user, already: !!r.body.already } : fail(r);
    },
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
    // ----- errand mode: take your data out through an encrypted file in a folder that is kept in sync, and bring it back
    'sync.state': () => syncStatus(),
    'sync.setFolder'({ folder }) {
      const f = String(folder ?? '');
      if (!isAbsolute(f) || !existsSync(f) || !statSync(f).isDirectory()) throw new Error('folder_missing');
      try { const t = join(f, '.asp-write-test'); writeFileSync(t, 'x'); unlinkSync(t); } catch { throw new Error('folder_not_writable'); }
      sy.folder = resolve(f); saveSy(); return syncStatus();
    },
    async 'sync.startErrand'({ passphrase, confirm, holder }) {
      needData(); mustWrite(); if (!sy.folder) throw new Error('sync_no_folder');
      const r = scanFolder(), pass = syncPass(passphrase, !r.file); if (r.error) throw new Error('folder_missing');
      if (r.state?.mode === 'home' && r.state.writer === 'phone' && r.state.rev > sy.lastRev) throw new Error('sync_apply_first'); // the phone left changes that are not here yet
      if (r.state?.mode === 'errand' && r.state.rev > sy.lastRev) throw new Error('errand_elsewhere');
      if (r.file) await openSync(r.file, pass);                                                 // a typo must not lock you out of the file you already have: it has to match the passphrase of the file in the folder
      else if (confirm === undefined || String(confirm) !== pass) throw new Error('passphrase_mismatch');
      const rev = Math.max(sy.lastRev, r.state?.rev ?? 0) + 1;
      store.snapshot('before-errand');
      writeSync(await sealSync(data, pass, { mode: 'errand', rev, writer: 'desktop', holder: String(holder || 'Phone').slice(0, 40) }, now()));
      sy.errand = true; sy.lastRev = rev; saveSy(); tidy();
      return { ...syncStatus(), view: fullView() };
    },
    /** Bring the data back. If the phone checked in, its changes replace the data here (after a snapshot). If not, nothing happens unless force:true, which keeps this computer's data and drops the phone's edits. */
    async 'sync.bringBack'({ passphrase, force }) {
      needData(); if (!MUTATING_OK.has(licState().state)) throw new Error('read_only'); if (!sy.folder) throw new Error('sync_no_folder');
      const pass = syncPass(passphrase), r = scanFolder(); if (r.error) throw new Error('folder_missing');
      const st = r.state;
      if (st && st.mode === 'home' && st.writer === 'phone' && st.rev > sy.lastRev) {
        const { data: remote } = await openSync(r.file, pass);
        const next = parseImport(remote, def);
        if (next.dataVersion > dataVersion) throw new Error('data_newer_than_app');
        store.snapshot('before-sync-apply'); next.appVersion = appVersion; data = next; store.save(data);
        sy.lastRev = st.rev; sy.errand = false; saveSy(); tidy();
        return { applied: true, ...syncStatus(), view: fullView() };
      }
      if (!force) return { applied: false, waiting: true, ...syncStatus() };
      if (r.file) await openSync(r.file, pass);
      const rev = Math.max(sy.lastRev, st?.rev ?? 0) + 1;
      writeSync(await sealSync(data, pass, { mode: 'home', rev, writer: 'desktop' }, now()));
      sy.errand = false; sy.lastRev = rev; saveSy(); tidy();
      return { applied: false, forced: true, ...syncStatus(), view: fullView() };
    },
    /** Removes older copies of the sync file (also the "(1)" ones sync tools make). The newest always stays. */
    'sync.tidy'() { needData(); if (!sy.folder) throw new Error('sync_no_folder'); const removed = tidy(); return { removed, ...syncStatus() }; },
    'sync.disconnect'({ deleteFile }) {
      if (sy.errand) throw new Error('errand_on');
      if (deleteFile && sy.folder) { try { for (const n of readdirSync(sy.folder)) if (SYNC_NAME_RE.test(n)) unlinkSync(join(sy.folder, n)); } catch { /* ignore */ } }
      sy = { folder: null, lastRev: 0, errand: false }; saveSy(); return syncStatus();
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
