import { useSyncExternalStore } from "react";

// Which paid AI calls are running, by deck and kind ("optimize", "strategy", "ratings",
// "suggest"). It lives outside the deck page, which unmounts whenever it is left, so the
// same call can't be bought again on the way back.
// shortcut: one browser tab's memory, so a reload or a second tab can still buy a call
// twice; upgrade to a server-side lock if that ever happens.
const running = new Map(); // key → the call running now
const latest = new Map(); // key → the last call started
const listeners = new Set();

const keyOf = (deckId, kind) => `${kind}:${deckId}`;
const changed = () => listeners.forEach((fn) => fn());
/** Calls `fn` whenever a call starts or ends. Returns an unsubscribe. */
export function subscribePaidCalls(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// The server stops a call at 5 minutes (backend/vercel.json), so past this none is running.
export const PAID_CALL_LIMIT_MS = 330_000;

export const isPaidCallRunning = (deckId, kind) => running.has(keyOf(deckId, kind));

/** Whether this deck's call of this kind is running, kept up to date. */
export function usePaidCall(deckId, kind) {
  return useSyncExternalStore(subscribePaidCalls, () => isPaidCallRunning(deckId, kind));
}

/** Starts a paid call, or returns null (and sends nothing) while the same one is running.
 * `keep(answer)` is where the answer goes: it runs even if the page that asked has gone,
 * or the limit has passed, but not once a newer call has started. The promise is for the
 * page that asked, and fails at the limit. */
export function runPaidCall(deckId, kind, send, keep) {
  const key = keyOf(deckId, kind);
  if (running.has(key)) return null;
  const mine = {};
  running.set(key, mine);
  latest.set(key, mine);
  changed();
  const end = () => {
    if (running.get(key) !== mine) return;
    running.delete(key);
    changed();
  };
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("The AI took too long to answer.")), PAID_CALL_LIMIT_MS);
  });
  const answer = Promise.resolve().then(send).then((r) => {
    if (latest.get(key) === mine) keep(r);
    return r;
  });
  return Promise.race([answer, limit]).finally(() => {
    clearTimeout(timer);
    end();
  });
}
