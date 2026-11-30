// An answer can arrive after the open deck has changed. It used to land on whichever deck
// was open: cards, a whole import, a chat, or another deck's analysis. Each test holds the
// answer, changes the deck, lets it through, and checks both decks.
//
// There are two kinds of change. Back and Forward leave the deck page. Cloning keeps the
// page and changes the deck under it, which is how a late result could be saved to it.
import { test, expect } from "./fixtures/test-base.js";
import { deckMenuAction, openDeckSection, openChangeList, pasteNewDeck, waitForAppReady } from "./fixtures/helpers.js";
import { A, B, inGrid, openBothDecks, step, stored } from "./fixtures/two-decks.js";
import { TEST_COMMANDER } from "./fixtures/test-data.js";

test.skip(({ isMobile }) => isMobile, "the same code on both; a phone's Ask covers the deck");

const toast = (page) => page.locator(".toast");
const EMPTY_A = { ...A, decklist_text: "" };

// Holds the first request to `url` until `release()`. Later ones go straight through.
// `answer(n)` is the nth request's JSON, or the shared mock answers.
async function hold(page, url, answer) {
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

// B is never edited here, so an unsaved mark or a draft of it is a wrong-deck write.
async function expectUntouchedB(page) {
  await expect(page.locator(".deck-title")).toContainText(B.name);
  await expect(inGrid(page, "Lightning Bolt").first()).toBeAttached();
  await expect(page.locator(".deck-unsaved:visible")).toHaveCount(0);
  expect(await stored(page, `mtgweb:draft:${B.id}`)).toBeNull();
  const saved = (await stored(page, "mtgweb:decks")).find((d) => d.id === B.id);
  expect(saved).toMatchObject({ name: B.name, decklist_text: B.decklist_text });
}

// Copies the open deck. Returns the copy's id, once it is the open deck.
async function clone(page) {
  const from = new URL(page.url()).pathname;
  page.once("dialog", (d) => d.accept("The copy"));
  await deckMenuAction(page, "Clone deck");
  await page.waitForURL((url) => url.pathname.startsWith("/decks/") && url.pathname !== from);
  await expect(page.locator(".deck-title")).toContainText("The copy");
  return new URL(page.url()).pathname.split("/").pop();
}

test.describe("a link import", () => {
  const LEFT = "You left that deck before the import arrived, so nothing was imported.";
  const prompt = (page) => page.locator(".icm-confirm");

  async function startImport(page) {
    const importing = await hold(page, "**/api/deck/import-url");
    await deckMenuAction(page, "Import cards");
    await page.locator('.icm-tabs [role="tab"]', { hasText: "From URL" }).click();
    await page.getByLabel("Deck URL").fill("https://archidekt.com/decks/12345");
    await page.locator(".icm-foot button.primary").click();
    await expect.poll(importing.calls).toBe(1);
    return importing;
  }

  for (const [kind, a] of [["an empty deck", EMPTY_A], ["a deck with cards", A]]) {
    test(`into ${kind} changes nothing on another deck`, async ({ page }) => {
      await openBothDecks(page, a);
      const importing = await startImport(page);
      await step(page, B, "goBack");
      await importing.release();
      await expect(toast(page)).toContainText(LEFT);
      await expect(prompt(page)).toHaveCount(0);
      await expectUntouchedB(page);
    });

    test(`into ${kind} changes nothing after leaving and coming back`, async ({ page }) => {
      await openBothDecks(page, a);
      const importing = await startImport(page);
      await step(page, B, "goBack");
      await step(page, a, "goForward");
      await importing.release();
      await expect(toast(page)).toContainText(LEFT);
      await expect(prompt(page)).toHaveCount(0);
      await expect(page.locator(".deck-title")).toContainText(a.name);
      await expect(page.locator(".deck-unsaved:visible")).toHaveCount(0);
    });
  }

  test("changes nothing on a clone", async ({ page }) => {
    await openBothDecks(page);
    const importing = await startImport(page);
    await page.keyboard.press("Escape");
    await clone(page);
    await importing.release();
    await expect(toast(page)).toContainText(LEFT);
    await expect(prompt(page)).toHaveCount(0);
    await expect(page.locator(".deck-title")).toContainText("The copy");
  });

  test("still asks before replacing the deck it was started on", async ({ page }) => {
    await openBothDecks(page);
    const importing = await startImport(page);
    await importing.release();
    await expect(prompt(page)).toContainText("Replace this deck?");
    await prompt(page).locator("button", { hasText: "Replace deck" }).click();
    await expect(page.locator(".deck-title")).toContainText("Mock Import");
  });
});

test.describe("Considering suggestions", () => {
  const LEFT = "You left that deck before the suggestions arrived, so nothing was added.";
  const CHAT = "**/api/planeswalker/chat";
  const CHECK = "**/api/deck/validate-cards";
  const pile = (page) => page.locator(".considering-group, .stack-column-considering");
  const suggest = (page) => page.locator(".considering-zero button", { hasText: "Suggest cards" }).click();

  // Both waits: the AI's answer, then the check of its cards.
  async function holdSuggestions(page, held) {
    const answers = {
      [CHAT]: () => ({ response: "1 Opt — fits\n1 Ponder — fits" }),
      [CHECK]: () => ({ identity_source: "commander", results: ["Opt", "Ponder"].map((n) => ({ input: n, name: n, status: "ok" })) }),
    };
    for (const url of [CHAT, CHECK]) {
      if (url !== held) await page.route(url, (route) => route.fulfill({ json: answers[url]() }));
    }
    return hold(page, held, answers[held]);
  }

  for (const [wait, url] of [["the AI's answer", CHAT], ["the card check", CHECK]]) {
    test(`held at ${wait}, add nothing to another deck`, async ({ page }) => {
      await openBothDecks(page);
      const held = await holdSuggestions(page, url);
      await suggest(page);
      await expect.poll(held.calls).toBe(1);
      await step(page, B, "goBack");
      await held.release();
      await expect(toast(page)).toContainText(LEFT);
      await expect(pile(page)).toHaveCount(0);
      await expectUntouchedB(page);
    });
  }

  test("add nothing after leaving and coming back", async ({ page }) => {
    await openBothDecks(page);
    const held = await holdSuggestions(page, CHAT);
    await suggest(page);
    await expect.poll(held.calls).toBe(1);
    await step(page, B, "goBack");
    await step(page, A, "goForward");
    await held.release();
    await expect(toast(page)).toContainText(LEFT);
    await expect(pile(page)).toHaveCount(0);
  });

  test("end only their own deck's loading state", async ({ page }) => {
    await openBothDecks(page);
    const held = await holdSuggestions(page, CHAT);
    await suggest(page);
    await expect.poll(held.calls).toBe(1);
    await clone(page);
    await expect(page.locator(".considering-zero button", { hasText: "Suggest cards" })).toBeEnabled();
    await held.release();
    await expect(toast(page)).toContainText(LEFT);
    await expect(pile(page)).toHaveCount(0);
  });
});

test.describe("Ask", () => {
  const STREAM = "**/api/planeswalker/chat/stream";
  const chatOf = (deck) => `mtgweb:pwchat:${deck.id}`;
  const B_CHAT = [{ role: "user", content: "B question" }, { role: "assistant", content: "B answer" }];
  const panel = (page) => page.locator(".ask-panel");
  const texts = (chat) => (chat || []).map((m) => m.content);

  // The stream holds its first reply, then sends `events`.
  async function holdReply(page, events) {
    let open;
    const gate = new Promise((r) => { open = r; });
    await page.route(STREAM, async (route) => {
      await gate;
      await route.fulfill({
        status: 200, contentType: "text/event-stream",
        body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
      });
    });
    return async () => {
      const answered = page.waitForResponse(STREAM);
      open();
      await (await answered).finished();
      await page.waitForTimeout(300);
    };
  }

  async function ask(page) {
    await openBothDecks(page);
    await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [chatOf(B), B_CHAT]);
    await page.getByRole("button", { name: "Ask", exact: true }).filter({ visible: true }).click();
    await page.getByRole("textbox", { name: "Your question" }).fill("A question");
    const sent = page.waitForRequest(STREAM);
    await page.keyboard.press("Enter");
    await sent;
  }

  const OK = [{ status: "streaming", text: "A an" }, { status: "streaming", text: "swer" }, { status: "done", text: "A answer" }];

  test("a late reply is saved to its own chat, and the other deck's chat is untouched", async ({ page }) => {
    const reply = await holdReply(page, OK);
    await ask(page);
    // The question is saved at once, before any reply.
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question"]);
    await step(page, B, "goBack");
    await expect(panel(page)).toContainText("B answer");
    await reply();
    await expect(panel(page)).toContainText("B answer");
    await expect(panel(page)).not.toContainText("A answer");
    expect(texts(await stored(page, chatOf(B)))).toEqual(["B question", "B answer"]);
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "A answer"]);
    await expectUntouchedB(page);
    // And it is there on the way back.
    await step(page, A, "goForward");
    await expect(panel(page)).toContainText("A answer");
    await expect(panel(page)).not.toContainText("B answer");
  });

  test("a late failure is saved to its own chat too", async ({ page }) => {
    const reply = await holdReply(page, [{ status: "error", message: "AI is down" }]);
    await ask(page);
    await step(page, B, "goBack");
    await reply();
    await expect(panel(page)).not.toContainText("AI is down");
    expect(texts(await stored(page, chatOf(B)))).toEqual(["B question", "B answer"]);
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "Error: AI is down"]);
  });

  test("a reply shows in its chat after leaving and coming back", async ({ page }) => {
    const reply = await holdReply(page, OK);
    await ask(page);
    await step(page, B, "goBack");
    await step(page, A, "goForward");
    await expect(panel(page)).toContainText("A question");
    await reply();
    await expect(panel(page)).toContainText("A answer");
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "A answer"]);
    expect(texts(await stored(page, chatOf(B)))).toEqual(["B question", "B answer"]);
  });

  for (const [button, where] of [["Load into deck", "the deck"], ["Add to Considering", "Considering"]]) {
    const names = ["Opt", "Ponder", "Brainstorm", "Preordain", "Duress", "Thoughtseize", "Path to Exile", "Llanowar Elves", "Birds of Paradise", "Negate"];
    const start = async (page) => {
      const reply = await holdReply(page, [{ status: "done", text: names.map((n) => `1 ${n}`).join("\n") }]);
      await ask(page);
      await reply();
      const check = await hold(page, "**/api/deck/validate-cards",
        () => ({ results: names.map((n) => ({ input: n, name: n, status: "ok" })) }));
      await panel(page).getByRole("button", { name: button, exact: true }).click();
      await expect.poll(check.calls).toBe(1);
      return check;
    };

    test(`"${button}" adds nothing to another deck`, async ({ page }) => {
      const check = await start(page);
      await step(page, B, "goBack");
      await check.release();
      await expect(toast(page)).toContainText("You switched decks before the cards were checked, so nothing was added.");
      await expectUntouchedB(page);
    });

    test(`"${button}" still adds to its own deck`, async ({ page }) => {
      const check = await start(page);
      await check.release();
      await expect(toast(page)).toContainText(`Added 10 to ${where}`);
      await expect.poll(async () => (await stored(page, `mtgweb:draft:${A.id}`))?.decklist_text).toContain("Thoughtseize");
    });
  }
});

