// An answer can arrive after the open deck has changed. It used to land on whichever deck
// was open: cards, a whole import, a chat, or another deck's analysis. Each test holds the
// answer, changes the deck, lets it through, and checks both decks.
//
// There are two kinds of change. Back and Forward leave the deck page. Cloning keeps the
// page and changes the deck under it, which is how a late result could be saved to it.
import { test, expect } from "./fixtures/test-base.js";
import { addCardField, deckMenuAction, openDeckSection, openChangeList, pasteNewDeck, waitForAppReady } from "./fixtures/helpers.js";
import { A, B, clone, hold, inGrid, openBothDecks, step, stored } from "./fixtures/two-decks.js";
import { TEST_COMMANDER } from "./fixtures/test-data.js";

test.skip(({ isMobile }) => isMobile, "the same code on both; a phone's Ask covers the deck");

const toast = (page) => page.locator(".toast");
const EMPTY_A = { ...A, decklist_text: "" };

// B is never edited here, so an unsaved mark or a draft of it is a wrong-deck write.
async function expectUntouchedB(page) {
  await expect(page.locator(".deck-title")).toContainText(B.name);
  await expect(inGrid(page, "Lightning Bolt").first()).toBeAttached();
  await expect(page.locator(".deck-unsaved:visible")).toHaveCount(0);
  expect(await stored(page, `mtgweb:draft:${B.id}`)).toBeNull();
  const saved = (await stored(page, "mtgweb:decks")).find((d) => d.id === B.id);
  expect(saved).toMatchObject({ name: B.name, decklist_text: B.decklist_text });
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

  const importWindow = (page) => page.getByRole("dialog", { name: "Import cards" });
  const WAYS = [
    ["Escape", (page) => page.keyboard.press("Escape")],
    ["Close", (page) => importWindow(page).getByRole("button", { name: "Close" }).click()],
    ["Cancel", (page) => importWindow(page).getByRole("button", { name: "Cancel" }).click()],
    ["a click outside", (page) => page.locator(".icm-overlay").click({ position: { x: 5, y: 5 } })],
    ["Back", (page) => page.goBack()],
  ];
  for (const [kind, a] of [["an empty deck", EMPTY_A], ["a deck with cards", A]]) {
    for (const [way, close] of WAYS) {
      test(`into ${kind} changes nothing once ${way} has closed its window`, async ({ page }) => {
        await openBothDecks(page, a);
        const importing = await startImport(page);
        await close(page);
        await expect(importWindow(page)).toHaveCount(0);
        await importing.release();
        await expect(prompt(page)).toHaveCount(0);
        await expect(page.locator(".upr-panel")).toHaveCount(0);
        await expect(page.locator(".deck-title")).toContainText(a.name);
        await expect(page.locator(".deck-unsaved:visible")).toHaveCount(0);
        expect(await stored(page, `mtgweb:draft:${a.id}`)).toBeNull();
        const saved = (await stored(page, "mtgweb:decks")).find((d) => d.id === a.id);
        expect(saved).toMatchObject({ name: a.name, decklist_text: a.decklist_text });
      });
    }
  }

  test("that was cancelled leaves a window opened since alone, and that one still imports", async ({ page }) => {
    await openBothDecks(page);
    const importing = await startImport(page);
    await page.keyboard.press("Escape");
    await deckMenuAction(page, "Import cards");
    await page.locator('.icm-tabs [role="tab"]', { hasText: "From URL" }).click();
    await page.getByLabel("Deck URL").fill("https://archidekt.com/decks/67890");
    await importing.release();
    await expect(page.getByLabel("Deck URL")).toHaveValue("https://archidekt.com/decks/67890");
    await expect(prompt(page)).toHaveCount(0);
    await page.locator(".icm-foot button.primary").click();
    await expect(prompt(page)).toContainText("Replace this deck?");
    await expect(importWindow(page)).toHaveCount(0);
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

  async function ask(page, a = A) {
    await openBothDecks(page, a);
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

  const clear = (page) => panel(page).getByRole("button", { name: "Clear" }).click();

  for (const [kind, events] of [["reply", OK], ["failure", [{ status: "error", message: "AI is down" }]]]) {
    test(`a ${kind} that arrives after Clear is not shown or saved, and the next one is`, async ({ page }) => {
      const reply = await holdReply(page, events);
      await ask(page);
      await clear(page);
      await reply();
      await expect(panel(page)).not.toContainText("A question");
      await expect(panel(page)).not.toContainText(/A answer|AI is down/);
      expect(await stored(page, chatOf(A))).toBeNull();
      await page.getByRole("textbox", { name: "Your question" }).fill("Next question");
      await page.keyboard.press("Enter");
      await expect(panel(page)).toContainText(kind === "reply" ? "A answer" : "AI is down");
      expect(texts(await stored(page, chatOf(A)))[0]).toBe("Next question");
    });
  }

  // The other deck's chat is open when the reply lands, so nothing tidies up a wrong save.
  test("a reply that arrives after Clear and a deck change is not saved", async ({ page }) => {
    const reply = await holdReply(page, OK);
    await ask(page);
    await clear(page);
    await step(page, B, "goBack");
    await reply();
    expect(await stored(page, chatOf(A))).toBeNull();
    expect(texts(await stored(page, chatOf(B)))).toEqual(["B question", "B answer"]);
  });

  test("a reply is dropped when its chat is cleared after leaving and coming back", async ({ page }) => {
    const reply = await holdReply(page, OK);
    await ask(page);
    await step(page, B, "goBack");
    await step(page, A, "goForward");
    await expect(panel(page)).toContainText("A question");
    await clear(page);
    await reply();
    await expect(panel(page)).not.toContainText("A answer");
    expect(await stored(page, chatOf(A))).toBeNull();
  });

  test("clearing another deck's chat keeps the reply", async ({ page }) => {
    const reply = await holdReply(page, OK);
    await ask(page);
    await step(page, B, "goBack");
    await expect(panel(page)).toContainText("B answer");
    await clear(page);
    await reply();
    expect(await stored(page, chatOf(B))).toBeNull();
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "A answer"]);
  });

  test("a stream refused after Clear is not asked again through the backup", async ({ page }) => {
    let open;
    const gate = new Promise((r) => { open = r; });
    let backups = 0;
    await page.route("**/api/planeswalker/chat", (route) => { backups += 1; return route.fulfill({ json: { response: "A answer" } }); });
    await page.route(STREAM, async (route) => { await gate; await route.fulfill({ status: 404, json: { detail: "Not found" } }); });
    await ask(page);
    await clear(page);
    const refused = page.waitForResponse(STREAM);
    open();
    await (await refused).finished();
    await page.waitForTimeout(500); // a backup call needs a moment to show
    expect(backups).toBe(0);
    await expect(panel(page)).not.toContainText("A answer");
  });

  for (const [button, where] of [["Load into deck", "the deck"], ["Add to Considering", "Considering"]]) {
    const names = ["Opt", "Ponder", "Brainstorm", "Preordain", "Fire // Ice", "Thoughtseize", "Path to Exile", "Llanowar Elves", "Birds of Paradise", "Island"];
    const press = (page) => panel(page).getByRole("button", { name: button, exact: true }).click();
    const draft = async (page) => (await stored(page, `mtgweb:draft:${A.id}`))?.decklist_text || "";
    const copies = async (page, name) => (await draft(page)).split("\n").filter((l) => l === `1 ${name}`).length;
    const start = async (page, a = A, list = names) => {
      const reply = await holdReply(page, [{ status: "done", text: list.map((n) => `1 ${n}`).join("\n") }]);
      await ask(page, a);
      await reply();
      const check = await hold(page, "**/api/deck/validate-cards",
        () => ({ results: list.map((n) => ({ input: n, name: n, status: "ok" })) }));
      await press(page);
      await expect.poll(check.calls).toBe(1);
      return check;
    };
    // A card added by hand while the check waits. Its own check is answered at once.
    const addByHand = async (page, name) => {
      const checked = page.waitForResponse("**/api/deck/validate-cards");
      await addCardField(page).fill(name);
      await addCardField(page).press("Enter");
      await (await checked).finished();
      await expect.poll(() => copies(page, name)).toBe(1);
    };

    // "Fire" is one face of "Fire // Ice", the name the check gives back.
    for (const [typed, card] of [["Opt", "Opt"], ["Fire", "Fire // Ice"]]) {
      test(`"${button}" skips ${card}, added by hand as ${typed} during the check`, async ({ page }) => {
        const check = await start(page);
        await addByHand(page, typed);
        await check.release();
        await expect(toast(page)).toContainText(`Added 9 to ${where} (1 skipped`);
        await expect.poll(() => draft(page)).toContain("1 Thoughtseize");
        expect(await copies(page, card)).toBe(typed === card ? 1 : 0);
      });
    }

    test(`"${button}" skips a card made the commander during the check`, async ({ page }) => {
      const check = await start(page, { ...A, decklist_text: "1 Sol Ring\n1 Command Tower" }, [TEST_COMMANDER, ...names.slice(1)]);
      await addByHand(page, TEST_COMMANDER);
      await inGrid(page, "Atraxa").first().click();
      await page.getByRole("button", { name: "Make commander" }).click();
      await expect.poll(() => draft(page)).toMatch(/^Commander\n1 Atraxa/);
      await check.release();
      await expect(toast(page)).toContainText(`Added 9 to ${where} (1 skipped`);
      await expect.poll(() => draft(page)).toContain("1 Thoughtseize");
      expect(await copies(page, TEST_COMMANDER)).toBe(1);
    });

    // The second press's check is answered first, so the first press finds them all there.
    test(`"${button}" pressed twice adds each card once`, async ({ page }) => {
      const check = await start(page);
      await press(page);
      await expect(toast(page)).toContainText(`Added 10 to ${where}`);
      await check.release();
      await expect(toast(page)).toContainText(`Added 0 to ${where} (10 skipped`);
      expect(await copies(page, "Thoughtseize")).toBe(1);
    });

    // The server allows more copies of a basic, so one already there at the press is no reason to skip it.
    test(`"${button}" still adds a basic land the deck already had`, async ({ page }) => {
      const check = await start(page, { ...A, decklist_text: `${A.decklist_text}\n1 Island` });
      await check.release();
      await expect(toast(page)).toContainText(`Added 10 to ${where}`);
      await expect.poll(() => copies(page, "Island")).toBe(2);
    });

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

  // Presses `button` on a reply listing ten cards, each checked as `canon` names it.
  // Returns the draft, once the adds are in it.
  async function addTen(page, button, names, a = A, canon = (n) => n) {
    const reply = await holdReply(page, [{ status: "done", text: names.map((n) => `1 ${n}`).join("\n") }]);
    await page.route("**/api/deck/validate-cards", (route) => route.fulfill({
      json: { results: names.map((n) => ({ input: n, name: canon(n), status: "ok" })) },
    }));
    await ask(page, a);
    await reply();
    await panel(page).getByRole("button", { name: button, exact: true }).click();
    const draft = async () => (await stored(page, `mtgweb:draft:${A.id}`))?.decklist_text || "";
    await expect.poll(draft).toContain("1 Thoughtseize");
    return draft();
  }
  const TEN = ["Opt", "Ponder", "Brainstorm", "Preordain", "Duress", "Thoughtseize", "Path to Exile", "Llanowar Elves", "Birds of Paradise", "Negate"];
  const OPT_CONSIDERED = { ...A, decklist_text: `${A.decklist_text}\nMaybeboard\n1 Opt (XLN) 65` };

  test("\"Add to Considering\" counts a card already there, printing and all, as skipped", async ({ page }) => {
    const draft = await addTen(page, "Add to Considering", TEN, OPT_CONSIDERED);
    await expect(toast(page)).toContainText("Added 9 to Considering (1 skipped: in deck or Considering");
    expect(draft.match(/\d+ Opt\b/g)).toHaveLength(1);
  });

  test("\"Load into deck\" still adds a card that is only in Considering", async ({ page }) => {
    const draft = await addTen(page, "Load into deck", TEN, OPT_CONSIDERED);
    await expect(toast(page)).toContainText("Added 10 to the deck");
    expect(draft.match(/\d+ Opt\b/g)).toHaveLength(2);
  });

  for (const [button, where] of [["Load into deck", "the deck"], ["Add to Considering", "Considering"]]) {
    test(`"${button}" adds a card named by both its faces once`, async ({ page }) => {
      const names = ["Fire", "Ice", ...TEN.slice(2)];
      const draft = await addTen(page, button, names, A, (n) => (n === "Fire" || n === "Ice" ? "Fire // Ice" : n));
      await expect(toast(page)).toContainText(`Added 9 to ${where} (1 skipped`);
      expect(draft.split("\n").filter((l) => l === "1 Fire // Ice")).toHaveLength(1);
    });
  }
});

// 97 Sol Rings, Command Tower and the commander are 99, so one more card completes it.
test("the Playtest pop-up only opens the deck it was shown for", async ({ page }) => {
  await openBothDecks(page, { ...A, decklist_text: `Commander\n1 ${TEST_COMMANDER}\n\nDeck\n97 Sol Ring\n1 Command Tower` });
  await addCardField(page).fill("Opt");
  await addCardField(page).press("Enter");
  const play = page.locator(".toast .toast-action", { hasText: "Playtest" });
  await expect(play).toBeVisible();
  await play.focus(); // stops its clock while the decks switch
  await step(page, B, "goBack");
  await play.click();
  await expect(toast(page)).toContainText("That deck isn't open, so Playtest didn't start.");
  await expect(page.getByRole("heading", { level: 1, name: "Playtest" })).toHaveCount(0);
  await expectUntouchedB(page);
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

  // Checked on the clone's own page: Fill gaps isn't saved, so it would only show there.
  // What a review saves is checked in paid-answers.spec.js.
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
