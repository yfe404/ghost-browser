const cap = 8000,
  box = / \[box=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)\]/,
  ref = /\[ref=([\w-]+)\]/;
const controls =
  /^- (?:button|link|textbox|searchbox|combobox|checkbox|radio|option|menuitem|tab|spinbutton)\b/;
const heading =
  /^- (?:heading|main|region|navigation|dialog|alertdialog|form|search)\b/;
export function parse(raw, g, width, height) {
  let rows = [],
    dialogs = [];
  for (const line of raw.split("\n")) {
    let m = line.match(box),
      text = line.trim().replace(box, ""),
      depth = line.length - line.trimStart().length;
    if (!text) continue;
    while (dialogs.length && dialogs.at(-1) >= depth) dialogs.pop();
    if (/^- (?:dialog|alertdialog)\b|^- region .*cookies?/i.test(text))
      dialogs.push(depth);
    if (/^- \/url:|^- (img|generic)( \[ref=[^\]]+\])?:?$/.test(text)) continue;
    let r = text.match(ref)?.[1];
    if (r) text = text.replace(ref, `[ref=${g}:${r}]`);
    const b = m?.slice(1).map(Number);
    rows.push({
      text,
      depth,
      r,
      modal: dialogs.length > 0,
      visible:
        b &&
        b[2] > 0 &&
        b[3] > 0 &&
        b[0] + b[2] > 0 &&
        b[1] + b[3] > 0 &&
        b[0] < width &&
        b[1] < height,
    });
  }
  return rows;
}
export async function capture(s) {
  const p = s.page;
  let [w, h] = await p.evaluate(() => [innerWidth, innerHeight]);
  const raw = await p.ariaSnapshot({ mode: "ai", boxes: true, timeout: 14000 });
  s.g = (s.g || 0) + 1;
  s.rows = parse(raw, s.g, w, h);
  s.ids = new Set(s.rows.map((x) => x.r).filter(Boolean));
  return s;
}
export function target(s, value) {
  const [gen, r] = value.split(":");
  if (gen !== String(s.g) || !s.ids?.has(r))
    throw Error("Reference belongs to a different snapshot or is unknown.");
  return r;
}
// Related controls, labels and neighboring text travel together. Continuations walk the same frozen rows.
export function render(s, { query, ref: expand, offset }, header = "") {
  let rows = s.rows,
    idx = offset || 0,
    body = header + "\n",
    limit = cap - 110;
  const seen = new Set();
  function add(numbers, strict = false) {
    const ns = numbers.filter((n) => rows[n] && !seen.has(n));
    let v = ns.map((n) => rows[n].text.slice(0, 1200)).join("\n");
    if (!v) return true;
    if (body.length + v.length + 1 > limit) return false;
    body += v + "\n";
    ns.forEach((n) => seen.add(n));
    return true;
  }
  const range = (a, b) =>
    Array.from({ length: Math.max(0, b - a) }, (_, j) => a + j);
  let end = rows.length;
  if (expand) {
    let r = target(s, expand);
    idx = rows.findIndex((x) => x.r === r);
    end = idx + 1;
    while (end < rows.length && rows[end].depth > rows[idx].depth) end++;
  }
  if (query) {
    body += "Query results from the last snapshot (not a fresh page read).\n";
    const q = query.toLocaleLowerCase();
    for (let i = idx; i < rows.length; i++) {
      if (!rows[i].text.toLocaleLowerCase().includes(q)) continue;
      if (!add(range(Math.max(0, i - 2), Math.min(rows.length, i + 4))))
        return body + `More matches: offset ${i}`;
    }
    return body + (seen.size ? "End of matches." : "No matches.");
  }
  if (
    expand ||
    offset !== undefined ||
    rows.reduce((n, r) => n + r.text.length + 1, 0) < limit - body.length
  ) {
    for (let i = idx; i < end; i++)
      if (!add([i])) return body + `More text: offset ${i}`;
    return body + "End.";
  }
  body += "Dialog controls:\n";
  for (let i = 0; i < rows.length; i++)
    if (
      rows[i].modal &&
      (controls.test(rows[i].text) || heading.test(rows[i].text))
    )
      add([i]);
  body += "\n";
  if (body.length < 2400) {
    body += "Outline:\n";
    for (let i = 0; i < rows.length && body.length < 1500; i++)
      if (heading.test(rows[i].text)) add([i]);
  }
  if (body.length < limit - 30) body += "Visible controls and nearby text:\n";
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].visible || !controls.test(rows[i].text)) continue;
    if (!add(range(Math.max(0, i - 1), Math.min(rows.length, i + 4)))) break;
  }
  return (
    body.slice(0, cap - 90) +
    "\nPartial view. Full text from offset 0; query searches all rows."
  );
}
