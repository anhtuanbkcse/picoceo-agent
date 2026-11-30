// Deterministic, rule-based stand-in for the model (?ai=mock). It returns the
// same JSON shapes as Gemini so the whole app, the protocol and the tests run
// without Firebase. It reads the structured `input` of a call, not the prompt.
import { normName, matchMenuItem } from './cart.js';
import { mergeNotes } from './transcript.js';

const STOP = new Set('the a an and or of to in on at for is are do does you your we our can i me my it this that what when where how which who with have has be there any from about please tell'.split(' '));
const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, couple: 2 };

const words = (s) => normName(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w));
const NAME_RE = /(?:my name is|[Ii]'m|[Ii] am|[Tt]his is|[Nn]ame's|[Ii]t's)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)?)/u;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/;

function bestKnowledgeLine(knowledge, question) {
  const q = new Set(words(question).map((w) => w.replace(/s$/, '')));
  if (!q.size) return null;
  let best = null, score = 0;
  for (const line of String(knowledge || '').split(/\n|(?<=\.)\s+/)) {
    const lw = new Set(words(line).map((w) => w.replace(/s$/, '')));
    let s = 0;
    for (const w of q) if (lw.has(w)) s += 1;
    if (s > score) { score = s; best = line.trim(); }
  }
  return score >= 1 ? best : null;
}

// ---- reception -----------------------------------------------------------------

function reception({ cfg, history = [], text }) {
  const t = String(text || '').trim();
  const lower = t.toLowerCase();
  const userTurns = [...history.filter((h) => h.role === 'user').map((h) => h.text), t];
  const all = userTurns.join('\n');
  const nameM = all.match(NAME_RE);
  const name = nameM ? nameM[1].replace(/\s+(from|and|here)$/i, '') : '';
  const contact = (all.match(EMAIL_RE) || all.match(PHONE_RE) || [''])[0].trim();
  const visitRe = /\b(here to see|here for|meeting with|appointment with|here to meet|visiting|i'?m meeting)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)?)?/u;
  const visitTurn = userTurns.find((u) => visitRe.test(u));
  const leadRe = /\b(quote|wholesale|subscription|catering|cater|supply|buy|purchase|contact me|call me|email me|interested in|sign up|book (a|the) (cart|coffee cart))\b/i;
  const leadTurn = userTurns.find((u) => leadRe.test(u) && !visitRe.test(u));
  const out = (reply, intent, extra = {}) => ({ reply, intent, ...extra });
  const hi = name ? `, ${name.split(' ')[0]}` : '';

  if (/^(hi|hello|hey|good (morning|afternoon|evening)|xin chào)\b[\s!.,]*$/i.test(t)) return out(`Hello${hi}! How can I help you today?`, 'smalltalk');
  if (/^(thanks|thank you|bye|goodbye|cheers)\b/i.test(t)) return out(`You're welcome${hi}! Have a lovely day.`, 'smalltalk');
  // An explicit request for a person wins over any earlier lead/visit context.
  if (/\b(manager|refund|complain|complaint|lost|broken|speak to (someone|a person|a human))\b/i.test(lower)) {
    return out('Let me check with the team — one moment please.', 'handoff');
  }

  if (visitTurn) {
    const host = (visitTurn.match(visitRe) || [])[2] || '';
    const purpose = visitRe.test(t) ? (t.match(/\b(?:for|about)\s+(?:a |an |the )?([^.!?]+)/i)?.[1] || 'meeting') : 'meeting';
    if (!name) return out(`Welcome! May I have your name so I can let ${host || 'them'} know you're here?`, 'smalltalk');
    const isNew = !history.some((h) => h.role === 'agent' && /let .* know you're here/i.test(h.text));
    if (isNew) return out(`Thanks ${name.split(' ')[0]}, I'll let ${host || 'the team'} know you're here. Please take a seat — can I get you a coffee?`, 'visit', { visit: { visitor: name, host, purpose } });
  }
  if (leadTurn) {
    const sent = history.some((h) => h.role === 'agent' && /will be in touch/i.test(h.text));
    if (!sent) {
      if (!name && !contact) return out('Happy to help with that! May I have your name and a phone number or email so our team can follow up?', 'smalltalk');
      if (!name) return out('Thanks! And your name, please?', 'smalltalk');
      if (!contact) return out(`Thanks ${name.split(' ')[0]}! What's the best phone number or email to reach you?`, 'smalltalk');
      const need = leadTurn.replace(NAME_RE, '').replace(EMAIL_RE, '').replace(PHONE_RE, '').replace(/\s+/g, ' ').trim().slice(0, 200);
      return out(`Perfect, ${name.split(' ')[0]}. I've passed this to our ${cfg.reports_to || 'team'} team — they will be in touch within one business day.`, 'lead', { lead: { name, contact, need } });
    }
  }
  const line = bestKnowledgeLine(cfg.knowledge, t);
  if (line && words(t).length) return out(line, 'answer');
  return out("Good question — let me check with the team. One moment please.", 'handoff');
}

function proactive({ cfg, task }) {
  const m = String(task).match(/(?:[Gg]reet|[Ww]elcome|[Mm]eet)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)?)(?:\s+from\s+([A-Z][\p{L}&'-]*(?:\s+[A-Z][\p{L}&'-]*)*))?/u);
  const who = m ? m[1] : '';
  const offer = /coffee|drink|tea|water/i.test(task) ? ' Can I get you a coffee while you wait?' : '';
  return { reply: `Hi${who ? ` ${who}` : ''}, welcome to ${cfg.company?.name || 'our office'}!${m?.[2] ? ` Great to have you here from ${m[2]}.` : ''}${offer}`, intent: 'smalltalk' };
}

