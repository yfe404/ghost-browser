# Web Browser (private prototype)

An MCP client can open a remote browser and use it across tool calls. The client decides what to do; the Actor does not call a model. Each session has its own browser and is bound to the caller's Apify user ID.

## Use a session

Connect your client to `https://mcp.apify.com?tools=OWNER/web-browser`, replacing `OWNER` with the private Actor owner's username. Send the owner's authorization in the HTTP header, not the URL. The MCP server prefixes the following tool names with the Actor's name.

1. Call `open` with `{"url":"https://example.com"}`. Save the returned session ID. An optional two-letter `country` selects a proxy country; the default is `US`. Repeating `open` starts another paid session.
2. Pass the session ID as `session` to `navigate`, `snapshot`, `click`, `type`, `press_key`, `scroll`, `select`, or `screenshot`. For example, `snapshot` with `query: "Example"` searches the last snapshot. Actions that target an element take its `ref` from the returned view.
3. Call `close` with the session ID. A successful response means the browser run reached a final platform status.

A fresh view replaces the previous refs. Two actions sent together with refs from the same view can leave the second action with an expired ref. Queries, region expansion (`ref`), and an `offset` read the stored generation; omit all three to capture the current page. Text responses are capped at 8,000 characters, including the continuation hint. There is no CDP endpoint on this Actor.

## Limits

- **Private demo only.** The Actor checks URL schemes but does not enforce a public-internet-only destination policy, including for redirects and subresources. Isolated browser storage does not restrict network destinations. See [ADR 0006](docs/adr/0006-no-destination-policy-private-demo-only.md).
- **Ingress assumption:** use only the authenticated Server Actor endpoint. The app binds sessions to the platform-supplied caller ID; that ID is not a credential. Direct container requests reach the app without platform authentication: an unauthenticated readiness request reached the handler, and the MCP handler rejected a missing caller ID. The app does not independently verify identity on that path, so unauthorized paid opens are a risk. No impersonation or unauthorized allocation was tested. Do not share container URLs, enable this for other accounts, or treat route secrecy as authentication. Wider use requires enforced ingress restrictions or a credential verified by the app.
- A controller holds at most two sessions, counting pending opens. A restart loses their handles. A call routed to another controller cannot use the original session.
- Cleanup starts after three idle minutes or at fifteen minutes from allocation. The Actor requests a fifteen-minute provider reservation and sends health checks while a browser is live. A healthy provider releases the browser when the reservation expires, even if the Actor never sends a close. This is not a hard worker deadline if the provider fails without cleaning up.
- A separate limited-permission guard verifies terminal worker status. It records that result in its own run store and does not need permission to delete a crashed controller's lease record to retire. A remaining lease record alone does not mean a worker is still running; check the terminal receipt and platform status.
- The full reservation is not a guarantee of connection time: disconnects, shutdowns and idle cleanup can end a session sooner.
- A page action that times out may still have taken effect. Read the resulting page state before repeating an action with side effects.

## Deployment

Use a private, single-tenant Apify Server Actor with the MCP endpoint at `/mcp`, limited run permissions, and `BROWSER_GATEWAY_URL` set to the trusted browser provider's HTTPS origin. It uses the platform's run-scoped token. Do not supply an owner token or publish this Actor to the Store.
