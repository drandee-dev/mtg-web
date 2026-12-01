// Paid AI text is kept (audit items o, p, q). An Ask reply that fails after some text keeps
// the text; Retry keeps the old text until a good reply replaces it, and never sends it;
// suggested names survive a failed card check, so pressing again repeats only the free
// check. Every reply is mocked: there are no paid calls.
import { test, expect } from "./fixtures/test-base.js";
import { navigateToTab } from "./fixtures/helpers.js";
import { A, B, openBothDecks, openFromDecks, shown, step, stored } from "./fixtures/two-decks.js";

test.skip(({ isMobile }) => isMobile, "the same code on both; Ask is driven as the docked drawer");

const panel = (page) => page.locator(".ask-panel");
const retry = (page) => panel(page).locator(".pw-retry");
const chatOf = (deck) => `mtgweb:pwchat:${deck.id}`;
const texts = (chat) => (chat || []).map((m) => m.content);
const SAY = (text) => ({ status: "streaming", text });
const DONE = (text) => ({ status: "done", text });
const ERR = (message) => ({ status: "error", message });
// A reply that stops part way: the connection drops after the text.
const CUT = { events: [SAY("Half an answer")], end: "drop" };

// Answers each stream request from `script` in turn (then with "Default answer").
// An entry is { events, end: "close" | "drop" }, { status } (null: never connects) or
// { hold: true, ... } to wait for `release`. Bodies are kept so a test can read what was sent.
async function script(page, entries) {
  let backups = 0;
  await page.route("**/api/planeswalker/chat", (route) => {
    backups += 1;
    return route.fulfill({ json: { response: "The backup answer" } });
  });
  await page.addInitScript((plan) => {
    const real = window.fetch;
    window.__calls = [];
    window.__open = [];
    window.fetch = (input, init) => {
      if (!String(input?.url || input).endsWith("/api/planeswalker/chat/stream")) return real(input, init);
      const s = plan[window.__calls.length] || { events: [{ status: "done", text: "Default answer" }] };
      window.__calls.push(JSON.parse(init.body));
      const respond = () => {
        if (s.status === null) return Promise.reject(new TypeError("Failed to fetch"));
        if (s.status) return Promise.resolve(new Response('{"detail":"x"}', { status: s.status }));
        const parts = (s.events || []).map((e) => new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
        return Promise.resolve(new Response(new ReadableStream({
          pull(c) {
            if (parts.length) c.enqueue(parts.shift());
            else if (s.stall) return new Promise(() => {}); // the stream stays open, with no more text
            else if (s.end === "drop") c.error(new TypeError("network error"));
            else c.close();
          },
        }), { status: 200 }));
      };
      return s.hold ? new Promise((r) => window.__open.push(() => r(respond()))) : respond();
    };
  }, entries);
  return {
    backups: () => backups,
    calls: (page) => page.evaluate(() => window.__calls.length),
    body: (page, n) => page.evaluate((i) => window.__calls[i], n),
    async release(page) {
      await page.evaluate(() => window.__open.shift()());
      await page.waitForTimeout(400); // a wrong write would have rendered and saved
    },
  };
}

async function openAsk(page) {
  await page.getByRole("button", { name: "Ask", exact: true }).filter({ visible: true }).click();
}
async function say(page, question) {
  await page.getByRole("textbox", { name: "Your question" }).fill(question);
  await page.keyboard.press("Enter");
}
async function startAsk(page, question = "A question") {
  await openBothDecks(page);
  await openAsk(page);
  await say(page, question);
}

test.describe("an error after some text", () => {
  for (const end of ["close", "drop"]) {
    test(`keeps the text, adds the error and offers Retry (connection ${end === "drop" ? "drops" : "closes"})`, async ({ page }) => {
      const s = await script(page, [{ events: [SAY("Half an answer"), ERR("Model overloaded")], end }]);
      await startAsk(page);
      await expect(panel(page)).toContainText("Half an answer");
      await expect(panel(page)).toContainText("Model overloaded");
      await expect(panel(page)).toContainText("incomplete");
      await expect(retry(page)).toBeVisible();
      const saved = texts(await stored(page, chatOf(A)));
      expect(saved.at(-1)).toContain("Half an answer");
      expect(saved.at(-1)).toContain("Model overloaded");
      expect(s.backups()).toBe(0);
      expect(await s.calls(page)).toBe(1);
    });
  }

  test("with no text, the error shows as before", async ({ page }) => {
    await script(page, [{ events: [ERR("Model overloaded")] }]);
    await startAsk(page);
    await expect(panel(page)).toContainText("Error: Model overloaded");
    await expect(panel(page)).not.toContainText("incomplete");
    await expect(retry(page)).toBeVisible();
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "Error: Model overloaded"]);
  });
});

