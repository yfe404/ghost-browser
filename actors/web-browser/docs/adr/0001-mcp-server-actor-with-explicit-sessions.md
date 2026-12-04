---
status: proposed
---

# The Actor is an MCP server; `open` returns a session ID and every later call names it

Agents reach `web-browser` through Apify's MCP server, which forwards each tool call to the Actor's own MCP
endpoint. Apify's MCP server opens a new connection to the Actor for every call and closes it afterward. So the
Actor cannot tie a browser to a connection. `open` returns a session ID, and every later call names that
session.

## Considered options

- **One Actor run per action.** Rejected: each action would pay a cold start, and a run per action would need a
  separate service to hold the browser connection.
- **A web server schema instead of MCP tools.** Apify's MCP server turns such an Actor into one generic tool
  with `method`, `path` and `body` arguments. Rejected: the agent would have to learn an HTTP API on top of the
  tool call, and the Actor's MCP tools would no longer be listed.
- **An MCP session per agent.** Not possible on this path: Apify's MCP server keeps no connection to the Actor
  between two calls.

## Consequences

- The Actor cannot tell when an agent leaves. A session ends when the agent calls `close`, when it has been idle
  too long, or when it reaches its maximum age. See ADR 0004.
- A session ID is a random value bound to the caller's Apify user. A call with an unknown, expired or foreign
  id fails. It never opens a new browser.
