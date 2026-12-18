// Claude's explanation quotes the statistics verbatim — `-3.4386929300545876`,
// `4.652012999180436e-10`, stray `..`. Tidy them for reading; the raw report keeps full precision.

const LONG_FLOAT = /(?<![\w.])-?\d+\.\d{4,}(?:e[-+]?\d+)?(?![\w.])|(?<![\w.])-?\d+(?:\.\d+)?e[-+]?\d+(?![\w.])/gi;

export function tidyNumber(raw: string): string {
  const x = Number(raw);
  if (!Number.isFinite(x)) return raw;
  if (Math.abs(x) < 1e-4) return "≈\u00a00";
  const r = Math.abs(x) >= 1 ? x.toFixed(2) : x.toFixed(3);
  return r.startsWith("-") ? `−${r.slice(1)}` : r;
}

export function tidyProse(text: string): string {
  return text
    .replace(LONG_FLOAT, (m) => tidyNumber(m))
    .replace(/\.{2,}(?=\s|$)/g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export type ProseToken = { kind: "text" | "num" | "verdict"; text: string };

// A number glued to letters ("1h", "E1", "2.8x") is a name or a unit, not a quantity: left plain.
const TOKEN = /(APPROVED|NO BETTER THAN PLACEBO|FAILED SAFETY|UNTRIALABLE)|(≈\u00a00|(?<![A-Za-z])[−-]?\d+(?:[.,]\d+)*(?:%|st|nd|rd|th)?(?![A-Za-z\d]|[.,]\d))/g;

/** Split prose into plain text, numbers and verdict phrases (for emphasis while typing). */
export function tokenizeProse(text: string): ProseToken[] {
  const out: ProseToken[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ kind: "text", text: text.slice(last, i) });
    out.push({ kind: m[1] ? "verdict" : "num", text: m[0] });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}
