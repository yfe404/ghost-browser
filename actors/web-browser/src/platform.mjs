// The runtime token stays inside this module; never include service URLs or raw transport errors in tool output.
const e = process.env;
export const identity = {
  run: e.ACTOR_RUN_ID,
  actor: e.ACTOR_ID,
  user: e.ACTOR_USER_ID,
  store:
    e.ACTOR_DEFAULT_KEY_VALUE_STORE_ID || e.APIFY_DEFAULT_KEY_VALUE_STORE_ID,
};
const api = "https://api.apify.com/v2";
const headers = () => ({
  authorization: `Bearer ${e.APIFY_TOKEN}`,
  "content-type": "application/json",
});
export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const ended = (s) =>
  ["SUCCEEDED", "ABORTED", "FAILED", "TIMED-OUT"].includes(s);
function id(value) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(value || ""))
    throw Error("Invalid service identifier");
  return value;
}
async function request(
  url,
  method = "GET",
  value,
  optional = false,
  extra = {},
) {
  const res = await fetch(url, {
    method,
    headers: { ...headers(), ...extra },
    body: value === undefined ? undefined : JSON.stringify(value),
    redirect: "error",
    signal: AbortSignal.timeout(45000),
  });
  if (optional && res.status === 404) return null;
  if (!res.ok)
    throw Object.assign(Error(`Service returned HTTP ${res.status}`), {
      status: res.status,
    });
  let body = await res.text();
  return body ? JSON.parse(body) : null;
}
export const runInfo = async (rid) =>
  (await request(`${api}/actor-runs/${id(rid)}`)).data;
export const read = (store, key) =>
  request(
    `${api}/key-value-stores/${id(store)}/records/${id(key)}`,
    "GET",
    undefined,
    true,
  );
export const put = (store, key, value) =>
  request(
    `${api}/key-value-stores/${id(store)}/records/${id(key)}`,
    "PUT",
    value,
  );
export const erase = (store, key) =>
  request(
    `${api}/key-value-stores/${id(store)}/records/${id(key)}`,
    "DELETE",
    undefined,
    true,
  );
export async function* keys(store) {
  let after = "";
  do {
    const { data } = await request(
      `${api}/key-value-stores/${id(store)}/keys?limit=100${after ? "&exclusiveStartKey=" + encodeURIComponent(after) : ""}`,
    );
    for (const item of data.items) yield item.key;
    after = data.isTruncated ? data.nextExclusiveStartKey : "";
  } while (after);
}
export async function startGuard() {
  const build = (await runInfo(identity.run)).buildNumber;
  if (!/^\d+\.\d+\.\d+$/.test(build))
    throw Error("Cannot verify controller build.");
  return (
    await request(
      `${api}/acts/${id(identity.actor)}/runs?timeout=4200&memory=256&build=${encodeURIComponent(build)}`,
      "POST",
      { mode: "reaper", parent: identity.run },
    )
  ).data.id;
}
export function releaseRoute(host, browser) {
  if (!/^[a-z0-9-]+\.runs\.apify\.net$/.test(host))
    throw Error("Invalid browser provider host");
  return `https://${host}/v1/sessions/${id(browser)}`;
}
function gatewayOrigin() {
  const g = new URL(e.BROWSER_GATEWAY_URL);
  if (
    g.protocol !== "https:" ||
    g.origin !== g.href.replace(/\/$/, "") ||
    g.username ||
    g.password
  )
    throw Error("Invalid configured provider");
  return g.origin;
}
export async function pingProvider() {
  const result = await request(`${gatewayOrigin()}/healthz`);
  if (result?.ok !== true) throw Error("Provider health check failed.");
}
export async function allocate(country) {
  const origin = gatewayOrigin();
  const m = await request(`${origin}/v1/sessions`, "POST", {});
  const a = await request(
    `${origin}/v1/sessions/${id(m.session)}/browser`,
    "POST",
    { country },
    false,
    { "x-ghost-minutes": "15" },
  );
  const socket = new URL(a.cdp.webSocketDebuggerUrl);
  if (
    socket.protocol !== "wss:" ||
    socket.port ||
    socket.username ||
    socket.password
  )
    throw Error("Invalid browser transport");
  socket.search = "";
  socket.hash = "";
  releaseRoute(socket.hostname, a.browserId);
  return {
    known: {
      host: socket.hostname,
      browser: id(a.browserId),
      worker: id(a.workerRunId),
    },
    socket: socket.href,
  };
}
export async function connect(chromium, socket) {
  return chromium.connectOverCDP(socket, {
    headers: headers(),
    timeout: 18000,
  });
}
export async function release(
  record,
  deadline = 15000,
  onFailure = async () => {},
) {
  if (!record.worker) return false;
  const status = async () => {
    try {
      return ended((await runInfo(record.worker)).status);
    } catch (e) {
      await onFailure("status read", e.status ?? null);
      throw e;
    }
  };
  if (await status()) return true;
  try {
    await request(releaseRoute(record.host, record.browser), "DELETE");
  } catch (e) {
    await onFailure("release", e.status ?? null);
    /* only platform state confirms completion */
  }
  const until = Date.now() + deadline;
  do {
    if (await status()) return true;
    await delay(600);
  } while (Date.now() < until);
  return false;
}
