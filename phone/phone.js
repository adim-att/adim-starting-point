// Phone page for Adim Starting Point (errand mode).
// It opens your encrypted sync file, then runs the same screens as the desktop app (ui/app.js and ui/style.css, copied here unchanged),
// with a small service in this file in place of the desktop one. Your data and the sync passphrase stay in this page's memory:
// nothing is stored in the browser except your look settings, the small notes that you put the install offer away, and whether you switched off the automatic check-in, (only if you tick "Remember on this phone") your cloud login, encrypted with your sync passphrase (savedlogin.js). Nothing is sent to me. If you connect a cloud, the encrypted file goes to that cloud and nowhere else.
import { openSync, sealSync, readSyncState, syncFileName, SYNC_NAME_RE, MAX_BYTES, isCalName, calFileName } from './syncfile.js?v=0.14.0';
import { view, apply, newData, needsCarryOver, DATA_VERSION } from './model.js?v=0.14.0';
import { migrate } from './migrate.js?v=0.14.0';
import { mergeCalendar } from './calendar.js?v=0.14.0';
import { calendarRpc } from './calendar-rpc.js?v=0.14.0';
import { nextcloud, dropboxStart, dropboxFinish, parseNcLoginQr } from './cloud.js?v=0.14.0';
import { savedLoginExists, saveLogin, loadLogin, forgetLogin } from './savedlogin.js?v=0.14.0';
import { insight } from './insight.js?v=0.14.0';
import { taxMoneyView } from './taxlt.js?v=0.14.0';
import { installEnterKey } from './enter-key.js?v=0.14.0';
installEnterKey();
import { T, TN, N, setLanguage, chosenLanguage, localeTag, LANGS } from './i18n.js?v=0.14.0';

const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k === 'value') e.value = v; else if (v === true) e.setAttribute(k, ''); else e.setAttribute(k, v); }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
};
const $app = document.getElementById('app');
document.documentElement.classList.add('phone');
const LS = { get: (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };

const ERR = {
  cant_read: N("Your browser could not read that file from where you picked it (this happens with files that are still in a cloud app). Download the file to your phone first, or use “Share” from your cloud app, or connect the cloud below."),
  bad_sync_file: N("That is not an Adim Starting Point sync file."), too_big: N("That file is too big to be a sync file."), wrong_passphrase: N("Wrong sync passphrase, or the file was changed."),
  passphrase_short: N("The sync passphrase must have at least 8 characters."), newer: N("This file was made by a newer version of the app. Update this page (reload it) and the desktop app."),
  cloud_url: N("That does not look like a web address."), cloud_https: N("The address must start with https://."), cloud_auth: N("The cloud refused the sign-in. Check the user name and the app password (not your normal password)."),
  cloud_folder: N("The cloud could not find that folder. Check the folder name, or leave it empty for the top folder."), cloud_empty: N("No sync file was found in that folder. On the computer, press “Take my data out” first, and wait for it to sync."),
  qr_not_nextcloud: N("That QR code is not a Nextcloud login code. In Nextcloud, make an app password and press “Show QR code for mobile apps”."), qr_none: N("No QR code was found in that picture. Take the screenshot again so that the whole QR code is in it."),
  camera_denied: N("The camera was not allowed. Allow it in your browser’s settings for this page, or read the QR code from a picture instead."), qr_unsupported: N("This browser cannot read QR codes. Type the login instead."), no_saved_login: N("There is no saved login on this phone."),
  cloud_newer: N("A newer copy of your data was saved in your cloud while you were out. Nothing was overwritten."),
  cloud_timeout: N("The cloud did not answer in time."), cloud_storage: N("Your browser does not allow this page to remember the sign-in step."),
  cloud_cors: N("Your browser was not allowed to talk to that cloud. Most often the cloud has to be told to accept requests from https://asp.adim.cc (this is called CORS). It is a one-time setting on the cloud; see the guide. You can use “Choose the file” meanwhile."),
  cloud_email: N("That looks like an email. Use your cloud user name, as shown in the app."), cloud_nocal: N("No calendar file was found in that folder. On the computer, open Settings, then Calendar, and turn on “Calendar sync with your phone” first, then wait for your sync tool."),
  no_webcrypto: N("This browser cannot do the encryption this page needs. Use a current Chrome, Firefox or Safari."),
};
const say = (e) => (ERR[e?.message] ? T(ERR[e.message]) : /^cloud_http_/.test(e?.message ?? '') ? T("The cloud answered with an error ({code}).", { code: e.message.slice(11) }) : T("Something went wrong ({code}).", { code: e?.message ?? e }));

let CFG = { version: '', dropboxAppKey: '' }, def = null;
let pendingSave = null;   // the login to remember, kept here only until the sync passphrase has opened the file
const S = { file: null, state: null, pass: '', data: null, dirty: false, src: null, conn: null, started: false, calOnly: false, rev: 0,
  chg: 0, mine: [], fileName: null, autoBusy: false, autoAgain: false, autoPaused: false, autoFails: 0, autoToasted: false, lastAuto: 0 };
let allowAt = false, calTimer = null, calBusy = false;
addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
// A message goes INSIDE an open window (dialog): a modal window sits above the whole page, so a message on the page would be hidden behind it.
const toast = (m) => { const t = h('div', { class: 'toast', role: 'alert' }, m), d = [...document.querySelectorAll('dialog[open]')].pop(); (d || document.body).append(t); if (d) d.addEventListener('close', () => { if (t.parentNode) document.body.append(t); }, { once: true }); setTimeout(() => t.remove(), Math.max(6000, Math.min(20000, String(m).length * 60))); };

// ------------------------------------------------------------ what the app's screens ask for (the same questions the desktop service answers)
const fullView = () => ({
  ...view(def, S.data, Date.now()),
  sync: { configured: false, errand: false }, license: { state: 'active', plan: 'phone', now: Date.now() }, needsCarryOver: !S.calOnly && needsCarryOver(S.data, Date.now()), carryItems: (S.data.todos || []).filter((t) => t.marker === 'today' && t.state !== 'done' && t.state !== 'failed').length, appVersion: CFG.version || '',   // the phone asks about a new day too (it used to never ask, so the computer asked after the phone's days of work)
});
const methods = {
  'app.config': () => ({ manageUrl: '', pricingUrl: '', withdrawUrl: '', docsUrl: 'https://asp.adim.cc/docs', siteUrl: 'https://asp.adim.cc', supportEmail: '' }),
  boot: () => ({ locked: false, view: fullView() }),
  view: () => fullView(),
  dispatch: ({ action }) => { S.data = apply(def, S.data, action); touch(); return fullView(); },
  // the calendar: the same answers as on the computer (calendar-rpc.js). No reminders here: a web page cannot run in the background, and there is no server to push to it.
  ...calendarRpc({ def, get: () => S.data, put: (n) => { S.data = n; touch(); }, canEdit: () => {}, canShare: () => {}, remind: () => false, view: () => fullView() }),
  // Insight: the same worked-through answers as on the computer (insight.js), computed in this page from the data in this page's memory.
  // Money (only present when it was put into the phone file on the computer): the numbers for the Money screen, worked out in this page.
  'money.view': (p) => { const m = S.data.money; if (!m) return null; const d = new Date(), t = /^\d{4}-\d{2}-\d{2}$/.test(p?.today ?? '') ? p.today : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; return taxMoneyView(m, t, p?.tq); },
  'insight.get': () => { const n = Date.now(); return insight(view(def, S.data, n), n); },
  'passphrase.state': () => ({ set: false, enabled: false }),
  'license.check': () => ({ status: 'ok' }),
  'update.check': () => ({ status: 'offline' }),
};
window.api = {
  async rpc(method, payload) { try { const f = methods[method]; if (!f) throw new Error('unknown_method'); return { ok: true, value: await f(payload ?? {}) }; } catch (e) { return { ok: false, error: e.message }; } },
  async saveFile({ filename, mime, content, base64 }) { const a = h('a', { href: URL.createObjectURL(new Blob([base64 ? Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)) : content], { type: mime })), download: filename }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); return true; },
  copyText: async (t) => { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } },
  printPdf: async () => window.print(), print: async () => window.print(),
  openExternal: async (u) => window.open(u, '_blank', 'noopener'), openLink: async (u) => window.open(u, '_blank', 'noopener'),
  // a message prepared on the People screen: opens your own mail or phone program (only mailto: and tel: are accepted)
  openContact: async (u) => { if (/^mailto:[^\s<>]{3,2000}$/i.test(u) || /^tel:\+?[0-9]{5,20}$/.test(u)) location.href = u; },
  system: null,
};