test.describe("Retry", () => {
  test("keeps the old text on screen and saved while it runs, and never sends it", async ({ page }) => {
    const s = await script(page, [CUT, { hold: true, events: [DONE("Whole answer")] }]);
    await startAsk(page);
    await expect(retry(page)).toBeVisible();
    await retry(page).click();
    await expect.poll(() => s.calls(page)).toBe(2);
    await expect(panel(page)).toContainText("Half an answer");
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", expect.stringContaining("Half an answer")]);
    expect((await s.body(page, 1)).messages).toEqual([{ role: "user", content: "A question" }]);
    await s.release(page);
    await expect(panel(page)).toContainText("Whole answer");
    await expect(panel(page)).not.toContainText("Half an answer");
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "Whole answer"]);
  });

  test("keeps the old text on screen while the new reply is streaming in", async ({ page }) => {
    await script(page, [CUT, { events: [SAY("New words")], stall: true }]);
    await startAsk(page);
    await retry(page).click();
    await expect(panel(page)).toContainText("New words");
    await expect(panel(page)).toContainText("Half an answer");
    await expect(panel(page).getByText("Earlier try")).toHaveCount(1);
  });

  test("fails with no text: the old text stays, with the new error and Retry", async ({ page }) => {
    await script(page, [CUT, { status: 504 }]);
    await startAsk(page);
    await retry(page).click();
    await expect(panel(page)).toContainText("The connection failed");
    await expect(panel(page)).toContainText("Half an answer");
    await expect(retry(page)).toHaveCount(1);
    expect(texts(await stored(page, chatOf(A))).join("\n")).toContain("Half an answer");
  });

  test("after a server error that followed some text, a failed Retry still keeps that text", async ({ page }) => {
    await script(page, [{ events: [SAY("Half an answer"), ERR("Model overloaded")] }, { status: 504 }]);
    await startAsk(page);
    await retry(page).click();
    await expect(panel(page)).toContainText("The connection failed");
    await expect(panel(page)).toContainText("Half an answer");
    await expect(retry(page)).toHaveCount(1);
  });

  test("a plain error is replaced by Retry's, not stacked under it", async ({ page }) => {
    await script(page, [{ events: [ERR("Model overloaded")] }, { status: 504 }]);
    await startAsk(page);
    await retry(page).click();
    await expect(panel(page)).toContainText("The connection failed");
    await expect(panel(page)).not.toContainText("Model overloaded");
    await expect(panel(page).locator(".pw-msg.pw-assistant")).toHaveCount(1);
    expect(texts(await stored(page, chatOf(A)))).toHaveLength(2);
  });

  test("stops part way: both pieces are kept as separate tries, and a good reply replaces both", async ({ page }) => {
    await script(page, [CUT, { events: [SAY("Second half")], end: "drop" }]);
    await startAsk(page);
    await retry(page).click();
    await expect(panel(page)).toContainText("Second half");
    await expect(panel(page)).toContainText("Half an answer");
    await expect(panel(page).getByText("Earlier try")).toHaveCount(1);
    await expect(retry(page)).toHaveCount(1);
    // Neither piece gets card buttons or the decklist offer.
    await expect(panel(page).getByRole("button", { name: /Load into deck|Add to Considering/ })).toHaveCount(0);
    await retry(page).click();
    await expect(panel(page)).toContainText("Default answer");
    await expect(panel(page)).not.toContainText("Half an answer");
    await expect(panel(page)).not.toContainText("Second half");
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "Default answer"]);
  });

  test("interrupted by a reload: the old text and Retry are still there", async ({ page }) => {
    const s = await script(page, [CUT, { hold: true }]);
    await startAsk(page);
    await retry(page).click();
    await expect.poll(() => s.calls(page)).toBe(2);
    await page.reload();
    await shown(page, A);
    await openAsk(page);
    await expect(panel(page)).toContainText("Half an answer");
    await expect(retry(page)).toBeVisible();
  });

  test("Clear during a Retry clears everything, and the reply is dropped", async ({ page }) => {
    const s = await script(page, [CUT, { hold: true, events: [DONE("Whole answer")] }]);
    await startAsk(page);
    await retry(page).click();
    await expect.poll(() => s.calls(page)).toBe(2);
    await panel(page).getByRole("button", { name: "Clear" }).click();
    await s.release(page);
    await expect(panel(page)).not.toContainText(/Half an answer|Whole answer|A question/);
    expect(await stored(page, chatOf(A))).toBeNull();
  });

  test("a chat switch during a Retry changes only the chat it was asked in", async ({ page }) => {
    const bChat = [{ role: "user", content: "B question" }, { role: "assistant", content: "B answer" }];
    const s = await script(page, [CUT, { hold: true, events: [DONE("Whole answer")] }]);
    await openBothDecks(page);
    await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [chatOf(B), bChat]);
    await openAsk(page);
    await say(page, "A question");
    await retry(page).click();
    await expect.poll(() => s.calls(page)).toBe(2);
    await step(page, B, "goBack");
    await expect(panel(page)).toContainText("B answer");
    await s.release(page);
    await expect(panel(page)).toContainText("B answer");
    await expect(panel(page)).not.toContainText(/Whole answer|Half an answer/);
    expect(await stored(page, chatOf(B))).toEqual(bChat);
    expect(texts(await stored(page, chatOf(A)))).toEqual(["A question", "Whole answer"]);
  });

  test("is offered only on the last reply, so it can't delete a later good one", async ({ page }) => {
    await script(page, [{ status: 504 }]);
    await startAsk(page, "First question");
    await expect(retry(page)).toBeVisible();
    await say(page, "Second question");
    await expect(panel(page)).toContainText("Default answer");
    await expect(retry(page)).toHaveCount(0);
    expect(texts(await stored(page, chatOf(A)))).toContain("Default answer");
  });

  test("with two failed replies, only the last has Retry", async ({ page }) => {
    await script(page, [{ status: 504 }, { status: 504 }]);
    await startAsk(page, "First question");
    await expect(retry(page)).toBeVisible();
    await say(page, "Second question");
    await expect(panel(page).locator(".pw-msg").last().locator(".pw-retry")).toBeVisible();
    await expect(retry(page)).toHaveCount(1);
  });
});

