// Menu-grounded cart: the model proposes a cart, this module decides what is
// actually on it. Items not on the menu are rejected; prices come only from
// the menu (the model never states a total).

export const MAX_QTY = 50;

/** Lowercase, no accents, no punctuation, single spaces. */
export function normName(s) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const singular = (w) => w.replace(/(ies)$/, 'y').replace(/(ches|shes|xes|ses)$/, (m) => m.slice(0, -2)).replace(/([^s])s$/, '$1');
const singularPhrase = (s) => s.split(' ').map(singular).join(' ');

/**
 * Finds the menu entry a free-form name refers to, or null.
 * Exact (normalized) match first, then plural-insensitive, then a unique
 * containment match ("latte" → "Oat Latte" only if no other item contains it).
 */
export function matchMenuItem(name, menu) {
  const n = normName(name);
  if (!n || !Array.isArray(menu)) return null;
  const items = menu.filter((m) => m && m.name);
  let hit = items.find((m) => normName(m.name) === n);
  if (hit) return hit;
  const ns = singularPhrase(n);
  hit = items.find((m) => singularPhrase(normName(m.name)) === ns);
  if (hit) return hit;
  if (ns.length >= 4) {
    const cands = items.filter((m) => {
      const mn = singularPhrase(normName(m.name));
      return (` ${mn} `).includes(` ${ns} `) || (mn.length >= 4 && (` ${ns} `).includes(` ${mn} `));
    });
    if (cands.length === 1) return cands[0];
  }
  return null;
}

/**
 * Validates a model-proposed cart against the menu.
 * @returns {{cart: {name:string, qty:number, notes:string}[], rejected: string[]}}
 */
export function validateCart(items, menu) {
  const out = new Map();
  const rejected = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    const m = matchMenuItem(it.name, menu);
    if (!m) { if (it.name && String(it.name).trim()) rejected.push(String(it.name).trim().slice(0, 60)); continue; }
    let qty = Math.round(Number(it.qty));
    if (!Number.isFinite(qty)) qty = 1;
    if (qty <= 0) continue;
    qty = Math.min(MAX_QTY, qty);
    const notes = typeof it.notes === 'string' ? it.notes.trim().slice(0, 120) : '';
    const prev = out.get(m.name);
    if (prev) {
      prev.qty = Math.min(MAX_QTY, prev.qty + qty);
      if (notes && !prev.notes.includes(notes)) prev.notes = prev.notes ? `${prev.notes}; ${notes}` : notes;
    } else out.set(m.name, { name: m.name, qty, notes });
  }
  return { cart: [...out.values()], rejected: [...new Set(rejected)] };
}

/**
 * Parses a menu price string: "$4.50", "4,50 €", "45.000đ", "45,000 VND", "€3".
 * @returns {{amount:number, prefix:string, suffix:string, decimals:number} | null}
 */
export function parsePrice(s) {
  const str = String(s || '').trim();
  const m = str.match(/^([^\d-]*?)\s*(\d[\d.,\s]*\d|\d)\s*([^\d]*)$/);
  if (!m) return null;
  const prefix = m[1].trim(), suffix = m[3].trim();
  let num = m[2].replace(/\s/g, '');
  let decimals = 0;
  // A separator followed by exactly 3 digits is a thousands separator
  // ("45.000đ", "45,000 VND"); 1–2 digits after the last one are decimals.
  const lastSep = Math.max(num.lastIndexOf('.'), num.lastIndexOf(','));
  if (lastSep >= 0) {
    const frac = num.slice(lastSep + 1);
    const intPart = num.slice(0, lastSep).replace(/[.,]/g, '');
    if (frac.length === 3) num = intPart + frac;
    else { num = `${intPart}.${frac}`; decimals = frac.length; }
  }
  const amount = Number(num);
  if (!Number.isFinite(amount)) return null;
  return { amount, prefix, suffix, decimals };
}

function formatAmount(amount, decimals) {
  const fixed = amount.toFixed(decimals);
  const [i, f] = fixed.split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return f ? `${grouped}.${f}` : grouped;
}

/**
 * Total from menu prices. Returns '' when any price is missing/unparseable or
 * currencies differ — the agent then shows no total rather than a wrong one.
 */
export function cartTotal(cart, menu) {
  if (!Array.isArray(cart) || !cart.length) return '';
  let sum = 0, cur = null, decimals = 0;
  for (const it of cart) {
    const m = matchMenuItem(it.name, menu);
    const p = m && parsePrice(m.price);
    if (!p) return '';
    const key = `${p.prefix}|${p.suffix}`;
    if (cur !== null && cur !== key) return '';
    cur = key;
    decimals = Math.max(decimals, p.decimals);
    sum += p.amount * it.qty;
  }
  const [prefix, suffix] = cur.split('|');
  return `${prefix}${formatAmount(Math.round(sum * 100) / 100, decimals)}${suffix ? (suffix.length > 1 ? ' ' : '') + suffix : ''}`;
}

/** One-line human summary for the order event text. */
export function cartSummary(cart) {
  return cart.map((i) => `${i.qty}× ${i.name}${i.notes ? ` (${i.notes})` : ''}`).join(', ');
}