// ------------------------------------------------------------ check in

// ------------------------------------------------------------ automatic check-in (0.10.2)
// While you are out and connected to a cloud, every change is checked in by itself a few seconds later (and when you switch to another app).
// It is the same check-in as the button: a new encrypted file with the next number, which your computer then offers to bring back. The older files THIS page made are removed, so the folder does not fill up.
// The file your computer made when you took your data out is never touched.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let autoTimer = null;
const autoPref = () => LS.get('asp-phone-auto') !== false;
const autoEnabled = () => !!S.conn && !S.calOnly && !S.autoPaused && autoPref() && !!S.pass && !!S.state;
const REV_RE = /\.r(\d+)\.json$/i;
function touch() { S.chg++; S.dirty = true; calAuto(); autoSchedule(); }
function autoSchedule(ms = 8000) { clearTimeout(autoTimer); if (!autoEnabled()) return; autoTimer = setTimeout(() => autoSave(), ms); }
async function autoIdle() { clearTimeout(autoTimer); for (let i = 0; i < 120 && S.autoBusy; i++) await sleep(250); }
/** The highest number among the sync files in the cloud folder (the calendar files are separate and ignored). */
async function cloudMaxRev() {
  let top = 0;
  for (const f of await S.conn.list()) { if (isCalName(f.name) || !SYNC_NAME_RE.test(f.name)) continue; const m = REV_RE.exec(f.name); if (m) top = Math.max(top, Number(m[1])); }
  return top;
}
/** Removes the older files this page made (never the computer's file, never the newest). */
async function tidyMine(newName) {
  const nr = Number(REV_RE.exec(newName)?.[1] ?? 0);
  const keep = [];
  for (const n of [...S.mine, newName]) {
    const r = Number(REV_RE.exec(n)?.[1] ?? 0);
    if (n === newName || r >= nr || !S.conn?.remove) { if (!keep.includes(n)) keep.push(n); continue; }
    try { await S.conn.remove(n); } catch { /* it stays: harmless, the newest number wins */ }
  }
  S.mine = keep;
}
/** One silent check-in. Never throws. */
async function autoSave() {
  clearTimeout(autoTimer);
  if (!autoEnabled() || !S.dirty) return;
  if (S.autoBusy) { S.autoAgain = true; return; }
  S.autoBusy = true;
  const mark = S.chg;
  try {
    const snap = JSON.parse(JSON.stringify(S.data));
    const top = await cloudMaxRev();
    if (top > S.state.rev) throw new Error('cloud_newer');
    const rev = S.state.rev + 1;
    const f = await sealSync(snap, S.pass, { mode: 'home', rev, writer: 'phone', holder: S.state.holder ?? null });
    const name = syncFileName(rev);
    await S.conn.write(name, JSON.stringify(f));
    S.state = { ...S.state, rev, mode: 'home', writer: 'phone', updated: f.state.updated };
    if (S.chg === mark) S.dirty = false;
    S.lastAuto = Date.now(); S.autoFails = 0;
    await tidyMine(name);
    if (!S.autoToasted) { S.autoToasted = true; toast(T("Saved to your cloud (automatic check-in). Your computer can bring it back now.")); }
    window.__aspRender?.();
  } catch (e) {
    if (e?.message === 'cloud_newer' || e?.message === 'cloud_auth') {
      S.autoPaused = true;
      const d = h('dialog', {}, h('h3', { class: 'first' }, T("Automatic check-in is paused")), h('p', {}, e.message === 'cloud_newer' ? T("A newer copy of your data was saved in your cloud while you were out, so nothing was overwritten. Your changes are still here. Press “Check in” in Settings to save them as the newest version, or open the page again to look at the newer copy first.") : T("The cloud refused the sign-in, so nothing could be saved. Your changes are still here.")), h('div', { class: 'row' }, h('button', { class: 'b', onclick: (ev) => ev.currentTarget.closest('dialog')?.close() }, T("Close"))));
      document.body.append(d); d.addEventListener('close', () => d.remove()); d.showModal();
    } else {
      S.autoFails++;
      if (S.autoFails === 1) toast(T("Automatic check-in did not work: {error} Your changes are still here, and it will try again.", { error: say(e) }));
      S.autoAgain = false; autoSchedule(Math.min(60000, 8000 * S.autoFails));
    }
  } finally {
    S.autoBusy = false;
    if (S.dirty && !S.autoPaused && (S.autoAgain || S.chg !== mark)) { S.autoAgain = false; autoSchedule(1500); }
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && S.dirty) autoSave(); });
addEventListener('pagehide', () => { if (S.dirty) autoSave(); });
addEventListener('online', () => { if (S.dirty) autoSave(); });

