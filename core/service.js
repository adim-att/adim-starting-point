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
import { sealSync, openSync, readSyncState, syncFileName, SYNC_NAME_RE, SYNC_MIN, MAX_BYTES, calFileName, isCalName } from './syncfile.js';
import { calOf, mergeCalendar } from './calendar.js';
import { toICS, localZone, wallOf } from './ical.js';
import { calendarRpc } from './calendar-rpc.js';
import { aiRpc } from './ai-rpc.js';
import { createGroupStore } from './group-store.js';
import { groupRpc } from './group-rpc.js';
import { insight } from './insight.js';
import { parseMoneyImport, moneyImportPlan, trExport } from './money.js';
import { taxMoneyView, taxValues, taxBulkPlan, taxCsvInspect, taxParseFile, taxParsePaste } from './taxlt.js';
import { parseVcf } from './vcard.js';
import { cleanUrl, hostOf, fetchFeed, cleanSettings as cleanFeeds, mergeItems, plain, FEED_LIMITS } from './feeds.js';

export const LICENSE_PUBLIC_KEYS = ['MCowBQYDK2VwAyEAo9gASMc+ZlcWl74CdaFMdl45XPr0FPRdmzdDN8pKjFI='];
export const LICENSE_URL = 'https://license.adim.cc';
const DAY = 86400;
const MUTATING_OK = new Set(['active', 'grace']);

