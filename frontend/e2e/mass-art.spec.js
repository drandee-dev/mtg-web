// Mass art change: pick a set, preview which cards have a printing there,
// apply → every match gets a "(SET) cn" pin in the decklist (commander
// included, via its suffix-encoded string).

import { test, expect } from "./fixtures/test-base.js";
import {
  loadSharedDeck, deckMenuAction, seedLocalDecks,
  waitForAppReady, dismissColdStart,
} from "./fixtures/helpers.js";
import { TEST_DECK_TEXT, TEST_COMMANDER, TEST_DECK_STORAGE } from "./fixtures/test-data.js";

const SETS = {
  sets: [
    { code: "FIN", name: "Final Fantasy", released: "2025-06-13", card_count: 588, set_type: "expansion" },
    { code: "FIC", name: "Final Fantasy Commander", released: "2025-06-13", card_count: 456, set_type: "commander" },
  ],
};

const MATCHES = {
  matches: [
    { name: TEST_COMMANDER, set: "FIN", set_name: "Final Fantasy", cn: "550", rarity: "mythic", thumb: "", price_usd: 30 },
    { name: "Sol Ring", set: "FIN", set_name: "Final Fantasy", cn: "553", rarity: "uncommon", thumb: "", price_usd: 3 },
    { name: "Counterspell", set: "FIN", set_name: "Final Fantasy", cn: "223", rarity: "common", thumb: "", price_usd: 1 },
  ],
  unmatched: ["Command Tower"],
};

