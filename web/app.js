// PICOCEO Agent — web client. Wires pairing, the protocol client, the hybrid
// AI layer and the three agent modes (reception · secretary · orders).
import { parsePairInput, stripPairHash, isExpired } from './lib/pairing.js';
import {
  claim, createApi, makeEvent, loadPairing, savePairing, clearPairing, createInboxPoller, createOutbox,
} from './protocol.js';
import { createAI, createMockAI, createHybridModel, deviceCapability, sourceLabel } from './ai.js';
import { DEMO_CONFIGS, SAMPLE_MEETING } from './lib/demo.js';
import * as P from './lib/prompts.js';
import { normalizeReception, normalizeOrders, normalizeMinutes } from './lib/parse.js';
import { cartTotal, cartSummary, validateCart } from './lib/cart.js';
import { cleanLines, chunkLines, shouldRoll, mergeNotes, groupForReduce, minutesText, LINES_PER_ROLL } from './lib/transcript.js';
import { isGreetTask, greetDelayMs } from './lib/tasks.js';
import { createListener, speak, stopSpeaking, speechSupport } from './speech.js';
import { uuid } from './lib/uuid.js';
import { faceMarkup, normalizeFace, mouthTrack, stateLabel, FACE_STATES } from './lib/face.js';

const FIREBASE = 'https://www.gstatic.com/firebasejs/13.4.0';
const params = new URLSearchParams(location.search);
const FORCE_MOCK = params.get('ai') === 'mock';
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const KIND_LABEL = { reception: 'Reception', secretary: 'Meeting secretary', orders: 'Order taking' };

