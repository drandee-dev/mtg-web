import { Fragment, useId, useState } from "react";
import Curve from "../Curve";
import { fmtUsd } from "../../lib/format";
import CardPreview from "../CardPreview";
import LoadingIndicator from "../LoadingIndicator";
import DrawProbability from "./DrawProbability";
import ChangeCard, { ChangeCardPlaceholder } from "./ChangeCard";
import { REC_CATEGORIES } from "../../lib/changeset";
import { onTabListKeyDown, tabStop } from "../../lib/tabKeys";
import { ManaIcon } from "./ManaCost";
import { useInfoTip } from "../InfoTip";

// Tabbed insights toolbox — replaces the old Accordion/Feed dual modes.
// One sticky tab strip, one content pane directly beneath it. Rendered twice
// by the deck page (`tools`): Changes alone in Improve, the rest in Stats.
// Analytics is the resting tab (no fetch); Combos lazy-loads through
// DeckView's onPanelClick state machine.
//
// The old Suggest / Cuts / Upgrades tabs are one "Changes" tab now. All three
// answered the same question and all three resolved to "cut this, add that",
// so they share the Suggested changes cards (ChangeCard): apply or skip each
// proposal, applied ones land in the same per-deck session log with undo.
// Pins, skips and kept-cuts still persist exactly as they did per source.

const WUBRG = ["W", "U", "B", "R", "G", "C"];
const COLOR_NAME = { W: "White", U: "Blue", B: "Black", R: "Red", G: "Green", C: "Colorless" };

const I = (paths) => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);

