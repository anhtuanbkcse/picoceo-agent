// Pairing link / token parsing (see docs/PROTOCOL.md "Pairing").
//
//   <AGENT_APP_URL>/#pair=<pairing token>&api=<control plane origin>
//
// The device accepts the full link, just the hash part, or a bare token.

const TOKEN_RE = /pca1\.[A-Za-z0-9_-]+\.[0-9a-f]+/;

/** Normalizes an API origin: must be http(s), no trailing slash, no path. */
export function normalizeApi(api) {
  if (!api) return '';
  try {
    const u = new URL(String(api).trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.origin;
  } catch { return ''; }
}

function fromParams(str) {
  const p = new URLSearchParams(str.replace(/^[#?]/, ''));
  const token = p.get('pair');
  if (!token) return null;
  return { token: token.trim(), api: normalizeApi(p.get('api')) };
}

/**
 * Parses whatever the user pasted or the page was opened with.
 * @param {string} input     link, "#pair=…&api=…", or "pca1.…"
 * @param {string} [fallbackApi]  used when the input carries no api (bare token)
 * @returns {{token: string, api: string} | null}
 */
export function parsePairInput(input, fallbackApi = '') {
  const s = String(input || '').trim();
  if (!s) return null;
  let out = null;
  const hashAt = s.indexOf('#');
  if (hashAt >= 0) out = fromParams(s.slice(hashAt + 1));
  if (!out && /[?&]pair=/.test(s)) out = fromParams(s.slice(s.indexOf('?') >= 0 ? s.indexOf('?') : 0));
  if (!out && /^pair=/.test(s)) out = fromParams(s);
  if (!out) {
    const m = s.match(TOKEN_RE);
    if (m) out = { token: m[0], api: '' };
  }
  if (!out || !TOKEN_RE.test(out.token)) return null;
  if (!out.api) out.api = normalizeApi(fallbackApi);
  return out;
}

function b64urlDecode(s) {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  if (typeof atob === 'function') {
    const bin = atob(pad);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return Buffer.from(pad, 'base64').toString('utf8');
}

/** Reads the (unverified) payload of a pca1 token, e.g. to show its expiry. */
export function decodeToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || parts[0] !== 'pca1') return null;
  try {
    const obj = JSON.parse(b64urlDecode(parts[1]));
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}

/** True when a pairing token's exp has passed (unknown exp → not expired). */
export function isExpired(token, nowMs = Date.now()) {
  const p = decodeToken(token);
  return !!(p && typeof p.exp === 'number' && p.exp * 1000 < nowMs);
}

/** Removes "#pair=…" from a URL so a reload does not try to claim again. */
export function stripPairHash(href) {
  const u = new URL(href);
  if (/(^|[#&])pair=/.test(u.hash)) u.hash = '';
  return u.toString().replace(/#$/, '');
}
