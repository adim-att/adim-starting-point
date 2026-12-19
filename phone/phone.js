// Phone page for Adim Starting Point (errand mode).
// It opens your encrypted sync file, then runs the same screens as the desktop app (ui/app.js and ui/style.css, copied here unchanged),
// with a small service in this file in place of the desktop one. Your data and the sync passphrase stay in this page's memory:
// nothing is stored in the browser except your look settings, and nothing is sent to me. If you connect a cloud, the encrypted file goes to that cloud and nowhere else.
import { openSync, sealSync, readSyncState, syncFileName, SYNC_NAME_RE, MAX_BYTES } from './syncfile.js';
import { view, apply, DATA_VERSION } from './model.js';
import { nextcloud, dropboxStart, dropboxFinish } from './cloud.js';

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
  cant_read: 'Your browser could not read that file from where you picked it (this happens with files that are still in a cloud app). Download the file to your phone first, or use “Share” from your cloud app, or connect the cloud below.',
  bad_sync_file: 'That is not an Adim Starting Point sync file.', too_big: 'That file is too big to be a sync file.', wrong_passphrase: 'Wrong sync passphrase, or the file was changed.',
  passphrase_short: 'The sync passphrase must have at least 8 characters.', newer: 'This file was made by a newer version of the app. Update this page (reload it) and the desktop app.',
  cloud_url: 'That does not look like a web address.', cloud_https: 'The address must start with https://.', cloud_auth: 'The cloud refused the sign-in. Check the user name and the app password (not your normal password).',
  cloud_folder: 'The cloud could not find that folder. Check the folder name, or leave it empty for the top folder.', cloud_empty: 'No sync file was found in that folder. On the computer, press “Take my data out” first, and wait for it to sync.',
  cloud_timeout: 'The cloud did not answer in time.', cloud_storage: 'Your browser does not allow this page to remember the sign-in step.',
  cloud_cors: 'Your browser was not allowed to talk to that cloud. Most often the cloud has to be told to accept requests from https://asp.adim.cc (this is called CORS). It is a one-time setting on the cloud; see the guide. You can use “Choose the file” meanwhile.',
  no_webcrypto: 'This browser cannot do the encryption this page needs. Use a current Chrome, Firefox or Safari.',
};
const say = (e) => ERR[e?.message] ?? (/^cloud_http_/.test(e?.message ?? '') ? `The cloud answered with an error (${e.message.slice(11)}).` : `Something went wrong (${e?.message ?? e}).`);

let CFG = { version: '', dropboxAppKey: '' }, def = null;
const S = { file: null, state: null, pass: '', data: null, dirty: false, src: null, conn: null, started: false };
addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
const toast = (m) => { const t = h('div', { class: 'toast', role: 'status' }, m); document.body.append(t); setTimeout(() => t.remove(), 6000); };

// ------------------------------------------------------------ what the app's screens ask for (the same questions the desktop service answers)
const fullView = () => ({
  ...view(def, S.data, Date.now()),
  sync: { configured: false, errand: false }, license: { state: 'active', plan: 'phone', now: Date.now() }, needsCarryOver: false, carryItems: 0, appVersion: CFG.version || '',
});
const methods = {
  'app.config': () => ({ manageUrl: '', pricingUrl: '', withdrawUrl: '', docsUrl: 'https://asp.adim.cc/docs', siteUrl: 'https://asp.adim.cc', supportEmail: '' }),
  boot: () => ({ locked: false, view: fullView() }),
  view: () => fullView(),
  dispatch: ({ action }) => { S.data = apply(def, S.data, action); S.dirty = true; return fullView(); },
  'passphrase.state': () => ({ set: false, enabled: false }),
  'license.check': () => ({ status: 'ok' }),
  'update.check': () => ({ status: 'offline' }),
};
window.api = {
  async rpc(method, payload) { try { const f = methods[method]; if (!f) throw new Error('unknown_method'); return { ok: true, value: await f(payload ?? {}) }; } catch (e) { return { ok: false, error: e.message }; } },
  async saveFile({ filename, mime, content }) { const a = h('a', { href: URL.createObjectURL(new Blob([content], { type: mime })), download: filename }); document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); return true; },
  copyText: async (t) => { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } },
  printPdf: async () => window.print(), print: async () => window.print(),
  openExternal: async (u) => window.open(u, '_blank', 'noopener'), openLink: async (u) => window.open(u, '_blank', 'noopener'),
  system: null,
};

