// A paid AI answer is bought once and kept. Leaving the deck page used to lose an answer
// still on its way, and let the same call start again on the way back. Each test holds the
// reply and counts the requests. Every reply is mocked.
import { test, expect } from "./fixtures/test-base.js";
import {
  addCardField, deckMenuAction, emptyDeckByHand, navigateToTab, openChangeList, openDeckSection,
  openPlaytest, pasteNewDeck, runAiReview, waitForAppReady,
} from "./fixtures/helpers.js";
import { A, B, clone, hold, openBothDecks, openFromDecks, shown, step, stored } from "./fixtures/two-decks.js";
import { TEST_COMMANDER, TEST_DECK_TEXT } from "./fixtures/test-data.js";

test.skip(({ isMobile }) => isMobile, "the same code on both; the guide and Back are driven on desktop");

const EXTRA = [
  "Cyclonic Rift", "Swiftfoot Boots", "Lightning Greaves", "Mystic Remora", "Eternal Witness",
  "Beast Within", "Heroic Intervention", "Birds of Paradise", "Llanowar Elves", "Nature's Lore",
  "Three Visits", "Farseek",
];
// How to play needs 20 cards.
const BIG = { ...A, decklist_text: `${A.decklist_text}\n${EXTRA.map((n) => `1 ${n}`).join("\n")}` };

const toast = (page) => page.locator(".toast");
const play = (page) => page.getByRole("tabpanel", { name: "How to play", exact: true });
const rows = (page) => page.locator('.opt-card[data-source="optimize"]');
const panels = async (page, id) => (await stored(page, `mtgweb:insights:${id}`))?.panels || {};
// Two presses in one task, before the page can disable the button.
const pressTwice = (locator) => locator.evaluate((b) => { b.click(); b.click(); });

async function closePlaytest(page) {
  await page.locator('button:has-text("Close")').click();
  await expect(page.locator('h1:has-text("Playtest")')).toHaveCount(0);
  await shown(page, A);
}

// Each way off the deck page, and back to it.
const WAYS = {
  Decks: { go: (page) => navigateToTab(page, "Decks"), back: (page) => openFromDecks(page, A) },
  "another deck": { go: (page) => step(page, B, "goBack"), back: (page) => step(page, A, "goForward") },
  Playtest: { go: openPlaytest, back: closePlaytest },
};

async function openReview(page) {
  await openDeckSection(page, "Improve");
  await openChangeList(page, "AI review");
}

// What each call needs: where it is kept, how it starts, its page while it runs, and its answer.
const reviewRunning = async (page) => {
  await openReview(page);
  await expect(page.getByText("Building changes")).toBeVisible();
  await expect(page.locator(".insp-deep")).toHaveCount(0);
  await expect(page.locator(".asmt-chip", { hasText: "Card draw" })).toBeDisabled();
};
const reviewShown = async (page) => {
  await openReview(page);
  await expect(rows(page)).toHaveCount(2);
};
const CALLS = {
  "the AI review's button": {
    url: "**/api/deck/optimize", panel: "optimize", running: reviewRunning, answered: reviewShown,
    start: async (page) => { await openDeckSection(page, "Improve"); await runAiReview(page); },
  },
  "a short role's chip": {
    url: "**/api/deck/optimize", panel: "optimize", running: reviewRunning, answered: reviewShown,
    start: async (page) => {
      await openDeckSection(page, "Improve");
      await page.locator(".asmt-chip", { hasText: "Card draw" }).click();
    },
  },
  "How to play": {
    url: "**/api/deck/ai/strategy", panel: "strategy",
    start: (page) => openDeckSection(page, "How to play"),
    // Opening the tab is what starts it, so opening it again must not.
    running: async (page) => {
      await openDeckSection(page, "How to play");
      await expect(play(page).getByText("Writing how to play")).toBeVisible();
      await expect(play(page).getByRole("button", { name: /^Write/ })).toBeDisabled();
    },
    answered: async (page) => {
      await openDeckSection(page, "How to play");
      await expect(play(page)).toContainText("Ramp early, land a planeswalker");
    },
  },
};

