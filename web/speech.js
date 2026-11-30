// Web Speech wrappers: SpeechRecognition (voice in) and speechSynthesis (voice out).

const SR = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;

export const speechSupport = () => ({ stt: !!SR, tts: typeof globalThis.speechSynthesis !== 'undefined' });

/**
 * @param {object} o
 * @param {string} o.lang
 * @param {boolean} [o.continuous]  keep listening (secretary); restarts after Chrome's silence cut-off
 * @param {(text:string, isFinal:boolean) => void} o.onResult
 * @param {(state:'listening'|'idle'|'error', detail?:string) => void} [o.onState]
 */
export function createListener({ lang, continuous = false, onResult, onState }) {
  if (!SR) return null;
  let rec = null, wanted = false;
  function make() {
    const r = new SR();
    r.lang = lang || 'en-US';
    r.continuous = continuous;
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        const text = res[0]?.transcript?.trim();
        if (text) onResult(text, res.isFinal);
      }
    };
    r.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      wanted = false;
      onState?.('error', e.error === 'not-allowed' ? 'Microphone permission was denied.' : `Speech recognition error: ${e.error}`);
    };
    r.onend = () => {
      if (wanted && continuous) { try { r.start(); return; } catch { /* fall through */ } }
      wanted = false;
      onState?.('idle');
    };
    return r;
  }
  return {
    start() {
      if (wanted) return;
      wanted = true;
      rec = make();
      try { rec.start(); onState?.('listening'); } catch (e) { wanted = false; onState?.('error', String(e.message || e)); }
    },
    stop() { wanted = false; try { rec?.stop(); } catch { /* already stopped */ } },
    get active() { return wanted; },
  };
}

let voicesReady = null;
function voices() {
  const s = globalThis.speechSynthesis;
  if (!s) return Promise.resolve([]);
  const v = s.getVoices();
  if (v.length) return Promise.resolve(v);
  voicesReady ||= new Promise((res) => {
    s.addEventListener?.('voiceschanged', () => res(s.getVoices()), { once: true });
    setTimeout(() => res(s.getVoices()), 1200);
  });
  return voicesReady;
}

/**
 * Speaks text; resolves when done (or after a safety timeout).
 * onStart fires when audio begins; onBoundary(charIndex) on each word, for
 * voices that report boundaries (the face's mouth follows them).
 */
export async function speak(text, lang = 'en-US', { onStart, onBoundary } = {}) {
  const s = globalThis.speechSynthesis;
  if (!s || !text) return;
  s.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  const vs = await voices();
  const base = lang.split('-')[0];
  u.voice = vs.find((v) => v.lang === lang && /natural|google|online/i.test(v.name))
    || vs.find((v) => v.lang === lang) || vs.find((v) => v.lang?.startsWith(base)) || null;
  u.rate = 1.02;
  await new Promise((resolve) => {
    const done = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(done, 1500 + text.length * 90);
    u.onend = done; u.onerror = done;
    if (onStart) u.onstart = () => onStart();
    if (onBoundary) u.onboundary = (e) => onBoundary(e.charIndex || 0);
    s.speak(u);
  });
}

export const stopSpeaking = () => globalThis.speechSynthesis?.cancel();
