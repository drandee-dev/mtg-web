import { useEffect, useState } from "react";
import { api, assembleDecklist } from "./api";
import { keepAnswer, takeBack } from "./insightsCache";
import { runPaidCall, usePaidCall } from "./paidCalls";
import { buildChanges, countChanges, dropDecidedFor, SOURCE_OF_MODE } from "./changeset";
import { loadLog, appendLog, removeLogEntry, clearLog, describeEntry, makeEntry, findSkip, ownSkip } from "./optimizeLog";

// The AI changes on a deck (UX refactor R3; this was a block of DeckView): the
// one AI pass that proposes cuts, adds and swaps toward the deck's goals, the
// session log of what was applied or skipped, and the single Suggested changes
// list that every source feeds (EDHREC suggestions, the AI pass, budget swaps).
//
// It is wired to its page through its arguments and nothing else:
//   - the deck: `deckId`, `decklist`, `commander`, `format`,
//     `currentSig` (the card-presence signature), `apiGoals`;
//   - the page: `notify`, `forThisDeck` (ties a toast's Undo to the deck
//     open now), `visit` (a ref to this visit to the deck: only it may end its
//     loading states), `openSection`, `busy` and `setBusy` (the one busy
//     flag is shared with the Combos panel's load), `recCat` (the EDHREC
//     category shown);
//   - `cache`: what useInsightCache returned for this deck;
//   - `edits`: the page's own `findDeckLine`, `removeCard`, `appendLine`.
// The hook reloads the session log when `deckId` changes; it is called after
// useInsightCache so that happens after the cache (the AI pass included) reloads.
export function useAiChanges({
  deckId, decklist, commander, format, currentSig, apiGoals,
  notify, forThisDeck, visit, openSection, busy, setBusy, recCat, cache, edits,
}) {
  const {
    recs, setRecs, combos, budgetSwaps, setBudgetSwaps, upgradeMode, setUpgradeMode,
    panelSigs, markFresh, skipped, pinned, setPinned, declinedUpgrades,
    insightDecided, setInsightDecided, skip, declineUpgrade, strategy, optimize, setOptimize,
    hydratedFor,
  } = cache;
  const { findDeckLine, removeCard, appendLine } = edits;

  const optimizing = usePaidCall(deckId, "optimize");
  const [optLog, setOptLog] = useState(() => loadLog(deckId));
  // Fill gaps (audit J3): free and quick to fetch again, so kept per visit.
  const [fills, setFills] = useState(null);

  // Switching decks: reload that deck's session log and drop the other deck's gaps.
  useEffect(() => {
    setOptLog(loadLog(deckId)); // eslint-disable-line react-hooks/set-state-in-effect
    setFills(null);
  }, [deckId]);

  // Stay in sync with log writes from other surfaces (chat card-chip adds).
  useEffect(() => {
    const onLog = () => setOptLog(loadLog(deckId));
    window.addEventListener("mtgweb:optlog", onLog);
    return () => window.removeEventListener("mtgweb:optlog", onLog);
  }, [deckId]);

  // The AI pass — one call returns a goal-aware changeset; each change is
  // applied/skipped individually and applied ones land in the session log so
  // they can be undone (inverse edit) later. `again` is Look again: a good answer
  // forgets this list's marks from before it was pressed.
  async function runOptimize(focus, { again = false } = {}) {
    if (!decklist.trim()) return notify?.("Add some cards first.");
    const sig = currentSig; // capture: the deck may be edited mid-flight
    const before = insightDecided;
    const redecide = again ? (d) => dropDecidedFor(d, "power", before) : undefined;
    const call = runPaidCall(deckId, "optimize", async () => {
      const full = assembleDecklist(decklist, commander);
      // Session memory: applied/undone/skipped changes ride along so the AI
      // doesn't re-propose something the user already decided on.
      const recentChanges = loadLog(deckId)
        .slice(-20)
        .map((e) => `${e.action}: ${describeEntry(e)}`);
      // How to play's archetype (job 3.2), stale or not: a few swaps rarely change it.
      const r = await api.optimize(full, format, apiGoals,
        typeof focus === "string" ? focus : null, recentChanges, strategy?.archetype);
      r.changes = (r.changes || []).map((c, i) => ({ ...c, id: `${i}:${c.cut || ""}>${c.add || ""}` }));
      return r;
    }, (r) => { if (!r.error) keepAnswer(deckId, "optimize", r, sig, redecide); });
    if (!call) return; // already running: a second would be paid for too
    try {
      const r = await call;
      if (!r.error || hydratedFor.current !== deckId) return;
      // A failed run leaves the last good review. Only this call could have replaced
      // it, so the one from when it started is still the last.
      if (optimize && !optimize.error) {
        setOptimize({ ...optimize, failed: r.message || "The AI pass failed. Try again." });
      } else {
        setOptimize(r);
        markFresh("optimize", sig);
      }
    } catch (e) {
      if (hydratedFor.current === deckId) notify?.(`Optimize failed: ${e.message}`);
    }
  }

  // A proposal is generated against a snapshot of the deck, so by the time it
  // is applied either half may already be moot: the cut card can be gone, the
  // add card already present. Work out what will really change FIRST, do only
  // that, and log only that — an entry claiming an edit that never happened
  // gives Undo a live button that corrupts the deck. `added` is what the caller
  // adds to the skipped list and the log with it (see makeEntry).
  function applyOptChange(ch, added) {
    // The cut card's real line (quantity + any pinned printing), captured
    // before it goes so Undo can put back exactly what was there. Null also
    // means "not in the deck", which is the stale-proposal case.
    const cutLine = ch.cut ? findDeckLine(ch.cut) : null;
    const willCut = Boolean(ch.cut && cutLine);
    // Never append a card the deck already holds — a second "1 Name" line
    // parses as a second copy.
    const willAdd = Boolean(ch.add && !findDeckLine(ch.add));

    if (!willCut && !willAdd) {
      let msg = "Nothing to change — the deck already matches this.";
      if (ch.add && !ch.cut) msg = `${ch.add} is already in the deck.`;
      else if (ch.cut && !ch.add) msg = `${ch.cut} is no longer in the deck.`;
      notify?.(msg);
      return;
    }

    if (willCut) removeCard(ch.cut, { silent: true });
    if (willAdd) appendLine(`1 ${ch.add}`);
    // Half a swap is a cut or an add, and the log (which also feeds the AI's
    // session memory) should say so rather than claim a swap.
    const action = willCut && willAdd ? ch.action : willCut ? "cut" : "add";
    const entry = makeEntry({
      action,
      cut: willCut ? ch.cut : null,
      add: willAdd ? ch.add : null,
      cutLine: willCut ? cutLine : null,
      changeId: ch.id,
      pinned: ch.isPinned,
      ...added,
    });
    setOptLog(appendLog(deckId, entry));
    // One-click Undo on the toast, same as every other deck edit here. The
    // session log keeps the entry too, but that lives behind a collapsed
    // accordion — an applied change shouldn't need two clicks to take back.
    notify?.(describeEntry(entry), { label: "Undo", onClick: forThisDeck(() => undoOptChange(entry)) });
  }

  // A skip goes in the session log too, which feeds the AI's session memory.
  // Both picks of a two-pick change are skipped, or the next pass offers the
  // cheaper card as a fresh suggestion for the same slot. A repeat takes the old
  // entry's place, so an apply that logged the old one can no longer remove it.
  function logOptSkip(ch) {
    const cut = ch.cut || null;
    for (const add of [ch.add || null, ...(ch.cheaper?.name ? [ch.cheaper.name] : [])]) {
      const dup = findSkip(deckId, cut, add);
      if (dup) removeLogEntry(deckId, dup.id);
      setOptLog(appendLog(deckId, makeEntry({ action: "skip", cut, add })));
    }
  }

  // Also run by an Undo toast that has outlived this page, so what it changes goes
  // through storage (takeBack, the log), never only this page's state.
  function undoOptChange(shown) {
    // The stored copy: a skip he has made himself since is no longer this entry's.
    const entry = loadLog(deckId).find((e) => e.id === shown.id) || shown;
    if (entry.add) removeCard(entry.add, { silent: true });
    // Restore the line the card actually had, the way removeCard's own undo
    // does. `1 ${cut}` is the fallback for entries logged before cutLine
    // existed and for chat-sourced entries, which never had a line to capture.
    if (entry.cut) appendLine(entry.cutLine || `1 ${entry.cut}`);
    // Its row comes back to the list it was applied from.
    takeBack(deckId, entry);
    if (entry.logSkip) removeLogEntry(deckId, entry.logSkip);
    setOptLog(removeLogEntry(deckId, entry.id));
    notify?.(`Undid: ${describeEntry(entry)}`);
  }

  function clearOptLog() {
    setOptLog(clearLog(deckId));
  }

  // Insight tabs whose cached results predate the current card list — shown
  // with a "deck changed" badge and refreshed only by explicit user action.
  const stalePanels = new Set();
  {
    const check = (k, tab, data) => {
      if (data != null && panelSigs[k] && panelSigs[k] !== currentSig) stalePanels.add(tab);
    };
    // The Changes tab is stale if the list on screen is: Look again refreshes only that list.
    if (upgradeMode === "recs") check("recs", "Changes", recs);
    if (upgradeMode === "fills") check("fills", "Changes", fills);
    if (upgradeMode === "power") check("optimize", "Changes", optimize);
    check("combos", "Combos", combos);
    if (upgradeMode === "budget") check("budgetSwaps", "Changes", budgetSwaps);
  }

  // The three sources behind the Changes tab.
  //
  // Opening the tab loads only `recommend`, which is free EDHREC data. Budget
  // swaps are free too (no model call) and load when their list is the one
  // showing (`mode` "budget"). The AI review is a metered call, so it waits for
  // its own labelled button (`deep`) rather than being spent on anyone who
  // happens to open a list. Refresh (`force`, Look again) re-runs only the list
  // on screen, and the AI review only if it is already loaded.
  //
  // `mode` is an explicit override for callers that switch the list in the
  // same handler (the switch itself, the over-budget chip). A setState in this
  // render does NOT update `upgradeMode` in this closure, so reading the state
  // here would fetch for the list the user was on before the click.
  async function loadChanges({ force = false, mode, deep = false } = {}) {
    if (!decklist.trim()) return notify?.("Add some cards first.");
    openSection("improve");
    // A load already out owns the busy flag. Reopening Improve used to clear
    // it, and with it the loader, and offer the paid pass a second time.
    if (busy === "Changes" && !force) return;
    const wantMode = mode ?? upgradeMode;
    // Refresh means "give me a fresh list", so that list's past apply/skip
    // decisions stop hiding proposals; the other lists keep theirs. The free lists
    // forget theirs now. The AI review's wait for its new answer (runOptimize): its
    // marks are all that hide its rows, and a failed run keeps the old review.
    if (force && wantMode !== "power") setInsightDecided((d) => dropDecidedFor(d, wantMode));
    const again = (m) => force && wantMode === m;
    const sig = currentSig; // capture: the deck may be edited mid-flight
    const full = assembleDecklist(decklist, commander);
    // Cached optimize/budgetSwaps can be non-null but stale: deckId-keyed
    // state persists across the deck being emptied and refilled with an
    // unrelated list (the Job 3 guide reopens exactly there), so "already
    // have it" must mean "have it for THIS decklist", not merely "not null".
    // `force` already re-buys deliberately; a stale cache under `deep` needs
    // the same treatment or it silently serves suggestions for cards that
    // are no longer in the deck.
    const stale = (k) => panelSigs[k] != null && panelSigs[k] !== sig;
    const asked = visit.current;
    const switched = () => hydratedFor.current !== deckId;
    const jobs = [];
    if (again("recs") || !recs) {
      jobs.push(api.recommend(full, format).then((r) => {
        if (switched()) return;
        setRecs(r);
        markFresh("recs", sig);
        if (r.note) notify?.(r.note);
      }));
    }
    // Metered: bought only when asked for (`deep`), re-bought only when the
    // user refreshes something they already have, or when what's cached no
    // longer matches the deck on screen. This is the same optimize result the
    // AI pass (runOptimize) produces — sourcing the Changes
    // tab's cuts/swaps from it instead of separate ai/cuts + ai/upgrades
    // calls is the whole point of this pass.
    // Never while a pass is already out (a short role's button starts one
    // without the busy flag): a second press would buy a second call.
    if (!optimizing && ((deep && (!optimize || stale("optimize"))) || (again("power") && optimize))) {
      jobs.push(runOptimize(null, { again: again("power") }));
    }
    // Free, like budget swaps: fetched the first time its list is opened.
    if ((wantMode === "fills" && (!fills || stale("fills"))) || (again("fills") && fills)) {
      jobs.push(api.fills(full, format, apiGoals?.bracket_target).then((r) => {
        if (switched()) return;
        setFills(r);
        markFresh("fills", sig);
      }));
    }
    if ((wantMode === "budget" && (!budgetSwaps || stale("budgetSwaps"))) || (again("budget") && budgetSwaps)) {
      jobs.push(api.budgetSwaps(full, format).then((r) => {
        if (switched()) return;
        setBudgetSwaps(r);
        markFresh("budgetSwaps", sig);
      }));
    }
    // Nothing to fetch: leave busy alone, it may belong to another tool's load.
    if (!jobs.length) return;
    setBusy("Changes");
    const settled = await Promise.allSettled(jobs);
    if (visit.current !== asked) return;
    setBusy("");
    const failed = settled.filter((s) => s.status === "rejected");
    if (failed.length) notify?.(`${failed.length} of ${jobs.length} change sources failed.`);
  }

  // Switching the list (audit job 6.3). Routed through loadChanges so the
  // "reuse what's cached" rule lives in one place: it fetches budget swaps the
  // first time their list is opened, and never the AI review, which only its
  // own button buys.
  function changeUpgradeMode(mode) {
    setUpgradeMode(mode);
    loadChanges({ mode });
  }

  // Apply/skip for a Changes proposal. Apply routes through the Optimize
  // queue's own handler so every accepted change lands in the same per-deck
  // session log with undo; skip lands in whichever persisted set that source
  // owns, so a skipped suggestion and a kept cut behave as they always did.
  function applyInsightChange(ch) {
    if (insightDecided[ch.id]) return; // already acted on — never apply twice
    setInsightDecided((d) => ({ ...d, [ch.id]: "applied" }));
    // A card swapped out goes on the skipped list (below), and taking the cheaper card
    // logs a skip of the strongest. Undo removes either only if this apply added it.
    const swappedOut = (ch.source === "upgrade" || ch.source === "optimize") && ch.cut && ch.add ? ch.cut : null;
    const newSkip = swappedOut && !skipped.has(swappedOut) ? swappedOut : null;
    const passedOver = ch.source === "optimize" && ch.strongest && !findSkip(deckId, ch.cut || null, ch.strongest)
      ? makeEntry({ action: "skip", cut: ch.cut, add: ch.strongest }) : null;
    applyOptChange(ch, { skipped: newSkip, skippedPin: pinned.has(newSkip), logSkip: passedOver?.id });
    if (ch.source === "rec" && ch.add) {
      setPinned((prev) => { if (!prev.has(ch.add)) return prev; const n = new Set(prev); n.delete(ch.add); return n; });
    }
    // A card you just swapped OUT must not come straight back as a suggested
    // add — that's what `skipped` means, and it's what the old swapCard did.
    // Deliberately not `declinedUpgrades`: you accepted this upgrade, you
    // didn't decline it. Covers budget swaps and optimize-sourced swaps
    // alike — both cut a card out in the same "swap" shape.
    if (swappedOut) skip(swappedOut);
    // Taking the cheaper card declines the strongest one, or the next pass offers
    // it again for the same slot (Holiday, 2026-11-06).
    if (passedOver) setOptLog(appendLog(deckId, passedOver));
  }

  // Each source owns its own persisted verdict list, so one source's "Show
  // again" never revives another's declines.
  function skipInsightChange(ch) {
    if (insightDecided[ch.id]) return; // already applied — can't also skip it
    if (ch.source === "rec") { skip(ch.add); ownSkip(deckId, ch.add); return; }
    // Budget swaps: algorithmic, own verdict set with its own "Show again"
    // control — no `insightDecided` write, same as recs above.
    if (ch.source === "upgrade") { declineUpgrade(ch.cut); return; }
    // Optimize-sourced proposals have no source-owned verdict set, so
    // insightDecided is the only thing that remembers a skip here; the log
    // gets the skip as well, for the AI's session memory.
    setInsightDecided((d) => ({ ...d, [ch.id]: "skipped" }));
    if (ch.source === "optimize") logOptSkip(ch);
  }

  // The Suggested changes list, from every source. Built here so the Improve
  // tab can carry its count. Nothing is counted until a source has loaded.
  const allChanges = buildChanges({
    recs, recCat, optimize, budgetSwaps, fills,
    skipped, declinedUpgrades, pinned, decided: insightDecided,
    inDeck: findDeckLine, // the same check Apply makes before it adds a card
  });
  const changeCount = recs || optimize || budgetSwaps || fills ? countChanges(allChanges) : 0;
  // The pane shows one source at a time; the switch carries each one's count.
  const countOf = (mode) => allChanges.filter((ch) => ch.source === SOURCE_OF_MODE[mode]).length;
  const sourceCounts = {
    recs: recs ? countOf("recs") : null,
    fills: fills ? countOf("fills") : null,
    budget: budgetSwaps ? countOf("budget") : null,
    power: optimize ? countOf("power") : null,
  };
  const changes = allChanges.filter((ch) => ch.source === SOURCE_OF_MODE[upgradeMode]);

  return {
    optimize, optimizing, fills, optLog, runOptimize, undoOptChange, clearOptLog,
    stalePanels, loadChanges, changeUpgradeMode, applyInsightChange, skipInsightChange,
    changes, changeCount, sourceCounts,
  };
}
