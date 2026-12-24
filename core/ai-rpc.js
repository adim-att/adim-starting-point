// The AI rpc methods for the service: settings, the connector's tool calls, the suggestions inbox, and the chat with a LOCAL AI.
// Disk access (the settings file) and the way a change is saved are handed in by the service, so this file stays easy to test.
import { randomBytes } from 'node:crypto';
import { cleanAi, localBase, runTool, publicTools, checkAction, contextText, describe, inverseOf, findChanges, resolveChanges, FORMAT_PROMPT, SYSTEM_PROMPT, SYSTEM_CHANGES, SYSTEM_NO_CHANGES, languageLine, QUICK, AI_CATS, CAT_LABEL } from './ai.js';

const MAX_INBOX = 30, MAX_CHAT_TEXT = 60000, MAX_CHANGES = 50;
const rid = () => randomBytes(6).toString('hex');

/**
 * load(): the saved settings. save(cfg): store them. get(): the data (throws 'locked' when locked). accept(action, { snapshot }): apply and save one change (throws if editing is not allowed),
 * returns the new screen view; with snapshot:true a copy of the data is saved first. logNet(what, ok, detail): the app's own list of network requests (loopback ones are marked as this computer).
 */
export function aiRpc({ def, get, now, fetchFn, load, save, accept, logNet, canUse = () => {} }) {
  let cfg = cleanAi(load());
  const inbox = [], log = [], chats = new Map();
  const note = (tool, ok, detail = '') => { log.unshift({ ts: now(), tool, ok, detail: String(detail).slice(0, 120) }); if (log.length > 100) log.length = 100; };
  const persistCfg = () => { save(cfg); return state(); };
  const changes = [];   // what was changed through the AI helper, newest first, with what is needed to undo it (kept in memory only)
  let rev = 0, dataRev = 0;   // counters the window watches: something in the panel changed / the data itself changed
  const state = () => ({
    connector: cfg.connector, local: cfg.local, suggestions: inbox.length, log: log.slice(0, 40), rev, dataRev,
    cats: AI_CATS.map((id) => ({ id, label: CAT_LABEL[id] })),
  });

  // ---------- changes: from the connector (applied at once or waiting), from the local chat or from a pasted list (always waiting)
  const applyChange = (c, source) => {
    const before = structuredClone(get());
    const v = accept(c.action, { snapshot: c.verb === 'delete' });
    let inverse = null; try { inverse = inverseOf(before, get(), c.action); } catch { /* cannot be undone: the copy of the data is the way back */ }
    changes.unshift({ id: rid(), ts: now(), summary: c.summary, msg: c.msg?.summary, source, inverse, undone: false }); if (changes.length > MAX_CHANGES) changes.length = MAX_CHANGES;
    dataRev++; rev++; return v;
  };
  const makeQueue = (auto, source) => (c) => {
    try { checkAction(def, get(), c.action, now()); } catch (e) { if (e.message === 'locked') throw e; throw new Error('ai_bad_args'); }
    if (auto && !c.destructive) { applyChange(c, source); return { applied: true, message: 'Done in Adim Starting Point. The user can undo it there.' }; }
    if (inbox.some((x) => x.summary === c.summary && x.detail === c.detail)) return { queued: true, message: 'This is already waiting for the user’s OK in the app.' };
    if (inbox.length >= MAX_INBOX) throw new Error('ai_inbox_full');
    inbox.push({ id: rid(), kind: c.kind, verb: c.verb, action: c.action, summary: c.summary, detail: c.detail, msg: c.msg, destructive: !!c.destructive, source, ts: now() }); rev++;
    return { queued: true, message: 'Waiting for the user’s OK in Adim Starting Point (the AI helper panel). Nothing has been changed yet; tell the user to look there.' };
  };
  /** A written list of changes (from the local chat or pasted in): every item is checked, and every one waits for the person's OK. */
  function runChanges(list, { perms, source }) {
    const items = resolveChanges(def, get(), list), q = makeQueue(false, source), out = { queued: 0, problems: [] };
    for (const it of items) {
      if (it.error) { out.problems.push(it.error); continue; }
      try { const r = runTool(it.tool, it.args, { def, data: get(), perms, suggestOn: true, auto: false, now: now(), queue: q }); if (r.queued) out.queued++; }
      catch (e) { if (e.message === 'locked') throw e; out.problems.push(`${it.tool.replace(/^asp_/, '').replace(/_/g, ' ')}: ${e.cat ? 'not allowed (' + CAT_LABEL[e.cat] + ' is switched off)' : e.message === 'ai_bad_args' ? 'not valid (check the dates and fields)' : e.message === 'ai_not_found' ? 'item not found' : e.message === 'ai_inbox_full' ? 'the waiting list is full' : e.message}`); }
    }
    return out;
  }

  // ---------- the chat with a local AI
  async function detectKind(base) {
    if (cfg.local.kind !== 'auto') return cfg.local.kind;
    if (/:11434$/.test(base)) return 'ollama';
    try { const r = await fetchFn(base + '/api/tags', { redirect: 'error', signal: AbortSignal.timeout(4000) }); if (r.ok) return 'ollama'; } catch { /* not Ollama */ }
    return 'openai';
  }
  const modelsOf = async (base, kind) => {
    const url = kind === 'ollama' ? base + '/api/tags' : (base.endsWith('/v1') ? base : base + '/v1') + '/models';
    const r = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('ai_server_error:' + r.status);
    const j = await r.json();
    return (kind === 'ollama' ? (j.models ?? []).map((m) => m.name ?? m.model) : (j.data ?? []).map((m) => m.id)).filter((x) => typeof x === 'string').slice(0, 200);
  };
  const gc = () => { for (const [id, c] of chats) if (c.done && now() - c.ts > 600000) chats.delete(id); };

  async function runChat(id, base, kind, model, messages, act, perms) {
    const st = chats.get(id), ac = st.ac;
    const take = (line) => {
      if (!line) return;
      try {
        if (kind === 'ollama') { const j = JSON.parse(line); if (j.error) st.error = 'ai_server_error:' + String(j.error).slice(0, 80); const c = j.message?.content; if (c) st.text += c; }
        else { if (!line.startsWith('data:')) return; const p = line.slice(5).trim(); if (p === '[DONE]') return; const j = JSON.parse(p); const c = j.choices?.[0]?.delta?.content; if (c) st.text += c; }
      } catch { /* a partial or odd line: skip it */ }
      if (st.text.length > MAX_CHAT_TEXT) { st.text = st.text.slice(0, MAX_CHAT_TEXT); ac.abort(); }
    };
    try {
      const url = kind === 'ollama' ? base + '/api/chat' : (base.endsWith('/v1') ? base : base + '/v1') + '/chat/completions';
      const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, stream: true }), redirect: 'error', signal: ac.signal });
      if (!res.ok) throw new Error('ai_server_error:' + res.status);
      const reader = res.body.getReader(), dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true }); let i;
        while ((i = buf.indexOf('\n')) >= 0) { take(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
      }
      take(buf.trim());
    } catch (e) { if (!ac.signal.aborted) st.error = /^ai_/.test(e.message) ? e.message : 'ai_unreachable'; }
    finally {
      if (act && !st.error && st.text) { try { const list = findChanges(st.text); if (list.length) { const r = runChanges(list, { perms, source: 'chat' }); st.proposed = r.queued; st.problems = r.problems; } } catch (e) { st.problems = [e.message === 'ai_bad_list' ? 'The list of changes could not be read.' : e.message]; } }
      st.done = true; st.ts = now(); logNet('Chat with your local AI (on this computer)', !st.error, base); }
  }

  const methods = {
    'ai.state': () => state(),
    'ai.tools': () => ({ tools: publicTools() }),
    'ai.quick': () => ({ items: QUICK.map(([label, prompt]) => ({ label, prompt })) }),
    'ai.set.connector'(o) {
      const c = o ?? {}, was = cfg.connector.on;
      cfg = cleanAi({ ...cfg, connector: { on: c.on ?? cfg.connector.on, perms: { ...cfg.connector.perms, ...(c.perms ?? {}) }, suggest: c.suggest ?? cfg.connector.suggest, auto: c.auto ?? cfg.connector.auto } });
      if (!cfg.connector.suggest) cfg.connector.auto = false;   // “apply at once” only exists while changes are allowed at all
      if (!cfg.connector.on || (was && !cfg.connector.suggest)) { for (let i = inbox.length - 1; i >= 0; i--) if (inbox[i].source === 'connector') inbox.splice(i, 1); }   // only what the connector proposed
      rev++;
      return persistCfg();
    },
    /** One request from the person's AI program (through the bridge). Checked here, every time, against the settings. */
    'ai.call'({ tool, args } = {}) {
      if (!cfg.connector.on) throw new Error('ai_off');
      canUse();
      const data = get(), name = String(tool).replace(/^asp_/, '');
      try {
        const res = runTool(String(tool), args, { def, data, perms: cfg.connector.perms, suggestOn: cfg.connector.suggest, auto: cfg.connector.auto, now: now(), queue: makeQueue(cfg.connector.auto, 'connector') });
        note(name, true, res.applied ? 'applied' : res.queued ? 'waiting for the user’s OK' : ''); if (res.queued) rev++;
        return res;
      } catch (e) { note(name, false, e.cat ? 'not allowed: ' + e.cat : e.message); rev++; throw e; }
    },
    'ai.panel'() {
      return { ...state(),
        items: inbox.map((x) => ({ id: x.id, kind: x.kind, verb: x.verb, summary: x.summary, detail: x.detail, msg: x.msg, destructive: x.destructive, source: x.source, ts: x.ts })),
        changes: changes.map((c) => ({ id: c.id, ts: c.ts, summary: c.summary, msg: c.msg, source: c.source, undone: c.undone, undoable: !c.undone && !!c.inverse })) };
    },
    'ai.suggestions.list': () => ({ items: inbox.map((x) => ({ id: x.id, kind: x.kind, summary: x.summary, detail: x.detail, msg: x.msg, ts: x.ts })) }),
    'ai.suggestions.accept'({ id }) {
      const i = inbox.findIndex((x) => x.id === id); if (i < 0) throw new Error('not_found');
      let v;
      try { v = applyChange(inbox[i], inbox[i].source); }
      catch (e) { if (!['locked', 'read_only', 'errand_on'].includes(e.message)) { inbox.splice(i, 1); rev++; } throw e; }   // an item whose target is gone is dropped
      inbox.splice(i, 1); rev++; return { view: v, left: inbox.length };
    },
    'ai.changes.undo'({ id } = {}) {
      const c = changes.find((x) => x.id === id); if (!c || c.undone) throw new Error('not_found');
      if (!c.inverse) throw new Error('ai_cannot_undo');
      let v; try { for (const a of c.inverse) v = accept(a); } catch (e) { if (['locked', 'read_only', 'errand_on'].includes(e.message)) throw e; throw new Error('ai_cannot_undo'); }
      c.undone = true; dataRev++; rev++; return { view: v };
    },
    /** A list of changes written elsewhere (for example in an AI chat on a phone) and pasted in by the person. Everything waits for their OK. */
    'ai.import'({ text } = {}) {
      canUse();
      const list = findChanges(String(text ?? '').slice(0, 200000)); if (!list.length) throw new Error('ai_no_list');
      const r = runChanges(list, { perms: Object.fromEntries(AI_CATS.map((c) => [c, true])), source: 'pasted' }); note('pasted list', true, `${r.queued} waiting`); rev++;
      return { ...r, found: list.length };
    },
    'ai.format': () => ({ text: FORMAT_PROMPT }),
    'ai.suggestions.dismiss'({ id }) { const i = inbox.findIndex((x) => x.id === id); if (i >= 0) { inbox.splice(i, 1); rev++; } return { left: inbox.length }; },
    'ai.suggestions.clear'() { inbox.length = 0; rev++; return { left: 0 }; },
    'ai.log.clear'() { log.length = 0; changes.length = 0; rev++; return state(); },

    // ----- the local AI
    'ai.local.set'(o) {
      const l = o ?? {}; let url = String(l.url ?? '').trim();
      if (url) url = localBase(url);   // throws 'ai_not_local' for anything but this computer
      const model = String(l.model ?? cfg.local.model), kind = l.kind ?? cfg.local.kind, same = url === cfg.local.url && model === cfg.local.model && kind === cfg.local.kind;   // a changed address, model or kind must be tested again
      cfg = cleanAi({ ...cfg, local: { ...cfg.local, url, model, kind, act: l.act ?? cfg.local.act, perms: { ...cfg.local.perms, ...(l.perms ?? {}) }, ready: same && cfg.local.ready } }); rev++;
      return persistCfg();
    },
    async 'ai.local.test'() {
      const base = localBase(cfg.local.url);
      let kind, models;
      try { kind = await detectKind(base); models = await modelsOf(base, kind); } catch (e) { if (/^ai_/.test(e.message)) throw e; logNet('Test of your local AI (on this computer)', false, base); throw new Error('ai_unreachable'); }
      logNet('Test of your local AI (on this computer)', true, base);
      const ok = !!cfg.local.model && (models.includes(cfg.local.model) || !models.length);
      cfg = cleanAi({ ...cfg, local: { ...cfg.local, ready: ok } }); save(cfg);
      return { models, kind, ready: ok, state: state() };
    },
    'ai.local.off'() { cfg = cleanAi({ ...cfg, local: { ...cfg.local, ready: false } }); return persistCfg(); },
    async 'ai.local.chat.start'({ messages, reply } = {}) {
      if (!cfg.local.ready) throw new Error('ai_local_not_ready');
      canUse();
      const base = localBase(cfg.local.url), kind = await detectKind(base), data = get(); gc();
      const ctx = contextText(def, data, cfg.local.perms, now(), 9000);
      const hist = (Array.isArray(messages) ? messages : []).slice(-12).filter((m) => m && ['user', 'assistant'].includes(m.role)).map((m) => ({ role: m.role, content: String(m.content ?? '').slice(0, 4000) }));
      if (!hist.length || hist[hist.length - 1].role !== 'user') throw new Error('empty');
      const id = rid(); chats.set(id, { text: '', done: false, error: null, ac: new AbortController(), ts: now() });
      const act = cfg.local.act; runChat(id, base, kind, cfg.local.model, [{ role: 'system', content: SYSTEM_PROMPT + languageLine(reply) + (act ? SYSTEM_CHANGES : SYSTEM_NO_CHANGES) + '\n\n' + ctx }, ...hist], act, { ...cfg.local.perms });
      return { id };
    },
    'ai.local.chat.poll'({ id, from = 0 } = {}) {
      const c = chats.get(id); if (!c) return { text: '', len: 0, done: true, error: 'not_found' };
      return { text: c.text.slice(Math.max(0, +from || 0)), len: c.text.length, done: c.done, error: c.error, proposed: c.proposed ?? 0, problems: c.problems ?? [] };
    },
    'ai.local.chat.stop'({ id } = {}) { const c = chats.get(id); if (c && !c.done) c.ac.abort(); return { ok: true }; },
  };
  return { methods, /** On lock, everything the AI side held in memory is dropped. */ forget() { inbox.length = 0; changes.length = 0; for (const c of chats.values()) { try { c.ac.abort(); } catch { /* ignore */ } } chats.clear(); log.length = 0; } };
}