export function createService({ dir, def, publicKeys = LICENSE_PUBLIC_KEYS, licenseUrl = LICENSE_URL, fetchFn = globalThis.fetch, aiFetch = fetchFn, now = () => Date.now(), appVersion = '0.1.0', migrations = MIGRATIONS, config = null, dataVersion = DATA_VERSION }) {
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
  // Calendar settings that belong to THIS computer (never part of your data or of any sync file): the optional live .ics file, and the two-way calendar sync.
  const clFile = join(dir, 'calendar-local.json'), clRaw = readJson(clFile, {});
  let cl = { publish: { folder: null, titles: true, ...(clRaw.publish ?? {}) }, sync: { on: false, lastRev: 0, ...(clRaw.sync ?? {}) } };
  const saveCl = () => writeJson(clFile, cl);
  // Reading from the internet (off by default). The settings and what came back live in their own files, never in your data, your backups, your exports or the phone file.
  const feFile = join(dir, 'feeds.json'), fcFile = join(dir, 'feeds-cache.json');
  let fe = cleanFeeds(readJson(feFile, {}));
  const saveFe = () => writeJson(feFile, fe);
  const readCache = () => { const c = readJson(fcFile, {}); return { items: Array.isArray(c.items) ? c.items : [], fetched: c.fetched && typeof c.fetched === 'object' ? c.fetched : {}, hidden: Array.isArray(c.hidden) ? c.hidden.slice(0, 500) : [] }; };
  const saveCache = (c) => writeJson(fcFile, c);
  // What goes into the phone file. The people list stays on this computer unless you chose to send it (People screen). The file says so, so that bringing the data back keeps the list here.
  // Money follows the same rule (0.13.0): it goes into the phone file only when you turned that on in the Money screen.
  const forSync = (d) => { let o = d; if (!d.settings?.syncPeople) o = { ...o, people: [], profile: { offers: [], needs: [] }, peopleOmitted: true }; if (!d.settings?.syncMoney) o = { ...o, money: null, moneyOmitted: true }; return o; };
  /** Data that came back from the phone: if the phone did not have the people list, the one here stays. A person who is no longer in the list loses the link from a to-do. */
  const fromSync = (next, mine) => {
    if (next.peopleOmitted) { next.people = Array.isArray(mine?.people) ? mine.people : []; next.profile = mine?.profile ?? { offers: [], needs: [] }; }
    delete next.peopleOmitted;
    if (next.moneyOmitted) next.money = mine?.money ?? null;     // the phone did not have Money: the one on this computer stays
    delete next.moneyOmitted;
    const ids = new Set((next.people ?? []).map((p) => p.id));
    for (const t of next.todos) if (t.personId && !ids.has(t.personId)) t.personId = null;
    return next;
  };
  let syncPassMem = null;      // the sync passphrase, kept in memory only after you typed it, so you type it once per start. Forgotten when the app locks or closes.
  const zone = () => localZone(), wallNow = () => wallOf(now(), zone());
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
    const ais = aiH.methods['ai.state']();
    // needsCarryOver: not while the data is out on the phone, or read-only: the answer could not be saved and the question would come back every time
    return { ...v, ai: { localReady: ais.local.ready, suggestions: ais.suggestions, connectorOn: ais.connector.on, rev: ais.rev, dataRev: ais.dataRev }, sync: { configured: !!sy.folder, errand: !!sy.errand, calendar: !!cl.sync.on }, license: licState(), needsCarryOver: !sy.errand && MUTATING_OK.has(licState().state) && needsCarryOver(data, now()), carryItems: data.todos.filter((t) => t.marker === 'today' && t.state !== 'done' && t.state !== 'failed').length, appVersion };
  };
  const persist = (next) => {
    store.snapshot(); // one automatic snapshot per day
    data = next; store.save(data); publishIfChanged();
  };
  const mustWrite = () => { if (!MUTATING_OK.has(licState().state)) throw new Error('read_only'); if (sy.errand) throw new Error('errand_on'); };
  const licOk = () => { if (!MUTATING_OK.has(licState().state)) throw new Error('read_only'); };
  // The AI features: settings in ai.json (nothing but switches and the address of a local AI, never data). Everything the AI side holds in memory is dropped on lock.
  // Group Mode: this computer's member keys live in groups.json, outside data.json (so not in backups, exports, the phone file or what the AI helper reads).
  const gs = createGroupStore({ dir, store });
  gs.forbidden = () => [sy.folder, cl.publish.folder];     // a group never lives in the Phone and sync folder (so never in the optional ASP cloud account), nor in the calendar publish folder
  const aiFile = join(dir, 'ai.json');
  const aiH = aiRpc({ def, get: () => { needData(); return data; }, now, fetchFn: aiFetch, load: () => readJson(aiFile, {}), save: (c) => writeJson(aiFile, c),
    accept: (action, o = {}) => { needData(); mustWrite(); if (o.snapshot) store.snapshot('before-ai-delete'); persist(apply(def, data, action, now())); return fullView(); }, logNet, canUse: licOk });
  /** The sync passphrase: the one just typed, or the one remembered in memory this session. */
  const passOf = (p, strict = false) => { const x = p != null && p !== '' ? p : syncPassMem; if (x == null || x === '') throw new Error('sync_need_passphrase'); return syncPass(x, strict); };

  // ----- the optional live calendar file for the desktop (read by GNOME Calendar, Thunderbird, KDE and others). NOT encrypted: that is said plainly in the app.
  let pubSig = '';
  function publishIfChanged(force = false) {
    if (!cl.publish.folder || !data || !MUTATING_OK.has(licState().state)) return false;
    const c = calOf(data), sg = c.events.map((e) => e.id + ':' + e.updated).join(',') + '|' + cl.publish.titles;
    if (!force && sg === pubSig) return false;
    try {
      const f = join(cl.publish.folder, 'adim-starting-point-calendar.ics');
      writeFileSync(f + '.tmp', toICS(c.events, { zone: zone(), titles: cl.publish.titles, alarms: false, now: now() }), { mode: 0o600 }); renameSync(f + '.tmp', f); pubSig = sg; return true;
    } catch { return false; }
  }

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
    if (!sy.folder) return { status: 'off', errand: false, lastRev: sy.lastRev, passKnown: !!syncPassMem };
    const r = scanFolder(), base = { folder: sy.folder, errand: !!sy.errand, lastRev: sy.lastRev, passKnown: !!syncPassMem };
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
  /** The valid calendar files in the folder, [{name, file, state}], or null if the folder cannot be read. */
  function calFolder() {
    let names; try { names = readdirSync(sy.folder); } catch { return null; }
    const out = [];
    for (const n of names) {
      if (!isCalName(n)) continue;
      try { const f = join(sy.folder, n), st = statSync(f); if (!st.isFile() || st.size > MAX_BYTES) continue; const file = JSON.parse(readFileSync(f, 'utf8')); out.push({ name: n, file, state: readSyncState(file, 'calendar') }); } catch { /* not a calendar file: ignore */ }
    }
    return out;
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
      ensureData(); publishIfChanged(); return { locked: false, view: fullView() };
    },
    unlock({ passphrase }) { ensureData(passphrase); return { locked: false, view: fullView(), viaRecovery: store.loadedVia() === 'recovery' }; },
    /** Lock the app now: forget the data and the passphrase in memory. Only possible when a passphrase protects the data file. */
    lock() {
      if (!store.hasPassphrase()) throw new Error('no_passphrase');
      data = null; syncPassMem = null; pubSig = ''; aiH.forget(); gs.forget(); store.lock(); return { locked: true };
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
      const r = scanFolder(), pass = passOf(passphrase, !r.file); if (r.error) throw new Error('folder_missing');
      if (r.state?.mode === 'home' && r.state.writer === 'phone' && r.state.rev > sy.lastRev) throw new Error('sync_apply_first'); // the phone left changes that are not here yet
      if (r.state?.mode === 'errand' && r.state.rev > sy.lastRev) throw new Error('errand_elsewhere');
      if (r.file) await openSync(r.file, pass);                                                 // a typo must not lock you out of the file you already have: it has to match the passphrase of the file in the folder
      else if (confirm === undefined || String(confirm) !== pass) throw new Error('passphrase_mismatch');
      const rev = Math.max(sy.lastRev, r.state?.rev ?? 0) + 1;
      store.snapshot('before-errand');
      writeSync(await sealSync(forSync(data), pass, { mode: 'errand', rev, writer: 'desktop', holder: String(holder || 'Phone').slice(0, 40) }, now()));
      syncPassMem = pass; sy.errand = true; sy.lastRev = rev; saveSy(); tidy();
      return { ...syncStatus(), view: fullView() };
    },
    /** Bring the data back. If the phone checked in, its changes replace the data here (after a snapshot). If not, nothing happens unless force:true, which keeps this computer's data and drops the phone's edits. */
    async 'sync.bringBack'({ passphrase, force }) {
      needData(); if (!MUTATING_OK.has(licState().state)) throw new Error('read_only'); if (!sy.folder) throw new Error('sync_no_folder');
      const pass = passOf(passphrase), r = scanFolder(); if (r.error) throw new Error('folder_missing');
      const st = r.state;
      if (st && st.mode === 'home' && st.writer === 'phone' && st.rev > sy.lastRev) {
        const { data: remote } = await openSync(r.file, pass); syncPassMem = pass;
        const next = fromSync(parseImport(remote, def), data);
        if (next.dataVersion > dataVersion) throw new Error('data_newer_than_app');
        store.snapshot('before-sync-apply'); next.appVersion = appVersion; data = next; store.save(data);
        sy.lastRev = st.rev; sy.errand = false; saveSy(); tidy();
        return { applied: true, ...syncStatus(), view: fullView() };
      }
      if (!force) return { applied: false, waiting: true, ...syncStatus() };
      if (r.file) await openSync(r.file, pass);
      syncPassMem = pass;
      const rev = Math.max(sy.lastRev, st?.rev ?? 0) + 1;
      writeSync(await sealSync(forSync(data), pass, { mode: 'home', rev, writer: 'desktop' }, now()));
      sy.errand = false; sy.lastRev = rev; saveSy(); tidy();
      return { applied: false, forced: true, ...syncStatus(), view: fullView() };
    },
    /** Removes older copies of the sync file (also the "(1)" ones sync tools make). The newest always stays. */
    'sync.tidy'() { needData(); if (!sy.folder) throw new Error('sync_no_folder'); const removed = tidy(); return { removed, ...syncStatus() }; },
    'sync.disconnect'({ deleteFile }) {
      if (sy.errand) throw new Error('errand_on');
      if (deleteFile && sy.folder) { try { for (const n of readdirSync(sy.folder)) if (SYNC_NAME_RE.test(n) && !isCalName(n)) unlinkSync(join(sy.folder, n)); } catch { /* ignore */ } }
      syncPassMem = null; sy = { folder: null, lastRev: 0, errand: false }; saveSy(); return syncStatus();
    },

    // ----- insight: only reads your own data and computes. Nothing here goes over the network.
    // ----- money: the numbers for the Money screen, worked out from your own data. Nothing here goes over the network.
    'money.view'(p) { needData(); const m = data.money; if (!m) return null; const d = new Date(now()), t = /^\d{4}-\d{2}-\d{2}$/.test(p?.today ?? '') ? p.today : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return taxMoneyView(m, t, p?.tq); },
    /** The values of the Tax planner (yours and the rule pack's), for the values screen. */
    'money.taxValues'() { needData(); const d = new Date(now()), t = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return taxValues(data.money?.tax ?? null, t); },
    /** Reading a statement file or a pasted list for the Tax planner, and what adding it would do. Nothing changes until you confirm. */
    'money.taxCsvInspect'({ text }) { needData(); return taxCsvInspect(text); },
    'money.taxParse'({ kind, text, map, order }) { needData(); return kind === 'paste' ? taxParsePaste(text, order) : taxParseFile(text, map); },
    'money.taxBulkCheck'({ op, today }) { needData(); const d = new Date(now()), t = /^\d{4}-\d{2}-\d{2}$/.test(today ?? '') ? today : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return taxBulkPlan(data.money, op, t); },
    /** What an import file would add to Money, without changing anything (the window asks you before it imports). */
    'money.importCheck'({ text, opts }) { needData(); const imp = parseMoneyImport(text, data.money?.currency ?? 'EUR', opts); const r = moneyImportPlan(data.money ?? null, imp); return { counts: r.counts, skipped: imp.skipped, started: !data.money }; },
    /** The tracker lines of a period as text for a file (CSV or JSON). */
    'money.exportTracker'({ q, format }) { needData(); if (!data.money) throw new Error('money_off'); const csv = format !== 'json', today = new Date(now()).toISOString().slice(0, 10); return { filename: `adim-starting-point-tracker-${today}.${csv ? 'csv' : 'json'}`, mime: csv ? 'text/csv' : 'application/json', content: trExport(data.money, q, csv ? 'csv' : 'json') }; },
    'insight.get'() { needData(); const n = now(); return insight(view(def, data, n), n); },
    /** Adds people from a contacts file (.vcf) you chose: name, first email, first phone number. Nothing else is kept. */
    'people.importVcard'({ text, circle }) {
      needData(); mustWrite();
      const found = parseVcf(text);
      if (!found.length) throw new Error('vcard_empty');
      const before = data.people?.length ?? 0;
      persist(apply(def, data, { type: 'addPeople', people: found.map((p) => ({ ...p, circle: ['family', 'near', 'online'].includes(circle) ? circle : 'near' })) }, now()));
      return { found: found.length, added: data.people.length - before, view: fullView() };
    },
    // ----- reading from the internet (off by default; only what you add; only when you press Refresh; see feeds.js)
    'feeds.state'() {
      const c = readCache(), hide = new Set(c.hidden), name = Object.fromEntries(fe.sources.map((x) => [x.id, x.name]));
      return { on: fe.on, sources: fe.sources.map((x) => ({ ...x, host: hostOf(x.url), fetched: c.fetched[x.id] ?? null })), minGapSec: FEED_LIMITS.minGapSec, maxSources: FEED_LIMITS.sources,
        items: c.items.filter((i) => !hide.has(i.id) && name[i.src]).map((i) => ({ id: i.id, src: i.src, srcName: name[i.src], title: i.title, link: i.link, linkHost: hostOf(i.link), ts: i.ts, summary: i.summary })) };
    },
    'feeds.set'({ on }) { fe.on = on === true; saveFe(); return methods['feeds.state'](); },
    'feeds.add'({ url, name }) {
      if (fe.sources.length >= FEED_LIMITS.sources) throw new Error('feed_too_many');
      const u = cleanUrl(url); if (fe.sources.some((x) => x.url === u)) throw new Error('feed_exists');
      fe.sources.push({ id: randomBytes(5).toString('hex'), url: u, name: plain(name, FEED_LIMITS.name) || hostOf(u) }); saveFe(); return methods['feeds.state']();
    },
    'feeds.remove'({ id }) {
      fe.sources = fe.sources.filter((x) => x.id !== id); saveFe();
      const c = readCache(); c.items = c.items.filter((i) => i.src !== id); delete c.fetched[id]; saveCache(c); return methods['feeds.state']();
    },
    'feeds.hide'({ id }) { const c = readCache(); c.hidden = [String(id).slice(0, 20), ...c.hidden.filter((x) => x !== id)].slice(0, 500); saveCache(c); return methods['feeds.state'](); },
    'feeds.clear'() { saveCache({ items: [], fetched: {}, hidden: [] }); return methods['feeds.state'](); },
    /** Fetches the sources (or one of them). One request each, one after the other. A source that was read less than minGapSec ago is skipped. */
    async 'feeds.refresh'({ id } = {}) {
      needData(); licOk(); if (!fe.on) throw new Error('feeds_off');
      const c = readCache(), results = [];
      for (const src of fe.sources.filter((x) => !id || x.id === id)) {
        const last = c.fetched[src.id] ?? 0;
        if (now() - last < FEED_LIMITS.minGapSec * 1000) { results.push({ id: src.id, ok: true, skipped: true, added: 0 }); continue; }
        try {
          const r = await fetchFeed(src.url, { fetchFn, version: appVersion, now: now() });
          const had = new Set(c.items.map((i) => i.id)); c.items = mergeItems(c.items, src, r.items, now()); c.fetched[src.id] = now();
          const added = c.items.filter((i) => i.src === src.id && !had.has(i.id)).length;
          logNet('feed ' + hostOf(src.url).slice(0, 60), true, `${r.items.length} items`); results.push({ id: src.id, ok: true, added });
        } catch (e) {
          logNet('feed ' + hostOf(src.url).slice(0, 60), false, e.message); results.push({ id: src.id, ok: false, error: e.message });
        }
      }
      saveCache(c); return { results, ...methods['feeds.state']() };
    },

    ...aiH.methods,
    ...groupRpc({ gs, ready: needData, canWrite: () => { needData(); mustWrite(); }, now }),
    // ----- the calendar (shared with the phone page): range, due, import, export.ics, share.build, delete.all. Nothing here goes over the network.
    ...calendarRpc({ def, get: () => { needData(); return data; }, put: (n) => persist(n), canEdit: () => { needData(); mustWrite(); }, canShare: () => { needData(); licOk(); }, remind: () => MUTATING_OK.has(licState().state), view: () => fullView(), now }),
    // ----- a live .ics file in a folder of your choice, for the calendar program of your desktop. Not encrypted, and the app says so.
    'calendar.publish.state': () => ({ folder: cl.publish.folder, titles: cl.publish.titles, file: cl.publish.folder ? join(cl.publish.folder, 'adim-starting-point-calendar.ics') : null }),
    'calendar.publish.set'({ folder, titles }) {
      needData(); mustWrite();
      const f = String(folder ?? cl.publish.folder ?? '');
      if (!isAbsolute(f) || !existsSync(f) || !statSync(f).isDirectory()) throw new Error('folder_missing');
      try { const t = join(f, '.asp-write-test'); writeFileSync(t, 'x'); unlinkSync(t); } catch { throw new Error('folder_not_writable'); }
      cl.publish = { folder: resolve(f), titles: titles !== false }; saveCl(); publishIfChanged(true); return methods['calendar.publish.state']();
    },
    'calendar.publish.stop'({ deleteFile }) {
      if (deleteFile && cl.publish.folder) { try { unlinkSync(join(cl.publish.folder, 'adim-starting-point-calendar.ics')); } catch { /* already gone */ } }
      cl.publish = { folder: null, titles: true }; saveCl(); pubSig = ''; return methods['calendar.publish.state']();
    },
    // ----- two-way calendar sync with your phone, through the same folder as Phone and sync. Your computer stays editable the whole time: the copies are merged, the newest edit of each event wins.
    'calendar.sync.state'() {
      const files = cl.sync.on && sy.folder ? calFolder() : null;
      return { on: !!cl.sync.on, folder: sy.folder, errand: !!sy.errand, passKnown: !!syncPassMem, files: files?.length ?? 0, lastRev: cl.sync.lastRev, last: cl.sync.last ?? null };
    },
    async 'calendar.sync.enable'({ passphrase, confirm }) {
      needData(); licOk(); if (!sy.folder) throw new Error('sync_no_folder');
      const files = calFolder(), main = scanFolder(), pass = passOf(passphrase, !files.length && !main.file);
      if (!files.length && !main.file && String(confirm ?? '') !== pass) throw new Error('passphrase_mismatch');
      if (!files.length && main.file) await openSync(main.file, pass);                 // one passphrase for everything: it has to fit the file that is already there
      cl.sync.on = true; saveCl(); syncPassMem = pass;
      return methods['calendar.sync.run']({ passphrase: pass });
    },
    'calendar.sync.disable'({ deleteFiles }) {
      if (deleteFiles && sy.folder) { try { for (const n of readdirSync(sy.folder)) if (isCalName(n)) unlinkSync(join(sy.folder, n)); } catch { /* ignore */ } }
      cl.sync = { on: false, lastRev: 0 }; saveCl(); return methods['calendar.sync.state']();
    },
    /** Reads the calendar files in the folder, merges them into the calendar here, and writes one new merged file if anything here is not in them yet. */
    async 'calendar.sync.run'({ passphrase } = {}) {
      needData(); licOk(); if (sy.errand) throw new Error('errand_on'); if (!sy.folder) throw new Error('sync_no_folder'); if (!cl.sync.on) return { ok: true, off: true };
      const pass = passOf(passphrase), files = calFolder(); if (files === null) throw new Error('folder_missing');
      let remote = { events: [], deleted: [] }, maxRev = cl.sync.lastRev;
      for (const f of files) {
        const { data: d } = await openSync(f.file, pass, 'calendar');                                // a wrong passphrase stops here, before anything is changed
        remote = mergeCalendar(remote, d.calendar ?? {}, now()); maxRev = Math.max(maxRev, f.state.rev);
      }
      syncPassMem = pass;
      const before = calOf(data), merged = mergeCalendar(before, remote, now());
      if (merged.changed) { store.snapshot('before-calendar-merge'); persist(apply(def, data, { type: 'mergeCalendar', remote }, now())); }
      const now_ = calOf(data), sig = (c) => c.events.map((e) => e.id + ':' + e.updated).sort().join(',') + '|' + c.deleted.map((t) => t.id + ':' + t.ts).sort().join(',');
      const needPush = !files.length || files.length > 1 || sig(now_) !== sig(mergeCalendar({ events: [], deleted: [] }, remote, now()));
      let pushed = false;
      if (needPush) {
        const rev = maxRev + 1, f = join(sy.folder, calFileName(rev));
        const body = await sealSync({ calendar: { events: now_.events, deleted: now_.deleted } }, pass, { mode: 'home', rev, writer: 'desktop' }, now(), 'calendar');
        writeFileSync(f + '.tmp', JSON.stringify(body), { mode: 0o600 }); renameSync(f + '.tmp', f);
        for (const old of files) { try { unlinkSync(join(sy.folder, old.name)); } catch { /* ignore */ } }   // only the files that were read and merged above
        maxRev = rev; pushed = true;
      }
      cl.sync.lastRev = maxRev; cl.sync.last = { ts: now(), merged: merged.changed, pushed }; saveCl();
      return { ok: true, merged: merged.changed, pushed, view: merged.changed ? fullView() : null };
    },
    // Protecting or unprotecting your own data file is always allowed, even when the subscription has lapsed.
    'passphrase.set'({ passphrase, confirm }) {
      needData();
      if (!passphrase || String(passphrase).length < 8) throw new Error('passphrase_short');
      if (confirm !== undefined && String(confirm) !== String(passphrase)) throw new Error('passphrase_mismatch');
      if (gs.exists()) gs.load();            // read the group keys while the old data key is still here, then seal them again under the new one
      store.setPassphrase(String(passphrase), data); gs.save(); return { ok: true, hasRecovery: store.hasRecovery() };
    },
    'passphrase.remove'() { needData(); if (gs.exists()) gs.load(); store.setPassphrase(null, data); gs.save(); return { ok: true }; },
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
