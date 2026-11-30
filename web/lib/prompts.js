// Prompt builders and output schemas (docs/PROTOCOL.md "Model output schemas").
//
// Every call is single-turn: on-device Gemini Nano has no chat session in
// Firebase AI Logic, so the last turns are folded into one prompt, and the
// whole request is kept under ~3500 tokens (oldest turns go first, then the
// knowledge base is trimmed).
import { RECEPTION_INTENTS, ORDER_INTENTS } from './parse.js';

export const TOKEN_BUDGET = 3500;
export const MAX_TURNS = 10;

/** Rough token estimate (≈4 chars/token for Latin text; conservative). */
export const estimateTokens = (s) => Math.ceil(String(s || '').length / 4);

/** Cuts text to ≈maxTokens, at a word boundary when possible. */
export function truncateToTokens(s, maxTokens) {
  const text = String(s || '');
  const lim = Math.max(0, Math.floor(maxTokens * 4));
  if (text.length <= lim) return text;
  if (lim <= 1) return '';
  let cut = text.slice(0, lim - 1);
  const ws = cut.lastIndexOf(' ');
  if (ws > lim * 0.7) cut = cut.slice(0, ws);
  return `${cut}…`;
}

export function languageName(tag) {
  try {
    const base = String(tag || 'en').split('-')[0];
    const n = new Intl.DisplayNames(['en'], { type: 'language' }).of(base);
    if (n && n !== base) return n;
  } catch { /* invalid tag */ }
  return tag || 'English';
}

// ---- schemas (cloud: responseJsonSchema · device: responseConstraint) -------

export function receptionSchema() {
  return {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      intent: { type: 'string', enum: RECEPTION_INTENTS },
      lead: {
        type: 'object',
        properties: { name: { type: 'string' }, contact: { type: 'string' }, need: { type: 'string' } },
        required: ['name', 'contact', 'need'],
      },
      visit: {
        type: 'object',
        properties: { visitor: { type: 'string' }, host: { type: 'string' }, purpose: { type: 'string' } },
        required: ['visitor', 'host', 'purpose'],
      },
    },
    required: ['reply', 'intent'],
  };
}

export function ordersSchema(menu = []) {
  const names = menu.map((m) => m.name).filter(Boolean);
  const name = names.length ? { type: 'string', enum: names } : { type: 'string' };
  return {
    type: 'object',
    properties: {
      reply: { type: 'string' },
      intent: { type: 'string', enum: ORDER_INTENTS },
      cart: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name, qty: { type: 'integer', minimum: 1, maximum: 50 }, notes: { type: 'string' } },
          required: ['name', 'qty', 'notes'],
        },
      },
      table: { type: 'string' },
    },
    required: ['reply', 'intent', 'cart', 'table'],
  };
}

export function minutesSchema() {
  return {
    type: 'object',
    properties: {
      title: { type: 'string' },
      summary: { type: 'string' },
      decisions: { type: 'array', items: { type: 'string' } },
      action_items: {
        type: 'array',
        items: {
          type: 'object',
          properties: { owner: { type: 'string' }, task: { type: 'string' }, due: { type: 'string' } },
          required: ['owner', 'task', 'due'],
        },
      },
    },
    required: ['title', 'summary', 'decisions', 'action_items'],
  };
}

// ---- budget fitting ---------------------------------------------------------

/**
 * Assembles head + knowledge + folded history + tail under the token budget.
 * Drops the oldest turns first, then trims knowledge (never below ~150
 * tokens), then the tail itself as a last resort.
 * @returns {{prompt:string, tokens:number, turnsKept:number, knowledgeTrimmed:boolean}}
 */
