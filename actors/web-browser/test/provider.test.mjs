import test from "node:test";
import assert from "node:assert/strict";

// Only simulated platform calls are permitted in these tests.
process.env.ACTOR_ID = "testActor";
process.env.ACTOR_RUN_ID = "guard";
process.env.ACTOR_DEFAULT_KEY_VALUE_STORE_ID = "own";
process.env.BROWSER_GATEWAY_URL = "https://provider.example";
const { allocate, pingProvider } = await import("../src/platform.mjs");
const { reap } = await import("../src/lifecycle.mjs");
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });

test("provider reserves 15 minutes only on allocation; heartbeat does not allocate", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname;
    calls.push([path, init.method, init.headers["x-ghost-minutes"]]);
    if (path === "/v1/sessions") return json({ session: "s" });
    if (path === "/v1/sessions/s/browser")
      return json({
        browserId: "b",
        workerRunId: "w",
        cdp: { webSocketDebuggerUrl: "wss://test.runs.apify.net/connect" },
      });
    if (path === "/healthz") return json({ ok: true });
    throw Error("Unexpected request");
  });
  await allocate("US");
  await pingProvider();
  assert.deepEqual(calls, [
    ["/v1/sessions", "POST", undefined],
    ["/v1/sessions/s/browser", "POST", "15"],
    ["/healthz", "GET", undefined],
  ]);
});

test("guard retires on a verified terminal worker even if parent lease deletion is denied", async (t) => {
  let now = 1_000_000;
  const own = new Map(),
    lease = { start: 1, last: 1, worker: "testWorker", parent: "parent" };
  let deletes = 0,
    statusReads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    now += ms;
    queueMicrotask(fn);
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = new URL(url).pathname;
    if (now > 1_120_000) throw Error("Guard did not retire");
    if (path.endsWith("/actor-runs/parent"))
      return json({
        data: { actId: "testActor", defaultKeyValueStoreId: "parentStore" },
      });
    if (path.endsWith("/actor-runs/testWorker")) {
      statusReads++;
      return json({ data: { status: "ABORTED" } });
    }
    if (path.endsWith("/parentStore/keys"))
      return json({
        data: { items: [{ key: "s_example" }], isTruncated: false },
      });
    if (path.endsWith("/parentStore/records/s_example")) {
      if (init.method === "DELETE") {
        deletes++;
        return json({}, 403);
      }
      return json(lease);
    }
    if (path.includes("/own/records/") && init.method === "PUT") {
      own.set(path.split("/").pop(), JSON.parse(init.body));
      return json({});
    }
    throw Error("Unexpected request");
  });
  await reap("parent");
  assert.equal(statusReads, 1);
  assert.equal(deletes, 1);
  assert.equal(own.get("DONE_s_example").outcome, "terminal verified");
  assert.deepEqual(own.get("ERROR_s_example"), {
    step: "lease delete",
    status: 403,
  });
  assert.deepEqual(own.get("READY").seen, []);
  assert.ok(own.get("READY").retiring);
});
