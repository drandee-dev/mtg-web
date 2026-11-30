// Visual pass I9: in a 100-card deck, picking a card up, dragging it or dropping it must not
// re-render every card's rail and ⋯ move menu. Both are memoised, and the stack card keeps
// its menu items between renders. The StackCard itself still re-renders (dnd-kit's
// useDraggable subscribes it to a context), and a memo on it changed nothing.
//
// The first test counts those renders, with V8's own call counts, so the app needs no hook.
// It replaced limits in ms (45 for pickup script, 40 for drop), which failed good code: on
// 2026-11-30 the commit that set them (353aa93) failed them 14 runs of 14, its pickup script
// taking 46 to 133 ms (each run's median). What makes it vary that much is not known.
// The counts move far less. Rail / menu / card, from 8 to 15 runs of each build, five of
// each with the CPU 56 to 90% busy just before (not recorded for the rest):
//            240b3c1 and 353aa93            before I9 (10a1acc)
//   pickup   0 / 15 / 304 to 307            306 to 307 / 321 to 322 / 306 to 307
//   drag     0 / 20 / 418 to 426            418 to 423 / 438 to 443 / 418 to 423
//   drop     1 or 100 / 215 to 322 / 301+   301 or 401 / 316 to 423 / 301+
// On 240b3c1, the rail's memo off fails on the rail; the menu's memo off, or its items not
// kept, fails on the menu. At drop only the rail is checked: the menu's good and bad counts
// overlap. The menu count includes the header's and the columns' own menus, which are part
// of the 15 and 20, so new ones there can need new limits. Not caught: a drag slow for any
// other reason (a heavier card, CSS, layout, paint, dnd-kit), or menus that re-render only
// at drop. The second test logs the times and fails on none of them.
import { test, expect } from "./fixtures/test-base.js";
import { loadSharedDeck, setCardView } from "./fixtures/helpers.js";
import { TEST_COMMANDER } from "./fixtures/test-data.js";

const DECK = Array.from({ length: 99 }, (_, i) => `1 Bulk ${i + 1}`).join("\n");

test.beforeEach(async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-chrome", "dragging cards is for a pointer");
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  // The deck analysis lands a couple of seconds after load and re-renders the page. Its two
  // answers are drawn together, so measure once both are in and the page has settled.
  const analysed = Promise.all(["analyze", "composition"].map((part) => page.waitForResponse(`**/api/deck/${part}`)));
  await loadSharedDeck(page, DECK, TEST_COMMANDER);
  await setCardView(page, { mode: "Stacks", group: "role" });
  await analysed;
  await page.waitForTimeout(1500);
});

// The card, and the points for a drag: on it, past the 6px threshold, and over another column
// (a drop on its own column would do nothing).
async function dragPath(page, name) {
  const card = page.locator(`.stack-column [data-card-name="${name}"]`);
  const here = await page.locator(".stack-column", { has: page.locator(`[data-card-name="${name}"]`) }).locator(".stack-column-label").first().textContent();
  expect(here, `${name} is in a column`).toBeTruthy();
  const to = (await page.locator(".stack-column-label").allTextContents()).find((l) => l !== here && l !== "Commander");
  await card.scrollIntoViewIfNeeded();
  const c = await card.boundingBox();
  const t = await page.locator(".stack-column", { has: page.locator(`.stack-column-label:text-is("${to}")`) }).boundingBox();
  return {
    start: [c.x + 30, c.y + 12],
    pickup: [c.x + 50, c.y + 40],
    over: [t.x + t.width / 2, t.y + 80],
    // A drag that went nowhere would count few renders and log short times.
    landed: () => expect(page.locator(".stack-column", { has: page.locator(`[data-card-name="${name}"]`) })
      .locator(".stack-column-label").first(), `${name} landed in ${to}`).toHaveText(to),
  };
}