// ------------------------------------------------------------ check in
function lockAndForget() { S.dirty = false; location.href = '/phone/'; }
async function checkIn() {
  let f; try { f = await sealSync(S.data, S.pass, { mode: 'home', rev: S.state.rev + 1, writer: 'phone', holder: S.state.holder ?? null }); } catch (e) { toast(say(e)); return; }
  const text = JSON.stringify(f), name = syncFileName(f.state.rev), file = new File([text], name, { type: 'application/json' });
  const done = (d) => { S.state = { ...S.state, rev: f.state.rev, mode: 'home', writer: 'phone' }; S.dirty = false; d.close(); window.__aspRender?.(); };
  const d = h('dialog', {}); document.body.append(d); d.addEventListener('close', () => d.remove());
  const finish = h('button', { class: 'b', onclick: lockAndForget }, 'Finish and forget everything on this page');
  const keep = h('button', { class: 'b ghost', onclick: () => d.close() }, 'Keep editing');
  if (S.conn) {
    d.append(h('h3', { class: 'first' }, 'Check in'), h('p', {}, `Saving your changes to ${S.conn.name}…`));
    d.showModal();
    try {
      await S.conn.write(name, text); done(d); const d2 = h('dialog', {}, h('h3', { class: 'first' }, 'Checked in ✔'), h('p', {}, `The new file (${name}) is in your ${S.conn.name}. When it has synced to your computer, open Adim Starting Point there and press “Bring my data back”.`), h('p', { class: 'mini' }, 'If you keep editing and check in again, the newest check-in is the one that counts.'), h('div', { class: 'row' }, finish, keep));
      document.body.append(d2); d2.addEventListener('close', () => d2.remove()); d2.showModal();
    } catch (e) { d.replaceChildren(h('h3', { class: 'first' }, 'Not saved'), h('p', { class: 'err' }, say(e)), h('p', {}, 'Your changes are still here. You can save the file by hand instead:'), manual(), h('div', { class: 'row' }, h('button', { class: 'b ghost', onclick: () => d.close() }, 'Close'))); }
    return;
  }
  function manual() {
    const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }));
    const download = () => window.api.saveFile({ filename: name, mime: 'application/json', content: text });
    return h('div', { class: 'row' }, canShare ? h('button', { class: 'b', onclick: async () => { try { await navigator.share({ files: [file], title: 'Adim Starting Point sync file' }); done(d); } catch (e) { if (e?.name !== 'AbortError') { download(); done(d); } } } }, 'Share the file') : null,
      h('button', { class: canShare ? 'b ghost' : 'b', onclick: () => { download(); done(d); } }, 'Download the file'));
  }
  d.append(h('h3', { class: 'first' }, 'Check in'), h('p', {}, 'Your changes are in a new file. It still has to get into your synced folder so your computer can see it.'),
    h('ol', {}, h('li', {}, 'Share it to your sync app (or download it and move it into the synced folder). The name stays as it is; no need to replace anything.'), h('li', {}, 'Wait for it to sync, then press “Bring my data back” in the desktop app.')),
    manual(), h('div', { class: 'row' }, finish, keep), h('p', { class: 'mini' }, 'This page keeps nothing. If you finish before the file is saved, open the old file again and redo the changes.'));
  d.showModal();
}
window.ASP_PHONE = {
  dirty: () => S.dirty, checkIn,
  settingsExtra: () => [h('h3', {}, 'This phone page'), h('div', { class: 'card' },
    h('p', {}, `Version ${CFG.version || '?'}. Your data is held in this page only, and is gone when you close it. Your look settings stay on this phone.`),
    h('div', { class: 'row' }, h('button', { class: 'b', onclick: checkIn }, S.dirty ? 'Check in (save my changes)' : 'Check in'), h('button', { class: 'b ghost', onclick: () => { if (!S.dirty || confirm('You have changes that are not checked in. Forget everything on this page anyway?')) lockAndForget(); } }, 'Lock and forget')),
    h('p', { class: 'mini' }, S.conn ? `Connected to ${S.conn.name} (${S.conn.where}) until you close this page.` : 'Not connected to a cloud: you chose the file by hand.'))],
};

