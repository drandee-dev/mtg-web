// Per-deck persistence for the right-sidebar insight results (analysis,
// suggestions, combos, budget swaps, strategy) plus which tool was open.
// DeckView unmounts on every tab switch, so without this each paid AI panel
// would be lost and re-bought on return. Keyed like goals/optlog:
// `mtgweb:insights:{deckId||"current"}`.
//
// Each panel is stored with the deck *signature* it was generated against.
// The signature hashes card presence only — adding/removing a card (or
// changing commander/format) changes it; quantity tweaks and art/printing
// pins do not. A cached panel whose sig no longer matches is shown as
// "deck changed" (stale) and refreshes only on explicit user action.

import { parseDeckText, commanderNamesClean } from "./deckParser.js";
import { undoDecided } from "./changeset.js";

const key = (deckId) => `mtgweb:insights:${deckId || "current"}`;

// Panel state keys DeckView persists (result/comp are free recomputes but
// hydrating them makes the sidebar render instantly; the rest are lazy or AI).
export const PANEL_KEYS = ["result", "comp", "recs", "combos", "budgetSwaps", "strategy", "ratings", "optimize"];

// A deck's results whose last save failed (storage full or blocked): a paid answer is
// still there until the page is reloaded.
const unsaved = new Map();

/** Card-presence signature: sorted unique card names + commanders + format.
 * Quantities and printing suffixes deliberately excluded. */
export function deckSignature(decklist, commander, format) {
  const names = parseDeckText(decklist).cards.map((c) => c.name.toLowerCase());
  const cmdr = commanderNamesClean(commander).map((n) => n.toLowerCase());
  return `${format}|${cmdr.sort().join(",")}|${[...new Set(names)].sort().join(",")}`;
}

/** → { panels: {key: {data, sig}}, activePanel, upgradeMode, pinned: [names],
 *      dismissed: [names], dismissedCuts: [names], declinedUpgrades: [names] }
 *  or null. The three verdict lists are deliberately separate: declining an
 *  upgrade, skipping a suggestion and keeping a card off the cut list are
 *  different decisions, and each has its own "show again" control. */
export function loadInsights(deckId) {
  if (unsaved.has(key(deckId))) return unsaved.get(key(deckId));
  try {
    const raw = localStorage.getItem(key(deckId));
    const obj = raw ? JSON.parse(raw) : null;
    return obj && typeof obj === "object" && obj.panels ? obj : null;
  } catch {
    return null;
  }
}

export function saveInsights(deckId, { panels, activePanel, upgradeMode, pinned, dismissed, dismissedCuts, declinedUpgrades, insightDecided }) {
  const kept = {};
  for (const k of PANEL_KEYS) {
    if (panels[k]?.data != null) kept[k] = panels[k];
  }
  const decidedCount = Object.keys(insightDecided || {}).length;
  const hasPrefs = pinned?.length || dismissed?.length || dismissedCuts?.length
    || declinedUpgrades?.length || decidedCount;
  const bundle = {
    v: 1, panels: kept, activePanel: activePanel || null, upgradeMode,
    // User verdicts on individual suggestions — deliberately NOT tied to the
    // deck signature: pins and dismissals survive deck edits and refreshes.
    pinned: pinned || [], dismissed: dismissed || [], dismissedCuts: dismissedCuts || [],
    declinedUpgrades: declinedUpgrades || [],
    // Changes proposals already applied or skipped, by change id. Keeps an
    // applied proposal off screen so it can't be applied a second time.
    insightDecided: insightDecided || {},
    savedAt: Date.now(),
  };
  try {
    if (Object.keys(kept).length === 0 && !activePanel && !hasPrefs) localStorage.removeItem(key(deckId));
    else localStorage.setItem(key(deckId), JSON.stringify(bundle));
    unsaved.delete(key(deckId));
  } catch {
    unsaved.set(key(deckId), bundle);
  }
}

// Open deck pages, by deck: what each does with a change made to its deck's saved results.
const pages = new Map();

/** Gives `answer(panel, data, sig, redecide)` each answer that arrives for this deck, as
 * `keepAnswer` got it, and `undone(change)` each `takeBack`. Returns a stop function. */
export function onAnswer(deckId, answer, undone) {
  const page = { answer, undone };
  pages.set(deckId, page);
  return () => { if (pages.get(deckId) === page) pages.delete(deckId); };
}

/** Keeps a paid answer for the deck it was made for, whichever page is open, with the
 * signature of the cards it was made from. It is saved first, then given to the deck's
 * page if that is open: a page that is just opening or closing may not use what it is given.
 * `redecide` changes the applied and skipped marks in the same step, so they can't be
 * changed for an answer that never came. */
export function keepAnswer(deckId, panel, data, sig, redecide = (decided) => decided) {
  const c = loadInsights(deckId);
  saveInsights(deckId, {
    ...c,
    panels: { ...c?.panels, [panel]: { data, sig } },
    insightDecided: redecide(c?.insightDecided || {}),
  });
  pages.get(deckId)?.answer(panel, data, sig, redecide);
}

/** The verdicts' half of Undo, for a session log entry: its row's applied mark goes, and
 * so does what applying it did to the skipped and pinned lists. Saved first, then given to
 * the deck's open page, because the page that applied it may be gone. */
export function takeBack(deckId, { changeId, add, pinned, skipped, skippedPin }) {
  const c = loadInsights(deckId);
  const dismissed = (c?.dismissed || []).filter((name) => name !== skipped);
  // A card he has skipped since gets no pin back.
  const pins = [pinned && !dismissed.includes(add) && add, skippedPin && skipped].filter(Boolean);
  saveInsights(deckId, {
    ...c,
    panels: c?.panels || {},
    dismissed,
    pinned: [...new Set([...(c?.pinned || []), ...pins])],
    insightDecided: undoDecided(c?.insightDecided || {}, changeId),
  });
  pages.get(deckId)?.undone({ changeId, unskip: skipped, pins });
}

export function clearInsights(deckId) {
  try { localStorage.removeItem(key(deckId)); } catch { /* best-effort */ }
}
