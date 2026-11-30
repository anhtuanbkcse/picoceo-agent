// Transcript handling for the secretary: chunking for map prompts, rolling
// cadence and a deterministic merge of partial notes (used for the live view
// and as the fallback when the reduce call fails).
import { estimateTokens, truncateToTokens, CHUNK_TOKENS } from './prompts.js';

export const LINES_PER_ROLL = 8;

/** Splits pasted text into clean lines (drops blanks and timestamps-only lines). */
export function cleanLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*[-–]?\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((l) => l && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(l));
}

/**
 * Groups lines into chunks of ≤ maxTokens each. A single overlong line is
 * split into pieces so no chunk exceeds the budget.
 */
export function chunkLines(lines, maxTokens = CHUNK_TOKENS) {
  const chunks = [];
  let cur = [], tok = 0;
  const push = () => { if (cur.length) chunks.push(cur); cur = []; tok = 0; };
  for (const raw of lines) {
    const line = String(raw);
    const t = estimateTokens(line) + 1;
    if (t > maxTokens) {
      push();
      const step = maxTokens * 4 - 8;
      for (let i = 0; i < line.length; i += step) chunks.push([line.slice(i, i + step)]);
      continue;
    }
    if (tok + t > maxTokens) push();
    cur.push(line); tok += t;
  }
  push();
  return chunks;
}

/** True when enough new final lines are pending for a rolling notes update. */
export const shouldRoll = (pendingCount, every = LINES_PER_ROLL) => pendingCount >= every;

const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Deterministic merge of partial notes (same shape as the minutes schema). */
export function mergeNotes(partials) {
  const out = { title: '', summary: '', decisions: [], action_items: [] };
  const seenD = new Set(), seenA = new Set();
  const sums = [];
  for (const p of partials || []) {
    if (!p) continue;
    if (!out.title && p.title) out.title = p.title;
    if (p.summary) sums.push(p.summary.trim());
    for (const d of p.decisions || []) { const k = key(d); if (k && !seenD.has(k)) { seenD.add(k); out.decisions.push(d); } }
    for (const a of p.action_items || []) {
      const k = `${key(a.owner)}|${key(a.task)}`;
      if (a.task && !seenA.has(k)) { seenA.add(k); out.action_items.push({ owner: a.owner || '', task: a.task, due: a.due || '' }); }
    }
  }
  out.summary = sums.join(' ');
  return out;
}

/**
 * Groups partials so each reduce prompt stays under budget; the caller reduces
 * each group and repeats until one group remains (hierarchical map-reduce).
 */
export function groupForReduce(partials, maxTokens = CHUNK_TOKENS) {
  const groups = [];
  let cur = [], tok = 0;
  for (const p of partials) {
    let s = JSON.stringify(p);
    let item = p;
    if (estimateTokens(s) > maxTokens) {           // a pathological partial: shrink its summary
      item = { ...p, summary: truncateToTokens(p.summary, Math.floor(maxTokens / 2)) };
      s = JSON.stringify(item);
    }
    const t = estimateTokens(s) + 4;
    if (cur.length && tok + t > maxTokens) { groups.push(cur); cur = []; tok = 0; }
    cur.push(item); tok += t;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

/** Human-readable minutes for the Event text. */
export function minutesText(m) {
  const lines = [m.title ? `Minutes: ${m.title}` : 'Meeting minutes', m.summary];
  if (m.decisions.length) lines.push(`Decisions: ${m.decisions.join('; ')}`);
  if (m.action_items.length) lines.push(`Actions: ${m.action_items.map((a) => `${a.owner || 'Unassigned'} — ${a.task}${a.due ? ` (${/^(by|before|on|this|next|until|end)\b/i.test(a.due) ? a.due : `by ${a.due}`})` : ''}`).join('; ')}`);
  return lines.filter(Boolean).join('\n');
}
