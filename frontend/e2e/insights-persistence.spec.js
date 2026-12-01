// Insight-panel persistence: results loaded in the deck's Improve and Stats
// sections survive leaving the deck (DeckView unmounts), the open Stats tool
// is remembered, and editing the deck's card list marks cached results stale —
// refreshed only by the user's explicit Refresh click (never automatically).
// Changes is in Improve, Combos in Stats; the card grid is in Cards, so every
// check on the deck's cards opens Cards first.
import { test, expect } from "./fixtures/test-base.js";
import { loadSharedDeck, navigateToTab, openDeckSection, addCardField, runAiReview, openChangeList } from "./fixtures/helpers.js";

const DECK = ["1 Sol Ring", "1 Cultivate", "1 Kodama's Reach", "1 Counterspell", "10 Forest", "10 Plains"].join("\n");

const improve = (page) => page.getByRole("tabpanel", { name: "Improve", exact: true });
const stats = (page) => page.getByRole("tabpanel", { name: "Stats", exact: true });

test.describe("Insights persistence", () => {

  async function openCombos(page) {
    await openDeckSection(page, "Stats");
    await stats(page).locator('.insp-tab:has-text("Combos")').click();
    await expect(stats(page).locator(".insp-body")).toContainText("No combos or near-misses found");
  }

  // Opening Improve buys only the free EDHREC suggestions. Cuts and upgrades
  // are metered, so a test that needs them asks for them the way a user does.
  async function openChanges(page, { deep = false } = {}) {
    await openDeckSection(page, "Improve");
    if (deep) await runAiReview(page);
  }

  async function quickAdd(page, name) {
    await openDeckSection(page, "Cards");
    const input = addCardField(page);
    await input.fill(name);
    await input.press("Enter");
  }

  function countRequests(page, pathSuffix) {
    const counter = { n: 0 };
    page.on("request", (req) => {
      if (new URL(req.url()).pathname.endsWith(pathSuffix)) counter.n += 1;
    });
    return counter;
  }

  test("results and open tool survive leaving the deck tab", async ({ page }) => {
    const combosCalls = countRequests(page, "/api/deck/combos");
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openCombos(page);
    expect(combosCalls.n).toBe(1);

    await navigateToTab(page, "Commanders");
    await page.goBack();

    // The deck opens on Cards again; Stats still has Combos open, its cached
    // result renders, and no re-fetch happened.
    await expect(page.getByRole("tab", { name: "Cards", exact: true })).toHaveAttribute("aria-selected", "true");
    await openDeckSection(page, "Stats");
    await expect(stats(page).locator('.insp-tab:has-text("Combos")')).toHaveClass(/active/);
    await expect(stats(page).locator(".insp-body")).toContainText("No combos or near-misses found");
    expect(combosCalls.n).toBe(1);
  });

  test("card add marks results stale; explicit Refresh clears it", async ({ page }) => {
    const combosCalls = countRequests(page, "/api/deck/combos");
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openCombos(page);

    // Add a new card via quick-add (raw-name Enter before the typeahead opens).
    await quickAdd(page, "Zealous Conscripts");

    // Stale affordances appear; the cached result is still shown, not cleared.
    await openDeckSection(page, "Stats");
    const pane = stats(page);
    await expect(pane.locator(".insp-stale-badge")).toBeVisible();
    await expect(pane.locator('.insp-tab:has-text("Combos") .insp-tab-stale')).toBeVisible();
    await expect(pane.locator(".insp-body")).toContainText("No combos or near-misses found");
    expect(combosCalls.n).toBe(1); // nothing re-ran on its own

    // User-driven refresh re-fetches and clears the stale mark.
    await pane.locator(".insp-refresh").click();
    await expect(pane.locator(".insp-stale-badge")).toBeHidden();
    await expect(pane.locator('.insp-tab:has-text("Combos") .insp-tab-stale')).toBeHidden();
    expect(combosCalls.n).toBe(2);
  });

  // Opening a section must not silently spend metered model calls. Suggestions
  // are free EDHREC data and load on open; cuts and upgrades wait to be asked for.
  test("opening Improve buys only the free suggestions until asked for more", async ({ page }) => {
    const recCalls = countRequests(page, "/api/deck/recommend");
    const optimizeCalls = countRequests(page, "/api/deck/optimize");
    const swapCalls = countRequests(page, "/api/deck/budget-swaps");
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    expect(recCalls.n).toBe(0); // Cards alone buys nothing

    await openChanges(page);
    await expect(improve(page).locator(".insp-body")).toContainText("Lightning Bolt");
    expect(recCalls.n).toBe(1);
    expect(optimizeCalls.n).toBe(0);
    expect(swapCalls.n).toBe(0);
    // The lists' switch is there from the start (audit job 6.3; Fill gaps J3).
    await expect(page.locator(".insp-sources button")).toHaveText([/^For this commander/, /^Fill gaps/, /^Cheaper swaps/, /^AI review/]);
    await expect(page.locator(".insp-deep")).toHaveCount(0); // the AI button lives in its own list

    // Cheaper swaps are free: opening their list fetches them and no AI call.
    await openChangeList(page, "Cheaper swaps");
    await expect.poll(() => swapCalls.n).toBe(1);
    expect(optimizeCalls.n).toBe(0);

    // Opening the AI review's list spends nothing either; its labelled button does.
    await openChangeList(page, "AI review");
    const deep = page.locator(".insp-deep");
    await expect(deep).toContainText("Uses AI");
    expect(optimizeCalls.n).toBe(0);
    // Look again only re-runs what is loaded: free so far, and it says nothing about AI.
    const again = page.getByRole("button", { name: /Look again/ });
    await expect(again).not.toContainText("Uses AI");
    await expect(again).toBeDisabled(); // no review yet: nothing to look at again (Holiday, J1)
    await deep.click();
    await expect(improve(page).locator('.insp-body .opt-card[data-action="swap"]:has-text("Cultivate")')).toHaveCount(1, { timeout: 10000 });
    expect(optimizeCalls.n).toBe(1);
    expect(swapCalls.n).toBe(1); // the AI review bought no second swaps call
    expect(recCalls.n).toBe(1); // the free source was not re-bought
    await expect(deep).toHaveCount(0);
    // On the AI review's list, Look again runs it again: it says so.
    await expect(again).toContainText("Uses AI");
    // Look again refreshes only the list on screen: from For this commander it re-buys the
    // free suggestions, no AI call, and the AI review's skip is still remembered.
    const cultivate = improve(page).locator('.insp-body .opt-card:has-text("Cultivate")');
    await cultivate.locator('button:has-text("Skip")').click();
    await expect(cultivate).toHaveCount(0);
    await openChangeList(page, "For this commander");
    await expect(again).not.toContainText("Uses AI");
    await again.click();
    await expect.poll(() => recCalls.n).toBe(2);
    expect(optimizeCalls.n).toBe(1);
    expect(swapCalls.n).toBe(1);
    await openChangeList(page, "AI review");
    // The review's other row shows, so the list is on screen and Cultivate is truly hidden.
    await expect(improve(page).locator('.insp-body .opt-card[data-action="cut"]')).toHaveCount(1);
    await expect(cultivate).toHaveCount(0);
  });

  // Regression (Holiday on 3.1): reopening Improve while the paid pass was
  // still out cleared the loader and offered the paid button again, so a
  // second click bought a second optimize.
  test("reopening Improve mid-load keeps the load, and buys nothing twice", async ({ page }) => {
    const optimizeCalls = countRequests(page, "/api/deck/optimize");
    const recCalls = countRequests(page, "/api/deck/recommend");
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route("**/api/deck/optimize", async (route) => { await held; await route.fallback(); });
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page, { deep: true });
    await expect.poll(() => optimizeCalls.n).toBe(1);

    await openDeckSection(page, "Cards");
    await openDeckSection(page, "Improve");
    await expect(improve(page).locator(".insp-deep")).toHaveCount(0);
    await expect(improve(page).getByText("Loading")).toBeVisible();

    release();
    await expect(improve(page).locator('.insp-body .opt-card[data-action="cut"]')).toHaveCount(1, { timeout: 10000 });
    expect(optimizeCalls.n).toBe(1);
    expect(recCalls.n).toBe(1);
  });

  // A partner pairing EDHREC has no page for comes back with every category
  // key present but empty, plus a note. The note must reach the user and the
  // pane must show its empty state, not a blank category dropdown.
  test("an all-empty recommend result explains itself", async ({ page }) => {
    const note = "EDHREC has no recommendations for this commander pairing.";
    await page.route("**/api/deck/recommend", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        commanders: ["Atraxa, Praetors' Voice"],
        categories: { high_synergy: [], top_cards: [], creatures: [], lands: [] },
        note,
      }),
    }));
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page);

    await expect(page.locator(".toast")).toContainText(note);
    await expect(improve(page).locator(".insp-body .insp-empty")).toBeVisible();
    await expect(improve(page).locator('.insp-body select[aria-label="Suggestion category"]')).toHaveCount(0);
  });

  test("pins and skips persist across screens and survive a refresh", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");

    // Suggest / Cuts / Upgrades are one Changes queue now — the mocked
    // recommend list (Lightning Bolt / Rhystic Study / Smothering Tithe)
    // arrives as "Add" proposals in the same cards as the AI changes.
    // Suggestions are free, so the plain section open is enough.
    await openChanges(page);
    const pane = improve(page).locator(".insp-body");
    await expect(pane).toContainText("Lightning Bolt");

    // Pin one, skip another.
    await pane.locator('.opt-card:has-text("Lightning Bolt") .insp-pin').click();
    await pane.locator('.opt-card:has-text("Rhystic Study") button:has-text("Skip")').click();

    // Pinned proposal carries the Pinned category; skipped one is hidden.
    await expect(pane.locator(".opt-card:has-text('Lightning Bolt') .opt-cat")).toContainText("Pinned");
    await expect(pane.locator('.opt-card:has-text("Rhystic Study")')).toHaveCount(0);
    await expect(page.locator(".insp-hidden-note")).toContainText("1 skipped");

    // Leave the deck and come back — verdicts survive the unmount.
    await navigateToTab(page, "Commanders");
    await page.goBack();
    await openChanges(page);
    await expect(pane.locator(".opt-card:has-text('Lightning Bolt') .opt-cat")).toContainText("Pinned");
    await expect(pane.locator('.opt-card:has-text("Rhystic Study")')).toHaveCount(0);

    // Refresh re-fetches the list; pins and skips are verdicts, not results —
    // they survive the new data.
    await page.getByRole("button", { name: "Look again" }).click();
    await expect(pane.locator(".opt-card:has-text('Lightning Bolt') .opt-cat")).toContainText("Pinned");
    await expect(pane.locator('.opt-card:has-text("Rhystic Study")')).toHaveCount(0);

    // "Show again" restores skipped suggestions.
    await page.locator('.insp-hidden-note button:has-text("Show again")').first().click();
    await expect(pane.locator('.opt-card:has-text("Rhystic Study")')).toHaveCount(1);

    // Applying a pinned proposal consumes the pin and logs the change.
    await pane.locator('.opt-card:has-text("Lightning Bolt")').getByRole("button", { name: "Add Lightning Bolt", exact: true }).click();
    await expect(pane.locator('.opt-card .opt-cat:has-text("Pinned")')).toHaveCount(0);
    await expect(page.locator(".opt-log-summary")).toContainText("Session log (1)");
  });

  // Regression: declining an upgrade and skipping a suggestion are different
  // verdicts on different cards. Sharing one persisted Set made the
  // suggestions' "Show again" silently revive every declined upgrade.
  test("declining an upgrade is separate from skipping a suggestion", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page);
    const pane = improve(page).locator(".insp-body");

    // Each list is its own view since audit job 6.3, and keeps its own counter.
    await openChangeList(page, "Cheaper swaps");
    const budgetCard = pane.locator('.opt-card:has(.opt-cat:text-is("Budget"))');
    await expect(budgetCard).toHaveCount(1, { timeout: 10000 });

    // Decline the swap — it gets its own counter, not the skipped one.
    await budgetCard.locator('button:has-text("Skip")').click();
    await expect(budgetCard).toHaveCount(0);
    await expect(pane.locator(".insp-note-upgrades")).toContainText("1 swap declined");
    await expect(pane.locator(".insp-note-skipped")).toHaveCount(0);

    // Skip an ordinary suggestion — different counter again, under its own list.
    await openChangeList(page, "For this commander");
    await pane.locator('.opt-card:has(.opt-cat:text-is("High synergy")):has-text("Rhystic Study") button:has-text("Skip")').click();
    await expect(pane.locator(".insp-note-skipped")).toContainText("1 skipped");
    await expect(pane.locator(".insp-note-upgrades")).toHaveCount(0);

    // Restoring skipped suggestions must NOT restore the declined swap.
    await pane.locator('.insp-note-skipped button:has-text("Show again")').click();
    await expect(pane.locator('.opt-card:has-text("Rhystic Study")')).toHaveCount(1);
    await openChangeList(page, "Cheaper swaps");
    await expect(budgetCard).toHaveCount(0);
    await expect(pane.locator(".insp-note-upgrades")).toContainText("1 swap declined");

    // The swap's own "Show again" is what brings it back.
    await pane.locator('.insp-note-upgrades button:has-text("Show again")').click();
    await expect(budgetCard).toHaveCount(1);
  });

  // Regression: master's swapCard called skip() on the cut card so it couldn't
  // reappear as a suggested add the moment you swapped it out. Folding swaps
  // into the shared apply handler dropped that.
  test("applying an upgrade stops the cut card being re-suggested", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page);
    const pane = improve(page).locator(".insp-body");

    // Smothering Tithe is both a budget-swap target and a standing suggestion.
    const suggestion = pane.locator('.opt-card:has(.opt-cat:text-is("High synergy")):has-text("Smothering Tithe")');
    const budgetCard = pane.locator('.opt-card:has(.opt-cat:text-is("Budget"))');
    await expect(suggestion).toHaveCount(1, { timeout: 10000 });
    await openChangeList(page, "Cheaper swaps");
    await expect(budgetCard).toHaveCount(1, { timeout: 10000 });

    await budgetCard.locator('button:has-text("Apply")').click();
    // It's a skip, not a swap decline — the user accepted this swap.
    await expect(budgetCard).toHaveCount(0);
    await expect(pane.locator(".insp-note-upgrades")).toHaveCount(0);

    // Swapped out, so it must not come straight back as "add this".
    await openChangeList(page, "For this commander");
    await expect(pane.locator(".insp-note-skipped")).toContainText("1 skipped");
    await expect(suggestion).toHaveCount(0);
  });

  // Regression: applied proposals used to stay on screen, and Apply had no
  // dedup — a second click appended a second "1 <name>" line, i.e. a real
  // duplicate card, plus a second session-log entry.
  test("an applied proposal leaves the queue and cannot be applied twice", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page); // a suggestion is enough to exercise this
    const pane = improve(page).locator(".insp-body");

    const bolt = pane.locator('.opt-card:has(.opt-cat:text-is("High synergy")):has-text("Lightning Bolt")');
    // A second copy parses as qty 2, so the thumbnail's own label is the tell.
    const oneCopy = page.locator('.card-grid-container [aria-label="1x Lightning Bolt"]');
    const twoCopies = page.locator('.card-grid-container [aria-label="2x Lightning Bolt"]');

    await expect(bolt).toHaveCount(1, { timeout: 10000 });
    await bolt.getByRole("button", { name: "Add Lightning Bolt", exact: true }).click();

    // Gone from the queue, one log entry, one copy in the deck.
    await expect(bolt).toHaveCount(0);
    await expect(page.locator(".opt-log-summary")).toContainText("Session log (1)");
    await openDeckSection(page, "Cards");
    await expect(oneCopy).toBeVisible();
    await expect(twoCopies).toHaveCount(0);

    // Leaving the deck and returning must not resurrect it — that would put
    // the second Apply click back within reach.
    await navigateToTab(page, "Commanders");
    await page.goBack();
    await expect(oneCopy).toBeVisible();
    await expect(twoCopies).toHaveCount(0);
    await openChanges(page);
    await expect(pane).toBeVisible();
    await expect(pane.locator('.opt-card:has(.opt-cat:text-is("High synergy")):has-text("Lightning Bolt")')).toHaveCount(0);
    await expect(page.locator(".opt-log-summary")).toContainText("Session log (1)");
  });

  // Regression: an applied change used to notify with no action, leaving the
  // collapsed session log as the only way back.
  test("applying a change offers a one-click Undo on the toast", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page, { deep: true });
    const pane = improve(page).locator(".insp-body");

    // Mock optimize's plain "cut" action always targets Kodama's Reach (the
    // "swap" item targets Cultivate — see mock-backend.js).
    const cutCard = pane.locator('.opt-card[data-action="cut"]');
    await expect(cutCard).toHaveCount(1, { timeout: 10000 });
    const gridCard = (name) => page.locator(`.card-grid-container [aria-label*="${name}"]`);

    await cutCard.locator('button:has-text("Apply")').click();
    const undo = page.locator(".toast .toast-action");
    await expect(undo).toHaveText("Undo");
    await openDeckSection(page, "Cards");
    await expect(gridCard("Sol Ring").first()).toBeVisible(); // the grid is drawn
    await expect(gridCard("Kodama's Reach")).toHaveCount(0);

    await undo.click();
    await expect(gridCard("Kodama's Reach").first()).toBeVisible();
    await expect(page.locator(".opt-log")).toHaveCount(0);
  });

  // Regression: undo rebuilt the cut card as a bare "1 <name>", so undoing the
  // removal of a 4-of silently dropped three copies. The one-click toast Undo
  // made that the primary path rather than a buried accordion action.
  test("undo restores the cut card's original line, not a bare single copy", async ({ page }) => {
    // 4 copies so a lossy restore is visible. Legality is server-side and
    // mocked out here; what's under test is decklist line restoration.
    // Mock optimize's plain "cut" action always targets Kodama's Reach.
    const FOUR = ["4 Kodama's Reach", "1 Sol Ring", "1 Counterspell", "10 Forest", "10 Plains"].join("\n");
    await loadSharedDeck(page, FOUR, "Atraxa, Praetors' Voice");
    const reachQty = (qty) => page.locator(`.card-grid-container [aria-label="${qty}x Kodama's Reach"]`);
    await expect(reachQty(4).first()).toBeVisible();

    await openChanges(page, { deep: true });
    const cutCard = improve(page).locator('.insp-body .opt-card[data-action="cut"]');
    await expect(cutCard).toHaveCount(1, { timeout: 10000 });
    await cutCard.locator('button:has-text("Apply")').click();
    await openDeckSection(page, "Cards");
    await expect(page.locator('.card-grid-container [aria-label*="Sol Ring"]').first()).toBeVisible();
    await expect(page.locator('.card-grid-container [aria-label*="Kodama\'s Reach"]')).toHaveCount(0);

    await page.locator(".toast .toast-action").click();
    await expect(reachQty(4).first()).toBeVisible();
    await expect(reachQty(1)).toHaveCount(0);
  });

  // Regression: a swap whose add target is already in the deck correctly
  // skipped the append but still logged `add`, so Undo deleted a card this
  // apply never added.
  test("a swap onto a card already in the deck does not log a phantom add", async ({ page }) => {
    // Mock budget swap is Smothering Tithe → Arcane Signet; this deck has both.
    const BOTH = ["1 Sol Ring", "1 Arcane Signet", "1 Smothering Tithe", "10 Forest", "10 Plains"].join("\n");
    await loadSharedDeck(page, BOTH, "Atraxa, Praetors' Voice");
    const thumb = (label) => page.locator(`.card-grid-container [aria-label="${label}"]`);
    await expect(thumb("1x Arcane Signet")).toHaveCount(1);

    await openChanges(page);
    await openChangeList(page, "Cheaper swaps");
    const budgetCard = improve(page).locator('.insp-body .opt-card:has(.opt-cat:text-is("Budget"))');
    await expect(budgetCard).toHaveCount(1, { timeout: 10000 });
    await budgetCard.locator('button:has-text("Apply")').click();

    // The cut happened; the add did not, because the card was already there.
    await openDeckSection(page, "Cards");
    await expect(thumb("1x Sol Ring")).toBeVisible();
    await expect(thumb("1x Smothering Tithe")).toHaveCount(0);
    await expect(thumb("1x Arcane Signet")).toHaveCount(1);
    await expect(thumb("2x Arcane Signet")).toHaveCount(0);

    // Undo must restore only what was removed, and must not delete the
    // Arcane Signet that was already in the deck.
    await page.locator(".toast .toast-action").click();
    await expect(thumb("1x Smothering Tithe")).toHaveCount(1);
    await expect(thumb("1x Arcane Signet")).toHaveCount(1);
  });

  // Regression: the Changes tab's deep pass now reads its AI-sourced
  // candidates off the same `optimize` result the AI pass
  // produces (Job 9 Job 1). The result is replaced on every re-run, so an
  // applied Changes proposal must stay hidden via the persisted
  // insightDecided map, not via anything tied to one run.
  test("an applied optimize-sourced proposal survives a re-run of the AI pass and a reload", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openChanges(page, { deep: true });
    const pane = improve(page).locator(".insp-body");
    const cutCard = pane.locator('.opt-card[data-action="cut"]');
    await expect(cutCard).toHaveCount(1, { timeout: 10000 });
    await cutCard.locator('button:has-text("Apply")').click();
    await expect(cutCard).toHaveCount(0);

    // A re-run of the AI pass (a gap chip runs it) must not bring it back.
    await page.locator(".asmt-chip", { hasText: "Card draw" }).click();
    // One card, the swap: the applied cut stays hidden through the re-run.
    await expect(pane.locator('.opt-card[data-source="optimize"]')).toHaveCount(1, { timeout: 10000 });
    await expect(pane.locator('.opt-card[data-action="cut"]')).toHaveCount(0);

    // Reload re-hydrates from the persisted insight cache (loadInsights): the
    // review and insightDecided are both in it, so the review is not bought
    // again and the applied proposal doesn't resurface.
    const optimizeCalls = countRequests(page, "/api/deck/optimize");
    await page.reload();
    await openChanges(page);
    await openChangeList(page, "AI review");
    await expect(pane.locator('.opt-card[data-action="swap"]:has-text("Cultivate")')).toHaveCount(1, { timeout: 10000 });
    await expect(pane.locator('.opt-card[data-action="cut"]')).toHaveCount(0);
    expect(optimizeCalls.n).toBe(0);
  });

  // Regression: a cut proposal whose target has since left the deck removed
  // nothing but still logged `cut`, so Undo added a card back that this apply
  // never took away.
  test("a stale cut proposal logs nothing and offers no undo", async ({ page }) => {
    // Mock optimize's plain "cut" action always proposes Kodama's Reach; this
    // deck does not run it.
    const NO_TARGET = ["1 Sol Ring", "1 Counterspell", "10 Forest", "10 Plains"].join("\n");
    await loadSharedDeck(page, NO_TARGET, "Atraxa, Praetors' Voice");
    await openChanges(page, { deep: true });
    const cutCard = improve(page).locator('.insp-body .opt-card[data-action="cut"]');
    await expect(cutCard).toHaveCount(1, { timeout: 10000 });
    await cutCard.locator('button:has-text("Apply")').click();

    // Says so plainly, writes no log entry, and offers no undo to misfire.
    await expect(page.locator(".toast")).toContainText("no longer in the deck");
    await expect(page.locator(".toast .toast-action")).toHaveCount(0);
    await expect(page.locator(".opt-log")).toHaveCount(0);
    await openDeckSection(page, "Cards");
    await expect(page.locator('.card-grid-container [aria-label*="Sol Ring"]').first()).toBeVisible();
    await expect(page.locator('.card-grid-container [aria-label*="Kodama\'s Reach"]')).toHaveCount(0);
  });

  test("quantity change does NOT mark results stale", async ({ page }) => {
    await loadSharedDeck(page, DECK, "Atraxa, Praetors' Voice");
    await openCombos(page);

    // Bump an existing card's quantity — same card presence, same signature.
    await quickAdd(page, "Sol Ring");

    await openDeckSection(page, "Stats");
    await expect(stats(page).locator(".insp-body")).toContainText("No combos or near-misses found");
    await expect(stats(page).locator(".insp-stale-badge")).toBeHidden();
  });
});
