# Web Browser (private prototype)

An MCP client can open a remote browser and use it across tool calls. The client decides what to do; the Actor does not call a model. Each session has its own browser and is bound to the caller's Apify user ID.

## Connect

Point your MCP client at `https://mcp.apify.com?tools=OWNER/web-browser`. Replace `OWNER` with the private Actor owner's username. Send the owner's token in the Authorization header, not the URL. The MCP server prefixes the tool names below with the Actor's name.

## Sessions

Your client calls `open` to create a browser. Save the returned session ID and send it with every later call. Repeating `open` starts another paid browser. A controller holds up to two sessions, including opens in progress.

The Actor starts cleanup after three idle minutes or fifteen minutes from allocation, whichever comes first. Call `close` to end the session sooner. A dead or unknown session returns an error such as `Session not found or expired.`; it never opens a replacement.

## Tools

A page view contains text and element references (`ref`). Each fresh view replaces the previous refs. Make one action at a time and take the next ref from its response. Text responses are limited to 8,000 characters, including continuation hints.

| Tool | Arguments | Result |
|---|---|---|
| `open` | Optional: `url`, `country` (two uppercase letters; default `US`) | Session ID and initial view. If the browser opened but the page could not be read, the ID is still returned. |
| `navigate` | `session`, `url` | Fresh view of the HTTP or HTTPS page. |
| `snapshot` | `session`; optional: `query`, `ref`, `offset` | With no options, a fresh view. A query searches the last snapshot; a ref expands a region; an offset reads more rows. |
| `click` | `session`, `ref` | View after the click, or a message explaining what could not be confirmed. |
| `type` | `session`, `ref`, `text` | Replaces the field's contents and returns a fresh view. |
| `press_key` | `session`, `ref`, `key` | Fresh view after pressing a supported key such as `Enter` or `Escape`. |
| `select` | `session`, `ref`, `label` | Selects a visible option in a native dropdown and returns a fresh view. |
| `scroll` | `session`, `pixels` (−4,000 to 4,000) | Fresh view after scrolling vertically. Negative values scroll up. |
| `screenshot` | `session` | A viewport JPEG of at most 100,000 bytes, or an error. |
| `close` | `session` | `Browser run ended.` after the platform confirms termination; otherwise an error. |

## Example: submit a test form

These calls use shortened tool names and trimmed, illustrative responses. Replace `SESSION` and the sample refs with the values from your own run.

```text
open {"url":"https://www.selenium.dev/selenium/web/web-form.html"}
→ Session: SESSION
  textbox "Text input" [ref=1:e11]

type {"session":"SESSION","ref":"1:e11","text":"Maple"}
→ textbox "Text input" [ref=2:e11]: Maple
  button "Submit" [ref=2:e40]

click {"session":"SESSION","ref":"2:e40"}
→ heading "Form submitted"
  paragraph: Received!

close {"session":"SESSION"}
→ Browser run ended.
```

This Actor does not expose a CDP endpoint.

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