for (const [name, call] of Object.entries(CALLS)) {
  test.describe(name, () => {
    for (const [way, { go, back }] of Object.entries(WAYS)) {
      test(`by way of ${way}: still running on the way back, and shown when it arrives`, async ({ page }) => {
        await openBothDecks(page, BIG);
        const held = await hold(page, call.url);
        await call.start(page);
        await expect.poll(held.calls).toBe(1);
        await go(page);
        await back(page);
        await call.running(page);
        await held.release();
        await call.answered(page);
        expect(held.calls()).toBe(1);
      });

      test(`by way of ${way}: an answer that arrives there is kept for its own deck`, async ({ page }) => {
        await openBothDecks(page, BIG);
        const held = await hold(page, call.url);
        await call.start(page);
        await expect.poll(held.calls).toBe(1);
        await go(page);
        await held.release();
        expect((await panels(page, B.id))[call.panel]).toBeUndefined();
        await back(page);
        await call.answered(page);
        await page.reload();
        await shown(page, A);
        await call.answered(page);
        expect(held.calls()).toBe(1);
      });
    }

    test("a clone doesn't get it, and its own deck does", async ({ page }) => {
      await openBothDecks(page, BIG);
      const held = await hold(page, call.url);
      await call.start(page);
      await expect.poll(held.calls).toBe(1);
      const copy = await clone(page);
      await held.release();
      expect((await panels(page, copy))[call.panel]).toBeUndefined();
      expect((await panels(page, A.id))[call.panel]?.data).toBeTruthy();
    });
  });
}

test("a late review of a deck that has changed says so", async ({ page }) => {
  await openBothDecks(page, BIG);
  const held = await hold(page, "**/api/deck/optimize");
  await CALLS["the AI review's button"].start(page);
  await expect.poll(held.calls).toBe(1);
  await openDeckSection(page, "Cards");
  await addCardField(page).fill("Opt");
  await addCardField(page).press("Enter");
  await expect(toast(page)).toContainText("Added Opt");
  await navigateToTab(page, "Decks");
  await held.release();
  await openFromDecks(page, A);
  await reviewShown(page);
  await expect(page.locator(".insp-stale-badge")).toBeVisible();
});

test("a review that fails while away can be run again", async ({ page }) => {
  await openBothDecks(page, BIG);
  const held = await hold(page, "**/api/deck/optimize", (n) => (n === 1
    ? { error: true, message: "The AI is busy right now." }
    : { error: false, assessment: "Fine.", changes: [{ action: "cut", cut: "Cultivate", add: null, reason: "Slow." }] }));
  await CALLS["the AI review's button"].start(page);
  await expect.poll(held.calls).toBe(1);
  await navigateToTab(page, "Decks");
  await held.release();
  expect((await panels(page, A.id)).optimize).toBeUndefined();
  await openFromDecks(page, A);
  await openReview(page);
  await page.locator(".insp-deep").click();
  await expect(rows(page)).toHaveCount(1);
  expect(held.calls()).toBe(2);
});

for (const [name, error] of [["the AI review's button", ".opt-error"], ["How to play", ".htp-error"]]) {
  test(`${name}: a failure is neither kept nor shown on a clone`, async ({ page }) => {
    const { url, panel, start } = CALLS[name];
    await openBothDecks(page, BIG);
    const held = await hold(page, url, () => ({ error: true, message: "The AI is busy right now." }));
    await start(page);
    await expect.poll(held.calls).toBe(1);
    const copy = await clone(page);
    await held.release();
    await expect(page.locator(error)).toHaveCount(0); // in the page even while its tab is closed
    for (const id of [A.id, copy]) expect((await panels(page, id))[panel]).toBeUndefined();
  });
}

test("a failed review leaves the last good one, with the error above it", async ({ page }) => {
  await openBothDecks(page, BIG);
  await CALLS["the AI review's button"].start(page);
  await expect(rows(page)).toHaveCount(2);
  await page.route("**/api/deck/optimize", (route) => route.fulfill({
    json: { error: true, message: "The AI is busy right now." },
  }));
  await page.getByRole("button", { name: /Look again/ }).click();
  await expect(page.locator(".opt-error")).toContainText("The AI is busy right now");
  await expect(rows(page)).toHaveCount(2);
  await page.reload();
  await shown(page, A);
  await reviewShown(page);
  await expect(page.locator(".opt-error")).toHaveCount(0); // the error was that visit's
});