// localStorage can throw (private mode, quotas): never let that break the app.
const storage = {
  getItem: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  setItem: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  removeItem: (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const getJSON = (k, d) => { try { return JSON.parse(storage.getItem(k)) ?? d; } catch { return d; } };
const setJSON = (k, v) => storage.setItem(k, JSON.stringify(v));

const ICON = {
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" fill="currentColor"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-2-6-8-2z" fill="currentColor"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 20a2 2 0 0 0 4 0" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg>',
};

// ---- app state -------------------------------------------------------------------

const app = {
  mode: null,            // 'paired' | 'demo' | null
  pairing: null,         // {api, token, config, cursor, deviceName}
  cfg: null,             // AgentConfig in use
  ai: null,
  aiInfo: { kind: 'none', capability: 'unavailable', note: '' },
  lastSource: null,
  outbox: null,
  poller: null,
  api: null,
  view: null,
  apiOk: true,
  apiError: '',
  handoffs: new Set(),   // sessions waiting for a company reply
  tasks: [],
  fbApp: null,
  sdk: null,
  demoSeq: 0,
  timers: new Set(),
};

// ---- small UI helpers ---------------------------------------------------------------

function toast(msg, tone = '') {
  const el = document.createElement('div');
  el.className = `toast ${tone}`;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.classList.add('out'), 3800);
  setTimeout(() => el.remove(), 4300);
}

function banner(html, tone = 'info') {
  const b = $('#banner');
  if (!html) { b.hidden = true; b.innerHTML = ''; return; }
  b.className = `banner ${tone}`;
  b.innerHTML = html;
  b.hidden = false;
}

function badge(r) {
  if (!r) return '';
  const mock = app.aiInfo.kind === 'mock';
  return `<span class="src ${r.source === 'on_device' ? 'dev' : 'cloud'}" title="${r.source === 'on_device' ? 'Ran on this device (Gemini Nano via Firebase AI Logic)' : 'Ran in the cloud (Gemini via Firebase AI Logic)'}">${esc(sourceLabel(r.source, r.ms, mock))}</span>`;
}

function later(fn, ms) {
  const t = setTimeout(() => { app.timers.delete(t); fn(); }, ms);
  app.timers.add(t);
  return t;
}

// ---- theme ----------------------------------------------------------------------------

function applyTheme() {
  const t = storage.getItem('pca.theme') || 'auto';
  if (t === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

// ---- AI ---------------------------------------------------------------------------------

async function loadFirebase() {
  if (app.sdk) return true;
  let cfg;
  try { cfg = await import('./firebase-config.js'); } catch { return false; }
  if (!cfg?.firebaseConfig?.apiKey) return false;
  const [{ initializeApp }, { initializeAppCheck, ReCaptchaEnterpriseProvider }, aiSdk] = await Promise.all([
    import(`${FIREBASE}/firebase-app.js`),
    import(`${FIREBASE}/firebase-app-check.js`),
    import(`${FIREBASE}/firebase-ai.js`),
  ]);
  app.fbApp = initializeApp(cfg.firebaseConfig);
  if (['localhost', '127.0.0.1'].includes(location.hostname)) self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  initializeAppCheck(app.fbApp, { provider: new ReCaptchaEnterpriseProvider(cfg.recaptchaEnterpriseSiteKey || 'debug'), isTokenAutoRefreshEnabled: true });
  app.sdk = aiSdk;
  return true;
}

async function initAI(cfg) {
  if (FORCE_MOCK) {
    app.ai = createMockAI({ source: params.get('src') === 'cloud' ? 'in_cloud' : 'on_device' });
    app.aiInfo = { kind: 'mock', capability: 'mock', note: 'Mock model (?ai=mock): deterministic rules, no Firebase. Remove ?ai=mock to use Gemini.' };
    return renderStatus();
  }
  let ok = false, err = '';
  try { ok = await loadFirebase(); } catch (e) { err = e.message || String(e); }
  if (!ok) {
    app.ai = createMockAI();
    app.aiInfo = {
      kind: 'mock', capability: 'mock',
      note: err ? `Could not load Firebase (${err}). Using the built-in mock model.` : 'Firebase is not configured (copy web/firebase-config.example.js to firebase-config.js). Using the built-in mock model.',
    };
    return renderStatus();
  }
  app.ai = createAI(createHybridModel({ sdk: app.sdk, app: app.fbApp, privacy: cfg.privacy, language: cfg.language }));
  app.aiInfo = { kind: 'firebase', capability: await deviceCapability(), note: '' };
  renderStatus();
}

async function refreshCapability() {
  if (app.aiInfo.kind !== 'firebase') return;
  app.aiInfo.capability = await deviceCapability();
  renderStatus();
}

const onDeviceNow = () => app.aiInfo.kind === 'mock' ? app.ai?.provider?.kind === 'mock' && (params.get('src') !== 'cloud') : app.aiInfo.capability === 'on_device';

/** One model call. Returns {json, source, ms} or null (error already shown). */
async function runAI(task, built, schema, input, normalize) {
  try {
    const r = await app.ai.run({ task, prompt: built.prompt, schema, input, normalize, temperature: task === 'notes' || task === 'reduce' ? 0.1 : 0.3 });
    app.lastSource = r.source;
    renderStatus();
    return r;
  } catch (e) {
    console.error('AI call failed', e);
    const strict = app.cfg?.privacy === 'on_device_only' && app.aiInfo.kind === 'firebase';
    toast(strict && app.aiInfo.capability !== 'on_device'
      ? 'This agent is set to on-device only, and no on-device model is ready. Open the menu to download Gemini Nano.'
      : `AI error: ${e.message || e}`, 'error');
    refreshCapability();
    return null;
  }
}

async function downloadModel(btn, bar, note) {
  btn.disabled = true;
  note.textContent = 'Starting download…';
  try {
    await app.ai.prepare(currentSchema(), (p) => {
      const v = typeof p?.loaded === 'number' ? p.loaded : (p?.total ? p.loaded / p.total : 0);
      bar.value = v; note.textContent = `Downloading Gemini Nano… ${Math.round(v * 100)}%`;
    });
    note.textContent = 'Gemini Nano is ready on this device.';
  } catch (e) {
    note.textContent = `Download failed: ${e.message || e}`;
  }
  btn.disabled = false;
  refreshCapability();
}

function currentSchema() {
  const k = app.cfg?.kind;
  return k === 'orders' ? P.ordersSchema(app.cfg.menu) : k === 'secretary' ? P.minutesSchema() : P.receptionSchema();
}

// ---- events, outbox, inbox ----------------------------------------------------------------

function emit(kind, session, text, data, inference) {
  const e = app.outbox.enqueue(makeEvent({ kind, session, text, data, inference }));
  app.outbox.flush();
  return e;
}

function setupTransport() {
  app.poller?.stop();
  app.timers.forEach(clearTimeout); app.timers.clear();
  app.handoffs.clear();
  if (app.mode === 'paired') {
    app.api = createApi({ api: app.pairing.api, token: app.pairing.token });
    app.outbox = createOutbox({
      storage, key: 'pca.outbox',
      send: async (events) => {
        try { const r = await app.api.postEvents(events); setApi(true); return r; } catch (e) { setApi(false, e); throw e; }
      },
      onChange: renderStatus,
    });
    app.poller = createInboxPoller({
      fetchInbox: (after, onDev) => app.api.inbox(after, onDev),
      getCursor: () => app.pairing.cursor || 0,
      onCursor: (seq) => { app.pairing.cursor = seq; savePairing(storage, app.pairing); },
      onItems: handleInbox,
      onStatus: (s) => setApi(s.ok, s.error),
      isOnDevice: async () => onDeviceNow(),
      fastMs: 4000, slowMs: 30000,
    });
    app.poller.start();
  } else {
    // Demo: no company. Events are kept locally (Outbox panel) and a simulated
    // team answers handoffs after 3 s, so the whole loop can be tried.
    app.api = null;
    app.outbox = createOutbox({
      storage, key: 'pca.demo.outbox',
      send: async (events) => {
        for (const e of events) {
          if (e.kind === 'handoff') {
            later(() => handleInbox([{ seq: ++app.demoSeq, kind: 'reply', session: e.session, at: new Date().toISOString(), text: demoReply(e.data?.question || '') }]), 3000);
          }
        }
        return { accepted: events.length };
      },
      onChange: renderStatus,
    });
  }
  app.outbox.flush();
}

function demoReply(q) {
  if (/park/i.test(q)) return 'From the team: both visitor spaces behind the building are free — go ahead!';
  if (/allerg|nut|gluten/i.test(q)) return 'From the kitchen: the banana bread contains walnuts; the butter croissant is nut-free but made in a kitchen that handles nuts.';
  return 'From the team (demo): thanks for waiting — someone will be with you in a couple of minutes.';
}

function setApi(ok, err) {
  const was = app.apiOk;
  app.apiOk = ok;
  app.apiError = ok ? '' : (err?.status === 401 ? 'Device is no longer authorized — pair again.' : (err?.message || 'Cannot reach the company'));
  if (ok && !was) app.outbox?.resetBackoff();
  renderStatus();
}

async function handleInbox(items) {
  for (const it of items) {
    if (it.kind === 'reply') {
      const handled = app.view?.onReply?.(it);
      app.handoffs.delete(it.session);
      if (!handled) toast(`Reply from the team: ${it.text}`);
    } else if (it.kind === 'task') {
      addTask(it);
    } else if (it.kind === 'config') {
      await refreshConfig();
    }
  }
  app.poller?.setFast(app.handoffs.size > 0);
}

/**
 * Re-reads the agent's config after the company changed it. A new face is
 * applied in place, so a conversation in progress is not interrupted; any
 * other change remounts the agent.
 */
async function refreshConfig() {
  if (app.mode !== 'paired' || !app.api) return;
  let c;
  try { c = await app.api.config(); } catch { return; }
  const old = app.pairing.config;
  if (JSON.stringify(c) === JSON.stringify(old)) return;
  app.pairing.config = c;
  savePairing(storage, app.pairing);
  const onlyFace = JSON.stringify({ ...c, face: null }) === JSON.stringify({ ...old, face: null });
  if (onlyFace && app.view?.setFace) { app.cfg = c; app.view.setFace(c.face); toast('New look from the company', 'ok'); return; }
  await enter(c);
}

function openHandoff(session) {
  app.handoffs.add(session);
  app.poller?.setFast(true);
}

// ---- tasks (proactive instructions from the company) ----------------------------------------

const taskKey = () => (app.mode === 'paired' ? `pca.tasks.${app.pairing.config.id}` : 'pca.demo.tasks');

function addTask(item) {
  if (app.tasks.some((t) => t.seq === item.seq && t.text === item.text)) return;
  const t = { id: uuid(), seq: item.seq, text: item.text, at: item.at || new Date().toISOString(), done: false };
  app.tasks.push(t);
  setJSON(taskKey(), app.tasks.slice(-20));
  renderTasks();
  scheduleTask(t);
  toast('New instruction from the company');
}

function scheduleTask(t) {
  if (t.done || app.cfg?.kind !== 'reception' || !isGreetTask(t.text)) return;
  const delay = greetDelayMs(t.text);
  if (delay === null) return;
  t.scheduled = true;
  later(() => { if (!t.done) actOnTask(t); }, delay);
  renderTasks();
}

async function actOnTask(t) {
  if (t.busy || t.done) return;
  t.busy = true; renderTasks();
  const ok = await app.view?.proactive?.(t);
  t.busy = false;
  if (ok !== false) completeTask(t);
  else renderTasks();
}

function completeTask(t) {
  t.done = true;
  setJSON(taskKey(), app.tasks.slice(-20));
  renderTasks();
}

function renderTasks() {
  const open = app.tasks.filter((t) => !t.done);
  $('#tasks').innerHTML = open.map((t) => `
    <div class="task" data-id="${t.id}">
      <span class="task-icon">${ICON.bell}</span>
      <div class="task-body"><div class="task-label">Instruction from ${esc(app.cfg?.company.name || 'the company')}</div><div class="task-text">${esc(t.text)}</div>
      ${t.scheduled && !t.busy ? '<div class="task-meta">I will do this at the right time.</div>' : ''}</div>
      <div class="task-actions">
        ${app.cfg?.kind === 'reception' && isGreetTask(t.text) ? `<button class="btn sm primary" data-act="do" ${t.busy ? 'disabled' : ''}>${t.busy ? 'Greeting…' : 'Greet now'}</button>` : ''}
        <button class="btn sm ghost" data-act="done">Done</button>
      </div>
    </div>`).join('');
}

$('#tasks').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const t = app.tasks.find((x) => x.id === b.closest('.task').dataset.id);
  if (!t) return;
  if (b.dataset.act === 'do') actOnTask(t); else completeTask(t);
});

// ---- status bar --------------------------------------------------------------------------------

function renderStatus() {
  const net = $('#pill-net');
  const online = navigator.onLine;
  let netTone = 'ok', netLbl = 'Online';
  if (app.mode === 'demo') { netTone = 'muted'; netLbl = 'Demo · local'; }
  else if (!app.mode) { netTone = online ? 'ok' : 'bad'; netLbl = online ? 'Online' : 'Offline'; }
  else if (!online) { netTone = 'bad'; netLbl = 'Offline'; }
  else if (!app.apiOk) { netTone = 'warn'; netLbl = 'Reconnecting'; }
  net.className = `pill ${netTone}`;
  $('.lbl', net).textContent = netLbl;
  net.title = app.apiError || (app.mode === 'paired' ? `Connected to ${app.pairing.api}` : netLbl);

  const pending = app.outbox?.snapshot().pending.length || 0;
  const ob = $('#pill-outbox');
  ob.hidden = !pending;
  $('.lbl', ob).textContent = `${pending} queued`;

  const ai = $('#pill-ai');
  const { kind, capability } = app.aiInfo;
  let tone = 'muted', lbl = 'AI…';
  if (kind === 'mock') { tone = 'dev'; lbl = app.lastSource === 'in_cloud' ? 'Mock · cloud' : 'Mock · on device'; }
  else if (kind === 'firebase') {
    const strict = app.cfg?.privacy === 'on_device_only';
    if (capability === 'on_device') { tone = 'dev'; lbl = app.lastSource === 'in_cloud' ? 'Nano ready · last: cloud' : 'Gemini Nano · on device'; }
    else if (strict) { tone = 'bad'; lbl = 'On-device model needed'; }
    else if (capability === 'downloadable' || capability === 'downloading') { tone = 'cloud'; lbl = 'Cloud · Nano available'; }
    else { tone = 'cloud'; lbl = 'Gemini · cloud'; }
  }
  ai.hidden = !app.cfg;
  ai.className = `pill ${tone}`;
  $('.lbl', ai).textContent = lbl;

  const who = $('#who');
  who.textContent = app.cfg ? `${app.cfg.company.name} · ${app.cfg.name}` : 'Not paired';
  if (!$('#drawer').hidden && document.body.classList.contains('drawer-open')) renderDrawerOutbox();
  app.view?.onStatus?.();
}

window.addEventListener('online', () => { app.outbox?.resetBackoff(); app.outbox?.flush(); app.poller?.pollNow(); renderStatus(); });
window.addEventListener('offline', renderStatus);
setInterval(() => { if (app.outbox?.due()) app.outbox.flush(); }, 3000);

// ---- drawer (settings, pairing, outbox) ----------------------------------------------------------

function openDrawer(focus) {
  renderDrawer();
  document.body.classList.add('drawer-open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  $('#scrim').hidden = false;
  if (focus) $(`#${focus}`)?.scrollIntoView({ block: 'start' });
}
function closeDrawer() {
  document.body.classList.remove('drawer-open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#scrim').hidden = true;
}
$('#open-drawer').onclick = () => openDrawer();
$('#close-drawer').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;
$('#pill-outbox').onclick = () => openDrawer('sec-outbox');
$('#pill-net').onclick = () => openDrawer(app.mode ? 'sec-company' : null);
$('#pill-ai').onclick = () => openDrawer('sec-ai');
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

function renderDrawer() {
  const cfg = app.cfg;
  const theme = storage.getItem('pca.theme') || 'auto';
  const cap = app.aiInfo;
  const capText = cap.kind === 'mock' ? cap.note
    : cap.capability === 'on_device' ? 'Gemini Nano is ready in this browser. Conversations are processed on this device.'
      : cap.capability === 'downloadable' || cap.capability === 'downloading' ? 'This Chrome can run Gemini Nano. Download it to keep conversations on this device; until then Gemini in the cloud is used.'
        : 'No on-device model here (needs desktop Chrome 139+ with the Prompt API). Gemini in the cloud is used via Firebase AI Logic.';
  const privacy = cfg?.privacy === 'on_device_only'
    ? '<strong>On-device only.</strong> Conversation text never goes to the cloud model (InferenceMode.ONLY_ON_DEVICE).'
    : '<strong>Prefer on-device.</strong> Gemini Nano when available, otherwise Gemini in the cloud (InferenceMode.PREFER_ON_DEVICE).';

  $('#drawer-body').innerHTML = `
    <section id="sec-company" class="dsec">
      <h3>Company</h3>
      ${app.mode === 'paired' ? `
        <dl class="kv">
          <dt>Company</dt><dd>${esc(cfg.company.name)}</dd>
          <dt>Agent</dt><dd>${esc(cfg.name)} · ${esc(KIND_LABEL[cfg.kind])}</dd>
          <dt>Reports to</dt><dd>${esc(cfg.reports_to || '—')}</dd>
          <dt>Server</dt><dd class="mono">${esc(app.pairing.api)}</dd>
          <dt>Status</dt><dd>${app.apiOk ? 'Connected' : esc(app.apiError)}</dd>
        </dl>
        <div class="row"><button class="btn ghost" id="d-refresh">Refresh config</button><button class="btn danger" id="d-unpair">Unpair this device</button></div>`
      : `
        ${app.mode === 'demo' ? '<p class="muted">Demo mode: nothing leaves this device. Events are kept in the Outbox below, and a simulated team answers handoffs.</p>' : ''}
        <label class="lbl-sm" for="d-pair">Pair with your company</label>
        <p class="muted small">In PicoCEO: Simple mode → Agents → New agent. Open the link or QR code on this device, or paste it here.</p>
        <div class="row nowrap"><input id="d-pair" class="input" placeholder="Paste pairing link or token"><button class="btn primary" id="d-pair-go">Pair</button></div>`}
    </section>
    ${app.mode !== 'paired' ? `
    <section class="dsec">
      <h3>Demo scenarios</h3>
      <div class="demo-list">${DEMO_CONFIGS.map((d) => `
        <button class="demo-item ${app.mode === 'demo' && cfg?.id === d.id ? 'on' : ''}" data-demo="${d.id}">
          <span class="demo-kind">${esc(KIND_LABEL[d.kind])}</span><span class="demo-name">${esc(d.company.name)} · ${esc(d.name)}</span>
        </button>`).join('')}</div>
      ${app.mode === 'demo' ? `
        <label class="lbl-sm" for="d-task">Company console (simulated)</label>
        <div class="row nowrap"><input id="d-task" class="input" placeholder="e.g. Greet Anna from Acme and offer coffee"><button class="btn ghost" id="d-task-go">Send task</button></div>
        <button class="btn ghost sm" id="d-exit">Leave demo</button>` : ''}
    </section>` : ''}
    <section id="sec-ai" class="dsec">
      <h3>AI · Firebase AI Logic</h3>
      <p class="small">${privacy}</p>
      <p class="muted small">${esc(capText)}</p>
      ${cap.kind === 'firebase' && cap.capability !== 'on_device' && cap.capability !== 'unavailable' ? `
        <div class="dl"><button class="btn primary" id="d-dl">Download Gemini Nano</button><progress id="d-dl-bar" max="1" value="0"></progress><div class="muted small" id="d-dl-note"></div></div>` : ''}
      <p class="muted small">Cloud model: ${esc('gemini-3.5-flash-lite')} · every answer is badged with where it ran and how long it took.</p>
    </section>
    <section id="sec-outbox" class="dsec">
      <div class="row between"><h3>Outbox</h3><button class="btn sm ghost" id="d-retry">Retry now</button></div>
      <div id="d-outbox"></div>
    </section>
    <section class="dsec">
      <h3>Appearance</h3>
      <div class="seg" role="radiogroup">${['auto', 'light', 'dark'].map((t) => `<button role="radio" aria-checked="${t === theme}" data-theme-set="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
    </section>
    <p class="muted small foot">PICOCEO Agent · protocol v1 · <span class="mono">${esc(location.host)}</span></p>`;
  renderDrawerOutbox();

  const body = $('#drawer-body');
  body.querySelectorAll('[data-demo]').forEach((b) => { b.onclick = () => { closeDrawer(); startDemo(b.dataset.demo); }; });
  body.querySelectorAll('[data-theme-set]').forEach((b) => { b.onclick = () => { storage.setItem('pca.theme', b.dataset.themeSet); applyTheme(); renderDrawer(); }; });
  $('#d-retry', body).onclick = () => { app.outbox?.resetBackoff(); app.outbox?.flush({ force: true }); };
  const pairGo = $('#d-pair-go', body);
  if (pairGo) {
    const go = () => { const v = $('#d-pair', body).value; closeDrawer(); pairFrom(v); };
    pairGo.onclick = go;
    $('#d-pair', body).onkeydown = (e) => { if (e.key === 'Enter') go(); };
  }
  const unpair = $('#d-unpair', body);
  if (unpair) unpair.onclick = () => { if (confirm('Unpair this device? Queued events that were not sent will be discarded.')) { closeDrawer(); doUnpair(); } };
  const refresh = $('#d-refresh', body);
  if (refresh) refresh.onclick = async () => {
    try { const c = await app.api.config(); app.pairing.config = c; savePairing(storage, app.pairing); toast('Config updated'); closeDrawer(); await enter(c); } catch (e) { toast(`Could not refresh: ${e.message}`, 'error'); }
  };
  const tgo = $('#d-task-go', body);
  if (tgo) {
    const send = () => { const v = $('#d-task', body).value.trim(); if (!v) return; handleInbox([{ seq: ++app.demoSeq, kind: 'task', text: v, at: new Date().toISOString() }]); $('#d-task', body).value = ''; closeDrawer(); };
    tgo.onclick = send;
    $('#d-task', body).onkeydown = (e) => { if (e.key === 'Enter') send(); };
  }
  const exit = $('#d-exit', body);
  if (exit) exit.onclick = () => { storage.removeItem('pca.demo'); closeDrawer(); app.mode = null; app.cfg = null; setupNone(); };
  const dl = $('#d-dl', body);
  if (dl) dl.onclick = () => downloadModel(dl, $('#d-dl-bar', body), $('#d-dl-note', body));
}

function renderDrawerOutbox() {
  const el = $('#d-outbox');
  if (!el || !app.outbox) { if (el) el.innerHTML = '<p class="muted small">Nothing yet.</p>'; return; }
  const s = app.outbox.snapshot();
  const rows = s.log.slice(0, 30);
  el.innerHTML = `
    ${s.pending.length ? `<p class="small warn-text">${s.pending.length} waiting to send${s.lastError ? ` — ${esc(s.lastError)}` : ''}</p>` : ''}
    ${rows.length ? `<ul class="ob-list">${rows.map((x) => `
      <li class="ob ${x.status}">
        <div class="ob-top"><span class="tag">${esc(x.event.kind)}</span><span class="ob-st">${x.status === 'sent' ? (app.mode === 'demo' ? 'kept locally' : 'delivered') : esc(x.status)}</span><time>${new Date(x.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>
        <div class="ob-text">${esc(x.event.text)}</div>
        ${x.event.inference ? `<div class="ob-meta">AI: ${x.event.inference === 'on_device' ? 'on device' : 'cloud'}</div>` : ''}
        ${x.error ? `<div class="ob-meta error-text">${esc(x.error)}</div>` : ''}
      </li>`).join('')}</ul>` : '<p class="muted small">No events yet. Leads, visits, handoffs, orders and minutes appear here.</p>'}`;
}

// ---- pairing / demo lifecycle ------------------------------------------------------------------

function deviceName() {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'device';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return `${br} on ${os}`;
}

async function pairFrom(input) {
  const p = parsePairInput(input, app.pairing?.api || '');
  if (!p) { toast('That does not look like a PicoCEO pairing link or token.', 'error'); return; }
  if (!p.api) { toast('This token has no company address. Paste the full pairing link instead.', 'error'); return; }
  if (isExpired(p.token)) { toast('This pairing link has expired. Create a new one in the PicoCEO console.', 'error'); return; }
  $('#view').innerHTML = `<div class="center-screen"><div class="spinner"></div><p>Pairing with your company…</p></div>`;
  try {
    const c = await claim(p.api, p.token, { deviceName: deviceName(), platform: 'web' });
    if (app.mode === 'paired') app.outbox?.clear();
    app.pairing = { api: c.api, token: c.token, config: c.config, cursor: 0, deviceName: deviceName() };
    savePairing(storage, app.pairing);
    storage.removeItem('pca.demo');
    app.mode = 'paired';
    toast(`Paired with ${c.config.company.name} as ${c.config.name}`, 'ok');
    await enter(c.config);
  } catch (e) {
    toast(e.message || 'Pairing failed', 'error');
    boot(true);
  }
}

function doUnpair() {
  app.outbox?.clear();
  app.poller?.stop();
  storage.removeItem(taskKey());
  clearPairing(storage);
  app.pairing = null; app.mode = null; app.cfg = null; app.tasks = [];
  toast('Device unpaired');
  setupNone();
}

async function startDemo(id, kindOverride) {
  const base = DEMO_CONFIGS.find((d) => d.id === id) || DEMO_CONFIGS[0];
  app.mode = 'demo';
  setJSON('pca.demo', { id: base.id, kind: kindOverride || base.kind });
  await enter({ ...base });
}

/** Mounts the agent for a config (after pairing, on reload, or switching demo). */
async function enter(cfg) {
  app.view?.destroy?.();
  app.view = null;
  app.cfg = cfg;
  document.title = `${cfg.name} · ${cfg.company.name} — PICOCEO Agent`;
  document.documentElement.lang = cfg.language || 'en';
  setupTransport();
  app.tasks = getJSON(taskKey(), []).filter((t) => !t.done);
  if (app.mode === 'demo') app.demoSeq = Math.max(app.demoSeq, ...app.tasks.map((t) => t.seq || 0));
  await initAI(cfg);
  banner(app.aiInfo.kind === 'mock' && !FORCE_MOCK ? esc(app.aiInfo.note) : '', 'warn');
  mountView(cfg.kind);
  app.tasks.forEach(scheduleTask);
  renderTasks();
  renderStatus();
}

function setupNone() {
  app.view?.destroy?.();
  app.view = null;
  app.poller?.stop();
  app.outbox = null;
  app.tasks = [];
  renderTasks();
  banner('');
  document.body.dataset.kind = '';
  renderStatus();
  renderWelcome();
}

function mountView(kind) {
  document.body.dataset.kind = kind;
  const root = $('#view');
  root.innerHTML = '';
  app.view = (kind === 'secretary' ? SecretaryView : kind === 'orders' ? OrdersView : ReceptionView)(root, app.cfg);
}

// ---- welcome -----------------------------------------------------------------------------------

function renderWelcome() {
  $('#view').innerHTML = `
    <section class="welcome">
      <div class="welcome-hero">
        <img src="icon.svg" alt="" width="64" height="64">
        <h1>Your company's front line, on this device.</h1>
        <p class="lead">A PICOCEO Agent talks to people — visitors, meeting rooms, diners — and reports to your AI company. It thinks with <strong>Gemini Nano on this device</strong> when it can, and with Gemini in the cloud when it must, through Firebase AI Logic.</p>
      </div>
      <div class="welcome-grid">
        <div class="card">
          <h2>Pair with your company</h2>
          <p class="muted">Create an agent in PicoCEO (Simple mode → Agents → New agent), then open its link or QR code on this device — or paste it here.</p>
          <div class="row nowrap"><input id="w-pair" class="input" placeholder="https://…#pair=pca1.…&api=…"><button class="btn primary" id="w-pair-go">Pair</button></div>
        </div>
        <div class="card">
          <h2>Try a demo</h2>
          <p class="muted">Pico Brew, a small coffee roaster. Nothing is sent anywhere; events appear in the Outbox.</p>
          <div class="demo-cards">${DEMO_CONFIGS.map((d) => `
            <button class="demo-card" data-demo="${d.id}">
              <span class="demo-kind">${esc(KIND_LABEL[d.kind])}</span>
              <span class="demo-name">${esc(d.name)}</span>
              <span class="demo-desc">${esc({ reception: 'Kiosk receptionist: answers, captures leads, calls the team.', orders: 'Phone ordering from the menu, sent to the kitchen.', secretary: 'Live captions → on-device minutes for the CEO.' }[d.kind])}</span>
            </button>`).join('')}</div>
        </div>
      </div>
    </section>`;
  const go = () => pairFrom($('#w-pair').value);
  $('#w-pair-go').onclick = go;
  $('#w-pair').onkeydown = (e) => { if (e.key === 'Enter') go(); };
  document.querySelectorAll('.demo-card').forEach((b) => { b.onclick = () => startDemo(b.dataset.demo); });
}

// ---- shared chat component ------------------------------------------------------------------------

function createChat(el) {
  const scroll = () => { el.scrollTop = el.scrollHeight; };
  return {
    add(role, text, meta = {}) {
      const b = document.createElement('div');
      b.className = `msg ${role}`;
      const who = role === 'user' ? '' : role === 'team' ? `<div class="msg-who">From ${esc(meta.from || 'the team')}</div>` : meta.label ? `<div class="msg-who">${esc(meta.label)}</div>` : '';
      b.innerHTML = `${who}<div class="msg-text">${esc(text)}</div>${meta.r ? `<div class="msg-meta">${badge(meta.r)}</div>` : ''}`;
      el.append(b); scroll();
      return b;
    },
    chip(html, tone = '') {
      const c = document.createElement('div');
      c.className = `chip-line ${tone}`;
      c.innerHTML = html;
      el.append(c); scroll();
      return c;
    },
    typing() {
      const t = document.createElement('div');
      t.className = 'msg agent typing';
      t.innerHTML = '<span></span><span></span><span></span>';
      el.append(t); scroll();
      return t;
    },
    clear() { el.innerHTML = ''; },
  };
}

function micButton(btn, { lang, onFinal, onInterim, onState }) {
  const sup = speechSupport();
  if (!sup.stt) { btn.hidden = true; return null; }
  const l = createListener({
    lang,
    onResult: (text, fin) => { if (fin) { l.stop(); onFinal(text); } else onInterim?.(text); },
    onState: (s, detail) => {
      btn.classList.toggle('live', s === 'listening');
      btn.innerHTML = s === 'listening' ? ICON.stop : ICON.mic;
      btn.setAttribute('aria-label', s === 'listening' ? 'Stop listening' : 'Speak');
      if (s === 'error') toast(detail, 'error');
      onState?.(s);
    },
  });
  btn.innerHTML = ICON.mic;
  btn.onclick = () => { stopSpeaking(); l.active ? l.stop() : l.start(); };
  return l;
}

// ---- reception -------------------------------------------------------------------------------------

function ReceptionView(root, cfg) {
  // Voice mode: the company-chosen face on top, the conversation as captions
  // below, and the agent listens again by itself after it speaks.
  let voiceMode = speechSupport().stt && getJSON('pca.mode', 'voice') === 'voice';
  root.innerHTML = `
    <section class="reception" id="r-root">
      <div class="r-tools">
        <button class="btn ghost sm" id="r-mode" ${speechSupport().stt ? '' : 'hidden'}></button>
      </div>
      <div class="v-stage" id="r-stage">
        <button class="v-face" id="r-face" type="button" aria-label="Talk to ${esc(cfg.name)}"></button>
        <div class="v-state" id="r-state" aria-live="polite"></div>
      </div>
      <div class="attract" id="r-attract">
        <div class="avatar xl">${esc(cfg.name[0] || 'A')}</div>
        <h1>${esc(cfg.greeting)}</h1>
        <button class="btn primary xl" id="r-start">Tap to start</button>
        <p class="muted">${esc(cfg.company.name)} · I can talk or you can type</p>
      </div>
      <div class="convo" id="r-convo" hidden>
        <div class="r-head">
          <div class="avatar">${esc(cfg.name[0] || 'A')}</div>
          <div class="r-title"><strong>${esc(cfg.name)}</strong><span class="muted">${esc(cfg.company.name)} reception</span></div>
          <button class="btn ghost sm" id="r-new">New visitor</button>
        </div>
        <div class="chat big" id="r-chat" aria-live="polite"></div>
        <div class="interim" id="r-interim"></div>
        <div class="composer big">
          <button class="mic xl" id="r-mic" aria-label="Speak"></button>
          <form id="r-form" class="type-form"><input id="r-input" class="input" autocomplete="off" placeholder="Type here…" aria-label="Message"><button class="btn primary" aria-label="Send">${ICON.send}</button></form>
        </div>
        <div class="r-foot">
          <label class="switch"><input type="checkbox" id="r-hands" ${getJSON('pca.handsfree', false) ? 'checked' : ''}><span>Hands-free (listen again after speaking)</span></label>
          <label class="switch"><input type="checkbox" id="r-voice" ${getJSON('pca.voice', true) ? 'checked' : ''}><span>Speak replies</span></label>
        </div>
      </div>
    </section>`;
  const chat = createChat($('#r-chat', root));
  let session = uuid(), history = [], busy = false, sent = new Set(), waiting = new Map(), destroyed = false;
  const face = createFaceView($('#r-face', root), $('#r-state', root), cfg);
  // Voice mode always speaks and always listens again; chat mode follows the switches.
  const voiceOn = () => voiceMode || $('#r-voice', root).checked;
  const hands = () => voiceMode || $('#r-hands', root).checked;
  $('#r-voice', root).onchange = (e) => { setJSON('pca.voice', e.target.checked); if (!e.target.checked) stopSpeaking(); };
  $('#r-hands', root).onchange = (e) => setJSON('pca.handsfree', e.target.checked);

  const mic = micButton($('#r-mic', root), {
    lang: cfg.language,
    onFinal: (t) => { $('#r-interim', root).textContent = ''; turn(t); },
    onInterim: (t) => { $('#r-interim', root).textContent = t; },
    onState: (s) => face.set(s === 'listening' ? 'listening' : busy ? 'thinking' : 'idle'),
  });

  function applyMode() {
    const r = $('#r-root', root);
    r.classList.toggle('voice', voiceMode);
    $('#r-mode', root).textContent = voiceMode ? 'Chat mode' : 'Voice mode';
    $('#r-mode', root).setAttribute('aria-label', voiceMode ? 'Switch to chat mode' : 'Switch to voice mode');
    $('#r-start', root).textContent = voiceMode ? 'Tap to talk' : 'Tap to start';
    face.set(face.state);
  }
  $('#r-mode', root).onclick = () => {
    voiceMode = !voiceMode;
    setJSON('pca.mode', voiceMode ? 'voice' : 'chat');
    applyMode();
    if (voiceMode && !$('#r-convo', root).hidden && !busy && mic && !mic.active) { stopSpeaking(); mic.start(); }
  };
  // The face is the big talk button: tap to interrupt, tap again to listen.
  $('#r-face', root).onclick = () => {
    if ($('#r-convo', root).hidden) { start(); return; }
    if (!mic) { $('#r-input', root).focus(); return; }
    face.stopTalking();
    stopSpeaking();
    mic.active ? mic.stop() : mic.start();
  };
  applyMode();

  async function say(text) {
    if (!voiceOn() || destroyed) { if (!destroyed) face.set('idle'); return; }
    await face.talk(text, cfg.language);
    if (hands() && mic && !destroyed && !busy) mic.start();
  }

  function start() {
    $('#r-attract', root).hidden = true;
    $('#r-convo', root).hidden = false;
    chat.add('agent', cfg.greeting, { label: cfg.name });
    history.push({ role: 'agent', text: cfg.greeting });
    say(cfg.greeting);
    if (!voiceMode) $('#r-input', root).focus({ preventScroll: true });
  }
  $('#r-start', root).onclick = start;
  $('#r-new', root).onclick = () => {
    stopSpeaking(); mic?.stop(); face.stopTalking();
    session = uuid(); history = []; sent = new Set(); waiting.clear();
    chat.clear(); start();
  };
  $('#r-form', root).onsubmit = (e) => {
    e.preventDefault();
    const v = $('#r-input', root).value.trim();
    if (!v) return;
    $('#r-input', root).value = '';
    turn(v);
  };

  async function turn(text) {
    if (busy) return;
    busy = true;
    stopSpeaking(); face.stopTalking();
    chat.add('user', text);
    const prior = history.slice();
    history.push({ role: 'user', text });
    face.set('thinking');
    const typing = chat.typing();
    const tasks = app.tasks.filter((t) => !t.done).map((t) => t.text);
    const r = await runAI('reception', P.buildReceptionPrompt(cfg, prior, text, { tasks }), P.receptionSchema(), { cfg, history: prior, text }, normalizeReception);
    typing.remove();
    let out = r?.json;
    if (!out) out = { reply: "Sorry, I'm having trouble right now — let me get someone from the team for you.", intent: 'handoff' };
    chat.add('agent', out.reply, { r, label: cfg.name });
    history.push({ role: 'agent', text: out.reply });
    const inference = r?.source;
    const to = cfg.reports_to || 'the team';
    if (out.intent === 'lead') {
      const k = `lead|${out.lead.name}|${out.lead.contact}`.toLowerCase();
      if (!sent.has(k)) {
        sent.add(k);
        emit('lead', session, `Lead: ${out.lead.name} (${out.lead.contact}) — ${out.lead.need || 'no details'}`, out.lead, inference);
        chat.chip(`${ICON.check} Lead sent to ${esc(to)}`, 'ok');
      }
    } else if (out.intent === 'visit') {
      const k = `visit|${out.visit.visitor}|${out.visit.host}`.toLowerCase();
      if (!sent.has(k)) {
        sent.add(k);
        emit('visit', session, `Visitor: ${out.visit.visitor}${out.visit.host ? ` to see ${out.visit.host}` : ''}${out.visit.purpose ? ` — ${out.visit.purpose}` : ''}`, out.visit, inference);
        chat.chip(`${ICON.check} ${esc(out.visit.host || to)} has been notified`, 'ok');
      }
    } else if (out.intent === 'handoff') {
      emit('handoff', session, `Visitor asked: ${text}`, { question: text }, inference);
      const chip = chat.chip('<span class="spinner sm"></span> Asked the team — waiting for their reply…', 'wait');
      waiting.set(session, chip);
      openHandoff(session);
    }
    busy = false;
    if (!voiceOn()) face.set('idle');
    say(out.reply);
  }

  return {
    setFace(f) { face.setFace(f); },
    onReply(item) {
      if (item.session !== session) return false;
      const chip = waiting.get(session);
      if (chip) { chip.className = 'chip-line ok'; chip.innerHTML = `${ICON.check} The team answered`; waiting.delete(session); }
      chat.add('team', item.text, { from: cfg.company.name });
      history.push({ role: 'team', text: item.text });
      say(item.text);
      return true;
    },
    async proactive(task) {
      if ($('#r-convo', root).hidden) { $('#r-attract', root).hidden = true; $('#r-convo', root).hidden = false; }
      face.set('thinking');
      const r = await runAI('task', P.buildTaskPrompt(cfg, task.text), P.receptionSchema(), { cfg, task: task.text }, normalizeReception);
      if (!r) { face.set('idle'); return false; }
      chat.chip(`${ICON.bell} Acting on: ${esc(task.text)}`, 'info');
      chat.add('agent', r.json.reply, { r, label: cfg.name });
      history.push({ role: 'agent', text: r.json.reply });
      say(r.json.reply);
      return true;
    },
    destroy() { destroyed = true; mic?.stop(); stopSpeaking(); face.destroy(); },
  };
}

// ---- the face (voice mode) -----------------------------------------------------------------------------

/**
 * Draws the company-chosen face into el and animates it: idle (breathing,
 * blinking), listening, thinking, and speaking — the mouth follows the speech
 * engine's word boundaries when it reports them, else a vowel-driven track.
 */
function createFaceView(el, stateEl, cfg) {
  let state = 'idle', raf = 0, talkId = 0;
  const draw = (f) => { el.innerHTML = faceMarkup(f, cfg.name); el.style.setProperty('--face', normalizeFace(f).color); };
  draw(cfg.face);
  const setMouth = (v) => el.style.setProperty('--mouth', String(Math.max(0, Math.min(1, v)).toFixed(2)));
  const stopMouth = () => { clearInterval(raf); raf = 0; setMouth(0); };
  function set(s) {
    state = FACE_STATES.includes(s) ? s : 'idle';
    el.dataset.state = state;
    stateEl.textContent = stateLabel(state, cfg.name);
    if (state !== 'speaking') stopMouth();
  }
  set('idle');
  return {
    get state() { return state; },
    set,
    setFace(f) { cfg = { ...cfg, face: f }; draw(f); set(state); },
    /** Speaks text with the mouth moving; resolves when speech ends. */
    async talk(text, lang) {
      const id = ++talkId;
      const track = mouthTrack(text);
      const msPerChar = 68;
      // Run the track from now; re-sync when audio really starts and on each
      // word boundary (engines that report neither still get a moving mouth).
      let base = 0, baseAt = performance.now();
      set('speaking');
      // A timer, not requestAnimationFrame: rAF pauses in background or
      // dimmed tabs, and ~14 fps is plenty for a mouth.
      clearInterval(raf);
      raf = setInterval(() => {
        if (id !== talkId) return;
        const i = Math.min(track.length - 1, base + Math.floor((performance.now() - baseAt) / msPerChar));
        setMouth(track[Math.max(0, i)]);
      }, 70);
      await speak(text, lang, {
        onStart: () => { base = 0; baseAt = performance.now(); },
        onBoundary: (ci) => { base = ci; baseAt = performance.now(); },
      });
      if (id === talkId) set('idle');
    },
    stopTalking() { talkId++; if (state === 'speaking') set('idle'); },
    destroy() { talkId++; stopMouth(); },
  };
}

// ---- orders -------------------------------------------------------------------------------------------

function OrdersView(root, cfg) {
  const menu = cfg.menu || [];
  root.innerHTML = `
    <section class="orders">
      <div class="o-main">
        <details class="card menu-card" ${window.innerWidth > 720 ? 'open' : ''}>
          <summary><strong>Menu</strong><span class="muted small">Tap an item to add it</span></summary>
          <ul class="menu-list">${menu.map((m, i) => `
            <li><button class="menu-item" data-i="${i}"><span class="mi-name">${esc(m.name)}</span><span class="mi-price">${esc(m.price)}</span>${m.desc ? `<span class="mi-desc">${esc(m.desc)}</span>` : ''}</button></li>`).join('') || '<li class="muted">This agent has no menu yet.</li>'}
          </ul>
        </details>
        <div class="chat" id="o-chat" aria-live="polite"></div>
        <div class="interim" id="o-interim"></div>
        <div class="composer">
          <button class="mic" id="o-mic" aria-label="Speak"></button>
          <form id="o-form" class="type-form"><input id="o-input" class="input" autocomplete="off" placeholder="e.g. Two flat whites, table 7" aria-label="Message"><button class="btn primary" aria-label="Send">${ICON.send}</button></form>
        </div>
        <label class="switch small"><input type="checkbox" id="o-voice"><span>Read replies aloud</span></label>
      </div>
      <aside class="cart card" id="o-cart">
        <button class="cart-bar" id="o-cart-bar" type="button"><span id="o-bar-count">Your order</span><span id="o-bar-total"></span></button>
        <div class="cart-body">
          <div class="row between"><h3>Your order</h3><label class="table-field">Table <input id="o-table" class="input sm" placeholder="no." maxlength="20"></label></div>
          <ul class="cart-list" id="o-list"></ul>
          <div class="cart-total"><span>Total</span><strong id="o-total">—</strong></div>
          <p class="muted small">Prices from the menu. Payment at the counter.</p>
          <button class="btn primary block" id="o-confirm" disabled>Confirm order</button>
        </div>
      </aside>
      <div class="sent-screen" id="o-sent" hidden></div>
    </section>`;
  const chat = createChat($('#o-chat', root));
  let session = uuid(), history = [], cart = [], table = '', busy = false, lastR = null, destroyed = false;
  const waiting = new Map();

  chat.add('agent', cfg.greeting, { label: cfg.name });
  history.push({ role: 'agent', text: cfg.greeting });

  const mic = micButton($('#o-mic', root), {
    lang: cfg.language,
    onFinal: (t) => { $('#o-interim', root).textContent = ''; turn(t); },
    onInterim: (t) => { $('#o-interim', root).textContent = t; },
  });
  const say = (t) => { if ($('#o-voice', root).checked && !destroyed) speak(t, cfg.language); };

  function renderCart(pulse = false) {
    const list = $('#o-list', root);
    list.innerHTML = cart.length ? cart.map((it, i) => {
      const m = menu.find((x) => x.name === it.name);
      return `<li class="cart-item">
        <div class="ci-main"><span class="ci-name">${esc(it.name)}</span>${it.notes ? `<span class="ci-notes">${esc(it.notes)}</span>` : ''}</div>
        <div class="qty"><button class="q" data-q="-1" data-i="${i}" aria-label="One less">−</button><span>${it.qty}</span><button class="q" data-q="1" data-i="${i}" aria-label="One more">+</button></div>
        <span class="ci-price">${esc(m?.price || '')}</span>
      </li>`;
    }).join('') : '<li class="muted empty">Nothing yet — tell me what you would like.</li>';
    const total = cartTotal(cart, menu);
    $('#o-total', root).textContent = cart.length ? (total || 'see menu') : '—';
    const n = cart.reduce((s, i) => s + i.qty, 0);
    $('#o-bar-count', root).textContent = n ? `${n} item${n > 1 ? 's' : ''}${table ? ` · table ${table}` : ''}` : 'Your order is empty';
    $('#o-bar-total', root).textContent = n ? (total || '') : '';
    $('#o-confirm', root).disabled = !cart.length;
    if ($('#o-table', root).value !== table) $('#o-table', root).value = table;
    if (pulse) { const c = $('#o-cart', root); c.classList.remove('pulse'); void c.offsetWidth; c.classList.add('pulse'); }
  }
  renderCart();

  root.querySelector('.menu-list').onclick = (e) => {
    const b = e.target.closest('.menu-item');
    if (!b) return;
    const m = menu[+b.dataset.i];
    cart = validateCart([...cart, { name: m.name, qty: 1, notes: '' }], menu).cart;
    renderCart(true);
  };
  $('#o-list', root).onclick = (e) => {
    const b = e.target.closest('.q');
    if (!b) return;
    const it = cart[+b.dataset.i];
    it.qty += +b.dataset.q;
    cart = cart.filter((x) => x.qty > 0);
    renderCart();
  };
  $('#o-table', root).oninput = (e) => { table = e.target.value.trim(); renderCart(); };
  $('#o-cart-bar', root).onclick = () => $('#o-cart', root).classList.toggle('open');
  $('#o-form', root).onsubmit = (e) => {
    e.preventDefault();
    const v = $('#o-input', root).value.trim();
    if (!v) return;
    $('#o-input', root).value = '';
    turn(v);
  };

  async function turn(text) {
    if (busy) return;
    busy = true;
    stopSpeaking();
    chat.add('user', text);
    const prior = history.slice();
    history.push({ role: 'user', text });
    const typing = chat.typing();
    const prev = { cart: cart.map((x) => ({ ...x })), table };
    const r = await runAI('orders', P.buildOrdersPrompt(cfg, prior, text, prev), P.ordersSchema(menu), { cfg, text, ...prev },
      (raw) => normalizeOrders(raw, menu, prev));
    typing.remove();
    busy = false;
    if (!r) { chat.add('agent', 'Sorry, I could not process that. You can also tap items on the menu.', { label: cfg.name }); return; }
    lastR = r;
    const out = r.json;
    const changed = JSON.stringify(out.cart) !== JSON.stringify(cart) || out.table !== table;
    cart = out.cart; table = out.table;
    chat.add('agent', out.reply, { r, label: cfg.name });
    history.push({ role: 'agent', text: out.reply });
    renderCart(changed);
    say(out.reply);
    if (out.intent === 'confirm' && cart.length) {
      $('#o-cart', root).classList.add('open');
      $('#o-confirm', root).classList.add('attention');
      if (!table) $('#o-table', root).focus();
    } else if (out.intent === 'handoff') {
      emit('handoff', session, `Guest asked${table ? ` (table ${table})` : ''}: ${text}`, { question: text }, r.source);
      waiting.set(session, chat.chip('<span class="spinner sm"></span> Asked the staff — waiting for their reply…', 'wait'));
      openHandoff(session);
    }
  }

  $('#o-confirm', root).onclick = () => {
    if (!cart.length) return;
    if (!table) {
      const t = $('#o-table', root);
      t.focus(); t.classList.add('invalid');
      toast('Please add your table number (or a name for pickup).');
      return;
    }
    const total = cartTotal(cart, menu);
    const data = { items: cart.map(({ name, qty, notes }) => ({ name, qty, ...(notes ? { notes } : {}) })), table, ...(total ? { total } : {}) };
    emit('order', session, `Order — table ${table}: ${cartSummary(cart)}${total ? ` · total ${total}` : ''}`, data, lastR?.source);
    const sentEl = $('#o-sent', root);
    sentEl.innerHTML = `
      <div class="sent-card card">
        <div class="sent-icon">${ICON.check}</div>
        <h2>Sent to the kitchen</h2>
        <p class="muted">Table ${esc(table)}${app.mode === 'demo' ? ' · demo: kept in the Outbox' : ''}</p>
        <ul class="sent-list">${cart.map((i) => `<li><span>${i.qty}× ${esc(i.name)}${i.notes ? ` <em>(${esc(i.notes)})</em>` : ''}</span></li>`).join('')}</ul>
        ${total ? `<p class="sent-total">Total <strong>${esc(total)}</strong></p>` : ''}
        <button class="btn primary" id="o-again">Start a new order</button>
      </div>`;
    sentEl.hidden = false;
    say('Thank you! Your order has been sent to the kitchen.');
    $('#o-again', root).onclick = () => {
      sentEl.hidden = true;
      session = uuid(); history = []; cart = []; lastR = null;
      chat.clear(); chat.add('agent', cfg.greeting, { label: cfg.name }); history.push({ role: 'agent', text: cfg.greeting });
      $('#o-confirm', root).classList.remove('attention');
      $('#o-cart', root).classList.remove('open');
      renderCart();
    };
  };

  return {
    onReply(item) {
      if (item.session !== session) return false;
      const chip = waiting.get(session);
      if (chip) { chip.className = 'chip-line ok'; chip.innerHTML = `${ICON.check} The staff answered`; waiting.delete(session); }
      chat.add('team', item.text, { from: cfg.company.name });
      history.push({ role: 'team', text: item.text });
      say(item.text);
      return true;
    },
    destroy() { destroyed = true; mic?.stop(); stopSpeaking(); },
  };
}

// ---- secretary ------------------------------------------------------------------------------------------

function SecretaryView(root, cfg) {
  const defTitle = `${cfg.company.name} meeting — ${new Date().toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
  root.innerHTML = `
    <section class="secretary">
      <div class="card s-head">
        <input id="s-title" class="title-input" value="${esc(defTitle)}" aria-label="Meeting title">
        <div class="row"><span class="privacy" id="s-privacy"></span><span class="muted small" id="s-count">0 lines</span></div>
      </div>
      <div class="s-grid" id="s-live">
        <div class="card">
          <div class="row between"><h3>Live captions</h3><button class="btn primary" id="s-listen">${ICON.mic} Start captions</button></div>
          <div class="captions" id="s-captions" aria-live="polite"><p class="muted small" id="s-empty">Captions appear here. Start listening, or paste a transcript below.</p></div>
          <div class="interim" id="s-interim"></div>
          <details class="paste">
            <summary>Paste a transcript</summary>
            <textarea id="s-paste" class="input" rows="6" placeholder="Name: what they said&#10;Name: …"></textarea>
            <div class="row"><button class="btn ghost" id="s-add">Add to transcript</button><button class="btn ghost" id="s-sample">Load sample meeting</button></div>
          </details>
        </div>
        <div class="card">
          <div class="row between"><h3>Live notes</h3><span class="muted small" id="s-notes-st">Updated every ${LINES_PER_ROLL} lines</span></div>
          <div id="s-notes" class="notes"><p class="muted small">Notes build up as the meeting goes.</p></div>
        </div>
      </div>
      <div class="row end s-actions" id="s-actions"><button class="btn primary lg" id="s-end">End meeting &amp; write minutes</button></div>
      <div id="s-minutes" hidden></div>
    </section>`;

  let lines = [], processed = 0, partials = [], chain = Promise.resolve(), sources = new Set(), session = uuid(), destroyed = false;
  let rolling = 0;

  function privacyBadge() {
    const el = $('#s-privacy', root);
    const strict = cfg.privacy === 'on_device_only';
    const dev = app.aiInfo.kind === 'mock' ? !sources.has('in_cloud') : app.aiInfo.capability === 'on_device' && !sources.has('in_cloud');
    if (strict && app.aiInfo.kind === 'firebase' && app.aiInfo.capability !== 'on_device') {
      el.className = 'privacy bad'; el.textContent = 'On-device model needed — open the menu to download Gemini Nano';
    } else if (strict || dev) {
      el.className = 'privacy dev'; el.textContent = strict ? 'Transcript stays on this device (on-device only)' : 'Transcript processed on this device';
    } else {
      el.className = 'privacy cloud'; el.textContent = 'Transcript processed by Gemini in the cloud';
    }
  }
  privacyBadge();

  function addLine(text) {
    const t = String(text).trim();
    if (!t) return;
    lines.push(t);
    $('#s-empty', root)?.remove();
    const p = document.createElement('p');
    p.className = 'cap-line';
    p.textContent = t;
    const box = $('#s-captions', root);
    box.append(p);
    box.scrollTop = box.scrollHeight;
    $('#s-count', root).textContent = `${lines.length} line${lines.length === 1 ? '' : 's'}`;
  }

  function renderNotes() {
    const m = mergeNotes(partials.map((p) => p.notes));
    const el = $('#s-notes', root);
    if (!partials.length) return;
    el.innerHTML = `
      ${m.summary ? `<p>${esc(m.summary)}</p>` : ''}
      ${m.decisions.length ? `<h4>Decisions</h4><ul>${m.decisions.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}
      ${m.action_items.length ? `<h4>Action items</h4><ul>${m.action_items.map((a) => `<li><strong>${esc(a.owner || 'Unassigned')}</strong> — ${esc(a.task)}${a.due ? ` <span class="muted">(${esc(a.due)})</span>` : ''}</li>`).join('')}</ul>` : ''}
      <div class="parts">${partials.map((p, i) => `<span title="Part ${i + 1}">${badge(p.r)}</span>`).join('')}</div>`;
  }

  /** Map step: notes for every pending line, chunked to fit the prompt budget. */
  function roll(force = false) {
    chain = chain.then(async () => {
      const pending = lines.length - processed;
      if (!pending || (!force && !shouldRoll(pending))) return;
      const upto = lines.length;
      const chunks = chunkLines(lines.slice(processed, upto));
      rolling++; $('#s-notes-st', root).innerHTML = '<span class="spinner sm"></span> Updating notes…';
      for (const c of chunks) {
        if (destroyed) return;
        const part = partials.length + 1;
        const r = await runAI('notes', P.buildNotesPrompt(cfg, c, { part, title: $('#s-title', root).value }), P.minutesSchema(), { cfg, lines: c }, normalizeMinutes);
        if (!r) { rolling--; $('#s-notes-st', root).textContent = 'Notes paused (AI error) — will retry'; return; }
        partials.push({ notes: r.json, r });
        sources.add(r.source);
        renderNotes(); privacyBadge();
      }
      processed = upto;
      rolling--;
      $('#s-notes-st', root).textContent = `Updated · ${partials.length} part${partials.length > 1 ? 's' : ''}`;
    });
    return chain;
  }

  const listener = createListener({
    lang: cfg.language, continuous: true,
    onResult: (text, fin) => {
      if (fin) { $('#s-interim', root).textContent = ''; addLine(text); roll(); } else $('#s-interim', root).textContent = text;
    },
    onState: (s, detail) => {
      const b = $('#s-listen', root);
      if (!b) return;
      b.innerHTML = s === 'listening' ? `${ICON.stop} Stop captions` : `${ICON.mic} Start captions`;
      b.classList.toggle('live', s === 'listening');
      if (s === 'error') toast(detail, 'error');
    },
  });
  if (!listener) { $('#s-listen', root).disabled = true; $('#s-listen', root).title = 'Speech recognition is not available in this browser — paste a transcript instead.'; }
  else $('#s-listen', root).onclick = () => (listener.active ? listener.stop() : listener.start());

  $('#s-add', root).onclick = () => {
    const ls = cleanLines($('#s-paste', root).value);
    if (!ls.length) return;
    ls.forEach(addLine);
    $('#s-paste', root).value = '';
    roll(true);
  };
  $('#s-sample', root).onclick = () => { $('#s-paste', root).value = SAMPLE_MEETING; };

  $('#s-end', root).onclick = async () => {
    listener?.stop();
    if (!lines.length) { toast('Nothing to summarize yet — start captions or paste a transcript.'); return; }
    const btn = $('#s-end', root);
    btn.disabled = true; btn.innerHTML = '<span class="spinner sm"></span> Writing minutes…';
    await roll(true);
    if (processed < lines.length) { btn.disabled = false; btn.textContent = 'End meeting & write minutes'; return; }
    const title = $('#s-title', root).value.trim();
    let level = partials.map((p) => p.notes);
    let final = null, finalR = null;
    // Reduce: hierarchical so each prompt stays under the token budget.
    while (!final && level.length) {
      if (level.length === 1 && partials.length === 1) { final = level[0]; finalR = partials[0].r; break; }
      const groups = groupForReduce(level);
      const next = [];
      for (const g of groups) {
        const r = await runAI('reduce', P.buildReducePrompt(cfg, g, { title }), P.minutesSchema(), { cfg, partials: g }, normalizeMinutes);
        if (!r) { next.push(mergeNotes(g)); continue; }
        sources.add(r.source); finalR = r;
        next.push(r.json);
      }
      if (next.length === 1) final = next[0];
      else if (next.length >= level.length) final = mergeNotes(next);   // no progress: merge deterministically
      level = next;
    }
    final ||= mergeNotes(partials.map((p) => p.notes));
    if (title && title !== defTitle) final.title = title;
    else final.title ||= title || defTitle;
    privacyBadge();
    showEditor(final, finalR);
  };

  function showEditor(m, r) {
    $('#s-live', root).hidden = true;
    $('#s-actions', root).hidden = true;
    const el = $('#s-minutes', root);
    el.hidden = false;
    const inference = sources.has('in_cloud') ? 'in_cloud' : 'on_device';
    el.innerHTML = `
      <div class="card minutes">
        <div class="row between"><h2>Minutes</h2>${badge(r)}</div>
        <p class="muted small">Review and edit before sending to ${esc(cfg.reports_to || 'the company')}.</p>
        <label class="lbl-sm" for="m-title">Title</label><input id="m-title" class="input" value="${esc(m.title)}">
        <label class="lbl-sm" for="m-summary">Summary</label><textarea id="m-summary" class="input" rows="4">${esc(m.summary)}</textarea>
        <label class="lbl-sm" for="m-dec">Decisions <span class="muted">(one per line)</span></label><textarea id="m-dec" class="input" rows="${Math.max(3, m.decisions.length + 1)}">${esc(m.decisions.join('\n'))}</textarea>
        <div class="row between"><span class="lbl-sm">Action items</span><button class="btn sm ghost" id="m-add">+ Add</button></div>
        <div id="m-actions" class="ai-rows"></div>
        <div class="row end"><button class="btn ghost" id="m-back">Back to meeting</button><button class="btn primary lg" id="m-send">Send to company</button></div>
      </div>`;
    const rows = $('#m-actions', el);
    const addRow = (a = { owner: '', task: '', due: '' }) => {
      const d = document.createElement('div');
      d.className = 'ai-row';
      d.innerHTML = `<input class="input sm" placeholder="Owner" value="${esc(a.owner)}" data-f="owner"><input class="input sm" placeholder="Task" value="${esc(a.task)}" data-f="task"><input class="input sm" placeholder="Due" value="${esc(a.due)}" data-f="due"><button class="icon-btn sm" aria-label="Remove">×</button>`;
      $('button', d).onclick = () => d.remove();
      rows.append(d);
    };
    m.action_items.forEach(addRow);
    if (!m.action_items.length) addRow();
    $('#m-add', el).onclick = () => addRow();
    $('#m-back', el).onclick = () => { el.hidden = true; $('#s-live', root).hidden = false; $('#s-actions', root).hidden = false; const b = $('#s-end', root); b.disabled = false; b.textContent = 'End meeting & write minutes'; };
    $('#m-send', el).onclick = () => {
      const data = {
        title: $('#m-title', el).value.trim() || defTitle,
        summary: $('#m-summary', el).value.trim(),
        decisions: $('#m-dec', el).value.split('\n').map((s) => s.trim()).filter(Boolean),
        action_items: [...rows.querySelectorAll('.ai-row')].map((rw) => Object.fromEntries([...rw.querySelectorAll('input')].map((i) => [i.dataset.f, i.value.trim()])))
          .filter((a) => a.task).map((a) => ({ owner: a.owner, task: a.task, ...(a.due ? { due: a.due } : {}) })),
      };
      emit('minutes', session, minutesText(data), data, inference);
      el.innerHTML = `
        <div class="card sent-card">
          <div class="sent-icon">${ICON.check}</div>
          <h2>Minutes sent to ${esc(cfg.reports_to || 'the company')}</h2>
          <p class="muted">${esc(data.title)} · ${data.decisions.length} decision${data.decisions.length === 1 ? '' : 's'} · ${data.action_items.length} action item${data.action_items.length === 1 ? '' : 's'}${app.mode === 'demo' ? ' · demo: kept in the Outbox' : ''}</p>
          <button class="btn primary" id="m-new">Start a new meeting</button>
        </div>`;
      $('#m-new', el).onclick = () => { app.view?.destroy?.(); mountView('secretary'); };
    };
  }

  return {
    onStatus: privacyBadge,
    destroy() { destroyed = true; listener?.stop(); },
  };
}

// ---- boot -----------------------------------------------------------------------------------------------

async function boot(skipHash = false) {
  applyTheme();
  const hashPair = !skipHash && /(^#|&)pair=/.test(location.hash) ? location.href : '';
  if (hashPair) {
    history.replaceState(null, '', stripPairHash(location.href));
    return pairFrom(hashPair);
  }
  app.pairing = loadPairing(storage);
  if (app.pairing) {
    app.mode = 'paired';
    await enter(app.pairing.config);
    // Pick up config changes made in the console since last launch.
    refreshConfig();
    return;
  }
  const demo = getJSON('pca.demo', null);
  const qDemo = params.get('demo');
  if (qDemo || demo) {
    const id = DEMO_CONFIGS.find((d) => d.kind === qDemo || d.id === qDemo)?.id || demo?.id;
    return startDemo(id);
  }
  setupNone();
}

// A pairing link opened in a tab that already runs the app only changes the hash.
window.addEventListener('hashchange', () => {
  if (!/(^#|&)pair=/.test(location.hash)) return;
  const href = location.href;
  history.replaceState(null, '', stripPairHash(href));
  pairFrom(href);
});

boot();
