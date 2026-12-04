import test from "node:test";
import assert from "node:assert/strict";
import {
  guardAction,
  recoverKnown,
  initialView,
  idle,
  maxAge,
  guardGrace,
  unknownRetention,
} from "../src/lease-policy.mjs";

test("guard leaves idle decisions to the controller until the extra grace has elapsed", () => {
  const r = { start: 0, last: 0, worker: "test" };
  assert.equal(guardAction(r, idle), "wait");
  assert.equal(guardAction(r, idle + guardGrace), "release");
  r.last = idle - 1000;
  assert.equal(guardAction(r, idle + guardGrace), "wait");
  assert.equal(guardAction(r, maxAge), "release");
  assert.equal(guardAction({ ...r, closing: true }, 1), "release");
});
test("activity immediately before the age deadline does not extend it", () => {
  const start = 10_000;
  const limit = start + maxAge;
  const active = { start, last: limit - 1, worker: "test" };
  assert.equal(guardAction(active, limit - 1), "wait");
  assert.equal(guardAction(active, limit), "release");
});
test("unknown allocation expires distinctly from a confirmed release", () => {
  assert.equal(guardAction({ start: 0 }, unknownRetention - 1), "wait");
  assert.equal(guardAction({ start: 0 }, unknownRetention), "forget-unknown");
});
test("failed initial cleanup retains a retryable session, not a pending placeholder", async () => {
  const s = { id: "a", rec: { worker: "test" } };
  const held = new Map([["a", { pending: true }]]);
  await assert.rejects(
    recoverKnown(held, s, async () => {
      throw Error("offline");
    }),
  );
  assert.equal(held.get("a"), s);
  assert.equal(s.rec.closing, true);
  assert.ok(!s.pending);
  await recoverKnown(held, s, async () => held.delete(s.id));
  assert.equal(held.size, 0);
});
test("allocated session ID survives either initial navigation or initial capture failure", async () => {
  for (const which of ["nav", "capture"]) {
    const fn = (t) => async () => {
      if (t === which) throw Error(t);
    };
    assert.equal(
      await initialView(
        { id: "mine" },
        "https://example.com",
        fn("nav"),
        fn("capture"),
        (e) => e.message,
      ),
      `Session: mine\n${which}`,
    );
  }
});
