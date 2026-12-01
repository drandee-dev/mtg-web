// What Undo still left behind (open items b to f): the row's applied mark and its pin
// after leaving the deck page, the skips an apply added on its own, and a double click.
import { test, expect } from "./fixtures/test-base.js";
import { navigateToTab, openNewDeck, openDeckSection, openChangeList, runAiReview, addCardField } from "./fixtures/helpers.js";
import { A, openBothDecks, openFromDecks, stored, step } from "./fixtures/two-decks.js";

const INSIGHTS = `mtgweb:insights:${A.id}`;
const LOG = `mtgweb:optlog:${A.id}`;
const toastUndo = (page) => page.locator(".toast .toast-action", { hasText: "Undo" });
const rec = (page, name) => page.locator('.opt-card[data-source="rec"]', { hasText: name });
const power = (page) => page.locator('.opt-card[data-source="optimize"]');
const skippedNote = (page) => page.locator(".insp-note-skipped");
const log = (page) => page.locator(".opt-log");

const dismissed = async (page) => (await stored(page, INSIGHTS))?.dismissed || [];
const pins = async (page) => (await stored(page, INSIGHTS))?.pinned || [];
const skips = async (page) => ((await stored(page, LOG)) || [])
  .filter((e) => e.action === "skip").map((e) => `${e.cut} > ${e.add}`).sort();
// Lines for one card in the open deck's text, as last kept (its draft).
const lines = async (page, name) => ((await stored(page, `mtgweb:draft:${A.id}`))?.decklist_text || A.decklist_text)
  .split("\n").filter((l) => l.endsWith(` ${name}`)).length;

// Focus on the Undo stops its clock.
async function hold(page) {
  await expect(toastUndo(page)).toBeVisible();
  await toastUndo(page).focus();
}

async function openLog(page) {
  if (!(await log(page).getAttribute("open").then((v) => v !== null))) await log(page).locator(".opt-log-summary").click();
}
async function logUndo(page, text) {
  await openLog(page);
  await log(page).locator(".opt-log-row", { hasText: text }).locator(".opt-undo").click();
}

const SWAP = {
  action: "swap", cut: "Cultivate", add: "Lightning Bolt", reason: "Cheap interaction.", category: "Removal", impact: "high",
  cheaper: { name: "Malakir Rebirth", price_usd: 1.1, reason: "Half the price." },
};
async function aiAnswers(page, changes, sent = []) {
  await page.route("**/api/deck/optimize", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { error: false, assessment: "x", changes, model: "mock" } });
  });
}
async function budgetAnswers(page, card, alternative) {
  await page.route("**/api/deck/budget-swaps", (route) => route.fulfill({
    json: { v: 3, ranked_by: "commander", total_savings: 1, swaps: [{ card, price: 20, alternative: { name: alternative, price: 1 } }] },
  }));
}
const applyBudget = (page) => page.locator('.opt-card[data-source="upgrade"] .chg-apply').click();

// --- (b) the toast's Undo after leaving the deck page ---

async function applyPinnedRec(page) {
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  await page.getByRole("button", { name: "Pin Lightning Bolt", exact: true }).click();
  await rec(page, "Lightning Bolt").locator(".chg-apply").click();
  await expect(rec(page, "Lightning Bolt")).toHaveCount(0);
  await hold(page);
}

