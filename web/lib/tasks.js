// Proactive company tasks ("Greet Anna from Acme at 3pm and offer coffee").

/** Tasks the receptionist should act on by speaking to someone. */
export function isGreetTask(text) {
  return /\b(greet|welcome|say hi|say hello|meet and greet|receive)\b/i.test(String(text || ''));
}

/**
 * Finds a clock time in a task and returns the next such moment as a Date
 * (today, or tomorrow when "tomorrow" is said). null when no time is given.
 *   "at 3pm", "at 3:30 pm", "15:00", "at 9", "at noon"
 */
export function parseTaskTime(text, now = new Date()) {
  const s = String(text || '').toLowerCase();
  let h = null, m = 0;
  let mt = s.match(/\b(\d{1,2})(?::|\.)(\d{2})\s*(am|pm|a\.m\.|p\.m\.)?/);
  if (mt) { h = +mt[1]; m = +mt[2]; if (mt[3]) h = to24(h, mt[3]); }
  else if ((mt = s.match(/\b(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/))) { h = to24(+mt[1], mt[2]); }
  else if ((mt = s.match(/\bat (\d{1,2})\b(?!\s*(?:people|guests|min|minutes|%))/))) { h = +mt[1]; if (h >= 1 && h <= 7) h += 12; }
  else if (/\bnoon\b|\bmidday\b/.test(s)) h = 12;
  if (h === null || h > 23 || m > 59) return null;
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (/\btomorrow\b/.test(s)) d.setDate(d.getDate() + 1);
  return d;
}

function to24(h, ap) {
  const pm = ap.startsWith('p');
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
}

/**
 * When to act on a greet task: immediately if no time, at the time if it is
 * still ahead (within 12 h), and immediately if it is up to 30 min past.
 * @returns {number|null} delay in ms, or null when it is stale.
 */
export function greetDelayMs(text, now = new Date()) {
  const at = parseTaskTime(text, now);
  if (!at) return 0;
  const d = at.getTime() - now.getTime();
  if (d > 12 * 3600e3) return null;
  if (d < -30 * 60e3) return null;
  return Math.max(0, d);
}
