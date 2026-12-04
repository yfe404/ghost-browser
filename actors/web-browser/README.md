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
- **Ingress assumption:** use only the authenticated Server Actor endpoint. The app binds sessions to the platform-supplied caller ID; that ID is not a credential. We have not verified that direct container requests are restricted to authenticated platform ingress. If they are not, unauthorized paid opens are possible. Do not share container URLs, enable this for other accounts, or treat route secrecy as authentication. Wider use requires enforced ingress restrictions or a credential verified by the app.
- A controller holds at most two sessions, counting pending opens. A restart loses their handles. A call routed to another controller cannot use the original session.
- Cleanup targets three idle minutes and a fifteen-minute maximum session age. A separate limited-permission run retries releases and checks terminal status. These are not hard platform deadlines: if allocation details are lost or the provider is unavailable, the worker can outlive the session.
- After a controller abort, a worker can stop before its cleanup record is removed. In one test the guard kept retrying a record for a terminal worker and needed operator cleanup. Verify the recorded worker's platform status before treating a record as stale.
- Fifteen minutes is not a guaranteed connection duration. In two live tests the browser ended about five minutes after handout despite continued tool calls, including one test with fresh page reads. The cause is unconfirmed.
- A page action that times out may still have taken effect. Read the resulting page state before repeating an action with side effects.

## Deployment

Use a private, single-tenant Apify Server Actor with the MCP endpoint at `/mcp`, limited run permissions, and `BROWSER_GATEWAY_URL` set to the trusted browser provider's HTTPS origin. It uses the platform's run-scoped token. Do not supply an owner token or publish this Actor to the Store.