// Nothing but its mark hides an applied or skipped row of the AI review. Look again used
// to forget the marks before its answer came, so a failed one brought those rows back,
// and an applied one could be applied again (Holiday, 2026-11-30).
test.describe("Look again on the AI review", () => {
  const URL_ = "**/api/deck/optimize";
  const row = (page, action) => page.locator(`.opt-card[data-source="optimize"][data-action="${action}"]`);
  const lookAgain = (page) => page.getByRole("button", { name: /Look again/ }).click();
  const noneLeft = async (page) => {
    await openReview(page);
    await expect(page.locator(".insp-empty")).toContainText("Nothing left in this list");
    await expect(rows(page)).toHaveCount(0);
  };

  // Both rows acted on: the cut applied, the swap skipped. Then the next reply is held.
  async function decideBoth(page, reply) {
    await openBothDecks(page, BIG);
    await CALLS["the AI review's button"].start(page);
    await row(page, "cut").getByRole("button", { name: /^Apply/ }).click();
    await row(page, "swap").getByRole("button", { name: /^Skip/ }).click();
    await noneLeft(page);
    if (reply) await page.route(URL_, (route) => route.fulfill(reply));
    return hold(page, URL_);
  }

  for (const [what, reply] of [
    ["an error reply", { json: { error: true, message: "The AI is busy right now." } }],
    ["a failed request", { status: 500, json: { detail: "no" } }],
  ]) {
    for (const away of [false, true]) {
      test(`${what}${away ? " while away" : ""} leaves applied and skipped rows hidden`, async ({ page }) => {
        const held = await decideBoth(page, reply);
        await lookAgain(page);
        await expect.poll(held.calls).toBe(1);
        if (away) await navigateToTab(page, "Decks");
        await held.release();
        if (away) await openFromDecks(page, A);
        await noneLeft(page);
        await page.reload();
        await shown(page, A);
        await noneLeft(page);
      });
    }
  }

  for (const away of [false, true]) {
    test(`a new review${away ? " that arrives while away" : ""} shows all its rows`, async ({ page }) => {
      const held = await decideBoth(page);
      await lookAgain(page);
      await expect.poll(held.calls).toBe(1);
      if (away) await navigateToTab(page, "Decks");
      await held.release();
      if (away) await openFromDecks(page, A);
      await reviewShown(page);
      await page.reload();
      await shown(page, A);
      await reviewShown(page);
    });
  }

  test("a row skipped while it runs stays skipped, and one from before comes back", async ({ page }) => {
    await openBothDecks(page, BIG);
    await CALLS["the AI review's button"].start(page);
    await row(page, "cut").getByRole("button", { name: /^Apply/ }).click();
    await expect(rows(page)).toHaveCount(1);
    const held = await hold(page, URL_);
    await lookAgain(page);
    await expect.poll(held.calls).toBe(1);
    // Leaving and coming back shows the old list while the new one is on its way.
    await navigateToTab(page, "Decks");
    await openFromDecks(page, A);
    await openReview(page);
    await expect(row(page, "cut")).toHaveCount(0);
    await row(page, "swap").getByRole("button", { name: /^Skip/ }).click();
    await held.release();
    await expect(row(page, "cut")).toHaveCount(1);
    await expect(row(page, "swap")).toHaveCount(0);
  });
});

test("two quick presses buy one review", async ({ page }) => {
  await openBothDecks(page, BIG);
  const held = await hold(page, "**/api/deck/optimize");
  await openReview(page);
  await pressTwice(page.locator(".insp-deep"));
  await expect.poll(held.calls).toBe(1);
  await held.release();
  await expect(rows(page)).toHaveCount(2);
  expect(held.calls()).toBe(1);
});

