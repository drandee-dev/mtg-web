// A toast outlives a deck switch. Its Undo used to edit whichever deck was open when it
// was clicked; now it only ever touches the deck the edit was made in. Each kind of Undo
// gets its own test: they share a guard, not a call site.
import { test, expect } from "./fixtures/test-base.js";
import { navigateToTab, deckMenuAction, openDeckSection, addCardField } from "./fixtures/helpers.js";
import { A, B, inGrid, openBothDecks, shown, step, stored } from "./fixtures/two-decks.js";

const REFUSED = "That change was in another deck, so nothing was undone.";
const undo = (page) => page.locator(".toast .toast-action", { hasText: "Undo" });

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

test("an applied suggestion, on a jump straight to the other deck", async ({ page }) => {
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  const bolt = page.locator('.opt-card[data-source="rec"]', { hasText: "Lightning Bolt" });
  await bolt.locator(".chg-apply").click();
  await hold(page);
  await page.evaluate(() => window.history.go(-2));
  await page.waitForURL((url) => url.pathname === `/decks/${B.id}`);
  await shown(page, B);
  await expectRefused(page);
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
