import type { VerdictCode } from "./types";

// Mirrors backend/pipeline.py. The rail derives each run's real order from its events
// (see flow.ts), so older trials recorded translate-first still read left → right.
export const PHASE_ORDER = [
  "intake",
  "safety",
  "translate",
  "fidelity",
  "placebo",
  "backtest",
  "stats",
  "diagnose",
  "verdict",
] as const;

export type PhaseName = (typeof PHASE_ORDER)[number];

export const PHASE_META: Record<
  PhaseName,
  { label: string; caption: string; section?: string }
> = {
  intake: {
    label: "Intake",
    caption: "Detect the format, load cached klines, fix the in-sample / holdout split.",
  },
  translate: {
    label: "Translate",
    caption: "Claude maps the strategy into the safe, causal strategy language.",
  },
  fidelity: {
    label: "Fidelity gate",
    caption: "Prove the translation reproduces the original on the same data.",
    section: "fidelity",
  },
  safety: {
    label: "Safety",
    caption: "Time-travel test: signals must not change when the future is hidden or shuffled.",
    section: "safety",
  },
  placebo: {
    label: "Placebo group",
    caption: "Sibling strategies generated on Ultra-fast become the noise floor.",
    section: "placebo",
  },
  backtest: {
    label: "Random-timing arm",
    caption: "512 random-timing strategies with your exposure and turnover — in-sample and on the holdout.",
    section: "placebo",
  },
  stats: {
    label: "Statistics",
    caption: "Timing percentile, Deflated Sharpe with honest N, holdout persistence, PBO.",
    section: "overview",
  },
  diagnose: {
    label: "Diagnosis",
    caption: "Costs, market exposure, years, regimes, replication and look-alike robustness.",
    section: "overview",
  },
  verdict: {
    label: "Verdict",
    caption: "Five pre-registered gates decide the stamp; Claude writes the case summary.",
    section: "overview",
  },
};

export const VERDICT_META: Record<
  VerdictCode,
  { short: string; color: string; tint: string; emoji: string }
> = {
  APPROVED: {
    short: "APPROVED",
    color: "var(--green)",
    tint: "rgba(34,160,107,0.14)",
    emoji: "🟢",
  },
  NO_BETTER_THAN_PLACEBO: {
    short: "NO BETTER THAN PLACEBO",
    color: "var(--amber)",
    tint: "rgba(217,154,43,0.14)",
    emoji: "🟡",
  },
  FAILED_SAFETY: {
    short: "FAILED SAFETY",
    color: "var(--red)",
    tint: "rgba(229,72,77,0.14)",
    emoji: "🔴",
  },
  UNTRIALABLE: {
    short: "UNTRIALABLE",
    color: "var(--slate)",
    tint: "rgba(135,150,173,0.14)",
    emoji: "⚪",
  },
};

export function verdictColor(code?: string | null): string {
  if (!code) return "var(--slate)";
  return VERDICT_META[code as VerdictCode]?.color ?? "var(--slate)";
}

export function verdictShort(code?: string | null): string {
  if (!code) return "—";
  return VERDICT_META[code as VerdictCode]?.short ?? code.replaceAll("_", " ");
}

/** "No better than placebo": the verdict as words in a sentence, not as a stamp. */
export function verdictSentence(code?: string | null): string {
  const s = verdictShort(code);
  return s === "—" ? s : s.charAt(0) + s.slice(1).toLowerCase();
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return v.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return `${(v * 100).toFixed(digits)}%`;
}

export function fmtInt(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return Math.round(v).toLocaleString("en-US");
}

/** Colour class for a figure that means gain or loss: green above zero, red below, neutral at exactly zero. */
export function signTone(v: number | null | undefined): "" | "good" | "bad" {
  const x = v ?? 0;
  return x > 0 ? "good" : x < 0 ? "bad" : "";
}

export function fmtSignedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const s = (v * 100).toFixed(digits);
  return `${v > 0 ? "+" : ""}${s}%`;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso).getTime();
  if (Number.isNaN(d)) return "";
  const s = Math.max(0, Math.round((Date.now() - d) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

// Mirrors backend.pipeline.detect_format
export function detectFormat(source: string): "python" | "pine" | "english" {
  const s = source.toLowerCase();
  if (
    s.includes("def generate_signals") ||
    s.includes("import pandas") ||
    s.includes("import numpy") ||
    s.includes("pd.dataframe") ||
    s.includes("def strategy")
  ) {
    return "python";
  }
  if (s.includes("//@version") || s.includes("strategy(") || s.includes("ta.") || s.includes("indicator(")) {
    return "pine";
  }
  return "english";
}

const SCOPE_RULES: [string, string][] = [
  ["order book", "order-book strategies"],
  ["orderbook", "order-book strategies"],
  ["tick data", "tick strategies"],
  ["options strategy", "options strategies"],
  ["multi-asset", "multi-asset strategies"],
  ["multi asset", "multi-asset strategies"],
  ["pairs trading", "pairs trading"],
  ["portfolio optimisation", "portfolio strategies"],
  ["portfolio optimization", "portfolio strategies"],
];

export function scopeWarning(source: string): string | null {
  const s = source.toLowerCase();
  for (const [kw, label] of SCOPE_RULES) {
    if (s.includes(kw)) return `${label} are not supported in v1 — this trial will be marked untrialable.`;
  }
  return null;
}

export interface HistogramBin {
  lo: number;
  hi: number;
  count: number;
}

/** Build histogram bins over `values`; a fixed range is used once provided. */
export function buildHistogram(values: number[], bins = 24, range?: [number, number]): {
  bins: HistogramBin[];
  lo: number;
  hi: number;
} {
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length) return { bins: [], lo: 0, hi: 1 };
  let lo = range ? range[0] : Math.min(...finite);
  let hi = range ? range[1] : Math.max(...finite);
  if (hi <= lo) hi = lo + 1e-6;
  const counts = new Array(bins).fill(0);
  const step = (hi - lo) / bins;
  for (const v of finite) {
    let idx = Math.floor((v - lo) / step);
    if (idx >= bins) idx = bins - 1;
    if (idx < 0) idx = 0;
    counts[idx] += 1;
  }
  return {
    lo,
    hi,
    bins: counts.map((count, i) => ({ lo: lo + i * step, hi: lo + (i + 1) * step, count })),
  };
}

export function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text),
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
}

/** A safety rule's name as words ("same_bar_fill" → "Same-bar fill"). */
const SAFETY_RULE_WORDS: Record<string, string> = {
  same_bar_fill: "Same-bar fill",
};
export function safetyRuleWords(rule?: string | null): string | null {
  if (!rule) return null;
  return SAFETY_RULE_WORDS[rule] ?? rule.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}
