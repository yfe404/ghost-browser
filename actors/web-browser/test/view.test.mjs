import test from "node:test";
import assert from "node:assert/strict";
import { parse, render, target } from "../src/view.mjs";
const snapshot = (raw) => {
  const rows = parse(raw, 2, 900, 700);
  return { g: 2, rows, ids: new Set(rows.map((r) => r.r)) };
};
test("oversized page starts with dialog controls and stays inside the text limit", () => {
  const s = snapshot(
    Array.from(
      { length: 450 },
      (_, i) => `- heading "Section ${i}" [ref=e${i}] [box=1,1,100,10]`,
    ).join("\n") +
      '\n- dialog "Preferences" [ref=e500]:\n  - button "Decline" [ref=e501] [box=0,0,20,20]',
  );
  const result = render(s, {});
  assert.ok(result.length <= 8000);
  assert.ok(result.indexOf("Decline") < result.indexOf("Section 0"));
  assert.equal(target(s, "2:e501"), "e501");
  assert.throws(() => target(s, "1:e501"));
});
test("every continuation fits the cap and advances through one generation", () => {
  const s = snapshot(
    Array.from({ length: 950 }, (_, i) => `- text: Fixture entry ${i}`).join(
      "\n",
    ),
  );
  let offset = 0;
  const observed = [];
  for (;;) {
    const page = render(s, { offset }, "Session: test");
    assert.ok(page.length <= 8000);
    observed.push(
      ...[...page.matchAll(/Fixture entry (\d+)/g)].map((m) => Number(m[1])),
    );
    const next = page.match(/More text: offset (\d+)/);
    if (!next) break;
    assert.ok(Number(next[1]) > offset);
    offset = Number(next[1]);
  }
  assert.deepEqual(
    observed,
    s.rows.map((_, i) => i),
  );
});
test("query searches offscreen content and preserves a complete hit before continuing", () => {
  const s = snapshot(
    Array.from(
      { length: 500 },
      (_, i) =>
        `- link "Offer ${i}" [ref=e${i}] [box=5,1200,20,10]\n- text: Amount ${i}`,
    ).join("\n"),
  );
  const result = render(s, { query: "Amount" });
  assert.match(result, /from the last snapshot/);
  assert.match(render(s, { query: "no such offer" }), /from the last snapshot/);
  assert.ok(result.length <= 8000);
  let n = Number(result.match(/offset (\d+)/)[1]);
  assert.ok(render(s, { query: "Amount", offset: n }).includes(s.rows[n].text));
});
