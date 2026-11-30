#!/usr/bin/env node
// Mock PicoCEO company for local demos and tests — Node, no dependencies.
//
//   node tools/mock-company.mjs [--port 8787] [--reply-ms 3000]
//
// Implements the four agent endpoints of docs/PROTOCOL.md with real pca1
// tokens (HMAC-signed with a per-run key), serves web/ statically, prints a
// pairing link per agent kind, answers handoffs with a canned reply after 3 s,
// and lets you queue tasks:
//   - type a line in this console          → task for every agent
//   - POST /mock/task {"text", "agent"?}  → task (agent id optional)
//   - GET  /mock/pair                      → fresh pairing links (JSON)
//   - GET  /mock/events                    → events received so far (JSON)
import http from 'node:http';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { DEMO_CONFIGS } from '../web/lib/demo.js';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web');
const KINDS = ['lead', 'order', 'minutes', 'visit', 'handoff', 'note'];
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.md': 'text/plain; charset=utf-8',
};

const b64u = (s) => Buffer.from(s).toString('base64url');

export function startMockCompany({ port = 8787, host = '127.0.0.1', replyDelayMs = 3000, quiet = false, companyId = 1 } = {}) {
  const key = randomBytes(32);
  const log = quiet ? () => {} : (...a) => console.log(...a);
  const sign = (payload) => {
    const p = b64u(JSON.stringify(payload));
    return `pca1.${p}.${createHmac('sha256', key).update(`pcagent1|${p}`).digest('hex')}`;
  };
  const verify = (tok) => {
    const parts = String(tok || '').split('.');
    if (parts.length !== 3 || parts[0] !== 'pca1') return null;
    const want = createHmac('sha256', key).update(`pcagent1|${parts[1]}`).digest('hex');
    if (want !== parts[2]) return null;
    try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
  };

  // One agent per kind, configs shared with the web demo.
  const agents = new Map(DEMO_CONFIGS.map((c) => {
    const id = c.id.replace('demo-', 'agent-');
    return [id, { config: { ...c, id }, devices: new Map(), inbox: [], seq: 0, events: new Map() }];
  }));
  const usedNonces = new Set();
  let origin = '';

  const pairLink = (agentId, { mock = true } = {}) => {
    const tok = sign({ t: 'pair', c: companyId, a: agentId, n: randomUUID(), exp: Math.floor(Date.now() / 1000) + 15 * 60 });
    return `${origin}/${mock ? '?ai=mock' : ''}#pair=${tok}&api=${origin}`;
  };
  const links = (opts) => Object.fromEntries([...agents.keys()].map((id) => [agents.get(id).config.kind, pairLink(id, opts)]));

  function pushInbox(agent, item) {
    agent.seq += 1;
    const it = { seq: agent.seq, at: new Date().toISOString(), ...item };
    agent.inbox.push(it);
    return it;
  }
  /** The company changes an agent's face; its devices re-fetch /config. */
  function setFace(kind, face) {
    const a = [...agents.values()].find((x) => x.config.kind === kind);
    if (!a) return false;
    a.config = { ...a.config, face: { ...a.config.face, ...face } };
    pushInbox(a, { kind: 'config', text: 'updated' });
    log(`→ ${a.config.name} now has the ${a.config.face.style} face (${a.config.face.color || 'default color'})`);
    return true;
  }
  function queueTask(text, agentId) {
    const targets = agentId ? [agents.get(agentId)].filter(Boolean) : [...agents.values()];
    for (const a of targets) pushInbox(a, { kind: 'task', text });
    log(`→ task queued for ${targets.map((a) => a.config.name).join(', ') || 'nobody'}: ${text}`);
    return targets.length;
  }

  function validateEvent(e) {
    if (!e || typeof e !== 'object') return 'event must be an object';
    if (typeof e.id !== 'string' || e.id.length < 8) return 'event.id must be a client uuid';
    if (!KINDS.includes(e.kind)) return `event.kind must be one of ${KINDS.join('|')}`;
    if (typeof e.session !== 'string') return 'event.session must be a string';
    if (typeof e.text !== 'string' || !e.text) return 'event.text must be a non-empty string';
    if (typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) return 'event.at must be RFC3339';
    if (e.inference !== undefined && !['on_device', 'in_cloud'].includes(e.inference)) return 'event.inference must be on_device|in_cloud';
    const d = e.data || {};
    const need = { lead: ['name', 'contact', 'need'], order: ['items'], minutes: ['title', 'summary', 'decisions', 'action_items'], visit: ['visitor', 'purpose'], handoff: ['question'] }[e.kind] || [];
    for (const k of need) if (!(k in d)) return `${e.kind}.data.${k} is required`;
    if (e.kind === 'order' && (!Array.isArray(d.items) || !d.items.length || d.items.some((i) => !i.name || !(i.qty >= 1)))) return 'order.data.items must be [{name, qty≥1}]';
    if (e.kind === 'minutes' && (!Array.isArray(d.decisions) || !Array.isArray(d.action_items))) return 'minutes.data.decisions/action_items must be arrays';
    return null;
  }

  const CANNED = [
    [/park/i, 'Two visitor spaces are free behind the building right now — the team says go ahead and use either.'],
    [/refund|broken|complain/i, 'Tom, our café manager, will come to the desk in two minutes to sort this out with you personally.'],
    [/sponsor|partner|event/i, 'Thanks for asking! Sara from our sales team would love to talk — she will come down in about five minutes.'],
  ];
  const cannedReply = (q) => (CANNED.find(([re]) => re.test(q)) || [null, 'Thanks for waiting! The team says yes, we can help with that — someone will be with you in a couple of minutes.'])[1];

  function send(res, status, body, extra = {}) {
    res.writeHead(status, {
      'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Cache-Control': 'no-store', ...extra,
    });
    res.end(body === undefined ? '' : JSON.stringify(body));
  }
  const readBody = (req) => new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 1e6) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new Error('bad json')); } });
  });
  function auth(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const p = m && verify(m[1]);
    if (!p || p.t !== 'dev') return null;
    const agent = agents.get(p.a);
    const dev = agent?.devices.get(p.d);
    if (!agent || !dev || dev.revoked) return null;
    return { agent, dev };
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.resolve(WEB_ROOT, `.${rel}`);
    if (!file.startsWith(WEB_ROOT + path.sep) && file !== WEB_ROOT) return send(res, 403, { error: 'forbidden' });
    try {
      const st = await stat(file);
      if (!st.isFile()) throw new Error('not a file');
      const buf = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    try {
      if (req.method === 'OPTIONS') return send(res, 204);

      if (p === '/api/agent/v1/claim' && req.method === 'POST') {
        const b = await readBody(req);
        const pay = verify(b.pair_token);
        if (!pay || pay.t !== 'pair' || pay.exp * 1000 < Date.now()) return send(res, 401, { error: 'invalid or expired pairing token' });
        const agent = agents.get(pay.a);
        if (!agent) return send(res, 410, { error: 'agent deleted' });
        if (usedNonces.has(pay.n)) return send(res, 409, { error: 'pairing token already claimed' });
        usedNonces.add(pay.n);
        const d = randomUUID();
        agent.devices.set(d, { name: String(b.device_name || 'device'), platform: String(b.platform || 'web'), lastSeen: null, onDevice: null, revoked: false });
        log(`✓ paired "${b.device_name}" (${b.platform}) as ${agent.config.name} [${agent.config.kind}]`);
        return send(res, 200, { device_token: sign({ t: 'dev', c: companyId, a: pay.a, d }), agent: agent.config });
      }
      if (p.startsWith('/api/agent/v1/')) {
        const who = auth(req);
        if (!who) return send(res, 401, { error: 'invalid device token' });
        const { agent, dev } = who;
        if (p === '/api/agent/v1/config' && req.method === 'GET') return send(res, 200, agent.config);
        if (p === '/api/agent/v1/events' && req.method === 'POST') {
          const b = await readBody(req);
          if (!Array.isArray(b.events) || !b.events.length || b.events.length > 20) return send(res, 400, { error: 'events must be an array of 1..20' });
          for (const e of b.events) { const err = validateEvent(e); if (err) return send(res, 400, { error: err }); }
          for (const e of b.events) {
            if (agent.events.has(e.id)) { log(`  (duplicate ${e.kind} ${e.id.slice(0, 8)} ignored)`); continue; }
            agent.events.set(e.id, { ...e, received: new Date().toISOString() });
            log(`● ${e.kind.toUpperCase()} from ${agent.config.name} [${e.inference || '?'}] ${e.text.replace(/\n/g, ' | ')}`);
            if (e.kind === 'handoff') {
              setTimeout(() => {
                const it = pushInbox(agent, { kind: 'reply', session: e.session, text: cannedReply(e.data?.question || e.text) });
                log(`  ↩ reply #${it.seq} to session ${e.session.slice(0, 8)}: ${it.text}`);
              }, replyDelayMs);
            }
          }
          return send(res, 200, { accepted: b.events.length });
        }
        if (p === '/api/agent/v1/inbox' && req.method === 'GET') {
          const after = Number(url.searchParams.get('after') || 0);
          dev.lastSeen = new Date().toISOString();
          dev.onDevice = url.searchParams.get('on_device') === '1';
          return send(res, 200, { items: agent.inbox.filter((i) => i.seq > after), seq: agent.seq });
        }
        return send(res, 404, { error: 'not found' });
      }
      if (p === '/mock/task' && req.method === 'POST') {
        const b = await readBody(req);
        if (!b.text) return send(res, 400, { error: 'text required' });
        return send(res, 200, { queued: queueTask(String(b.text), b.agent) });
      }
      if (p === '/mock/face' && req.method === 'POST') {
        const b = await readBody(req);
        const face = Object.fromEntries(['style', 'color', 'image'].filter((k) => typeof b[k] === 'string').map((k) => [k, b[k]]));
        return setFace(String(b.kind || 'reception'), face) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'no such agent kind' });
      }
      if (p === '/mock/pair') return send(res, 200, links({ mock: url.searchParams.get('ai') !== 'real' }));
      if (p === '/mock/events') return send(res, 200, [...agents.values()].flatMap((a) => [...a.events.values()].map((e) => ({ agent: a.config.id, ...e }))));
      if (p === '/mock/state') {
        return send(res, 200, [...agents.values()].map((a) => ({ id: a.config.id, kind: a.config.kind, seq: a.seq, devices: [...a.devices.entries()].map(([id, d]) => ({ id, ...d })) })));
      }
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
      return send(res, 405, { error: 'method not allowed' });
    } catch (e) {
      return send(res, 400, { error: String(e.message || e) });
    }
  });

  const ready = new Promise((resolve) => server.listen(port, host, () => {
    const a = server.address();
    origin = `http://${host === '127.0.0.1' ? 'localhost' : host}:${a.port}`;
    resolve();
  }));

  return {
    ready, server, agents, queueTask, setFace, links,
    get origin() { return origin; },
    close: () => new Promise((r) => server.close(() => r())),
  };
}

