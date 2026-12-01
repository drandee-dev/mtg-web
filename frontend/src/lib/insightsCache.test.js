// Run with: node --test src/lib/insightsCache.test.js
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { loadInsights, saveInsights, keepAnswer, onAnswer, takeBack } from "./insightsCache.js";

let full = false;
const data = new Map();
globalThis.localStorage = {
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => { if (full) throw new Error("QuotaExceededError"); data.set(k, v); },
  removeItem: (k) => data.delete(k),
};
beforeEach(() => { full = false; data.clear(); });

test("an answer is saved with its signature, beside what the deck already had", () => {
  saveInsights("d1", { panels: { recs: { data: { a: 1 }, sig: "s0" } }, activePanel: "Combos", pinned: ["Opt"] });
  keepAnswer("d1", "optimize", { changes: [] }, "s1");
  const c = loadInsights("d1");
  assert.deepEqual(c.panels.optimize, { data: { changes: [] }, sig: "s1" });
  assert.deepEqual(c.panels.recs, { data: { a: 1 }, sig: "s0" });
  assert.equal(c.activePanel, "Combos");
  assert.deepEqual(c.pinned, ["Opt"]);
  assert.equal(loadInsights("d2"), null);
});

test("an answer can change the applied and skipped marks with it; otherwise they stay", () => {
  saveInsights("d1", { panels: {}, insightDecided: { "0:A>B": "applied" } });
  keepAnswer("d1", "strategy", { s: 1 }, "s1");
  assert.deepEqual(loadInsights("d1").insightDecided, { "0:A>B": "applied" });
  const given = [];
  const close = onAnswer("d1", (...args) => given.push(args[3]({ "0:A>B": "applied", "1:C>D": "skipped" })));
  const forget = (d) => Object.fromEntries(Object.entries(d).filter(([id]) => id !== "0:A>B"));
  keepAnswer("d1", "optimize", { changes: [] }, "s1", forget);
  close();
  assert.deepEqual(loadInsights("d1").insightDecided, {});
  assert.deepEqual(given, [{ "1:C>D": "skipped" }]); // the page's own marks, not the saved ones
});

test("an open deck page gets its own deck's answers only, until it closes", () => {
  const got = [];
  const close = onAnswer("d1", (...args) => got.push(args.slice(0, 3)));
  keepAnswer("d2", "strategy", { s: 2 }, "s2");
  keepAnswer("d1", "strategy", { s: 1 }, "s1");
  close();
  keepAnswer("d1", "strategy", { s: 3 }, "s3");
  assert.deepEqual(got, [["strategy", { s: 1 }, "s1"]]);
  // Saved every time: a page that is just closing may never use what it was given.
  assert.deepEqual(loadInsights("d1").panels.strategy, { data: { s: 3 }, sig: "s3" });
});

test("with storage full an answer is held in memory, until a save works", () => {
  full = true;
  keepAnswer("d1", "optimize", { changes: [1] }, "s1");
  assert.equal(data.size, 0);
  assert.deepEqual(loadInsights("d1").panels.optimize, { data: { changes: [1] }, sig: "s1" });
  full = false;
  saveInsights("d1", { panels: { optimize: { data: { changes: [2] }, sig: "s2" } } });
  data.clear();
  assert.equal(loadInsights("d1"), null); // the copy in memory went with the save
});

// Audit item (w): Undo is for the marks and pins, and must leave the bought answers alone.
test("takeBack leaves a deck's paid panels as they were", () => {
  const panels = {
    optimize: { data: { changes: [{ id: "c1", add: "Opt" }] }, sig: "s1" },
    strategy: { data: { game_plan: "Ramp early" }, sig: "s1" },
  };
  saveInsights("d1", { panels, dismissed: ["Ponder"], insightDecided: { c1: "applied" } });
  takeBack("d1", { changeId: "c1", add: "Opt", pinned: false, skipped: "Ponder", skippedPin: false });
  const c = loadInsights("d1");
  assert.deepEqual(c.panels, panels);
  assert.deepEqual(c.dismissed, []); // the half of Undo it is for did happen
});
