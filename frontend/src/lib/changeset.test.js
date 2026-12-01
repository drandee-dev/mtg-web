// Run with: node --test src/lib/changeset.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildChanges, countChanges, recCategoryOrFirst, dropDecidedFor, undoDecided } from "./changeset.js";

test("Undo forgets only its own row's applied mark, never a skip", () => {
  const decided = { "rec:Opt": "applied", "fill:Opt": "applied", "up:Sol Ring": "skipped" };
  assert.deepEqual(undoDecided(decided, "fill:Opt"), { "rec:Opt": "applied", "up:Sol Ring": "skipped" });
  assert.deepEqual(undoDecided(decided, "up:Sol Ring"), decided);
  assert.equal(undoDecided(undefined, "rec:Opt"), undefined);
});

test("a card in the deck on screen leaves both lists, but a pinned one stays", () => {
  const recs = { categories: { top_cards: [{ name: "Rhystic Study" }, { name: "Sol Ring" }, { name: "Opt" }] } };
  const fills = { fills: [{ category: "Card draw", suggestions: [{ name: "Rhystic Study" }, { name: "Skullclamp" }] }] };
  const deck = new Set(["Rhystic Study", "Opt"]);
  const out = buildChanges({ recs, recCat: "top_cards", fills, pinned: new Set(["Opt"]), inDeck: (n) => deck.has(n) });
  assert.deepEqual(out.map((c) => c.id), ["rec:Opt", "rec:Sol Ring", "fill:Skullclamp"]);
});

test("the Improve count has a card two lists suggest adding once, and every swap and cut", () => {
  const changes = [
    { id: "rec:Opt", action: "add", add: "Opt" }, { id: "fill:Opt", action: "add", add: "Opt" },
    { id: "0:>Opt", action: "add", add: "Opt" },
    { id: "1:Ponder>Opt", action: "swap", cut: "Ponder", add: "Opt" },
    { id: "up:Brainstorm", action: "swap", cut: "Brainstorm", add: "Opt" },
    { id: "2:Shock>", action: "cut", cut: "Shock" }, { id: "3:Duress>", action: "cut", cut: "Duress" },
  ];
  assert.equal(countChanges(changes), 5);
});

test("a Fill gaps row keeps a reason only when it says more than its heading", () => {
  const fills = { fills: [{ category: "Card draw", count: 5, target: 10, suggestions: [
    { name: "Phyrexian Arena", reason: "Top card draw" },
    { name: "Rhystic Study", reason: "Played in 41% of this commander's decks" },
  ] }] };
  const out = buildChanges({ fills, decided: {} });
  assert.deepEqual(out.map((c) => [c.id, c.role, c.reason]), [
    ["fill:Phyrexian Arena", "Card draw", null],
    ["fill:Rhystic Study", "Card draw", "Played in 41% of this commander's decks."],
  ]);
});

test("a card Fill gaps offers for two roles is one row, under the first", () => {
  // Production, 2026-11-29: Atraxa's Ramp and Card draw both offered The Great Henge.
  const henge = { name: "The Great Henge", reason: "Played in 6% of this commander's decks" };
  const fills = { fills: [
    { category: "Ramp", count: 0, target: 10, suggestions: [henge, { name: "Sol Ring" }] },
    { category: "Card draw", count: 0, target: 10, suggestions: [henge, { name: "Skullclamp" }] },
  ] };
  const out = buildChanges({ fills, decided: {} });
  assert.deepEqual(out.map((c) => [c.id, c.role]), [
    ["fill:The Great Henge", "Ramp"], ["fill:Sol Ring", "Ramp"], ["fill:Skullclamp", "Card draw"],
  ]);
});

test("Look again forgets only the list on screen's decisions", () => {
  const decided = { "rec:Opt": "applied", "up:Sol Ring": "applied", "0:Opt>Ponder": "skipped", "12:>Brainstorm": "applied" };
  assert.deepEqual(dropDecidedFor(decided, "recs"), { "up:Sol Ring": "applied", "0:Opt>Ponder": "skipped", "12:>Brainstorm": "applied" });
  assert.deepEqual(dropDecidedFor(decided, "budget"), { "rec:Opt": "applied", "0:Opt>Ponder": "skipped", "12:>Brainstorm": "applied" });
  assert.deepEqual(dropDecidedFor(decided, "power"), { "rec:Opt": "applied", "up:Sol Ring": "applied" });
  assert.deepEqual(dropDecidedFor(undefined, "power"), {});
  // Given the marks from when it was pressed, it keeps one made since.
  assert.deepEqual(dropDecidedFor(decided, "power", { "0:Opt>Ponder": "skipped" }),
    { "rec:Opt": "applied", "up:Sol Ring": "applied", "12:>Brainstorm": "applied" });
  // Fill gaps (J3): its own ids, so a skip there and one in For this commander stay apart.
  const both = { "rec:Rhystic Study": "applied", "fill:Rhystic Study": "skipped" };
  assert.deepEqual(dropDecidedFor(both, "fills"), { "rec:Rhystic Study": "applied" });
  assert.deepEqual(dropDecidedFor(both, "recs"), { "fill:Rhystic Study": "skipped" });
});