test.describe("a late result", () => {
  const panels = async (page, id) => (await stored(page, `mtgweb:insights:${id}`))?.panels || {};
  const stats = (page) => page.getByRole("tabpanel", { name: "Stats", exact: true });
  const openCombos = async (page) => {
    await openDeckSection(page, "Stats");
    await stats(page).locator(".insp-tab", { hasText: "Combos" }).click();
  };

  // The clone has the same cards, so only its own request can give it an analysis.
  test("an analysis is not saved to a clone, which gets its own", async ({ page }) => {
    const analysis = await hold(page, "**/api/deck/analyze", (n) => ({
      format: "commander", total_cards: 11, stats: { avg_cmc: n }, mana: {},
      legality: { overall_status: "PASS", violations: {} }, bracket: { bracket: 2 }, breakdown: {},
    }));
    await openBothDecks(page);
    // B's analysis is the first request or never sent, so wait for one from A's page.
    await expect.poll(analysis.calls, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
    const before = analysis.calls();
    const copy = await clone(page);
    await expect.poll(analysis.calls, { timeout: 10000 }).toBe(before + 1);
    await expect.poll(async () => (await panels(page, copy)).result?.data.stats.avg_cmc).toBe(before + 1);
    await analysis.release();
    expect((await panels(page, copy)).result.data.stats.avg_cmc).toBe(before + 1);
  });

  for (const [name, key, url, start] of [
    ["Combos", "combos", "**/api/deck/combos", openCombos],
    ["For this commander", "recs", "**/api/deck/recommend", (page) => openDeckSection(page, "Improve")],
    ["Cheaper swaps", "budgetSwaps", "**/api/deck/budget-swaps", async (page) => {
      await openDeckSection(page, "Improve");
      await openChangeList(page, "Cheaper swaps");
    }],
  ]) {
    test(`${name} is not saved to a clone`, async ({ page }) => {
      await openBothDecks(page);
      const answer = await hold(page, url);
      await start(page);
      await expect.poll(answer.calls).toBe(1);
      const copy = await clone(page);
      await answer.release();
      expect((await panels(page, copy))[key]).toBeUndefined();
    });
  }

  for (const [name, key, url, start, section] of [
    ["Combos", "combos", "**/api/deck/combos", openCombos, "Stats"],
    ["For this commander", "recs", "**/api/deck/recommend", (page) => openDeckSection(page, "Improve"), "Improve"],
  ]) {
    test(`${name} for the first deck does not end the clone's own loading`, async ({ page }) => {
      await openBothDecks(page);
      const first = await hold(page, url);
      await start(page);
      await expect.poll(first.calls).toBe(1);
      const copy = await clone(page);
      let second;
      const secondGate = new Promise((r) => { second = r; });
      await page.route(url, async (route) => { await secondGate; await route.fallback(); });
      await start(page);
      const loading = page.getByRole("tabpanel", { name: section, exact: true }).locator(".insp-body .loading-indicator");
      await expect(loading).toBeVisible();
      await first.release();
      await expect(loading).toBeVisible();
      second();
      await expect(loading).toHaveCount(0);
      await expect.poll(async () => Boolean((await panels(page, copy))[key])).toBe(true);
    });
  }

  // Neither of these is saved, so the clone's own page is where a wrong one would show.
  test("Fill gaps is not shown on a clone", async ({ page }) => {
    await openBothDecks(page);
    const answer = await hold(page, "**/api/deck/fills");
    await openDeckSection(page, "Improve");
    await openChangeList(page, "Fill gaps");
    await expect.poll(answer.calls).toBe(1);
    await clone(page);
    await answer.release();
    await openDeckSection(page, "Improve");
    const fills = page.locator(".insp-sources").getByRole("button", { name: /^Fill gaps/ });
    await expect(fills).toHaveText("Fill gaps"); // no count until its own answer
  });

  test("an AI review is not shown on a clone, which can run its own", async ({ page }) => {
    await openBothDecks(page);
    const review = await hold(page, "**/api/deck/optimize");
    const run = page.locator(".insp-deep");
    await openDeckSection(page, "Improve");
    await openChangeList(page, "AI review");
    await run.click();
    await expect.poll(review.calls).toBe(1);
    await clone(page);
    await openDeckSection(page, "Improve");
    await openChangeList(page, "AI review");
    await expect(run).toBeVisible();
    await review.release();
    await expect(page.locator('.opt-card[data-source="optimize"]')).toHaveCount(0);
    await run.click();
    await expect.poll(review.calls).toBe(2);
    await expect(page.locator('.opt-card[data-source="optimize"]')).not.toHaveCount(0);
  });

  test("card ratings are not saved to a clone", async ({ page }) => {
    await page.goto("/");
    await waitForAppReady(page);
    await pasteNewDeck(page, `Commander\n1 ${TEST_COMMANDER}\n\nDeck\n1 Sol Ring\n1 Counterspell\n1 Cultivate`);
    const ratings = await hold(page, "**/api/deck/ai/explain");
    const guide = page.locator(".upr-panel");
    await guide.locator(".icm-foot button", { hasText: "Continue" }).click();
    await guide.locator(".insp-deep").click();
    await expect.poll(ratings.calls).toBe(1);
    await guide.locator(".icm-close").click();
    await expect(guide).toHaveCount(0);
    const copy = await clone(page);
    await ratings.release();
    expect((await panels(page, copy)).ratings).toBeUndefined();
  });
});