test.describe("card ratings", () => {
  const guide = (page) => page.locator(".upr-panel");
  const PASTE = `Commander\n1 ${TEST_COMMANDER}\n\nDeck\n${TEST_DECK_TEXT}`;

  async function rate(page, answer) {
    await page.goto("/");
    await waitForAppReady(page);
    await pasteNewDeck(page, PASTE);
    const ratings = await hold(page, "**/api/deck/ai/explain", answer);
    await guide(page).locator(".icm-foot button", { hasText: "Continue" }).click();
    await guide(page).locator(".insp-deep").click();
    await expect.poll(ratings.calls).toBe(1);
    await guide(page).locator(".icm-close").click();
    await expect(guide(page)).toHaveCount(0);
    return { ratings, id: new URL(page.url()).pathname.split("/").pop() };
  }

  test("that arrive after leaving are kept for their deck", async ({ page }) => {
    const { ratings, id } = await rate(page);
    await navigateToTab(page, "Decks");
    await ratings.release();
    expect((await panels(page, id)).ratings?.data.explanations).toHaveLength(10);
    expect((await panels(page, id)).ratings.sig).toBeTruthy();
  });

  test("that fail are not kept", async ({ page }) => {
    const { ratings, id } = await rate(page, () => ({ error: true, message: "Busy.", explanations: [] }));
    await ratings.release();
    expect((await panels(page, id)).ratings).toBeUndefined();
  });

  test("an unreadable reply leaves the earlier ratings saved and says why", async ({ page }) => {
    const UNREADABLE = "The assistant's reply could not be read. Try again.";
    const { ratings, id } = await rate(page);
    await ratings.release();
    const before = (await panels(page, id)).ratings;
    expect(before?.data.explanations).toHaveLength(10);

    // A changed list makes the saved ratings stale, so the guide offers to rate again.
    await emptyDeckByHand(page);
    await page.locator(".empty-action", { hasText: "Import cards" }).click();
    await page.locator(".icm-panel textarea").fill(`${PASTE}\n1 Cyclonic Rift`);
    await page.locator(".icm-foot button", { hasText: "Import" }).click();
    await guide(page).locator(".icm-foot button", { hasText: "Continue" }).click();
    let again = 0;
    await page.route("**/api/deck/ai/explain", (route) => {
      again += 1;
      return route.fulfill({ json: { error: true, message: UNREADABLE, explanations: [] } });
    });
    await guide(page).locator(".insp-deep").click();
    await expect(guide(page).getByText(UNREADABLE)).toBeVisible();
    expect(again).toBe(1);
    expect((await panels(page, id)).ratings).toEqual(before);
  });

  test("can't be bought again while they run, when the guide is opened again", async ({ page }) => {
    const { ratings } = await rate(page);
    await emptyDeckByHand(page);
    await page.locator(".empty-action", { hasText: "Import cards" }).click();
    await page.locator(".icm-panel textarea").fill(PASTE);
    await page.locator(".icm-foot button", { hasText: "Import" }).click();
    await guide(page).locator(".icm-foot button", { hasText: "Continue" }).click();
    await expect(guide(page).getByText("Rating cards")).toBeVisible();
    await expect(guide(page).locator(".insp-deep")).toHaveCount(0);
    await ratings.release();
    await expect(guide(page).locator(".gen-card-row")).toHaveCount(10);
    expect(ratings.calls()).toBe(1);
  });
});