async function expectRowAndPinBack(page) {
  await expect(rec(page, "Lightning Bolt")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Unpin Lightning Bolt", exact: true })).toBeVisible();
  await expect(log(page)).toHaveCount(0);
  await expect.poll(() => pins(page)).toEqual(["Lightning Bolt"]);
  expect((await stored(page, INSIGHTS)).insightDecided).toEqual({});
}

test("b: Undo after leaving and coming back returns the row and its pin", async ({ page }) => {
  await applyPinnedRec(page);
  await navigateToTab(page, "Decks");
  // Back, not the deck's tile: opening from a tile shows a toast that would replace this one.
  await step(page, A, "goBack");
  await openDeckSection(page, "Improve");
  await toastUndo(page).click();
  await expect(page.locator(".toast")).toContainText("Undid: Added Lightning Bolt");
  await expectRowAndPinBack(page);
  await expect.poll(() => lines(page, "Lightning Bolt")).toBe(0);
});

test("b: Undo pressed while still away is there on coming back", async ({ page }) => {
  await applyPinnedRec(page);
  await navigateToTab(page, "Decks");
  await toastUndo(page).click();
  await expect(page.locator(".toast")).toContainText("Undid: Added Lightning Bolt");
  await openFromDecks(page, A);
  await openDeckSection(page, "Improve");
  await expectRowAndPinBack(page);
});

// --- (c) the skip an apply of the cheaper pick added ---

async function openReview(page, changes, sent) {
  await aiAnswers(page, changes, sent);
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  await runAiReview(page);
  await expect(power(page)).toHaveCount(changes.length);
}
const applyCheaper = (page) => page.getByRole("button", { name: "Apply cheaper: Malakir Rebirth", exact: true }).click();
const skipChange = (page) => power(page).getByRole("button", { name: /^Skip/ }).click();
async function lookAgain(page) {
  await page.getByRole("button", { name: /^Look again/ }).click();
  await expect(power(page)).toHaveCount(1);
}

test("c: Undo of the cheaper pick forgets the skip it added, and the AI isn't told", async ({ page }) => {
  const sent = [];
  await openReview(page, [SWAP], sent);
  await applyCheaper(page);
  await expect.poll(() => skips(page)).toEqual(["Cultivate > Lightning Bolt"]);
  await logUndo(page, "Malakir Rebirth");
  await expect(power(page)).toHaveCount(1);
  expect(await skips(page)).toEqual([]);
  await lookAgain(page);
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].recent_changes || []).toEqual([]);
});

test("c: the toast's Undo after leaving forgets that skip too", async ({ page }) => {
  await openReview(page, [SWAP]);
  await applyCheaper(page);
  await hold(page);
  await navigateToTab(page, "Decks");
  await toastUndo(page).click();
  await expect.poll(() => skips(page)).toEqual([]);
  // Pressed with the page closed: the cut card is off the skipped list on coming back too.
  await openFromDecks(page, A);
  await openDeckSection(page, "Improve");
  await expect(rec(page, "Lightning Bolt")).toHaveCount(1);
  await expect(skippedNote(page)).toHaveCount(0);
  expect(await dismissed(page)).toEqual([]);
});

test("c: a skip he made before the apply stays, and so does the AI's text-only memory", async ({ page }) => {
  const sent = [];
  await openReview(page, [SWAP], sent);
  await skipChange(page);
  await lookAgain(page);
  await applyCheaper(page);
  await logUndo(page, "Malakir Rebirth");
  expect(await skips(page)).toEqual(["Cultivate > Lightning Bolt", "Cultivate > Malakir Rebirth"]);
  await lookAgain(page);
  await expect.poll(() => sent.length).toBe(3);
  expect(sent[2].recent_changes).toHaveLength(2);
  for (const line of sent[2].recent_changes) expect(line).toMatch(/^skip: Cultivate → [\w ]+$/);
});

test("c: a skip he made after the apply stays", async ({ page }) => {
  // An add with no cut, so the next review can offer the strongest card again.
  await openReview(page, [{ ...SWAP, action: "add", cut: null }]);
  await applyCheaper(page);
  await lookAgain(page);
  await skipChange(page);
  await logUndo(page, "Malakir Rebirth");
  expect(await skips(page)).toContain("null > Lightning Bolt");
});

// --- (d) the skip a swap put on the card it cut ---

test("d: Undo of a budget swap takes its cut card back off the skipped list", async ({ page }) => {
  await budgetAnswers(page, "Smothering Tithe", "Opt");
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  await openChangeList(page, "Cheaper swaps");
  await applyBudget(page);
  await expect.poll(() => dismissed(page)).toEqual(["Smothering Tithe"]);
  await logUndo(page, "Opt");
  await expect.poll(() => dismissed(page)).toEqual([]);
  await openChangeList(page, "For this commander");
  await expect(rec(page, "Lightning Bolt")).toHaveCount(1);
  await expect(skippedNote(page)).toHaveCount(0);
});

