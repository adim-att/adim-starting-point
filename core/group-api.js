// Group Mode: the writing side. PURE: it takes the texts of the files that are in the group folder and returns the text of ONE new file to add.
// The caller (group-store.js) does the reading and writing of files. Nothing here touches a disk or a clock (the caller passes `t`).
import { newIdentity, memberId, newKey, wrapFor, canon, sha256hex, b64, unb64 } from './group-crypto.js';
import { foldGroup, buildOp, nextOp, wrapInfo, cleanConstitution, opHash, checkBody, TYPES, LIM } from './group-log.js';

export const fileNameOf = (op) => `${String(op.seq).padStart(6, '0')}-${opHash(op).slice(0, 16)}.json`;
export const opText = (op) => JSON.stringify(op);
export const publicKeys = (identity) => ({ sign: identity.sign.pub, enc: identity.enc.pub });
export const midOf = (identity) => memberId(identity.sign.pub);

/** A brand new group. Returns the group id and the first action (the group's key for epoch 1 is wrapped to its founder). */
export function createGroup({ identity, name, constitution, label = '', t }) {
  const c = cleanConstitution(constitution); if (!c) throw new Error('bad_constitution');
  const nm = String(name ?? '').trim().slice(0, LIM.name); if (!nm) throw new Error('group_bad_name');
  const author = midOf(identity), pub = publicKeys(identity);
  const gid = sha256hex(canon({ sign: pub.sign, enc: pub.enc, nonce: String(t) })).slice(0, 32);
  const key = newKey();
  const wrap = wrapFor(pub.enc, { keys: { 1: b64(key) } }, wrapInfo(gid, author, 1, author));
  const op = buildOp({ identity, gid, author, seq: 1, prev: null, deps: [], epoch: 1, type: 'group.create', body: { name: nm, label: String(label ?? '').trim().slice(0, LIM.name), constitution: c, adults: true }, key, x: { pub, wrap }, t });
  return { gid, op, file: { name: fileNameOf(op), text: opText(op) } };
}

const me = (identity) => ({ identity, mid: midOf(identity) });

/** Build one new action for this member. Throws a short error code when the member cannot write now. */
export function makeOp({ texts, identity, gid, type, body, t, x = {} }) {
  if (TYPES[type]?.enc && type !== 'checkpoint' && !checkBody(type, body)) throw new Error('bad_input');
  const m = me(identity), { state, internal } = foldGroup(texts, { me: m, gid });
  if (!state.created) throw new Error('no_group');
  const isMember = state.members.some((p) => p.mid === m.mid);
  const needsKey = type === 'member.join' ? false : true;
  if (!isMember && type !== 'member.join') throw new Error('not_a_member');
  if (internal.rotationNeeded && type !== 'epoch.rotate' && type !== 'key.grant') throw new Error('rotation_needed');
  const spec = { epoch: internal.epoch, key: internal.writeKey };
  if (needsKey && !spec.key && type !== 'key.grant' && type !== 'epoch.rotate' && !['member.join'].includes(type)) throw new Error('no_key');
  const n = nextOp(internal, m.mid);
  const op = buildOp({ identity, gid, author: m.mid, seq: n.seq, prev: n.prev, deps: n.deps, epoch: spec.epoch, type, body, key: spec.key, x, t });
  return { op, file: { name: fileNameOf(op), text: opText(op) }, state, internal };
}

/** The very first member to join an invitation: plain, signed, and it names the constitution the person agreed to. */
export function joinOp({ texts, identity, gid, t }) {
  const m = me(identity), { state, internal } = foldGroup(texts, { me: m, gid });
  if (!state.created) throw new Error('no_group');
  if (!state.me.invited) throw new Error('not_invited');
  const n = nextOp(internal, m.mid);
  const op = buildOp({ identity, gid, author: m.mid, seq: n.seq, prev: n.prev, deps: n.deps, epoch: internal.epoch, type: 'member.join', body: { chash: state.chash, adult: true }, x: { pub: publicKeys(identity) }, t });
  return { op, file: { name: fileNameOf(op), text: opText(op) } };
}

/** Hand every key this member holds to somebody who was invited or accepted (so they can read). */
export function grantOp({ texts, identity, gid, to, t }) {
  const m = me(identity), { state, internal } = foldGroup(texts, { me: m, gid });
  const target = internal.known.get(to); if (!target) throw new Error('unknown_member');
  if (!state.members.some((p) => p.mid === m.mid)) throw new Error('not_a_member');
  if (!internal.keys.size) throw new Error('no_key');
  const keys = {}; for (const [e, k] of internal.keys) keys[e] = b64(k);
  const n = nextOp(internal, m.mid);
  const wrap = wrapFor(target.enc, { keys }, wrapInfo(gid, m.mid, n.seq, to));
  const op = buildOp({ identity, gid, author: m.mid, seq: n.seq, prev: n.prev, deps: n.deps, epoch: internal.epoch, type: 'key.grant', body: {}, x: { to, wrap }, t });
  return { op, file: { name: fileNameOf(op), text: opText(op) } };
}

/** After somebody left or was removed: a new group key that only the current members receive. */
export function rotateOp({ texts, identity, gid, t }) {
  const m = me(identity), { state, internal } = foldGroup(texts, { me: m, gid });
  if (!state.members.some((p) => p.mid === m.mid)) throw new Error('not_a_member');
  if (!internal.keys.size) throw new Error('no_key');
  const epoch = internal.epoch + 1, key = newKey(), n = nextOp(internal, m.mid), wraps = {};
  for (const p of state.members) wraps[p.mid] = wrapFor(p.enc, { keys: { [epoch]: b64(key) } }, wrapInfo(gid, m.mid, n.seq, p.mid));
  const op = buildOp({ identity, gid, author: m.mid, seq: n.seq, prev: n.prev, deps: n.deps, epoch, type: 'epoch.rotate', body: {}, x: { wraps }, t });
  return { op, file: { name: fileNameOf(op), text: opText(op) } };
}

/** What this member has seen, written down so that a member whose files are being held back becomes visible to the others. */
export function checkpointOp({ texts, identity, gid, t }) {
  const m = me(identity), { internal } = foldGroup(texts, { me: m, gid });
  const heads = {}; for (const [mid, h] of Object.entries(internal.heads)) if (mid !== m.mid) heads[mid] = h;
  return makeOp({ texts, identity, gid, type: 'checkpoint', body: { heads }, t });
}

/** A short code a new person sends to the founder to be invited: their public keys only. */
export function makeInviteRequest(identity, label = '') {
  return `ASPG1.${b64(Buffer.from(canon({ sign: identity.sign.pub, enc: identity.enc.pub, label: String(label).slice(0, 40) })))}`;
}
export function readInviteRequest(code) {
  try {
    const s = String(code).trim(); if (!s.startsWith('ASPG1.') || s.length > 400) return null;
    const j = JSON.parse(unb64(s.slice(6)).toString('utf8'));
    if (!j || typeof j.sign !== 'string' || typeof j.enc !== 'string') return null;
    if (unb64(j.sign).length !== 32 || unb64(j.enc).length !== 32) return null;
    return { sign: j.sign, enc: j.enc, label: typeof j.label === 'string' ? j.label.slice(0, 40) : '' };
  } catch { return null; }
}
export { newIdentity };