test.describe("Considering suggestions", () => {
  const LEFT = "You left that deck before the suggestions arrived, so nothing was added.";
  const CHAT = "**/api/planeswalker/chat";
  const pile = (page) => page.locator(".considering-group, .stack-column-considering");
  const button = (page) => page.locator(".considering-zero button");

  async function suggest(page, deck = A) {
    await page.route("**/api/deck/validate-cards", (route) => route.fulfill({
      json: { identity_source: "commander", results: ["Opt", "Ponder"].map((n) => ({ input: n, name: n, status: "ok" })) },
    }));
    const held = await hold(page, CHAT, () => ({ response: "1 Opt — fits\n1 Ponder — fits" }));
    await openBothDecks(page, deck);
    return held;
  }
  const added = async (page) => {
    await expect(pile(page).locator('[aria-label*="Ponder"]').first()).toBeAttached();
    expect((await stored(page, `mtgweb:draft:${A.id}`)).decklist_text).toContain("Ponder");
  };

  test("turn their button off at once", async ({ page }) => {
    const held = await suggest(page);
    // The analysis and a closing toast redraw the page too, so wait until both are done.
    await expect.poll(async () => Boolean((await panels(page, A.id)).result), { timeout: 10000 }).toBe(true);
    await expect(toast(page)).toHaveCount(0, { timeout: 10000 });
    await page.waitForTimeout(500);
    await button(page).click();
    await expect(button(page)).toBeDisabled({ timeout: 1000 });
    await held.release();
    await expect(toast(page)).toContainText("Added 2 to Considering");
  });

  test("that arrive during Playtest are added to the deck", async ({ page }) => {
    const held = await suggest(page);
    await button(page).click();
    await expect.poll(held.calls).toBe(1);
    await openPlaytest(page);
    await held.release();
    await expect(toast(page)).toContainText("Added 2 to Considering");
    await closePlaytest(page);
    await added(page);
  });

  test("that arrive after Playtest are added, and can't be asked for twice meanwhile", async ({ page }) => {
    const held = await suggest(page);
    await button(page).click();
    await expect.poll(held.calls).toBe(1);
    await openPlaytest(page);
    await closePlaytest(page);
    await expect(button(page)).toBeDisabled();
    await held.release();
    await added(page);
    expect(held.calls()).toBe(1);
  });

  // The editor still holds the deck here, so a wrong add would reach it.
  test("that arrive on the Decks page are refused", async ({ page }) => {
    const held = await suggest(page);
    await button(page).click();
    await expect.poll(held.calls).toBe(1);
    await navigateToTab(page, "Decks");
    await held.release();
    await expect(toast(page)).toContainText(LEFT);
    expect(await stored(page, `mtgweb:draft:${A.id}`)).toBeNull();
  });

  for (const way of ["Decks", "another deck"]) {
    test(`are refused after ${way}, and can't be asked for again until then`, async ({ page }) => {
      const held = await suggest(page);
      await button(page).click();
      await expect.poll(held.calls).toBe(1);
      // Playtest on the way doesn't make a real leave count for less.
      await openPlaytest(page);
      await closePlaytest(page);
      await WAYS[way].go(page);
      await WAYS[way].back(page);
      await expect(button(page)).toBeDisabled();
      await held.release();
      await expect(toast(page)).toContainText(LEFT);
      await expect(pile(page)).toHaveCount(0);
      expect(await stored(page, `mtgweb:draft:${A.id}`)).toBeNull();
      await expect(button(page)).toBeEnabled();
      expect(held.calls()).toBe(1);
    });
  }

  test("can't be asked for again from the column's menu while they load", async ({ page }) => {
    const held = await suggest(page, { ...A, decklist_text: `${A.decklist_text}\nMaybeboard\n1 Brainstorm` });
    const menu = page.getByRole("button", { name: /^Considering.* options$/ });
    await menu.click();
    await page.getByRole("menuitem", { name: "Suggest cards to consider" }).click();
    await expect.poll(held.calls).toBe(1);
    await menu.click();
    await page.getByRole("menuitem", { name: "Suggesting…" }).click();
    await page.waitForTimeout(500); // a second request needs a moment to show
    expect(held.calls()).toBe(1);
    await held.release();
    await expect(toast(page)).toContainText("Added 2 to Considering");
  });
});

// Link imports are free to repeat, so Playtest still counts as leaving for them.
test("a link import is still refused after Playtest", async ({ page }) => {
  await openBothDecks(page);
  const importing = await hold(page, "**/api/deck/import-url");
  await deckMenuAction(page, "Import cards");
  await page.locator('.icm-tabs [role="tab"]', { hasText: "From URL" }).click();
  await page.getByLabel("Deck URL").fill("https://archidekt.com/decks/12345");
  await page.locator(".icm-foot button.primary").click();
  await expect.poll(importing.calls).toBe(1);
  await page.keyboard.press("Escape");
  await openPlaytest(page);
  await closePlaytest(page);
  await importing.release();
  await expect(toast(page)).toContainText("You left that deck before the import arrived");
});

