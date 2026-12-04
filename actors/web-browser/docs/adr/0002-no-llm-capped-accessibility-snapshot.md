---
status: proposed
---

# No LLM in the Actor; the page is a capped accessibility snapshot

The calling agent supplies the intelligence and pays for its own tokens. The Actor only executes actions and
describes the page. It describes the page as Playwright's accessibility snapshot: roles, names, values and text,
with a reference such as `[ref=e12]` on each addressable element. The agent passes that reference to `click`,
`type` and `select`.

Text responses start with a cap of 8,000 characters, because responses go into the agent's context. `screenshot`
returns a separate JPEG of the viewport, capped at 100 KB. The two shop pages we captured were 66,407 and
79,535 characters, far above the cap. When a page does not fit, the response shows the controls of open page dialogs and consent
panels first, then an outline and the viewport elements that fit. It is not the first 8,000 characters. The agent then calls `snapshot` with a `ref` to expand
one region, a `query` to search the page, or an `offset` to continue.

## Considered options

- **An LLM inside the Actor that takes instructions such as "add the first result to the cart".** Rejected for
  this Actor: the user would pay for a second model on every action. It may come later as a separate Actor.
- **HTML or Markdown of the page.** Rejected: raw markup lacks the references that the agent needs to act.
- **Screenshots as the main view.** Rejected: a screenshot alone requires visual interpretation, and the agent
  would have to click by coordinates. `screenshot` exists as a separate tool that the agent calls when it needs
  one.

## Consequences

- A reference belongs to the snapshot generation that issued it. A reference from an earlier generation fails
  with an error. The Actor never guesses a replacement.
- `ref`, `query` and `offset` read the stored snapshot, not a fresh one, so the parts fit together.
- The cap can move between 6,000 and 12,000 characters after measurement. Removing the cap is not an option.
