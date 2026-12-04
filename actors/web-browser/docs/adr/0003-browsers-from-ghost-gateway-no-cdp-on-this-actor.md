---
status: proposed
---

# Browsers come from ghost-gateway; this Actor does not serve CDP

`web-browser` does not run Chrome. For each session it asks the existing `ghost-gateway` Actor for a browser and
controls it over the Chrome DevTools Protocol (CDP). The gateway starts one browser run per session, so each
session has a separate browser profile and storage. This Actor and the gateway may serve several sessions.

Clients that speak CDP themselves, such as Playwright, browser-use and Stagehand, keep connecting to the gateway
URL. `web-browser` has no CDP endpoint.

## Considered options

- **Chrome inside the `web-browser` container.** Rejected for the prototype: fewer hops and lower cost, but
  isolation between sessions and crash handling would become this Actor's job, and the stealth browser would
  have to be packaged a second time.
- **Add the MCP endpoint to the gateway.** Rejected for the prototype: it would tie this experiment to the
  gateway's releases.
- **Pass CDP through `web-browser`.** Rejected: this Actor would have to handle the gateway's credentials and
  rewrite its URLs, for no gain to MCP clients.

## Consequences

- A newer browser reaches `web-browser` when the gateway hands it out. Run the smoke tests against it before
  relying on it.
- The design adds this Actor to the existing gateway and browser run. Allocating a fresh browser through the
  existing gateway took about 15 seconds. The complete MCP path is not measured yet.
