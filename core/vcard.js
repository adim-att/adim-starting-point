// Reads a contacts file (.vcf, "vCard") that YOU choose. From each card only the name, the first email address and the first phone number are kept.
// Photos, addresses, birthdays, notes and everything else in the file are ignored. Pure: no files, no network.

const unescapeV = (s) => s.replace(/\\([nN,;\\])/g, (_m, c) => (c === 'n' || c === 'N' ? ' ' : c));
function qp(s) {                                                   // quoted-printable (old vCard 2.1 files), read as UTF-8
  const bytes = []; for (let i = 0; i < s.length; i++) { if (s[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(...new TextEncoder().encode(s[i])); }
  try { return new TextDecoder('utf-8', { fatal: false }).decode(Uint8Array.from(bytes)); } catch { return s; }
}

export function parseVcf(text, max = 200) {
  let t = String(text ?? '').slice(0, 5_000_000).replace(/\r\n?/g, '\n');
  t = t.replace(/\n[ \t]/g, '');                                   // folded lines: a line that starts with a space continues the one above
  t = t.replace(/(^|\n)([^\n]*QUOTED-PRINTABLE[^\n]*?)=\n/gi, '$1$2');   // old soft line breaks
  const out = [];
  for (const card of t.split(/^BEGIN:VCARD/im).slice(1)) {
    if (out.length >= max) break;
    let fn = '', n = '', email = '', tel = '';
    for (const line of card.split('\n')) {
      const i = line.indexOf(':'); if (i < 1) continue;
      const head = line.slice(0, i), params = head.split(';'), prop = params[0].split('.').pop().toUpperCase();
      let val = line.slice(i + 1);
      if (/ENCODING=QUOTED-PRINTABLE/i.test(head)) val = qp(val);
      if (prop === 'FN' && !fn) fn = unescapeV(val).trim();
      else if (prop === 'N' && !n) { const [fam = '', giv = ''] = val.split(';').map((x) => unescapeV(x).trim()); n = [giv, fam].filter(Boolean).join(' '); }
      else if (prop === 'EMAIL' && !email) email = unescapeV(val).trim();
      else if (prop === 'TEL' && !tel) tel = unescapeV(val).trim();
    }
    const name = (fn || n).replace(/\s+/g, ' ').slice(0, 80); if (!name) continue;
    out.push({ name, reach: [email, tel].filter(Boolean).join(' · ').slice(0, 200) });
  }
  return out;
}
