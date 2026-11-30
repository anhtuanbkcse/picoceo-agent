// node --test   (from picoceo-agent-client/ or picoceo-agent-client/web/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePairInput, decodeToken, isExpired, stripPairHash, normalizeApi } from '../lib/pairing.js';
import { extractJson, repairJson, normalizeReception, normalizeOrders, normalizeMinutes } from '../lib/parse.js';
import { matchMenuItem, validateCart, parsePrice, cartTotal } from '../lib/cart.js';
import {
  estimateTokens, truncateToTokens, fitPrompt, buildReceptionPrompt, buildOrdersPrompt, buildNotesPrompt,
  buildReducePrompt, ordersSchema, receptionSchema, TOKEN_BUDGET,
} from '../lib/prompts.js';
import { cleanLines, chunkLines, shouldRoll, mergeNotes, groupForReduce, minutesText } from '../lib/transcript.js';
import { parseTaskTime, isGreetTask, greetDelayMs } from '../lib/tasks.js';
import { DEMO_CONFIGS, SAMPLE_MEETING } from '../lib/demo.js';
import { uuid, UUID_RE } from '../lib/uuid.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOKEN = `pca1.${b64({ t: 'pair', c: 7, a: 'ag1', n: 'xyz', exp: 2000000000 })}.0a1b2c`;
const MENU = DEMO_CONFIGS.find((c) => c.kind === 'orders').menu;

// ---- pairing -----------------------------------------------------------------------

test('pairing: full link, hash only, bare token, pasted with text', () => {
  const link = `https://agent.picoceo.com/#pair=${TOKEN}&api=https://cloud.picoceo.com/`;
  assert.deepEqual(parsePairInput(link), { token: TOKEN, api: 'https://cloud.picoceo.com' });
  assert.deepEqual(parsePairInput(`#pair=${TOKEN}&api=http://localhost:8787`), { token: TOKEN, api: 'http://localhost:8787' });
  assert.deepEqual(parsePairInput(TOKEN, 'http://localhost:8787/x'), { token: TOKEN, api: 'http://localhost:8787' });
  assert.deepEqual(parsePairInput(`  here you go: ${TOKEN} `), { token: TOKEN, api: '' });
  assert.equal(parsePairInput('hello'), null);
  assert.equal(parsePairInput(''), null);
  assert.equal(parsePairInput('#pair=notatoken&api=https://x.y'), null);
});

test('pairing: decode payload, expiry, api normalization, hash stripping', () => {
  assert.equal(decodeToken(TOKEN).a, 'ag1');
  assert.equal(decodeToken('pca1.@@@.00'), null);
  assert.equal(isExpired(TOKEN, 1_000_000 * 1000), false);
  assert.equal(isExpired(TOKEN, 2_000_000_001 * 1000), true);
  assert.equal(normalizeApi('javascript:alert(1)'), '');
  assert.equal(normalizeApi('https://a.b/c/d?x'), 'https://a.b');
  assert.equal(stripPairHash(`http://localhost:8787/?ai=mock#pair=${TOKEN}&api=x`), 'http://localhost:8787/?ai=mock');
});

// ---- JSON parse / repair -------------------------------------------------------------

test('extractJson: fences, prose, truncation', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! {"a":[1,2]} hope that helps'), { a: [1, 2] });
  assert.deepEqual(extractJson('{"reply":"Hel'), { reply: 'Hel' });
  assert.deepEqual(extractJson('{"a":1,"b'), { a: 1 });
  assert.deepEqual(extractJson('{"a":1,"b":'), { a: 1 });
  assert.deepEqual(extractJson('{"d":["x","y",'), { d: ['x', 'y'] });
  assert.deepEqual(extractJson('{"a":{"b":"c\\"'), { a: { b: 'c"' } });
  assert.equal(extractJson('no json here'), null);
  assert.equal(repairJson('{"a":[1,2,]}'), '{"a":[1,2]}');
});

