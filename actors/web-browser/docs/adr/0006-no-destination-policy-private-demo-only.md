---
status: accepted
---

# No destination policy for pages: private demo only

`navigate` and `open` accept only `http` and `https` URLs. The Actor checks the URL scheme but does not enforce
a public-internet-only destination policy. We have not verified which private or local services a page can
reach, for example through a redirect or a resource that the page loads.

We accept this for the prototype because only the owner's account can use the Actor. Each session has a separate
browser profile, but a separate profile is not a rule about where the browser may connect.

## Consequences

- Do not make this Actor public, and do not give it to other accounts, in this state.
- A public version needs an enforced destination policy, with tests for navigation, redirects and subresources.
