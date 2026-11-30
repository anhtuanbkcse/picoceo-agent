// The agent's face in voice mode. The company picks it in the PicoCEO console
// (AgentConfig.face); this module normalizes it, draws it as SVG, and turns a
// reply into a mouth track so the face moves while it speaks. DOM-free, so it
// runs in Node tests.

export const FACE_STYLES = ['friendly', 'orb', 'robot', 'minimal', 'photo'];
export const FACE_STATES = ['idle', 'listening', 'thinking', 'speaking'];
export const DEFAULT_FACE = Object.freeze({ style: 'friendly', color: '#2dd4bf', image: '' });

const HEX = /^#[0-9a-f]{6}$/i;
const DATA_IMG = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/** Defensive defaults: a bad or missing face never breaks the device. */
export function normalizeFace(f) {
  const face = f && typeof f === 'object' ? f : {};
  let style = String(face.style || '').toLowerCase().trim();
  if (!FACE_STYLES.includes(style)) style = DEFAULT_FACE.style;
  const color = HEX.test(String(face.color || '').trim()) ? String(face.color).trim().toLowerCase() : DEFAULT_FACE.color;
  let image = String(face.image || '').trim();
  if (!(DATA_IMG.test(image) || /^https:\/\/\S+$/.test(image))) image = '';
  if (style === 'photo' && !image) style = DEFAULT_FACE.style;
  if (style !== 'photo') image = '';
  return { style, color, image };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** A lighter / darker shade of #rrggbb (amt -1..1). */
export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [n >> 16, (n >> 8) & 255, n & 255].map((c) => Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt)));
  return `#${ch.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}

let uid = 0;

/**
 * SVG markup for a face. Animated parts carry classes the stylesheet drives
 * from the container's data-state, and the mouth opens with the CSS variable
 * --mouth (0..1) that the speaking loop sets.
 */
export function faceMarkup(faceIn, name = '') {
  const f = normalizeFace(faceIn);
  const id = `fc${++uid}`;
  const c = f.color, light = shade(c, 0.45), dark = shade(c, -0.55);
  const label = `${esc(name || 'Agent')}'s face`;
  const halo = `
    <circle class="f-ripple" cx="100" cy="100" r="92" fill="none" stroke="${c}" stroke-width="3"/>
    <circle class="f-think" cx="100" cy="100" r="96" fill="none" stroke="${light}" stroke-width="4" stroke-linecap="round" stroke-dasharray="70 534"/>`;
  const defs = `<defs>
      <radialGradient id="${id}g" cx="40%" cy="35%" r="75%"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${c}"/></radialGradient>
      <radialGradient id="${id}o" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ffffff" stop-opacity=".95"/><stop offset=".35" stop-color="${light}"/><stop offset="1" stop-color="${c}" stop-opacity=".15"/></radialGradient>
      <clipPath id="${id}c"><circle cx="100" cy="100" r="78"/></clipPath>
    </defs>`;
  let body = '';
  switch (f.style) {
    case 'orb':
      body = `
        <circle class="f-glow" cx="100" cy="100" r="80" fill="url(#${id}o)"/>
        <circle class="f-core mouth" cx="100" cy="100" r="44" fill="url(#${id}g)"/>
        <circle class="f-ring" cx="100" cy="100" r="62" fill="none" stroke="${light}" stroke-width="2" opacity=".6"/>`;
      break;
    case 'robot':
      body = `
        <line x1="100" y1="34" x2="100" y2="16" stroke="${dark}" stroke-width="5" stroke-linecap="round"/>
        <circle class="f-bulb" cx="100" cy="13" r="8" fill="${light}"/>
        <rect x="34" y="34" width="132" height="128" rx="30" fill="url(#${id}g)" stroke="${dark}" stroke-width="4"/>
        <rect x="50" y="58" width="100" height="44" rx="14" fill="${dark}"/>
        <g class="eyes"><rect class="eye" x="64" y="68" width="22" height="24" rx="6" fill="${light}"/><rect class="eye" x="114" y="68" width="22" height="24" rx="6" fill="${light}"/></g>
        <g class="mouth"><rect x="66" y="122" width="68" height="20" rx="6" fill="${dark}"/>
          <rect x="76" y="127" width="6" height="10" rx="2" fill="${light}"/><rect x="88" y="127" width="6" height="10" rx="2" fill="${light}"/>
          <rect x="100" y="127" width="6" height="10" rx="2" fill="${light}"/><rect x="112" y="127" width="6" height="10" rx="2" fill="${light}"/></g>`;
      break;
    case 'minimal':
      body = `
        <circle cx="100" cy="100" r="78" fill="${dark}"/>
        <g class="eyes"><rect class="eye" x="62" y="70" width="20" height="40" rx="10" fill="${light}"/><rect class="eye" x="118" y="70" width="20" height="40" rx="10" fill="${light}"/></g>
        <rect class="mouth" x="82" y="130" width="36" height="12" rx="6" fill="${c}"/>`;
      break;
    case 'photo':
      body = `
        <circle cx="100" cy="100" r="82" fill="${c}"/>
        <image class="f-photo" href="${esc(f.image)}" x="22" y="22" width="156" height="156" preserveAspectRatio="xMidYMid slice" clip-path="url(#${id}c)"/>
        <circle class="mouth f-voice" cx="100" cy="100" r="80" fill="none" stroke="${light}" stroke-width="6"/>`;
      break;
    default: // friendly
      body = `
        <circle cx="100" cy="100" r="78" fill="url(#${id}g)"/>
        <g class="eyes"><ellipse class="eye" cx="72" cy="88" rx="10" ry="13" fill="${dark}"/><ellipse class="eye" cx="128" cy="88" rx="10" ry="13" fill="${dark}"/>
          <circle cx="75" cy="83" r="3.5" fill="#fff"/><circle cx="131" cy="83" r="3.5" fill="#fff"/></g>
        <ellipse cx="58" cy="114" rx="11" ry="6" fill="${light}" opacity=".7"/><ellipse cx="142" cy="114" rx="11" ry="6" fill="${light}" opacity=".7"/>
        <path class="smile" d="M80 122 Q100 142 120 122" fill="none" stroke="${dark}" stroke-width="6" stroke-linecap="round"/>
        <ellipse class="mouth" cx="100" cy="128" rx="20" ry="12" fill="${dark}"/>`;
  }
  return `<svg class="face-svg" data-style="${f.style}" viewBox="0 0 200 200" role="img" aria-label="${label}">${defs}${halo}${body}</svg>`;
}

/**
 * Mouth openness (0..1) per frame for a reply: open on vowels, half on
 * consonants, shut on spaces and punctuation. Used when the speech engine
 * does not report word boundaries (Chrome's network voices don't).
 */
export function mouthTrack(text, { charsPerFrame = 1 } = {}) {
  const out = [];
  const s = String(text || '');
  for (let i = 0; i < s.length; i += charsPerFrame) {
    const ch = s[i].toLowerCase();
    if (/[aeiouyàáâãäåæèéêëìíîïòóôõöùúûüăâêôơư]/.test(ch)) out.push(0.85 + ((i * 7) % 3) * 0.05);
    else if (/[a-zđ\d]/.test(ch)) out.push(0.35 + ((i * 5) % 4) * 0.05);
    else if (/[.,!?;:—-]/.test(ch)) out.push(0, 0);
    else out.push(0.05);
  }
  return out.length ? out : [0];
}

/** Which status line to show under the face. */
export function stateLabel(state, name = 'Agent') {
  return { listening: 'Listening…', thinking: 'Thinking…', speaking: `${name} is speaking`, idle: 'Tap the microphone to talk' }[state] || '';
}