test('normalizeReception: valid lead passes, incomplete lead is downgraded', () => {
  const ok = normalizeReception('{"reply":"Thanks Anna!","intent":"lead","lead":{"name":"Anna","contact":"anna@acme.com","need":"office beans"}}');
  assert.equal(ok.intent, 'lead');
  assert.deepEqual(ok.lead, { name: 'Anna', contact: 'anna@acme.com', need: 'office beans' });
  const bad = normalizeReception({ reply: 'Your name?', intent: 'lead', lead: { name: '', contact: '', need: 'x' } });
  assert.equal(bad.intent, 'answer');
  assert.equal(bad.lead, undefined);
  assert.ok(bad.problems.length);
  const visit = normalizeReception({ reply: 'Ok', intent: 'visit', visit: { visitor: 'Tom', host: '', purpose: 'interview' } });
  assert.equal(visit.intent, 'visit');
  assert.equal(visit.visit.visitor, 'Tom');
});

test('normalizeReception: garbage → safe defaults', () => {
  const r = normalizeReception('###');
  assert.equal(r.intent, 'handoff');
  assert.ok(r.reply.length > 0);
  const r2 = normalizeReception({ reply: 'Hi', intent: 'dance' });
  assert.equal(r2.intent, 'answer');
  const truncated = normalizeReception('{"reply":"We open at 7","intent":"ans');
  assert.equal(truncated.reply, 'We open at 7');
});