function lockAndForget() { S.dirty = false; location.href = '/phone/'; }
/** The Exit button in the menu (0.9.1). In calendar-only mode with a cloud connected the calendar is synced first, so nothing made here is lost; otherwise you are asked before changes are dropped. */
async function exitPage() {
  if (S.calOnly && S.conn) { for (let i = 0; i < 40 && calBusy; i++) await new Promise((r) => setTimeout(r, 250)); if (S.dirty) await calSync(false); }
  if (S.dirty && autoEnabled()) await autoSave();   // 0.10.2: Exit checks in first, so nothing made here is lost
  if (!S.dirty || confirm(T("You have changes that are not checked in. Forget everything on this page anyway?"))) lockAndForget();
}
async function checkIn() {
  await autoIdle();
  let top = S.state.rev; if (S.conn) { try { top = Math.max(top, await cloudMaxRev()); } catch { /* the check-in below shows the real error */ } }
  let f; try { f = await sealSync(S.data, S.pass, { mode: 'home', rev: top + 1, writer: 'phone', holder: S.state.holder ?? null }); } catch (e) { toast(say(e)); return; }
  const text = JSON.stringify(f), name = syncFileName(f.state.rev), file = new File([text], name, { type: 'application/json' });
  const done = (d) => { S.state = { ...S.state, rev: f.state.rev, mode: 'home', writer: 'phone' }; S.dirty = false; d.close(); window.__aspRender?.(); };
  const d = h('dialog', {}); document.body.append(d); d.addEventListener('close', () => d.remove());
  const finish = h('button', { class: 'b', onclick: lockAndForget }, T("Finish and forget everything on this page"));
  const keep = h('button', { class: 'b ghost', onclick: (ev) => ev.currentTarget.closest('dialog')?.close() }, T("Keep editing"));   // 0.9.1: it used to close the first window only, so in the "Checked in" window it did nothing
  if (S.conn) {
    d.append(h('h3', { class: 'first' }, T("Check in")), h('p', {}, T("Saving your changes to {name}…", { name: S.conn.name })));
    d.showModal();
    try {
      await S.conn.write(name, text); done(d); tidyMine(name); const d2 = h('dialog', {}, h('h3', { class: 'first' }, T("Checked in ✔")), h('p', {}, T("The new file ({name}) is in your {name2}. When it has synced to your computer, open Adim Starting Point there and press “Bring my data back”.", { name, name2: S.conn.name })), h('p', { class: 'mini' }, T("If you keep editing and check in again, the newest check-in is the one that counts.")), h('p', { class: 'mini' }, T("Changed your mind? Press “Keep editing”, or open this page again later: as long as your computer has not brought the data back, you can continue the errand.")), h('div', { class: 'row' }, finish, keep));
      document.body.append(d2); d2.addEventListener('close', () => d2.remove()); d2.showModal();
    } catch (e) { d.replaceChildren(h('h3', { class: 'first' }, T("Not saved")), h('p', { class: 'err' }, say(e)), h('p', {}, T("Your changes are still here. You can save the file by hand instead:")), manual(), h('div', { class: 'row' }, h('button', { class: 'b ghost', onclick: () => d.close() }, T("Close")))); }
    return;
  }
  function manual() {
    const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
    const download = () => window.api.saveFile({ filename: name, mime: 'application/json', content: text });
    return h('div', { class: 'row' }, canShare ? h('button', { class: 'b', onclick: async () => { try { await navigator.share({ files: [file], title: T("Adim Starting Point sync file") }); done(d); } catch (e) { if (e?.name !== 'AbortError') { download(); done(d); } } } }, T("Share the file")) : null,
      h('button', { class: canShare ? "b ghost" : 'b', onclick: () => { download(); done(d); } }, T("Download the file")));
  }
  d.append(h('h3', { class: 'first' }, T("Check in")), h('p', {}, T("Your changes are in a new file. It still has to get into your synced folder so your computer can see it.")),
    h('ol', {}, h('li', {}, T("Share it to your sync app (or download it and move it into the synced folder). The name stays as it is; no need to replace anything.")), h('li', {}, T("Wait for it to sync, then press “Bring my data back” in the desktop app."))),
    manual(), h('div', { class: 'row' }, finish, keep), h('p', { class: 'mini' }, T("This page keeps nothing. If you finish before the file is saved, open the old file again and redo the changes.")));
  d.showModal();
}
window.ASP_PHONE = {
  dirty: () => S.dirty, checkIn: () => (S.calOnly ? calSync(true) : checkIn()), calOnly: () => S.calOnly, exit: () => exitPage(),
  settingsExtra: () => [h('h3', {}, T("This phone page")), h('div', { class: 'card' },
    h('p', {}, T("Version {version}. ", { version: CFG.version || '?' }) + (S.calOnly ? T("Only your calendar is open here: it is merged with the calendar on your computer, and the newest edit of each event wins. ") : '') + (autoEnabled() ? T("Your data is held in this page, and your changes are checked in to your cloud by themselves. What was checked in is still there when you open the page again. Your look settings stay on this phone.") : T("Your data is held in this page only, and is gone when you close it. Your look settings stay on this phone."))),
    h('div', { class: 'row' }, h('button', { class: 'b', onclick: () => window.ASP_PHONE.checkIn() }, S.calOnly ? (S.dirty ? T("Sync the calendar (save my changes)") : T("Sync the calendar")) : S.dirty ? T("Check in (save my changes)") : T("Check in")), h('button', { class: 'b ghost', onclick: () => { if (!S.dirty || confirm(T("You have changes that are not checked in. Forget everything on this page anyway?"))) lockAndForget(); } }, T("Lock and forget"))),
    S.conn && !S.calOnly ? h('label', { class: 'remember' }, (() => { const c = h('input', { type: 'checkbox' }); c.checked = autoPref(); c.addEventListener('change', () => { LS.set('asp-phone-auto', c.checked); S.autoPaused = false; if (c.checked && S.dirty) autoSchedule(500); window.__aspRender?.(); }); return c; })(), h('span', {}, T("Check in automatically a few seconds after each change"))) : null,
    S.conn && !S.calOnly ? h('p', { class: 'mini' }, T("Needs the cloud connection. Each automatic check-in is a real check-in: your computer then offers to bring your data back. The older files this page made are removed, so the folder does not fill up.") + (S.lastAuto ? ' ' + T("Last automatic check-in: {time}.", { time: new Date(S.lastAuto).toLocaleTimeString(localeTag()) }) : '')) : null,
    savedLoginExists() ? h('div', { class: 'row' }, h('button', { class: 'b ghost', onclick: () => { forgetLogin(); toast(T("The saved login was removed from this phone.")); window.__aspRender?.(); } }, T("Forget the saved cloud login"))) : null,
    h('p', { class: 'mini' }, S.conn ? T("Connected to {name} ({where}) until you close this page.", { name: S.conn.name, where: S.conn.where === 'the app folder' ? T("the app folder") : S.conn.where }) : T("Not connected to a cloud: you chose the file by hand.")))],
};