// ------------------------------------------------------------ opening the file
const page = (...kids) => $app.replaceChildren(h('div', { class: 'openpage' }, h('div', { class: 'openhead' }, h('img', { src: 'assets/logo.svg', alt: '', width: 36, height: 36 }), h('div', {}, h('strong', {}, 'Adim Starting Point'), h('small', {}, `Phone page${CFG.version ? ' · v' + CFG.version : ''}`))), ...kids));
const msg = (m, err) => m ? h('p', { class: err ? 'err' : 'ok', role: 'alert' }, m) : null;

function takeFile(text, src, conn) {
  if (text.length > MAX_BYTES) throw new Error('too_big');
  let obj; try { obj = JSON.parse(text); } catch { throw new Error('bad_sync_file'); }
  S.state = readSyncState(obj); S.file = obj; S.src = src; S.conn = conn ?? null;
}
function pickScreen(m, err) {
  const file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Choose the sync file' });
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    try { if (f.size > MAX_BYTES) throw new Error('too_big'); takeFile(await f.text(), f.name, null); unlockScreen(); }
    catch (e) { pickScreen(say(e?.name === 'NotFoundError' || e?.name === 'NotReadableError' || e?.name === 'SecurityError' ? new Error('cant_read') : e), true); }
  });
  const nc = LS.get('asp-phone-nc') ?? {}, server = h('input', { type: 'text', inputmode: 'url', autocomplete: 'off', placeholder: 'https://cloud.example.com', 'aria-label': 'Nextcloud address', value: nc.server ?? '' }),
    user = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', placeholder: 'User name', 'aria-label': 'Nextcloud user name', value: nc.user ?? '' }),
    pass = h('input', { type: 'password', autocomplete: 'off', placeholder: 'App password (made in Nextcloud)', 'aria-label': 'Nextcloud app password' }),
    folder = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'none', placeholder: 'Folder (empty = top folder)', 'aria-label': 'Nextcloud folder', value: nc.folder ?? '' });
  const connect = (mk, label) => async (ev) => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = 'Connecting…';
    try { const conn = await mk(); const best = await newestFrom(conn); takeFile(best.text, best.name, conn); unlockScreen(); }
    catch (e) { pickScreen(say(e), true); }
  };
  const sections = [
    h('h2', {}, 'Open your data'), h('p', { class: 'mini' }, 'First, on your computer, open Adim Starting Point, go to “Phone & sync” and press “Take my data out”. Wait until your sync tool has put the file on your cloud.'), msg(m, err),
    h('div', { class: 'card' }, h('h3', { class: 'first' }, 'Choose the file'), h('p', { class: 'mini' }, 'The simplest way. The file is called adim-starting-point.sync….json. On Android you can also install this page and use Share → Adim Starting Point from your cloud app.'), file),
    h('div', { class: 'card' }, h('h3', { class: 'first' }, 'Connect your Nextcloud'), h('p', { class: 'mini' }, 'Make an app password in Nextcloud (Settings → Security). It is used only from this page, held in memory, and gone when you close the page. The cloud must allow this page (CORS), see the guide.'),
      server, user, pass, folder,
      h('div', { class: 'row' }, h('button', { class: 'b', onclick: connect(() => { const c = { server: server.value.trim(), user: user.value.trim(), folder: folder.value.trim() }; if (!c.server || !c.user || !pass.value) throw new Error('cloud_auth'); LS.set('asp-phone-nc', c); return nextcloud({ ...c, pass: pass.value }); }) }, 'Connect and open'))),
  ];
  if (CFG.dropboxAppKey) sections.push(h('div', { class: 'card' }, h('h3', { class: 'first' }, 'Connect Dropbox'), h('p', { class: 'mini' }, 'This page only sees its own folder inside Dropbox (Apps → the app folder), nothing else. In the desktop app, choose that same folder as the synced folder.'),
    h('div', { class: 'row' }, h('button', { class: 'b', onclick: async () => { try { location.href = await dropboxStart(CFG.dropboxAppKey, location.origin + '/phone/'); } catch (e) { pickScreen(say(e), true); } } }, 'Connect Dropbox'))));
  sections.push(h('p', { class: 'mini' }, 'Your data and passphrase are used only in this page. Nothing is sent to asp.adim.cc.'));
  page(...sections);
}
async function newestFrom(conn) {
  const list = (await conn.list()).filter((f) => f.size <= MAX_BYTES).sort((a, b) => b.mtime - a.mtime).slice(0, 6);
  let best = null;
  for (const f of list) {
    try { const text = await conn.read(f.name), st = readSyncState(JSON.parse(text)); if (!best || st.rev > best.st.rev || (st.rev === best.st.rev && f.mtime > best.mtime)) best = { ...f, text, st }; } catch (e) { if (/^cloud_(auth|cors|timeout)/.test(e?.message)) throw e; }
  }
  if (!best) throw new Error('cloud_empty');
  return best;
}
function unlockScreen(m, err) {
  const st = S.state, blocked = st.mode !== 'errand';
  const pass = h('input', { type: 'password', 'aria-label': 'Sync passphrase', autocomplete: 'off', placeholder: 'Sync passphrase' });
  const go = async () => {
    try { const r = await openSync(S.file, pass.value); if ((r.data.dataVersion ?? 1) > DATA_VERSION) throw new Error('newer'); S.data = r.data; S.pass = pass.value; S.file = null; await startApp(); }
    catch (e) { unlockScreen(say(e), true); }
  };
  pass.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  page(h('h2', {}, 'Unlock'), h('p', { class: 'mini' }, `${S.src ? S.src + '. ' : ''}Saved ${new Date(st.updated).toLocaleString()} by the ${st.writer}. Version ${st.rev}.`),
    blocked ? h('div', { class: 'card' }, h('p', { class: 'err' }, 'The data is on your computer, not out here.'), h('p', {}, 'This file says your computer holds the data right now. Editing it here would make two versions. On the computer, press “Take my data out” and let it sync, then open the new file.'), h('div', { class: 'row' }, h('button', { class: 'b ghost', onclick: () => pickScreen() }, 'Choose another file'))) : null,
    msg(m, err),
    blocked ? null : h('div', { class: 'card' }, pass, h('div', { class: 'row' }, h('button', { class: 'b', onclick: go }, 'Open'), h('button', { class: 'b ghost', onclick: () => pickScreen() }, 'Choose another file')),
      h('p', { class: 'mini' }, 'This is the sync passphrase you made on the computer. It opens the file here in your browser; it is not sent anywhere.')));
  if (!blocked) pass.focus();
}
async function startApp() {
  if (S.started) return; S.started = true;
  $app.replaceChildren(h('p', { class: 'boot' }, 'Opening…'));
  await import('./app.js');
}