export function fitPrompt({ head, knowledge = '', knowledgeLabel = 'Company knowledge', history = [], tail }, budget = TOKEN_BUDGET) {
  let turns = history.slice(-MAX_TURNS);
  let know = String(knowledge || '').trim();
  let knowledgeTrimmed = false;
  const assemble = () => [
    head,
    know ? `\n${knowledgeLabel}:\n${know}` : '',
    turns.length ? `\nConversation so far:\n${turns.join('\n')}` : '',
    `\n${tail}`,
  ].filter(Boolean).join('\n');
  let prompt = assemble();
  while (estimateTokens(prompt) > budget && turns.length) { turns = turns.slice(1); prompt = assemble(); }
  if (estimateTokens(prompt) > budget && know) {
    const over = estimateTokens(prompt) - budget;
    know = truncateToTokens(know, Math.max(150, estimateTokens(know) - over - 10));
    knowledgeTrimmed = true;
    prompt = assemble();
  }
  if (estimateTokens(prompt) > budget) prompt = truncateToTokens(prompt, budget);
  return { prompt, tokens: estimateTokens(prompt), turnsKept: turns.length, knowledgeTrimmed };
}

/** history items: {role:'user'|'agent'|'team', text} → "Visitor: …" lines */
export function foldHistory(history, userLabel = 'Visitor') {
  return (history || [])
    .filter((h) => h && h.text)
    .map((h) => `${h.role === 'user' ? userLabel : h.role === 'team' ? 'Team (via you)' : 'You'}: ${String(h.text).replace(/\s+/g, ' ').trim().slice(0, 600)}`);
}

function agentHead(cfg, role) {
  const lang = languageName(cfg.language || 'en-US');
  return [
    `You are ${cfg.name || 'the agent'}, ${role} for ${cfg.company?.name || 'the company'}.`,
    cfg.persona ? `Persona: ${cfg.persona}` : '',
    `Always reply in ${lang}. Replies are spoken aloud: 1–3 short sentences, no lists, no markdown, no emoji.`,
  ].filter(Boolean).join('\n');
}

// ---- reception ---------------------------------------------------------------

export function buildReceptionPrompt(cfg, history, userText, { tasks = [] } = {}, budget = TOKEN_BUDGET) {
  const head = [
    agentHead(cfg, 'the front-desk receptionist talking with a visitor in person'),
    '',
    'Rules:',
    '- Use ONLY the company knowledge below. Never invent facts, prices, names, times or availability.',
    '- If the answer is not in the knowledge, or the visitor needs a person, set intent "handoff" and politely say you will check with the team (e.g. "Let me check with the team — one moment").',
    `- If the visitor wants to buy, book, get a quote or be contacted: ask for their name and a phone or email. Once you have BOTH name and contact, set intent "lead" and fill lead {name, contact, need}, and tell them ${cfg.reports_to ? `the ${cfg.reports_to} team` : 'the team'} will be in touch.`,
    '- If the visitor has come to meet someone: set intent "visit" with visit {visitor, host, purpose} (ask their name first if unknown) and tell them you will let the host know.',
    '- Greetings, thanks and chit-chat: intent "smalltalk". Facts from the knowledge: intent "answer".',
    '- Never ask for passwords, card numbers or ID numbers.',
    'Return JSON only.',
  ].join('\n');
  const t = tasks.filter(Boolean).slice(-3);
  const tail = [
    t.length ? `Instructions from the company for today:\n${t.map((x) => `- ${x}`).join('\n')}\n` : '',
    `Visitor: ${String(userText || '').trim()}`,
    'You (JSON):',
  ].filter(Boolean).join('\n');
  return fitPrompt({ head, knowledge: cfg.knowledge, history: foldHistory(history, 'Visitor'), tail }, budget);
}

/** Proactive turn: the company asked the agent to do something (e.g. greet a guest). */
export function buildTaskPrompt(cfg, taskText, budget = TOKEN_BUDGET) {
  const head = [
    agentHead(cfg, 'the front-desk receptionist'),
    '',
    'The company just gave you an instruction to carry out now, speaking to the person in front of you.',
    'Say exactly what you would say (warm, 1–2 sentences). Do not mention the instruction itself or that you were told.',
    'Use only facts from the instruction and the company knowledge. intent must be "smalltalk". Return JSON only.',
  ].join('\n');
  return fitPrompt({ head, knowledge: cfg.knowledge, tail: `Instruction: ${String(taskText).trim()}\nYou (JSON):` }, budget);
}

// ---- orders ---------------------------------------------------------------------

