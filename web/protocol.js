// Protocol client for docs/PROTOCOL.md (v1): claim, config, events, inbox,
// plus the durable outbox and the inbox cursor. fetch and storage are
// injected so the module runs in Node tests unchanged.
import { createOutbox } from './lib/outbox.js';
import { uuid } from './lib/uuid.js';
import { normalizeApi } from './lib/pairing.js';
import { normalizeFace } from './lib/face.js';

export const BASE = '/api/agent/v1';
export const EVENT_KINDS = ['lead', 'order', 'minutes', 'visit', 'handoff', 'note'];

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const CLAIM_ERRORS = {
  401: 'This pairing link is invalid or has expired. Create a new one in the PicoCEO console.',
  409: 'This pairing link was already used. Create a new one in the PicoCEO console.',
  410: 'This agent was deleted in the PicoCEO console.',
  503: 'The company is not running right now. Try again in a minute.',
};

async function call(fetchImpl, url, { method = 'GET', token, body, timeoutMs = 15000 } = {}) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetchImpl(url, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl?.signal,
    });
  } catch (e) {
    throw new ApiError(0, e?.name === 'AbortError' ? 'Request timed out' : `Network error: ${e?.message || e}`);
  } finally { if (timer) clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, (data && (data.error || data.message)) || `HTTP ${res.status}`);
  return data;
}

/** POST /claim — exchanges a pairing token for a device token + AgentConfig. */
export async function claim(api, pairToken, { deviceName = 'Web agent', platform = 'web', fetchImpl = globalThis.fetch } = {}) {
  const origin = normalizeApi(api);
  if (!origin) throw new ApiError(0, 'The pairing link has no company address (api=…).');
  try {
    const r = await call(fetchImpl, `${origin}${BASE}/claim`, { method: 'POST', body: { pair_token: pairToken, device_name: deviceName, platform } });
    if (!r || !r.device_token || !r.agent) throw new ApiError(502, 'Unexpected response from the company.');
    return { api: origin, token: r.device_token, config: normalizeConfig(r.agent) };
  } catch (e) {
    if (e instanceof ApiError && CLAIM_ERRORS[e.status]) throw new ApiError(e.status, CLAIM_ERRORS[e.status]);
    throw e;
  }
}

/** Defensive defaults so a partial AgentConfig never breaks the UI. */
export function normalizeConfig(c = {}) {
  const kind = ['reception', 'secretary', 'orders'].includes(c.kind) ? c.kind : 'reception';
  return {
    id: String(c.id || ''),
    name: String(c.name || 'Agent'),
    kind,
    company: { name: String(c.company?.name || 'Company') },
    reports_to: String(c.reports_to || ''),
    persona: String(c.persona || ''),
    greeting: String(c.greeting || 'Hello! How can I help?'),
    knowledge: String(c.knowledge || '').slice(0, 6000),
    menu: Array.isArray(c.menu) ? c.menu.filter((m) => m && m.name).map((m) => ({ name: String(m.name), price: String(m.price ?? ''), ...(m.desc ? { desc: String(m.desc) } : {}) })) : [],
    language: String(c.language || 'en-US'),
    privacy: c.privacy === 'on_device_only' ? 'on_device_only' : 'prefer_on_device',
    face: normalizeFace(c.face),
  };
}

/** Authenticated client for one paired device. */
export function createApi({ api, token, fetchImpl = globalThis.fetch }) {
  const base = `${normalizeApi(api)}${BASE}`;
  return {
    config: async () => normalizeConfig(await call(fetchImpl, `${base}/config`, { token })),
    postEvents: (events) => call(fetchImpl, `${base}/events`, { method: 'POST', token, body: { events } }),
    inbox: (after, onDevice) => call(fetchImpl, `${base}/inbox?after=${encodeURIComponent(after || 0)}&on_device=${onDevice ? 1 : 0}`, { token }),
  };
}

/** Builds a protocol Event. */
export function makeEvent({ kind, session, text, data, inference }) {
  if (!EVENT_KINDS.includes(kind)) throw new Error(`bad event kind ${kind}`);
  const e = { id: uuid(), kind, session: String(session || ''), text: String(text || '').slice(0, 4000), at: new Date().toISOString() };
  if (data && typeof data === 'object') e.data = data;
  if (inference === 'on_device' || inference === 'in_cloud') e.inference = inference;
  return e;
}

// ---- persisted pairing state -----------------------------------------------------

const PAIR_KEY = 'pca.pair';

export function loadPairing(storage) {
  try {
    const v = JSON.parse(storage.getItem(PAIR_KEY) || 'null');
    if (v && v.api && v.token && v.config) return { cursor: 0, ...v, config: normalizeConfig(v.config) };
  } catch { /* ignore */ }
  return null;
}
export function savePairing(storage, p) { storage.setItem(PAIR_KEY, JSON.stringify(p)); }
export function clearPairing(storage) { storage.removeItem(PAIR_KEY); }

// ---- inbox poller ------------------------------------------------------------------

/**
 * Polls the inbox: every fastMs while a handoff is open, slowMs otherwise.
 * The cursor (`after`) is advanced only after onItems ran, and persisted by
 * the caller through onCursor, so items are never skipped across reloads.
 */
export function createInboxPoller({ fetchInbox, getCursor, onCursor, onItems, onStatus, isOnDevice = () => false, fastMs = 4000, slowMs = 30000 }) {
  let timer = null, fast = false, stopped = true, running = false;
  async function tick() {
    if (stopped) return;
    if (running) return;
    running = true;
    try {
      const r = await fetchInbox(getCursor(), await isOnDevice());
      const items = Array.isArray(r?.items) ? r.items.filter((i) => i && typeof i.seq === 'number' && i.seq > getCursor()) : [];
      items.sort((a, b) => a.seq - b.seq);
      if (items.length) await onItems(items);
      const seq = Math.max(getCursor(), typeof r?.seq === 'number' ? r.seq : 0, ...items.map((i) => i.seq));
      if (seq !== getCursor()) onCursor(seq);
      onStatus?.({ ok: true });
    } catch (e) {
      onStatus?.({ ok: false, error: e });
    } finally {
      running = false;
      schedule();
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(tick, fast ? fastMs : slowMs);
  }
  return {
    start() { if (!stopped) return; stopped = false; tick(); },
    stop() { stopped = true; clearTimeout(timer); },
    setFast(v) { const was = fast; fast = !!v; if (v && !was) { clearTimeout(timer); tick(); } else schedule(); },
    pollNow() { clearTimeout(timer); return tick(); },
    get fast() { return fast; },
  };
}

export { createOutbox };
