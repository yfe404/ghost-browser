---
status: proposed
---

# How a browser is always freed

A browser costs money while it runs, and the Actor cannot see an agent leave (ADR 0001). So the Actor starts
releasing a session when the first of these happens:

1. The agent calls `close`.
2. The Actor detects that its CDP connection to the browser dropped.
3. No tool call arrives for 3 minutes.
4. The session is 15 minutes old.
5. The Actor shuts down.

To release a session, the Actor closes its connection to the browser, asks the gateway to release it, and then
reads the status of the browser run on the Apify platform. The release is complete only when that status is
final. If the run is still active, the Actor aborts it directly.

These rules work while the Actor is healthy. The backstop that does not depend on the Actor is a platform timeout
of 15 minutes on each browser run, counted from that run's own start.

> Proposed, not deployed: acceptance requires a platform-enforced timeout on every browser run, including one
> whose allocation reply never arrives.

## Consequences

- Each browser run has a platform timeout of 15 minutes from its own start. Each run of this Actor admits at
  most five sessions, counting opens in progress. This is not a limit of five browsers for the account: several
  runs of this Actor can coexist, and a browser from a lost reply can outlive the record of the run that asked
  for it.
- A task that needs more than 15 minutes must open a new session and start again.
- While the Actor is healthy, `close`, a CDP disconnect, or three minutes of inactivity starts the release. A test passes only when
  the browser run reaches a final platform status within the stated verification deadline. If the Actor is
  unavailable, the platform timeout of the browser run is the backstop.