test.describe("Mass art change", () => {
  test.skip(({ isMobile }) => isMobile, "desktop menu flow");

  test("set search → preview → apply pins printings across the deck", async ({ page }) => {
    await page.route("**/api/sets**", (r) =>
      r.fulfill({ contentType: "application/json", body: JSON.stringify(SETS) }));
    await page.route("**/api/cards/mass-printing", (r) =>
      r.fulfill({ contentType: "application/json", body: JSON.stringify(MATCHES) }));

    await loadSharedDeck(page, TEST_DECK_TEXT, TEST_COMMANDER);
    await deckMenuAction(page, "Mass change art");

    const modal = page.locator(".mam-panel");
    await expect(modal).toBeVisible();

    // Search sets and pick Final Fantasy → chip appears
    await modal.locator("#mam-set-input").fill("final");
    await modal.locator('.ac-item:has-text("Final Fantasy")').first().click();
    await expect(modal.locator(".mam-chip")).toHaveCount(1);

    // Preview: 3 matches, 1 unmatched
    await modal.locator('button:has-text("Preview")').click();
    await expect(modal.locator(".mam-preview-head")).toContainText("3");
    await expect(modal.locator(".mam-match")).toHaveCount(3);
    await expect(modal.locator(".mam-unmatched summary")).toContainText("1");

    // Apply → toast + modal closes
    await modal.locator('button:has-text("Apply to 3 cards")').click();
    await expect(modal).toHaveCount(0);
    await expect(page.locator(".toast")).toContainText("3 cards", { timeout: 4000 });

    // Deck lines carry the pins now — visible in the text editor
    await deckMenuAction(page, "Edit as text");
    const textarea = page.locator(".deck-text-editor");
    await expect(textarea).toHaveValue(/1 Sol Ring \(FIN\) 553/);
    await expect(textarea).toHaveValue(/1 Counterspell \(FIN\) 223/);
    // Command Tower was unmatched — stays clean
    await expect(textarea).not.toHaveValue(/Command Tower \(/);
    // Commander pinned too, but its display name stays clean
    await expect(page.locator(".deck-title")).not.toContainText("FIN");
  });

  test("Considering cards join the match pool and get pinned", async ({ page }) => {
    const withConsidering = {
      matches: [
        { name: "Sol Ring", set: "FIN", set_name: "Final Fantasy", cn: "553", rarity: "uncommon", thumb: "", price_usd: 3 },
        { name: "Opt", set: "FIN", set_name: "Final Fantasy", cn: "090", rarity: "common", thumb: "", price_usd: 1 },
      ],
      unmatched: [],
    };
    let requestedNames = [];
    await page.route("**/api/sets**", (r) =>
      r.fulfill({ contentType: "application/json", body: JSON.stringify(SETS) }));
    await page.route("**/api/cards/mass-printing", async (r) => {
      requestedNames = JSON.parse(r.request().postData() || "{}").names || [];
      await r.fulfill({ contentType: "application/json", body: JSON.stringify(withConsidering) });
    });

    // Open a saved deck that carries a Maybeboard section — that path runs
    // disassembleDecklist → setMaybeboard, so "Opt" lands in Considering
    // (the share-link path drops the maybeboard, so it can't seed this).
    await page.goto("/");
    await waitForAppReady(page);
    await seedLocalDecks(page, [{
      ...TEST_DECK_STORAGE,
      decklist_text: `${TEST_DECK_STORAGE.decklist_text}\nMaybeboard\n1 Opt`,
    }]);
    await page.reload();
    await waitForAppReady(page);
    await dismissColdStart(page);
    await page.locator(".deck-card .deck-card-art").first().click();
    await expect(page.locator(".considering-group, .stack-column-considering")).toBeVisible({ timeout: 10000 });

    await deckMenuAction(page, "Mass change art");
    const modal = page.locator(".mam-panel");
    await modal.locator("#mam-set-input").fill("final");
    await modal.locator('.ac-item:has-text("Final Fantasy")').first().click();
    await modal.locator('button:has-text("Preview")').click();
    await expect(modal.locator(".mam-match")).toHaveCount(2);

    // The Considering card was in the pool sent to the backend
    expect(requestedNames).toContain("Opt");

    await modal.locator('button:has-text("Apply to 2 cards")').click();
    await expect(page.locator(".toast")).toContainText("2 cards", { timeout: 4000 });
    // Considering column persists after the art change
    await expect(page.locator(".considering-group, .stack-column-considering")).toBeVisible();
  });

  test("a two-digit set rank fits inside its badge", async ({ page }) => {
    // Audit 6.7: the rank was a fixed 1.1rem circle and "10" touched its ring.
    const names = ["Amber", "Basalt", "Cobalt", "Dune", "Ember", "Frost", "Garnet", "Harbor", "Ivory", "Jade"];
    const sets = names.map((n, i) => ({
      code: `Z${String(i).padStart(2, "0")}`, name: `${n} Probe`, released: "2025-01-01", card_count: 10, set_type: "expansion",
    }));
    await page.route("**/api/sets**", (r) =>
      r.fulfill({ contentType: "application/json", body: JSON.stringify({ sets }) }));

    await loadSharedDeck(page, TEST_DECK_TEXT, TEST_COMMANDER);
    await deckMenuAction(page, "Mass change art");
    const modal = page.locator(".mam-panel");
    for (const n of names) {
      await modal.locator("#mam-set-input").fill(n);
      await modal.locator(`.ac-item:has-text("${n} Probe")`).first().click();
    }
    await expect(modal.locator(".mam-chip")).toHaveCount(10);

    const rank = modal.locator(".mam-chip-rank").last();
    await expect(rank).toHaveText("10");
    const fit = await rank.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return { text: range.getBoundingClientRect().width, box: el.clientWidth };
    });
    // At least 2px clear of the ring on each side.
    expect(fit.text + 4).toBeLessThanOrEqual(fit.box);
  });

  test("reset clears every pinned printing", async ({ page }) => {
    await loadSharedDeck(page, "1 Sol Ring (FIN) 553\n1 Command Tower", TEST_COMMANDER);
    await deckMenuAction(page, "Mass change art");

    const modal = page.locator(".mam-panel");
    await modal.locator('button:has-text("Reset all art (1)")').click();
    await expect(modal).toHaveCount(0);

    await deckMenuAction(page, "Edit as text");
    await expect(page.locator(".deck-text-editor")).toHaveValue(/1 Sol Ring\n/);
  });
});
