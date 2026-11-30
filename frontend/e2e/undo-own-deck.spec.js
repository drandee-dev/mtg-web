// A toast outlives a deck switch. Its Undo used to edit whichever deck was open when it
// was clicked; now it only ever touches the deck the edit was made in. Each kind of Undo
// gets its own test: they share a guard, not a call site.
import { test, expect } from "./fixtures/test-base.js";
import {
  waitForAppReady, dismissColdStart, seedLocalDecks, navigateToTab, deckMenuAction,
  openDeckSection, addCardField,
} from "./fixtures/helpers.js";
import { TEST_DECK_STORAGE, TEST_COMMANDER } from "./fixtures/test-data.js";

const REFUSED = "That change was in another deck, so nothing was undone.";
const A = TEST_DECK_STORAGE;
// Holds the card most edits here add, so an Undo that reaches it shows. It is never
// edited, so any draft of it is a wrong-deck write.
const B = {
  id: "test-deck-2", name: "Other deck", format: "commander",
  decklist_text: `Commander\n1 ${TEST_COMMANDER}\n\nDeck\n1 Lightning Bolt\n1 Command Tower`,
};

const inGrid = (page, name) => page.locator(`.card-grid-container [aria-label*="${name}"]`);
const undo = (page) => page.locator(".toast .toast-action", { hasText: "Undo" });
const atDeck = (page, deck) => new URL(page.url()).pathname === `/decks/${deck.id}`;
const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key);

async function shown(page, deck) {
  await expect(page.locator(".deck-title")).toContainText(deck.name);
  await expect(inGrid(page, "Command Tower").first()).toBeAttached({ timeout: 10000 });
}

async function openFromDecks(page, deck) {
  await page.locator(".deck-card", { hasText: deck.name }).locator(".deck-card-art").click();
  await shown(page, deck);
}

// B, then A: the edit is made in A and Back leads to B. Opening a deck from its tile
// shows a toast of its own, which would replace the Undo.
async function openBothDecks(page, a = A) {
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

async function step(page, deck, how) {
  for (let i = 0; i < 5 && !atDeck(page, deck); i += 1) await page[how]();
  await shown(page, deck);
}

// Focus on the Undo stops its clock while the decks switch.
async function hold(page) {
  await expect(undo(page)).toBeVisible();
  await undo(page).focus();
}

async function expectRefused(page) {
  await undo(page).click();
  await expect(page.locator(".toast")).toContainText(REFUSED);
  await expect(inGrid(page, "Lightning Bolt").first()).toBeAttached();
  await expect(page.locator(".deck-unsaved:visible")).toHaveCount(0);
  expect(await stored(page, `mtgweb:draft:${B.id}`)).toBeNull();
}

// The server's answer on an added card; `until` holds it back.
async function warnAboutBolt(page, until) {
  await page.route("**/api/deck/validate-cards", async (route) => {
    await until;
    const { names } = route.request().postDataJSON();
    await route.fulfill({ json: { results: names.map((n) => ({ input: n, name: n, status: "off_color", reason: "Off color" })) } });
  });
}

async function quickAdd(page, name) {
  await addCardField(page).fill(name);
  await addCardField(page).press("Enter");
}

const warning = (page) => page.locator(".toast", { hasText: "Lightning Bolt: Off color" });

test("removing a card", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop card-modal flow");
  await openBothDecks(page);
  await inGrid(page, "Sol Ring").first().click();
  await page.locator(".cdm-panel button.btn-danger", { hasText: "Remove" }).click();
  await hold(page);
  await step(page, B, "goBack");
  await expectRefused(page);
  await expect(inGrid(page, "Sol Ring")).toHaveCount(0);
});

test("an added card's warning", async ({ page }) => {
  await warnAboutBolt(page);
  await openBothDecks(page);
  await quickAdd(page, "Lightning Bolt");
  await expect(warning(page)).toBeVisible();
  await hold(page);
  await step(page, B, "goBack");
  await expectRefused(page);
});

// The warning waits for the server, so it can first show on the other deck.
test("an added card's warning that arrives after the switch", async ({ page }) => {
  let answer;
  await warnAboutBolt(page, new Promise((r) => { answer = r; }));
  await openBothDecks(page);
  await quickAdd(page, "Lightning Bolt");
  await expect(inGrid(page, "Lightning Bolt").first()).toBeAttached();
  await step(page, B, "goBack");
  await expect(warning(page)).toHaveCount(0);
  answer();
  await expect(warning(page)).toBeVisible();
  await expectRefused(page);
});

test("a warning on a card added from Cards, arriving after the switch", async ({ page }) => {
  let answer;
  await warnAboutBolt(page, new Promise((r) => { answer = r; }));
  await openBothDecks(page);
  await navigateToTab(page, "Cards");
  await page.locator('input[placeholder="bolt"]').fill("bolt");
  await page.locator('input[placeholder="bolt"]').press("Enter");
  await page.locator(".results-table tbody tr", { hasText: "Lightning Bolt" })
    .getByRole("button", { name: /^Add to / }).click();
  await step(page, B, "goBack");
  answer();
  await expect(warning(page)).toBeVisible();
  await expectRefused(page);
});

test("a warning on a card moved out of Considering, arriving after the switch", async ({ page, isMobile }) => {
  test.skip(isMobile, "desktop card-modal flow");
  let answer;
  await warnAboutBolt(page, new Promise((r) => { answer = r; }));
  await openBothDecks(page, { ...A, decklist_text: `${A.decklist_text}\nMaybeboard\n1 Lightning Bolt` });
  const considering = page.locator(".considering-group, .stack-column-considering");
  await considering.locator('[aria-label*="Lightning Bolt"]').first().click();
  await page.getByRole("button", { name: "+ Add to deck" }).click();
  await expect(considering.locator('[aria-label*="Lightning Bolt"]')).toHaveCount(0);
  await step(page, B, "goBack");
  answer();
  await expect(warning(page)).toBeVisible();
  await expectRefused(page);
});

// A jump straight from one deck to the other keeps the deck page mounted, so the
// Undo could also have put this deck's pin on the other one.
test("an applied suggestion, with its pin, on a jump straight to the other deck", async ({ page }) => {
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  const bolt = page.locator('.opt-card[data-source="rec"]', { hasText: "Lightning Bolt" });
  await bolt.locator(".insp-pin").click();
  await bolt.locator(".chg-apply").click();
  await hold(page);
  await page.evaluate(() => window.history.go(-2));
  await page.waitForURL((url) => url.pathname === `/decks/${B.id}`);
  await shown(page, B);
  await expectRefused(page);
  expect((await stored(page, `mtgweb:insights:${B.id}`))?.pinned ?? []).toEqual([]);
});

test("discarded changes", async ({ page }) => {
  await openBothDecks(page);
  await quickAdd(page, "Opt");
  await expect(page.locator(".deck-unsaved:visible")).toHaveText("Unsaved");
  await deckMenuAction(page, "Discard changes");
  await hold(page);
  await step(page, B, "goBack");
  await expectRefused(page);
});

test("back on its own deck, Undo works", async ({ page }) => {
  await warnAboutBolt(page);
  await openBothDecks(page);
  await quickAdd(page, "Lightning Bolt");
  await expect(warning(page)).toBeVisible();
  await hold(page);
  await step(page, B, "goBack");
  await step(page, A, "goForward");
  await expect(inGrid(page, "Lightning Bolt").first()).toBeAttached();
  await undo(page).click();
  await expect(inGrid(page, "Lightning Bolt")).toHaveCount(0);
  expect(await stored(page, `mtgweb:draft:${B.id}`)).toBeNull();
});
