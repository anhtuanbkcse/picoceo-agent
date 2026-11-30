// End-to-end protocol test: the web client's protocol.js against the mock company.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startMockCompany } from './mock-company.mjs';
import { claim, createApi, makeEvent, createOutbox } from '../web/protocol.js';
import { parsePairInput } from '../web/lib/pairing.js';

const mc = startMockCompany({ port: 0, replyDelayMs: 50, quiet: true });
after(() => mc.close());

function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}

test('pair → events (idempotent) → handoff reply → task', async () => {
  await mc.ready;
  const link = mc.links().reception;
  const pair = parsePairInput(link);
  assert.equal(pair.api, mc.origin);

  const c = await claim(pair.api, pair.token, { deviceName: 'Test tablet' });
  assert.equal(c.config.kind, 'reception');
  await assert.rejects(claim(pair.api, pair.token), (e) => e.status === 409);
  await assert.rejects(claim(pair.api, pair.token.slice(0, -2) + '00'), (e) => e.status === 401);

  const api = createApi({ api: c.api, token: c.token });
  assert.equal((await api.config()).name, 'Maya');
  await assert.rejects(createApi({ api: c.api, token: 'pca1.e30.00' }).config(), (e) => e.status === 401);

  const ob = createOutbox({ storage: memStorage(), send: (evs) => api.postEvents(evs) });
  const lead = ob.enqueue(makeEvent({ kind: 'lead', session: 's1', text: 'Lead: Anna', data: { name: 'Anna', contact: 'a@b.c', need: 'beans' }, inference: 'on_device' }));
  ob.enqueue(makeEvent({ kind: 'handoff', session: 's1', text: 'Handoff: parking?', data: { question: 'Where can I park?' } }));
  assert.equal((await ob.flush()).sent, 2);
  await api.postEvents([lead]);                                    // retry of the same id
  const events = await (await fetch(`${mc.origin}/mock/events`)).json();
  assert.equal(events.filter((e) => e.id === lead.id).length, 1, 'deduplicated by id');

  await assert.rejects(api.postEvents([{ ...makeEvent({ kind: 'order', session: 's', text: 'x', data: { items: [] } }) }]), (e) => e.status === 400);

  await new Promise((r) => setTimeout(r, 120));
  let inbox = await api.inbox(0, true);
  const reply = inbox.items.find((i) => i.kind === 'reply');
  assert.equal(reply.session, 's1');
  assert.match(reply.text, /visitor spaces/);

  await fetch(`${mc.origin}/mock/task`, { method: 'POST', body: JSON.stringify({ text: 'Greet Anna at 3pm' }) });
  inbox = await api.inbox(inbox.seq, false);
  assert.deepEqual(inbox.items.map((i) => [i.kind, i.text]), [['task', 'Greet Anna at 3pm']]);
  const state = await (await fetch(`${mc.origin}/mock/state`)).json();
  assert.equal(state.find((a) => a.kind === 'reception').devices[0].onDevice, false);
});

test('serves the web app and blocks path traversal; CORS preflight', async () => {
  await mc.ready;
  const r = await fetch(`${mc.origin}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /PICOCEO Agent/);
  const bad = await fetch(`${mc.origin}/..%2f..%2fpackage.json`);
  assert.ok([403, 404].includes(bad.status));
  const pre = await fetch(`${mc.origin}/api/agent/v1/events`, { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), '*');
  assert.match(pre.headers.get('access-control-allow-headers'), /Authorization/);
});
