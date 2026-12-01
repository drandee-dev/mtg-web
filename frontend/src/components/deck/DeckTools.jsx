import LoadingIndicator from "../LoadingIndicator";
import InsightsPanel from "./InsightsPanel";
import SessionLog from "./SessionLog";

// The tools in two of the deck's sections (UX overhaul job 3.1; this was the
// right sidebar, and on phones two tabs of the old Planeswalker panel). Improve: the
// Suggested changes list (EDHREC suggestions, the AI pass, budget swaps, all
// one list of cards with Apply and Skip), then the session log. Stats: the
// Insights toolbox (Analytics / Combos / Odds). Goals and Health sit
// beside the list in Improve, rendered by DeckView.
export default function DeckTools({
  result, isAnalyzing, analysisDue,
  activePanel, onPanelClick, onRefreshPanel, busy, stalePanels,
  recs, recCat, setRecCat, skipped, onClearSkipped, onAddCard,
  pinned, onTogglePin, changes,
  combos, comp, budgetSwaps, fills,
  dismissedCuts, onClearDismissedCuts,
  declinedUpgrades, onClearDeclinedUpgrades, onLoadDeepChanges,
  upgradeMode, setUpgradeMode, sourceCounts,
  onApplyInsightChange, onSkipInsightChange,
  commander,
  serverWarmed,
  optimize, optimizing,
  optLog, onUndoChange, onClearLog,
  onGoldfish, section,
}) {
  const improve = section === "improve";
  const aiAgain = upgradeMode === "power" && Boolean(optimize);
  // Nothing to look at again: the AI review list's own button runs the first review.
  const noReviewYet = upgradeMode === "power" && !optimize;

  return (
    <div className="deck-tools">
      {improve && (
        <>
          <div className="improve-head">
            <div>
              <h3 className="improve-h">Suggested changes</h3>
              <p className="improve-sub">Nothing changes in your deck until you apply it.</p>
            </div>
            <div className="improve-head-act">
              {stalePanels?.has("Changes") && <span className="insp-stale-badge">Deck changed</span>}
              {/* Look again refreshes only the list on screen. On the AI review list that is a
                  paid call, so the button says so itself. */}
              <button type="button" className="ghost improve-again" onClick={() => onRefreshPanel("Changes")}
                disabled={busy === "Changes" || Boolean(optimizing) || noReviewYet}
                title={noReviewYet ? "Run the AI review first" : aiAgain ? "Runs the AI review again" : "Fetches fresh suggestions for this list"}>
                Look again
                {aiAgain && <span className="insp-deep-badge">Uses AI</span>}
              </button>
            </div>
          </div>

          {!serverWarmed && (
            <div className="sidebar-warming-pill">⚡ Still warming up — first analysis may take a moment</div>
          )}
          {/* Shown here for the AI pass started from a gap; the other loads show their own. */}
          <LoadingIndicator label="Building changes" active={Boolean(optimizing) && busy !== "Changes"} />
          {(optimize?.error || optimize?.failed) && !optimizing && (
            <p className="opt-error" role="alert">{optimize.failed || optimize.message || "The AI pass failed. Try again."}</p>
          )}
        </>
      )}

      <InsightsPanel
        tools={improve ? ["Changes"] : ["Analytics", "Combos", "DrawOdds"]}
        result={result}
        comp={comp}
        activePanel={activePanel}
        onPanelClick={onPanelClick}
        onRefreshPanel={onRefreshPanel}
        busy={busy}
        stalePanels={stalePanels}
        recs={recs}
        recCat={recCat}
        setRecCat={setRecCat}
        skipped={skipped}
        onClearSkipped={onClearSkipped}
        pinned={pinned}
        onTogglePin={onTogglePin}
        changes={changes}
        onAddCard={onAddCard}
        dismissedCuts={dismissedCuts}
        onClearDismissedCuts={onClearDismissedCuts}
        declinedUpgrades={declinedUpgrades}
        onLoadDeepChanges={onLoadDeepChanges}
        onClearDeclinedUpgrades={onClearDeclinedUpgrades}
        combos={combos}
        onGoldfish={onGoldfish}
        optimize={optimize}
        budgetSwaps={budgetSwaps}
        fills={fills}
        upgradeMode={upgradeMode}
        setUpgradeMode={setUpgradeMode}
        sourceCounts={sourceCounts}
        optimizing={optimizing}
        onApplyChange={onApplyInsightChange}
        onSkipChange={onSkipInsightChange}
        commander={commander}
        analyzing={isAnalyzing || analysisDue}
      />

      {improve && <SessionLog log={optLog || []} onUndo={onUndoChange} onClearLog={onClearLog} />}

      <LoadingIndicator label="Analyzing deck" active={isAnalyzing} />
    </div>
  );
}