// ---- CLI -------------------------------------------------------------------------
const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };
  const mc = startMockCompany({ port: Number(arg('port', process.env.PORT || 8787)), replyDelayMs: Number(arg('reply-ms', 3000)) });
  await mc.ready;
  const printLinks = () => {
    console.log(`\nPico Brew mock company running at ${mc.origin}`);
    console.log('Pairing links (single use, valid 15 min — open one in Chrome):');
    for (const [kind, link] of Object.entries(mc.links())) console.log(`  ${kind.padEnd(10)} ${link}`);
    console.log(`\nDemo mode without pairing: ${mc.origin}/?ai=mock`);
    console.log('Type a line + Enter to send it as a task to every agent (e.g. "Greet Anna from Acme and offer coffee").');
    console.log('Commands: "pair" new links · "events" list events · "face robot #f59e0b" change the receptionist face · Ctrl+C quit\n');
  };
  printLinks();
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const t = line.trim();
    if (!t) return;
    if (t === 'pair') return printLinks();
    if (t === 'events') {
      for (const a of mc.agents.values()) for (const e of a.events.values()) console.log(`  ${a.config.name}: ${e.kind} ${e.text.replace(/\n/g, ' | ')}`);
      return;
    }
    const fm = t.match(/^face\s+(friendly|orb|robot|minimal)(?:\s+(#[0-9a-f]{6}))?$/i);
    if (fm) { mc.setFace('reception', { style: fm[1].toLowerCase(), ...(fm[2] ? { color: fm[2] } : {}) }); return; }
    mc.queueTask(t);
  });
  const stop = () => { rl.close(); mc.close().then(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