// ------------------------------------------------------------ opening the file
const page = (...kids) => $app.replaceChildren(h('div', { class: 'openpage' }, h('div', { class: 'openhead' }, h('img', { src: 'assets/logo.svg', alt: '', width: 36, height: 36 }), h('div', {}, h('strong', {}, T("Adim Starting Point")), h('small', {}, (CFG.version ? T("Phone page · v{version}", { version: CFG.version }) : T("Phone page"))))), ...kids));
const msg = (m, err) => m ? h('p', { class: err ? 'err' : 'ok', role: 'alert' }, m) : null;

function takeFile(text, src, conn) {
  if (text.length > MAX_BYTES) throw new Error('too_big');
  let obj; try { obj = JSON.parse(text); } catch { throw new Error('bad_sync_file'); }
  S.state = readSyncState(obj); S.file = obj; S.src = src; S.conn = conn ?? null; S.fileName = conn && SYNC_NAME_RE.test(String(src)) ? String(src) : null;
}
// ------------------------------------------------------------ the calendar on its own: merged with the computer's copy, so the computer stays editable
const calSig = (c) => c.events.map((e) => e.id + ':' + e.updated).sort().join(',') + '|' + c.deleted.map((t) => t.id + ':' + t.ts).sort().join(',');
async function calReadAll(conn) {
  const out = [], list = (await conn.list()).filter((f) => isCalName(f.name) && f.size <= MAX_BYTES).sort((a, b) => b.mtime - a.mtime).slice(0, 8);
  for (const f of list) {
    try { const obj = JSON.parse(await conn.read(f.name)); out.push({ name: f.name, obj, st: readSyncState(obj, 'calendar') }); } catch (e) { if (/^cloud_(auth|cors|timeout)/.test(e?.message)) throw e; }
  }
  return out;
}
/** Opens every calendar file with the passphrase and merges them. A wrong passphrase throws before anything is changed. */
async function calMerge(files, pass) {
  let rem = { events: [], deleted: [] }, maxRev = 0;
  for (const f of files) { const { data } = await openSync(f.obj, pass, 'calendar'); rem = mergeCalendar(rem, data.calendar ?? {}, Date.now()); maxRev = Math.max(maxRev, f.st.rev); }
  return { rem, maxRev };
}
const calAuto = () => { if (!S.calOnly || !S.conn) return; clearTimeout(calTimer); calTimer = setTimeout(() => calSync(false), 2500); };
/** Pulls the newest calendar from the cloud, merges it with the changes made here, and writes one new file. Files that were read and merged are removed afterwards (if the cloud allows it). */
async function calSync(show) {
  if (!S.calOnly || calBusy) return;
  if (!S.conn) return calManual();
  calBusy = true;
  try {
    const files = await calReadAll(S.conn), { rem, maxRev } = await calMerge(files, S.pass), mine = S.data.calendar;
    const merged = mergeCalendar(mine, rem, Date.now()), push = files.length !== 1 || mergeCalendar(rem, mine, Date.now()).changed;
    S.data = { ...S.data, calendar: { ...mine, events: merged.events, deleted: merged.deleted } };
    if (push) {
      const rev = Math.max(maxRev, S.rev) + 1, f = await sealSync({ calendar: { events: merged.events, deleted: merged.deleted } }, S.pass, { mode: 'home', rev, writer: 'phone' }, Date.now(), 'calendar');
      await S.conn.write(calFileName(rev), JSON.stringify(f)); S.rev = rev;
      for (const o of files) { try { await S.conn.remove(o.name); } catch { /* left in place: the computer merges it too and tidies it up */ } }
    } else S.rev = Math.max(S.rev, maxRev);
    S.dirty = false; if (show) toast(push ? T("Calendar synced.") : T("Calendar is up to date."));
  } catch (e) { toast(say(e)); } finally { calBusy = false; window.__aspRender?.(); }
}
/** No cloud connection: the calendar goes out as a file that you move into the synced folder yourself. */
async function calManual() {
  let f; try { f = await sealSync({ calendar: { events: S.data.calendar.events, deleted: S.data.calendar.deleted } }, S.pass, { mode: 'home', rev: S.rev + 1, writer: 'phone' }, Date.now(), 'calendar'); } catch (e) { return toast(say(e)); }
  const text = JSON.stringify(f), name = calFileName(f.state.rev), file = new File([text], name, { type: 'application/json' });
  const d = h('dialog', {}); document.body.append(d); d.addEventListener('close', () => d.remove());
  const done = () => { S.rev = f.state.rev; S.dirty = false; d.close(); window.__aspRender?.(); };
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
  d.append(h('h3', { class: 'first' }, T("Save the calendar")), h('p', {}, T("Your calendar is in a new file. Put it into your synced folder (share it to your sync app, or download it and move it there). Your computer merges it the next time it syncs the calendar. Nothing is replaced: the newest edit of each event wins.")),
    h('div', { class: 'row' }, canShare ? h('button', { class: 'b', onclick: async () => { try { await navigator.share({ files: [file], title: T("Adim Starting Point calendar") }); done(); } catch (e) { if (e?.name !== 'AbortError') { window.api.saveFile({ filename: name, mime: 'application/json', content: text }); done(); } } } }, T("Share the file")) : null,
      h('button', { class: canShare ? "b ghost" : 'b', onclick: () => { window.api.saveFile({ filename: name, mime: 'application/json', content: text }); done(); } }, T("Download the file")), h('button', { class: 'b ghost', onclick: () => d.close() }, T("Close"))));
  d.showModal();
}
function calUnlockScreen(files, src, conn, m, err) {
  const pass = h('input', { type: 'password', 'aria-label': T("Sync passphrase"), autocomplete: 'off', placeholder: T("Sync passphrase") });
  const go = async () => {
    try {
      await openCalWith(files, conn, pass.value);
    } catch (e) { calUnlockScreen(files, src, conn, say(e), true); }
  };
  pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
  page(h('h2', {}, T("Open the calendar")), h('p', { class: 'mini' }, (src ? src + '. ' : '') + TN("{n} calendar file, newest version {rev}.", "{n} calendar files, newest version {rev}.", files.length, { rev: Math.max(...files.map((f) => f.st.rev)) })), msg(m, err),
    h('div', { class: 'card' }, pass, h('div', { class: 'row' }, h('button', { class: 'b', onclick: go }, T("Open the calendar")), h('button', { class: 'b ghost', onclick: () => pickScreen() }, T("Back"))),
      h('p', { class: 'mini' }, T("This is the same sync passphrase as for the rest of the app. It opens the file here in your browser; it is not sent anywhere. Only the calendar is opened: your to-dos and the rest stay where they are."))));
  pass.focus();
}

