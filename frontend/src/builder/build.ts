// The rule builder's engine: a template and its slider values become a strategy-language document, and one plain
// sentence that says what the rule does. The templates live in templates.json, which the Python tests read too
// (tests/test_builder.py), so every shape the builder can make is checked by the server's own validator.
import T from "./templates.json";

export interface ParamDef {
  key: string;
  label: string;
  kind: "int" | "num" | "choice";
  min?: number;
  max?: number;
  step?: number;
  default: number | string;
  unit?: string;
  options?: { value: string; label: string }[];
}
export interface ExitDef {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
  unit: string;
  say: string;
}
export interface Template {
  id: string;
  title: string;
  blurb: string;
  params: ParamDef[];
  /** [low key, high key, minimum gap]: high stays at least gap above low */
  order: [string, string, number][];
  features: unknown[];
  entry: unknown;
  exit: unknown;
  say: { entry: string; exit: string };
}

export const TEMPLATES = T.templates as unknown as Template[];
export const EXITS = T.exits as ExitDef[];
export const MARKETS = T.markets;
export const TIMEFRAMES = T.timeframes;

export type Direction = "long_only" | "long_short";

export interface Build {
  tpl: string;
  values: Record<string, number | string>;
  asset: string;
  timeframe: string;
  direction: Direction;
  /** an exit's value when it is on; absent when off */
  exits: Record<string, number>;
  fee_bps: number;
  slippage_bps: number;
}

export function templateOf(id: string): Template {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A template's defaults, keeping the market, timeframe, direction, exits and costs already chosen. */
export function defaultsFor(id: string, prev?: Partial<Build>): Build {
  const t = templateOf(id);
  const values: Record<string, number | string> = {};
  for (const p of t.params) values[p.key] = p.default;
  return {
    tpl: t.id,
    values,
    asset: prev?.asset ?? "BTCUSDT",
    timeframe: prev?.timeframe ?? "4h",
    direction: prev?.direction ?? "long_only",
    exits: prev?.exits ?? {},
    fee_bps: prev?.fee_bps ?? 10,
    slippage_bps: prev?.slippage_bps ?? 5,
  };
}

/** Keeps ordered pairs apart after a slider moves (the slow average stays above the fast one). */
export function enforce(b: Build, moved?: string): Build {
  const t = templateOf(b.tpl);
  const v = { ...b.values };
  for (const [lo, hi, gap] of t.order) {
    const pl = t.params.find((p) => p.key === lo);
    const ph = t.params.find((p) => p.key === hi);
    if (!pl || !ph) continue;
    if (Number(v[hi]) < Number(v[lo]) + gap) {
      if (moved === hi) v[lo] = clamp(Number(v[hi]) - gap, pl.min ?? 0, pl.max ?? 1e9);
      else v[hi] = clamp(Number(v[lo]) + gap, ph.min ?? 0, ph.max ?? 1e9);
      if (Number(v[hi]) < Number(v[lo]) + gap) v[lo] = clamp(Number(v[hi]) - gap, pl.min ?? 0, pl.max ?? 1e9);
    }
  }
  return { ...b, values: v };
}

/** Replaces "$key" strings with the parameter's value (numbers stay numbers). */
function fill(node: unknown, v: Record<string, number | string>): unknown {
  if (typeof node === "string" && node.startsWith("$")) return v[node.slice(1)];
  if (Array.isArray(node)) return node.map((n) => fill(n, v));
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, x]) => [k, fill(x, v)]));
  return node;
}

/** Risk exits apply to long-only rules: in long & short an exit flips the position, so a stop would open a short. */
export function activeExits(b: Build): ExitDef[] {
  return b.direction === "long_only" ? EXITS.filter((e) => b.exits[e.key] != null) : [];
}

export function buildStrategy(b: Build): Record<string, unknown> {
  const t = templateOf(b.tpl);
  const base = fill(t.exit, b.values);
  const risk = activeExits(b).map((e) => ({ [e.key]: b.exits[e.key] }));
  return {
    version: "1",
    asset: b.asset,
    timeframe: b.timeframe,
    direction: b.direction,
    features: fill(t.features, b.values),
    entry: fill(t.entry, b.values),
    exit: risk.length ? { any: [base, ...risk] } : base,
    execution: { fill: "next_open", fee_bps: b.fee_bps, slippage_bps: b.slippage_bps },
    sizing: { type: "fixed_fraction", fraction: 1.0 },
  };
}

export function fmtValue(v: number | string): string {
  if (typeof v === "string") return v;
  const s = Number.isInteger(v) ? String(Math.abs(v)) : Math.abs(v).toFixed(1).replace(/\.0$/, "");
  return v < 0 ? `−${s}` : s;
}

/** "an 8% …", "an 11-bar …", "a 5% …" */
function article(v: number): string {
  return /^(8|11|18)/.test(fmtValue(v)) ? "an" : "a";
}

function joinOr(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
}

/** The rule in one sentence, from the same values the document is built from. */
export function describe(b: Build): string {
  const t = templateOf(b.tpl);
  const word = (k: string) => {
    const p = t.params.find((x) => x.key === k);
    const v = b.values[k];
    if (p?.kind === "choice") return p.options?.find((o) => o.value === v)?.label ?? String(v);
    return fmtValue(v);
  };
  const sub = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => word(k));
  const coin = MARKETS.find((m) => m.value === b.asset)?.label ?? b.asset;
  const entry = sub(t.say.entry);
  const exit = sub(t.say.exit);
  if (b.direction === "long_short") return `On the ${b.timeframe} ${coin} chart, go long when ${entry}; go short when ${exit}.`;
  const risk = activeExits(b).map((e) => {
    const v = b.exits[e.key];
    return e.say.replace("{a}", article(v)).replace("{v}", fmtValue(v));
  });
  return `Buy ${coin} on the ${b.timeframe} chart when ${entry}; sell when ${exit}${risk.length ? `, or on ${joinOr(risk)}` : ""}.`;
}
