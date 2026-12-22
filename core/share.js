// Sharing one event, one task or one day with someone who does not use this app, on any phone or computer.
// Built only on the Web Crypto API, so the same code runs in the desktop app and in the phone page. Nothing is uploaded: you get a file and send it yourself.
//   - locked page (.html): one file that opens in any web browser, asks for the password, then shows the text and the picture. AES-256-GCM, key from the password with PBKDF2-SHA256.
//   - PDF: an A4-wide page with the picture; with a password it is a standard AES-256 protected PDF that every PDF reader can open (Adobe, Chrome, Preview, iPhone Files, Android).
//   - plain text, plain picture, plain PDF and a calendar file (.ics) when you choose not to lock it.
const te = new TextEncoder();
const subtle = () => { const c = globalThis.crypto; if (!c?.subtle) throw new Error('no_webcrypto'); return c.subtle; };
const rnd = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, '0')).join('');
export const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => { const bin = atob(String(s)); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };

/** A password to read out to the other person: 12 characters from an alphabet without look-alikes, shown as XXXX-XXXX-XXXX. */
export function newPassword() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = '';
  for (const x of rnd(12)) s += A[x & 31];
  return s.match(/.{4}/g).join('-');
}
export const MIN_SHARE_PASSWORD = 8;
import { plainText } from './richtext.js';

// ---------------------------------------------------------------- the text version
/** items: [{ kind: 'event' | 'task', title, when, where, notes, state }] */
export function renderText({ heading, items }) {
  const out = [];
  if (heading) out.push(heading, '='.repeat(Math.min(60, [...heading].length)), '');
  for (const it of items) {
    out.push((it.kind === 'task' ? '[ ] ' + plainText(it.title) : it.title));
    if (it.when) out.push('When: ' + it.when);
    if (it.where) out.push('Where: ' + it.where);
    if (it.notes) out.push('', plainText(it.notes));
    out.push('');
  }
  return out.join('\n').trim() + '\n';
}

// ---------------------------------------------------------------- the locked page
const PAGE = (payload) => `<!doctype html>
<html lang="en" dir="auto"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light dark">
<title>Locked message</title>
<style>body{font:17px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;padding:24px;display:flex;justify-content:center}main{max-width:620px;width:100%}h1{font-size:22px}input,button{font:inherit;padding:10px 14px;border-radius:8px;border:1px solid #888}button{cursor:pointer;background:#1b6652;color:#fff;border-color:#1b6652}input{width:min(100%,320px)}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;border:1px solid #8886;border-radius:10px;padding:14px}img{max-width:100%;border:1px solid #8886;border-radius:10px}.err{color:#b3261e;font-weight:600}.row{display:flex;gap:10px;flex-wrap:wrap;margin:12px 0}small{opacity:.7}@media print{form,.row{display:none}}</style></head>
<body><main><div id="lock"><h1>&#128274; This message is locked</h1><p>Type the password you were given. It is checked inside this page, on your own device. Nothing is sent anywhere.</p>
<form id="f"><input id="pw" type="password" autocomplete="off" autocapitalize="characters" placeholder="Password" aria-label="Password"> <button type="submit">Open</button></form><p id="err" class="err" role="alert"></p>
<noscript><p class="err">This page needs JavaScript. If you are on an iPhone, open the file in Safari (Share, then Open in Safari) instead of the Mail preview, or ask for a PDF.</p></noscript></div><div id="out" hidden></div>
<p><small>Made with Adim Starting Point. This file is encrypted (AES-256-GCM).</small></p></main>
<script>
var D=${JSON.stringify(payload)};
function b(s){return Uint8Array.from(atob(s),function(c){return c.charCodeAt(0)})}
document.getElementById('f').addEventListener('submit',async function(e){e.preventDefault();var er=document.getElementById('err');er.textContent='';
try{var pw=document.getElementById('pw').value.normalize('NFKC').trim();var km=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveKey']);
var k=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:b(D.s),iterations:D.i},km,{name:'AES-GCM',length:256},false,['decrypt']);
var o=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:b(D.v)},k,b(D.c))));
var out=document.getElementById('out');document.getElementById('lock').hidden=true;out.hidden=false;
var h=document.createElement('h1');h.textContent=o.heading||'Message';out.append(h);
var p=document.createElement('pre');p.textContent=o.text||'';out.append(p);
if(o.png){var img=document.createElement('img');img.alt='';img.src='data:image/png;base64,'+o.png;out.append(img);
var r=document.createElement('div');r.className='row';var a=document.createElement('a');a.href=img.src;a.download='message.png';a.textContent='Save the picture';a.style.cssText='padding:10px 14px;border:1px solid #1b6652;border-radius:8px';
var pb=document.createElement('button');pb.type='button';pb.textContent='Print';pb.onclick=function(){window.print()};r.append(a,pb);out.append(r)}
}catch(x){er.textContent='That password is not right, or this browser cannot open locked files.'}});
</script></body></html>
`;
/** Locks {heading, text, png (base64, optional)} with the password and returns the HTML of the locked page. */
export async function lockedPage(content, password) {
  const salt = rnd(16), iv = rnd(12), iter = 600000;
  const base = await subtle().importKey('raw', te.encode(String(password).normalize('NFKC').trim()), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(content))));
  return PAGE({ s: b64(salt), v: b64(iv), c: b64(ct), i: iter });
}

