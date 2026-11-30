// Shared page helpers for E2E tests.
// Centralizes common actions so individual tests stay focused on assertions.
import { expect } from "@playwright/test";
import { TEST_COMMANDER } from "./test-data.js";

export async function waitForAppReady(page) {
  await page.waitForSelector(".app", { timeout: 15000 });
  // The app renders immediately now (no blocking overlay) — just wait for a tab panel
  await page.waitForSelector("main#main-content", { timeout: 15000 });
}

// Kept for spec compatibility: the blocking cold-start overlay was replaced by a
// non-blocking .server-banner, so there is nothing to dismiss — but if the banner
// is up (mock health not answered yet), wait briefly for it to clear.
export async function dismissColdStart(page) {
  const banner = page.locator(".server-banner");
  if (await banner.isVisible().catch(() => false)) {
    await banner.waitFor({ state: "hidden", timeout: 30000 }).catch(() => {});
  }
}

// The three places are links in the top bar (desktop) and the bottom bar
// (phone), under the same labels. The older names specs use still resolve.
// Rules is not a place since audit job 5.5, so asking for it throws.
const PLACE_LABELS = {
  "My Decks": "Decks",
  "Decks": "Decks",
  "Commanders": "Commanders",
  "Card Search": "Cards",
  "Cards": "Cards",
};

export async function navigateToTab(page, tabName) {
  const label = PLACE_LABELS[tabName];
  // The deck editor is not a place: reach it with openNewDeck, backToDeck, a
  // deck's tile or its address.
  if (!label) throw new Error(`No place called "${tabName}"`);
  await page.locator('nav[aria-label="Main"]:visible').getByRole("link", { name: label, exact: true }).click();
}

// "New deck" in whichever bar is showing: the New deck screen at /new.
export async function openNewDeck(page) {
  await page.locator(".gt-new:visible, .bn-new:visible").first().click();
}

// A door of the New deck screen, by its label.
export const newDeckDoor = (page, name) => page.locator(".nd-door", { hasText: name });

// A new deck from a pasted list: the "Paste or import" door. The deck opens
// saved, at its own address, with the upgrade guide over it.
// The deck page loads as its own chunk (audit job 5.10), so the app shell is up a
// moment before the deck is: wait until the deck address has settled, on the deck's
// header or on one of the panels that stand in for it ("Deck not found", a shared
// deck that didn't save, a deck list that didn't load).
export async function waitForDeckPage(page) {
  await page.locator(".dh-format, main .panel > h1, main .panel > h2").first().waitFor({ timeout: 15000 });
}

