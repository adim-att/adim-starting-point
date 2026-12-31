// Group Mode: the signed action log and the rules. PURE: no files, no network, no clock. It takes the action files that are in a group folder and
// computes, the same way on every computer, who the members are, what the constitution says, which proposals passed, and who did which task.
//
//   * Every action is one small JSON file, signed by its author (Ed25519). The content is encrypted under the group's key ("epoch key").
//   * Files list what their author had seen (deps), so there is a deterministic order: oldest dependency first, ties broken by the file's hash.
//   * THE KEY PROPERTY: the same set of files, in any order of arrival, gives the same state on every computer (tests shuffle them).
//   * Anything that is not signed, not from a member, not in order, or not readable is not applied. A bad file can only be rejected, never crash the app.
import { canon, sha256hex, memberId, fingerprint, signBytes, verifyBytes, isKey32, canonB64, sealJson, openJson, wrapFor, unwrapFor, b64, unb64, newKey, randomHex } from './group-crypto.js';

export const FORMAT = 2;            // 0.12.0 writes format 2. It still reads format 1 files (0.11.0). An older app rejects format 2 files, and says so, instead of showing a different record.
export const FORMATS = [1, 2];
export const LIM = { file: 131072, members: 50, ops: 20000, proposals: 2000, tasks: 1000, notes: 2000, deps: 64, text: 1000, task: 300, name: 40, purpose: 2000, guidelines: 8000, resources: 4000, exit: 3000, roles: 10,
  clauses: 60, clause: 600, matrix: 12, domain: 60, want: 600, redlines: 5, redline: 200, duty: 400, supportNote: 140, supports: 200, resourceWhat: 120, resourceItems: 300, cases: 200, caseText: 500, notice: 280, notices: 2,
  details: 2000, items: 20, item: 200, links: 5, link: 500, files: 5, fileBytes: 49152, citations: 500, offers: 50 };
const HEX32 = /^[0-9a-f]{32}$/, HEX64 = /^[0-9a-f]{64}$/;
export const RULE_KINDS = ['majority', 'twothirds', 'unanimity', 'role'];
export const DECISIONS = ['amend', 'add', 'remove', 'role', 'task'];       // always present in a constitution
export const EXTRA_DECISIONS = ['notice'];                                  // present only when the constitution names them (0.12.0: the notice board)
export const PROPOSAL_KINDS = ['amend', 'add', 'remove', 'role', 'notice', 'unnotice'];
export const TOPICS = ['rule', 'speech', 'privacy', 'safety', 'resources', 'other'];
export const MATRIX_HOW = ['steward', 'unanimous', 'majority', 'specialist'];
export const MARKERS = ['veryHigh', 'high', 'ongoing', 'today'];            // the same priority labels as the Board
export const SUPPORT_CATS = ['practical', 'time', 'company', 'resources', 'decision', 'other'];
export const RESOURCE_KINDS = ['time', 'money', 'housing', 'tools', 'labor', 'other'];
export const CASE_STEPS = ['review', 'mediate', 'resolved', 'exit'];
export const FILE_TYPES = ['text/plain', 'text/markdown', 'text/csv', 'application/pdf', 'image/png', 'image/jpeg'];
export const CHOICES = ['yes', 'no', 'abstain'];

/** Which types are encrypted, and which extra header fields each may carry. The few plain types carry only keys, hashes or wrapped keys: nothing a reader of the folder should not see. */
export const TYPES = {
  'group.create':     { enc: true,  extra: ['pub', 'wrap'] },
  'member.invite':    { enc: true,  extra: [] },
  'member.join':      { enc: false, extra: ['pub'] },
  'member.leave':     { enc: true,  extra: [] },
  'key.grant':        { enc: false, extra: ['to', 'wrap'] },
  'epoch.rotate':     { enc: false, extra: ['wraps'] },
  'proposal.create':  { enc: true,  extra: [] },
  'proposal.withdraw': { enc: true, extra: [] },
  'vote.cast':        { enc: true,  extra: [] },
  'task.create':      { enc: true,  extra: [] },
  'task.claim':       { enc: true,  extra: [] },
  'task.done':        { enc: true,  extra: [] },
  'task.signoff':     { enc: true,  extra: [] },
  'note.add':         { enc: true,  extra: [] },
  'checkpoint':       { enc: true,  extra: [] },
  // 0.12.0
  'task.edit':        { enc: true,  extra: [] },
  'task.item':        { enc: true,  extra: [] },
  'task.attach':      { enc: true,  extra: [] },
  'clause.confirm':   { enc: true,  extra: [] },
  'clause.cite':      { enc: true,  extra: [] },
  'card.set':         { enc: true,  extra: [] },
  'support.add':      { enc: true,  extra: [] },
  'support.offer':    { enc: true,  extra: [] },
  'support.close':    { enc: true,  extra: [] },
  'resource.add':     { enc: true,  extra: [] },
  'resource.close':   { enc: true,  extra: [] },
  'case.open':        { enc: true,  extra: [] },
  'case.step':        { enc: true,  extra: [] },
  'notice.post':      { enc: true,  extra: [] },
  'notice.retire':    { enc: true,  extra: [] },
};

// ---------------------------------------------------------------- text helpers
const TYPES_V2 = ['task.edit', 'task.item', 'task.attach', 'clause.confirm', 'clause.cite', 'card.set', 'support.add', 'support.offer', 'support.close', 'resource.add', 'resource.close', 'case.open', 'case.step', 'notice.post', 'notice.retire'];
const str = (v, max) => (typeof v === 'string' ? v.normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max) : null);
const isRole = (s) => typeof s === 'string' && /^[a-z0-9-]{1,20}$/.test(s);

