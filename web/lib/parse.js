// Parse, validate and repair model JSON.
//
// Output is schema-constrained on both paths, but on-device models can still
// stop mid-object (token limit) and some paths wrap JSON in code fences. The
// app must never crash or send a malformed Event because of that, so every
// model answer goes through one of the normalize* functions below.
import { validateCart } from './cart.js';

export const RECEPTION_INTENTS = ['answer', 'smalltalk', 'lead', 'visit', 'handoff'];
export const ORDER_INTENTS = ['ordering', 'question', 'confirm', 'handoff'];

/** Closes unterminated strings/arrays/objects and drops trailing commas. */
export function repairJson(s) {
  let out = String(s || '').trim();
  const stack = [];
  let inStr = false, esc = false;
  for (const ch of out) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if ((ch === '}' || ch === ']') && stack.length) stack.pop();
  }
  if (inStr) out += esc ? '\\"' : '"';
  // Drop a dangling comma/colon, and inside an object a key with no value:
  //   {"a":1,"b   → {"a":1}      {"a":1,"b":  → {"a":1}
  for (let i = 0; i < 3; i++) {
    out = out.replace(/[,:]\s*$/, '');
    if (stack[stack.length - 1] === '}') out = out.replace(/([,{])\s*"[^"]*"\s*$/, (m, p) => (p === '{' ? '{' : ''));
  }
  out += stack.reverse().join('');
  return out.replace(/,\s*([}\]])/g, '$1');
}

/** Lenient JSON extraction: fences, prose around the object, truncation. */
export function extractJson(raw) {
  if (raw && typeof raw === 'object') return raw;
  let s = String(raw || '').trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const tryParse = (t) => { try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : null; } catch { return null; } };
  let v = tryParse(s);
  if (v) return v;
  const start = s.indexOf('{');
  if (start < 0) return null;
  const end = s.lastIndexOf('}');
  if (end > start) { v = tryParse(s.slice(start, end + 1)); if (v) return v; }
  v = tryParse(repairJson(s.slice(start)));
  return v;
}

const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : (typeof v === 'number' ? String(v) : ''));

/**
 * reception turn → { reply, intent, lead?, visit?, problems[] }
 * Downgrades an intent whose payload is unusable, so we never send an empty lead.
 */
export function normalizeReception(raw) {
  const o = extractJson(raw) || {};
  const problems = [];
  let reply = str(o.reply, 800);
  let intent = RECEPTION_INTENTS.includes(o.intent) ? o.intent : null;
  if (!intent) problems.push(`unknown intent ${JSON.stringify(o.intent ?? null)}`);
  const leadIn = o.lead && typeof o.lead === 'object' ? o.lead : null;
  const visitIn = o.visit && typeof o.visit === 'object' ? o.visit : null;
  const lead = leadIn ? { name: str(leadIn.name, 120), contact: str(leadIn.contact, 160), need: str(leadIn.need, 400) } : null;
  const visit = visitIn ? { visitor: str(visitIn.visitor, 120), host: str(visitIn.host, 120), purpose: str(visitIn.purpose, 300) } : null;
  if (!intent) intent = lead?.name && lead?.contact ? 'lead' : visit?.visitor ? 'visit' : reply ? 'answer' : 'handoff';
  if (intent === 'lead' && !(lead && lead.name && lead.contact)) { problems.push('lead without name/contact'); intent = 'answer'; }
  if (intent === 'visit' && !(visit && visit.visitor)) { problems.push('visit without visitor'); intent = 'answer'; }
  if (!reply) {
    problems.push('empty reply');
    reply = intent === 'handoff' ? 'Let me check with the team — one moment please.' : 'Sorry, could you say that again?';
  }
  const out = { reply, intent, problems };
  if (intent === 'lead') out.lead = lead;
  if (intent === 'visit') out.visit = visit;
  return out;
}

/**
 * orders turn → { reply, intent, cart, table, rejected[], problems[] }
 * The cart is validated against the menu; when the model returns no cart at
 * all, the previous cart is kept (a missing field must not empty the order).
 */
export function normalizeOrders(raw, menu, prev = { cart: [], table: '' }) {
  const o = extractJson(raw) || {};
  const problems = [];
  let intent = ORDER_INTENTS.includes(o.intent) ? o.intent : null;
  if (!intent) { problems.push(`unknown intent ${JSON.stringify(o.intent ?? null)}`); intent = 'question'; }
  let cart = prev.cart || [], rejected = [];
  if (Array.isArray(o.cart)) ({ cart, rejected } = validateCart(o.cart, menu));
  else problems.push('missing cart');
  const table = str(o.table, 40) || prev.table || '';
  let reply = str(o.reply, 800);
  if (rejected.length) {
    const list = rejected.join(', ');
    const note = `Sorry, ${list} ${rejected.length > 1 ? "aren't" : "isn't"} on our menu.`;
    if (!rejected.every((r) => reply.toLowerCase().includes(r.toLowerCase()))) reply = reply ? `${note} ${reply}` : note;
  }
  if (!reply) { problems.push('empty reply'); reply = intent === 'handoff' ? 'Let me check with the staff — one moment.' : 'Anything else?'; }
  return { reply, intent, cart, table, rejected, problems };
}

/** minutes / rolling notes → { title, summary, decisions[], action_items[] } */
export function normalizeMinutes(raw) {
  const o = extractJson(raw) || {};
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    title: str(o.title, 160),
    summary: str(o.summary, 4000),
    decisions: [...new Set(list(o.decisions).map((d) => str(typeof d === 'object' && d ? d.text || d.decision : d, 400)).filter(Boolean))],
    action_items: list(o.action_items)
      .filter((a) => a && typeof a === 'object')
      .map((a) => ({ owner: str(a.owner, 80), task: str(a.task, 400), due: str(a.due, 80) }))
      .filter((a) => a.task),
  };
}
