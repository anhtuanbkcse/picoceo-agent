import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOutbox, backoffMs, isRetryable, MAX_BATCH } from '../lib/outbox.js';
import { claim, createApi, makeEvent, normalizeConfig, createInboxPoller, loadPairing, savePairing, ApiError } from '../protocol.js';
import { UUID_RE } from '../lib/uuid.js';

function memStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}
const ev = (i) => makeEvent({ kind: 'note', session: 's1', text: `n${i}`, data: {} });

test('makeEvent: protocol shape with uuid and RFC3339 time', () => {
  const e = makeEvent({ kind: 'lead', session: 's', text: 'Lead', data: { name: 'A', contact: 'a@b.c', need: 'x' }, inference: 'on_device' });
  assert.match(e.id, UUID_RE);
  assert.ok(!Number.isNaN(Date.parse(e.at)) && e.at.endsWith('Z'));
  assert.equal(e.inference, 'on_device');
  assert.throws(() => makeEvent({ kind: 'bogus' }));
  assert.equal(makeEvent({ kind: 'note', session: 's', text: 't', inference: 'mars' }).inference, undefined);
});

test('outbox: batches of ≤20, ids stable across retries, survives reload', async () => {
  const storage = memStorage();
  const calls = [];
  let fail = 1;
  let t = 1000;
  const send = async (batch) => {
    calls.push(batch.map((e) => e.id));
    if (fail-- > 0) throw new ApiError(503, 'down');
    return { accepted: batch.length };
  };
  const ob = createOutbox({ storage, send, now: () => t, rand: () => 0.5 });
  const ids = Array.from({ length: 25 }, (_, i) => ob.enqueue(ev(i)).id);
  assert.equal(ob.snapshot().pending.length, 25);

  let r = await ob.flush();
  assert.equal(r.sent, 0);
  assert.equal(r.error, 'down');
  assert.equal(calls[0].length, MAX_BATCH);
  // Backoff: not due yet.
  assert.equal(ob.due(), false);
  r = await ob.flush();
  assert.equal(calls.length, 1, 'no send while backing off');

  // Reload from storage: same queue, same ids.
  const ob2 = createOutbox({ storage, send, now: () => t, rand: () => 0.5 });
  assert.deepEqual(ob2.snapshot().pending.map((e) => e.id), ids);
  t += 5000;
  r = await ob2.flush();
  assert.equal(r.sent, 25);
  assert.deepEqual(calls[1], calls[0], 'retry resends the same ids (server dedups)');
  assert.equal(calls[2].length, 5);
  assert.equal(ob2.snapshot().pending.length, 0);
  assert.ok(ob2.snapshot().log.every((x) => x.status === 'sent'));
});

test('outbox: enqueue is idempotent by id; permanent errors are parked, not retried', async () => {
  const storage = memStorage();
  let n = 0;
  const ob = createOutbox({ storage, send: async () => { n++; throw new ApiError(400, 'bad event'); } });
  const e = ev(1);
  ob.enqueue(e); ob.enqueue(e);
  assert.equal(ob.snapshot().pending.length, 1);
  const r = await ob.flush();
  assert.equal(r.failed, 1);
  assert.equal(n, 1);
  assert.equal(ob.snapshot().pending.length, 0);
  assert.equal(ob.snapshot().log[0].status, 'failed');
});

test('outbox: concurrent flushes share one run; force ignores backoff', async () => {
  let n = 0, t = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const ob = createOutbox({ storage: memStorage(), now: () => t, send: async () => { n++; await gate; } });
  ob.enqueue(ev(1));
  const a = ob.flush(), b = ob.flush();
  release();
  await Promise.all([a, b]);
  assert.equal(n, 1);
  // force path
  const ob2 = createOutbox({ storage: memStorage(), now: () => t, rand: () => 0.5, send: async () => { n++; if (n === 2) throw new Error('net'); } });
  ob2.enqueue(ev(2));
  await ob2.flush();
  assert.equal(ob2.due(), false);
  await ob2.flush({ force: true });
  assert.equal(ob2.snapshot().pending.length, 0);
});

test('backoff and retryability', () => {
  assert.equal(backoffMs(1, () => 0.5), 1000);
  assert.equal(backoffMs(3, () => 0.5), 4000);
  assert.equal(backoffMs(30, () => 0.5), 60000);
  assert.ok(backoffMs(1, () => 0) >= 800 && backoffMs(1, () => 0.999) <= 1200);
  assert.equal(isRetryable(new Error('x')), true);
  assert.equal(isRetryable({ status: 503 }), true);
  assert.equal(isRetryable({ status: 429 }), true);
  assert.equal(isRetryable({ status: 400 }), false);
  assert.equal(isRetryable({ status: 410 }), false);
});

