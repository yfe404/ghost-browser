import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import {
  identity,
  delay,
  runInfo,
  read,
  put,
  erase,
  ledgerStore,
  keys,
  startGuard,
  allocate,
  connect,
  release,
} from "./platform.mjs";
export const idle = 180000,
  maxAge = 900000;
export const sessions = new Map();
let storeP, guardId, guardLock;
const store = () =>
  (storeP ??= ledgerStore(identity.run).catch((e) => {
    storeP = null;
    throw e;
  }));
async function live(id) {
  if (!id) return false;
  const run = await runInfo(id);
  if (run.status !== "RUNNING") return false;
  let beat = await read(run.defaultKeyValueStoreId, "READY");
  return beat?.parent === identity.run && Date.now() - beat.at < 45000;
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
async function guard() {
  if (!guardLock)
    guardLock = ensureGuard().finally(() => {
      guardLock = null;
    });
  return guardLock;
}
export async function reap(parent) {
  const p = await runInfo(parent);
  if (p.actId !== identity.actor) throw Error("Invalid parent");
  const st = await ledgerStore(parent);
  let nonempty = Date.now();
  for (;;) {
    await put(identity.store, "READY", { parent, at: Date.now() });
    let any = false;
    for await (const key of keys(st)) {
      if (!key.startsWith("s_")) continue;
      any = true;
      const r = await read(st, key);
      if (!r || r.parent !== parent) continue;
      if (!r.worker) continue;
      if (
        r.closing ||
        Date.now() - r.last >= idle ||
        Date.now() - r.start >= maxAge
      ) {
        try {
          if (await release(r)) await erase(st, key);
        } catch {
          /* retry on next pass */
        }
      }
    }
    if (any) nonempty = Date.now();
    if (Date.now() - nonempty > 90000) return;
    await delay(10000);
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
export async function open(user, country) {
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
    await guard();
    allocating = true;
    const a = await allocate(country);
    Object.assign(s.rec, a.known);
    await put(st, key, s.rec);
    s.browser = await connect(chromium, a.socket);
    s.page =
      s.browser.contexts()[0]?.pages()[0] ||
      (await s.browser.contexts()[0].newPage());
    sessions.set(id, s);
    s.browser.on("disconnected", () => void close(s).catch(() => {}));
    return s;
  } catch (e) {
    if (s.rec.worker) {
      await close(s).catch(() => {});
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
export function sweepLocal() {
  for (const s of sessions.values())
    if (
      !s.pending &&
      !s.closing &&
      (s.rec.closing ||
        Date.now() - s.rec.last >= idle ||
        Date.now() - s.rec.start >= maxAge)
    )
      void close(s).catch(() => {});
}