test('normalizeOrders: rejects off-menu items, keeps cart when missing', () => {
  const r = normalizeOrders({ reply: 'Added.', intent: 'ordering', cart: [{ name: 'flat whites', qty: 2, notes: 'oat' }, { name: 'Pizza', qty: 1 }], table: '4' }, MENU);
  assert.deepEqual(r.cart, [{ name: 'Flat White', qty: 2, notes: 'oat' }]);
  assert.deepEqual(r.rejected, ['Pizza']);
  assert.match(r.reply, /Pizza isn't on our menu/);
  assert.equal(r.table, '4');
  const prev = { cart: [{ name: 'Espresso', qty: 1, notes: '' }], table: '9' };
  const r2 = normalizeOrders('{"reply":"Sure","intent":"question"', MENU, prev);
  assert.deepEqual(r2.cart, prev.cart);
  assert.equal(r2.table, '9');
});

test('normalizeMinutes: coerces shapes and drops empty action items', () => {
  const m = normalizeMinutes({ title: 'Ops', summary: 'S', decisions: ['A', 'A', '', { text: 'B' }], action_items: [{ owner: 'Tom', task: 'Menu', due: 'Thu' }, { owner: 'X' }, null] });
  assert.deepEqual(m.decisions, ['A', 'B']);
  assert.deepEqual(m.action_items, [{ owner: 'Tom', task: 'Menu', due: 'Thu' }]);
  assert.deepEqual(normalizeMinutes('nope'), { title: '', summary: '', decisions: [], action_items: [] });
});

// ---- cart -----------------------------------------------------------------------

test('cart: menu matching is accent/plural/case insensitive and unique-only for partials', () => {
  assert.equal(matchMenuItem('ESPRESSOS', MENU).name, 'Espresso');
  assert.equal(matchMenuItem('croissant', MENU).name, 'Butter Croissant');
  assert.equal(matchMenuItem('latte', MENU), null);          // Oat Latte vs Matcha Latte → ambiguous
  assert.equal(matchMenuItem('pizza', MENU), null);
  assert.equal(matchMenuItem('Café', [{ name: 'Cafe', price: '1' }]).name, 'Cafe');
});

test('cart: validation merges duplicates, clamps qty, drops zero', () => {
  const { cart, rejected } = validateCart([
    { name: 'Espresso', qty: 1 }, { name: 'espresso', qty: 2, notes: 'hot' }, { name: 'Cold Brew', qty: 0 },
    { name: 'Banana Bread', qty: 999 }, { name: 'Sushi', qty: 1 }, null, { name: 'Oat Latte', qty: 'x' },
  ], MENU);
  assert.deepEqual(cart, [
    { name: 'Espresso', qty: 3, notes: 'hot' }, { name: 'Banana Bread', qty: 50, notes: '' }, { name: 'Oat Latte', qty: 1, notes: '' },
  ]);
  assert.deepEqual(rejected, ['Sushi']);
});

test('cart: prices and totals come only from the menu', () => {
  assert.deepEqual(parsePrice('$4.50'), { amount: 4.5, prefix: '$', suffix: '', decimals: 2 });
  assert.equal(parsePrice('45.000đ').amount, 45000);
  assert.equal(parsePrice('45,000 VND').amount, 45000);
  assert.equal(parsePrice('4,50 €').amount, 4.5);
  assert.equal(parsePrice('free'), null);
  assert.equal(cartTotal([{ name: 'Flat White', qty: 2 }, { name: 'Espresso', qty: 1 }], MENU), '$12.00');
  const vnd = [{ name: 'Phở', price: '45.000đ' }, { name: 'Trà đá', price: '5.000đ' }];
  assert.equal(cartTotal([{ name: 'Phở', qty: 2 }, { name: 'Trà đá', qty: 1 }], vnd), '95,000đ');
  assert.equal(cartTotal([{ name: 'A', qty: 1 }, { name: 'B', qty: 1 }], [{ name: 'A', price: '$1' }, { name: 'B', price: '€1' }]), '');
  assert.equal(cartTotal([], MENU), '');
});

// ---- prompts & budget ----------------------------------------------------------------

test('prompts: truncation and budget fitting drop oldest turns first', () => {
  assert.equal(estimateTokens('abcd'), 1);
  const t = truncateToTokens('word '.repeat(100), 10);
  assert.ok(t.length <= 40 && t.endsWith('…'));
  const history = Array.from({ length: 10 }, (_, i) => `Visitor: turn ${i} ${'x'.repeat(400)}`);
  const r = fitPrompt({ head: 'HEAD', knowledge: 'K', history, tail: 'TAIL' }, 600);
  assert.ok(r.tokens <= 600);
  assert.ok(r.turnsKept < 10 && r.turnsKept > 0);
  assert.ok(r.prompt.includes('turn 9') && !r.prompt.includes('turn 0'));
  assert.ok(r.prompt.startsWith('HEAD') && r.prompt.endsWith('TAIL'));
});

test('prompts: knowledge is trimmed after history, budget always holds', () => {
  const cfg = { ...DEMO_CONFIGS[0], knowledge: 'Fact. '.repeat(5000) };
  const r = buildReceptionPrompt(cfg, [{ role: 'user', text: 'hi' }, { role: 'agent', text: 'hello' }], 'When do you open?');
  assert.ok(r.tokens <= TOKEN_BUDGET, `tokens ${r.tokens}`);
  assert.equal(r.knowledgeTrimmed, true);
  assert.ok(r.prompt.includes('Visitor: When do you open?'));
});

test('prompts: reception folds history and includes tasks; orders includes menu and cart', () => {
  const cfg = DEMO_CONFIGS[0];
  const r = buildReceptionPrompt(cfg, [{ role: 'user', text: 'Hello' }, { role: 'agent', text: 'Hi there' }], 'Hours?', { tasks: ['Greet Anna at 3pm'] });
  assert.match(r.prompt, /Visitor: Hello\nYou: Hi there/);
  assert.match(r.prompt, /Greet Anna at 3pm/);
  assert.match(r.prompt, /Always reply in English/);
  const o = buildOrdersPrompt(DEMO_CONFIGS[1], [], 'two flat whites', { cart: [{ name: 'Espresso', qty: 1, notes: '' }], table: '5' });
  assert.match(o.prompt, /- Flat White — \$4.50/);
  assert.match(o.prompt, /Current cart: \[\{"name":"Espresso","qty":1,"notes":""\}\]/);
  assert.match(o.prompt, /Current table: "5"/);
});

test('schemas: orders enumerate the menu; reception intents are the protocol ones', () => {
  assert.deepEqual(ordersSchema(MENU).properties.cart.items.properties.name.enum, MENU.map((m) => m.name));
  assert.equal(ordersSchema([]).properties.cart.items.properties.name.enum, undefined);
  assert.deepEqual(receptionSchema().properties.intent.enum, ['answer', 'smalltalk', 'lead', 'visit', 'handoff']);
});

// ---- transcript ---------------------------------------------------------------------

test('transcript: cleaning, chunking under budget, long lines split', () => {
  assert.deepEqual(cleanLines('[00:01] Tom: hi\n\n 12:30 \n  Ann:   ok  '), ['Tom: hi', 'Ann: ok']);
  const lines = Array.from({ length: 200 }, (_, i) => `Speaker ${i % 3}: ${'blah '.repeat(30)}${i}`);
  const chunks = chunkLines(lines, 500);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.flat().length, 200);
  for (const c of chunks) assert.ok(estimateTokens(c.join('\n')) <= 500);
  const long = chunkLines(['x'.repeat(10000)], 500);
  assert.ok(long.length >= 5);
  for (const c of long) assert.ok(estimateTokens(c[0]) <= 500);
  assert.equal(shouldRoll(7), false);
  assert.equal(shouldRoll(8), true);
});

