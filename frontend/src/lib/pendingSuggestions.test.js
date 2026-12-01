// Run with: node --test src/lib/pendingSuggestions.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { keepNames, namesFor, dropNames } from "./pendingSuggestions.js";

test("names come back for the commander and format they were asked under, until dropped", () => {
  keepNames("d1", ["Opt"], "Atraxa", "commander");
  assert.deepEqual(namesFor("d1", "Atraxa", "commander"), ["Opt"]);
  assert.equal(namesFor("d2", "Atraxa", "commander"), null);
  dropNames("d1");
  assert.equal(namesFor("d1", "Atraxa", "commander"), null);
});

test("names asked under another commander or format are gone for good, even if it changes back", () => {
  keepNames("d1", ["Opt"], "Atraxa", "commander");
  assert.equal(namesFor("d1", "Krenko", "commander"), null);
  assert.equal(namesFor("d1", "Atraxa", "commander"), null);
  keepNames("d1", ["Opt"], "Atraxa", "commander");
  assert.equal(namesFor("d1", "Atraxa", "paupercommander"), null);
  assert.equal(namesFor("d1", "Atraxa", "commander"), null);
});
