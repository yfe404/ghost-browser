import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import {
  identity,
  delay,
  runInfo,
  read,
  put,
  erase,
  keys,
  startGuard,
  allocate,
  pingProvider,
  connect,
  release,
} from "./platform.mjs";
import { idle, maxAge, guardAction, recoverKnown } from "./lease-policy.mjs";
export const sessions = new Map();
let guardId, guardLock;
const store = () => identity.store;
async function live(id) {
  if (!id) return false;
  const run = await runInfo(id);
  if (run.status !== "RUNNING") return false;
  let beat = await read(run.defaultKeyValueStoreId, "READY");
  return (
    beat?.parent === identity.run &&
    !beat.retiring &&
    Date.now() - beat.at < 45000
  );
}
async function ensureGuard() {
  if (await live(guardId)) return;
  guardId = await startGuard();
  for (let i = 0; i < 30; i++) {
    if (await live(guardId)) return;
    await delay(600);
  }
  throw Error("Cleanup guard not ready; no browser allocated.");
}
async function guard(key) {
  if (!guardLock)
    guardLock = ensureGuard().finally(() => {
      guardLock = null;
    });
  await guardLock;
  const g = await runInfo(guardId);
  for (let i = 0; i < 30; i++) {
    const beat = await read(g.defaultKeyValueStoreId, "READY");
    if (
      beat?.parent === identity.run &&
      !beat.retiring &&
      beat.seen?.includes(key) &&
      Date.now() - beat.at < 45000
    )
      return;
    if (beat?.retiring) break;
    await delay(500);
  }
  throw Error(
    "Cleanup guard did not acknowledge the session; no browser allocated.",
  );
}
export async function reap(parent) {
  const p = await runInfo(parent);
  if (p.actId !== identity.actor) throw Error("Invalid parent");
  const st = p.defaultKeyValueStoreId;
  let nonempty = Date.now();
  const completed = new Map();
  for (;;) {
    const seen = [];
    for await (const key of keys(st)) {
      if (!key.startsWith("s_")) continue;
      const r = await read(st, key);
      if (!r || r.parent !== parent) continue;
      const marker = r.worker ?? "unknown";
      if (completed.get(key) === marker) continue;
      const failure = (step, status) =>
        put(identity.store, "ERROR_" + key, { step, status });
      let action = guardAction(r, Date.now());
      if (action !== "wait") {
        try {
          const current = await read(st, key);
          if (!current) continue;
          if (
            current.worker === r.worker &&
            guardAction(current, Date.now()) === action &&
            (action === "forget-unknown" ||
              (await release(current, 15000, failure)))
          ) {
            // Commit the outcome to the guard's own store before attempting optional parent cleanup.
            await put(identity.store, "DONE_" + key, {
              worker: r.worker ?? null,
              outcome: r.worker
                ? "terminal verified"
                : "expired without worker identity",
              at: Date.now(),
            });
            completed.set(key, marker);
            try {
              await erase(st, key);
            } catch (e) {
              await failure("lease delete", e.status ?? null);
            }
            continue;
          }
        } catch {
          /* Retry unconfirmed outcomes. */
        }
      }
      seen.push(key);
    }
    if (seen.length) nonempty = Date.now();
    const retiring = Date.now() - nonempty > 90000;
    await put(identity.store, "READY", {
      parent,
      at: Date.now(),
      seen,
      retiring,
    });
    if (retiring) return;
    await delay(5000);
  }
}
export function validURL(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    throw Error("Invalid URL.");
  }
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw Error("Only http and https URLs without credentials are supported.");
  return u.href;
}
let stopping = false;
export async function shutdown() {
  stopping = true;
  await Promise.allSettled(
    [...sessions.values()].filter((s) => !s.pending).map(close),
  );
}
export async function open(user, country) {
  if (stopping) throw Error("Session service is stopping.");
  if (sessions.size >= 2) throw Error("This run already holds two sessions.");
  const id = randomUUID(),
    key = "s_" + id;
  sessions.set(id, { pending: true });
  const s = {
    id,
    key,
    user,
    queue: Promise.resolve(),
    rec: { parent: identity.run, start: Date.now(), last: Date.now() },
  };
  let st,
    allocating = false;
  try {
    st = await store();
    await put(st, key, s.rec);
    await guard(key);
    allocating = true;
    const a = await allocate(country);
    Object.assign(s.rec, a.known);
    await put(st, key, s.rec);
    await put(st, "METRIC_" + key, {
      start: s.rec.start,
      handout: Date.now(),
      worker: s.rec.worker,
      guard: guardId,
    });
    if (stopping) throw Error("Session service is stopping.");
    s.browser = await connect(chromium, a.socket);
    s.page =
      s.browser.contexts()[0]?.pages()[0] ||
      (await s.browser.contexts()[0].newPage());
    sessions.set(id, s);
    if (stopping) throw Error("Session service is stopping.");
    s.browser.on("disconnected", () => void close(s).catch(() => {}));
    s.capTimer = setTimeout(
      () => {
        console.log("Controller age deadline: releasing worker", s.rec.worker);
        void close(s).catch(() => {});
      },
      Math.max(0, s.rec.start + maxAge - Date.now()),
    );
    s.capTimer.unref();
    return s;
  } catch (e) {
    if (s.rec.worker) {
      await recoverKnown(sessions, s, close).catch(() => {});
    } else if (!allocating) {
      if (st) await erase(st, key).catch(() => {});
      sessions.delete(id);
    } else {
      sessions.delete(id); /* Lost reply: retain unknown ledger record. */
    }
    throw e;
  }
}
export async function close(s) {
  if (s.closing) return s.closing;
  const work = (async () => {
    const st = await store();
    s.rec.closing = true;
    clearTimeout(s.capTimer);
    await put(st, s.key, s.rec);
    await s.browser?.close().catch(() => {});
    if (!(await release(s.rec)))
      throw Error("Release pending; terminal status not confirmed.");
    await erase(st, s.key);
    sessions.delete(s.id);
  })();
  s.closing = work;
  try {
    await work;
  } finally {
    if (sessions.has(s.id)) s.closing = null;
  }
}
export async function withSession(user, id, fn) {
  const s = sessions.get(id);
  if (!s || s.user !== user || s.pending || s.rec.closing)
    throw Error("Session not found or expired.");
  const execute = async () => {
    if (
      s.rec.closing ||
      Date.now() - s.rec.start >= maxAge ||
      Date.now() - s.rec.last >= idle
    )
      throw Error("Session expired.");
    s.rec.last = Date.now();
    await put(await store(), s.key, s.rec);
    return fn(s);
  };
  const job = s.queue.then(execute);
  s.queue = job.catch(() => {});
  return job;
}
let nextPing = 0;
export function sweepLocal() {
  if (
    Date.now() >= nextPing &&
    [...sessions.values()].some((s) => !s.pending && !s.rec.closing)
  ) {
    nextPing = Date.now() + 60_000;
    void pingProvider().catch(() => console.warn("Provider heartbeat failed."));
  }
  for (const s of sessions.values())
    if (
      !s.pending &&
      !s.closing &&
      (s.rec.closing ||
        Date.now() - s.rec.last >= idle ||
        Date.now() - s.rec.start >= maxAge)
    ) {
      if (!s.rec.closing && Date.now() - s.rec.start >= maxAge)
        console.log("Controller age deadline: releasing worker", s.rec.worker);
      void close(s).catch(() => {});
    }
}