// Text only that component's code holds, in whatever quotes the bundler picks.
const MARKS = {
  rail: /["'`]card-rail["'`]/,
  menu: /["'`]more-menu["'`]/,
  card: /["'`]stack-card-synergy["'`]/,
};

// Returns a function giving each component's renders since it was last called.
async function renderCounter(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  const sources = new Map();
  return async () => {
    const { result } = await cdp.send("Profiler.takePreciseCoverage"); // also resets the counts
    const calls = { rail: 0, menu: 0, card: 0 };
    for (const { url, functions } of result.filter((s) => /\/assets\/.*\.js/.test(s.url))) {
      if (!sources.has(url)) sources.set(url, await page.evaluate((u) => fetch(u).then((r) => r.text()), url));
      for (const [part, mark] of Object.entries(MARKS)) {
        const at = sources.get(url).search(mark);
        // The component is the smallest function around its mark. One that didn't run is
        // missing here, and the next one out is the whole chunk, hence the size limit.
        const size = (r) => r.endOffset - r.startOffset;
        const [own] = functions.map((f) => f.ranges[0])
          .filter((r) => at >= 0 && r.startOffset <= at && at < r.endOffset && size(r) < 20000)
          .sort((a, b) => size(a) - size(b));
        calls[part] += own?.count ?? 0;
      }
    }
    return calls;
  };
}

test("dragging a card leaves the other cards' rails and menus alone, with 100 cards", async ({ page }) => {
  const renders = await renderCounter(page);
  const ghost = page.locator(".stack-drag-ghost");
  const path = await dragPath(page, "Bulk 10");
  await page.mouse.move(...path.start);
  await renders(); // from here, so pickup includes the press

  await page.mouse.down();
  await page.mouse.move(...path.pickup, { steps: 4 });
  await expect(ghost).toBeVisible();
  await page.waitForTimeout(500);
  const pickup = await renders();

  await page.mouse.move(...path.over, { steps: 8 });
  await page.waitForTimeout(500);
  const drag = await renders();

  await page.mouse.up();
  await expect(ghost).toHaveCount(0);
  await page.waitForTimeout(700);
  const drop = await renders();
  await path.landed();

  // Drawing the stacks again must render all three parts, or a 0 above means nothing.
  await setCardView(page, { mode: "Grid" });
  await setCardView(page, { mode: "Stacks" });
  await page.waitForTimeout(1500);
  const redrawn = await renders();

  console.log(`RENDERS ${JSON.stringify({ pickup, drag, drop, redrawn })}`);
  for (const [part, n] of Object.entries(redrawn)) expect(n, `the count finds the ${part}`).toBeGreaterThan(0);
  for (const [step, n] of Object.entries({ pickup, drag, drop })) {
    expect(n.card, `${step}: the cards render, so the drag is real and counted`).toBeGreaterThan(0);
  }
  expect(pickup.rail, "pickup: rails").toBe(0);
  expect(pickup.menu, "pickup: menus").toBeLessThanOrEqual(30);
  expect(drag.rail, "drag: rails").toBe(0);
  expect(drag.menu, "drag: menus").toBeLessThanOrEqual(40);
  expect(drop.rail, "drop: rails").toBeLessThanOrEqual(150);
});

// At a quarter of the PC's speed (CDP), the way a mid phone feels. Mock card art is flat SVG,
// so real decks are somewhat slower. Compare builds only by taking turns on the same PC.
test("log how long picking a card up and dropping it takes at 4x, with 100 cards", async ({ page }) => {
  await page.evaluate(() => {
    window.__loaf = [];
    new PerformanceObserver((l) => window.__loaf.push(...l.getEntries().map((e) => ({ start: e.startTime, dur: e.duration }))))
      .observe({ type: "long-animation-frame", buffered: false });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const now = () => page.evaluate(() => performance.now());
  // The longest long frame (over 50 ms) that began after `from`, 0 when there was none.
  const worstFrame = (from) => page.evaluate((t) => Math.max(0, ...window.__loaf.filter((f) => f.start >= t).map((f) => f.dur)), from);
  // Main-thread script time (ms) so far.
  const script = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "ScriptDuration").value * 1000;

  const times = { pickup: [], drop: [], pickScript: [], dropScript: [] };
  for (let i = 0; i < 3; i++) {
    const path = await dragPath(page, `Bulk ${10 + i * 5}`);
    await page.mouse.move(...path.start);
    await page.mouse.down();
    const [pickedAt, beforePick] = [await now(), await script()];
    await page.mouse.move(...path.pickup, { steps: 4 });
    await page.waitForTimeout(500);
    times.pickup.push(await worstFrame(pickedAt));
    times.pickScript.push((await script()) - beforePick);
    await page.mouse.move(...path.over, { steps: 8 });
    await page.waitForTimeout(200);
    const [droppedAt, beforeDrop] = [await now(), await script()];
    await page.mouse.up();
    await page.waitForTimeout(700);
    times.drop.push(await worstFrame(droppedAt));
    times.dropScript.push((await script()) - beforeDrop);
    await path.landed();
  }
  console.log(`PERF card ${JSON.stringify(Object.fromEntries(Object.entries(times).map(([k, v]) => [k, v.map(Math.round)])))}`);
});
