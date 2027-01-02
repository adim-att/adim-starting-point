// Optional connectors for the phone page. They let this page read your sync file from, and save it back to, a cloud YOU run or use.
// What is stored there is only the encrypted sync file (see SYNC-FORMAT.md). The sync passphrase never leaves this page, and neither do your passwords:
// they are used for the requests you start and are kept in memory only.
// A connector is { name, list(), read(name), write(name, text) }. list() returns [{ name, mtime, size }].
import { SYNC_NAME_RE } from './syncfile.js?v=0.14.0';

const te = new TextEncoder();
const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const b64url = (u8) => b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Turns a failed request into one of our error codes. A network error without a status is nearly always a missing CORS permission on the cloud. */
const fail = (e, res) => {
  if (res) {
    if (res.status === 401 || res.status === 403) return new Error('cloud_auth');
    if (res.status === 404 || res.status === 409) return new Error('cloud_folder');
    return new Error('cloud_http_' + res.status);
  }
  return new Error(e?.name === 'AbortError' ? 'cloud_timeout' : 'cloud_cors');
};
const req = async (url, opt) => {
  let res; try { res = await fetch(url, { ...opt, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(30000) }); } catch (e) { throw fail(e); }
  if (!res.ok && res.status !== 207) throw fail(null, res);
  return res;
};

