// Run with: node --test src/lib/paidCalls.test.js
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { runPaidCall, isPaidCallRunning, subscribePaidCalls, PAID_CALL_LIMIT_MS } from "./paidCalls.js";

// Every test has its own deck and a mocked clock, so one that fails with its call still
// out can't fail the next test, or keep Node open on a real 5.5-minute timer.
beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

// Lets an answer reach `keep`.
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
  const call = runPaidCall("twice", "optimize", a.send, a.keep);
  assert.equal(runPaidCall("twice", "optimize", a.send, a.keep), null);
  const other = [runPaidCall("twice", "strategy", async () => 1, () => {}), runPaidCall("twice-2", "optimize", async () => 1, () => {})];
  assert.ok(other[0] && other[1]);
  a.answer("A");
  assert.equal(await call, "A");
  await Promise.all(other);
  assert.equal(a.sent, 1);
  assert.deepEqual(a.kept, ["A"]);
  assert.equal(isPaidCallRunning("twice", "optimize"), false);
});

test("a failed call, or one that can't be sent, clears its record and keeps nothing", async () => {
  const a = held();
  const call = runPaidCall("failed", "optimize", a.send, a.keep);
  a.fail(new Error("no"));
  await assert.rejects(call, /no/);
  assert.equal(isPaidCallRunning("failed", "optimize"), false);
  await assert.rejects(runPaidCall("failed", "optimize", () => { throw new Error("bad deck"); }, a.keep), /bad deck/);
  assert.equal(isPaidCallRunning("failed", "optimize"), false);
  assert.deepEqual(a.kept, []);
});

// Directly, because in the app a passing toast or analysis redraws the page anyway.
test("the page is told when a call starts and when it ends", async () => {
  const seen = [];
  const stop = subscribePaidCalls(() => seen.push(isPaidCallRunning("told", "optimize")));
  const a = held();
  const call = runPaidCall("told", "optimize", a.send, a.keep);
  assert.deepEqual(seen, [true]);
  a.answer("A");
  await call;
  assert.deepEqual(seen, [true, false]);
  stop();
  await runPaidCall("told", "optimize", async () => 1, () => {});
  assert.equal(seen.length, 2);
});

// The two below check the limit by what it does, not by awaiting it: a limit that never
// came would leave them waiting.
test("at the limit the call can be made again, and a later answer is still kept", async () => {
  const a = held();
  let error = null;
  runPaidCall("limit", "optimize", a.send, a.keep).catch((e) => { error = e; });
  mock.timers.tick(PAID_CALL_LIMIT_MS - 1);
  await settle();
  assert.equal(isPaidCallRunning("limit", "optimize"), true);
  mock.timers.tick(1);
  await settle();
  assert.match(String(error), /too long/);
  assert.equal(isPaidCallRunning("limit", "optimize"), false);
  a.answer("late");
  await settle();
  assert.deepEqual(a.kept, ["late"]);
});

test("once a newer call has started, the old answer is dropped and doesn't end it", async () => {
  const old = held();
  runPaidCall("newer", "optimize", old.send, old.keep).catch(() => {});
  mock.timers.tick(PAID_CALL_LIMIT_MS);
  await settle();
  const next = held();
  const call = runPaidCall("newer", "optimize", next.send, next.keep);
  assert.ok(call, "the limit let a newer call start");
  old.answer("old");
  await settle();
  assert.deepEqual(old.kept, []);
  assert.equal(isPaidCallRunning("newer", "optimize"), true);
  next.answer("new");
  await call;
  assert.deepEqual(next.kept, ["new"]);
});
