// Durable outbox for protocol Events.
//
// Events are written to storage first and sent later, so a visitor's lead or
// a diner's order survives a flaky network, a closed tab or a reboot. Every
// event carries a client uuid; the server dedups by Event.id, so retrying a
// batch whose response was lost is safe.
import { uuid } from './uuid.js';

export const MAX_BATCH = 20;            // PROTOCOL: ≤ 20 events per call
export const BASE_DELAY_MS = 1000;
export const MAX_DELAY_MS = 60_000;
const LOG_LIMIT = 60;

/** Exponential backoff with ±20% jitter. attempt starts at 1. */
export function backoffMs(attempt, rand = Math.random) {
  const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1));
  return Math.round(base * (0.8 + 0.4 * rand()));
}

/** Errors worth retrying: network, timeouts, rate limits, server/container down. */
export function isRetryable(err) {
  const s = err && typeof err.status === 'number' ? err.status : 0;
  if (!s) return true;                       // network error / no response
  return s === 408 || s === 429 || s >= 500 || s === 401; // 401: device may be re-paired
}

/**
 * @param {object} o
 * @param {{getItem(k:string):string|null, setItem(k:string,v:string):void}} o.storage
 * @param {(events: object[]) => Promise<any>} o.send   throws {status} on failure
 * @param {string} [o.key]
 * @param {() => number} [o.now]
 * @param {() => number} [o.rand]
 * @param {(state: object) => void} [o.onChange]
 */
export function createOutbox({ storage, send, key = 'pca.outbox', now = Date.now, rand = Math.random, onChange }) {
  const load = () => {
    try {
      const v = JSON.parse(storage.getItem(key) || 'null');
      if (v && Array.isArray(v.queue) && Array.isArray(v.log)) return v;
    } catch { /* corrupted → reset */ }
    return { queue: [], log: [], attempt: 0, nextAt: 0, lastError: '' };
  };
  let st = load();
  let flushing = null;
  const save = () => {
    try { storage.setItem(key, JSON.stringify(st)); } catch { /* quota: keep in memory */ }
    onChange?.(snapshot());
  };
  const snapshot = () => ({
    pending: st.queue.map((e) => ({ ...e })),
    log: st.log.map((x) => ({ ...x })),
    attempt: st.attempt,
    nextAt: st.nextAt,
    lastError: st.lastError,
  });
  const pushLog = (event, status, extra = {}) => {
    st.log = [{ event, status, t: now(), ...extra }, ...st.log.filter((x) => x.event.id !== event.id)].slice(0, LOG_LIMIT);
  };

  return {
    snapshot,
    /** Queues an event; assigns id/at if missing. Returns the stored event. */
    enqueue(event) {
      const e = { ...event, id: event.id || uuid(), at: event.at || new Date(now()).toISOString() };
      if (!st.queue.some((x) => x.id === e.id) && !st.log.some((x) => x.event.id === e.id && x.status === 'sent')) {
        st.queue.push(e);
        pushLog(e, 'queued');
        save();
      }
      return e;
    },
    /** True when a flush would try to send now. */
    due() { return st.queue.length > 0 && now() >= st.nextAt; },
    /** Makes the next flush ignore the backoff timer (e.g. "Retry now", back online). */
    resetBackoff() { st.nextAt = 0; save(); },
    /**
     * Sends due events in batches of ≤ 20. Concurrent calls share one run.
     * @returns {Promise<{sent:number, failed:number, error?:string}>}
     */
    flush({ force = false } = {}) {
      if (flushing) return flushing;
      // NB: clear `flushing` in .finally(), not inside the async body: with an
      // empty queue the body completes synchronously, and an inner finally
      // would run before this assignment, leaving a stale resolved promise
      // that blocks every later flush.
      flushing = (async () => {
        let sent = 0, failed = 0;
        {
          while (st.queue.length && (force || now() >= st.nextAt)) {
            const batch = st.queue.slice(0, MAX_BATCH);
            try {
              await send(batch);
            } catch (err) {
              if (isRetryable(err)) {
                st.attempt += 1;
                st.nextAt = now() + backoffMs(st.attempt, rand);
                st.lastError = String(err?.message || err);
                save();
                return { sent, failed, error: st.lastError };
              }
              // Permanent rejection (400/403/404/409/410): park the batch so it
              // does not block the queue, and show it in the outbox panel.
              const ids = new Set(batch.map((e) => e.id));
              st.queue = st.queue.filter((e) => !ids.has(e.id));
              batch.forEach((e) => pushLog(e, 'failed', { error: String(err?.message || err) }));
              failed += batch.length;
              save();
              continue;
            }
            const ids = new Set(batch.map((e) => e.id));
            st.queue = st.queue.filter((e) => !ids.has(e.id));
            batch.forEach((e) => pushLog(e, 'sent'));
            st.attempt = 0; st.nextAt = 0; st.lastError = '';
            sent += batch.length;
            save();
            force = false;
          }
          return { sent, failed };
        }
      })().finally(() => { flushing = null; });
      return flushing;
    },
    /** Drops everything (used on unpair). */
    clear() { st = { queue: [], log: [], attempt: 0, nextAt: 0, lastError: '' }; save(); },
  };
}
