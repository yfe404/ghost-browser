---
status: proposed
---

# Sessions live in the memory of one run

A session's handle and its live connection belong to the run of this Actor that opened the browser. Another run
cannot recover them from a stored ID alone.

## Considered options

- **Store sessions in a key-value store and reconnect from any run.** Rejected for the prototype: a stored ID
  alone cannot restore the live connection. Supporting another run would require a reconnect or routing
  mechanism that we are not building.

## Consequences

- When the platform moves or restarts the run, its session handles become invalid. The next call returns
  "session not found or expired", and the agent must call `open` again. Whether the browser itself has stopped
  is a separate matter, covered by ADR 0004.
- If the platform starts a second run for the same user, a call can land on the run that does not hold the
  session. That call fails, while the browser stays alive in the first run until its idle timeout.
- The Actor's Standby settings must keep one user on one run for as long as possible.