// ---------------------------------------------------------------- the constitution
const cleanRule = (r, roles) => {
  if (!r || typeof r !== 'object' || !RULE_KINDS.includes(r.kind)) return null;
  const out = { kind: r.kind };
  if (r.kind === 'role') { if (!isRole(r.role) || !roles.some((x) => x.id === r.role)) return null; out.role = r.role; }
  if (r.turnout !== undefined && r.turnout !== null) { if (!Number.isInteger(r.turnout) || r.turnout < 0 || r.turnout > 100) return null; out.turnout = r.turnout; } else out.turnout = 0;
  return out;
};
/** Returns the cleaned constitution, or null when it is not valid. A constitution is plain text and a fixed set of decision rules: there is no scripting. */
export function cleanConstitution(c) {
  if (!c || typeof c !== 'object') return null;
  const roles = [];
  if (Array.isArray(c.roles)) {
    if (c.roles.length > LIM.roles) return null;
    for (const r of c.roles) { if (!r || !isRole(r.id) || roles.some((x) => x.id === r.id)) return null; const name = str(r.name, LIM.name)?.trim(); if (!name) return null; roles.push({ id: r.id, name }); }
  } else if (c.roles !== undefined) return null;
  const decisions = {};
  for (const k of DECISIONS) { const r = cleanRule(c.decisions?.[k] ?? { kind: 'majority' }, roles); if (!r) return null; decisions[k] = r; }
  for (const k of EXTRA_DECISIONS) if (c.decisions?.[k] !== undefined) { const r = cleanRule(c.decisions[k], roles); if (!r) return null; decisions[k] = r; }
  const out = { purpose: str(c.purpose ?? '', LIM.purpose), guidelines: str(c.guidelines ?? '', LIM.guidelines), resources: str(c.resources ?? '', LIM.resources), exit: str(c.exit ?? '', LIM.exit), roles, decisions };
  if (out.purpose === null || out.guidelines === null || out.resources === null || out.exit === null) return null;
  if (!out.purpose.trim()) return null;      // a group must say what it is for
  // 0.12.0, each only present when used, so a constitution made by 0.11.0 keeps exactly the same hash
  if (c.clauses !== undefined) {
    if (!Array.isArray(c.clauses) || c.clauses.length > LIM.clauses) return null;
    const ids = new Set(), list = [];
    for (const x of c.clauses) {
      if (!x || typeof x.id !== 'string' || !/^CL-\d{3}$/.test(x.id) || ids.has(x.id) || !TOPICS.includes(x.topic ?? 'rule')) return null; ids.add(x.id);
      const text = str(x.text, LIM.clause)?.trim(); if (!text) return null; list.push({ id: x.id, topic: x.topic ?? 'rule', text });
    }
    out.clauses = list;
  }
  if (c.matrix !== undefined) {
    if (!Array.isArray(c.matrix) || c.matrix.length > LIM.matrix) return null;
    const list = [];
    for (const x of c.matrix) {
      const domain = str(x?.domain, LIM.domain)?.trim(); if (!domain || !MATRIX_HOW.includes(x.how)) return null;
      const row = { domain, how: x.how };
      if (x.how === 'steward' || x.how === 'specialist') { if (!isRole(x.role) || !roles.some((r) => r.id === x.role)) return null; row.role = x.role; }
      list.push(row);
    }
    out.matrix = list;
  }
  if (c.steward !== undefined && c.steward !== null) { if (!isRole(c.steward) || !roles.some((r) => r.id === c.steward)) return null; out.steward = c.steward; }
  return out;
}
export const constitutionHash = (c) => sha256hex(canon(c));
export const defaultConstitution = (purpose = '') => ({ purpose, guidelines: '', resources: '', exit: '', roles: [], decisions: Object.fromEntries(DECISIONS.map((k) => [k, { kind: 'majority', turnout: 0 }])) });

// ---------------------------------------------------------------- the rules: who needs to agree
/** `eligible`: [{mid, role}] who may decide. `votes`: Map mid -> 'yes'|'no'|'abstain'. Pure arithmetic, no clock. */
export function evalRule(rule, eligible, votes) {
  const pool = rule.kind === 'role' ? eligible.filter((m) => m.role === rule.role) : eligible;
  const N = pool.length;
  let yes = 0, no = 0, abstain = 0;
  for (const m of pool) { const v = votes.get(m.mid); if (v === 'yes') yes++; else if (v === 'no') no++; else if (v === 'abstain') abstain++; }
  const cast = yes + no + abstain;
  const need = rule.kind === 'majority' || rule.kind === 'role' ? Math.floor(N / 2) + 1 : rule.kind === 'twothirds' ? Math.ceil((2 * N) / 3) : N;
  const turnoutNeed = Math.ceil((N * (rule.turnout ?? 0)) / 100);
  let status = 'open';
  if (N === 0) status = 'fail';
  else if (yes >= need && cast >= turnoutNeed) status = 'pass';
  else if (yes + (N - cast) < need) status = 'fail';
  return { status, yes, no, abstain, cast, size: N, need, turnoutNeed };
}

// ---------------------------------------------------------------- building and reading one action
const headerKeys = ['v', 'gid', 'author', 'seq', 'prev', 'deps', 'epoch', 'type', 'enc', 't', 'body', 'box', 'pub', 'wrap', 'wraps', 'to', 'sig'];
const aadOf = (o) => canon({ gid: o.gid, author: o.author, seq: o.seq, epoch: o.epoch, type: o.type });
export const wrapInfo = (gid, author, seq, to) => `${gid}|${author}|${seq}|${to}`;
export const opHash = (op) => sha256hex(canon(op));
const unsigned = (op) => { const { sig, ...rest } = op; return rest; };

/** Make a signed action. `identity` = {sign:{priv}, ...}. `key` = the epoch key (Buffer) for encrypted types. `x` = {pub, wrap, wraps, to}. */
export function buildOp({ identity, gid, author, seq, prev = null, deps = [], epoch, type, body, key = null, x = {}, t }) {
  const spec = TYPES[type]; if (!spec) throw new Error('bad_type');
  const op = { v: FORMAT, gid, author, seq, prev, deps: [...deps].sort(), epoch, type, enc: spec.enc, t: String(t) };
  if (spec.enc) { if (!key) throw new Error('no_key'); op.box = sealJson(key, body, aadOf(op)); } else op.body = body;
  for (const k of spec.extra) if (x[k] !== undefined) op[k] = x[k];
  op.sig = signBytes(identity.sign.priv, canon(unsigned(op)));
  return op;
}

const cleanWrap = (w) => (w && typeof w === 'object' && isKey32(w.e) && canonB64(w.iv) && w.iv.length <= 32 && canonB64(w.ct) && w.ct.length <= 4096 && canonB64(w.tag) && w.tag.length <= 32 ? { e: w.e, iv: w.iv, ct: w.ct, tag: w.tag } : null);
const cleanPub = (p) => (p && typeof p === 'object' && isKey32(p.sign) && isKey32(p.enc) ? { sign: p.sign, enc: p.enc } : null);