export function menuLines(menu) {
  return (menu || []).map((m) => `- ${m.name} — ${m.price}${m.desc ? ` — ${m.desc}` : ''}`).join('\n');
}

export function buildOrdersPrompt(cfg, history, userText, { cart = [], table = '' } = {}, budget = TOKEN_BUDGET) {
  const head = [
    agentHead(cfg, 'the order-taker for a guest ordering from their phone'),
    '',
    'Rules:',
    '- Only items from the MENU can be ordered. Use the exact menu names in "cart".',
    '- If the guest asks for something not on the menu, say it is not available and suggest a similar menu item. Do NOT add it.',
    '- "cart" must be the FULL updated cart after this message (keep earlier items unless the guest removes or changes them).',
    '- Put options like "oat milk" or "no sugar" in notes. qty is a whole number ≥ 1.',
    '- Never state prices or totals that are not on the menu; the app shows the total.',
    '- If the guest mentions a table number or name, put it in "table"; otherwise keep the current table.',
    '- intent: "ordering" when the cart changes, "question" for questions about the menu or the place, "confirm" when the guest says that is everything / wants to place the order, "handoff" when staff must help (allergies you cannot verify, complaints, payment problems).',
    'Return JSON only.',
  ].join('\n');
  const knowledge = `MENU:\n${menuLines(cfg.menu)}${cfg.knowledge ? `\n\nAbout the place:\n${cfg.knowledge}` : ''}`;
  const tail = [
    `Current cart: ${JSON.stringify(cart.map(({ name, qty, notes }) => ({ name, qty, notes: notes || '' })))}`,
    `Current table: ${table ? JSON.stringify(table) : '(unknown)'}`,
    `Guest: ${String(userText || '').trim()}`,
    'You (JSON):',
  ].join('\n');
  return fitPrompt({ head, knowledge, knowledgeLabel: 'Menu and facts', history: foldHistory(history, 'Guest'), tail }, budget);
}

// ---- secretary ------------------------------------------------------------------

export const CHUNK_TOKENS = 2400;   // transcript share of a map prompt

export function buildNotesPrompt(cfg, lines, { part = 1, title = '' } = {}, budget = TOKEN_BUDGET) {
  const head = [
    `You are ${cfg.name || 'the meeting secretary'} taking minutes for ${cfg.company?.name || 'the company'}.`,
    `Write in ${languageName(cfg.language || 'en-US')}.`,
    `Below is part ${part} of a live meeting transcript (speech-to-text, may contain errors).`,
    'Extract notes for THIS part only:',
    '- title: a short meeting title if you can tell, else "".',
    '- summary: 1–3 sentences of what was discussed.',
    '- decisions: only things the participants explicitly agreed or decided.',
    '- action_items: concrete follow-ups with owner (a person named, or "" if none), task, due ("" if none said).',
    'Do not invent anything not in the transcript. Return JSON only.',
    title ? `Meeting: ${title}` : '',
  ].filter(Boolean).join('\n');
  const tail = `Transcript part ${part}:\n${lines.join('\n')}\n\nNotes (JSON):`;
  return fitPrompt({ head, tail }, budget);
}

export function buildReducePrompt(cfg, partials, { title = '' } = {}, budget = TOKEN_BUDGET) {
  const head = [
    `You are ${cfg.name || 'the meeting secretary'} writing the final minutes for ${cfg.company?.name || 'the company'}.`,
    `Write in ${languageName(cfg.language || 'en-US')}.`,
    'Merge the partial notes below (in meeting order) into one set of minutes:',
    '- title: short meeting title.',
    '- summary: 2–5 sentences covering the whole meeting.',
    '- decisions: merged, deduplicated, keep the latest version if a decision changed.',
    '- action_items: merged and deduplicated; keep owner and due.',
    'Use only what is in the notes. Return JSON only.',
    title ? `Meeting: ${title}` : '',
  ].filter(Boolean).join('\n');
  const body = partials.map((p, i) => `Part ${i + 1}: ${JSON.stringify(p)}`).join('\n');
  return fitPrompt({ head, tail: `${body}\n\nFinal minutes (JSON):` }, budget);
}