// ------------------------------------------------------------ reading the QR code of a Nextcloud app password (camera, or a picture)
// The browser's own QR reader (BarcodeDetector, in Chrome on Android) does the reading: no code of other companies, and nothing leaves the phone.
const QR_OK = typeof globalThis.BarcodeDetector === 'function';
async function qrDetector() {
  if (!QR_OK) throw new Error('qr_unsupported');
  try { if (!(await globalThis.BarcodeDetector.getSupportedFormats()).includes('qr_code')) throw new Error('x'); } catch { throw new Error('qr_unsupported'); }
  return new globalThis.BarcodeDetector({ formats: ['qr_code'] });
}
/** Opens the camera in a window and looks for the Nextcloud QR code, about four times a second. The camera is switched off as soon as the window closes. */
function scanCamera(onLogin, onFail) {
  const d = h('dialog', {}); document.body.append(d);
  const video = h('video', { class: 'qrvideo', playsinline: true, autoplay: true }); video.muted = true;
  const note = h('p', { class: 'mini', role: 'status' }, T("Point the camera at the QR code on your computer screen."));
  let stream = null, timer = null, busy = false;
  const stop = () => { clearInterval(timer); timer = null; try { stream?.getTracks().forEach((t) => t.stop()); } catch { /* already stopped */ } stream = null; video.srcObject = null; };
  d.addEventListener('close', () => { stop(); d.remove(); });
  d.append(h('h3', { class: 'first' }, T("Scan the QR code")), video, note, h('div', { class: 'row' }, h('button', { class: 'b ghost', type: 'button', onclick: () => d.close() }, T("Cancel"))));
  d.showModal();
  (async () => {
    try {
      const det = await qrDetector();
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (!d.isConnected) { stop(); return; }
      video.srcObject = stream; await video.play();
      timer = setInterval(async () => {
        if (busy) return; busy = true;
        try {
          for (const c of await det.detect(video)) {
            try { const r = parseNcLoginQr(c.rawValue); d.close(); onLogin(r); return; } catch (e) { note.className = 'err'; note.textContent = say(e); }
          }
        } catch { /* a frame could not be read: try the next one */ } finally { busy = false; }
      }, 250);
    } catch (e) { d.close(); onFail(new Error(e?.name === 'NotAllowedError' || e?.name === 'SecurityError' || e?.name === 'NotFoundError' ? 'camera_denied' : e?.message === 'qr_unsupported' ? 'qr_unsupported' : 'camera_denied')); }
  })();
}

