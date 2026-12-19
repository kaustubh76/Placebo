// Synthetic event scripts for previewing every UI state without any model calls.
// Everything here is clearly labelled DEMO in the UI and never touches the API.
//
// The scripts mirror backend/pipeline.py under protocol v2.1: nine phases in the order the pipeline
// runs them (safety before translation), a random-timing arm, six pre-registered gates E1–E6, a
// diagnosis with findings, then the verdict. Gate values, ranks and percentiles are computed from
// the generated siblings and nulls, so every chart, gate and sentence in a demo agrees.
import { buildHistogram, PHASE_META } from "./format";
import type {
  Diagnosis,
  EdgeReport,
  Finding,
  Gate,
  Killer,
  PlaceboReport,
  ReportDerived,
  RunLogEntry,
  StatsReport,
  TrialReport,
  VerdictCode,
} from "./types";

export type DemoKind = "approved" | "no_better" | "failed_safety" | "untrialable";

export interface DemoEvent {
  at: number;
  type: string;
  payload: Record<string, unknown>;
}

export interface DemoScript {
  kind: DemoKind;
  label: string;
  events: DemoEvent[];
  report: TrialReport;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rng: () => number, mean: number, sd: number): number {
  const u = Math.max(rng(), 1e-9);
  const v = rng();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

const r4 = (x: number) => Number(x.toFixed(4));
/** Backend `_p`: whole percent. */
const p0 = (x: number) => `${Math.round(x * 100)}%`;
/** Backend `_s`: signed Sharpe. */
const s2 = (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;

function makeSiblings(n: number, seed: number, mean: number, sd: number) {
  const rng = mulberry32(seed);
  const out: { i: number; sharpe: number; total_return: number; trade_count: number }[] = [];
  for (let i = 0; i < n; i++) {
    const sharpe = Math.max(-1.5, gauss(rng, mean, sd));
    out.push({
      i: i + 1,
      sharpe: Number(sharpe.toFixed(3)),
      total_return: Number((gauss(rng, 0.18, 0.35) * (1 + sharpe * 0.2)).toFixed(4)),
      trade_count: Math.max(4, Math.round(gauss(rng, 140, 60))),
    });
  }
  return out;
}

const BASE_STRATEGY = {
  version: "1",
  asset: "BTCUSDT",
  timeframe: "1h",
  direction: "long_only",
  features: [
    { id: "f1", op: "sma", src: "close", window: 20 },
    { id: "f2", op: "sma", src: "close", window: 50 },
    { id: "f3", op: "rsi", src: "close", window: 14 },
  ],
  entry: {
    all: [
      { cmp: ">", a: "f1", b: "f2" },
      { cmp: "<", a: "f3", b: 70 },
    ],
  },
  exit: { any: [{ cmp: "<", a: "f1", b: "f2" }, { stop_loss_pct: 5 }] },
  execution: { fill: "next_open", fee_bps: 10, slippage_bps: 5 },
  sizing: { type: "fixed_fraction", fraction: 1.0 },
};

const BASE_MANIFEST = {
  family: "trend-following with momentum filter",
  choices: [
    { path: "features.f1.window", type: "int", range: [5, 50] as [number, number] },
    { path: "features.f2.window", type: "int", range: [30, 200] as [number, number] },
    { path: "entry.all[1].b", type: "float", range: [55, 80] as [number, number] },
    { path: "exit.any[1].stop_loss_pct", type: "float", range: [2, 15] as [number, number] },
  ],
};

const BASE_LOG: RunLogEntry[] = [
  {
    phase: "translate",
    role: "claude",
    model: "claude-cli",
    served_model: "claude-cli",
    status: 200,
    prompt_tokens: 2140,
    output_tokens: 612,
    cached_tokens: 0,
    ttft_ms: null,
    total_ms: 4820,
    cost_usd: 0.0112,
    reroutes: 0,
  },
];

const SIBLING_LOGS: RunLogEntry[] = Array.from({ length: 4 }, (_, i) => ({
  phase: "placebo",
  role: "ultra",
  model: "auto",
  served_model: i === 2 ? "deepseek-v4p1-flash-1017" : "deepseek-v4p1-flash-1017-ultrafast",
  status: 200,
  prompt_tokens: 2480,
  output_tokens: 21500,
  cached_tokens: 2390,
  ttft_ms: 1850 + i * 140,
  total_ms: 5100 + i * 320,
  cost_usd: 0.098,
  reroutes: i === 2 ? 1 : 0,
}));

const EXPLAIN_LOG: RunLogEntry = {
  phase: "explain",
  role: "claude",
  model: "claude-cli",
  served_model: "claude-cli",
  status: 200,
  prompt_tokens: 1180,
  output_tokens: 132,
  cached_tokens: 0,
  total_ms: 3910,
  cost_usd: 0.0031,
  reroutes: 0,
};

/** Protocol v2.1 thresholds, as backend/config.py pre-registers them. */
const TH2 = {
  random_pct: 0.95,
  dsr: 0.95,
  holdout_random_pct: 0.5,
  min_holdout_trades: 3,
  min_trades: 30,
  family_skill: 0.5,
  placebo_pct: 0.95,
  min_lookalikes: 30,
};

const DISCLAIMER = "PLACEBO tests strategies; it does not recommend trades.";

function baseReport(kind: DemoKind): TrialReport {
  return {
    trial_id: `demo-${kind}`,
    created_at: new Date().toISOString(),
    input: {
      format_requested: "auto",
      format_detected: kind === "untrialable" ? "english" : "python",
      asset: "BTCUSDT",
      timeframe: "1h",
      fee_bps: 10,
      slippage_bps: 5,
      source_chars: 640,
    },
    seed: 42,
    thresholds: TH2,
    protocol: { version: 2.1, thresholds: TH2 },
    disclaimer:
      "PLACEBO tests strategies. It does not recommend trades. Past performance does not predict future results.",
    sandbox_mode: "docker",
    data: {
      asset: "BTCUSDT",
      timeframe: "1h",
      bars: 52416,
      range_start: "2020-01-01 00:00:00+00:00",
      range_end: "2026-12-01 00:00:00+00:00",
      gaps_found: 0,
      dropped_ranges: 0,
      dropped_bars: 0,
      duplicates_dropped: 0,
    },
    split: {
      is_fraction: 0.8,
      split_bar: 41933,
      is_start: "2020-01-01 00:00:00+00:00",
      is_end: "2024-10-14 05:00:00+00:00",
      holdout_start: "2024-10-14 06:00:00+00:00",
      holdout_end: "2026-12-01 00:00:00+00:00",
    },
  };
}

// ------------------------------------------------------------------ protocol v2 pieces

/** The six gates exactly as backend/verdict.py `decide_v2` reports them (E6 since v2.1). */
function v2Gates(m: Metrics): Gate[] {
  return [
    {
      id: "E1",
      name: "Timing skill",
      question: "Does it beat random entries with the same exposure and turnover?",
      value: r4(m.rpct),
      threshold: TH2.random_pct,
      unit: "percentile",
      pass: m.rpct >= TH2.random_pct,
    },
    {
      id: "E2",
      name: "Survives selection",
      question: `Is the Sharpe still significant after ${m.nTrials} look-alike variants?`,
      value: m.dsr,
      threshold: TH2.dsr,
      unit: "probability",
      pass: m.dsr >= TH2.dsr,
    },
    {
      id: "E3",
      name: "Holds out of sample",
      question: "On the unseen holdout, does it still beat random timing?",
      value: r4(m.hpct),
      threshold: TH2.holdout_random_pct,
      unit: "percentile",
      note: null,
      pass: m.hpct >= TH2.holdout_random_pct,
    },
    {
      id: "E4",
      name: "Enough evidence",
      question: "Are there enough in-sample trades to tell skill from luck?",
      value: m.isTrades,
      threshold: TH2.min_trades,
      unit: "trades",
      pass: m.isTrades >= TH2.min_trades,
    },
    {
      id: "E5",
      name: "Robust, not a lucky pick",
      question: "Do most AI look-alikes share the edge, or does yours clearly beat them?",
      value: m.family,
      threshold: TH2.family_skill,
      unit: "share",
      alt_value: r4(m.pct),
      alt_threshold: TH2.placebo_pct,
      pass: m.family >= TH2.family_skill || m.pct >= TH2.placebo_pct,
    },
    {
      id: "E6",
      name: "Enough look-alikes",
      question: "Are there enough distinct AI look-alikes to trust the deflated Sharpe and robustness checks?",
      value: m.nTrials,
      threshold: TH2.min_lookalikes,
      unit: "look-alikes",
      pass: m.nTrials >= TH2.min_lookalikes,
    },
  ];
}

/** The verdict / diagnosis events carry slim gates (backend `_verdict_event`). */
const slimGates = (gs: Gate[]) => gs.map(({ id, name, value, threshold, pass }) => ({ id, name, value, threshold, pass }));

/** A seeded equity path that ends exactly at `final` (a bridged random walk, log space). */
function bridge(rng: () => number, n: number, final: number, vol: number): number[] {
  const z = Array.from({ length: n - 1 }, () => gauss(rng, 0, vol));
  const mean = z.reduce((a, b) => a + b, 0) / z.length;
  const drift = Math.log(final) / (n - 1);
  const out = [1];
  let e = 1;
  for (const x of z) {
    e *= Math.exp(x - mean + drift);
    out.push(Number(e.toFixed(5)));
  }
  return out;
}

function equityCurves(seed: number, finalStrategy: number, volStrategy: number) {
  const n = 240;
  const start = Date.UTC(2020, 0, 1);
  const days = 2526; // 2020-01-01 → 2026-12-01
  const t = Array.from({ length: n }, (_, i) => new Date(start + ((i * days) / (n - 1)) * 86400000).toISOString().slice(0, 10));
  // one market for every demo: the same buy-and-hold path
  const bh = bridge(mulberry32(777), n, 13.1, 0.085);
  const strategy = bridge(mulberry32(seed), n, finalStrategy, volStrategy);
  return { equity: { t, strategy, buy_hold: bh, holdout_start: "2024-10-14" } };
}

interface Metrics {
  rank: number;
  of: number;
  pct: number;
  rpct: number;
  hpct: number;
  dsr: number;
  nTrials: number;
  family: number;
  isTrades: number;
  cand: number;
  candHoldout: number;
}

interface FullCfg {
  kind: "approved" | "no_better";
  code: VerdictCode;
  emoji: string;
  short: string;
  sib: { n: number; seed: number; mean: number; sd: number };
  cand: number;
  candHoldout: number;
  nulls: { seed: number; mean: number; sd: number; hMean: number; hSd: number };
  dsr: number;
  pbo: number;
  isTrades: number;
  holdoutTrades: number;
  avgHold: number;
  totalReturn: number;
  family: number;
  edge: Omit<EdgeReport, "inert" | "family">;
  equity: { seed: number; final: number; vol: number };
  fidelity: number;
  diagnosis: (m: Metrics) => Diagnosis;
  findings: (m: Metrics) => Finding[];
  explanation: (m: Metrics, d: Diagnosis) => string;
  durationMs: number;
}

function buildFull(cfg: FullCfg): DemoScript {
  const sib = makeSiblings(cfg.sib.n, cfg.sib.seed, cfg.sib.mean, cfg.sib.sd);
  const N = sib.length;
  const sharpes = sib.map((s) => s.sharpe);
  const rank = 1 + sharpes.filter((s) => s > cfg.cand).length;
  const pct = sharpes.filter((s) => s < cfg.cand).length / N;
  const hist = buildHistogram([...sharpes, cfg.cand], 24);

  const rng = mulberry32(cfg.nulls.seed);
  const nulls = Array.from({ length: 256 }, () => Number(gauss(rng, cfg.nulls.mean, cfg.nulls.sd).toFixed(3)));
  const hNulls = Array.from({ length: 256 }, () => Number(gauss(rng, cfg.nulls.hMean, cfg.nulls.hSd).toFixed(3)));
  const rpct = nulls.filter((x) => x < cfg.cand).length / nulls.length;
  const hpct = hNulls.filter((x) => x < cfg.candHoldout).length / hNulls.length;
  const sortedNulls = [...nulls].sort((a, b) => a - b);
  const sortedH = [...hNulls].sort((a, b) => a - b);

  const m: Metrics = {
    rank,
    of: N + 1,
    pct,
    rpct,
    hpct,
    dsr: cfg.dsr,
    nTrials: N,
    family: cfg.family,
    isTrades: cfg.isTrades,
    cand: cfg.cand,
    candHoldout: cfg.candHoldout,
  };
  const gates = v2Gates(m);
  const diagnosis = cfg.diagnosis(m);
  const findings = cfg.findings(m);
  const explanation = cfg.explanation(m, diagnosis);

  const placebo: PlaceboReport = {
    requested: 128,
    valid: N + 6,
    invalid_dropped: 3,
    exact_dups: 1,
    near_dups: 2,
    n_distinct: N,
    source: "llm",
    fallback_used: false,
    manifest_sampled: 0,
    reroutes: 2,
    model_errors: 0,
    sharpes,
    sharpe_bins: { bins: hist.bins.map((b) => b.lo).concat(hist.hi), counts: hist.bins.map((b) => b.count) },
    scores: sib,
  };
  const stats: StatsReport = {
    placebo_rank: rank,
    of: N + 1,
    placebo_percentile: r4(pct),
    dsr: cfg.dsr,
    dsr_detail: { dsr: cfg.dsr, sr0: 0.081, T: 1748, N, skew: -0.31, kurt: 6.4, z: cfg.dsr > 0.5 ? 1.8 : -1.5 },
    n_trials: N,
    pbo: cfg.pbo,
    pbo_detail: { pbo: cfg.pbo, combinations: 252, mean_lambda: 0.9, median_lambda: 1.0, note: null },
    holdout_sharpe: cfg.candHoldout,
    random_percentile: r4(rpct),
    holdout_random_percentile: r4(hpct),
    is_trades: cfg.isTrades,
    holdout_trades: cfg.holdoutTrades,
    candidate_is_sharpe: cfg.cand,
    candidate_is_sharpe_nonannual: r4(cfg.cand / Math.sqrt(365)),
    placebo_is_sharpe_median: r4(quantile([...sharpes].sort((a, b) => a - b), 0.5)),
  };
  const label = `${cfg.emoji} ${cfg.short}`;
  const report: TrialReport = {
    ...baseReport(cfg.kind),
    verdict: {
      code: cfg.code,
      label,
      short: cfg.short,
      emoji: cfg.emoji,
      reasons: gates.map((g) => `${g.id} ${g.name}: ${g.pass ? "pass" : "fail"}`),
      thresholds: TH2,
      protocol: 2.1,
      gates,
      diagnosis,
    },
    diagnosis,
    findings,
    explanation,
    duration_ms: cfg.durationMs,
    candidate: {
      is_sharpe: cfg.cand,
      holdout_sharpe: cfg.candHoldout,
      total_return: cfg.totalReturn,
      trade_count: cfg.isTrades,
      avg_hold_bars: cfg.avgHold,
    },
    translation: {
      strategy: BASE_STRATEGY,
      manifest: BASE_MANIFEST,
      family: BASE_MANIFEST.family,
      notes: [],
    },
    fidelity: {
      verifiable: true,
      pass: true,
      daily_signal_match: cfg.fidelity,
      orig_total_return: cfg.totalReturn,
      translated_total_return: Number((cfg.totalReturn * 0.998).toFixed(3)),
      return_rel_diff: 0.002,
      thresholds: { signal_match: 0.95, return_rel_diff: 0.1 },
    },
    safety: {
      pass: true,
      dynamic: {
        pass: true,
        checkpoints: [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 0.995].map((f) => ({
          t: Math.round(52416 * f),
          time: new Date(Date.UTC(2020, 0, 1) + 52416 * f * 3600 * 1000).toISOString(),
          match: true,
          diffs: 0,
        })),
        first_diff: null,
        error: null,
      },
      static: { warnings: [], violations: [], parse_error: null },
      first_diff: null,
      error: null,
    },
    placebo,
    random_null: {
      n: 256,
      trade_count_matched: cfg.isTrades,
      avg_hold_matched: cfg.avgHold,
      seed: 42,
      sharpes: nulls,
      nonannual_sharpes: [],
      holdout: { n: 256, trade_count_matched: cfg.holdoutTrades, avg_hold_matched: cfg.avgHold, sharpes: hNulls },
      method: "random entry bars, geometric holding periods; same trade count, holding time and costs",
    },
    stats,
    edge: {
      ...cfg.edge,
      family: {
        rate: cfg.family,
        n: N,
        n_skilled: Math.round(cfg.family * N),
        n_without_trades: 0,
        buckets: 12,
        nulls_per_bucket: 64,
      },
      inert: {
        n_is: 256,
        is_trades: cfg.isTrades,
        is_hold_bars: cfg.avgHold,
        null_median_is_sharpe: r4(quantile(sortedNulls, 0.5)),
        null_p95_is_sharpe: r4(quantile(sortedNulls, 0.95)),
        holdout_trades: cfg.holdoutTrades,
        null_median_holdout_sharpe: r4(quantile(sortedH, 0.5)),
      },
    },
    curves: equityCurves(cfg.equity.seed, cfg.equity.final, cfg.equity.vol),
    run_log: [...BASE_LOG, ...SIBLING_LOGS, EXPLAIN_LOG],
  };
  const events = fullRunEvents(report, sib, m);
  report.duration_ms = events[events.length - 1].at;
  return {
    kind: cfg.kind,
    label: cfg.kind === "approved" ? "Approved" : "No better than placebo",
    events,
    report,
  };
}

// ------------------------------------------------------------------ the four stories

function buildApproved(): DemoScript {
  return buildFull({
    kind: "approved",
    code: "APPROVED",
    emoji: "🟢",
    short: "APPROVED",
    sib: { n: 118, seed: 11, mean: 1.05, sd: 0.38 },
    cand: 1.48,
    candHoldout: 0.94,
    nulls: { seed: 99, mean: 0.35, sd: 0.55, hMean: 0.62, hSd: 0.6 },
    dsr: 0.962,
    pbo: 0.12,
    isTrades: 214,
    holdoutTrades: 52,
    avgHold: 46.2,
    totalReturn: 1.84,
    family: 0.64,
    fidelity: 0.998,
    equity: { seed: 5, final: 3.4, vol: 0.03 },
    edge: {
      costs: {
        gross_is_sharpe: 1.79,
        net_is_sharpe: 1.48,
        gross_holdout_sharpe: 1.21,
        gross_random_pct: 0.99,
        breakeven_bps_per_side: 41.5,
        breakeven_status: "found",
        assumed_bps_per_side: 15,
        headroom_x: 2.77,
        trades_per_year: 44.6,
        cost_share_of_gross: 0.17,
      },
      market: {
        exposure_is: 0.41,
        exposure_holdout: 0.38,
        is: { beta: 0.31, alpha_ann: 0.29, alpha_t: 2.8, r2: 0.21, days: 1748 },
        holdout: { beta: 0.28, alpha_ann: 0.18, alpha_t: 1.3, r2: 0.17, days: 778 },
        holdout_return: 0.42,
        holdout_bh_return: 0.61,
        holdout_bh_sharpe: 0.71,
        is_bh_sharpe: 0.98,
        is_bh_return: 3.9,
      },
      years: {
        rows: [
          { year: 2020, days: 366, strategy: 0.94, buy_hold: 3.02, exposure_matched: 0.38, beat_matched: true },
          { year: 2021, days: 365, strategy: 0.41, buy_hold: 0.6, exposure_matched: 0.18, beat_matched: true },
          { year: 2022, days: 365, strategy: -0.08, buy_hold: -0.65, exposure_matched: -0.31, beat_matched: true },
          { year: 2023, days: 365, strategy: 0.33, buy_hold: 1.55, exposure_matched: 0.29, beat_matched: true },
          { year: 2024, days: 287, strategy: 0.21, buy_hold: 0.71, exposure_matched: 0.24, beat_matched: false },
        ],
        best_year: 2020,
        best_year_share_of_gains: 0.49,
        years_positive: 4,
        years_beat_matched: 4,
        years: 5,
      },
      regimes: {
        trend: [
          { regime: "uptrend", days: 1120, strategy_ann_return: 0.52, strategy_sharpe: 1.9, share_of_total: 0.86, market_ann_return: 0.88 },
          { regime: "downtrend", days: 628, strategy_ann_return: 0.04, strategy_sharpe: 0.2, share_of_total: 0.14, market_ann_return: -0.41 },
        ],
        volatility: [
          { regime: "calm", days: 583, strategy_ann_return: 0.21, strategy_sharpe: 1.2, share_of_total: 0.22, market_ann_return: 0.31 },
          { regime: "normal", days: 582, strategy_ann_return: 0.36, strategy_sharpe: 1.6, share_of_total: 0.41, market_ann_return: 0.42 },
          { regime: "wild", days: 583, strategy_ann_return: 0.44, strategy_sharpe: 1.3, share_of_total: 0.37, market_ann_return: 0.71 },
        ],
      },
      trades: {
        n: 214,
        win_rate: 0.46,
        avg_win_pct: 4.1,
        avg_loss_pct: -1.9,
        payoff: 2.16,
        expectancy_pct: 0.86,
        top3_share_of_net: 0.22,
        net_without_top3_pct: 142.6,
        longest_losing_streak: 7,
        avg_hold_bars: 46.2,
      },
      drawdowns: {
        max_drawdown: -0.34,
        max_drawdown_at: "2022-06-18",
        longest_underwater_days: 212,
        worst_month: "2022-06",
        worst_month_return: -0.14,
      },
      replication: [
        { asset: "ETHUSDT", is_sharpe: 1.12, holdout_sharpe: 0.66, is_trades: 231, random_pct: 0.93, total_return: 1.21 },
        { asset: "SOLUSDT", is_sharpe: 0.97, holdout_sharpe: 0.41, is_trades: 248, random_pct: 0.88, total_return: 2.4 },
      ],
    },
    diagnosis: (m) => ({
      code: "ROBUST_EDGE",
      title: "Robust edge",
      headline:
        `Beats ${p0(m.rpct)} of random entries, survives ${m.nTrials} variants (DSR ${m.dsr.toFixed(2)}) and still beats ` +
        `${p0(m.hpct)} out of sample; ${p0(m.family)} of its look-alikes share the edge, so the idea works, not just these numbers.`,
    }),
    findings: (m) => [
      {
        id: "drawdown",
        severity: "warning",
        title: "Deep drawdowns",
        detail: "Worst drawdown -34%, longest time under water 212 days.",
        rx: ["EXIT_REWORK"],
      },
      {
        id: "timing",
        severity: "positive",
        title: "Real timing skill",
        detail: `It beats ${p0(m.rpct)} of 256 random-timing strategies with the same 41% time in market and ${m.isTrades} trades.`,
        rx: [],
      },
      {
        id: "selection",
        severity: "positive",
        title: "Survives multiple testing",
        detail: `Deflated Sharpe probability ${m.dsr.toFixed(2)} after accounting for ${m.nTrials} look-alike variants.`,
        rx: [],
      },
      {
        id: "holdout",
        severity: "positive",
        title: "Holds up out of sample",
        detail: `On the unseen holdout it beats ${p0(m.hpct)} of random entries with the same exposure (holdout Sharpe ${s2(m.candHoldout)}).`,
        rx: [],
      },
      {
        id: "costs",
        severity: "positive",
        title: "Cost-resilient",
        detail: "Gross Sharpe +1.79, net +1.48; it stays profitable up to 41.5 bps per side, 2.8x the 15 bps assumed.",
        rx: [],
      },
      {
        id: "alpha",
        severity: "positive",
        title: "Alpha beyond market exposure",
        detail: "After removing its beta of 0.31 to BTCUSDT, it earns 29% a year (t-stat 2.8).",
        rx: [],
      },
      {
        id: "family",
        severity: "positive",
        title: "The idea is robust",
        detail: `${p0(m.family)} of its ${m.nTrials} AI look-alikes also beat random timing, so the edge does not depend on these exact settings.`,
        rx: [],
      },
    ],
    explanation: (m, d) =>
      `APPROVED: ${d.title}. On BTCUSDT 1h the strategy beats ${p0(m.rpct)} of random entries with the same exposure ` +
      `(needs 95%), and its Deflated Sharpe probability is ${m.dsr.toFixed(2)} after ${m.nTrials} look-alike variants ` +
      `(needs 0.95). On the unseen holdout it still beats ${p0(m.hpct)} of random entries (needs 50%), over ` +
      `${m.isTrades} in-sample trades. ${p0(m.family)} of its AI look-alikes beat random timing too, so the idea, ` +
      `not one lucky setting, carries the edge. Next, watch whether the holdout edge persists on live bars. ${DISCLAIMER}`,
    durationMs: 0,
  });
}

function buildNoBetter(): DemoScript {
  return buildFull({
    kind: "no_better",
    code: "NO_BETTER_THAN_PLACEBO",
    emoji: "🟡",
    short: "NO BETTER THAN PLACEBO",
    sib: { n: 121, seed: 23, mean: -0.05, sd: 0.55 },
    cand: -0.18,
    candHoldout: -0.42,
    nulls: { seed: 7, mean: 0.05, sd: 0.55, hMean: -0.2, hSd: 0.75 },
    dsr: 0.071,
    pbo: 0.41,
    isTrades: 1180,
    holdoutTrades: 287,
    avgHold: 17.8,
    totalReturn: -0.21,
    family: 0.22,
    fidelity: 0.996,
    equity: { seed: 31, final: 0.78, vol: 0.032 },
    edge: {
      costs: {
        gross_is_sharpe: 1.21,
        net_is_sharpe: -0.18,
        gross_holdout_sharpe: 0.31,
        gross_random_pct: 0.88,
        breakeven_bps_per_side: 6.2,
        breakeven_status: "found",
        assumed_bps_per_side: 15,
        headroom_x: 0.41,
        trades_per_year: 236,
        cost_share_of_gross: 1.15,
      },
      market: {
        exposure_is: 0.52,
        exposure_holdout: 0.49,
        is: { beta: 0.48, alpha_ann: -0.06, alpha_t: -0.7, r2: 0.33, days: 1748 },
        holdout: { beta: 0.44, alpha_ann: -0.21, alpha_t: -1.4, r2: 0.29, days: 778 },
        holdout_return: -0.12,
        holdout_bh_return: 0.61,
        holdout_bh_sharpe: 0.71,
        is_bh_sharpe: 0.98,
        is_bh_return: 3.9,
      },
      years: {
        rows: [
          { year: 2020, days: 366, strategy: 0.62, buy_hold: 3.02, exposure_matched: 0.88, beat_matched: false },
          { year: 2021, days: 365, strategy: -0.14, buy_hold: 0.6, exposure_matched: 0.21, beat_matched: false },
          { year: 2022, days: 365, strategy: -0.22, buy_hold: -0.65, exposure_matched: -0.38, beat_matched: true },
          { year: 2023, days: 365, strategy: 0.09, buy_hold: 1.55, exposure_matched: 0.41, beat_matched: false },
          { year: 2024, days: 287, strategy: -0.06, buy_hold: 0.71, exposure_matched: 0.27, beat_matched: false },
        ],
        best_year: 2020,
        best_year_share_of_gains: 0.87,
        years_positive: 2,
        years_beat_matched: 1,
        years: 5,
      },
      regimes: {
        trend: [
          { regime: "uptrend", days: 1120, strategy_ann_return: 0.06, strategy_sharpe: 0.24, share_of_total: 1.4, market_ann_return: 0.88 },
          { regime: "downtrend", days: 628, strategy_ann_return: -0.19, strategy_sharpe: -0.9, share_of_total: -0.4, market_ann_return: -0.41 },
        ],
        volatility: [
          { regime: "calm", days: 583, strategy_ann_return: -0.11, strategy_sharpe: -0.7, share_of_total: -0.5, market_ann_return: 0.31 },
          { regime: "normal", days: 582, strategy_ann_return: 0.02, strategy_sharpe: 0.1, share_of_total: 0.4, market_ann_return: 0.42 },
          { regime: "wild", days: 583, strategy_ann_return: 0.05, strategy_sharpe: 0.2, share_of_total: 1.1, market_ann_return: 0.71 },
        ],
      },
      trades: {
        n: 1180,
        win_rate: 0.49,
        avg_win_pct: 1.31,
        avg_loss_pct: -1.36,
        payoff: 0.96,
        expectancy_pct: -0.05,
        top3_share_of_net: null,
        net_without_top3_pct: -61.2,
        longest_losing_streak: 12,
        avg_hold_bars: 17.8,
      },
      drawdowns: {
        max_drawdown: -0.47,
        max_drawdown_at: "2022-11-09",
        longest_underwater_days: 1290,
        worst_month: "2022-06",
        worst_month_return: -0.19,
      },
      replication: [
        { asset: "ETHUSDT", is_sharpe: -0.41, holdout_sharpe: -0.9, is_trades: 1214, random_pct: 0.31, total_return: -0.38 },
        { asset: "SOLUSDT", is_sharpe: 0.12, holdout_sharpe: -0.6, is_trades: 1096, random_pct: 0.52, total_return: -0.11 },
      ],
    },
    diagnosis: (m) => ({
      code: "COSTS_ATE_EDGE",
      title: "Costs ate the edge",
      headline:
        `Before costs its timing beats 88% of random entries; after 15 bps per side it beats only ${p0(m.rpct)}. ` +
        "Break-even cost is 6.2 bps per side at 236 trades a year.",
    }),
    findings: (m) => [
      {
        id: "costs",
        severity: "critical",
        title: "Costs eat the edge",
        detail:
          "Gross in-sample Sharpe +1.21 becomes -0.18 after 15 bps per side on about 236 trades a year. It only breaks even at 6.2 bps per side.",
        rx: ["REDUCE_TURNOVER", "WIDER_THRESHOLDS"],
      },
      {
        id: "holdout",
        severity: "critical",
        title: "Died out of sample",
        detail: `On the unseen holdout it beats only ${p0(m.hpct)} of random entries (needs 50%); holdout Sharpe ${s2(m.candHoldout)}.`,
        rx: ["REGIME_FILTER", "VOL_FILTER"],
      },
      {
        id: "timing",
        severity: "warning",
        title: "No timing skill after costs",
        detail: `Random entries with the same 52% time in market and ${m.isTrades} trades do as well: it beats only ${p0(m.rpct)} of them (needs 95%).`,
        rx: ["CONFIRMATION", "REGIME_FILTER"],
      },
      {
        id: "years",
        severity: "warning",
        title: "One year carried it",
        detail: "2020 made 87% of all gains; positive years: 2 of 5.",
        rx: ["REGIME_FILTER"],
      },
      {
        id: "family",
        severity: "info",
        title: "Some look-alikes share the edge",
        detail: `${p0(m.family)} of its ${m.nTrials} AI look-alikes beat random timing.`,
        rx: [],
      },
      {
        id: "alpha",
        severity: "info",
        title: "Mostly market exposure",
        detail: "Beta to BTCUSDT is 0.48; the alpha left over is -6% a year with t-stat -0.7, which is not significant.",
        rx: ["REGIME_FILTER"],
      },
    ],
    explanation: (m) =>
      `NO BETTER THAN PLACEBO: Costs ate the edge. On BTCUSDT 1h the strategy's gross in-sample Sharpe of +1.21 ` +
      `becomes -0.18 after 15 bps per side, and it only breaks even at 6.2 bps per side over 236 trades a year. ` +
      `After costs it beats just ${p0(m.rpct)} of random entries with the same exposure (needs 95%), and on the ` +
      `unseen holdout only ${p0(m.hpct)} (needs 50%). Next, examine whether trading less often keeps the gross ` +
      `edge. ${DISCLAIMER}`,
    durationMs: 0,
  });
}

function buildFailedSafety(): DemoScript {
  const diagnosis: Diagnosis = {
    code: "FAILED_SAFETY",
    title: "Caught reading the future",
    headline:
      "Signal multiplied by a same-bar return without shift(1) (fills at the bar that produced the signal), line 18.",
  };
  const report: TrialReport = {
    ...baseReport("failed_safety"),
    verdict: {
      code: "FAILED_SAFETY",
      label: "🔴 FAILED SAFETY",
      short: "FAILED SAFETY",
      emoji: "🔴",
      reasons: ["safety test failed"],
      protocol: 2.1,
      diagnosis,
    },
    diagnosis,
    explanation:
      "FAILED SAFETY: the strategy's signals changed when future data was altered or hidden (a checkpoint), which means it reads information it could not have had. PLACEBO tests strategies; it does not recommend trades.",
    untrialable_reason: undefined,
    duration_ms: 3320,
    safety: {
      pass: false,
      note: "fill-timing violation detected statically",
      first_diff: {
        line: 18,
        rule: "same_bar_fill",
        reason:
          "signal multiplied by a same-bar return without shift(1) (fills at the bar that produced the signal)",
      },
      static: {
        violations: [
          {
            line: 18,
            rule: "same_bar_fill",
            message:
              "signal multiplied by a same-bar return without shift(1) (fills at the bar that produced the signal)",
          },
        ],
        warnings: [
          {
            line: 19,
            rule: "full_series_stat",
            message: ".mean() over a whole series can leak future information",
          },
        ],
        parse_error: null,
      },
      dynamic: null,
      error: null,
    },
    run_log: [],
  };
  // Mirrors a real FAILED_SAFETY run: safety reports ok:true with summary.pass:false and the
  // verdict follows immediately, with no verdict phase.
  const events: DemoEvent[] = [
    { at: 0, type: "phase_started", payload: { phase: "intake", label: "Intake" } },
    {
      at: 150,
      type: "phase_done",
      payload: {
        phase: "intake",
        ok: true,
        summary: { format: "python", bars: 52416, range: ["2020-01-01", "2026-12-01"] },
      },
    },
    { at: 180, type: "phase_started", payload: { phase: "safety", label: "Safety (time-travel)" } },
    {
      at: 3300,
      type: "phase_done",
      payload: { phase: "safety", ok: true, summary: { pass: false, error: null } },
    },
    {
      at: 3320,
      type: "verdict",
      payload: {
        verdict: "FAILED_SAFETY",
        label: "🔴 FAILED SAFETY",
        emoji: "🔴",
        explanation: report.explanation,
        diagnosis,
        protocol: 2.1,
      },
    },
  ];
  return { kind: "failed_safety", label: "Failed safety", events, report };
}

function buildUntrialable(): DemoScript {
  const reason = "the strategy language cannot express it — it trades options";
  const diagnosis: Diagnosis = {
    code: "UNTRIALABLE",
    title: "Could not be tried fairly",
    headline: `Untrialable: ${reason}.`,
  };
  const report: TrialReport = {
    ...baseReport("untrialable"),
    verdict: {
      code: "UNTRIALABLE",
      label: "⚪ UNTRIALABLE",
      short: "UNTRIALABLE",
      emoji: "⚪",
      reasons: [`untrialable: ${reason}`],
      protocol: 2.1,
      diagnosis,
    },
    diagnosis,
    explanation: `UNTRIALABLE: ${reason}. No verdict was given because a faithful, safe trial could not be constructed. PLACEBO tests strategies; it does not recommend trades.`,
    untrialable_reason: reason,
    translation: { notes: ["options legs have no representation in the strategy language"] },
    duration_ms: 3410,
    run_log: BASE_LOG,
  };
  const events: DemoEvent[] = [
    { at: 0, type: "phase_started", payload: { phase: "intake", label: "Intake" } },
    {
      at: 120,
      type: "phase_done",
      payload: {
        phase: "intake",
        ok: true,
        summary: { format: "english", bars: 52416, range: ["2020-01-01", "2026-12-01"] },
      },
    },
    { at: 160, type: "phase_started", payload: { phase: "safety", label: "Safety (time-travel)" } },
    { at: 520, type: "phase_done", payload: { phase: "safety", ok: true, summary: { pass: true, error: null } } },
    { at: 540, type: "phase_started", payload: { phase: "translate", label: "Translate" } },
    { at: 3400, type: "phase_done", payload: { phase: "translate", ok: true, summary: null } },
    {
      at: 3410,
      type: "verdict",
      payload: {
        verdict: "UNTRIALABLE",
        label: "⚪ UNTRIALABLE",
        emoji: "⚪",
        explanation: report.explanation,
        diagnosis,
        protocol: 2.1,
      },
    },
  ];
  return { kind: "untrialable", label: "Untrialable", events, report };
}

// ------------------------------------------------------------------ the event script

function fullRunEvents(
  report: TrialReport,
  siblings: { i: number; sharpe: number; total_return: number; trade_count: number }[],
  m: Metrics,
): DemoEvent[] {
  const events: DemoEvent[] = [];
  const push = (at: number, type: string, payload: Record<string, unknown>) =>
    events.push({ at, type, payload });
  const v = report.verdict!;
  const st = report.stats!;
  const gates = slimGates(v.gates ?? []);
  // Same order and rough shape as backend/pipeline.py: intake and fidelity are near-instant,
  // safety and translation take seconds; the stage director gives the fast gates their beat.
  push(0, "phase_started", { phase: "intake", label: "Intake" });
  push(160, "phase_done", {
    phase: "intake",
    ok: true,
    summary: { format: "python", bars: 52416, range: ["2020-01-01", "2026-12-01"] },
  });
  push(200, "phase_started", { phase: "safety", label: "Safety (time-travel)" });
  push(2900, "phase_done", { phase: "safety", ok: true, summary: { pass: true, error: null } });
  push(2920, "phase_started", { phase: "translate", label: "Translate" });
  push(4700, "phase_done", { phase: "translate", ok: true, summary: null });
  push(4720, "phase_started", { phase: "fidelity", label: "Fidelity gate" });
  push(4760, "phase_done", {
    phase: "fidelity",
    ok: true,
    summary: { pass: true, match: report.fidelity?.daily_signal_match, verifiable: true },
  });
  push(4770, "phase_started", { phase: "placebo", label: "Placebo group" });

  const cand = st.candidate_is_sharpe;
  const start = 6900;
  const tick = 72;
  const perTick = 3;
  let scored = 0;
  let lastAt = start;
  while (scored < siblings.length) {
    lastAt = start + Math.floor(scored / perTick) * tick;
    for (let k = 0; k < perTick && scored < siblings.length; k++) {
      const s = siblings[scored];
      const soFar = siblings.slice(0, scored + 1);
      const rank = 1 + soFar.filter((x) => x.sharpe > cand).length;
      push(lastAt, "sibling_scored", {
        i: s.i,
        sharpe: s.sharpe,
        total_return: s.total_return,
        trade_count: s.trade_count,
        n: scored + 1,
        rank_so_far: rank,
        of: scored + 2,
        candidate_sharpe: cand,
      });
      scored += 1;
    }
  }
  const t = lastAt + 260;
  push(t, "phase_done", {
    phase: "placebo",
    ok: true,
    summary: { n_distinct: siblings.length, source: "llm" },
  });
  push(t + 20, "phase_started", { phase: "backtest", label: "Random-timing arm" });
  push(t + 1300, "phase_done", {
    phase: "backtest",
    ok: true,
    summary: { n: 256, trade_count: report.random_null?.trade_count_matched },
  });
  push(t + 1320, "phase_started", { phase: "stats", label: "Statistics" });
  push(t + 1390, "phase_done", {
    phase: "stats",
    ok: true,
    summary: {
      rank: st.placebo_rank,
      of: st.of,
      dsr: st.dsr,
      random_pct: st.random_percentile,
      holdout_random_pct: st.holdout_random_percentile,
      is_trades: st.is_trades,
      n_trials: st.n_trials,
    },
  });
  // The diagnosis measures costs, exposure, years, regimes, replication and the look-alike family
  // (~2–3 s live); the verdict is final when it lands.
  push(t + 1400, "phase_started", { phase: "diagnose", label: "Diagnosis" });
  const fallback = `${v.short}: ${report.diagnosis?.title}. ${report.diagnosis?.headline} ${DISCLAIMER}`;
  push(t + 3300, "diagnosis", {
    verdict: v.code,
    label: v.label,
    emoji: v.emoji,
    explanation: fallback,
    diagnosis: report.diagnosis,
    protocol: 2.1,
    gates,
    findings: (report.findings ?? []).slice(0, 8).map(({ id, severity, title, detail, rx }) => ({ id, severity, title, detail, rx })),
    edge: report.edge ?? null,
  });
  push(t + 3320, "phase_done", {
    phase: "diagnose",
    ok: true,
    summary: { diagnosis: report.diagnosis?.code, verdict: v.code, family_skill: m.family },
  });
  // Claude writes the grounded case summary here (~4–8 s live); the stage shows the deliberation.
  push(t + 3340, "phase_started", { phase: "verdict", label: "Verdict" });
  push(t + 7600, "verdict", {
    verdict: v.code,
    label: v.label,
    emoji: v.emoji,
    explanation: report.explanation,
    diagnosis: report.diagnosis,
    protocol: 2.1,
    gates,
    stats: {
      placebo_percentile: st.placebo_percentile,
      dsr: st.dsr,
      holdout_sharpe: st.holdout_sharpe,
      random_percentile: st.random_percentile,
      holdout_random_percentile: st.holdout_random_percentile,
      rank: st.placebo_rank,
      of: st.of,
    },
  });
  push(t + 7610, "phase_done", { phase: "verdict", ok: true, summary: null });
  return events;
}

function buildDemoRaw(kind: DemoKind): DemoScript {
  switch (kind) {
    case "approved":
      return buildApproved();
    case "no_better":
      return buildNoBetter();
    case "failed_safety":
      return buildFailedSafety();
    case "untrialable":
      return buildUntrialable();
  }
}

// ------------------------------------------------------------------ claim on trial (preview)
/** The reel-style claim the no-better preview was "filed" with (as on the trial page's examples). */
const DEMO_CLAIM = { metric: "total_return_pct" as const, value: 44.54, note: "a reel: NIFTY 15m backtest, 392 trades", declared_tries: null };

const pct0 = (x: number | null | undefined) => (x === null || x === undefined ? "n/a" : `${Math.round(x * 100)}%`);
const sgn = (x: number | null | undefined) => (x === null || x === undefined ? "n/a" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}`);

/**
 * What the server's read-time `derived` holds, built from this preview's own numbers (wording as in
 * backend/claim.py). No fingerprint and no break-even count: those need the real evidence.
 */
function demoDerived(report: TrialReport): ReportDerived {
  const code = report.verdict?.code;
  const gates = Object.fromEntries((report.verdict?.gates ?? []).map((g) => [g.id, g]));
  const st = report.stats;
  const edge = report.edge;
  const killers: Killer[] = [];
  const k = (id: Killer["id"], name: string, status: Killer["status"], detail: string, anchor: string | null = null) =>
    killers.push({ id, name, status, detail, anchor });
  if (code === "FAILED_SAFETY") k("lookahead", "Look-ahead", "flagged", "Caught: its signals changed when future bars were hidden or shuffled.", "safety");
  else if (report.safety?.dynamic?.checkpoints?.length)
    k("lookahead", "Look-ahead", "checked", `Time-travel test passed: signals before each of ${report.safety.dynamic.checkpoints.length} checkpoints were identical with the future hidden or shuffled.`, "safety");
  else k("lookahead", "Look-ahead", "not covered", "The trial stopped before a causal strategy existed.");
  k("survivorship", "Survivorship", "not covered", "BTC, ETH and SOL are coins that survived and grew. A rule that worked on them may have failed on coins that died, and PLACEBO has no dead-coin data; replicating on the other two survivors does not fix this.");
  if (!st || !edge) {
    for (const [id, name] of [["overfitting", "Overfitting"], ["snooping", "Data snooping"], ["costs", "Ignoring costs"], ["regime", "Regime change"]] as const)
      k(id, name, "not covered", "Not measured: the trial stopped before statistics were computed.");
    return { version: 1, killers, transplant: { transplanted: false, mentioned: [], trialled_on: `${report.input?.asset} ${report.input?.timeframe}` } };
  }
  const fam = edge.family;
  const e5 = gates.E5;
  k("overfitting", "Overfitting", (st.pbo ?? 0) >= 0.5 || (e5 && !e5.pass) ? "flagged" : "checked",
    `Probability of backtest overfitting ${(st.pbo ?? 0).toFixed(2)}; ${pct0(fam?.rate)} of ${fam?.n ?? 0} AI look-alikes share the edge; it ranks ${st.placebo_rank} of ${st.of} against its look-alikes.`, "histogram");
  k("snooping", "Data snooping", st.dsr >= 0.95 ? "checked" : "flagged", `Deflated Sharpe ${(Math.floor(st.dsr * 1000) / 1000).toFixed(3)} after N = ${st.n_trials ?? st.of - 1} variants (needs 0.95).`, "gates");
  const c = edge.costs;
  const eaten = c?.breakeven_status === "found" && (c.breakeven_bps_per_side ?? 0) < (c.assumed_bps_per_side ?? 0);
  k("costs", "Ignoring costs", eaten ? "flagged" : "checked",
    `Charged ${c?.assumed_bps_per_side} bps per side on about ${Math.round(c?.trades_per_year ?? 0)} trades a year: gross Sharpe ${sgn(c?.gross_is_sharpe)} becomes ${sgn(c?.net_is_sharpe)} after costs. Break-even cost per side: ${c?.breakeven_status === "above 100 bps" ? "above 100 bps" : `${(c?.breakeven_bps_per_side ?? 0).toFixed(1)} bps`}.`, "edge");
  const e3 = gates.E3;
  const worst = [...(edge.regimes?.trend ?? [])].sort((a, b) => (a.strategy_ann_return ?? 0) - (b.strategy_ann_return ?? 0))[0];
  const share = edge.years?.best_year_share_of_gains;
  const oneYear = share != null && share >= 0.6 && (edge.years?.years ?? 0) >= 3;
  const parts = [
    e3?.value == null ? "the holdout is too thin to test" : `on the unseen holdout it beats ${pct0(e3.value)} of random timing (needs 50%)`,
    worst ? `its weakest trend regime (${worst.regime}) returns ${pct0(worst.strategy_ann_return)} a year` : null,
    share != null ? `its best year, ${edge.years?.best_year}, made ${pct0(share)} of all gains` : null,
  ].filter(Boolean) as string[];
  const t = parts.join("; ");
  k("regime", "Regime change", e3?.value == null ? "partial" : !e3.pass || oneYear ? "flagged" : "checked",
    `${t.charAt(0).toUpperCase()}${t.slice(1)}. A paper forward trial keeps testing it on bars that did not exist yet.`, "edge");
  const filed = report.input?.claim;
  const mentions = filed?.note && /nifty/i.test(filed.note)
    ? [{ kind: "market" as const, label: "NIFTY", token: "NIFTY", where: "claim" as const, line: null },
       { kind: "timeframe" as const, label: "15m", token: "15m", where: "claim" as const, line: null }]
    : [];
  return {
    version: 1,
    killers,
    transplant: { transplanted: mentions.length > 0, mentioned: mentions, trialled_on: `${report.input?.asset} ${report.input?.timeframe}` },
    honest_n: st.dsr < 0.95
      ? { n_in_dsr: st.n_trials ?? st.of - 1, lineage_tries: 0, n_lookalikes: report.placebo?.n_distinct ?? null, dsr: st.dsr, threshold: 0.95,
          consistent: true, breakeven_n: null, extra_tries_absorbed: null, passes_now: false, reliable: true, note: null, curve: [] }
      : null,
  };
}

export function buildDemo(kind: DemoKind): DemoScript {
  const script = buildDemoRaw(kind);
  if (kind === "no_better" && script.report.input) script.report.input.claim = { ...DEMO_CLAIM };
  script.report.derived = demoDerived(script.report);
  return script;
}

export const DEMO_KINDS: { kind: DemoKind; label: string; code: VerdictCode }[] = [
  { kind: "approved", label: "🟢 Approved", code: "APPROVED" },
  { kind: "no_better", label: "🟡 No better than placebo", code: "NO_BETTER_THAN_PLACEBO" },
  { kind: "failed_safety", label: "🔴 Failed safety", code: "FAILED_SAFETY" },
  { kind: "untrialable", label: "⚪ Untrialable", code: "UNTRIALABLE" },
];

export { PHASE_META };