export async function pasteNewDeck(page, text) {
  await openNewDeck(page);
  await newDeckDoor(page, "Paste or import").click();
  await page.locator("#nd-paste").fill(text);
  await page.getByRole("button", { name: "Create the deck →" }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/decks/"));
  await waitForDeckPage(page);
}

// The same door's other half: a Moxfield or Archidekt link.
export async function importNewDeck(page, url = "https://archidekt.com/decks/12345") {
  await openNewDeck(page);
  await newDeckDoor(page, "Paste or import").click();
  await page.locator("#nd-url").fill(url);
  await page.getByRole("button", { name: "Import the deck →" }).click();
  await page.waitForURL((u) => u.pathname.startsWith("/decks/"));
  await waitForDeckPage(page);
}

// The commander door as far as its choice: "Build the 99" or "Start from scratch".
export async function pickNewDeckCommander(page, query = "atraxa", name = "Atraxa") {
  await openNewDeck(page);
  await page.locator("#gen-cmd").fill(query);
  await page.locator(".gen-candidate", { hasText: name }).click();
}

// From Cards, the link back to the deck the Add button adds to.
export async function backToDeck(page) {
  await page.locator(".cards-deck-back").click();
}

// Load a deck through the app's share-link mechanism (?deck=<base64>) so the deck
// view opens already populated — avoids the search/Edit-text UI dance. Uses the same
// UTF-8 base64 encoding the app produces for share URLs.
export async function loadSharedDeck(page, deckText, commander = "") {
  const header = commander ? `Commander\n1 ${commander}\n\nDeck\n` : "";
  const encoded = Buffer.from(`${header}${deckText}`, "utf8").toString("base64");
  const q = new URLSearchParams({ deck: encoded, fmt: "commander" });
  if (commander) q.set("cmd", commander);
  await page.goto(`/?${q.toString()}`);
  await waitForAppReady(page);
  await dismissColdStart(page);
  await waitForDeckPage(page);
}

// "Add a card by name" on the deck's strip (job 3.3), on every size.
export const addCardField = (page) => page.getByPlaceholder("Add a card by name");

// Set how the deck's cards are shown. Stacks/Grid/List is on the strip when
// it has room and inside the View button when not; Stack as and Group by are
// always inside View. A click on the strip closes an open View (outside
// click), so the switch is used before View is opened.
export async function setCardView(page, { mode, group, stackAs } = {}) {
  // The strip-or-View choice below reads visibility at once: let the deck page render.
  await waitForDeckPage(page);
  const panel = page.locator("#ct-view-panel");
  const openView = async () => {
    if (!(await panel.count())) await page.locator(".ct-view-btn").click();
  };
  if (mode) {
    const onStrip = page.locator(".ct-wide").getByRole("button", { name: mode, exact: true });
    if (await onStrip.isVisible()) await onStrip.click();
    else { await openView(); await panel.getByRole("button", { name: mode, exact: true }).click(); }
  }
  if (stackAs || group) await openView();
  if (stackAs) await panel.getByRole("button", { name: stackAs, exact: true }).click();
  if (group) await panel.getByLabel("Group cards by").selectOption(group);
  if (await panel.count()) {
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
  }
}

// Open one of the deck's sections (Cards, How to play, Improve, Stats) by its tab.
export async function openDeckSection(page, name) {
  await page.getByRole("tab", { name, exact: true }).click();
}

// A cold load of an address, as a bookmark or a second browser tab would make.
export async function openAddress(page, path) {
  await page.goto(path);
  await waitForAppReady(page);
  await dismissColdStart(page);
  if (path.startsWith("/decks/")) await waitForDeckPage(page);
}

// Open the deck view's ⋯ menu (the visible one for this viewport) and click an item.
export async function deckMenuAction(page, itemText) {
  await page.locator(".more-menu-btn:visible").first().click();
  await page.locator(`.more-menu-item:has-text("${itemText}")`).click();
}

// Strip a populated deck back to nothing by hand: clear the 99 via the text
// editor, then drop the commander from its card-detail modal. Desktop only.
export async function emptyDeckByHand(page) {
  await page.locator(".dh-actions .more-menu-btn").click();
  await page.locator(".more-menu-item", { hasText: "Edit as text" }).click();
  await page.locator(".deck-text-editor").fill("");
  await page.locator(`.card-grid-container [aria-label*="${TEST_COMMANDER.split(",")[0]}"]`).first().click();
  await page.locator(".cdm-actions button", { hasText: "Change commander" }).click();
  await expect(page.locator(".empty-deck")).toBeVisible();
}

// Desktop's header has a Playtest button; a phone keeps it in the ⋯ menu.
export async function openPlaytest(page) {
  const directBtn = page.locator('.dh-actions button:has-text("Playtest")');
  if (await directBtn.isVisible()) await directBtn.click();
  else await deckMenuAction(page, "Playtest");
  await page.locator('h1:has-text("Playtest")').waitFor({ timeout: 8000 });
}

// Suggested changes shows one list at a time (audit job 6.3): "For this
// commander", "Cheaper swaps" or "AI review". Opens the named one.
export async function openChangeList(page, name) {
  await page.locator(".insp-sources").getByRole("button", { name: new RegExp(`^${name}`) }).click();
}

// The one press that spends an AI call: open the AI review's list and run it.
export async function runAiReview(page) {
  await openChangeList(page, "AI review");
  await page.locator(".insp-deep").click();
}

export async function seedLocalDecks(page, decks) {
  await page.evaluate((d) => {
    localStorage.setItem("mtgweb:decks", JSON.stringify(d));
  }, decks);
}

export async function clearLocalStorage(page) {
  await page.evaluate(() => localStorage.clear());
}

export async function captureScreenshot(page) {
  await page.waitForTimeout(500); // let animations settle
  return page.screenshot({ fullPage: true, path: undefined });
}