test('transcript: every notes/reduce prompt fits the budget for a long meeting', () => {
  const cfg = DEMO_CONFIGS[2];
  const lines = cleanLines(SAMPLE_MEETING.repeat(40));
  const chunks = chunkLines(lines);
  for (const [i, c] of chunks.entries()) assert.ok(buildNotesPrompt(cfg, c, { part: i + 1 }).tokens <= TOKEN_BUDGET);
  const partials = chunks.map((_, i) => ({ title: 'T', summary: 'S'.repeat(3000), decisions: [`D${i}`], action_items: [{ owner: 'A', task: `T${i}`, due: '' }] }));
  const groups = groupForReduce(partials);
  assert.ok(groups.length > 1);
  for (const g of groups) assert.ok(buildReducePrompt(cfg, g).tokens <= TOKEN_BUDGET);
});

test('transcript: mergeNotes dedups decisions and actions; minutesText reads well', () => {
  const m = mergeNotes([
    { title: '', summary: 'A.', decisions: ['Go'], action_items: [{ owner: 'Tom', task: 'Menu', due: '' }] },
    { title: 'Ops', summary: 'B.', decisions: ['go', 'Stop'], action_items: [{ owner: 'tom', task: 'menu', due: 'Fri' }] },
  ]);
  assert.deepEqual(m, { title: 'Ops', summary: 'A. B.', decisions: ['Go', 'Stop'], action_items: [{ owner: 'Tom', task: 'Menu', due: '' }] });
  assert.match(minutesText(m), /Minutes: Ops[\s\S]*Decisions: Go; Stop[\s\S]*Tom — Menu/);
});

// ---- tasks ------------------------------------------------------------------------------

test('tasks: greet detection and time parsing', () => {
  const now = new Date(2026, 10, 30, 10, 0, 0);
  assert.equal(isGreetTask('Greet Anna from Acme at 3pm'), true);
  assert.equal(isGreetTask('Restock the cups'), false);
  assert.equal(parseTaskTime('Greet Anna at 3pm', now).getHours(), 15);
  assert.equal(parseTaskTime('at 3:30 pm', now).getMinutes(), 30);
  assert.equal(parseTaskTime('meeting 15:00', now).getHours(), 15);
  assert.equal(parseTaskTime('greet him at 2', now).getHours(), 14);
  assert.equal(parseTaskTime('12am', now).getHours(), 0);
  assert.equal(parseTaskTime('tomorrow at noon', now).getDate(), 1);
  assert.equal(parseTaskTime('greet Anna', now), null);
  assert.equal(greetDelayMs('Greet Anna', now), 0);
  assert.equal(greetDelayMs('Greet Anna at 3pm', now), 5 * 3600e3);
  assert.equal(greetDelayMs('Greet Anna at 9:50', now), 0);     // 10 min late → now
  assert.equal(greetDelayMs('Greet Anna at 8am', now), null);   // stale
});

test('uuid: v4 shape even without randomUUID', () => {
  assert.match(uuid(), UUID_RE);
  const saved = globalThis.crypto.randomUUID;
  try {
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    assert.match(uuid(), UUID_RE);
  } finally {
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: saved, configurable: true });
  }
});

test('minutesText does not double "by" in due dates', () => {
  const t = minutesText({ title: 'X', summary: '', decisions: [], action_items: [{ owner: 'A', task: 'T', due: 'by Friday' }, { owner: 'B', task: 'U', due: 'Monday' }] });
  assert.match(t, /A — T \(by Friday\); B — U \(by Monday\)/);
});