const TAB_ICONS = {
  Analytics: I(<><path d="M3 3v18h18" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" /></>),
  Changes: I(<><path d="M3 7h13l-3-3" /><path d="M21 17H8l3 3" /></>),
  Combos: I(<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />),
  DrawOdds: I(<><path d="M19 5 5 19" /><circle cx="6.5" cy="6.5" r="2.2" /><circle cx="17.5" cy="17.5" r="2.2" /></>),
};

function statusBadge(status) {
  const s = (status || "").toUpperCase();
  if (s === "PASS" || s === "OK") return "good";
  if (s === "WARN") return "warn";
  return "bad";
}

export default function InsightsPanel({
  result, comp, activePanel, onPanelClick, onRefreshPanel, busy, stalePanels,
  recs, recCat, setRecCat, skipped, onClearSkipped, onAddCard,
  pinned, onTogglePin, changes,
  dismissedCuts, onClearDismissedCuts,
  declinedUpgrades, onClearDeclinedUpgrades, onLoadDeepChanges,
  combos, onGoldfish,
  optimize, budgetSwaps, fills, upgradeMode, setUpgradeMode, sourceCounts, optimizing,
  onApplyChange, onSkipChange,
  commander, tools, analyzing,
}) {
  const paneId = useId();

  function select(id) {
    if (id === active) return;
    if (id === "Analytics") {
      if (activePanel) onPanelClick(activePanel); // toggles current panel off → Analytics
      return;
    }
    onPanelClick(id);
  }

  const comboCount = combos ? (combos.combos?.length || 0) + (combos.near_misses?.length || 0) : null;
  const loadedChanges = Boolean(recs || optimize || budgetSwaps || fills);

  // The deck's Improve section shows Changes alone; Stats shows the rest.
  // With one tool there is no strip, and `activePanel` (the Stats choice)
  // does not move it.
  const tabs = [
    { id: "Analytics", label: "Analytics" },
    { id: "Changes", label: "Changes", count: loadedChanges ? changes.length : null },
    { id: "Combos", label: "Combos", count: comboCount },
    { id: "DrawOdds", label: "Odds" },
  ].filter((t) => tools.includes(t.id));
  const active = tabs.some((t) => t.id === activePanel) ? activePanel : tabs[0].id;

  return (
    <div className="sidebar-section insp">
      {tabs.length > 1 && <div className="insp-tabs" role="tablist" aria-label="Deck stats" onKeyDown={onTabListKeyDown}>
        {tabs.map((t) => {
          const isActive = active === t.id;
          const isBusy = busy === t.id;
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={tabStop(isActive)}
              aria-controls={paneId}
              className={`insp-tab${isActive ? " active" : ""}`}
              onClick={() => select(t.id)}
              disabled={isBusy}
            >
              <span className={`insp-tab-icon${isBusy ? " insp-spin" : ""}`}>
                {isBusy ? <span className="insp-spinner" aria-hidden="true" /> : TAB_ICONS[t.id]}
              </span>
              <span className="insp-tab-label">{t.label}</span>
              {t.count != null && t.count > 0 && <span className="insp-tab-count">{t.count}</span>}
              {stalePanels?.has(t.id) && <span className="insp-tab-stale" title="Deck changed since these results" aria-hidden="true" />}
            </button>
          );
        })}
      </div>}

      <div className="insp-body" id={paneId} role={tabs.length > 1 ? "tabpanel" : undefined}
        aria-label={tabs.length > 1 ? tabs.find((t) => t.id === active).label : undefined}
        aria-busy={busy === active || (active === "Analytics" && analyzing && !result) || undefined}>
        {busy === active && <LoadingIndicator label="Loading" active />}
        {/* The list's rows, empty, so it holds its height until they arrive. */}
        {busy === active && active === "Changes" && [0, 1, 2].map((i) => <ChangeCardPlaceholder key={i} />)}
        {busy !== active && (
          <>
            {/* Changes has its own "Look again" in the Improve header. */}
            {active === "Combos" && onRefreshPanel && (
              <RefreshBar onRefresh={() => onRefreshPanel(active)} stale={stalePanels?.has(active)} />
            )}
            {active === "Analytics" && <AnalyticsPane result={result} comp={comp} analyzing={analyzing} />}
            {active === "Changes" && (
              <ChangesPane changes={changes} loaded={loadedChanges}
                recs={recs} recCat={recCat} setRecCat={setRecCat}
                upgradeMode={upgradeMode} setUpgradeMode={setUpgradeMode}
                sourceCounts={sourceCounts} optimizing={optimizing}
                pinned={pinned} onTogglePin={onTogglePin}
                skipped={skipped} onClearSkipped={onClearSkipped}
                dismissedCuts={dismissedCuts} onClearDismissedCuts={onClearDismissedCuts}
                declinedUpgrades={declinedUpgrades} onClearDeclinedUpgrades={onClearDeclinedUpgrades}
                optimize={optimize} budgetSwaps={budgetSwaps} fills={fills}
                onLoadDeepChanges={onLoadDeepChanges}
                onApplyChange={onApplyChange} onSkipChange={onSkipChange} />
            )}
            {active === "Combos" && <CombosPane combos={combos} onAddCard={onAddCard} onGoldfish={onGoldfish} />}
            {active === "DrawOdds" && (
              <DrawProbability result={result} commander={commander} compact />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// Loaded results are cached across tab switches AND persisted across screens/
// reloads (Cuts is a paid AI call) — this is the explicit "get fresh results
// after editing the deck" action. `stale` = the deck's card list has changed
// since these results were generated; nothing re-runs without this click.
function RefreshBar({ onRefresh, stale }) {
  return (
    <div className="insp-pane-bar">
      {stale && <span className="insp-stale-badge">Deck changed</span>}
      <button className={`insp-act insp-refresh${stale ? " insp-refresh-hot" : ""}`} onClick={onRefresh}>
        <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />
        </svg>
        Refresh
      </button>
    </div>
  );
}

/* ── Analytics (resting tab — local data only) ─────────────────────────────── */

// One readable line per entry of legality_audit's `violations` (a dict of
// group -> list; entry shapes per backend/mtg_utils/legality_audit.py).
function violationText(group, v) {
  switch (group) {
    case "format_legality": return `${v.name}: ${String(v.legality).replace("_", " ")} in this format`;
    case "commander_zone":
      return v.reason === "commander_not_in_hydrated"
        ? `Commander not found: ${(v.unresolved_names || []).join(", ")}`
        : "No commander selected";
    case "color_identity":
      return v.reason === "colorless_deck_must_pick_one_basic_type"
        ? `${v.name}: a colorless commander allows only one basic land type`
        : `${v.name}: outside the commander's color identity`;
    case "copy_limits": return `${v.name}: ${v.quantity} copies (limit ${v.limit})`;
    case "sideboard_size": return `Sideboard: ${v.sideboard_count}/${v.limit} cards`;
    case "deck_minimum": return `Deck size: ${v.total_cards}/${v.minimum} cards (below minimum)`;
    case "deck_maximum": return `Deck size: ${v.total_cards}/${v.maximum} cards (over maximum)`;
    default: return JSON.stringify(v);
  }
}

// The analytics before the first result: the stat tiles and badges in their real
// classes, and the top of the mana curve's bars. (The rest of the pane depends on
// the deck, so it is not drawn: this holds the top of the page, not all of it.)
function AnalyticsPlaceholder() {
  return (
    <div className="insp-analytics">
      <span className="visually-hidden" role="status">Loading analytics…</span>
      <div aria-hidden="true">
        <div className="stat-grid">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="stat"><div className="k"><span className="ph ph-line ph-w-30" /></div><div className="v"><span className="ph ph-line ph-w-60" /></div></div>
          ))}
        </div>
        <div className="insp-badges"><span className="ph ph-badge" /><span className="ph ph-badge" /></div>
        <h4 className="insp-subhead">Mana curve</h4>
        <span className="ph ph-curve" />
      </div>
    </div>
  );
}

function AnalyticsPane({ result, comp, analyzing }) {
  const s = result?.stats || {};
  const mana = result?.mana || {};
  const legality = result?.legality || {};
  const legalityIssues = Object.entries(legality.violations || {}).flatMap(([group, list]) =>
    (Array.isArray(list) ? list : []).map((v) => violationText(group, v)));
  const bracket = result?.bracket || {};
  const bd = result?.breakdown || {};
  const price = bd.price_usd;

  const cardCount = result?.total_cards;
  const cardCountStatus = (cardCount || 0) > 100 ? "bad" : (cardCount || 0) === 100 ? "good" : "warn";

  if (!result) return analyzing
    ? <AnalyticsPlaceholder />
    : <p className="muted small insp-empty">Add cards — analytics update automatically.</p>;

  return (
    <div className="insp-analytics">
      <div className="stat-grid">
        <Stat k="Cards" v={cardCount != null ? `${cardCount}/100` : "—"} className={cardCountStatus === "bad" ? "stat-danger" : ""} />
        <Stat k="Avg CMC" v={s.avg_cmc} />
        <Stat k="Price" v={price != null ? fmtUsd(price) : "—"}
          title={bd.prices_as_of ? `Prices as of ${bd.prices_as_of}` : null} />
        <Stat k="Bracket" v={bracket.bracket ?? "—"} />
      </div>
      <div className="insp-badges">
        <span className={`badge ${statusBadge(legality.overall_status || (legalityIssues.length ? "FAIL" : "PASS"))}`}>
          Legality: {legality.overall_status || (legalityIssues.length ? "issues" : "ok")}
        </span>
        <span className={`badge ${statusBadge(mana.overall_status)}`}>
          Mana: {mana.overall_status || "—"}
        </span>
      </div>

      {s.curve && (
        <>
          <h4 className="insp-subhead">Mana curve</h4>
          <Curve curve={s.curve} />
        </>
      )}

      <TypeBreakdown types={bd.types} total={cardCount} />
      <Colors mana={mana} />
      <ManaBase mana={mana} />
      <DeckDna comp={comp} />
      <Signals stats={s} />

      {legalityIssues.length > 0 && (
        <>
          <h4 className="insp-subhead">Legality issues</h4>
          <ul className="small insp-list">
            {legalityIssues.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        </>
      )}

      {bracket.game_changers?.length > 0 && (
        <>
          <h4 className="insp-subhead">Game changers</h4>
          <p className="small insp-list">
            {bracket.game_changers.map((n, i) => (
              <span key={n}>{i > 0 && ", "}<CardPreview name={n} /></span>
            ))}
          </p>
        </>
      )}
    </div>
  );
}

function Colors({ mana }) {
  const pct = mana.pip_demand_pct || {};
  const colors = WUBRG.filter((c) => pct[c]);
  if (!colors.length) return null;
  return (
    <>
      <h4 className="insp-subhead">Colors</h4>
      <div className="barlist">
        {colors.map((c) => (
          <div className="barrow" key={c}>
            <span className="blabel">
              {ManaIcon.WUBRG_ICON.has(c) ? <ManaIcon symbol={c} size={18} /> : <span className={`pip pip-${c}`}>{c}</span>}
              {COLOR_NAME[c]}
            </span>
            <span className="btrack"><span className={`bfill f${c}`} style={{ width: `${pct[c]}%` }} /></span>
            <span className="bval">{pct[c]}%</span>
          </div>
        ))}
      </div>
    </>
  );
}

function ManaBase({ mana }) {
  const v = mana.viability;
  if (!v) return null;
  return (
    <>
      <h4 className="insp-subhead">Mana base</h4>
      <div className="manabase">
        <div className="mbrow">
          <span>Sources <span className="muted">(lands+ramp)</span></span>
          <span>
            <strong>{v.mana_sources}</strong>
            <span className="muted"> / {v.recommended_sources}</span>{" "}
            <span className={`badge ${statusBadge(v.sources_status)}`}>{v.sources_status}</span>
          </span>
        </div>
        <div className="formula">
          {v.land_count} lands + {v.ramp_count} ramp · avg MV {v.avg_mv}
        </div>
        <div className="mbrow">
          <span>Lands <span className="muted">(min)</span></span>
          <span>
            <strong>{v.land_count}</strong>
            <span className="muted"> / {v.land_floor}</span>{" "}
            <span className={`badge ${statusBadge(v.land_status)}`}>{v.land_status}</span>
          </span>
        </div>
        <div className="mbrow">
          <span>Color fixing</span>
          <span className={`badge ${statusBadge(mana.color_balance_status)}`}>
            {mana.color_balance_status || "—"}
          </span>
        </div>
        {mana.color_balance_flags?.length > 0 && (
          <ul className="flaglist">
            {mana.color_balance_flags.map((f, i) => <li key={i}>{f}</li>)}
          </ul>
        )}
      </div>
    </>
  );
}

const TYPE_COLORS = {
  Creature: "#58b56a", Instant: "#4a7fd6", Sorcery: "#e5624c", Artifact: "#b9a066",
  Enchantment: "#b083d9", Planeswalker: "#d98cc0", Land: "#7f8598", Battle: "#d8a12b",
  Other: "#6b7180",
};

// Card-type distribution (from deck_breakdown.types) — the "what is this deck made
// of" read the old Analytics tab never surfaced.
function TypeBreakdown({ types, total }) {
  const entries = Object.entries(types || {});
  if (!entries.length) return null;
  const max = Math.max(...entries.map(([, n]) => n));
  return (
    <>
      <h4 className="insp-subhead">Composition</h4>
      <div className="barlist">
        {entries.map(([label, n]) => (
          <div className="barrow" key={label}>
            <span className="blabel">
              <span className="type-swatch" style={{ background: TYPE_COLORS[label] || TYPE_COLORS.Other }} />
              {label}
            </span>
            <span className="btrack">
              <span className="bfill" style={{ width: `${(n / max) * 100}%`, background: TYPE_COLORS[label] || TYPE_COLORS.Other }} />
            </span>
            <span className="bval">{total ? `${n}` : n}</span>
          </div>
        ))}
      </div>
    </>
  );
}

// Role coverage ("Deck DNA") — reuses the composition categories that already drive
// the Assessment gap chips, shown here as count-vs-target bars.
function DeckDna({ comp }) {
  const cats = comp?.categories?.filter((c) => c.target) || [];
  if (!cats.length) return null;
  return (
    <>
      <h4 className="insp-subhead">Deck DNA — roles</h4>
      <div className="barlist barlist-dna">
        {cats.map((c) => {
          const pct = c.target ? Math.min(100, (c.count / c.target) * 100) : 100;
          const thin = c.status === "thin";
          return (
            <div className="barrow" key={c.key}>
              <span className="blabel">{c.label}</span>
              <span className="btrack">
                <span className={`bfill ${thin ? "bfill-warn" : "bfill-good"}`} style={{ width: `${pct}%` }} />
              </span>
              <span className={`bval${thin ? " role-thin" : ""}`}>
                {c.count}{c.target ? `/${c.target}` : ""}{c.light > 0 ? ` (${c.light} light)` : ""}{thin ? " ·thin" : ""}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

// At-a-glance power signals — game-changers, fast mana, free/alt-cost spells, and
// average creature body. Only chips with data render.
function Signals({ stats }) {
  const chips = [];
  if (stats.game_changer_count > 0) chips.push(["⚡", `${stats.game_changer_count} game-changer${stats.game_changer_count > 1 ? "s" : ""}`]);
  if (stats.fast_mana_count > 0) chips.push(["🚀", `${stats.fast_mana_count} fast mana`]);
  const altCount = stats.alternative_cost_cards?.length || 0;
  if (altCount > 0) chips.push(["🪄", `${altCount} free / alt-cost`]);
  if (stats.avg_power != null && stats.avg_toughness != null) {
    chips.push(["🛡️", `avg body ${stats.avg_power}/${stats.avg_toughness}`]);
  }
  if (!chips.length) return null;
  return (
    <>
      <h4 className="insp-subhead">Signals</h4>
      <div className="signal-chips">
        {chips.map(([icon, label]) => (
          <span className="signal-chip" key={label}><span aria-hidden="true">{icon}</span> {label}</span>
        ))}
      </div>
    </>
  );
}

function Stat({ k, v, title, className }) {
  return (
    <div className={`stat${className ? ` ${className}` : ""}`} title={title || undefined}>
      <div className="k">{k}</div>
      <div className="v">{v ?? "—"}</div>
    </div>
  );
}

/* ── Changes: suggestions, cuts and upgrades as one apply/skip queue ──────── */

const PinIcon = ({ filled }) => (
  <svg viewBox="0 0 24 24" width="11" height="11" fill={filled ? "currentColor" : "none"}
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 4h6l-1 7 3 3H7l3-3-1-7z" /><path d="M12 14v6" />
  </svg>
);

// The lists of Suggested changes, in the switch's order (audit job 6.3; Fill gaps J3).
const SOURCES = [["recs", "For this commander"], ["fills", "Fill gaps"], ["budget", "Cheaper swaps"], ["power", "AI review"]];

// Why a list is empty, and what to do about it. `null` while the AI review has
// not been run: its button is the state then.
function emptyText({ mode, hasRecs, budgetSwaps, optimize, fills }) {
  if (mode === "fills") {
    if (fills?.fills?.some((f) => f.suggestions?.length)) return "Nothing left in this list. Every suggestion is added or skipped.";
    // Short roles, but the search found no legal, on-colour card for any of them.
    if (fills?.fills?.length) return "No cards found for the roles this deck is short on.";
    return "No gaps. Every role in this deck is at its target.";
  }
  if (mode === "recs") {
    return hasRecs
      ? "Nothing left in this list. Every suggestion is added or skipped."
      : "EDHREC has no suggestions for this commander.";
  }
  if (mode === "budget") {
    return budgetSwaps?.swaps?.length
      ? "Nothing left in this list. Every swap is applied or declined."
      : "No cheaper swaps found for this deck.";
  }
  if (!optimize) return null;
  // A failed run is not an empty answer. The error itself is above the list.
  if (optimize.error) return "The AI review did not finish. Press Look again to run it once more; that uses an AI call.";
  if (optimize.changes?.length) return "Nothing left in this list. Every change is applied or skipped.";
  // Every change the AI proposed was held back by the deck's own rules (the note
  // above this line says which): say what the person can do next.
  if (optimize.held_back_note) {
    return "Nothing else stood out. For a different kind of suggestion, change your Goals, "
      + "then press Look again. Look again runs the AI review once more and uses an AI call.";
  }
  return "The AI review found nothing to change.";
}

function ChangesPane({
  changes, loaded, recs, recCat, setRecCat, upgradeMode, setUpgradeMode, sourceCounts, optimizing,
  onTogglePin, skipped, onClearSkipped, dismissedCuts, onClearDismissedCuts,
  declinedUpgrades, onClearDeclinedUpgrades,
  optimize, budgetSwaps, fills, onLoadDeepChanges,
  onApplyChange, onSkipChange,
}) {
  // Hooks first: the pane returns early below until proposals have loaded.
  // ChangeCard colours a saving green and a cost amber (.opt-delta).
  const listsTip = useInfoTip("the four lists",
    "For this commander: cards that EDHREC's decks with this commander play. Free. "
    + "Fill gaps: cards for each role the deck is short on, such as card draw or removal. Free. "
    + "Cheaper swaps: cheaper cards that do the same job as cards in your deck, led by what this "
    + "commander's decks play. Free. "
    + "AI review: cuts, adds and swaps toward your Goals, each with a cheaper card for the same job "
    + "under it when there is one. It uses an AI call each time it runs. "
    + "The amount on a change is how it moves the deck's price: green saves, amber costs more.");
  const sourceTip = useInfoTip("suggestions",
    "Cards that EDHREC's decks with this commander play, one list at a time. "
    + "“Played in N%” is the share of those decks that run the card, shown once at least "
    + "100 decks have this commander.");
  if (!loaded) return <p className="muted small insp-empty">No change proposals loaded yet.</p>;
  // Every category key can come back present but empty (no EDHREC page for
  // this pairing), so count cards, not keys, or the dropdown renders blank.
  const hasRecs = REC_CATEGORIES.some(([k]) => recs?.categories?.[k]?.length);
  const mode = upgradeMode;
  const empty = changes.length === 0 ? emptyText({ mode, hasRecs, budgetSwaps, optimize, fills }) : null;
  return (
    <>
      <div className="insp-tip-row info-tip-host">
        <div className="ai-panel-toggle insp-sources" role="group" aria-label="Suggestion list">
          {SOURCES.map(([id, label]) => (
            <button key={id} type="button" className={mode === id ? "active" : ""}
              aria-pressed={mode === id} onClick={() => setUpgradeMode(id)}>
              {label}
              {sourceCounts?.[id] > 0 && (
                <span className="insp-source-count">
                  {sourceCounts[id]}<span className="visually-hidden"> to look at</span>
                </span>
              )}
            </button>
          ))}
        </div>
        {listsTip.button}
        {listsTip.panel}
      </div>

      {/* The only thing here that spends an AI call, and only when pressed. */}
      {mode === "power" && !optimize && !optimizing && onLoadDeepChanges && (
        <>
          <p className="improve-sub insp-source-intro">Cuts, adds and swaps toward your Goals. Nothing runs until you ask.</p>
          <button type="button" className="insp-deep" onClick={onLoadDeepChanges}>
            <span>Run the AI review</span>
            <span className="insp-deep-badge">Uses AI</span>
          </button>
        </>
      )}
      {/* The server's guards, as a count and a reason (audit job 3.4). */}
      {mode === "power" && optimize?.held_back_note && !optimizing && (
        <p className="insp-held" role="status">{optimize.held_back_note}</p>
      )}

      {mode === "recs" && hasRecs && (
        <div className="insp-tip-row info-tip-host">
          <select className="insp-select" value={recCat} onChange={(e) => setRecCat(e.target.value)}
            aria-label="Suggestion category">
            {REC_CATEGORIES.filter(([k]) => recs.categories[k]?.length).map(([k, label]) => (
              <option key={k} value={k}>Suggest from: {label} ({recs.categories[k].length})</option>
            ))}
          </select>
          {sourceTip.button}
          {sourceTip.panel}
        </div>
      )}

      {empty && <p className="muted small insp-empty">{empty}</p>}

      {changes.map((ch, i) => (
        <Fragment key={ch.id}>
        {/* Fill gaps: each role's rows under its own heading, with how short it is. */}
        {ch.source === "fill" && ch.role !== changes[i - 1]?.role && (
          <h4 className="insp-fill-h">
            {ch.role}
            {ch.roleTarget != null && <span className="insp-fill-n">{ch.roleCount} of {ch.roleTarget}</span>}
          </h4>
        )}
        <ChangeCard
          ch={ch}
          onApply={onApplyChange}
          onSkip={onSkipChange}
          extra={ch.source === "rec" ? (
            <button
              className={`insp-act insp-pin${ch.isPinned ? " on" : ""}`}
              title={ch.isPinned ? "Unpin" : "Pin — keep this suggestion"}
              aria-label={`${ch.isPinned ? "Unpin" : "Pin"} ${ch.add}`}
              onClick={() => onTogglePin(ch.add)}
            ><PinIcon filled={ch.isPinned} /></button>
          ) : null}
        />
        </Fragment>
      ))}

      {/* Each list's own "put them back", under the list it belongs to. */}
      {mode === "recs" && skipped?.size > 0 && (
        <p className="insp-hidden-note insp-note-skipped">
          {skipped.size} skipped
          <button className="insp-act insp-linklike" onClick={onClearSkipped}>Show again</button>
        </p>
      )}
      {mode === "budget" && declinedUpgrades?.size > 0 && (
        <p className="insp-hidden-note insp-note-upgrades">
          {declinedUpgrades.size} swap{declinedUpgrades.size === 1 ? "" : "s"} declined
          <button className="insp-act insp-linklike" onClick={onClearDeclinedUpgrades}>Show again</button>
        </p>
      )}
      {mode === "power" && dismissedCuts?.size > 0 && (
        <p className="insp-hidden-note insp-note-cuts">
          {dismissedCuts.size} cuts kept
          <button className="insp-act insp-linklike" onClick={onClearDismissedCuts}>Show again</button>
        </p>
      )}
    </>
  );
}

/* ── Combos ────────────────────────────────────────────────────────────────── */

// Mirror combo_search.py::_is_game_winning so the UI classification matches the
// backend's own labelling.
function comboResultText(c) {
  return (c.result || []).map((r) => (typeof r === "string" ? r : r?.name || "")).filter(Boolean);
}
function comboKind(c) {
  const t = comboResultText(c).join(" ").toLowerCase();
  if (t.includes("win the game") || t.includes("lose the game")) return "win";
  if (t.includes("infinite")) return "infinite";
  return "value";
}
const KIND_BADGE = {
  win: ["bad", "game-winning"],
  infinite: ["gold", "infinite"],
  value: ["good", "value"],
};

function ComboCard({ combo, missing, addable, onAddCard, onGoldfish }) {
  const [open, setOpen] = useState(false);
  const kind = comboKind(combo);
  const [badgeCls, badgeLabel] = KIND_BADGE[kind];
  const results = comboResultText(combo);
  const otherCards = missing
    ? (combo.cards || []).filter((n) => n !== missing)
    : (combo.cards || []);
  return (
    <div className={`combo-card combo-${missing ? "miss" : kind}`}>
      <div className="combo-top">
        {missing
          ? <span className="badge warn small">1 card away</span>
          : <span className={`badge ${badgeCls} small`}>{badgeLabel}</span>}
        {combo.bracket_tag && <span className="combo-chip">bracket {combo.bracket_tag}</span>}
        {addable && (
          <button className="insp-act insp-act-good combo-add" onClick={() => onAddCard(missing)}>
            + Add {missing.length > 22 ? "card" : missing}
          </button>
        )}
      </div>
      <div className="combo-cards">
        {otherCards.map((n, i) => (
          <span key={n}>
            {i > 0 && <span className="combo-plus"> + </span>}
            <CardPreview name={n} />
          </span>
        ))}
        {missing && (
          <>
            <span className="combo-plus"> + </span>
            <span className="combo-missing"><CardPreview name={missing} /></span>
          </>
        )}
      </div>
      {results.length > 0 && (
        <div className="combo-result"><span className="combo-arrow">→</span> {results.join(", ")}</div>
      )}
      {open && combo.description && <p className="combo-desc">{combo.description}</p>}
      {(combo.description || (!missing && onGoldfish)) && (
        <div className="combo-foot">
          {combo.mana_needed && <span className="combo-chip combo-mana">{combo.mana_needed}</span>}
          {!missing && onGoldfish && (combo.cards?.length > 0) && (
            <button className="combo-goldfish" onClick={() => onGoldfish(combo.cards)}
              title="Open Playtest with these pieces in your opening hand">
              ▶ Goldfish
            </button>
          )}
          {combo.description && (
            <button className="combo-fold" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? "Hide steps ▴" : "Show steps ▾"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CombosPane({ combos, onAddCard, onGoldfish }) {
  if (!combos) return null;
  const list = combos.combos || [];
  const near = combos.near_misses || [];
  if (!list.length && !near.length) return <p className="muted small insp-empty">No combos or near-misses found.</p>;
  return (
    <div className="combo-list">
      {list.map((c, i) => <ComboCard key={`c${i}`} combo={c} onAddCard={onAddCard} onGoldfish={onGoldfish} />)}
      {near.length > 0 && (
        <>
          {list.length > 0 && <h4 className="insp-subhead">One card away</h4>}
          {near.map((c, i) => (
            <ComboCard key={`n${i}`} combo={c} missing={c.missing_card || c.missing_template}
              addable={Boolean(c.missing_card)} onAddCard={onAddCard} />
          ))}
        </>
      )}
    </div>
  );
}
