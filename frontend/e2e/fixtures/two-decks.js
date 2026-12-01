// Two saved decks and the ways between them, for the specs about what happens when the
// open deck changes under an Undo or a late answer.
import { expect } from "@playwright/test";
import { waitForAppReady, dismissColdStart, seedLocalDecks, navigateToTab, deckMenuAction } from "./helpers.js";
import { TEST_DECK_STORAGE, TEST_COMMANDER } from "./test-data.js";

export const A = TEST_DECK_STORAGE;
// Holds the card most edits here add, so an edit that reaches it shows. It is never
// edited, so any draft of it is a wrong-deck write.
export const B = {
  id: "test-deck-2", name: "Other deck", format: "commander",
  decklist_text: `Commander\n1 ${TEST_COMMANDER}\n\nDeck\n1 Lightning Bolt\n1 Command Tower`,
};

export const inGrid = (page, name) => page.locator(`.card-grid-container [aria-label*="${name}"]`);
export const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);
const atDeck = (page, deck) => new URL(page.url()).pathname === `/decks/${deck.id}`;

export async function shown(page, deck) {
  await expect(page.locator(".deck-title")).toContainText(deck.name);
  // An empty deck has no grid to wait for.
  if (deck.decklist_text) await expect(inGrid(page, "Command Tower").first()).toBeAttached({ timeout: 10000 });
}

// Holds the first request to `url` until `release()`. Later ones go straight through.
// `answer(n)` is the nth request's JSON, or the shared mock answers.
export async function hold(page, url, answer) {
  let open;
  const gate = new Promise((r) => { open = r; });
  let calls = 0;
  await page.route(url, async (route) => {
    const n = (calls += 1);
    if (n === 1) await gate;
    await (answer ? route.fulfill({ json: answer(n) }) : route.fallback());
  });
  return {
    calls: () => calls,
    async release() {
      const answered = page.waitForResponse(url);
      open();
      await (await answered).finished();
      await page.waitForTimeout(300); // a wrong write would have rendered and saved
    },
  };
}

// Copies the open deck. Returns the copy's id, once it is the open deck.
export async function clone(page) {
  const from = new URL(page.url()).pathname;
  page.once("dialog", (d) => d.accept("The copy"));
  await deckMenuAction(page, "Clone deck");
  await page.waitForURL((url) => url.pathname.startsWith("/decks/") && url.pathname !== from);
  await expect(page.locator(".deck-title")).toContainText("The copy");
  return new URL(page.url()).pathname.split("/").pop();
}

export async function openFromDecks(page, deck) {
  await page.locator(".deck-card", { hasText: deck.name }).locator(".deck-card-art").click();
  await shown(page, deck);
}

// B, then A: the edit or request is made in A and Back leads to B. Opening a deck from
// its tile shows a toast of its own, which would replace the one under test.
export async function openBothDecks(page, a = A) {
  await page.goto("/");
  await waitForAppReady(page);
  await seedLocalDecks(page, [a, B]);
  await page.reload();
  await waitForAppReady(page);
  await dismissColdStart(page);
  await openFromDecks(page, B);
  await navigateToTab(page, "Decks");
  await openFromDecks(page, a);
}

// Back or forward (`how`) until `deck` is open.
export async function step(page, deck, how) {
  for (let i = 0; i < 5 && !atDeck(page, deck); i += 1) await page[how]();
  await shown(page, deck);
}