function pickScreen(m, err, atWarn) {
  pendingSave = null;
  const want = h('select', { 'aria-label': T("What to open") }, h('option', { value: 'all' }, T("My whole board (errand mode: the computer is read-only meanwhile)")), h('option', { value: 'cal', selected: sessionStorage.getItem('asp-phone-want') === 'cal' }, T("Only my calendar (the computer stays editable)")));
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': T("Choose the sync file") });
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    try {
      if (f.size > MAX_BYTES) throw new Error('too_big');
      const text = await f.text(); let obj; try { obj = JSON.parse(text); } catch { throw new Error('bad_sync_file'); }
      if (obj?.format === 'calendar') return calUnlockScreen([{ name: f.name, obj, st: readSyncState(obj, 'calendar') }], f.name, null);
      takeFile(text, f.name, null); unlockScreen();
    } catch (e) { pickScreen(say(e?.name === 'NotFoundError' || e?.name === 'NotReadableError' || e?.name === 'SecurityError' ? new Error('cant_read') : e), true); }
  });
  const nc = LS.get('asp-phone-nc') ?? {}, server = h('input', { type: 'text', inputmode: 'url', autocomplete: 'url', placeholder: T("https://cloud.example.com"), 'aria-label': T("Nextcloud address"), value: nc.server ?? '' }),
    user = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', placeholder: T("Cloud user name (not your email)"), 'aria-label': T("Nextcloud user name, not your email"), value: nc.user ?? '' }),
    pass = h('input', { type: 'password', autocomplete: 'current-password', placeholder: T("App password (made in Nextcloud)"), 'aria-label': T("Nextcloud app password") }),
    folder = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', placeholder: T("Folder (empty = top folder)"), 'aria-label': T("Nextcloud folder"), value: nc.folder ?? '' });
  const connect = (mk) => async (ev) => {
    const b = ev?.currentTarget ?? connectBtn; b.disabled = true; b.textContent = T("Connecting…");
    try {
      const conn = await mk();
      if (want.value === 'cal') { const files = await calReadAll(conn); if (!files.length) throw new Error('cloud_nocal'); return calUnlockScreen(files, conn.name, conn); }
      const best = await newestFrom(conn); takeFile(best.text, best.name, conn); unlockScreen();
    } catch (e) { pickScreen(say(e), true, e?.message === 'cloud_email'); }
  };
  const doNc = connect(() => { const c = { server: server.value.trim(), user: user.value.trim(), folder: folder.value.trim() }; if (!c.server || !c.user || !pass.value) throw new Error('cloud_auth'); LS.set('asp-phone-nc', c); if (c.user.includes('@') && !allowAt) throw new Error('cloud_email'); const conn = nextcloud({ ...c, pass: pass.value }); pendingSave = remember.checked ? { ...c, pass: pass.value } : null; return conn; });
  const connectBtn = h('button', { class: 'b', type: 'submit' }, T("Connect and open"));
  const remember = h('input', { type: 'checkbox', id: 'ncremember' });
  const ncForm = h('form', { autocomplete: 'on', onsubmit: (e) => { e.preventDefault(); doNc(); } }, server, user, pass, folder,
    h('label', { class: 'remember', for: 'ncremember' }, remember, h('span', {}, T("Remember this cloud login on this phone, locked with my sync passphrase"))),
    h('p', { class: 'mini' }, T("Then next time you only type your sync passphrase. The app password is stored here encrypted with a key made from that passphrase, and is never sent anywhere. Anyone who has this phone and can guess the passphrase could use it, so choose a long one. You can forget it at any time.")),
    h('div', { class: 'row' }, connectBtn));
  // scanning the QR code that Nextcloud shows once, right after you make an app password
  const qrNote = h('p', { class: 'mini', role: 'status' });
  const applyQr = (r, fromPicture) => {
    server.value = r.server; user.value = r.user; pass.value = r.pass; LS.set('asp-phone-nc', { server: r.server, user: r.user, folder: folder.value.trim() });
    qrNote.className = 'ok'; qrNote.textContent = T("The login was read from the QR code. Press “Connect and open” below.") + (fromPicture ? ' ' + T("Then delete that picture from your phone: it shows your app password.") : '');
  };
  const qrFail = (e) => { qrNote.className = 'err'; qrNote.textContent = say(e); };
  const pic = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': T("Read the QR code from a picture") });
  pic.addEventListener('change', async () => {
    const f = pic.files[0]; pic.value = ''; if (!f) return;
    try { const det = await qrDetector(); const bmp = await createImageBitmap(f); const codes = await det.detect(bmp); bmp.close?.(); if (!codes.length) throw new Error('qr_none'); applyQr(parseNcLoginQr(codes[0].rawValue), true); } catch (e) { qrFail(e); }
  });
  const qrBox = QR_OK ? h('div', {}, h('div', { class: 'row' },
      navigator.mediaDevices?.getUserMedia ? h('button', { class: 'b', type: 'button', onclick: () => scanCamera((r) => applyQr(r, false), qrFail) }, T("Scan the QR code")) : null,
      h('button', { class: 'b ghost', type: 'button', onclick: () => pic.click() }, T("Read the QR code from a picture")), pic),
    h('p', { class: 'mini' }, T("Nextcloud shows its QR code only once, right after you make an app password (Settings → Security → Show QR code for mobile apps). If you missed it, delete that app password and make a new one. A picture of the QR code shows your app password, so delete it afterwards.")), qrNote)
    : h('p', { class: 'mini' }, T("This browser cannot read QR codes. Type the login below instead."));
  // the saved login (only if you asked for it): type the sync passphrase and everything opens
  const savedCard = () => {
    const ncs = LS.get('asp-phone-nc') ?? {};
    const pw = h('input', { type: 'password', 'aria-label': T("Sync passphrase"), autocomplete: 'off', placeholder: T("Sync passphrase") });
    const openBtn = h('button', { class: 'b', type: 'button' }, T("Open"));
    const go = async () => {
      openBtn.disabled = true; openBtn.textContent = T("Connecting…");
      try {
        const c = await loadLogin(pw.value), conn = nextcloud({ server: c.server, user: c.user, folder: c.folder, pass: c.pass });
        if (want.value === 'cal') {
          const files = await calReadAll(conn); if (!files.length) throw new Error('cloud_nocal');
          try { return await openCalWith(files, conn, pw.value); } catch (e) { return calUnlockScreen(files, conn.name, conn, say(e), true); }
        }
        const best = await newestFrom(conn); takeFile(best.text, best.name, conn);
        if (S.state.mode !== 'errand') return unlockScreen(undefined, false, pw.value);
        try { await openBoardWith(pw.value); } catch (e) { unlockScreen(say(e), true); }
      } catch (e) {
        if (e?.message === 'cloud_auth') { forgetLogin(); return pickScreen(T("The cloud refused the saved login, so it was removed from this phone. Connect again below."), true); }
        pickScreen(say(e), true);
      }
    };
    pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }); openBtn.addEventListener('click', go);
    return h('div', { class: 'card' }, h('h3', { class: 'first' }, T("Open with your saved cloud login")),
      h('p', { class: 'mini' }, ncs.server ? T("Saved on this phone for {server} (user {user}), locked with your sync passphrase. Type the passphrase to connect and open the newest file.", { server: ncs.server, user: ncs.user ?? '' }) : T("Saved on this phone, locked with your sync passphrase. Type the passphrase to connect and open the newest file.")),
      pw, h('div', { class: 'row' }, openBtn, h('button', { class: 'b ghost', type: 'button', onclick: () => { forgetLogin(); pickScreen(T("The saved login was removed from this phone.")); } }, T("Forget the saved login"))));
  };
  const lang = h('select', { 'aria-label': T("Language") }, [['system', T("Same as my computer")], ...LANGS].map(([v, l]) => h('option', { value: v, selected: chosenLanguage() === v }, l)));
  lang.addEventListener('change', async () => { await setLanguage(lang.value); pickScreen(); });
  const sections = [
    installSlot('notice'),
    h('div', { class: 'row' }, h('label', {}, T("Language")), lang),
    h('h2', {}, T("Open your data")), h('p', { class: 'mini' }, T("First, on your computer, open Adim Starting Point. For the whole board go to “Phone & sync” and press “Take my data out”. For the calendar only, turn on “Calendar sync with your phone” in Settings. Wait until your sync tool has put the file on your cloud.")), msg(m, err),
    atWarn ? h('div', { class: 'row' }, h('button', { class: 'b ghost', onclick: () => { allowAt = true; pickScreen(T("OK. Type the app password and press “Connect and open” to use the name as typed."), false); } }, T("My cloud user name really contains an @: use it anyway"))) : null,
    h('div', { class: 'card' }, h('label', { class: 'first' }, T("What do you want to open?")), want),
    savedLoginExists() ? savedCard() : null,
    h('div', { class: 'card' }, h('h3', { class: 'first' }, T("Choose the file")), h('p', { class: 'mini' }, T("The simplest way. The file is called adim-starting-point.sync….json (whole board) or adim-starting-point-calendar-sync….json (calendar). On Android you can also install this page and use Share → Adim Starting Point from your cloud app.")), file),
    h('div', { class: 'card' }, h('h3', { class: 'first' }, T("Connect your Nextcloud")), h('p', { class: 'mini' }, T("Make an app password in Nextcloud (Settings → Security). It is used only from this page. Unless you ask this page to remember it, it is held in memory and gone when you close the page. The cloud must allow this page (CORS), see the guide.")),
      h('p', { class: 'mini' }, T("Log in to the cloud with your user name (for example asp-maria), not your email, when you make the app password, and use that same user name on the phone page. The desktop app shows it on the Account screen, with a Copy button.")), qrBox, ncForm),
  ];
  if (CFG.dropboxAppKey) sections.push(h('div', { class: 'card' }, h('h3', { class: 'first' }, T("Connect Dropbox")), h('p', { class: 'mini' }, T("This page only sees its own folder inside Dropbox (Apps → the app folder), nothing else. In the desktop app, choose that same folder as the synced folder.")),
    h('div', { class: 'row' }, h('button', { class: 'b', onclick: async () => { try { sessionStorage.setItem('asp-phone-want', want.value); location.href = await dropboxStart(CFG.dropboxAppKey, location.origin + '/phone/'); } catch (e) { pickScreen(say(e), true); } } }, T("Connect Dropbox")))));
  sections.push(installSlot('button'));
  sections.push(h('p', { class: 'mini' }, T("Your data and passphrase are used only in this page. Nothing is sent to asp.adim.cc.")));
  page(...sections);
}
async function newestFrom(conn) {
  const list = (await conn.list()).filter((f) => f.size <= MAX_BYTES && !isCalName(f.name)).sort((a, b) => b.mtime - a.mtime).slice(0, 6);
  let best = null;
  for (const f of list) {
    try { const text = await conn.read(f.name), st = readSyncState(JSON.parse(text)); if (!best || st.rev > best.st.rev || (st.rev === best.st.rev && f.mtime > best.mtime)) best = { ...f, text, st }; } catch (e) { if (/^cloud_(auth|cors|timeout)/.test(e?.message)) throw e; }
  }
  if (!best) throw new Error('cloud_empty');
  return best;
}
/** Opens the whole board from the file in S.file with the sync passphrase. */
async function openBoardWith(passphrase) {
  const r = await openSync(S.file, passphrase); if ((r.data.dataVersion ?? 1) > DATA_VERSION) throw new Error('newer');
  S.data = migrate(r.data, DATA_VERSION); S.pass = passphrase; S.file = null; S.autoPaused = false; S.autoFails = 0;
  S.mine = S.conn && S.state.writer === 'phone' && S.fileName ? [S.fileName] : [];   // 0.10.2: the phone's own last file is tidied up after the next check-in
  await rememberNow(passphrase); await startApp();
}
/** Opens only the calendar from the calendar files with the sync passphrase. */
async function openCalWith(files, conn, passphrase) {
  const { rem, maxRev } = await calMerge(files, passphrase);
  S.data = { ...newData(def, Date.now()), calendar: { enabled: true, events: rem.events, deleted: rem.deleted } }; S.calOnly = true; S.rev = maxRev; S.pass = passphrase; S.conn = conn ?? null; S.dirty = false;
  await rememberNow(passphrase); await startApp();
}
/** Only if you ticked "Remember on this phone": stores the cloud login, encrypted with the sync passphrase that has just opened the file. */
async function rememberNow(passphrase) {
  const p = pendingSave; pendingSave = null; if (!p) return;
  try { await saveLogin(p, passphrase); setTimeout(() => toast(T("Your cloud login is remembered on this phone, locked with your sync passphrase.")), 800); }
  catch { setTimeout(() => toast(T("Your browser did not allow this page to remember the login.")), 800); }
}
function unlockScreen(m, err, known) {
  const st = S.state, blocked = st.mode !== 'errand', canContinue = blocked && st.writer === 'phone';
  const pass = h('input', { type: 'password', 'aria-label': T("Sync passphrase"), autocomplete: 'off', placeholder: T("Sync passphrase") });
  const go = async () => {
    try { await openBoardWith(known ?? pass.value); }
    catch (e) { unlockScreen(say(e), true, known); }
  };
  // 0.10.2: your own last check-in can be continued as long as your computer has not brought it back (this page cannot see your computer, so you say so)
  const sure = h('input', { type: 'checkbox', id: 'resume-sure' }), goOn = h('button', { class: 'b', disabled: true, onclick: go }, T("Continue the errand"));
  sure.addEventListener('change', () => { goOn.disabled = !sure.checked; });
  pass.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (!canContinue || sure.checked) go(); } });
  page(h('h2', {}, T("Unlock")), h('p', { class: 'mini' }, (S.src ? S.src + '. ' : '') + T("Saved {when} from: {writer}. Version {rev}.", { when: new Date(st.updated).toLocaleString(localeTag()), writer: st.writer === 'phone' ? T("Phone") : T("Computer"), rev: st.rev })),
    canContinue ? h('div', { class: 'card' }, h('h3', { class: 'first' }, T("Your last check-in is still waiting for your computer")), h('p', {}, T("You checked in from this phone. This page cannot see your computer, so it cannot tell whether the computer has already brought your data back.")),
      h('label', { class: 'remember' }, sure, h('span', {}, T("My computer has not brought this data back yet"))),
      h('p', { class: 'mini' }, T("If it has, do not continue: your computer already holds these changes, and a second version made here would clash with it. Choose another file instead.")),
      known == null ? pass : null, h('div', { class: 'row' }, goOn, h('button', { class: 'b ghost', onclick: () => pickScreen() }, T("Choose another file"))))
    : blocked ? h('div', { class: 'card' }, h('p', { class: 'err' }, T("The data is on your computer, not out here.")), h('p', {}, T("This file says your computer holds the data right now. Editing it here would make two versions. On the computer, press “Take my data out” and let it sync, then open the new file.")), h('div', { class: 'row' }, h('button', { class: 'b ghost', onclick: () => pickScreen() }, T("Choose another file")))) : null,
    msg(m, err),
    blocked ? null : h('div', { class: 'card' }, pass, h('div', { class: 'row' }, h('button', { class: 'b', onclick: go }, T("Open")), h('button', { class: 'b ghost', onclick: () => pickScreen() }, T("Choose another file"))),
      h('p', { class: 'mini' }, T("This is the sync passphrase you made on the computer. It opens the file here in your browser; it is not sent anywhere."))));
  if (!blocked || (canContinue && known == null)) pass.focus();
}
async function startApp() {
  if (S.started) return; S.started = true;
  $app.replaceChildren(h('p', { class: 'boot' }, T("Opening…")));
  await import("./app.js?v=0.14.0");
}

