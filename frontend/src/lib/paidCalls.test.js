// Run with: node --test src/lib/paidCalls.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { runPaidCall, isPaidCallRunning, subscribePaidCalls, PAID_CALL_LIMIT_MS } from "./paidCalls.js";

// Lets an answer reach `keep`. No timer: the tests that need this have mocked them.
const settle = async () => { for (let i = 0; i < 10; i += 1) await null; };
function held() {
  const h = { sent: 0, kept: [] };
  h.reply = new Promise((ok, fail) => { h.answer = ok; h.fail = fail; });
  h.send = () => { h.sent += 1; return h.reply; };
  h.keep = (r) => h.kept.push(r);
  return h;
}

test("the same call can't start twice for a deck; other kinds and decks can", async () => {
  const a = held();
  const call = runPaidCall("d1", "optimize", a.send, a.keep);
  assert.equal(runPaidCall("d1", "optimize", a.send, a.keep), null);
  const other = [runPaidCall("d1", "strategy", async () => 1, () => {}), runPaidCall("d2", "optimize", async () => 1, () => {})];
  assert.ok(other[0] && other[1]);
  a.answer("A");
  assert.equal(await call, "A");
  await Promise.all(other);
  assert.equal(a.sent, 1);
  assert.deepEqual(a.kept, ["A"]);
  assert.equal(isPaidCallRunning("d1", "optimize"), false);
});

test("a failed call, or one that can't be sent, clears its record and keeps nothing", async () => {
  const a = held();
  const call = runPaidCall("d1", "optimize", a.send, a.keep);
  a.fail(new Error("no"));
  await assert.rejects(call, /no/);
  assert.equal(isPaidCallRunning("d1", "optimize"), false);
  await assert.rejects(runPaidCall("d1", "optimize", () => { throw new Error("bad deck"); }, a.keep), /bad deck/);
  assert.equal(isPaidCallRunning("d1", "optimize"), false);
  assert.deepEqual(a.kept, []);
});

// Directly, because in the app a passing toast or analysis redraws the page anyway.
test("the page is told when a call starts and when it ends", async () => {
  const seen = [];
  const stop = subscribePaidCalls(() => seen.push(isPaidCallRunning("d1", "optimize")));
  const a = held();
  const call = runPaidCall("d1", "optimize", a.send, a.keep);
  assert.deepEqual(seen, [true]);
  a.answer("A");
  await call;
  assert.deepEqual(seen, [true, false]);
  stop();
  await runPaidCall("d1", "optimize", async () => 1, () => {});
  assert.equal(seen.length, 2);
});

// A time limit of their own: without the call's limit these would wait for ever.
test("at the limit the call can be made again, and a later answer is still kept", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = held();
  const call = runPaidCall("d1", "optimize", a.send, a.keep);
  const late = assert.rejects(call, /too long/);
  t.mock.timers.tick(PAID_CALL_LIMIT_MS - 1);
  assert.equal(isPaidCallRunning("d1", "optimize"), true);
  t.mock.timers.tick(1);
  await late;
  assert.equal(isPaidCallRunning("d1", "optimize"), false);
  a.answer("late");
  await settle();
  assert.deepEqual(a.kept, ["late"]);
});

test("once a newer call has started, the old answer is dropped and doesn't end it", { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const old = held();
  const late = assert.rejects(runPaidCall("d1", "optimize", old.send, old.keep), /too long/);
  t.mock.timers.tick(PAID_CALL_LIMIT_MS);
  await late;
  const next = held();
  const call = runPaidCall("d1", "optimize", next.send, next.keep);
  old.answer("old");
  await settle();
  assert.deepEqual(old.kept, []);
  assert.equal(isPaidCallRunning("d1", "optimize"), true);
  next.answer("new");
  await call;
  assert.deepEqual(next.kept, ["new"]);
});