test.describe("Ask, when its stream fails", () => {
  const panel = (page) => page.locator(".ask-panel");

  // route.fulfill can't break a reply part way, so this fetch does: it answers the stream
  // with `events`, then drops the connection. `status` refuses it, and null never connects.
  async function ask(page, { status = 200, events = [] }) {
    let backups = 0;
    await page.route("**/api/planeswalker/chat", (route) => {
      backups += 1;
      return route.fulfill({ json: { response: "The backup answer" } });
    });
    await page.addInitScript(([st, evs]) => {
      const real = window.fetch;
      window.fetch = (input, init) => {
        if (!String(input?.url || input).endsWith("/api/planeswalker/chat/stream")) return real(input, init);
        if (st === null) return Promise.reject(new TypeError("Failed to fetch"));
        if (st !== 200) return Promise.resolve(new Response('{"detail":"refused"}', { status: st }));
        const parts = evs.map((e) => new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
        return Promise.resolve(new Response(new ReadableStream({
          pull(c) { if (parts.length) c.enqueue(parts.shift()); else c.error(new TypeError("network error")); },
        }), { status: 200 }));
      };
    }, [status, events]);
    await openBothDecks(page);
    await page.getByRole("button", { name: "Ask", exact: true }).filter({ visible: true }).click();
    await page.getByRole("textbox", { name: "Your question" }).fill("A question");
    await page.keyboard.press("Enter");
    return () => backups;
  }

  test("part way: the text that arrived is kept and marked, and nothing is bought again", async ({ page }) => {
    const backups = await ask(page, { events: [{ status: "streaming", text: "Half an answer" }] });
    await expect(panel(page)).toContainText("Half an answer");
    await expect(panel(page)).toContainText("cut off");
    await expect(panel(page).locator(".pw-retry")).toBeVisible();
    expect(backups()).toBe(0);
    const chat = await stored(page, `mtgweb:pwchat:${A.id}`);
    expect(chat.at(-1).content).toContain("Half an answer");
  });

  // Here the stream ends cleanly, but the server never said the reply was done.
  test("by ending early: the text is kept and marked too", async ({ page }) => {
    await page.route("**/api/planeswalker/chat/stream", (route) => route.fulfill({
      status: 200, contentType: "text/event-stream",
      body: `data: ${JSON.stringify({ status: "streaming", text: "Half an answer" })}\n\n`,
    }));
    await openBothDecks(page);
    await page.getByRole("button", { name: "Ask", exact: true }).filter({ visible: true }).click();
    await page.getByRole("textbox", { name: "Your question" }).fill("A question");
    await page.keyboard.press("Enter");
    await expect(panel(page)).toContainText("Half an answer");
    await expect(panel(page)).toContainText("cut off");
    await expect(panel(page).locator(".pw-retry")).toBeVisible();
  });

  test("after the whole reply: it is an ordinary answer", async ({ page }) => {
    const backups = await ask(page, { events: [{ status: "done", text: "The whole answer" }] });
    await expect(panel(page)).toContainText("The whole answer");
    await expect(panel(page)).not.toContainText("cut off");
    await expect(panel(page).locator(".pw-retry")).toHaveCount(0);
    expect(backups()).toBe(0);
  });

  for (const [what, status] of [["with no connection", null], ["with a server error", 504]]) {
    test(`${what}: it says so and offers Retry, because the AI may have run`, async ({ page }) => {
      const backups = await ask(page, { status });
      await expect(panel(page).locator(".pw-retry")).toBeVisible();
      await expect(panel(page)).not.toContainText("The backup answer");
      expect(backups()).toBe(0);
    });
  }

  test("refused before it started: the backup call answers", async ({ page }) => {
    const backups = await ask(page, { status: 404 });
    await expect(panel(page)).toContainText("The backup answer");
    expect(backups()).toBe(1);
  });
});