/** Strict reading of a file's text. Returns the action or null. Unknown fields, wrong types or sizes: rejected. */
export function parseOp(text) {
  try {
    if (typeof text !== 'string' || text.length > LIM.file) return null;
    const j = JSON.parse(text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
    for (const k of Object.keys(j)) if (!headerKeys.includes(k)) return null;
    const spec = TYPES[j.type]; if (!spec || !FORMATS.includes(j.v) || j.enc !== spec.enc) return null;
    if (j.v === 1 && TYPES_V2.includes(j.type)) return null;   // format 1 files only have the 0.11.0 types
    if (!HEX32.test(j.gid) || !HEX32.test(j.author)) return null;
    if (!Number.isInteger(j.seq) || j.seq < 1 || j.seq > 1e6 || !Number.isInteger(j.epoch) || j.epoch < 1 || j.epoch > 1e4) return null;
    if (!(j.prev === null || HEX64.test(j.prev)) || (j.seq === 1) !== (j.prev === null)) return null;
    if (!Array.isArray(j.deps) || j.deps.length > LIM.deps || !j.deps.every((d) => HEX64.test(d)) || new Set(j.deps).size !== j.deps.length) return null;
    if (typeof j.t !== 'string' || j.t.length > 30 || !canonB64(j.sig) || j.sig.length > 100) return null;
    const op = { v: j.v, gid: j.gid, author: j.author, seq: j.seq, prev: j.prev, deps: [...j.deps].sort(), epoch: j.epoch, type: j.type, enc: j.enc, t: j.t, sig: j.sig };
    if (spec.enc) { const b = j.box; if (!b || typeof b !== 'object' || !canonB64(b.iv) || b.iv.length > 32 || !canonB64(b.tag) || b.tag.length > 32 || !canonB64(b.ct) || b.ct.length > LIM.file) return null; op.box = { iv: b.iv, ct: b.ct, tag: b.tag }; if (j.body !== undefined) return null; }
    else { if (!j.body || typeof j.body !== 'object' || Array.isArray(j.body) || j.box !== undefined) return null; op.body = j.body; }
    for (const k of ['pub', 'wrap', 'wraps', 'to']) if (j[k] !== undefined && !spec.extra.includes(k)) return null;
    for (const k of spec.extra) {
      if (k === 'pub') { if (j.pub === undefined) return null; const p = cleanPub(j.pub); if (!p) return null; op.pub = p; }
      if (k === 'wrap') { if (j.wrap === undefined) return null; const w = cleanWrap(j.wrap); if (!w) return null; op.wrap = w; }
      if (k === 'to') { if (!HEX32.test(j.to)) return null; op.to = j.to; }
      if (k === 'wraps') {
        if (!j.wraps || typeof j.wraps !== 'object' || Array.isArray(j.wraps)) return null; const ks = Object.keys(j.wraps);
        if (ks.length < 1 || ks.length > LIM.members) return null; op.wraps = {};
        for (const m of ks) { if (!HEX32.test(m)) return null; const w = cleanWrap(j.wraps[m]); if (!w) return null; op.wraps[m] = w; }
      }
    }
    if (op.type === 'member.join') {
      const b = op.body, keys = Object.keys(b);
      if (!HEX64.test(b.chash)) return null;
      if (op.v === 1) { if (keys.length !== 1) return null; }
      else if (keys.length !== 2 || b.adult !== true) return null;       // format 2: "I am 18 or older" is part of the signed join
    }
    else if (!spec.enc) { if (Object.keys(op.body).length) return null; }
    return op;
  } catch { return null; }
}

// ---------------------------------------------------------------- the content of each action, after decryption
const hex64 = (s) => (typeof s === 'string' && HEX64.test(s) ? s : null);

/** The first bytes must fit the declared type, and text must be plain UTF-8. The app never opens or runs an attachment: it can only be saved. */
export function fileLooksRight(mime, buf) {
  if (mime === 'application/pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-';
  if (mime === 'image/png') return buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  try { const t = new TextDecoder('utf-8', { fatal: true }).decode(buf); return !t.includes('\u0000'); } catch { return false; }
}
export const FILE_EXT = { 'text/plain': 'txt', 'text/markdown': 'md', 'text/csv': 'csv', 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' };
const cleanFileName = (n) => { const x = str(n, 80)?.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim(); return x && x.length <= 80 ? x : null; };
/** The optional extras of a task: details (multi-line, with the same little formatting language as the Board), a priority label, sub-items and links. null when something is wrong. */
function cleanTaskExtras(b) {
  const out = {};
  if (b.details !== undefined) { const d = str(b.details, LIM.details); if (d === null) return null; out.details = d; }
  if (b.marker !== undefined) { if (b.marker !== null && !MARKERS.includes(b.marker)) return null; out.marker = b.marker; }
  if (b.items !== undefined) { if (!Array.isArray(b.items) || b.items.length > LIM.items) return null; out.items = []; for (const x of b.items) { const t = str(typeof x === 'string' ? x : x?.t, LIM.item)?.trim(); if (!t) return null; out.items.push(t); } }
  if (b.links !== undefined) { if (!Array.isArray(b.links) || b.links.length > LIM.links) return null; out.links = []; for (const u of b.links) { const t = str(u, LIM.link)?.trim(); if (!t || !/^https:\/\/[^\s<>"]+$/.test(t)) return null; out.links.push(t); } }
  return out;
}
function cleanBody(type, b, v = FORMAT) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return null;
  switch (type) {
    case 'group.create': { const c = cleanConstitution(b.constitution); const name = str(b.name, LIM.name)?.trim(); if (v >= 2 && b.adults !== true) return null; return c && name ? { name, label: str(b.label ?? '', LIM.name)?.trim() ?? '', constitution: c, adults: v >= 2 } : null; }
    case 'member.invite': return isKey32(b.sign) && isKey32(b.enc) && (b.role === null || isRole(b.role)) ? { sign: b.sign, enc: b.enc, role: b.role, label: str(b.label ?? '', LIM.name)?.trim() ?? '' } : null;
    case 'member.leave': return {};
    case 'proposal.create': {
      if (!PROPOSAL_KINDS.includes(b.kind) || !b.payload || typeof b.payload !== 'object') return null; const p = b.payload, why = str(b.why ?? '', LIM.text);
      if (why === null) return null;
      if (b.kind === 'amend') { const c = cleanConstitution(p.constitution), base = hex64(b.base); return c && base ? { kind: 'amend', why, base, payload: { constitution: c } } : null; }
      if (b.kind === 'add') return isKey32(p.sign) && isKey32(p.enc) && (p.role === null || isRole(p.role)) ? { kind: 'add', why, payload: { sign: p.sign, enc: p.enc, role: p.role, label: str(p.label ?? '', LIM.name)?.trim() ?? '' } } : null;
      if (b.kind === 'remove') return HEX32.test(p.mid) ? { kind: 'remove', why, payload: { mid: p.mid } } : null;
      if (b.kind === 'role') return HEX32.test(p.mid) && (p.role === null || isRole(p.role)) ? { kind: 'role', why, payload: { mid: p.mid, role: p.role } } : null;
      if (b.kind === 'notice') { const text = str(p.text, LIM.notice)?.trim(); return text ? { kind: 'notice', why, payload: { text } } : null; }
      if (b.kind === 'unnotice') return hex64(p.n) ? { kind: 'unnotice', why, payload: { n: p.n } } : null;
      return null;
    }
    case 'proposal.withdraw': return hex64(b.p) ? { p: b.p } : null;
    case 'vote.cast': return hex64(b.p) && CHOICES.includes(b.choice) ? { p: b.p, choice: b.choice } : null;
    case 'task.create': { const text = str(b.text, LIM.task)?.trim(); if (!text) return null; const x = cleanTaskExtras(b); return x ? { text, ...x } : null; }
    case 'task.edit': { if (!hex64(b.task) || !b.patch || typeof b.patch !== 'object') return null; const patch = {}; if (b.patch.text !== undefined) { const t = str(b.patch.text, LIM.task)?.trim(); if (!t) return null; patch.text = t; } const x = cleanTaskExtras(b.patch); if (!x) return null; return { task: b.task, patch: { ...patch, ...x } }; }
    case 'task.item': return hex64(b.task) && Number.isInteger(b.i) && b.i >= 0 && b.i < LIM.items && typeof b.done === 'boolean' ? { task: b.task, i: b.i, done: b.done } : null;
    case 'task.attach': {
      const name = cleanFileName(b.name); if (!hex64(b.task) || !name || !FILE_TYPES.includes(b.mime) || typeof b.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.data)) return null;
      const buf = Buffer.from(b.data, 'base64'), size = buf.length; if (!size || size > LIM.fileBytes || !fileLooksRight(b.mime, buf)) return null; return { task: b.task, name, mime: b.mime, data: b.data, size };
    }
    case 'clause.confirm': return /^CL-\d{3}$/.test(b.cl) && hex64(b.h) && ['confirmed', 'dissenting'].includes(b.status) ? { cl: b.cl, h: b.h, status: b.status } : null;
    case 'clause.cite': { const text = str(b.text ?? '', LIM.caseText); return /^CL-\d{3}$/.test(b.cl) && hex64(b.h) && text !== null ? { cl: b.cl, h: b.h, text } : null; }
    case 'card.set': {
      if (b.kind === 'intent') {
        const want = str(b.want ?? '', LIM.want), give = str(b.give ?? '', LIM.want); if (want === null || give === null || !Array.isArray(b.red ?? []) || (b.red ?? []).length > LIM.redlines) return null;
        const red = []; for (const r of b.red ?? []) { const t = str(r, LIM.redline)?.trim(); if (!t) return null; red.push(t); }
        return { kind: 'intent', want, give, red };
      }
      if (b.kind === 'duty') { const f = ['domain', 'duty', 'authority', 'bounds'].map((k) => str(b[k] ?? '', k === 'domain' ? LIM.domain : LIM.duty)); if (f.some((x) => x === null)) return null; return { kind: 'duty', domain: f[0].trim(), duty: f[1], authority: f[2], bounds: f[3] }; }
      return null;
    }
    case 'support.add': { const note = str(b.note ?? '', LIM.supportNote); return SUPPORT_CATS.includes(b.cat) && note !== null ? { cat: b.cat, note } : null; }
    case 'support.offer': { const note = str(b.note ?? '', LIM.supportNote); return hex64(b.s) && note !== null ? { s: b.s, note } : null; }
    case 'support.close': return hex64(b.s) ? { s: b.s } : null;
    case 'resource.add': { const what = str(b.what, LIM.resourceWhat)?.trim(); return what && RESOURCE_KINDS.includes(b.kind) && ['offer', 'need'].includes(b.dir) && ['all', 'some'].includes(b.access ?? 'all') ? { kind: b.kind, dir: b.dir, what, access: b.access ?? 'all' } : null; }
    case 'resource.close': return hex64(b.r) ? { r: b.r } : null;
    case 'case.open': {
      const text = str(b.text, LIM.caseText)?.trim(); const ref = b.ref; if (!text || !ref || typeof ref !== 'object') return null;
      if (ref.type === 'clause') return /^CL-\d{3}$/.test(ref.id) && hex64(ref.h) ? { text, ref: { type: 'clause', id: ref.id, h: ref.h } } : null;
      if (ref.type === 'redline') return HEX32.test(ref.mid) && Number.isInteger(ref.i) && ref.i >= 0 && ref.i < LIM.redlines ? { text, ref: { type: 'redline', mid: ref.mid, i: ref.i } } : null;
      return null;
    }
    case 'case.step': { const note = str(b.note ?? '', LIM.caseText), until = b.until === undefined || b.until === null ? null : (/^\d{4}-\d{2}-\d{2}$/.test(b.until) ? b.until : false), med = b.mediator ?? null;
      return hex64(b.case) && CASE_STEPS.includes(b.step) && note !== null && until !== false && (med === null || HEX32.test(med)) ? { case: b.case, step: b.step, note, until, mediator: med } : null; }
    case 'notice.post': { const text = str(b.text, LIM.notice)?.trim(); return text ? { text } : null; }
    case 'notice.retire': return hex64(b.n) ? { n: b.n } : null;
    case 'task.claim': return hex64(b.task) ? { task: b.task } : null;
    case 'task.done': { const note = str(b.note ?? '', LIM.text); return hex64(b.task) && note !== null ? { task: b.task, note } : null; }
    case 'task.signoff': return hex64(b.task) ? { task: b.task } : null;
    case 'note.add': { const text = str(b.text, LIM.text)?.trim(); return text ? { text } : null; }
    case 'checkpoint': {
      if (!b.heads || typeof b.heads !== 'object' || Array.isArray(b.heads)) return null; const ks = Object.keys(b.heads); if (ks.length > LIM.members) return null; const heads = {};
      for (const m of ks) { const h = b.heads[m]; if (!HEX32.test(m) || !h || !Number.isInteger(h.seq) || h.seq < 1 || !hex64(h.hash)) return null; heads[m] = { seq: h.seq, hash: h.hash }; }
      return { heads };
    }
    default: return null;
  }
}

/** The writer's own check, before a file is made: what is not valid would only be ignored by every reader. */
export const checkBody = (type, body) => !!cleanBody(type, body);

// ---------------------------------------------------------------- the fold
class Heap { // smallest hash first
  constructor() { this.a = []; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p] <= a[i]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() { const a = this.a; const top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { let l = 2 * i + 1, r = l + 1, m = i; if (l < a.length && a[l] < a[m]) m = l; if (r < a.length && a[r] < a[m]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
  get size() { return this.a.length; }
}

/**
 * Compute the state of a group.
 *   texts : the text of every action file found in the folder (any order)
 *   me    : { identity, mid } of this computer's member (so the encrypted parts can be opened), or null for a view without keys
 *   gid   : the group id the folder claims to be (files with another gid are ignored)
 * Returns { state, internal } — `state` is plain data for the window, `internal` has what the writer needs (heads, keys).
 */
export function foldGroup(texts, { me = null, gid } = {}) {
  const parsed = new Map(); let rejected = 0;
  for (const text of texts.slice(0, LIM.ops + 1000)) {
    const op = parseOp(text); if (!op || op.gid !== gid) { rejected++; continue; }
    const h = opHash(op); if (!parsed.has(h)) parsed.set(h, op);
    if (parsed.size >= LIM.ops) break;
  }

  // 1. keys that were handed to me (candidates: a wrong one simply fails to open anything)
  const cand = new Map(); // epoch -> [{ key: Buffer, src: hash }]
  const addKey = (epoch, key, src) => { if (!cand.has(epoch)) cand.set(epoch, []); cand.get(epoch).push({ key, src }); };
  if (me) for (const [h, op] of parsed) {
    const grab = (w, to) => { const v = unwrapFor(me.identity.enc.priv, w, wrapInfo(op.gid, op.author, op.seq, to)); if (v && v.keys && typeof v.keys === 'object') for (const [e, k] of Object.entries(v.keys)) { const n = Number(e); if (Number.isInteger(n) && n >= 1 && isKey32(k)) addKey(n, unb64(k), h); } };
    if (op.type === 'group.create' && op.wrap && op.author === me.mid) grab(op.wrap, me.mid);
    else if (op.type === 'key.grant' && op.to === me.mid) grab(op.wrap, me.mid);
    else if (op.type === 'epoch.rotate' && op.wraps?.[me.mid]) grab(op.wraps[me.mid], me.mid);
  }

  // 2. the order: dependencies first, ties by hash
  const missingOrBad = new Set(); // ops that wait for something that is not here
  const present = new Set(parsed.keys());
  const depsOf = (op) => (op.prev ? [op.prev, ...op.deps.filter((d) => d !== op.prev)] : op.deps);
  const waiting = new Set();
  for (let changed = true; changed;) { changed = false; for (const [h, op] of parsed) if (!waiting.has(h) && depsOf(op).some((d) => !present.has(d) || waiting.has(d))) { waiting.add(h); changed = true; } }
  const kids = new Map(), indeg = new Map(); const heap = new Heap();
  for (const [h, op] of parsed) { if (waiting.has(h)) continue; const ds = depsOf(op); indeg.set(h, ds.length); for (const d of ds) { if (!kids.has(d)) kids.set(d, []); kids.get(d).push(h); } if (!ds.length) heap.push(h); }
  const order = []; while (heap.size) { const h = heap.pop(); order.push(h); for (const k of kids.get(h) ?? []) { const n = indeg.get(k) - 1; indeg.set(k, n); if (n === 0) heap.push(k); } }

  // 3. apply, one action at a time
  const S = { gid, created: false, name: '', constitution: null, chash: null, founder: null, known: new Map(), members: new Map(), invited: new Map(), epoch: 0, epochSrc: new Map(),
    rotationNeeded: false, proposals: new Map(), tasks: new Map(), notes: [], activity: [], lastSeq: new Map(), lastHash: new Map(), forks: new Set(), bad: new Set(),
    applied: [], ignored: [], unreadable: [], grants: new Map(), checkpoints: new Map(), index: new Map(),
    adults: false, curT: '', clauseMeta: new Map(), clauseHist: new Set(), amendments: [], confirms: new Map(), citations: [], intents: new Map(), duties: new Map(),
    supports: new Map(), resources: new Map(), cases: new Map(), notices: new Map(), fileData: new Map() };
  const clauseHash = (c) => sha256hex(canon({ id: c.id, topic: c.topic, text: c.text }));
  const adoptClauses = (clauses, amId) => {
    const next = new Map();
    for (const c of clauses ?? []) { const h = clauseHash(c), old = S.clauseMeta.get(c.id); next.set(c.id, old && old.h === h ? old : { h, since: S.curT, amId }); S.clauseHist.add(`${c.id}:${h}`); }
    S.clauseMeta = next; for (const id of [...S.confirms.keys()]) if (!next.has(id)) S.confirms.delete(id);
  };
  const note = (h, op, kind, extra = {}) => S.activity.push({ h, type: op.type, author: op.author, t: op.t, kind, ...extra });
  const ignore = (h, op, why) => { S.ignored.push({ h, type: op.type, author: op.author, why }); };
  const members = () => [...S.members.values()];
  const eligibleFor = (P) => members().filter((m) => P.electorate.includes(m.mid)).map((m) => ({ mid: m.mid, role: m.role }));
  const ruleOf = (kind) => S.constitution.decisions[kind] ?? { kind: 'majority', turnout: 0 };

  function applyPassed(P) {
    const kind = P.kind;
    if (kind === 'amend') { if (P.base !== S.chash) { P.status = 'conflicted'; return; }
      const before = S.chash, oldMeta = new Map(S.clauseMeta);
      S.constitution = P.payload.constitution; S.chash = constitutionHash(S.constitution); P.status = 'applied';
      for (const m of S.members.values()) if (m.role && !S.constitution.roles.some((r) => r.id === m.role)) m.role = null;
      const amId = `AM-${String(S.amendments.length + 1).padStart(3, '0')}`; P.amId = amId; adoptClauses(S.constitution.clauses, amId);
      const changed = [...S.clauseMeta].filter(([id, m]) => !oldMeta.has(id) || oldMeta.get(id).h !== m.h).map(([id]) => id), removed = [...oldMeta.keys()].filter((id) => !S.clauseMeta.has(id));
      S.amendments.push({ id: amId, p: P.id, t: S.curT, before, after: S.chash, changed, removed }); return; }
    if (kind === 'notice') { if ([...S.notices.values()].filter((n) => n.active).length >= LIM.notices) { P.status = 'conflicted'; return; }
      S.notices.set(P.id, { id: P.id, text: P.payload.text, author: P.author, by: 'vote', t: S.curT, active: true }); P.status = 'applied'; return; }
    if (kind === 'unnotice') { const n = S.notices.get(P.payload.n); if (!n || !n.active) { P.status = 'conflicted'; return; } n.active = false; n.retired = S.curT; P.status = 'applied'; return; }
    if (kind === 'add') { const mid = memberId(P.payload.sign); if (S.members.has(mid) || S.invited.has(mid) || S.members.size >= LIM.members) { P.status = 'conflicted'; return; }
      if (P.payload.role && !S.constitution.roles.some((r) => r.id === P.payload.role)) { P.status = 'conflicted'; return; }
      S.invited.set(mid, { mid, sign: P.payload.sign, enc: P.payload.enc, role: P.payload.role, name: P.payload.label, by: P.id }); S.known.set(mid, { sign: P.payload.sign, enc: P.payload.enc }); P.status = 'applied'; return; }
    if (kind === 'remove') { if (!S.members.has(P.payload.mid)) { P.status = 'conflicted'; return; } S.members.delete(P.payload.mid); S.rotationNeeded = true; P.status = 'applied'; return; }
    if (kind === 'role') { const m = S.members.get(P.payload.mid); if (!m || (P.payload.role && !S.constitution.roles.some((r) => r.id === P.payload.role))) { P.status = 'conflicted'; return; } m.role = P.payload.role; P.status = 'applied'; }
  }
  /** After any vote or any change of members: decide every open proposal that can be decided. */
  function settle() {
    for (let again = true, guard = 0; again && guard < 50; guard++) {
      again = false;
      for (const P of S.proposals.values()) {
        if (P.status !== 'open') continue;
        const ev = evalRule(P.rule, eligibleFor(P), P.votes);
        if (ev.status === 'pass') { const before = S.members.size; applyPassed(P); if (S.members.size !== before || P.kind === 'amend' || P.kind === 'role' || P.kind === 'notice' || P.kind === 'unnotice') again = true; if (P.status === 'open') P.status = 'applied'; }
        else if (ev.status === 'fail') P.status = 'failed';
      }
    }
  }
  const taskEval = (T) => {
    const elig = members().filter((m) => m.mid !== T.claimedBy).map((m) => ({ mid: m.mid, role: m.role }));
    return evalRule(ruleOf('task'), elig, new Map(T.signoffs.map((m) => [m, 'yes'])));
  };

  for (const h of order) {
    const op = parsed.get(h), a = op.author; S.curT = op.t;
    // a dependency that was rejected makes this one rejected too
    if (depsOf(op).some((d) => S.bad.has(d))) { S.bad.add(h); ignore(h, op, 'depends_on_rejected'); continue; }
    // who is the author, and which key checks the signature
    let pub = null;
    if (op.type === 'group.create') {
      if (S.created) { S.bad.add(h); ignore(h, op, 'second_create'); continue; }
      const derived = sha256hex(canon({ sign: op.pub.sign, enc: op.pub.enc, nonce: op.t })).slice(0, 32);
      if (derived !== gid || memberId(op.pub.sign) !== a || op.seq !== 1 || op.epoch !== 1) { S.bad.add(h); ignore(h, op, 'bad_create'); continue; }
      pub = op.pub;
    } else if (op.type === 'member.join') {
      const inv = S.invited.get(a);
      if (!inv || op.pub.sign !== inv.sign || op.pub.enc !== inv.enc || memberId(op.pub.sign) !== a) { S.bad.add(h); ignore(h, op, 'not_invited'); continue; }
      pub = op.pub;
    } else pub = S.known.get(a) ?? null;
    if (!pub) { S.bad.add(h); ignore(h, op, 'unknown_author'); continue; }
    if (!verifyBytes(pub.sign, canon(unsigned(op)), op.sig)) { S.bad.add(h); ignore(h, op, 'bad_signature'); continue; }
    // the author's own chain: seq 1, 2, 3 ... each pointing at the one before
    const last = S.lastSeq.get(a) ?? 0;
    if (op.seq <= last) { S.forks.add(a); S.bad.add(h); ignore(h, op, 'fork'); continue; }
    if (op.seq !== last + 1 || op.prev !== (S.lastHash.get(a) ?? null)) { S.bad.add(h); ignore(h, op, 'broken_chain'); continue; }
    S.lastSeq.set(a, op.seq); S.lastHash.set(a, h);
    // can I read it
    let body = op.body;
    if (op.enc) {
      const list = cand.get(op.epoch) ?? []; body = null;
      for (const c of list) { const v = openJson(c.key, op.box, aadOf(op)); if (v) { body = v; break; } }
      if (!body) { S.unreadable.push({ h, type: op.type, author: a }); continue; }
      body = cleanBody(op.type, body, op.v); if (!body) { ignore(h, op, 'bad_content'); continue; }
    }
    // the rules for each kind of action
    const isMember = S.members.has(a);
    if (op.type === 'group.create') {
      S.created = true; S.founder = a; S.name = body.name; S.constitution = body.constitution; S.chash = constitutionHash(body.constitution); S.epoch = 1; S.epochSrc.set(1, h); S.adults = !!body.adults; adoptClauses(body.constitution.clauses, null);
      S.known.set(a, { sign: op.pub.sign, enc: op.pub.enc }); S.members.set(a, { mid: a, sign: op.pub.sign, enc: op.pub.enc, role: null, name: body.label, joinedAt: h });
      S.applied.push(h); note(h, op, 'created'); continue;
    }
    if (!S.created) { ignore(h, op, 'no_group'); continue; }
    if (op.type === 'member.join') {
      const inv = S.invited.get(a);
      if (op.body.chash !== S.chash) { ignore(h, op, 'stale_constitution'); continue; }
      if (S.members.size >= LIM.members) { ignore(h, op, 'group_full'); continue; }
      S.invited.delete(a); S.members.set(a, { mid: a, sign: inv.sign, enc: inv.enc, role: inv.role, name: inv.name, joinedAt: h }); S.applied.push(h); note(h, op, 'joined'); settle(); continue;
    }
    if (!isMember) { ignore(h, op, 'not_a_member'); continue; }
    if (op.epoch > S.epoch && op.type !== 'epoch.rotate') { ignore(h, op, 'future_epoch'); continue; }
    switch (op.type) {
      case 'member.invite': {
        if (S.members.size !== 1) { ignore(h, op, 'invite_needs_vote'); break; }
        const mid = memberId(body.sign); if (S.members.has(mid) || S.invited.has(mid) || (body.role && !S.constitution.roles.some((r) => r.id === body.role))) { ignore(h, op, 'bad_invite'); break; }
        S.invited.set(mid, { mid, sign: body.sign, enc: body.enc, role: body.role, name: body.label, by: h }); S.known.set(mid, { sign: body.sign, enc: body.enc }); S.applied.push(h); note(h, op, 'invited', { target: mid }); break;
      }
      case 'key.grant': {
        if (!S.members.has(op.to) && !S.invited.has(op.to)) { ignore(h, op, 'grant_to_stranger'); break; }
        if (!S.grants.has(op.to)) S.grants.set(op.to, []); S.grants.get(op.to).push({ h, by: a }); S.applied.push(h); break;
      }
      case 'member.leave': { S.members.delete(a); S.rotationNeeded = true; S.applied.push(h); note(h, op, 'left'); settle(); break; }
      case 'epoch.rotate': {
        if (op.epoch !== S.epoch + 1) { ignore(h, op, 'bad_epoch'); break; }
        if (Object.keys(op.wraps).some((m) => !S.members.has(m))) { ignore(h, op, 'wrap_for_non_member'); break; }
        S.epoch = op.epoch; S.epochSrc.set(op.epoch, h); S.rotationNeeded = false; S.applied.push(h); note(h, op, 'rotated', { epoch: op.epoch }); break;
      }
      case 'proposal.create': {
        if (S.proposals.size >= LIM.proposals) { ignore(h, op, 'too_many'); break; }
        if (body.kind === 'remove' && !S.members.has(body.payload.mid)) { ignore(h, op, 'bad_target'); break; }
        if (body.kind === 'role' && !S.members.has(body.payload.mid)) { ignore(h, op, 'bad_target'); break; }
        if (body.kind === 'add' && (S.members.has(memberId(body.payload.sign)) || S.invited.has(memberId(body.payload.sign)))) { ignore(h, op, 'already_in'); break; }
        if (body.kind === 'unnotice' && !S.notices.get(body.payload.n)?.active) { ignore(h, op, 'bad_target'); break; }
        const P = { id: h, kind: body.kind, author: a, why: body.why, base: body.base ?? null, payload: body.payload, rule: ruleOf(body.kind), electorate: members().map((m) => m.mid), votes: new Map(), status: 'open', t: op.t };
        S.proposals.set(h, P); S.applied.push(h); note(h, op, 'proposed', { kind: P.kind, p: h }); settle(); break;
      }
      case 'proposal.withdraw': {
        const P = S.proposals.get(body.p); if (!P || P.author !== a || P.status !== 'open') { ignore(h, op, 'cannot_withdraw'); break; }
        P.status = 'withdrawn'; S.applied.push(h); note(h, op, 'withdrawn', { p: P.id }); break;
      }
      case 'vote.cast': {
        const P = S.proposals.get(body.p);
        if (!P || P.status !== 'open' || !P.electorate.includes(a) || P.votes.has(a)) { ignore(h, op, 'cannot_vote'); break; }
        P.votes.set(a, body.choice); S.applied.push(h); note(h, op, 'voted', { p: P.id, choice: body.choice }); settle(); break;
      }
      case 'task.create': {
        if (S.tasks.size >= LIM.tasks) { ignore(h, op, 'too_many'); break; }
        S.tasks.set(h, { id: h, text: body.text, details: body.details ?? '', marker: body.marker ?? null, items: (body.items ?? []).map((t) => ({ t, d: false })), links: body.links ?? [], files: [], author: a, claimedBy: null, status: 'open', doneNote: '', signoffs: [], t: op.t }); S.applied.push(h); note(h, op, 'task_created', { task: h }); break;
      }
      case 'task.claim': {
        const T = S.tasks.get(body.task); if (!T || T.status !== 'open' || (T.claimedBy && S.members.has(T.claimedBy))) { ignore(h, op, 'cannot_claim'); break; }
        T.claimedBy = a; S.applied.push(h); note(h, op, 'task_claimed', { task: T.id }); break;
      }
      case 'task.done': {
        const T = S.tasks.get(body.task); if (!T || T.claimedBy !== a || T.status !== 'open') { ignore(h, op, 'cannot_finish'); break; }
        T.status = 'done'; T.doneNote = body.note; S.applied.push(h); note(h, op, 'task_done', { task: T.id });
        if (taskEval(T).status === 'pass') T.status = 'accepted'; break;
      }
      case 'task.signoff': {
        const T = S.tasks.get(body.task); if (!T || T.status !== 'done' || a === T.claimedBy || T.signoffs.includes(a)) { ignore(h, op, 'cannot_signoff'); break; }
        T.signoffs.push(a); S.applied.push(h); note(h, op, 'task_signed', { task: T.id }); if (taskEval(T).status === 'pass') { T.status = 'accepted'; note(h, op, 'task_accepted', { task: T.id }); } break;
      }
      case 'task.edit': {
        const T = S.tasks.get(body.task); if (!T || T.status === 'accepted' || (a !== T.author && a !== T.claimedBy)) { ignore(h, op, 'cannot_edit'); break; }
        const q = body.patch; if (q.text !== undefined) T.text = q.text; if (q.details !== undefined) T.details = q.details; if (q.marker !== undefined) T.marker = q.marker; if (q.links !== undefined) T.links = q.links;
        if (q.items !== undefined) T.items = q.items.map((t, i) => ({ t, d: !!T.items[i]?.d }));
        S.applied.push(h); note(h, op, 'task_edited', { task: T.id }); break;
      }
      case 'task.item': {
        const T = S.tasks.get(body.task); if (!T || !T.items[body.i] || T.status === 'accepted' || (a !== T.author && a !== T.claimedBy)) { ignore(h, op, 'cannot_edit'); break; }
        T.items[body.i].d = body.done; S.applied.push(h); break;
      }
      case 'task.attach': {
        const T = S.tasks.get(body.task); if (!T || T.status === 'accepted' || (a !== T.author && a !== T.claimedBy) || T.files.length >= LIM.files) { ignore(h, op, 'cannot_attach'); break; }
        T.files.push({ id: h, name: `${body.name.replace(/\.[A-Za-z0-9]{1,6}$/, '').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 60) || 'file'}.${FILE_EXT[body.mime]}`, mime: body.mime, size: body.size, by: a }); S.fileData.set(h, body.data); S.applied.push(h); note(h, op, 'task_file', { task: T.id }); break;
      }
      case 'clause.confirm': {
        const m = S.clauseMeta.get(body.cl); if (!m || m.h !== body.h) { ignore(h, op, 'stale_clause'); break; }
        if (!S.confirms.has(body.cl)) S.confirms.set(body.cl, new Map()); S.confirms.get(body.cl).set(a, { status: body.status, t: op.t, ch: body.h }); S.applied.push(h); note(h, op, body.status === 'confirmed' ? 'clause_confirmed' : 'clause_dissent', { cl: body.cl }); break;
      }
      case 'clause.cite': {
        if (!S.clauseHist.has(`${body.cl}:${body.h}`) || S.citations.length >= LIM.citations) { ignore(h, op, 'bad_citation'); break; }
        S.citations.push({ id: h, cl: body.cl, h: body.h, author: a, text: body.text, t: op.t }); S.applied.push(h); note(h, op, 'cited', { cl: body.cl, text: body.text }); break;
      }
      case 'card.set': {
        const rec = { ...body, t: op.t, id: h }; delete rec.kind; (body.kind === 'intent' ? S.intents : S.duties).set(a, rec); S.applied.push(h); note(h, op, body.kind === 'intent' ? 'card_intent' : 'card_duty'); break;
      }
      case 'support.add': {
        if (S.supports.size >= LIM.supports) { ignore(h, op, 'too_many'); break; }
        S.supports.set(h, { id: h, author: a, cat: body.cat, note: body.note, t: op.t, open: true, offers: [] }); S.applied.push(h); note(h, op, 'support_asked', { s: h }); break;
      }
      case 'support.offer': {
        const X = S.supports.get(body.s); if (!X || !X.open || X.author === a || X.offers.some((o) => o.by === a) || X.offers.length >= LIM.offers) { ignore(h, op, 'cannot_offer'); break; }
        X.offers.push({ by: a, note: body.note, t: op.t }); S.applied.push(h); note(h, op, 'support_offered', { s: X.id }); break;
      }
      case 'support.close': {
        const X = S.supports.get(body.s); if (!X || !X.open || X.author !== a) { ignore(h, op, 'cannot_close'); break; }
        X.open = false; X.closedT = op.t; S.applied.push(h); note(h, op, 'support_closed', { s: X.id }); break;
      }
      case 'resource.add': {
        if (S.resources.size >= LIM.resourceItems) { ignore(h, op, 'too_many'); break; }
        S.resources.set(h, { id: h, author: a, ...body, t: op.t, open: true }); S.applied.push(h); note(h, op, 'resource_added', { r: h }); break;
      }
      case 'resource.close': {
        const X = S.resources.get(body.r); if (!X || !X.open || X.author !== a) { ignore(h, op, 'cannot_close'); break; }
        X.open = false; S.applied.push(h); break;
      }
      case 'case.open': {
        if (S.cases.size >= LIM.cases) { ignore(h, op, 'too_many'); break; }
        const r = body.ref; if (r.type === 'clause' ? !S.clauseHist.has(`${r.id}:${r.h}`) : !S.intents.get(r.mid)?.red?.[r.i]) { ignore(h, op, 'bad_reference'); break; }
        S.cases.set(h, { id: h, ref: r, text: body.text, opener: a, t: op.t, status: 'open', steps: [] }); S.applied.push(h); note(h, op, 'case_opened', { c: h }); break;
      }
      case 'case.step': {
        const C = S.cases.get(body.case); if (!C || ['resolved', 'exit'].includes(C.status) || (['resolved', 'exit'].includes(body.step) && C.opener !== a) || (body.mediator && !S.members.has(body.mediator))) { ignore(h, op, 'cannot_step'); break; }
        C.steps.push({ step: body.step, note: body.note, until: body.until, mediator: body.mediator, by: a, t: op.t }); C.status = body.step; S.applied.push(h); note(h, op, 'case_step', { c: C.id, step: body.step }); break;
      }
      case 'notice.post': {
        const st = S.constitution.steward; if (!st || S.members.get(a)?.role !== st) { ignore(h, op, 'not_steward'); break; }
        if ([...S.notices.values()].filter((n) => n.active).length >= LIM.notices) { ignore(h, op, 'notice_limit'); break; }
        S.notices.set(h, { id: h, text: body.text, author: a, by: 'steward', t: op.t, active: true }); S.applied.push(h); note(h, op, 'notice_posted', { n: h }); break;
      }
      case 'notice.retire': {
        const n = S.notices.get(body.n); const st = S.constitution.steward;
        if (!n || !n.active || !(n.author === a || (st && S.members.get(a)?.role === st))) { ignore(h, op, 'cannot_retire'); break; }
        n.active = false; n.retired = op.t; S.applied.push(h); note(h, op, 'notice_retired', { n: n.id }); break;
      }
      case 'note.add': { if (S.notes.length >= LIM.notes) { ignore(h, op, 'too_many'); break; } S.notes.push({ h, author: a, text: body.text, t: op.t }); S.applied.push(h); note(h, op, 'note', { text: body.text }); break; }
      case 'checkpoint': { S.checkpoints.set(a, { heads: body.heads, h }); S.applied.push(h); break; }
      default: ignore(h, op, 'unknown');
    }
  }

  return finish(S, { parsed, waiting, rejected, cand, me, order });
}

function finish(S, { parsed, waiting, rejected, cand, me }) {
  S.lastAt = S.activity.at(-1)?.t ?? null;
  const members = [...S.members.values()].sort((x, y) => (x.mid < y.mid ? -1 : 1));
  const heads = {}; for (const [m, seq] of S.lastSeq) heads[m] = { seq, hash: S.lastHash.get(m) };
  const warnings = [];
  if (waiting.size) warnings.push({ kind: 'waiting', n: waiting.size });
  if (rejected) warnings.push({ kind: 'rejected_files', n: rejected });
  for (const m of S.forks) warnings.push({ kind: 'fork', mid: m });
  const bad = S.ignored.filter((x) => ['bad_signature', 'unknown_author', 'bad_create', 'broken_chain', 'not_invited'].includes(x.why)); if (bad.length) warnings.push({ kind: 'invalid', n: bad.length });
  if (S.unreadable.length) warnings.push({ kind: 'unreadable', n: S.unreadable.length });
  if (S.rotationNeeded) warnings.push({ kind: 'rotation_needed' });
  // other members' checkpoints tell us what they had seen: if we have less, files are missing or were held back
  const meMid = me?.mid ?? null; const missing = [];
  for (const [cm, cp] of S.checkpoints) for (const [m, hd] of Object.entries(cp.heads)) {
    if (m === cm) continue; const mine = heads[m]; const mySeq = mine?.seq ?? 0;
    if (hd.seq > mySeq) missing.push({ by: cm, of: m, seen: hd.seq, have: mySeq });
    else if (hd.seq === mySeq && mine && mine.hash !== hd.hash) warnings.push({ kind: 'different_history', by: cm, of: m });
  }
  if (missing.length) warnings.push({ kind: 'missing', items: missing.slice(0, 20) });
  // which key can this computer write with now
  let writeKey = null; const src = S.epochSrc.get(S.epoch);
  if (S.epoch) { const list = cand.get(S.epoch) ?? []; writeKey = (list.find((c) => c.src === src) ?? list.find((c) => parsed.get(c.src)?.type === 'key.grant' && S.known.has(parsed.get(c.src).author)))?.key ?? null; }
  const keys = new Map(); for (const [e, list] of cand) { const pick = list.find((c) => c.src === S.epochSrc.get(e)) ?? list.find((c) => parsed.get(c.src)?.type === 'key.grant'); if (pick) keys.set(e, pick.key); }
  const mine = meMid ? S.members.get(meMid) ?? null : null, inv = meMid ? S.invited.get(meMid) ?? null : null;
  const proposals = [...S.proposals.values()].map((P) => {
    const fp = P.kind === 'add' ? fingerprint(P.payload.sign, P.payload.enc) : null;
    const ev = evalRule(P.rule, [...S.members.values()].filter((m) => P.electorate.includes(m.mid)).map((m) => ({ mid: m.mid, role: m.role })), P.votes);
    return { id: P.id, kind: P.kind, author: P.author, why: P.why, t: P.t, status: P.status, rule: P.rule, payload: P.payload, fp, votes: Object.fromEntries([...P.votes].sort()), yes: ev.yes, no: ev.no, abstain: ev.abstain, size: ev.size, need: ev.need, turnoutNeed: ev.turnoutNeed, electorate: P.electorate, base: P.base };
  });
  const tasks = [...S.tasks.values()].map((T) => ({ id: T.id, text: T.text, details: T.details, marker: T.marker, items: T.items.map((x) => ({ ...x })), links: [...T.links], files: T.files.map((f) => ({ ...f })), author: T.author, claimedBy: T.claimedBy, status: T.status, doneNote: T.doneNote, signoffs: [...T.signoffs], t: T.t }));
  const isMem = (m) => S.members.has(m);
  const clauses = (S.constitution?.clauses ?? []).map((c) => { const m = S.clauseMeta.get(c.id), cf = S.confirms.get(c.id) ?? new Map(); const by = {};
    for (const mm of S.members.values()) { const x = cf.get(mm.mid); by[mm.mid] = x && x.ch === m.h ? x.status : 'pending'; }
    const n = Object.values(by); return { id: c.id, topic: c.topic, text: c.text, h: m.h, since: m.since, amId: m.amId, by, confirmed: n.filter((x) => x === 'confirmed').length, dissenting: n.filter((x) => x === 'dissenting').length, pending: n.filter((x) => x === 'pending').length }; });
  const cards = { intents: [...S.intents].filter(([m]) => isMem(m)).map(([mid, c]) => ({ mid, ...c })), duties: [...S.duties].filter(([m]) => isMem(m)).map(([mid, c]) => ({ mid, ...c })) };
  const supports = [...S.supports.values()].map((x) => ({ ...x, offers: x.offers.map((o) => ({ ...o })) })), resources = [...S.resources.values()].map((x) => ({ ...x }));
  const cases = [...S.cases.values()].map((c) => ({ ...c, steps: c.steps.map((x) => ({ ...x })) })), notices = [...S.notices.values()].map((n) => ({ ...n }));
  const core = { chash: S.chash, epoch: S.epoch, members: members.map((m) => [m.mid, m.role]), invited: [...S.invited.keys()].sort(), proposals: proposals.map((p) => [p.id, p.status, p.votes]).sort(), tasks: tasks.map((t) => [t.id, t.status, t.claimedBy, [...t.signoffs].sort()]).sort(), applied: S.applied };
  if (S.applied.some((h) => parsed.get(h)?.v >= 2)) core.v2 = { clauses: clauses.map((c) => [c.id, c.h, c.by]), amendments: S.amendments.map((x) => x.id), cards: [cards.intents.map((c) => [c.mid, c.id]), cards.duties.map((c) => [c.mid, c.id])], supports: supports.map((x) => [x.id, x.open, x.offers.length]).sort(), resources: resources.map((x) => [x.id, x.open]).sort(), cases: cases.map((c) => [c.id, c.status, c.steps.length]).sort(), notices: notices.map((n) => [n.id, n.active]).sort(), items: tasks.map((t) => [t.id, t.items.map((i) => i.d), t.files.length, t.marker, t.text]).sort() };
  // what needs this member (live, not "unread")
  let todo = null;
  if (meMid && mine) {
    const vote = proposals.filter((P) => P.status === 'open' && P.electorate.includes(meMid) && !(meMid in P.votes)).map((P) => P.id);
    const sign = tasks.filter((t) => t.status === 'done' && t.claimedBy !== meMid && !t.signoffs.includes(meMid)).map((t) => t.id);
    const confirm = clauses.filter((c) => c.by[meMid] === 'pending').map((c) => c.id);
    todo = { vote, sign, confirm, n: vote.length + sign.length + confirm.length };
  }
  const state = {
    gid: S.gid, created: S.created, name: S.name, constitution: S.constitution, chash: S.chash, founder: S.founder, epoch: S.epoch,
    members: members.map((m) => ({ mid: m.mid, name: m.name || '', role: m.role, sign: m.sign, enc: m.enc, fingerprint: fingerprint(m.sign, m.enc), short: m.mid.slice(0, 8) })),
    invited: [...S.invited.values()].map((i) => ({ mid: i.mid, name: i.name || '', role: i.role, fingerprint: fingerprint(i.sign, i.enc), short: i.mid.slice(0, 8), granted: (S.grants.get(i.mid) ?? []).length > 0 })),
    adults: S.adults, clauses, amendments: S.amendments.map((x) => ({ ...x })), citations: S.citations.slice(-200), cards, supports, resources, cases, notices, todo,
    steward: S.constitution?.steward ?? null, matrix: S.constitution?.matrix ?? [],
    proposals, tasks, notes: S.notes, activity: S.activity.slice(-500), warnings, rotationNeeded: S.rotationNeeded,
    stateHash: sha256hex(canon(core)), counts: { applied: S.applied.length, ignored: S.ignored.length, unreadable: S.unreadable.length, waiting: waiting.size },
    me: meMid ? { mid: meMid, member: !!mine, role: mine?.role ?? null, invited: !!inv, canWrite: !!(mine && writeKey), needsKey: !!((mine || inv) && !writeKey) } : null,
  };
  return { state, internal: { fileData: S.fileData, heads, lastSeq: S.lastSeq, lastHash: S.lastHash, epoch: S.epoch, writeKey, keys, members: S.members, invited: S.invited, known: S.known, chash: S.chash, proposals: S.proposals, rotationNeeded: S.rotationNeeded, grants: S.grants, ignored: S.ignored, unreadable: S.unreadable } };
}

/** The numbers a new action by `mid` needs: its place in the author's own chain, and what it has seen from the others. */
export function nextOp(internal, mid) {
  const seq = (internal.lastSeq.get(mid) ?? 0) + 1, prev = internal.lastHash.get(mid) ?? null;
  const deps = []; for (const [m, hsh] of internal.lastHash) if (m !== mid) deps.push(hsh);
  return { seq, prev, deps: deps.slice(0, LIM.deps - 1) };
}
export { randomHex, newKey, wrapFor, memberId, fingerprint, canon, sha256hex, b64, unb64 };
