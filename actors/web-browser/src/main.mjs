import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { identity, read } from "./platform.mjs";
import {
  open,
  close,
  validURL,
  withSession,
  reap,
  sweepLocal,
  shutdown,
} from "./lifecycle.mjs";
import { capture, render, target } from "./view.mjs";
import { initialView } from "./lease-policy.mjs";
const sid = z.string().uuid(),
  element = z.string().max(80),
  url = z.string().max(4000),
  timeout = 10000;
const out = (t) => ({ content: [{ type: "text", text: t.slice(0, 8000) }] });
function failure(e) {
  const msg = String(e?.message || "");
  const blocker = msg
    .split("\n")
    .find((x) => x.includes("intercepts pointer events"));
  if (blocker) {
    let tag = blocker.match(/<([a-z0-9-]+)\b/i)?.[1];
    return `Click intercepted by another ${tag || "page element"}. The target did not receive the click.`;
  }
  if (/element was detached|element is detached/i.test(msg))
    return "The target detached during the action; its outcome was not confirmed.";
  if (
    /element is not visible|element is not stable|element is not enabled/i.test(
      msg,
    )
  )
    return "The target did not remain visible, stable and enabled for the action.";
  if (
    /waiting for locator\('aria-ref=/.test(msg) &&
    !/locator resolved to/.test(msg)
  )
    return "The referenced target could not be resolved before the deadline.";
  if (/Timeout|timeout/i.test(msg))
    return "The browser operation timed out; its outcome was not confirmed.";
  const net = msg.match(/net::[A-Z_]+/);
  if (net) return "Navigation failed: " + net[0];
  if (
    /^(Invalid URL|Only http|Session |Reference |Release pending|Cleanup guard|This run already|Service returned HTTP|Click unconfirmed:)/.test(
      msg,
    )
  )
    return msg.slice(0, 220);
  return "Browser operation failed; its outcome was not confirmed.";
}
async function navigate(s, value) {
  await s.page.goto(validURL(value), {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });
}
async function pageView(s, prefix = "") {
  await capture(s);
  return render(s, {}, prefix);
}
function server(user) {
  const m = new McpServer({ name: "web-browser", version: "0.1.0" });
  function add(name, description, schema, fn, ro = false, dest = false) {
    m.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        annotations: {
          title: name.replaceAll("_", " "),
          readOnlyHint: ro,
          destructiveHint: dest,
          idempotentHint: ro,
          openWorldHint: true,
        },
      },
      async (a) => {
        try {
          return out(await fn(a));
        } catch (e) {
          return { ...out(failure(e)), isError: true };
        }
      },
    );
  }
  add(
    "open",
    "Starts a paid, isolated browser session and returns its ID. Repeating this call starts another session.",
    {
      country: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .default("US"),
      url: url.optional(),
    },
    async (a) => {
      if (a.url) validURL(a.url);
      let s = await open(user, a.country);
      return initialView(s, a.url, navigate, pageView, failure);
    },
  );
  add(
    "navigate",
    "Opens an HTTP or HTTPS URL in the named session and returns a fresh page view.",
    { session: sid, url },
    (a) =>
      withSession(user, a.session, async (s) => {
        await navigate(s, a.url);
        return pageView(s);
      }),
  );
  add(
    "snapshot",
    "Returns a fresh page view. A query, offset or region reference reads the last view without refreshing it.",
    {
      session: sid,
      ref: element.optional(),
      query: z.string().min(1).max(240).optional(),
      offset: z.number().int().min(0).optional(),
    },
    (a) =>
      withSession(user, a.session, async (s) => {
        if (!s.rows || (!a.ref && !a.query && a.offset === undefined))
          await capture(s);
        return render(s, a);
      }),
    true,
  );
  add(
    "close",
    "Ends the named session and reports whether the browser run reached a final status.",
    { session: sid },
    (a) =>
      withSession(user, a.session, async (s) => {
        await close(s);
        return "Browser run ended.";
      }),
    false,
    true,
  );
  add(
    "click",
    "Clicks a referenced page element and returns a fresh view.",
    { session: sid, ref: element },
    (a) =>
      withSession(user, a.session, async (s) => {
        const locator = s.page.getByRef(target(s, a.ref));
        try {
          await locator.click({ timeout });
        } catch (e) {
          const detail = failure(e);
          if (detail.startsWith("The browser operation timed out")) {
            // Observe current state only. It does not prove what blocked the original click.
            const present = await locator.count().catch(() => null);
            const visible =
              present === 1
                ? await locator.isVisible().catch(() => null)
                : null;
            const after =
              present === 0
                ? "Target no longer resolves."
                : visible === false
                  ? "Target is now hidden."
                  : "No specific blocker was reported.";
            throw Error(`Click unconfirmed: ${after}`);
          }
          throw e;
        }
        try {
          return await pageView(s);
        } catch {
          return "Click completed; the resulting view could not be captured.";
        }
      }),
    false,
    true,
  );
  add(
    "type",
    "Replaces the text in a referenced input and returns a fresh view.",
    { session: sid, ref: element, text: z.string().max(12000) },
    (a) =>
      withSession(user, a.session, async (s) => {
        await s.page.getByRef(target(s, a.ref)).fill(a.text, { timeout });
        return pageView(s);
      }),
    false,
    true,
  );
  add(
    "press_key",
    "Presses a key on a referenced element and returns a fresh view.",
    {
      session: sid,
      ref: element,
      key: z.enum([
        "Enter",
        "Tab",
        "Escape",
        "ArrowDown",
        "ArrowUp",
        "Space",
        "Backspace",
        "End",
        "Home",
      ]),
    },
    (a) =>
      withSession(user, a.session, async (s) => {
        await s.page.getByRef(target(s, a.ref)).press(a.key, { timeout });
        return pageView(s);
      }),
    false,
    true,
  );
  add(
    "scroll",
    "Scrolls the page vertically by the given number of CSS pixels and returns a fresh view.",
    { session: sid, pixels: z.number().int().min(-4000).max(4000) },
    (a) =>
      withSession(user, a.session, async (s) => {
        await s.page.evaluate(
          (d) => window.scrollBy({ top: d, behavior: "instant" }),
          a.pixels,
        );
        return pageView(s);
      }),
  );
  add(
    "select",
    "Selects an option by its visible label in a referenced native select element.",
    { session: sid, ref: element, label: z.string().min(1).max(300) },
    (a) =>
      withSession(user, a.session, async (s) => {
        await s.page
          .getByRef(target(s, a.ref))
          .selectOption({ label: a.label }, { timeout });
        return pageView(s);
      }),
    false,
    true,
  );
  m.registerTool(
    "screenshot",
    {
      description:
        "Returns a viewport JPEG of the named session, up to 100 KB.",
      inputSchema: { session: sid },
      annotations: {
        title: "screenshot",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (a) => {
      try {
        return await withSession(user, a.session, async (s) => {
          for (const quality of [60, 30, 10, 1]) {
            const data = await s.page.screenshot({
              type: "jpeg",
              quality,
              scale: "css",
              timeout,
            });
            if (data.length <= 100000)
              return {
                content: [
                  {
                    type: "image",
                    mimeType: "image/jpeg",
                    data: data.toString("base64"),
                  },
                ],
              };
          }
          return {
            ...out("Viewport could not be encoded within the JPEG size limit."),
            isError: true,
          };
        });
      } catch (e) {
        return { ...out(failure(e)), isError: true };
      }
    },
  );
  return m;
}
async function main() {
  const input = await read(identity.store, "INPUT");
  if (input?.mode === "reaper") {
    await reap(input.parent);
    return;
  }
  const timer = setInterval(sweepLocal, 5000);
  timer.unref();
  let inspectUntil = Number(process.env.INSPECT_HEADER_NAMES_UNTIL) || 0;
  const serverHttp = http
    .createServer(async (req, res) => {
      if (req.url === "/" && req.method === "GET") {
        res.writeHead(200).end("Ready");
        return;
      }
      if (req.url !== "/mcp") {
        res.writeHead(404).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" }).end();
        return;
      }
      const user = req.headers["x-apify-user-id"];
      if (
        typeof user !== "string" ||
        !user ||
        user !== (identity.user || process.env.APIFY_USER_ID)
      ) {
        res.writeHead(403).end();
        return;
      }
      if (Date.now() < inspectUntil) {
        inspectUntil = 0;
        console.log(
          "Standby request header names:",
          Object.keys(req.headers).sort().join(", "),
        );
      }
      let m, transport;
      try {
        m = server(user);
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void transport.close();
          void m.close();
        });
        await m.connect(transport);
        await transport.handleRequest(req, res);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    })
    .listen(
      Number(
        process.env.ACTOR_STANDBY_PORT ||
          process.env.ACTOR_WEB_SERVER_PORT ||
          8080,
      ),
      "0.0.0.0",
    );
  const stop = async () => {
    clearInterval(timer);
    serverHttp.close();
    const deadline = setTimeout(() => process.exit(1), 25000);
    deadline.unref();
    try {
      await shutdown();
    } finally {
      clearTimeout(deadline);
    }
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
main().catch(() => {
  console.error("Actor failed to initialize.");
  process.exitCode = 1;
});
