// The little formatting language of the app (the same one the to-do and note editors use):
//   **bold**  *italic*  ~~strike~~  [text](https://link)  `code`  ```code block```  and bare https:// links.
// This module turns that text into runs (for drawing a picture) or into plain words (for text files and calendar files).
// Pure functions, no DOM, so the desktop app and the phone page use exactly the same code.
const RT = /```[^\n`]*\n?([\s\S]*?)```|`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([\s\S]+?)\*\*|~~([\s\S]+?)~~|\*([^*\n]+?)\*|(https?:\/\/[^\s<>()]+)/;

/** Runs: [{ t, b?, i?, s?, code?, block?, link? }] */
export function richRuns(text, base = {}, depth = 0) {
  const out = []; let rest = String(text ?? '');
  while (rest) {
    const m = rest.match(RT);
    if (!m || depth > 4) { out.push({ ...base, t: rest }); break; }
    let used = m[0].length, before = rest.slice(0, m.index);
    if (m[1] !== undefined) {
      if (before.endsWith('\n')) before = before.slice(0, -1);
      if (before) out.push({ ...base, t: before });
      out.push({ ...base, t: m[1].replace(/\n$/, ''), block: true });
      if (rest[m.index + used] === '\n') used += 1;
    } else {
      if (before) out.push({ ...base, t: before });
      if (m[2] != null) out.push({ ...base, t: m[2], code: true });
      else if (m[4]) out.push({ ...base, t: m[3], link: m[4] });
      else if (m[5] != null) out.push(...richRuns(m[5], { ...base, b: true }, depth + 1));
      else if (m[6] != null) out.push(...richRuns(m[6], { ...base, s: true }, depth + 1));
      else if (m[7] != null) out.push(...richRuns(m[7], { ...base, i: true }, depth + 1));
      else { const url = m[8].replace(/[.,;:!?]+$/, ''); used -= m[8].length - url.length; out.push({ ...base, t: url, link: url }); }
    }
    rest = rest.slice(m.index + used);
  }
  return out;
}

/** The same text without the marks: "**Hi** [site](https://x.org)" becomes "Hi site (https://x.org)". */
export function plainText(text) {
  return richRuns(text).map((r) => r.block ? '\n' + r.t + '\n' : r.link && r.t !== r.link ? `${r.t} (${r.link})` : r.t).join('').replace(/\n{3,}/g, '\n\n').trim();
}