test("d: Undo of an AI swap does too, from the toast after leaving", async ({ page }) => {
  await openReview(page, [SWAP]);
  await power(page).locator(".chg-apply").click();
  await expect.poll(() => dismissed(page)).toEqual(["Cultivate"]);
  await hold(page);
  await navigateToTab(page, "Decks");
  await step(page, A, "goBack");
  await openDeckSection(page, "Improve");
  await expect(skippedNote(page)).toContainText("1 skipped");
  await toastUndo(page).click();
  await expect(skippedNote(page)).toHaveCount(0);
  await expect.poll(() => dismissed(page)).toEqual([]);
});

test("d: a card he skipped before the swap stays skipped", async ({ page }) => {
  await budgetAnswers(page, "Lightning Bolt", "Opt");
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  await rec(page, "Lightning Bolt").getByRole("button", { name: /^Skip/ }).click();
  await openDeckSection(page, "Cards");
  await addCardField(page).fill("Lightning Bolt");
  await addCardField(page).press("Enter");
  await openDeckSection(page, "Improve");
  await openChangeList(page, "Cheaper swaps");
  await applyBudget(page);
  await logUndo(page, "Opt");
  await expect.poll(() => lines(page, "Lightning Bolt")).toBe(1);
  expect(await dismissed(page)).toEqual(["Lightning Bolt"]);
});

// The toast holds the entry as it was when applied, so it is checked as well as the log.
for (const [from, press] of [
  ["the log", (page) => logUndo(page, "Opt")],
  ["the toast", (page) => toastUndo(page).click()],
]) {
  test(`d: a skip he made after the swap stays, undone from ${from}`, async ({ page }) => {
    await budgetAnswers(page, "Smothering Tithe", "Opt");
    await openBothDecks(page);
    await openDeckSection(page, "Improve");
    await openChangeList(page, "Cheaper swaps");
    await applyBudget(page);
    await openChangeList(page, "For this commander");
    await skippedNote(page).getByRole("button", { name: "Show again" }).click();
    await rec(page, "Smothering Tithe").getByRole("button", { name: /^Skip/ }).click();
    await press(page);
    await expect.poll(() => lines(page, "Smothering Tithe")).toBe(1);
    expect(await dismissed(page)).toEqual(["Smothering Tithe"]);
  });
}

test("d: the swap's Undo gives back the pin it took off the cut card", async ({ page }) => {
  await budgetAnswers(page, "Lightning Bolt", "Opt");
  await openBothDecks(page, { ...A, decklist_text: `${A.decklist_text}\n1 Lightning Bolt` });
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ v: 1, panels: {}, pinned: ["Lightning Bolt"] })), INSIGHTS);
  await page.reload();
  await openDeckSection(page, "Improve");
  await openChangeList(page, "Cheaper swaps");
  await applyBudget(page);
  await expect.poll(() => pins(page)).toEqual([]);
  await logUndo(page, "Opt");
  await expect.poll(() => pins(page)).toEqual(["Lightning Bolt"]);
  expect(await dismissed(page)).toEqual([]);
});

// Entries logged before this had no record of what the apply added: they undo as before.
test("an older log entry undoes its cards and leaves the skips alone", async ({ page }) => {
  await openBothDecks(page);
  await page.evaluate(([logKey, insights]) => {
    localStorage.setItem(logKey, JSON.stringify([{ id: "old-1", ts: 1, action: "swap", cut: "Opt", add: "Sol Ring" }]));
    localStorage.setItem(insights, JSON.stringify({ v: 1, panels: {}, dismissed: ["Opt"] }));
  }, [LOG, INSIGHTS]);
  await page.reload();
  await openDeckSection(page, "Improve");
  await logUndo(page, "Sol Ring");
  await expect.poll(() => lines(page, "Opt")).toBe(1);
  expect(await lines(page, "Sol Ring")).toBe(0);
  expect(await dismissed(page)).toEqual(["Opt"]);
});

// --- (e) the refusal's words ---

test("e: Undo after New deck says the deck isn't open", async ({ page }) => {
  await openBothDecks(page);
  await openDeckSection(page, "Improve");
  await rec(page, "Lightning Bolt").locator(".chg-apply").click();
  await hold(page);
  await openNewDeck(page);
  await toastUndo(page).click();
  await expect(page.locator(".toast")).toContainText("That deck isn't open, so nothing was undone.");
});