// ------------------------------------------------------------ install this page as an app (Android and other browsers that allow it)
// The browser decides whether it offers the install prompt; this page only keeps the offer it is given and shows a button for it.
// If the browser gave none (or it was dismissed), the button shows the steps for the browser's own menu. Nothing here sends anything anywhere.
let installEvt = null;
const isInstalled = () => { try { return matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true; } catch { return false; } };
const installSteps = () => h('ol', { class: 'mini steps' },
  h('li', {}, T("Open your browser’s menu (the three dots ⋮ or the three lines ≡).")),
  h('li', {}, T("Choose “Install app” or “Add to Home screen”.")),
  h('li', {}, T("Confirm. The page then opens from your home screen like an app.")),
  h('li', {}, T("Not there? Open this page in Chrome, Edge, Firefox or Samsung Internet. A browser inside a chat or social app usually cannot install pages.")));
async function doInstall() {
  if (!installEvt) return false;
  const ev = installEvt; installEvt = null;
  try { await ev.prompt(); const r = await ev.userChoice; if (r?.outcome === 'accepted') toast(T("Installing… look for “ASP phone” on your home screen or in your apps.")); } catch { /* the browser said no */ }
  refreshInstall(); return true;
}
/** kind 'notice': a one-time offer at the top, which can be put away. kind 'button': always at the bottom (and in Settings) until it is installed. */
function installSlot(kind) {
  const slot = h('div', { class: 'installslot', 'data-kind': kind }); fillInstall(slot); return slot;
}
function fillInstall(slot) {
  const kind = slot.dataset.kind, skipped = !!LS.get('asp-install-skip');
  slot.replaceChildren();
  if (isInstalled() || (kind === 'notice' && (skipped || !(installEvt || /Android/i.test(navigator.userAgent))))) { slot.hidden = true; return; }
  slot.hidden = false;
  const steps = h('div', { hidden: true }, installSteps());
  const go = h('button', { class: 'b', onclick: async () => { if (!(await doInstall())) { steps.hidden = !steps.hidden; } } }, installEvt ? T("Install this page as an app") : T("How to install it as an app"));
  if (kind === 'notice') slot.append(h('div', { class: 'card installnote' }, h('h3', { class: 'first' }, T("Install this page as an app?")),
    h('p', { class: 'mini' }, T("It opens from your home screen like any app, full screen, and Share → Adim Starting Point can send your sync file straight to it. Installing does not change where your data lives: it stays in memory and is gone when you close it.")),
    h('div', { class: 'row' }, go, h('button', { class: 'b ghost', onclick: () => { LS.set('asp-install-skip', true); refreshInstall(); } }, T("Not now"))), steps));
  else slot.append(h('div', { class: 'card' }, h('h3', { class: 'first' }, T("Install on this phone")),
    h('p', { class: 'mini' }, installEvt ? T("Your browser can install this page as an app. It opens from your home screen like any app, and you can send your sync file to it with Share.") : T("This page can be installed as an app, so it opens from your home screen and can receive your sync file with Share. Your browser decides how: the steps are below.")),
    h('div', { class: 'row' }, go), steps));
}
function refreshInstall() { document.querySelectorAll('.installslot').forEach(fillInstall); }
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; refreshInstall(); });
addEventListener('appinstalled', () => { installEvt = null; LS.set('asp-install-skip', false); refreshInstall(); });
try { matchMedia('(display-mode: standalone)').addEventListener('change', refreshInstall); } catch { /* old browser */ }
globalThis.aspInstallCard = () => installSlot('button');   // the Settings screen of the app shows the same button

