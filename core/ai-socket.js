// The local door for the connector: a Unix socket that only this person's own computer account can open (the folder is 0700, the socket 0600).
// It never listens on the network. The small bridge program (mcp-bridge.cjs) is what the person's AI program starts; the bridge talks to this door.
import net from 'node:net';
import { mkdirSync, chmodSync, existsSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { errText } from './ai.js';

const MAX_LINE = 1e6;

/** rpc(method, payload): the service's rpc. Returns { close() }. */
export function startAiServer({ sockPath, rpc }) {
  mkdirSync(dirname(sockPath), { recursive: true, mode: 0o700 }); try { chmodSync(dirname(sockPath), 0o700); } catch { /* ignore */ }
  if (existsSync(sockPath)) { try { unlinkSync(sockPath); } catch { /* ignore */ } }
  const server = net.createServer((c) => {
    c.setEncoding('utf8'); let buf = '';
    const reply = (o) => { try { c.end(JSON.stringify(o) + '\n'); } catch { /* gone */ } };
    c.on('error', () => {});
    c.setTimeout(60000, () => c.destroy());
    c.on('data', async (d) => {
      buf += d; if (buf.length > MAX_LINE) return c.destroy();
      const i = buf.indexOf('\n'); if (i < 0) return;
      let m; try { m = JSON.parse(buf.slice(0, i)); } catch { return reply({ ok: false, error: 'bad_request', message: 'Bad request.' }); }
      buf = '';
      try {
        if (m.op === 'tools') return reply({ ok: true, result: await rpc('ai.tools', {}) });
        if (m.op === 'call') return reply({ ok: true, result: await rpc('ai.call', { tool: String(m.tool ?? ''), args: m.args }) });
        reply({ ok: false, error: 'bad_request', message: 'Bad request.' });
      } catch (e) { reply({ ok: false, error: e.message, message: errText(e.message, e.cat) }); }
    });
  });
  server.on('error', () => {});
  server.listen(sockPath, () => { try { chmodSync(sockPath, 0o600); } catch { /* ignore */ } });
  return { close() { try { server.close(); } catch { /* ignore */ } try { if (existsSync(sockPath)) unlinkSync(sockPath); } catch { /* ignore */ } } };
}
