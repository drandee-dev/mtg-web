// Run with: node --test src/lib/insightsCache.test.js
// takeBack (the Undo of a Suggested change) must leave the paid panels alone: they are
// bought answers, and a rewrite that drops them would lose them (audit item w).
import { test } from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const { saveInsights, loadInsights, takeBack } = await import("./insightsCache.js");

test("takeBack leaves a deck's paid panels as they were", () => {
  const panels = {
    optimize: { data: { changes: [{ id: "c1", add: "Opt" }] }, sig: "commander||opt" },
    strategy: { data: { game_plan: "Ramp early" }, sig: "commander||opt" },
  };
  saveInsights("deck-1", { panels, pinned: [], dismissed: ["Ponder"], insightDecided: { c1: "applied" } });
  takeBack("deck-1", { changeId: "c1", add: "Opt", pinned: false, skipped: "Ponder", skippedPin: false });
  const after = loadInsights("deck-1");
  assert.deepEqual(after.panels, panels);
  assert.deepEqual(after.dismissed, []); // the half of Undo it is for did happen
});
