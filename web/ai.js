// AI layer: one call = one single-turn, schema-constrained generation that
// returns { json, source: "on_device" | "in_cloud", ms }.
//
// Firebase AI Logic hybrid inference picks the engine per call:
//   prefer_on_device → InferenceMode.PREFER_ON_DEVICE (Gemini Nano in Chrome
//                      when available, else Gemini in the cloud)
//   on_device_only   → InferenceMode.ONLY_ON_DEVICE (conversation text never
//                      leaves the device; calls fail if no local model)
// The Firebase SDK is injected so this module carries no version pin and can
// be tested in Node; ?ai=mock swaps in the rule-based model.
import { extractJson } from './lib/parse.js';
import { createMockModel } from './lib/mock-ai.js';

export const CLOUD_MODEL = 'gemini-3.5-flash-lite';
const PROMPT_API_LANGS = ['en', 'es', 'ja'];   // Chrome Prompt API languages

const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

/** 'on_device' | 'downloadable' | 'downloading' | 'unavailable' — from Chrome's Prompt API. */
export async function deviceCapability() {
  try {
    const LM = globalThis.LanguageModel;
    if (!LM || typeof LM.availability !== 'function') return 'unavailable';
    const a = await LM.availability();
    if (a === 'available') return 'on_device';
    if (a === 'downloadable' || a === 'downloading') return a;
  } catch { /* not supported */ }
  return 'unavailable';
}

/**
 * @param {object} o
 * @param {object} o.sdk   { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode }
 * @param {object} o.app   initialized FirebaseApp (App Check initialized on it)
 * @param {'on_device_only'|'prefer_on_device'} [o.privacy]
 * @param {string} [o.language]  BCP-47 of the conversation
 */
export function createHybridModel({ sdk, app, privacy = 'prefer_on_device', language = 'en-US', cloudModel = CLOUD_MODEL }) {
  const ai = sdk.getAI(app, { backend: new sdk.GoogleAIBackend(), useLimitedUseAppCheckTokens: true });
  const mode = privacy === 'on_device_only' ? sdk.InferenceMode.ONLY_ON_DEVICE : sdk.InferenceMode.PREFER_ON_DEVICE;
  const lang = String(language || 'en').slice(0, 2).toLowerCase();
  const langOpts = PROMPT_API_LANGS.includes(lang)
    ? { expectedInputs: [{ type: 'text', languages: [lang] }], expectedOutputs: [{ type: 'text', languages: [lang] }] }
    : {};
  const models = new Map();

  function modelFor(schema, temperature) {
    const key = JSON.stringify(schema) + temperature;
    if (!models.has(key)) {
      models.set(key, sdk.getGenerativeModel(ai, {
        mode,
        inCloudParams: {
          model: cloudModel,
          generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, temperature },
        },
        onDeviceParams: {
          createOptions: { temperature: Math.max(0.1, temperature), topK: 3, ...langOpts },
          promptOptions: { responseConstraint: schema },
        },
      }));
    }
    return models.get(key);
  }

  return {
    kind: 'firebase',
    mode: privacy === 'on_device_only' ? 'only_on_device' : 'prefer_on_device',
    async generate({ prompt, schema, temperature = 0.2 }) {
      const res = await modelFor(schema, temperature).generateContent(prompt);
      return { text: res.response.text(), source: res.response.inferenceSource || 'in_cloud' };
    },
    /** Starts the Gemini Nano download; must run from a user gesture. */
    async prepare(schema, onProgress) {
      const m = modelFor(schema, 0.2);
      if (typeof m.initializeDeviceModel === 'function') return m.initializeDeviceModel(onProgress);
      // Older SDKs: ask Chrome directly (also triggers the download).
      if (globalThis.LanguageModel?.create) {
        const s = await globalThis.LanguageModel.create({
          monitor(mon) { mon.addEventListener('downloadprogress', (e) => onProgress?.(e)); },
        });
        s.destroy?.();
      }
    },
  };
}

/**
 * Wraps a model provider with timing, JSON extraction and normalization.
 * @param {{generate: Function, prepare?: Function, kind: string, mode?: string}} provider
 */
export function createAI(provider) {
  let last = null;
  return {
    provider,
    get kind() { return provider.kind; },
    get last() { return last; },
    /**
     * @param {{task:string, prompt:string, schema:object, input?:object, normalize?:(raw:any)=>any}} req
     * @returns {Promise<{json:any, raw:string, source:'on_device'|'in_cloud', ms:number}>}
     */
    async run(req) {
      const t0 = now();
      const { text, source } = await provider.generate(req);
      const ms = Math.round(now() - t0);
      const parsed = extractJson(text);
      const json = req.normalize ? req.normalize(parsed ?? text) : parsed;
      last = { source: source === 'on_device' ? 'on_device' : 'in_cloud', ms, at: Date.now() };
      return { json, raw: text, ...last };
    },
    prepare: (schema, onProgress) => provider.prepare?.(schema, onProgress),
  };
}

export function createMockAI(opts) { return createAI(createMockModel(opts)); }

/** Short label for a result badge: "On device · 412 ms". */
export function sourceLabel(source, ms, mock = false) {
  const where = source === 'on_device' ? 'On device' : 'Cloud';
  return `${mock ? 'Mock · ' : ''}${where}${typeof ms === 'number' ? ` · ${ms} ms` : ''}`;
}