test("an empty suggestion list falls back to the first list with cards", () => {
  // Atraxa's EDHREC page has no high-lift list; Improve opened on it as "Nothing left here".
  const recs = { categories: { high_synergy: [], top_cards: [], creatures: [{ name: "x" }] } };
  assert.equal(recCategoryOrFirst(recs, "high_synergy"), "creatures");
  assert.equal(recCategoryOrFirst(recs, "creatures"), "creatures");
  recs.categories.high_synergy.push({ name: "y" });
  assert.equal(recCategoryOrFirst(recs, "high_synergy"), "high_synergy");
  assert.equal(recCategoryOrFirst(null, "high_synergy"), "high_synergy");
});

const swapsOf = (alternative) => buildChanges({
  budgetSwaps: { v: 2, swaps: [{ card: "Charismatic Conqueror", price: 23.79, alternative }] },
});

test("a budget swap says how often this commander's decks play the pick", () => {
  const [ch] = swapsOf({ name: "Cruel Celebrant", price: 0.85, commander_pct: 34 });
  assert.equal(ch.add, "Cruel Celebrant");
  assert.match(ch.reason, /instead of \$23\.79\. Played in 34% of this commander's decks\.$/);
});

test("a suggestion's percentage is the share of this commander's decks, not EDHREC's synergy", () => {
  const out = buildChanges({
    recCat: "creatures",
    recs: { categories: { creatures: [
      { name: "Pitiless Plunderer", synergy: 0.36, num_decks: 520, potential_decks: 1000 },
      // A negative synergy (kept by EDHREC filtering when inclusion is high) must not print.
      { name: "Sol Ring", synergy: -0.05, num_decks: 910, potential_decks: 1000 },
      { name: "No Data", synergy: 0.4 },
    ] } },
  });
  const reason = (n) => out.find((c) => c.add === n).reason;
  assert.equal(reason("Pitiless Plunderer"), "Played in 52% of this commander's decks.");
  assert.equal(reason("Sol Ring"), "Played in 91% of this commander's decks.");
  assert.equal(reason("No Data"), "Commonly played alongside this commander.");
});

test("a suggestion shows no share under 100 decks, the floor budget swaps use", () => {
  const out = buildChanges({
    recCat: "creatures",
    recs: { categories: { creatures: [
      { name: "Small Sample", num_decks: 6, potential_decks: 12 },
      { name: "Just Enough", num_decks: 50, potential_decks: 100 },
    ] } },
  });
  const reason = (n) => out.find((c) => c.add === n).reason;
  assert.equal(reason("Small Sample"), "Commonly played alongside this commander.");
  assert.equal(reason("Just Enough"), "Played in 50% of this commander's decks.");
});

test("every loaded source is built, whichever list is showing, and a suggestion carries its theme tag", () => {
  const out = buildChanges({
    recCat: "creatures",
    recs: { categories: { creatures: [
      { name: "Sliver Legion", theme_tag: "Sliver" }, { name: "Regal Sliver", theme_tag: "Sliver" }, { name: "Sol Ring", theme_tag: null },
    ] } },
    optimize: { changes: [{ id: "opt:1", action: "cut", cut: "Cultivate" }] },
    budgetSwaps: { swaps: [{ card: "Rhystic Study", price: 25, alternative: { name: "Mystic Remora", price: 4 } }] },
    pinned: new Set(["Sliver Legion"]),
  });
  assert.deepEqual(out.map((c) => c.source), ["rec", "rec", "rec", "optimize", "upgrade"]);
  // A pinned row and an ordinary one take different paths to the tag.
  assert.deepEqual(out.filter((c) => c.source === "rec").map((c) => [c.add, c.themeTag, Boolean(c.isPinned)]),
    [["Sliver Legion", "Sliver", true], ["Regal Sliver", "Sliver", false], ["Sol Ring", null, false]]);
});

test("without commander data the reason has no percentage", () => {
  for (const pct of [null, undefined, 0]) {
    const [ch] = swapsOf({ name: "Blood Artist", price: 2.68, commander_pct: pct });
    assert.doesNotMatch(ch.reason, /commander/);
  }
});
