// Group Mode: the questions and actions the Groups screen can use. Desktop only (it reads and writes the group folder).
// Nothing here touches the network. The group folder is a normal folder that your own sync tool (Nextcloud, Syncthing, a USB stick) moves.
import { foldGroup, cleanConstitution, defaultConstitution, constitutionHash, LIM, FILE_EXT, fileLooksRight, FILE_TYPES } from './group-log.js';
import { createGroup, makeOp, joinOp, grantOp, rotateOp, checkpointOp, makeInviteRequest, readInviteRequest, publicKeys, midOf, newIdentity, fileNameOf, opText } from './group-api.js';
import { sealWithPassphrase, openWithPassphrase, fingerprint, memberId, canon } from './group-crypto.js';
import { cleanLabel, cleanIdentity } from './group-store.js';

const GID = /^[0-9a-f]{32}$/;
const iso = (ms) => new Date(ms).toISOString();

/**
 * gs: the group store. ready(): throws if the data is locked. canWrite(): throws if the license or the phone errand does not allow writing.
 * now(): the clock. (0.12.0: nothing is copied to the Board any more. "My view" keeps only a reference to a group task, in groups.json.)
 */
export function groupRpc({ gs, ready, canWrite, now = Date.now }) {
  const entry = (gid) => { ready(); if (!GID.test(String(gid))) throw new Error('bad_group'); const g = gs.load().groups[gid]; if (!g) throw new Error('bad_group'); return g; };
  const me = (g) => ({ identity: g.identity, mid: midOf(g.identity) });
  const read = (g) => { const { texts, skipped, reachable } = gs.readOps(g.folder); const f = foldGroup(texts, { me: me(g), gid: g.gid }); return { ...f, texts, skipped, reachable }; };
  const view = (g, r) => {
    const s = r.state, warnings = [...s.warnings]; if (r.skipped) warnings.push({ kind: 'skipped_files', n: r.skipped }); if (!r.reachable) warnings.push({ kind: 'folder_missing' });
    const act = s.activity, at = g.seen ? act.findIndex((a) => a.h === g.seen) : -1, fresh = (at >= 0 ? act.slice(at + 1) : act.slice(-100)).filter((a) => a.author !== s.me?.mid);
    return { ...s, warnings, folder: g.folder, label: g.label, myFingerprint: fingerprint(g.identity.sign.pub, g.identity.enc.pub), links: g.links ?? {}, unread: fresh.length, unreadItems: fresh.slice(-60).reverse(),
      limits: { text: LIM.text, task: LIM.task, name: LIM.name, members: LIM.members, details: LIM.details, items: LIM.items, links: LIM.links, files: LIM.files, fileBytes: LIM.fileBytes, notices: LIM.notices, clauses: LIM.clauses, redlines: LIM.redlines } };
  };
  const put = (g, f) => gs.writeOp(g.folder, f);
  const stamp = () => iso(now());
  const taskExtras = (a) => { const o = {}; for (const k of ['details', 'marker', 'items', 'links']) if (a[k] !== undefined) o[k] = a[k]; return o; };

  /** After a write: hand keys to people who were accepted, change the group key when someone left, and now and then say what this member has seen. */
  function maintain(g) {
    for (let guard = 0; guard < 8; guard++) {
      const r = read(g), s = r.state; const mine = s.members.find((m) => m.mid === s.me.mid); if (!mine || !r.internal.keys.size) return;
      if (r.internal.rotationNeeded) { put(g, rotateOp({ texts: r.texts, identity: g.identity, gid: g.gid, t: stamp() }).file); continue; }
      const need = s.invited.find((i) => !i.granted && !(r.internal.grants.get(i.mid) ?? []).some((x) => x.by === s.me.mid));
      if (need) { put(g, grantOp({ texts: r.texts, identity: g.identity, gid: g.gid, to: need.mid, t: stamp() }).file); continue; }
      const seq = r.internal.lastSeq.get(s.me.mid) ?? 0; if (seq > 0 && seq % 12 === 0 && !s.activity.some((a) => a.author === s.me.mid && a.type === 'checkpoint')) { try { put(g, checkpointOp({ texts: r.texts, identity: g.identity, gid: g.gid, t: stamp() }).file); } catch {} }
      return;
    }
  }
  const send = (g, type, body) => { if (type !== 'member.leave') maintain(g); const r = makeOp({ texts: read(g).texts, identity: g.identity, gid: g.gid, type, body, t: stamp() }); put(g, r.file); maintain(g); return view(g, read(g)); };

  const summary = (g) => {
    try { const r = read(g), s = r.state; return { gid: g.gid, name: s.name || g.label || g.gid.slice(0, 8), label: g.label, folder: g.folder, created: s.created, members: s.members.length, open: s.proposals.filter((p) => p.status === 'open').length, warnings: s.warnings.length + (r.reachable ? 0 : 1), me: s.me ? { member: s.me.member, invited: s.me.invited, canWrite: s.me.canWrite } : null }; }
    catch { return { gid: g.gid, name: g.label || g.gid.slice(0, 8), label: g.label, folder: g.folder, created: false, members: 0, open: 0, warnings: 1, me: null }; }
  };

  const plainText = (g, r) => {
    const s = r.state, c = s.constitution, name = (id) => { const m = s.members.find((x) => x.mid === id) ?? s.invited.find((x) => x.mid === id); return m ? m.short : String(id).slice(0, 8); };
    const rule = (x) => (x.kind === 'role' ? `role "${c.roles.find((y) => y.id === x.role)?.name ?? x.role}"` : x.kind) + (x.turnout ? `, at least ${x.turnout}% must take part` : '');
    const L = [`GROUP RECORD: ${s.name}`, '', 'This is a signed record kept by the members of this group. It organises voluntary intent. It is not a contract, not law, not legal advice and not a medical record, and nobody has checked that it has any legal effect.', `Record hash: ${s.stateHash}`, `Constitution hash: ${s.chash}`, '',
      'PURPOSE', c.purpose, '', 'GUIDELINES', c.guidelines || '(none)', '', 'RESOURCES AND RESULTS', c.resources || '(none)', '', 'LEAVING', c.exit || '(none)', '', 'HOW DECISIONS ARE MADE'];
    for (const [k, v] of Object.entries(c.decisions)) L.push(`  ${k}: ${rule(v)}`);
    if (c.roles.length) { L.push('', 'ROLES'); for (const r2 of c.roles) L.push(`  ${r2.name}: ${s.members.filter((m) => m.role === r2.id).map((m) => m.short).join(', ') || '(nobody)'}`); }
    L.push('', 'MEMBERS (compare these fingerprints in person or by phone)'); for (const m of s.members) L.push(`  ${m.short}  ${m.fingerprint}${m.role ? '  [' + (c.roles.find((x) => x.id === m.role)?.name ?? m.role) + ']' : ''}`);
    L.push('', 'DECISIONS'); for (const p of s.proposals) L.push(`  ${p.t}  ${p.kind}  ${p.status}  yes ${p.yes} / no ${p.no} / abstain ${p.abstain} of ${p.size}  by ${name(p.author)}${p.why ? '  - ' + p.why : ''}`);
    L.push('', 'TASKS'); for (const t of s.tasks) { L.push(`  [${t.status}] ${t.marker ? '(' + t.marker + ') ' : ''}${t.text}${t.claimedBy ? '  (' + name(t.claimedBy) + ')' : ''}`); if (t.details) for (const ln of String(t.details).split('\n')) L.push('      ' + ln); for (const it of t.items ?? []) L.push(`      [${it.d ? 'x' : ' '}] ${it.t}`); for (const f of t.files ?? []) L.push(`      file: ${f.name} (${f.size} bytes, ${f.mime})`); }
    if (s.clauses?.length) { L.push('', 'CLAUSES'); for (const k of s.clauses) L.push(`  ${k.id}  [${k.topic}]  ${k.text}${k.amId ? '  (changed by ' + k.amId + ')' : ''}  - confirmed ${k.confirmed}, dissenting ${k.dissenting}, pending ${k.pending}`); }
    if (s.amendments?.length) { L.push('', 'AMENDMENTS'); for (const a of s.amendments) L.push(`  ${a.id}  ${a.t ?? ''}  changed: ${(a.changed ?? []).join(', ') || '-'}${a.removed?.length ? '  removed: ' + a.removed.join(', ') : ''}`); }
    if (s.matrix?.length) { L.push('', 'WHO DECIDES WHAT (declared, the app does not enforce it)'); for (const m of s.matrix) L.push(`  ${m.domain}: ${m.how}${m.role ? ' (' + (c.roles.find((x) => x.id === m.role)?.name ?? m.role) + ')' : ''}`); }
    if (s.cards?.intents?.length) { L.push('', 'INTENT AND RED LINES (each member\'s own words)'); for (const i of s.cards.intents) { L.push(`  ${name(i.mid ?? i.by)}: wants "${i.want}"${i.give ? ', offers "' + i.give + '"' : ''}`); for (const r3 of i.red ?? []) L.push(`      red line: ${r3}`); } }
    if (s.cards?.duties?.length) { L.push('', 'RESPONSIBILITY CARDS'); for (const d of s.cards.duties) L.push(`  ${name(d.mid ?? d.by)}  ${d.domain}: ${d.duty}${d.authority ? ' | may: ' + d.authority : ''}${d.bounds ? ' | not: ' + d.bounds : ''}`); }
    if (s.notices?.length) { L.push('', 'NOTICES'); for (const n of s.notices) L.push(`  ${n.active ? '[on board]' : '[retired]'} ${n.t ?? ''} ${n.text}`); }
    if (s.supports?.length) { L.push('', 'SUPPORT BOARD (voluntary offers, nothing is owed)'); for (const x of s.supports) L.push(`  ${x.open ? '[open]' : '[closed]'} ${x.cat}: ${x.note}  - ${x.offers?.length ?? 0} offer(s)`); }
    if (s.resources?.length) { L.push('', 'SHARED RESOURCES (descriptions only, no amounts)'); for (const x of s.resources) L.push(`  ${x.open === false ? '[closed]' : '[open]'} ${x.kind} ${x.dir}: ${x.what}`); }
    if (s.cases?.length) { L.push('', 'DISPUTES'); for (const x of s.cases) { L.push(`  ${x.id}  ${x.status}  ${x.text}`); for (const st2 of x.steps ?? []) L.push(`      ${st2.t ?? ''} ${st2.step}${st2.note ? ': ' + st2.note : ''}`); } }
    L.push('', 'ACTIVITY'); for (const a of s.activity) L.push(`  ${a.t}  ${name(a.author)}  ${a.kind}${a.choice ? ' ' + a.choice : ''}`);
    return L.join('\n') + '\n';
  };

  const methods = {
    'group.list'() { ready(); const st = gs.load(); return { groups: Object.values(st.groups).map(summary), pending: Object.values(st.pending).map((p) => ({ id: p.id, label: p.label, code: makeInviteRequest(p.identity, p.label) })) }; },

    'group.create'({ name, constitution, folder, label, adults }) {
      ready(); canWrite(); if (adults !== true) throw new Error('adults_only');
      const base = gs.checkFolder(folder), c = cleanConstitution({ ...defaultConstitution(''), ...constitution });
      if (!c) throw new Error('bad_constitution'); const nm = cleanLabel(name); if (!nm) throw new Error('group_bad_name');
      const identity = newIdentity(), g0 = createGroup({ identity, name: nm, constitution: c, label: cleanLabel(label), t: stamp() });
      const dir = gs.folderOf(base, g0.gid); gs.initDir(dir, g0.gid); gs.writeOp(dir, g0.file);
      const st = gs.load(); st.groups[g0.gid] = { gid: g0.gid, name: nm, label: cleanLabel(label), folder: dir, identity, added: now() }; gs.save();
      return { gid: g0.gid, state: view(st.groups[g0.gid], read(st.groups[g0.gid])) };
    },

    /** Step 1 for somebody who wants to join: make my keys for this group and a short code to send to the group. */
    'group.prepareJoin'({ label }) {
      ready(); const st = gs.load(); if (Object.keys(st.pending).length >= 10) throw new Error('too_many_pending');
      const id = gs.newPendingId(), identity = newIdentity(), lb = cleanLabel(label);
      st.pending[id] = { id, label: lb, identity, added: now() }; gs.save();
      return { id, code: makeInviteRequest(identity, lb), fingerprint: fingerprint(identity.sign.pub, identity.enc.pub) };
    },
    'group.cancelJoin'({ id }) { ready(); const st = gs.load(); delete st.pending[String(id)]; gs.save(); return methods['group.list'](); },

    /** Step 3 for somebody who joins: point the app at the group folder that arrived through your sync tool. */
    'group.connect'({ folder, pendingId }) {
      ready(); canWrite(); const st = gs.load(); const dir = gs.findGroupDir(folder), gid = gs.gidOfDir(dir);
      if (st.groups[gid]) { st.groups[gid].folder = dir; gs.save(); return { gid, state: view(st.groups[gid], read(st.groups[gid])) }; }
      const p = st.pending[String(pendingId)]; if (!p) throw new Error('no_pending');
      st.groups[gid] = { gid, name: '', label: p.label, folder: dir, identity: p.identity, added: now() }; delete st.pending[p.id]; gs.save();
      const g = st.groups[gid]; return { gid, state: view(g, read(g)) };
    },

    'group.state'({ gid }) { const g = entry(gid); const r = read(g); if (r.state.created && r.state.name && g.name !== r.state.name) { g.name = r.state.name; gs.save(); } return view(g, r); },

    /** Say yes to an invitation: a signed "I join, and I have read this constitution". */
    'group.join'({ gid, adult }) { const g = entry(gid); canWrite(); if (adult !== true) throw new Error('adults_only'); put(g, joinOp({ texts: read(g).texts, identity: g.identity, gid: g.gid, t: stamp() }).file); maintain(g); return view(g, read(g)); },

    /** Invite the person behind a code. In a group of one it is immediate; otherwise the members vote. */
    'group.invite'({ gid, code, role = null, why = '' }) {
      const g = entry(gid); canWrite(); const req = readInviteRequest(code); if (!req) throw new Error('bad_code');
      const s = read(g).state, rl = role || null; if (rl && !s.constitution?.roles.some((x) => x.id === rl)) throw new Error('bad_role');
      if (s.members.some((m) => m.mid === memberId(req.sign))) throw new Error('already_member');
      if (s.members.length === 1) return send(g, 'member.invite', { sign: req.sign, enc: req.enc, role: rl, label: req.label });
      return send(g, 'proposal.create', { kind: 'add', why: cleanLabel(why).slice(0, LIM.text), payload: { sign: req.sign, enc: req.enc, role: rl, label: req.label } });
    },

    'group.act'({ gid, kind, ...a }) {
      const g = entry(gid); canWrite(); const s = read(g).state;
      switch (kind) {
        case 'amend': { const c = cleanConstitution({ ...s.constitution, ...a.changes }); if (!c) throw new Error('bad_constitution'); return send(g, 'proposal.create', { kind: 'amend', why: String(a.why ?? '').slice(0, LIM.text), base: s.chash, payload: { constitution: c } }); }
        case 'remove': return send(g, 'proposal.create', { kind: 'remove', why: String(a.why ?? '').slice(0, LIM.text), payload: { mid: String(a.mid) } });
        case 'role': return send(g, 'proposal.create', { kind: 'role', why: String(a.why ?? '').slice(0, LIM.text), payload: { mid: String(a.mid), role: a.role || null } });
        case 'vote': return send(g, 'vote.cast', { p: String(a.p), choice: String(a.choice) });
        case 'withdraw': return send(g, 'proposal.withdraw', { p: String(a.p) });
        case 'task.create': return send(g, 'task.create', { text: String(a.text ?? ''), ...taskExtras(a) });
        case 'task.edit': return send(g, 'task.edit', { task: String(a.task), patch: { ...(a.text !== undefined ? { text: String(a.text) } : {}), ...taskExtras(a) } });
        case 'task.item': return send(g, 'task.item', { task: String(a.task), i: Number(a.i), done: !!a.done });
        case 'task.attach': { const buf = Buffer.from(String(a.data ?? ''), 'base64'); if (!FILE_TYPES.includes(a.mime) || !buf.length || buf.length > LIM.fileBytes || !fileLooksRight(a.mime, buf)) throw new Error('bad_attachment'); return send(g, 'task.attach', { task: String(a.task), name: String(a.name ?? 'file'), mime: a.mime, data: buf.toString('base64') }); }
        case 'clause.confirm': return send(g, 'clause.confirm', { cl: String(a.cl), h: String(a.h), status: String(a.status) });
        case 'clause.cite': return send(g, 'clause.cite', { cl: String(a.cl), h: String(a.h), text: String(a.text ?? '') });
        case 'card.intent': return send(g, 'card.set', { kind: 'intent', want: String(a.want ?? ''), give: String(a.give ?? ''), red: (Array.isArray(a.red) ? a.red : []).map((x) => String(x).trim()).filter(Boolean) });
        case 'card.duty': return send(g, 'card.set', { kind: 'duty', domain: String(a.domain ?? ''), duty: String(a.duty ?? ''), authority: String(a.authority ?? ''), bounds: String(a.bounds ?? '') });
        case 'support.add': return send(g, 'support.add', { cat: String(a.cat), note: String(a.note ?? '') });
        case 'support.offer': return send(g, 'support.offer', { s: String(a.s), note: String(a.note ?? '') });
        case 'support.close': return send(g, 'support.close', { s: String(a.s) });
        case 'resource.add': return send(g, 'resource.add', { kind: String(a.kindOf), dir: String(a.dir), what: String(a.what ?? ''), access: String(a.access ?? 'all') });
        case 'resource.close': return send(g, 'resource.close', { r: String(a.r) });
        case 'case.open': return send(g, 'case.open', { text: String(a.text ?? ''), ref: a.ref });
        case 'case.step': return send(g, 'case.step', { case: String(a.case), step: String(a.step), note: String(a.note ?? ''), until: a.until || null, mediator: a.mediator || null });
        case 'notice.post': return send(g, 'notice.post', { text: String(a.text ?? '') });
        case 'notice.retire': return send(g, 'notice.retire', { n: String(a.n) });
        case 'notice.propose': return send(g, 'proposal.create', { kind: 'notice', why: String(a.why ?? '').slice(0, LIM.text), payload: { text: String(a.text ?? '') } });
        case 'notice.unpropose': return send(g, 'proposal.create', { kind: 'unnotice', why: String(a.why ?? '').slice(0, LIM.text), payload: { n: String(a.n) } });
        case 'task.claim': return send(g, 'task.claim', { task: String(a.task) });
        case 'task.done': return send(g, 'task.done', { task: String(a.task), note: String(a.note ?? '') });
        case 'task.signoff': return send(g, 'task.signoff', { task: String(a.task) });
        case 'note': return send(g, 'note.add', { text: String(a.text ?? '') });
        case 'leave': return send(g, 'member.leave', {});
        default: throw new Error('bad_action');
      }
    },

    /** "My view": keep a reference to a group task for myself, with my own date and pin. Only the task's id and my choice are stored (in groups.json). Nothing is copied into the Board,
     *  the calendar data, backups, the phone file or what the AI helper reads. The title is looked up from the group's own files each time it is shown. */
    'group.link'({ gid, task, due = null, pin = false, remove = false }) {
      const g = entry(gid); ready(); const id = String(task); if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('not_found');
      g.links = g.links ?? {};
      if (remove) delete g.links[id];
      else { if (!read(g).state.tasks.some((x) => x.id === id)) throw new Error('not_found'); if (Object.keys(g.links).length >= 200 && !g.links[id]) throw new Error('too_many_links'); g.links[id] = { due: /^\d{4}-\d{2}-\d{2}$/.test(String(due ?? '')) ? due : null, pin: !!pin }; }
      gs.save(); return view(g, read(g));
    },
    /** Everything I kept in my view, across my groups, for the Today and Calendar screens. Read-only, computed now, never stored with my data. */
    'group.mine'() {
      ready(); const st = gs.load(), items = [];
      for (const g of Object.values(st.groups)) {
        if (!g.links || !Object.keys(g.links).length) continue;
        let s; try { s = read(g).state; } catch { continue; }
        for (const [id, l] of Object.entries(g.links)) { const t = s.tasks.find((x) => x.id === id); if (!t || t.status === 'accepted') continue; items.push({ gid: g.gid, group: s.name, task: id, text: t.text, marker: t.marker, status: t.status, mine: t.claimedBy === s.me?.mid, due: l.due, pin: l.pin }); }
      }
      return { items };
    },
    /** The bell: across all my groups, what needs me (votes, sign-offs, clauses to confirm) and what others did since I last looked. Read-only. */
    'group.bell'() {
      ready(); const st = gs.load(), out = []; let total = 0;
      for (const g of Object.values(st.groups)) {
        let r; try { r = read(g); } catch { continue; } const s = r.state; if (!s.created || !s.me?.member) continue;
        const v = view(g, r), nameOf = (id) => { const m = s.members.find((x) => x.mid === id) ?? s.invited.find((x) => x.mid === id); return m ? (m.name || m.short) : String(id).slice(0, 8); };
        const items = v.unreadItems.map((a) => ({ h: a.h, t: a.t, who: nameOf(a.author), kind: a.kind, choice: a.choice ?? null, text: a.text ?? null }));
        const todo = s.todo ?? { vote: [], sign: [], confirm: [], n: 0 }; total += todo.n + v.unread;
        if (todo.n || v.unread) out.push({ gid: g.gid, name: s.name || g.label || g.gid.slice(0, 8), todo: { vote: todo.vote.length, sign: todo.sign.length, confirm: todo.confirm.length, n: todo.n }, unread: v.unread, items });
      }
      return { total, count: Object.keys(st.groups).length, groups: out };
    },
    /** I have looked at what happened up to now (the bell). */
    'group.seen'({ gid }) { const g = entry(gid); const a = read(g).state.activity.at(-1); g.seen = a ? a.h : null; gs.save(); return { ok: true }; },
    /** An attachment of a task, for the Save dialog. The app never opens it. The extension is set from the type, so a name cannot make it look like something that runs. */
    'group.attachment'({ gid, id }) {
      const g = entry(gid), r = read(g), data = r.internal.fileData.get(String(id)); const f = r.state.tasks.flatMap((t) => t.files).find((x) => x.id === String(id)); if (!data || !f) throw new Error('not_found');
      const base = f.name.replace(/\.[A-Za-z0-9]{1,6}$/, '').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 60) || 'file';
      return { filename: `${base}.${FILE_EXT[f.mime]}`, mime: f.mime, base64: data };
    },

    'group.export'({ gid, what = 'record' }) {
      const g = entry(gid), r = read(g), s = r.state; const slug = (s.name || 'group').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'group';
      if (what === 'record') return { filename: `${slug}-record.txt`, mime: 'text/plain', content: plainText(g, r) };
      if (what === 'files') return { filename: `${slug}-signed-files.json`, mime: 'application/json', content: JSON.stringify({ gid: g.gid, note: 'Signed action files exactly as they are in the group folder. They are encrypted: they can only be read by members.', files: r.texts.map((t) => JSON.parse(t)) }, null, 1) };
      throw new Error('bad_action');
    },

    /** A passphrase-protected copy of this computer's keys for ONE group (or all). Needed if this computer is lost or reset. */
    'group.keys.export'({ gid = null, passphrase }) {
      ready(); if (!passphrase || String(passphrase).length < 10) throw new Error('keys_passphrase_short');
      const st = gs.load(); const list = gid ? [entry(gid)] : Object.values(st.groups); if (!list.length) throw new Error('nothing_to_back_up');
      const box = sealWithPassphrase({ kind: 'asp-group-keys', v: 1, groups: list.map((g) => ({ gid: g.gid, name: g.name, label: g.label, identity: g.identity })) }, String(passphrase));
      return { filename: 'asp-group-keys.aspgk', mime: 'application/json', content: JSON.stringify({ asp: 'group-keys', v: 1, ...box }) };
    },
    'group.keys.import'({ text, passphrase, folder = null }) {
      ready(); canWrite(); let j; try { j = JSON.parse(String(text)); } catch { throw new Error('bad_file'); }
      if (!j || j.asp !== 'group-keys') throw new Error('bad_file'); const o = openWithPassphrase(j, String(passphrase ?? ''));
      if (!o || o.kind !== 'asp-group-keys' || !Array.isArray(o.groups)) throw new Error('wrong_passphrase');
      const st = gs.load(); let n = 0;
      for (const x of o.groups.slice(0, 50)) { const idn = cleanIdentity(x?.identity); if (!GID.test(String(x?.gid)) || !idn || st.groups[x.gid]) continue; st.groups[x.gid] = { gid: x.gid, name: cleanLabel(x.name), label: cleanLabel(x.label), folder: folder ? gs.findGroupDir(folder, x.gid) : '', identity: idn, added: now() }; n++; }
      gs.save(); return { imported: n, ...methods['group.list']() };
    },
    'group.setFolder'({ gid, folder }) { const g = entry(gid); g.folder = gs.findGroupDir(folder, g.gid); gs.save(); return view(g, read(g)); },

    /** Stop using a group on this computer: forget the keys held here. The files in the folder are not touched. */
    'group.forget'({ gid }) { entry(gid); const st = gs.load(); delete st.groups[gid]; gs.save(); return methods['group.list'](); },
  };
  return methods;
}