// ---------------------------------------------------------------- Nextcloud (WebDAV)
export function nextcloud({ server, user, pass, folder = '' }) {
  let s; try { s = new URL(/^https?:\/\//i.test(server) ? server : 'https://' + server); } catch { throw new Error('cloud_url'); }
  if (s.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(s.hostname)) throw new Error('cloud_https');   // plain http only for a test server on this phone itself
  const path = String(folder).split('/').map((x) => x.trim()).filter(Boolean).map(encodeURIComponent).join('/');
  const base = `${s.origin}${s.pathname.replace(/\/+$/, '')}/remote.php/dav/files/${encodeURIComponent(user)}${path ? '/' + path : ''}`;
  const auth = 'Basic ' + b64(te.encode(`${user}:${pass}`));
  const url = (name) => base + '/' + encodeURIComponent(name);
  return {
    name: 'Nextcloud',
    where: `${s.host}${path ? ' / ' + decodeURIComponent(path) : ''}`,
    async list() {
      const body = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>';
      const res = await req(base + '/', { method: 'PROPFIND', headers: { Authorization: auth, Depth: '1', 'Content-Type': 'application/xml' }, body });
      const doc = new DOMParser().parseFromString(await res.text(), 'application/xml');
      const out = [];
      for (const r of doc.getElementsByTagNameNS('DAV:', 'response')) {
        const href = r.getElementsByTagNameNS('DAV:', 'href')[0]?.textContent ?? '';
        const name = decodeURIComponent(href.replace(/\/+$/, '').split('/').pop() ?? '');
        if (!SYNC_NAME_RE.test(name)) continue;
        out.push({ name, mtime: Date.parse(r.getElementsByTagNameNS('DAV:', 'getlastmodified')[0]?.textContent ?? '') || 0, size: Number(r.getElementsByTagNameNS('DAV:', 'getcontentlength')[0]?.textContent ?? 0) });
      }
      return out;
    },
    async read(name) { return (await req(url(name), { headers: { Authorization: auth } })).text(); },
    async write(name, text) { await req(url(name), { method: 'PUT', headers: { Authorization: auth, 'Content-Type': 'application/json' }, body: text }); },
    async remove(name) { await req(url(name), { method: 'DELETE', headers: { Authorization: auth } }); },   // called for old calendar files that were read and merged, and (0.10.2) for the older check-in files this page itself made; never for the computer's file
  };
}

// ---------------------------------------------------------------- the QR code that Nextcloud shows after you make an app password
/** Reads the text of that QR code: nc://login/user:NAME&password:APP-PASSWORD&server:https://your.cloud
 *  Returns { server, user, pass }. It only reads text: nothing is sent anywhere, and nothing is stored here. */
export function parseNcLoginQr(text) {
  const m = /^nc:\/\/login\/([^\s]{1,2000})$/i.exec(String(text ?? '').trim());
  if (!m) throw new Error('qr_not_nextcloud');
  const got = {};
  for (const part of m[1].split('&')) {
    const i = part.indexOf(':'); if (i < 1) continue;
    const k = part.slice(0, i); if (k !== 'user' && k !== 'password' && k !== 'server') continue;
    let v = part.slice(i + 1); try { v = decodeURIComponent(v); } catch { /* keep as is */ }
    got[k] = v;
  }
  if (!got.user || !got.password || !got.server) throw new Error('qr_not_nextcloud');
  if (!/^https:\/\//i.test(got.server)) throw new Error('cloud_https');
  try { new URL(got.server); } catch { throw new Error('cloud_url'); }
  return { server: got.server.replace(/\/+$/, ''), user: got.user, pass: got.password };
}

// ---------------------------------------------------------------- Dropbox (OAuth with PKCE; the app only sees its own App folder)
const DBX_KEY = 'asp-phone-dbx';   // sessionStorage: the one-time verifier, only during the sign-in round trip
export async function dropboxStart(appKey, redirect) {
  const ver = b64url(crypto.getRandomValues(new Uint8Array(48))), state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const chal = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(ver))));
  try { sessionStorage.setItem(DBX_KEY, JSON.stringify({ ver, state })); } catch { throw new Error('cloud_storage'); }
  const q = new URLSearchParams({ client_id: appKey, response_type: 'code', code_challenge: chal, code_challenge_method: 'S256', redirect_uri: redirect, state, token_access_type: 'online', scope: 'files.content.read files.content.write' });
  return 'https://www.dropbox.com/oauth2/authorize?' + q;
}
export async function dropboxFinish(appKey, redirect, code, state) {
  let st; try { st = JSON.parse(sessionStorage.getItem(DBX_KEY) || 'null'); sessionStorage.removeItem(DBX_KEY); } catch { st = null; }
  if (!st || st.state !== state) throw new Error('cloud_auth');
  const res = await req('https://api.dropboxapi.com/oauth2/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, grant_type: 'authorization_code', code_verifier: st.ver, client_id: appKey, redirect_uri: redirect }) });
  const j = await res.json(); if (!j.access_token) throw new Error('cloud_auth');
  return dropbox(j.access_token);
}
export function dropbox(token) {
  const auth = { Authorization: 'Bearer ' + token };
  const arg = (o) => JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));   // header values must be plain ASCII
  return {
    name: 'Dropbox', where: 'the app folder',
    async list() {
      const out = []; let res = await req('https://api.dropboxapi.com/2/files/list_folder', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '' }) });
      for (let i = 0; i < 20; i++) {
        const j = await res.json();
        for (const e of j.entries ?? []) if (e['.tag'] === 'file' && SYNC_NAME_RE.test(e.name)) out.push({ name: e.name, mtime: Date.parse(e.server_modified) || 0, size: e.size ?? 0 });
        if (!j.has_more) break;
        res = await req('https://api.dropboxapi.com/2/files/list_folder/continue', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ cursor: j.cursor }) });
      }
      return out;
    },
    async read(name) { return (await req('https://content.dropboxapi.com/2/files/download', { method: 'POST', headers: { ...auth, 'Dropbox-API-Arg': arg({ path: '/' + name }) } })).text(); },
    async write(name, text) { await req('https://content.dropboxapi.com/2/files/upload', { method: 'POST', headers: { ...auth, 'Dropbox-API-Arg': arg({ path: '/' + name, mode: 'overwrite', mute: true }), 'Content-Type': 'application/octet-stream' }, body: text }); },
    async remove(name) { await req('https://api.dropboxapi.com/2/files/delete_v2', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: '/' + name }) }); },
  };
}
