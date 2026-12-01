// Session log for the AI changes (Improve). Every applied change is recorded per
// deck in localStorage so it survives reloads; each entry carries enough to
// invert the edit (Undo re-adds the cut / removes the add). Capped so the
// key can't grow unbounded. Keyed like goals: `mtgweb:optlog:{deckId||"current"}`.

const MAX_ENTRIES = 60;

const key = (deckId) => `mtgweb:optlog:${deckId || "current"}`;

export function loadLog(deckId) {
  try {
    const raw = localStorage.getItem(key(deckId));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function save(deckId, log) {
  try {
    if (log.length) localStorage.setItem(key(deckId), JSON.stringify(log.slice(-MAX_ENTRIES)));
    else localStorage.removeItem(key(deckId));
  } catch {
    /* storage full or blocked — the log is best-effort */
  }
  // Same-tab broadcast: the chat's pinned log and the sidebar queue both
  // subscribe, so a change applied in one surface shows up in the other.
  window.dispatchEvent(new CustomEvent("mtgweb:optlog"));
}

// Skip entries (action: "skip") are AI session memory — proposals the user
// declined, sent back to /api/deck/optimize and chat so they aren't
// re-proposed. They aren't deck edits, so session-log UIs filter them out.
export const isVisibleEntry = (e) => e.action !== "skip";

// Shared entry factory so queue and chat write identical shapes.
//
// `cutLine` is the decklist line the cut card actually occupied — "4 Lightning
// Bolt" or "1 Sol Ring (C21) 263" — captured before the removal. Undo replays
// that verbatim; rebuilding a bare "1 Name" silently drops extra copies and any
// pinned printing. Entries written before this existed (and chat entries, which
// have no line to capture) simply omit it and fall back.
//
// `changeId` is the Suggested changes row it came from and `pinned` whether Apply took
// a pin off it, so Undo can put the row back. The rest is what Apply added on its own,
// and only that is Undo's to remove: `skipped`, the cut card it put on the skipped list
// (`skippedPin` if that took a pin off), and `logSkip`, the id of the skip entry it
// logged for a stronger card passed over. Chat and older entries have none of these.
export function makeEntry({
  action, cut = null, add = null, cutLine = null, source, changeId, pinned, skipped, skippedPin, logSkip,
}) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    ts: Date.now(), action, cut, add,
    ...(cutLine ? { cutLine } : {}),
    ...(source ? { source } : {}),
    ...(changeId ? { changeId } : {}),
    ...(pinned ? { pinned } : {}),
    ...(skipped ? { skipped } : {}),
    ...(skippedPin ? { skippedPin } : {}),
    ...(logSkip ? { logSkip } : {}),
  };
}

/** The logged skip of this pick, if any. */
export const findSkip = (deckId, cut, add) =>
  loadLog(deckId).find((e) => e.action === "skip" && e.cut === cut && e.add === add);

/** He has skipped `name` himself: no earlier apply's Undo may take it off the list again. */
export function ownSkip(deckId, name) {
  save(deckId, loadLog(deckId).map((e) =>
    (e.skipped === name ? { ...e, skipped: undefined, skippedPin: undefined } : e)));
}

export function appendLog(deckId, entry) {
  const log = [...loadLog(deckId), entry].slice(-MAX_ENTRIES);
  save(deckId, log);
  return log;
}

export function removeLogEntry(deckId, id) {
  const log = loadLog(deckId).filter((e) => e.id !== id);
  save(deckId, log);
  return log;
}

export function clearLog(deckId) {
  save(deckId, []);
  return [];
}

// One-line human description of an entry, shared by the log UI and toasts.
export function describeEntry(e) {
  if (e.cut && e.add) return `${e.cut} → ${e.add}`;
  if (e.cut) return `Cut ${e.cut}`;
  return `Added ${e.add}`;
}