test.describe("Considering suggestions, when the card check fails", () => {
  const FAILED = "The card check failed, so nothing was added. Suggest again to repeat the check, with no new AI call.";
  const toast = (page) => page.locator(".toast");
  const button = (page) => page.locator(".considering-zero button");
  const draft = (page) => stored(page, `mtgweb:draft:${A.id}`);

  // `plan` says how each check of the suggested names goes: "fail", "hang", "gate" (waits for
  // `s.gates.shift()()`) or "ok" (the default).
  async function suggest(page, plan, deck = A) {
    const s = { chat: 0, checks: 0, gates: [] };
    const okJson = { identity_source: "commander", results: ["Opt", "Ponder"].map((n) => ({ input: n, name: n, status: "ok" })) };
    await page.route("**/api/planeswalker/chat", (route) => {
      s.chat += 1;
      return route.fulfill({ json: { response: "1 Opt — fits\n1 Ponder — fits" } });
    });
    await page.route("**/api/deck/validate-cards", (route) => {
      const names = route.request().postDataJSON()?.names || [];
      if (!names.includes("Ponder")) return route.fallback();
      const how = plan[s.checks] || "ok";
      s.checks += 1;
      if (how === "fail") return route.fulfill({ status: 500, json: { detail: "boom" } });
      if (how === "hang") return new Promise(() => {});
      if (how === "gate") return new Promise((open) => { s.gates.push(() => open(route.fulfill({ json: okJson }))); });
      return route.fulfill({ json: okJson });
    });
    await openBothDecks(page, deck);
    // The analysis and an opening toast redraw the page too, so wait until both are done.
    await expect(toast(page)).toHaveCount(0, { timeout: 10000 });
    await page.waitForTimeout(500);
    return s;
  }

  test("a second press repeats only the check, with no new AI call", async ({ page }) => {
    const s = await suggest(page, ["fail"]);
    await button(page).click();
    await expect(toast(page)).toContainText(FAILED);
    expect(await draft(page)).toBeNull(); // cards are never added unchecked
    expect(s.chat).toBe(1);
    await expect(button(page)).toBeEnabled();
    await button(page).click();
    await expect(toast(page)).toContainText("Added 2 to Considering");
    expect(s.chat).toBe(1);
    expect(s.checks).toBe(2);
    // The names went with the successful check: the next press asks again.
    await expect(button(page)).toHaveCount(0);
  });

  test("a check that never finishes is covered too, and a late old check adds nothing", async ({ page }) => {
    await page.clock.install();
    const s = await suggest(page, ["hang"]);
    await button(page).click();
    await expect.poll(() => s.checks).toBe(1);
    await page.clock.fastForward("00:05:40"); // past the 5.5 minute limit
    await expect(toast(page)).toContainText(FAILED);
    expect(await draft(page)).toBeNull();
    await button(page).click();
    await expect(toast(page)).toContainText("Added 2 to Considering");
    expect(s.chat).toBe(1);
    expect(s.checks).toBe(2);
  });

  test("a changed format drops the names and asks again", async ({ page }) => {
    const s = await suggest(page, ["fail"]);
    await button(page).click();
    await expect(toast(page)).toContainText(FAILED);
    await page.locator(".dh-format").selectOption("paupercommander");
    await expect(button(page)).toBeEnabled();
    await button(page).click();
    await expect.poll(() => s.chat).toBe(2);
  });

  test("a changed commander drops the names and asks again", async ({ page }) => {
    await page.route("**/api/deck/analyze", (route) => route.fulfill({
      json: {
        format: "commander", total_cards: 34, commanders: [], commander_candidate: "Sol Ring",
        stats: { avg_cmc: 2 }, mana: { overall_status: "OK", pip_demand_pct: {} },
        legality: { overall_status: "PASS", violations: {} },
        bracket: { bracket: 2, name: "Core", game_changers: [], mass_land_denial: [] },
        breakdown: { price_usd: 10 },
      },
    }));
    const noCommander = { ...A, decklist_text: A.decklist_text.replace(/^Commander\n.*\n+/i, "") };
    const s = await suggest(page, ["fail"], noCommander);
    await button(page).click();
    await expect(toast(page)).toContainText(FAILED);
    await page.getByRole("button", { name: "Make Sol Ring your commander" }).click();
    await expect(button(page)).toBeEnabled();
    await button(page).click();
    await expect.poll(() => s.chat).toBe(2);
  });

  test("after leaving the deck, a good check adds nothing and uses the names up", async ({ page }) => {
    const s = await suggest(page, ["gate"]);
    await button(page).click();
    await expect.poll(() => s.checks).toBe(1);
    await navigateToTab(page, "Decks");
    s.gates.shift()();
    await expect(toast(page)).toContainText("You left that deck before the suggestions arrived, so nothing was added.");
    expect(await draft(page)).toBeNull();
    await openFromDecks(page, A);
    await button(page).click();
    await expect.poll(() => s.chat).toBe(2); // the check succeeded, so the names are gone
  });

});
