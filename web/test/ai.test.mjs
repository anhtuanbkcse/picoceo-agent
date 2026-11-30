import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAI, createMockAI, createHybridModel, sourceLabel } from '../ai.js';
import { normalizeReception, normalizeOrders, normalizeMinutes } from '../lib/parse.js';
import { receptionSchema } from '../lib/prompts.js';
import { DEMO_CONFIGS, SAMPLE_MEETING } from '../lib/demo.js';
import { cleanLines, chunkLines } from '../lib/transcript.js';

const [RECEPTION, ORDERS, SECRETARY] = DEMO_CONFIGS;
const mock = createMockAI({ delayMs: 0 });
const rx = (text, history = []) => mock.run({ task: 'reception', input: { cfg: RECEPTION, history, text }, normalize: normalizeReception }).then((r) => r.json);

test('hybrid model: mode follows privacy, schema goes to both paths, source is reported', async () => {
  const made = [];
  const sdk = {
    InferenceMode: { PREFER_ON_DEVICE: 'prefer_on_device', ONLY_ON_DEVICE: 'only_on_device' },
    GoogleAIBackend: class {},
    getAI: (app, opts) => { assert.equal(opts.useLimitedUseAppCheckTokens, true); return { app }; },
    getGenerativeModel: (ai, params) => {
      made.push(params);
      return { generateContent: async () => ({ response: { text: () => '{"reply":"Hi","intent":"smalltalk"}', inferenceSource: 'on_device' } }) };
    },
  };
  const strict = createAI(createHybridModel({ sdk, app: {}, privacy: 'on_device_only', language: 'en-US' }));
  const r = await strict.run({ task: 'reception', prompt: 'p', schema: receptionSchema(), normalize: normalizeReception });
  assert.equal(made[0].mode, 'only_on_device');
  assert.equal(made[0].inCloudParams.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(made[0].inCloudParams.generationConfig.responseJsonSchema, receptionSchema());
  assert.deepEqual(made[0].onDeviceParams.promptOptions.responseConstraint, receptionSchema());
  assert.deepEqual(made[0].onDeviceParams.createOptions.expectedInputs, [{ type: 'text', languages: ['en'] }]);
  assert.equal(r.source, 'on_device');
  assert.equal(r.json.reply, 'Hi');
  assert.equal(typeof r.ms, 'number');
  createAI(createHybridModel({ sdk, app: {}, privacy: 'prefer_on_device', language: 'vi-VN' }));
  // model is created lazily: run once to build it
  await createAI(createHybridModel({ sdk, app: {}, language: 'vi-VN' })).run({ prompt: 'p', schema: { type: 'object' } });
  assert.equal(made.at(-1).mode, 'prefer_on_device');
  assert.equal(made.at(-1).onDeviceParams.createOptions.expectedInputs, undefined);
});

test('createAI: missing inferenceSource counts as cloud; label formats', async () => {
  const ai = createAI({ kind: 'x', generate: async () => ({ text: '{"a":1}' }) });
  const r = await ai.run({ prompt: '' });
  assert.equal(r.source, 'in_cloud');
  assert.deepEqual(r.json, { a: 1 });
  assert.equal(sourceLabel('on_device', 12), 'On device · 12 ms');
  assert.equal(sourceLabel('in_cloud', 5, true), 'Mock · Cloud · 5 ms');
});

test('mock reception: answers from knowledge, collects a lead over turns, records a visit, hands off', async () => {
  const a = await rx('What are your opening hours on Saturday?');
  assert.equal(a.intent, 'answer');
  assert.match(a.reply, /Saturday/);

  const h = [];
  const t1 = await rx('I want a quote for office coffee for our team', h);
  assert.equal(t1.intent, 'smalltalk');
  h.push({ role: 'user', text: 'I want a quote for office coffee for our team' }, { role: 'agent', text: t1.reply });
  const t2 = await rx("I'm Anna Berg, anna@acme.com", h);
  assert.equal(t2.intent, 'lead');
  assert.equal(t2.lead.name, 'Anna Berg');
  assert.equal(t2.lead.contact, 'anna@acme.com');
  assert.match(t2.lead.need, /quote for office coffee/);

  const v = await rx("Hi, I'm Tom Lee, I'm here to see Sara Novak");
  assert.equal(v.intent, 'visit');
  assert.equal(v.visit.visitor, 'Tom Lee');
  assert.equal(v.visit.host, 'Sara Novak');

  const ho = await rx('Can I get a refund for my broken grinder?');
  assert.equal(ho.intent, 'handoff');
  const unk = await rx('Do you sponsor marathons?');
  assert.equal(unk.intent, 'handoff');
});

test('mock proactive greeting uses the task', async () => {
  const r = await mock.run({ task: 'task', input: { cfg: RECEPTION, task: 'Greet Anna from Acme at 3pm and offer coffee' }, normalize: normalizeReception });
  assert.match(r.json.reply, /Hi Anna, welcome to Pico Brew!.*Acme.*coffee/);
});

test('mock orders: adds with qty and notes, table, rejects off-menu, removes, confirms', async () => {
  let st = { cart: [], table: '' };
  const turn = async (text) => {
    const r = await mock.run({ task: 'orders', input: { cfg: ORDERS, text, ...st }, normalize: (raw) => normalizeOrders(raw, ORDERS.menu, st) });
    st = { cart: r.json.cart, table: r.json.table };
    return r.json;
  };
  let r = await turn('Two flat whites with oat milk and a croissant please, table 7');
  assert.deepEqual(r.cart, [{ name: 'Flat White', qty: 2, notes: 'with oat milk' }, { name: 'Butter Croissant', qty: 1, notes: '' }]);
  assert.equal(r.table, '7');
  r = await turn('Can I get a pizza?');
  assert.deepEqual(r.rejected, ['pizza']);
  assert.match(r.reply, /pizza isn't on our menu/);
  assert.equal(r.cart.length, 2);
  r = await turn('remove the croissant');
  assert.deepEqual(r.cart.map((i) => i.name), ['Flat White']);
  r = await turn("that's all");
  assert.equal(r.intent, 'confirm');
  r = await turn('Is the banana bread nut free?');
  assert.equal(r.intent, 'handoff');
});

test('mock secretary: notes per chunk and reduce to minutes', async () => {
  const chunks = chunkLines(cleanLines(SAMPLE_MEETING), 200);
  assert.ok(chunks.length >= 2);
  const partials = [];
  for (const c of chunks) partials.push((await mock.run({ task: 'notes', input: { cfg: SECRETARY, lines: c }, normalize: normalizeMinutes })).json);
  const m = (await mock.run({ task: 'reduce', input: { cfg: SECRETARY, partials }, normalize: normalizeMinutes })).json;
  assert.equal(m.title, 'Weekly Ops Meeting');
  assert.ok(m.decisions.some((d) => /gingerbread latte/i.test(d)));
  assert.ok(m.action_items.some((a) => a.owner === 'Tom' && /menu boards/.test(a.task) && /Thursday/i.test(a.due)));
  assert.ok(m.action_items.some((a) => a.owner === 'Sara' && /tomorrow/i.test(a.due)));
  assert.ok(m.summary.length > 20);
});

test('mock reception: asking for a manager hands off even after a visit mentioning wholesale', async () => {
  const h = [{ role: 'user', text: "Hi, I'm Tom Lee, I'm here to see Sara Novak for a wholesale meeting" }, { role: 'agent', text: "Thanks Tom, I'll let Sara Novak know you're here." }];
  assert.equal((await rx('Can I speak to a manager please?', h)).intent, 'handoff');
});