// ------------------------------------------------------------ start
async function takeShared() {
  try {
    const c = await caches.open('asp-share'), r = await c.match('/phone/shared-file');
    if (!r) return false; const text = await r.text(); await c.delete('/phone/shared-file');
    const obj = JSON.parse(text); if (obj?.format === 'calendar') { calUnlockScreen([{ name: 'Shared file', obj, st: readSyncState(obj, 'calendar') }], T("Shared file"), null); return 'cal'; }
    takeFile(text, T("Shared file"), null); return true;
  } catch { return false; }
}
(async function boot() {
  try { await setLanguage(chosenLanguage(), false); } catch { /* English */ }
  try {
    CFG = { ...CFG, ...(await (await fetch('/phone/config.json', { cache: 'no-cache' })).json().catch(() => ({}))) };
    def = await (await fetch('/phone/definition.json', { cache: 'no-cache' })).json();
  } catch { /* shown below */ }
  if (!def) return page(h('h2', {}, T("Could not start")), h('p', {}, T("The page could not load its files. Check your connection and reload.")));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register("/phone/sw.js", { scope: '/phone/' }).catch(() => {});
  const q = new URLSearchParams(location.search);
  try {
    if (q.get('shared')) { const t = await takeShared(); if (t) { history.replaceState(null, '', '/phone/'); return t === 'cal' ? undefined : unlockScreen(); } }
    if (q.get('code') && CFG.dropboxAppKey) {
      history.replaceState(null, '', '/phone/'); page(h('p', { class: 'boot' }, T("Connecting Dropbox…")));
      const conn = await dropboxFinish(CFG.dropboxAppKey, location.origin + '/phone/', q.get('code'), q.get('state'));
      if (sessionStorage.getItem('asp-phone-want') === 'cal') { const files = await calReadAll(conn); if (!files.length) throw new Error('cloud_nocal'); return calUnlockScreen(files, conn.name, conn); }
      const best = await newestFrom(conn); takeFile(best.text, best.name, conn); return unlockScreen();
    }
    if (q.get('error')) history.replaceState(null, '', '/phone/');
  } catch (e) { return pickScreen(say(e), true); }
  pickScreen(q.get('shared') ? T("The shared file did not arrive. Choose it below instead.") : '', !!q.get('shared'));
})();