// ---------------------------------------------------------------- PDF (one page, one picture), optionally with AES-256 password protection (PDF 2.0, revision 6)
const sha = async (alg, d) => new Uint8Array(await subtle().digest(alg, d));
async function cbc(keyBytes, iv, data, pad) {                  // AES-CBC; without padding the extra block that Web Crypto adds is cut off again
  const k = await subtle().importKey('raw', keyBytes, 'AES-CBC', false, ['encrypt']);
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, k, data));
  return pad ? out : out.slice(0, data.length);
}
/** The "hash 2.B" of ISO 32000-2 (the password hash of revision 6). */
async function hash2B(pw, salt, udata) {
  let k = await sha('SHA-256', cat(pw, salt, udata)), e = new Uint8Array(1);
  for (let i = 0; i < 64 || e[e.length - 1] > i - 32; i++) {
    const one = cat(pw, k, udata), k1 = new Uint8Array(one.length * 64); for (let j = 0; j < 64; j++) k1.set(one, j * one.length);
    e = await cbc(k.slice(0, 16), k.slice(16, 32), k1, false);
    let s = 0; for (let j = 0; j < 16; j++) s += e[j];
    k = await sha(['SHA-256', 'SHA-384', 'SHA-512'][s % 3], e);
  }
  return k.slice(0, 32);
}
async function makeEncryption(password) {
  const zero = new Uint8Array(16), pw = te.encode(String(password).normalize('NFKC')).slice(0, 127), fk = rnd(32), empty = new Uint8Array(0);
  const vs = rnd(8), ks = rnd(8), U = cat(await hash2B(pw, vs, empty), vs, ks), UE = await cbc(await hash2B(pw, ks, empty), zero, fk, false);
  const owner = rnd(16), ovs = rnd(8), oks = rnd(8);                                // nobody needs the owner password: it only has to exist
  const O = cat(await hash2B(owner, ovs, U), ovs, oks), OE = await cbc(await hash2B(owner, oks, U), zero, fk, false);
  const perms = await cbc(fk, zero, cat(new Uint8Array([0xfc, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x54, 0x61, 0x64, 0x62]), rnd(4)), false);   // P = -4 (everything allowed), 'T', 'adb', random
  const key = await subtle().importKey('raw', fk, 'AES-CBC', false, ['encrypt']);
  const dict = `<< /Filter /Standard /V 5 /R 6 /Length 256 /P -4 /CF << /StdCF << /AuthEvent /DocOpen /CFM /AESV3 /Length 32 >> >> /StmF /StdCF /StrF /StdCF /O <${hex(O)}> /U <${hex(U)}> /OE <${hex(OE)}> /UE <${hex(UE)}> /Perms <${hex(perms)}> /EncryptMetadata true >>`;
  return { dict, stream: async (data) => { const iv = rnd(16); return cat(iv, new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, key, data))); } };
}
/** A one-page PDF showing a JPEG picture across the page width. With `password` it is encrypted. Returns the bytes. */
export async function makePdf({ jpeg, w, h, password = null }) {
  if (!(jpeg instanceof Uint8Array) || !(w > 0) || !(h > 0)) throw new Error('bad_picture');
  const W = 595.28, H = Math.round((W * h / w) * 100) / 100;
  const enc = password ? await makeEncryption(password) : null;
  const content = te.encode(`q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q\n`);
  const parts = [], offs = []; let pos = 0;
  const put = (u) => { parts.push(u); pos += u.length; };
  put(cat(te.encode('%PDF-2.0\n%'), new Uint8Array([0xe2, 0xe3, 0xcf, 0xd3]), te.encode('\n')));
  const obj = async (n, dict, stream) => {
    offs[n] = pos;
    if (!stream) { put(te.encode(`${n} 0 obj\n${dict}\nendobj\n`)); return; }
    const data = enc ? await enc.stream(stream) : stream;
    put(te.encode(`${n} 0 obj\n${dict.replace('LEN', String(data.length))}\nstream\n`)); put(data); put(te.encode('\nendstream\nendobj\n'));
  };
  await obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  await obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  await obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`);
  await obj(4, '<< /Length LEN >>', content);
  await obj(5, `<< /Type /XObject /Subtype /Image /Width ${Math.round(w)} /Height ${Math.round(h)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length LEN >>`, jpeg);
  if (enc) await obj(6, enc.dict);
  const xref = pos, n = enc ? 7 : 6;
  let x = `xref\n0 ${n}\n0000000000 65535 f \n`; for (let i = 1; i < n; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  const id = hex(rnd(16));
  put(te.encode(x + `trailer\n<< /Size ${n} /Root 1 0 R${enc ? ' /Encrypt 6 0 R' : ''} /ID [<${id}> <${id}>] >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}

// ---------------------------------------------------------------- one entry point
const stamp = (now) => new Date(now).toISOString().slice(0, 10);
/**
 * Makes the file to send. Returns { filename, mime, base64 } (or { content } for text).
 * format: 'pdf' | 'png' | 'txt' | 'ics'.  password: null for no lock.
 * With a password, 'png' and 'txt' both become the locked page (.html), which holds the text and the picture; 'pdf' becomes a protected PDF; 'ics' cannot be locked.
 */
/** A file name made of the title: letters and digits of any language, joined with dashes. */
export const slug = (s) => [...String(s ?? '').normalize('NFKC')].map((c) => /[\p{L}\p{N}]/u.test(c) ? c : ' ').join('').trim().split(/\s+/).join('-').slice(0, 40).replace(/-+$/, '');
export async function buildShare({ format, password = null, heading = '', items = [], png = null, jpeg = null, w = 0, h = 0, ics = '', now = Date.now(), name: nameHint = '' }) {
  const text = renderText({ heading, items }), name = (slug(nameHint) || 'calendar-share') + '-' + stamp(now);
  if (password != null && String(password).trim().length < MIN_SHARE_PASSWORD) throw new Error('share_password_short');
  if (format === 'ics') { if (password != null) throw new Error('share_ics_locked'); return { filename: name + '.ics', mime: 'text/calendar', content: ics }; }
  if (password != null && (format === 'png' || format === 'txt')) return { filename: name + '-locked.html', mime: 'text/html', content: await lockedPage({ heading, text: renderText({ heading: '', items }), png: png || null }, password) };
  if (format === 'txt') return { filename: name + '.txt', mime: 'text/plain', content: text };
  if (format === 'png') { if (!png) throw new Error('bad_picture'); return { filename: name + '.png', mime: 'image/png', base64: png }; }
  if (format === 'pdf') { if (!jpeg) throw new Error('bad_picture'); const bytes = await makePdf({ jpeg: unb64(jpeg), w, h, password }); return { filename: name + (password != null ? '-locked' : '') + '.pdf', mime: 'application/pdf', base64: b64(bytes) }; }
  throw new Error('bad_format');
}