// ------------------------------------------------------------ start
async function takeShared() {
  try {
    const c = await caches.open('asp-share'), r = await c.match('/phone/shared-file');
    if (!r) return false; const text = await r.text(); await c.delete('/phone/shared-file');
    takeFile(text, 'Shared file', null); return true;
  } catch { return false; }
}
(async function boot() {
  try {
    CFG = { ...CFG, ...(await (await fetch('/phone/config.json', { cache: 'no-cache' })).json().catch(() => ({}))) };
    def = await (await fetch('/phone/definition.json', { cache: 'no-cache' })).json();
  } catch { /* shown below */ }
  if (!def) return page(h('h2', {}, 'Could not start'), h('p', {}, 'The page could not load its files. Check your connection and reload.'));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/phone/sw.js', { scope: '/phone/' }).catch(() => {});
  const q = new URLSearchParams(location.search);
  try {
    if (q.get('shared') && await takeShared()) { history.replaceState(null, '', '/phone/'); return unlockScreen(); }
    if (q.get('code') && CFG.dropboxAppKey) {
      history.replaceState(null, '', '/phone/'); page(h('p', { class: 'boot' }, 'Connecting Dropbox…'));
      const conn = await dropboxFinish(CFG.dropboxAppKey, location.origin + '/phone/', q.get('code'), q.get('state')), best = await newestFrom(conn); takeFile(best.text, best.name, conn); return unlockScreen();
    }
    if (q.get('error')) history.replaceState(null, '', '/phone/');
  } catch (e) { return pickScreen(say(e), true); }
  pickScreen(q.get('shared') ? 'The shared file did not arrive. Choose it below instead.' : '', !!q.get('shared'));
})();
