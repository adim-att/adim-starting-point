// Reading from the internet, only what the user chose. Off by default.
//
// The rules this file keeps (the transparency page and NETWORK.md say the same):
//  * Only when the user has switched it on, and only when the user presses Refresh. Never in the background.
//  * Only https addresses the user typed. No sign-in details in the address. No addresses of this computer or of a home network.
//  * One GET request. It sends no cookies, no account, no data of the user, nothing from the user's lists. The other site sees the IP address and the program name.
//  * A redirect is NOT followed: the user is told, and can paste the final address. So a feed cannot send the program somewhere the user did not choose.
//  * Answers are limited in size and number. Everything in them is read as plain text: markup is thrown away, nothing is run, no picture is loaded.
//  * What comes back is kept in its own file, not in the user's data, not in backups, not in the phone file, and it is never given to an AI helper.
// No dependencies. The reader of the feed is small on purpose: RSS 2.0 and Atom, titles, links, dates and a short summary.

export const FEED_LIMITS = { sources: 10, maxBytes: 500_000, perSource: 30, total: 200, timeoutMs: 15000, minGapSec: 300, title: 200, summary: 400, name: 60 };
const DAY = 86400;

/** The address as it will be used, or throws Error('feed_bad_url' | 'feed_https' | 'feed_local' | 'feed_login'). */
export function cleanUrl(input) {
  let u; try { u = new URL(String(input ?? '').trim()); } catch { throw new Error('feed_bad_url'); }
  if (u.protocol !== 'https:') throw new Error('feed_https');
  if (u.username || u.password) throw new Error('feed_login');
  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host === 'localhost' || /\.(local|localhost|internal|lan|home|corp)$/.test(host) || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[')) throw new Error('feed_local');
  u.hash = '';
  const href = u.href; if (href.length > 400) throw new Error('feed_bad_url');
  return href;
}
export const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
  return ENT[e.toLowerCase()] ?? m;
});
const cdata = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_m, x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;'));   // text inside CDATA is not markup: make it plain first
/** Plain text of a piece of a feed: markup removed, entities read, spaces tidied, cut to n letters. */
export function plain(s, n) {
  let t = cdata(String(s ?? '').slice(0, 20000));                 // only the start of a long piece is read: a hostile feed cannot make this slow
  const strip = (x) => x.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<[^>]*>/g, ' ');   // script and style text goes with its tags
  t = strip(decode(t));                                          // entities first: some feeds carry their html escaped
  t = strip(decode(t.replace(/&(?!#?\w+;)/g, '&amp;')));
  t = t.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();   // control and direction-changing characters out
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
}
const tag = (block, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block); return m ? m[1] : ''; };
const safeLink = (s) => { try { const u = new URL(decode(String(s).replace(/<!\[CDATA\[|\]\]>/g, '')).trim()); if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password) return ''; u.hash = ''; return u.href.length <= 500 ? u.href : ''; } catch { return ''; } };

/** Reads RSS 2.0 or Atom. Returns [{title, link, ts, summary}]. Throws Error('feed_not_a_feed') when it finds nothing it can read. */
export function parseFeed(text, now = Date.now()) {
  const src = String(text ?? '').slice(0, FEED_LIMITS.maxBytes);
  if (/<!ENTITY/i.test(src)) throw new Error('feed_not_a_feed');             // no custom entities: nothing here expands them, and nothing should try
  const blocks = [], open = /<(item|entry)(?:\s[^>]*)?>/gi;
  for (let m; blocks.length < 100 && (m = open.exec(src));) {              // at most 100 entries; the end of each is searched forward once, so a feed full of unclosed tags stays fast
    const close = new RegExp('</' + m[1] + '>', 'gi'); close.lastIndex = open.lastIndex;
    const e = close.exec(src); if (!e) break;
    blocks.push({ kind: m[1].toLowerCase(), body: src.slice(open.lastIndex, e.index) }); open.lastIndex = e.index;
  }
  const out = [];
  for (const { kind, body } of blocks) {
    const title = plain(tag(body, 'title'), FEED_LIMITS.title); if (!title) continue;
    let link = '';
    if (kind === 'entry') {
      const links = [...body.matchAll(/<link\b([^>]*)>/gi)].map((m) => m[1]), alt = links.find((a) => /rel\s*=\s*["']alternate["']/i.test(a)) ?? links.find((a) => !/rel\s*=/i.test(a)) ?? links[0];
      const h = alt && /href\s*=\s*["']([^"']+)["']/i.exec(alt); link = h ? safeLink(h[1]) : '';
    } else link = safeLink(tag(body, 'link')) || safeLink(tag(body, 'guid'));
    const when = Date.parse(plain(tag(body, 'pubDate') || tag(body, 'published') || tag(body, 'updated') || tag(body, 'dc:date'), 60));
    const ts = Number.isFinite(when) && when > 0 && when < now + 2 * DAY * 1000 ? when : now;
    out.push({ title, link, ts, summary: plain(tag(body, 'description') || tag(body, 'summary') || tag(body, 'content'), FEED_LIMITS.summary) });
  }
  if (!out.length) throw new Error('feed_not_a_feed');
  return out;
}

/** Asks one address for its feed. fetchFn is the program's own fetch. Returns {items} or throws Error(code). Never follows a redirect. */
export async function fetchFeed(url, { fetchFn, version = '0', now = Date.now(), maxBytes = FEED_LIMITS.maxBytes, timeoutMs = FEED_LIMITS.timeoutMs } = {}) {
  const u = cleanUrl(url);
  let r;
  try {
    r = await fetchFn(u, { method: 'GET', redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { 'user-agent': `AdimStartingPoint/${version} (feed reader on the user's own computer)`, accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8' }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) { throw new Error(e?.name === 'TimeoutError' ? 'feed_timeout' : 'feed_offline'); }
  if (r.status >= 300 && r.status < 400) throw new Error('feed_redirect');
  if (!r.ok) throw new Error('feed_http_' + r.status);
  const len = Number(r.headers?.get?.('content-length')); if (Number.isFinite(len) && len > maxBytes) throw new Error('feed_too_big');
  let text = '';
  if (r.body?.getReader) {                                         // read in pieces and stop at the limit
    const rd = r.body.getReader(), dec = new TextDecoder('utf-8'); let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > maxBytes) { try { await rd.cancel(); } catch { /* ignore */ } throw new Error('feed_too_big'); } text += dec.decode(value, { stream: true }); }
    text += dec.decode();
  } else { text = await r.text(); if (text.length > maxBytes) throw new Error('feed_too_big'); }
  return { items: parseFeed(text, now).slice(0, FEED_LIMITS.perSource) };
}

/** The saved sources, cleaned. At most FEED_LIMITS.sources. */
export function cleanSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const sources = (Array.isArray(r.sources) ? r.sources : []).flatMap((s) => { try { if (typeof s?.id !== 'string' || !s.id) return []; return [{ id: s.id.slice(0, 20), url: cleanUrl(s.url), name: plain(s.name, FEED_LIMITS.name) || hostOf(s.url) }]; } catch { return []; } }).slice(0, FEED_LIMITS.sources);
  return { on: r.on === true, sources };
}
/** Puts new items in the list: newest first, no repeats (same source and link, or same source and title), a fixed number per source and in total. */
export function mergeItems(old, src, fresh, now) {
  const seen = new Set(), items = [];
  const key = (i) => i.src + '|' + (i.link || i.title);
  for (const i of [...fresh.map((x) => ({ ...x, src: src.id, id: Math.abs(hash(src.id + '|' + (x.link || x.title))).toString(36), seen: now })), ...old]) {
    const k = key(i); if (seen.has(k)) continue; seen.add(k); items.push(i);
  }
  items.sort((a, b) => b.ts - a.ts);
  const per = {}, out = [];
  for (const i of items) { per[i.src] = (per[i.src] ?? 0) + 1; if (per[i.src] <= FEED_LIMITS.perSource && out.length < FEED_LIMITS.total) out.push(i); }
  return out;
}
const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0; return h; };