// ---- orders ---------------------------------------------------------------------

function orders({ cfg, text, cart = [], table = '' }) {
  const menu = cfg.menu || [];
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  const next = cart.map((i) => ({ ...i }));
  let tbl = table;
  const tm = raw.match(/\btable\s*(?:number|no\.?|#)?\s*([A-Za-z]?\d+[A-Za-z]?)/i);
  if (tm) tbl = tm[1];

  if (/\b(allerg|gluten|celiac|nut[- ]free|peanut)/i.test(lower)) {
    return { reply: "Let me check that with the kitchen staff — one moment.", intent: 'handoff', cart: next, table: tbl };
  }

  // Aliases: full names, plus a unique distinctive last word ("croissant").
  const aliases = [];
  for (const m of menu) {
    const n = normName(m.name);
    aliases.push([n, m]);
    const last = n.split(' ').pop();
    if (last !== n && last.length >= 5 && menu.filter((x) => normName(x.name).split(' ').includes(last)).length === 1) aliases.push([last, m]);
  }
  aliases.sort((a, b) => b[0].length - a[0].length);

  let work = ` ${normName(raw)} `;
  const added = [], removed = [];
  const removing = /\b(remove|cancel|take off|drop|no more)\b/.test(lower);
  for (const [alias, m] of aliases) {
    const re = new RegExp(`(?:\\b(\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|couple)\\s+(?:of\\s+)?)?\\b${alias.replace(/ /g, '\\s+')}(?:e?s)?\\b`, 'g');
    work = work.replace(re, (_, q) => {
      const qty = q ? (NUM[q] || parseInt(q, 10) || 1) : 1;
      const after = lower.slice(lower.indexOf(alias.split(' ').pop()) + alias.split(' ').pop().length);
      const nm = after.match(/^\w*\s+((?:with|no|extra|without)\s+[a-z ]+?)(?=,|\.| and |$)/);
      if (removing) removed.push(m.name);
      else added.push({ name: m.name, qty, notes: nm ? nm[1].trim() : '' });
      return ' ';
    });
  }
  for (const r of removed) { const i = next.findIndex((x) => x.name === r); if (i >= 0) next.splice(i, 1); }
  for (const a of added) {
    const ex = next.find((x) => x.name === a.name);
    if (ex) { ex.qty += a.qty; if (a.notes) ex.notes = a.notes; } else next.push(a);
  }
  // Something requested that is not on the menu → hand it to validation.
  const want = lower.match(/\b(?:i'?d like|can i (?:get|have)|i want|give me|i'll have|we'll have)\s+(?:a |an |some |one |two |the )?([a-z][a-z ]{2,30}?)(?=[,.!?]| please| and|$)/);
  if (!added.length && !removed.length && want && !matchMenuItem(want[1], menu)) {
    return { reply: 'Anything else from the menu?', intent: 'ordering', cart: [...next, { name: want[1].trim(), qty: 1, notes: '' }], table: tbl };
  }
  if (/\b(that'?s (all|it|everything)|confirm|place (the |my )?order|send (it|the order)|i'?m done|nothing else)\b/.test(lower)) {
    return {
      reply: next.length ? `Great — ${next.map((i) => `${i.qty} ${i.name}`).join(', ')}${tbl ? ` for table ${tbl}` : ''}. Tap "Confirm order" to send it to the kitchen.` : "Your cart is empty — what would you like?",
      intent: next.length ? 'confirm' : 'question', cart: next, table: tbl,
    };
  }
  if (added.length || removed.length) {
    const parts = [];
    if (added.length) parts.push(`Added ${added.map((a) => `${a.qty} ${a.name}${a.notes ? ` (${a.notes})` : ''}`).join(', ')}`);
    if (removed.length) parts.push(`Removed ${removed.join(', ')}`);
    return { reply: `${parts.join('. ')}.${tbl ? '' : ' Which table are you at?'} Anything else?`, intent: 'ordering', cart: next, table: tbl };
  }
  if (tm) return { reply: `Got it, table ${tbl}. What would you like?`, intent: 'ordering', cart: next, table: tbl };
  if (/\bmenu|what do you have|recommend/.test(lower)) {
    return { reply: `We have ${menu.slice(0, 4).map((m) => m.name).join(', ')} and more — see the menu above.`, intent: 'question', cart: next, table: tbl };
  }
  const item = menu.find((m) => words(raw).some((w) => normName(m.name).includes(w) || normName(m.desc).includes(w)));
  if (item) return { reply: `${item.name}${item.desc ? `: ${item.desc}` : ''} — ${item.price}.`, intent: 'question', cart: next, table: tbl };
  const line = bestKnowledgeLine(cfg.knowledge, raw);
  if (line) return { reply: line, intent: 'question', cart: next, table: tbl };
  return { reply: 'Let me check with the staff — one moment.', intent: 'handoff', cart: next, table: tbl };
}

// ---- secretary ----------------------------------------------------------------

const DUE_RE = /\b(?:by|before|on|this|next)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|week|month|january|february|march|april|may|june|july|august|september|october|november|december|end of (?:the )?(?:day|week|month))\b|\btomorrow\b/i;

function notes({ lines = [] }) {
  const decisions = [], action_items = [];
  let title = '';
  const said = [];
  for (const line of lines) {
    const sm = line.match(/^([A-Z][\p{L}'-]+(?:\s[A-Z][\p{L}'-]+)?):\s*(.*)$/u);
    const speaker = sm ? sm[1] : '';
    const body = sm ? sm[2] : line;
    said.push(body);
    const tm = body.match(/\b((?:weekly|daily|monthly|quarterly|team|board|ops|planning|sales|kick-?off)(?:\s\w+)?\s+meeting)\b/i);
    if (!title && tm) title = tm[1].replace(/\b\w/g, (c) => c.toUpperCase());
    if (/\b(let'?s do it|we'?ll go with|agreed|decided|decision is|let'?s go with|approved?|repair it)\b/i.test(body)) {
      decisions.push(body.replace(/^(okay|ok|so|yes|agreed)[,.]?\s*/i, '').replace(/^let'?s do it\.?\s*/i, '').trim() || body.trim());
    }
    const am = body.match(/\b(?:I'?ll|I will|I can)\s+([^.!?]+)/i);
    if (am && speaker && !/^(be|see you|start)\b/i.test(am[1])) {
      const due = (body.match(DUE_RE) || [''])[0];
      action_items.push({ owner: speaker, task: am[1].replace(DUE_RE, '').replace(/\s+/g, ' ').trim(), due });
    }
  }
  const summary = said.length ? `Discussed: ${said.slice(0, 2).join(' ').slice(0, 220)}${said.join(' ').length > 220 ? '…' : ''}` : '';
  return { title, summary, decisions, action_items };
}

function reduce({ partials = [] }) {
  const m = mergeNotes(partials);
  const topics = partials.map((p) => p.summary.replace(/^Discussed:\s*/, '')).filter(Boolean);
  m.summary = topics.length ? `The meeting covered ${partials.length} part${partials.length > 1 ? 's' : ''}. ${topics.join(' ').slice(0, 600)}` : '';
  if (!m.title) m.title = 'Meeting';
  return m;
}

// ---- provider -------------------------------------------------------------------

/**
 * @param {{source?: 'on_device'|'in_cloud', delayMs?: number}} [opts]
 * @returns {{kind:'mock', generate(req:{task:string,input:object}): Promise<{text:string, source:string}>}}
 */
export function createMockModel({ source = 'on_device', delayMs = 120 } = {}) {
  const handlers = { reception, task: proactive, orders, notes, reduce };
  return {
    kind: 'mock',
    async generate({ task, input }) {
      const fn = handlers[task];
      if (!fn) throw new Error(`mock: unknown task ${task}`);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return { text: JSON.stringify(fn(input || {})), source };
    },
  };
}

export const _test = { reception, proactive, orders, notes, reduce };
