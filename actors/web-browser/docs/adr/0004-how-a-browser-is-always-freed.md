---
status: accepted
---

# How a browser is freed, and where that is not guaranteed

A browser costs money while it runs, and the Actor cannot see an agent leave (ADR 0001). So the Actor starts
releasing a session when the first of these happens:

1. The agent calls `close`.
2. The Actor detects that its CDP connection to the browser dropped.
3. No tool call arrives for 3 minutes.
4. The session is 15 minutes old.

To release a session, the Actor closes its connection to the browser, asks the gateway to release it, and then
reads the status of the browser run on the Apify platform. The release is complete only when that status is
final. Until then the session's record is kept and the release is retried.

A second run of this Actor, the guard, repeats the same release for sessions that are idle or too old. It runs
in its own container, so it still works when the run that opened the browser hangs or dies. Before the Actor
asks for a browser, it writes the session to a ledger in a key-value store and checks that a guard is running.
If either step fails, `open` fails and no browser starts. The Actor writes the browser run's ID to the ledger
before it connects to the browser.

**This is best-effort cleanup, not a guarantee.** The only limit the platform enforces is the browser run's own
timeout, which is 1 hour today.

## Considered options

- **A platform timeout of 15 minutes on each browser run.** This is the only complete fix. It needs a change
  outside this Actor: either the gateway passes the timeout when it starts a browser run, or the browser Actor's
  default timeout is lowered for all its users. The owner must make that change; it was not made for the
  prototype.
- **The guard aborts the browser run directly through the Apify API.** Rejected: an Actor with limited
  permissions is refused (HTTP 403), and we do not give this Actor full access to the owner's account.
- **A platform schedule starts the guard.** Rejected for the same reason: the Actor cannot create a schedule.

## Consequences

- A browser can run for up to 1 hour after its session ended in these cases:
  - The gateway is unavailable, so the release cannot be delivered. The guard retries.
  - The reply to a browser request is lost and the gateway also loses its own record of that browser. With a
    healthy gateway, a browser that nobody connects to ended after about 2 minutes in our test.
  - The Actor and its guard both fail, or the Apify API or the key-value store is unavailable.
- Each run of this Actor admits at most two sessions, counting opens in progress. This is not a limit for the
  account: the platform can start several runs of this Actor.
- A task that needs more than 15 minutes must open a new session and start again.
- A test of "the browser is gone" passes only when the browser run reaches a final status on the platform.