function fakeFetch(routes) {
  const log = [];
  const f = async (url, init = {}) => {
    log.push({ url, init });
    const u = new URL(url);
    const h = routes[`${init.method || 'GET'} ${u.pathname}`];
    if (!h) return { ok: false, status: 404, json: async () => ({ error: 'nf' }) };
    const [status, body] = await h(u, init);
    return { ok: status < 300, status, json: async () => body };
  };
  f.log = log;
  return f;
}

test('claim: posts the pairing token and normalizes the config; maps error codes', async () => {
  const f = fakeFetch({
    'POST /api/agent/v1/claim': async (u, init) => {
      const b = JSON.parse(init.body);
      if (b.pair_token === 'used') return [409, { error: 'claimed' }];
      assert.equal(b.platform, 'web');
      return [200, { device_token: 'pca1.dev.00', agent: { kind: 'orders', name: 'Tab', menu: [{ name: 'Tea', price: '$1' }, {}] } }];
    },
  });
  const r = await claim('http://h:1/', 'pca1.x.0', { deviceName: 'Tablet', fetchImpl: f });
  assert.equal(r.api, 'http://h:1');
  assert.equal(r.token, 'pca1.dev.00');
  assert.equal(r.config.kind, 'orders');
  assert.equal(r.config.menu.length, 1);
  assert.equal(r.config.privacy, 'prefer_on_device');
  await assert.rejects(claim('http://h:1', 'used', { fetchImpl: f }), (e) => e.status === 409 && /already used/.test(e.message));
  await assert.rejects(claim('', 'x', { fetchImpl: f }), /no company address/);
});

test('api: bearer auth, events body, inbox query with on_device flag', async () => {
  const f = fakeFetch({
    'GET /api/agent/v1/config': async () => [200, { kind: 'secretary', privacy: 'on_device_only' }],
    'POST /api/agent/v1/events': async (u, init) => [200, { accepted: JSON.parse(init.body).events.length }],
    'GET /api/agent/v1/inbox': async (u) => [200, { items: [], seq: Number(u.searchParams.get('after')) }],
  });
  const api = createApi({ api: 'http://h:1', token: 'TOK', fetchImpl: f });
  assert.equal((await api.config()).privacy, 'on_device_only');
  assert.deepEqual(await api.postEvents([ev(1), ev(2)]), { accepted: 2 });
  await api.inbox(5, true);
  const last = f.log.at(-1);
  assert.equal(last.init.headers.Authorization, 'Bearer TOK');
  assert.match(last.url, /inbox\?after=5&on_device=1$/);
});

test('inbox poller: delivers new items in order and advances the cursor', async () => {
  let cursor = 2;
  const got = [];
  const statuses = [];
  const p = createInboxPoller({
    fetchInbox: async (after, onDev) => {
      assert.equal(onDev, true);
      return { items: [{ seq: 4, kind: 'reply', text: 'b', session: 's' }, { seq: 2, kind: 'task', text: 'old' }, { seq: 3, kind: 'task', text: 'a' }], seq: 4 };
    },
    getCursor: () => cursor,
    onCursor: (s) => { cursor = s; },
    onItems: async (items) => { got.push(...items.map((i) => i.text)); },
    onStatus: (s) => statuses.push(s.ok),
    isOnDevice: async () => true,
    slowMs: 1e9,
  });
  p.start();
  await new Promise((r) => setTimeout(r, 10));
  p.stop();
  assert.deepEqual(got, ['a', 'b']);
  assert.equal(cursor, 4);
  assert.deepEqual(statuses, [true]);
});

test('pairing state persists and normalizes', () => {
  const s = memStorage();
  assert.equal(loadPairing(s), null);
  savePairing(s, { api: 'http://h', token: 't', config: { kind: 'weird' } });
  const p = loadPairing(s);
  assert.equal(p.cursor, 0);
  assert.equal(p.config.kind, 'reception');
  assert.equal(normalizeConfig({ knowledge: 'x'.repeat(7000) }).knowledge.length, 6000);
});

test('outbox: a flush on an empty queue does not block later flushes (regression)', async () => {
  let n = 0;
  const ob = createOutbox({ storage: memStorage(), send: async () => { n++; } });
  await ob.flush();                 // empty queue: completes synchronously
  ob.enqueue(ev(1));
  const r = await ob.flush();
  assert.equal(r.sent, 1);
  assert.equal(n, 1);
});
