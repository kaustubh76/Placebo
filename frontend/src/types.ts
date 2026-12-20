// Shapes of the PLACEBO API (backend/pipeline.py, backend/app.py, backend/store.py).

export type VerdictCode =
  | "APPROVED"
  | "NO_BETTER_THAN_PLACEBO"
  | "FAILED_SAFETY"
  | "UNTRIALABLE";

export interface TrialSpec {
  source: string;
  format: "auto" | "python" | "pine" | "english" | "dsl";
  asset: string;
  timeframe: string;
  fee_bps: number;
  slippage_bps: number;
  public: boolean;
  parent_trial_id?: string | null;
  manifest?: Record<string, unknown> | null;
  /** what a post claimed about the strategy (descriptive: never changes the verdict) */
  claim?: ClaimSpec | null;
}

/** Protocol v2 gate (E1–E6; E6 since v2.1). */
export interface Gate {
  id: string;
  name: string;
  question?: string;
  value: number | null;
  threshold: number;
  unit?: "percentile" | "probability" | "trades" | "share" | string;
  note?: string | null;
  pass: boolean;
  alt_value?: number | null;
  alt_threshold?: number;
}

export interface Diagnosis {
  code: string;
  title: string;
  headline: string;
}

export type Severity = "critical" | "warning" | "info" | "positive";

export interface Finding {
  id: string;
  severity: Severity;
  title: string;
  detail: string;
  evidence?: Record<string, unknown>;
  rx: string[];
}

export interface VerdictInfo {
  code: VerdictCode;
  label: string;
  short: string;
  emoji: string;
  reasons?: string[];
  thresholds?: Thresholds;
  protocol?: number;
  gates?: Gate[];
  diagnosis?: Diagnosis;
}

export interface Thresholds {
  placebo_pct: number;
  dsr: number;
  holdout_sharpe?: number;
  random_pct: number;
  holdout_random_pct?: number;
  min_holdout_trades?: number;
  min_trades?: number;
  family_skill?: number;
  min_lookalikes?: number;
}

export interface YearRow {
  year: number;
  days: number;
  strategy: number | null;
  buy_hold: number | null;
  exposure_matched: number | null;
  beat_matched: boolean;
}

export interface RegimeRow {
  regime: string;
  days: number;
  strategy_ann_return: number | null;
  strategy_sharpe: number | null;
  share_of_total: number | null;
  market_ann_return: number | null;
}

export interface OlsFit {
  beta: number | null;
  alpha_ann: number | null;
  alpha_t: number | null;
  r2: number | null;
  days: number;
}

export interface EdgeReport {
  costs?: {
    gross_is_sharpe: number | null;
    net_is_sharpe: number | null;
    gross_holdout_sharpe?: number | null;
    gross_random_pct: number | null;
    breakeven_bps_per_side: number | null;
    breakeven_status: string;
    assumed_bps_per_side: number | null;
    headroom_x: number | null;
    trades_per_year: number | null;
    cost_share_of_gross: number | null;
  };
  market?: {
    exposure_is: number | null;
    exposure_holdout: number | null;
    is: OlsFit;
    holdout: OlsFit;
    holdout_return: number | null;
    holdout_bh_return: number | null;
    holdout_bh_sharpe: number | null;
    is_bh_sharpe: number | null;
    is_bh_return: number | null;
  };
  years?: {
    rows: YearRow[];
    best_year: number | null;
    best_year_share_of_gains: number | null;
    years_positive: number;
    years_beat_matched: number;
    years: number;
  };
  regimes?: { trend: RegimeRow[]; volatility: RegimeRow[]; method?: string };
  trades?: {
    n: number;
    win_rate?: number | null;
    avg_win_pct?: number | null;
    avg_loss_pct?: number | null;
    payoff?: number | null;
    expectancy_pct?: number | null;
    top3_share_of_net?: number | null;
    net_without_top3_pct?: number | null;
    longest_losing_streak?: number;
    avg_hold_bars?: number | null;
  };
  drawdowns?: {
    max_drawdown: number | null;
    max_drawdown_at?: string | null;
    longest_underwater_days: number | null;
    worst_month?: string | null;
    worst_month_return?: number | null;
  };
  replication?: Array<{
    asset: string;
    is_sharpe?: number | null;
    holdout_sharpe?: number | null;
    is_trades?: number;
    random_pct?: number | null;
    total_return?: number | null;
    error?: string;
  }>;
  family?: {
    rate: number | null;
    n: number;
    n_skilled?: number;
    n_without_trades?: number;
    buckets?: number;
    nulls_per_bucket?: number;
    method?: string;
    note?: string;
  };
  inert?: {
    n_is: number;
    is_trades: number;
    is_hold_bars: number | null;
    null_median_is_sharpe: number | null;
    null_p95_is_sharpe: number | null;
    holdout_trades: number;
    null_median_holdout_sharpe: number | null;
  };
  timings_ms?: Record<string, number>;
}

export interface BlindCurve {
  id: string;
  v: number[];
  kind: "candidate" | "lookalike" | "random";
  label: string;
  sharpe: number;
}

export interface CurvesReport {
  equity?: { t: string[]; strategy: number[]; buy_hold: number[]; holdout_start: string | null };
  blind?: { curves: BlindCurve[]; answer: string | null; period: [string, string] };
}

export interface LedgerInfo {
  lineage_id?: string;
  parent_trial_id?: string | null;
  tries_before: number;
  holdout_looks_before: number;
  n_trials_in_dsr?: number;
}

export interface SafetyCheckpoint {
  t: number;
  time?: string;
  match: boolean;
  diffs?: number;
  error?: string;
}

export interface StaticFinding {
  line?: number | null;
  rule: string;
  message: string;
}

export interface SafetyReport {
  pass: boolean;
  /** strategy-language submission: causal by construction, no time-travel test needed */
  by_construction?: boolean;
  note?: string;
  error?: string | null;
  first_diff?: {
    checkpoint?: number;
    bar?: number | null;
    time?: string | null;
    reason?: string;
    rule?: string;
    line?: number | null;
    trunc_value?: number;
    shuffled_value?: number;
    static_hint?: StaticFinding;
  } | null;
  dynamic?: {
    pass: boolean;
    checkpoints: SafetyCheckpoint[];
    first_diff?: unknown;
    error?: string | null;
  } | null;
  static?: {
    warnings: StaticFinding[];
    violations: StaticFinding[];
    parse_error?: string | null;
  };
}

export interface FidelityReport {
  verifiable: boolean;
  pass: boolean | null;
  note?: string;
  error?: string;
  daily_signal_match?: number;
  orig_total_return?: number;
  translated_total_return?: number;
  return_rel_diff?: number;
  thresholds?: { signal_match: number; return_rel_diff: number };
}

export interface ManifestChoice {
  path: string;
  type: string;
  range?: [number, number];
  options?: unknown[];
}

export interface TranslationReport {
  strategy?: Record<string, unknown> | null;
  manifest?: { choices: ManifestChoice[]; family?: string } | null;
  family?: string;
  notes?: string[];
}

export interface PlaceboScore {
  i: number;
  sharpe: number;
  total_return: number;
}

export interface PlaceboReport {
  requested: number;
  valid: number;
  invalid_dropped: number;
  exact_dups: number;
  near_dups: number;
  n_distinct: number;
  source: string;
  fallback_used: boolean;
  manifest_sampled: number;
  reroutes: number;
  model_errors: number;
  sharpes: number[];
  sharpe_bins: { bins: number[]; counts: number[] };
  scores: PlaceboScore[];
}

export interface DsrDetail {
  dsr: number;
  sr0?: number;
  T?: number;
  N?: number;
  skew?: number;
  kurt?: number;
  z?: number;
  note?: string;
}

export interface PboDetail {
  pbo: number;
  combinations?: number;
  mean_lambda?: number;
  median_lambda?: number;
  note?: string | null;
}

export interface StatsReport {
  placebo_rank: number;
  of: number;
  placebo_percentile: number;
  dsr: number;
  dsr_detail?: DsrDetail;
  pbo: number;
  pbo_detail?: PboDetail;
  holdout_sharpe: number;
  random_percentile: number;
  holdout_random_percentile?: number | null;
  is_trades?: number;
  holdout_trades?: number;
  n_trials?: number;
  candidate_is_sharpe: number;
  candidate_is_sharpe_nonannual?: number;
  placebo_is_sharpe_median?: number;
}

export interface RandomNullReport {
  n: number;
  trade_count_matched: number;
  avg_hold_matched: number;
  seed: number;
  sharpes: number[];
  nonannual_sharpes: number[];
  gross_sharpes?: number[];
  holdout?: { n: number; trade_count_matched: number; avg_hold_matched: number; sharpes: number[] } | null;
  method?: string;
}

export interface RunLogEntry {
  phase?: string;
  role?: string;
  model?: string;
  served_model?: string | null;
  status?: string | number;
  prompt_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  ttft_ms?: number | null;
  total_ms?: number;
  cost_usd?: number;
  reroutes?: number;
  error?: string | null;
}

export interface DataInfo {
  asset?: string;
  timeframe?: string;
  bars?: number;
  range_start?: string;
  range_end?: string;
  gaps_found?: number;
  dropped_ranges?: number;
  dropped_bars?: number;
  duplicates_dropped?: number;
}

export interface SplitInfo {
  is_fraction: number;
  split_bar: number;
  is_start: string;
  is_end: string;
  holdout_start: string;
  holdout_end: string;
}

export interface CandidateReport {
  is_sharpe: number;
  holdout_sharpe: number;
  total_return: number;
  trade_count: number;
  avg_hold_bars: number;
}

export interface TrialReport {
  trial_id?: string;
  created_at?: string;
  input?: {
    format_requested?: string;
    format_detected?: string;
    asset?: string;
    timeframe?: string;
    fee_bps?: number;
    slippage_bps?: number;
    source_chars?: number;
    claim?: ClaimSpec;
  };
  seed?: number;
  thresholds?: Thresholds;
  disclaimer?: string;
  sandbox_mode?: string;
  verdict?: VerdictInfo;
  explanation?: string;
  untrialable_reason?: string;
  duration_ms?: number;
  data?: DataInfo;
  split?: SplitInfo;
  candidate?: CandidateReport;
  translation?: TranslationReport;
  fidelity?: FidelityReport;
  safety?: SafetyReport;
  placebo?: PlaceboReport;
  random_null?: RandomNullReport;
  stats?: StatsReport;
  run_log?: RunLogEntry[];
  original_signals_summary?: { bars: number; nonzero_share: number };
  interpretation?: {
    interpreted: boolean;
    assumptions?: string[];
    note?: string;
  };
  timings?: Record<string, { started_ms?: number; duration_ms?: number }>;
  speed?: SpeedReport;
  protocol?: { version: number; thresholds?: Thresholds };
  diagnosis?: Diagnosis;
  findings?: Finding[];
  edge?: EdgeReport;
  curves?: CurvesReport;
  ledger?: LedgerInfo;
  explanation_check?: { used: string; reason?: string; numbers_checked?: boolean; ungrounded?: number[] };
  /** read-time evidence from GET /api/trials/{id} (attached by api.getTrial; never stored) */
  derived?: ReportDerived | null;
  verdict_v2?: { code: VerdictCode; label: string; diagnosis_code?: string | null; diagnosis_title?: string | null; protocol?: number } | null;
}

// ----------------------------------------------------------------------------- Strategy Doctor
export interface DoctorTreatment {
  i: number;
  rx: string;
  change: string;
  train_sharpe: number | null;
  train_pct: number | null;
  train_trades: number;
  val_sharpe?: number | null;
  val_pct?: number | null;
  finalist?: boolean;
}

export interface DoctorWinner extends DoctorTreatment {
  val_trades?: number;
  holdout_sharpe: number | null;
  holdout_pct: number | null;
  holdout_trades?: number;
  is_sharpe?: number | null;
  dsr: number | null;
  n_trials: number;
  strategy: Record<string, unknown>;
}

export interface DoctorResult {
  trial_id: string;
  asset: string;
  timeframe: string;
  targets: string[];
  split: { train: [string, string]; validation: [string, string]; holdout: [string, string] };
  baseline: {
    train_sharpe: number | null;
    train_pct: number | null;
    train_trades: number;
    val_sharpe: number | null;
    val_pct: number | null;
    holdout_sharpe: number | null;
    holdout_pct: number | null;
  };
  counts: { requested: number; valid: number; invalid: number; duplicates: number; model_errors: number; output_tokens: number };
  n_scored: number;
  n_eligible: number;
  treatments: DoctorTreatment[];
  winner: DoctorWinner | null;
  outcome: "improved" | "promising" | "not_better" | "no_survivor";
  summary: string;
  ledger: { tries_added: number; holdout_looks_added: number; tries_before: number };
  speed?: SpeedReport;
  duration_ms: number;
  job_id?: string;
}

export interface JobInfo {
  job_id: string;
  kind: string;
  trial_id: string;
  status: "queued" | "running" | "done" | "failed";
  created_at: string;
  result: (DoctorResult & { error?: string }) | null;
}

// ----------------------------------------------------------------------------- paper forward trials
export interface ForwardSnapshot {
  asof: string;
  start: string;
  bars_forward: number;
  position: "LONG" | "FLAT" | "SHORT";
  computed_at: string;
  status: "WAITING" | "TOO EARLY" | "DRIFT ALERT" | "AHEAD OF BACKTEST" | "WITHIN EXPECTATIONS";
  status_note: string;
  percentile_vs_backtest?: number | null;
  days?: number | null;
  forward_return?: number | null;
  bh_return?: number | null;
  forward_sharpe?: number | null;
  max_drawdown?: number | null;
  exposure?: number | null;
  since?: string;
  open_trade?: { entry: string; entry_price: number | null; unrealised_pct: number | null } | null;
  last_close?: number | null;
  trades?: Array<{ entry: string; exit: string | null; entry_price: number | null; exit_price: number | null; return_pct: number | null; open: boolean; carried_in: boolean }>;
  n_trades?: number;
  curve?: { t: string[]; strategy: number[]; buy_hold: number[] };
  band?: { day: number[]; p5: number[]; p50: number[]; p95: number[]; final_p5: number | null; final_p50: number | null; final_p95: number | null } | null;
}

export interface ForwardRun {
  id: string;
  trial_id: string;
  asset: string;
  timeframe: string;
  fee_bps: number;
  slippage_bps: number;
  start_ts: string;
  enrolled_at: string;
  status: string;
  last_update: string | null;
  verdict: VerdictCode | null;
  diagnosis: string | null;
  title: string | null;
  snapshot: ForwardSnapshot | null;
}

export interface ForwardBoardRow {
  id: string;
  trial_id: string;
  asset: string;
  timeframe: string;
  enrolled_at: string;
  start_ts: string;
  last_update: string | null;
  verdict: VerdictCode | null;
  diagnosis: string | null;
  title: string | null;
  status: string | null;
  status_note?: string | null;
  days?: number | null;
  forward_return?: number | null;
  bh_return?: number | null;
  position?: string | null;
  since?: string | null;
  percentile_vs_backtest?: number | null;
  n_trades?: number | null;
  asof?: string | null;
  bars_forward?: number | null;
  run_status?: string;
}

export interface ForwardBoard {
  runs: ForwardBoardRow[];
  feed: { fetches: number; bars_added: number; errors: number; last_error: string | null; last_ok: string | null };
  loop: { updates: number; errors: number; last_error: string | null; last_run: string | null };
  note: string;
}

// ----------------------------------------------------------------------------- "If I invest $X"
export interface DosageStats {
  final_p5: number;
  final_p25: number;
  final_p50: number;
  final_p75: number;
  final_p95: number;
  p_loss: number;
  max_dd_median: number;
  max_dd_1_in_20: number;
  fan: { day: number[]; p5: number[]; p25: number[]; p50: number[]; p75: number[]; p95: number[] };
}

export interface DosageResult {
  capital: number;
  horizon_days: number;
  max_drawdown_pct: number;
  paths: number;
  scenarios: { edge_holds: DosageStats; edge_is_luck: DosageStats; buy_hold: DosageStats | null };
  size_for_limit: number;
  at_size: DosageStats | null;
  method: string;
  disclaimer: string;
  context?: { is_sharpe?: number; holdout_sharpe?: number; verdict?: string; diagnosis?: string };
}

export interface SpeedPhase {
  calls: number;
  output_tokens: number;
  prompt_tokens?: number;
  total_ms?: number;
  seconds?: number;
  tok_s?: number | null;
}

export interface SpeedReport {
  claude: {
    calls: number;
    output_tokens: number;
    wall_s: number;
    tok_s: number | null;
    by_phase: Record<string, SpeedPhase>;
  };
  nexus: {
    calls: number;
    output_tokens: number;
    prompt_tokens: number;
    cached_tokens: number;
    cache_hit_pct: number | null;
    ttft_median_ms: number | null;
    per_stream_tok_s_median: number | null;
    wall_s: number | null;
    aggregate_tok_s: number | null;
    reroutes: number;
    /** calls the router answered on another serving, inside this trial (newer reports) */
    fallback?: {
      calls: number;
      served_models: string[];
      ttft_median_ms: number | null;
      per_stream_tok_s_median: number | null;
    } | null;
  };
  comparison: {
    nexus_to_claude_tok_s_ratio: number | null;
    claude_equivalent_s: number | null;
    speedup_vs_claude: number | null;
    note?: string;
  };
}

export interface TrialDetail {
  trial_id: string;
  status: "queued" | "running" | "done" | "failed";
  created_at: string;
  asset: string;
  timeframe: string;
  format: string;
  public: boolean;
  verdict: VerdictCode | null;
  parent_id?: string | null;
  lineage?: {
    id: string;
    tries: number;
    holdout_looks: number;
    trials: Array<{ id: string; parent_id: string | null; created_at: string; verdict: string | null; status: string }>;
  } | null;
  report: TrialReport | null;
  derived?: ReportDerived | null;
}

export interface TrialListItem {
  id: string;
  created_at: string;
  asset: string;
  timeframe: string;
  format: string;
  status: string;
  verdict: VerdictCode | null;
  verdict_label: string | null;
  rank: number | null;
  of: number | null;
  duration_ms: number | null;
  public: boolean;
  preview: string;
  /** the example / library / Pine title when the source names itself (backend/naming.py) */
  name?: string | null;
}

export interface ExampleStrategy {
  id: string;
  title: string;
  format: "python" | "pine" | "english" | "dsl";
  asset: string;
  timeframe: string;
  description: string;
  hint?: string;
  source: string;
  /** strategy-language examples: the registered look-alike choices */
  manifest?: Record<string, unknown>;
  /** a server that cannot translate opens this recorded run instead of starting a new trial */
  recorded_trial_id?: string;
  /** reel-style examples carry the post's claim so the form can prefill it */
  claim?: ClaimSpec;
}

export interface ScoreboardItem {
  id: string;
  created_at: string;
  asset: string;
  timeframe: string;
  format: string;
  verdict: VerdictCode;
  verdict_label: string;
  rank: number | null;
  of: number | null;
  duration_ms: number | null;
  family: string | null;
  is_sharpe: number | null;
  /** Protocol v2: the diagnosis title ("Costs ate the edge") and its code. */
  diagnosis?: string | null;
  diagnosis_code?: string | null;
  protocol?: number | null;
}

export interface ScoreboardData {
  totals: {
    trials: number;
    approved: number;
    failed_safety: number;
    no_better_than_placebo: number;
    untrialable: number;
  };
  trials: ScoreboardItem[];
}

export interface HealthData {
  status: string;
  /** false on a hosted copy that cannot translate Python, Pine or English */
  translation?: boolean;
  hosted?: boolean;
  claude_backend: string;
  claude_model: string;
  sandbox_mode: string;
  docker_reason: string;
  /** false where neither Docker nor macOS seatbelt can run user Python (older servers omit it) */
  sandbox_available?: boolean;
  sandbox_reason?: string;
  router: {
    requests: number;
    served_ultra: number;
    served_other: number;
    served_other_models: Record<string, number>;
    errors: number;
    reroutes: number;
  };
  daily_output_tokens: number;
  daily_cap: number;
  trial_cap: number;
  data_available: Record<string, boolean>;
  disclaimer: string;
  protocol_version?: number;
  live_feed?: {
    feed?: { fetches?: number; bars_added?: number; errors?: number; last_error?: string | null; last_ok?: string | null };
    forward?: { updates?: number; errors?: number; last_error?: string | null; last_run?: string | null };
    loop_enabled?: boolean;
  };
}

// ----------------------------------------------------------------------------- strategy library
export interface LibraryTrialSummary {
  trial_id: string;
  status: string;
  asset?: string;
  timeframe?: string;
  verdict?: VerdictCode | null;
  label?: string | null;
  diagnosis?: string | null;
  diagnosis_title?: string | null;
  headline?: string | null;
  gates?: Array<{ id: string; name: string; value: number | null; threshold: number; pass: boolean }>;
  is_sharpe?: number | null;
  holdout_sharpe?: number | null;
  dsr?: number | null;
  n_trials?: number | null;
  random_pct?: number | null;
  is_trades?: number | null;
  n_lookalikes?: number | null;
  verdict_v2?: { code: VerdictCode; label: string; diagnosis_title?: string | null } | null;
  lineage?: { tries: number; holdout_looks: number } | null;
}

export interface LibraryForwardSummary {
  run_id: string;
  start_ts: string;
  last_update: string | null;
  status?: string | null;
  status_note?: string | null;
  days?: number | null;
  forward_return?: number | null;
  bh_return?: number | null;
  position?: string | null;
  since?: string | null;
  percentile_vs_backtest?: number | null;
  n_trades?: number | null;
  asof?: string | null;
}

export interface LibraryMarket {
  asset: string;
  key: string;
  trial: LibraryTrialSummary | null;
  forward: LibraryForwardSummary | null;
  treatment: {
    job_id?: string | null;
    outcome?: string | null;
    summary?: string | null;
    change?: string | null;
    rx?: string | null;
    error?: string | null;
    started_at?: string | null;
    finished_at?: string | null;
    child: LibraryTrialSummary | null;
    child_forward: LibraryForwardSummary | null;
  } | null;
}

export interface LibraryEntry {
  id: string;
  name: string;
  timeframe: string;
  rules: string;
  reference: string;
  strategy: Record<string, unknown>;
  manifest: { family?: string; choices: ManifestChoice[] };
  markets: LibraryMarket[];
}

export interface LibraryData {
  registry: {
    title: string;
    registered_at: string;
    protocol: number;
    defaults: { fee_bps: number; slippage_bps: number; seed: number; direction: string; fraction: number };
    listing_rule: string;
    near_miss_rule: string;
    disclaimer: string;
  } | null;
  entries: LibraryEntry[];
  run: {
    started_at?: string | null;
    finished_at?: string | null;
    stage?: string | null;
    /** keys ("tsmom28:SOLUSDT") failing exactly one gate under the current protocol, sent to the Doctor */
    near_misses?: string[] | null;
    /** dated disclosure when the near-miss rule was extended after results were known (E6, v2.1) */
    near_miss_amendment?: { at: string; text: string; keys?: string[] } | null;
    treatments_started_at?: string | null;
    treatments_finished_at?: string | null;
  };
}

// ----------------------------------------------------------------------------- claim on trial
export type ClaimMetric = "total_return_pct" | "monthly_return_pct" | "win_rate_pct" | "profit_factor" | "sharpe";

export interface ClaimSpec {
  metric?: ClaimMetric | null;
  value?: number | null;
  note?: string | null;
  declared_tries?: number | null;
}

export interface SourceFlag {
  rule: string;
  severity: "warning" | "info";
  title: string;
  consequence: string;
  line: number | null;
  token: string;
}

export interface TransplantInfo {
  transplanted: boolean;
  mentioned: { kind: "market" | "asset" | "timeframe"; label: string; token: string; where: "source" | "claim"; line: number | null }[];
  trialled_on: string;
}

export interface HonestN {
  n_in_dsr: number;
  lineage_tries: number;
  n_lookalikes: number | null;
  dsr: number | null;
  threshold: number;
  consistent: boolean;
  breakeven_n: number | "unbounded" | null;
  extra_tries_absorbed: number | null;
  passes_now: boolean;
  reliable: boolean;
  note: string | null;
  curve: { n: number; dsr: number | null }[];
  what_if?: { declared_tries: number; n: number; dsr: number | null; e2_would_pass: boolean };
}

export type KillerStatus = "checked" | "flagged" | "partial" | "not covered";

export interface Killer {
  id: "lookahead" | "survivorship" | "overfitting" | "snooping" | "costs" | "regime";
  name: string;
  status: KillerStatus;
  detail: string;
  anchor: string | null;
}

export interface ReportDerived {
  version: number;
  error?: string;
  honest_n?: HonestN | null;
  source_flags?: SourceFlag[];
  transplant?: TransplantInfo;
  killers?: Killer[];
  fingerprint?: { sha256: string; short: string; covers: string[]; note: string };
}

export interface ClaimStepMetrics {
  total_return_pct: number | null;
  cagr_pct: number | null;
  monthly_return_pct: number | null;
  max_drawdown_pct: number | null;
  trades: number;
  win_rate_pct: number | null;
  profit_factor: number | null;
  sharpe: number | null;
  exposure_pct?: number | null;
}

export interface ClaimStep extends ClaimStepMetrics {
  id: "post_style" | "next_open" | "net" | "intrabar";
  label: string;
  detail: string;
}

export interface ClaimCheck {
  available: boolean;
  reason?: string;
  detail?: string;
  fill_timing_note?: string;
  window?: { start: string; end: string; bars: number; years: number; asset: string; timeframe: string };
  steps?: ClaimStep[];
  benchmarks?: {
    buy_hold: ClaimStepMetrics & { label: string };
    random_timing: {
      n: number;
      trade_count_matched: number;
      avg_hold_matched: number | null;
      median_total_return_pct?: number | null;
      p95_total_return_pct?: number | null;
      median_sharpe?: number | null;
      strategy_beats_share?: number | null;
      note?: string;
    };
  };
  exit_semantics?: {
    applicable: boolean;
    reason: string | null;
    intrabar_exits?: number;
    trades_close?: number;
    trades_intrabar?: number;
    total_return_close_pct?: number | null;
    total_return_intrabar_pct?: number | null;
    sharpe_close?: number | null;
    sharpe_intrabar?: number | null;
    first_difference?: { entry_time: string; close_exit_time: string; intrabar_exit_time: string; intrabar_exit_price: number | null } | null;
    rules?: string;
  };
  consistency?: { stored_total_return: number | null; recomputed_total_return: number | null; ok: boolean };
  claim?: {
    metric: ClaimMetric;
    label: string;
    unit: string;
    claimed: number;
    measured: Partial<Record<ClaimStep["id"], number | null>>;
    gap_vs_net: number | null;
    note: string | null;
  } | null;
  transplant?: TransplantInfo;
  honest_n?: HonestN | null;
  disclaimer?: string;
}

/** GET /api/showcase: one real stored run per verdict (protocol v2+, replayable), never synthetic. */
export interface ShowcaseGate {
  id: string;
  name: string;
  value: number | null;
  threshold: number | null;
  unit?: string;
  pass: boolean;
  alt_threshold?: number | null;
}

/** Stored numbers a home-page exhibit prints, read from the run's report (backend/showcase.py). */
export interface ShowcaseFigures {
  rank?: number | null;
  of?: number | null;
  random_pct?: number | null;
  holdout_pct?: number | null;
  is_sharpe?: number | null;
  gates?: ShowcaseGate[];
  net_total_return_pct?: number | null;
  safety?: { rule: string | null; line: number | null; reason: string | null; code: string | null };
}

/** The real control-arm distributions of a stored run (rounded), for the placebo-group figure. */
export interface ShowcaseExhibit {
  sharpes: number[];
  nulls: number[];
  candidate: number | null;
}

export interface ShowcaseRun {
  trial_id: string;
  verdict: VerdictCode;
  label: string | null;
  name: string;
  asset: string;
  timeframe: string;
  created_at: string;
  diagnosis: string | null;
  headline: string | null;
  claim: { metric: ClaimMetric; value: number | null } | null;
  figures?: ShowcaseFigures;
  exhibit?: ShowcaseExhibit | null;
}

/** A stored trial filed with a post's claim. */
export interface ShowcaseClaim {
  trial_id: string;
  name: string;
  asset: string;
  timeframe: string;
  created_at: string;
  verdict: VerdictCode;
  label: string | null;
  diagnosis: string | null;
  claim: { metric: ClaimMetric; value: number | null; note?: string | null; declared_tries?: number | null };
  /** the same metric with real fills and costs, only where the report stores it (total return) */
  net_total_return_pct: number | null;
}

export interface LedgerTotals {
  trials: number;
  approved: number;
  failed_safety: number;
  no_better_than_placebo: number;
  untrialable: number;
}

export interface HomeShowcase {
  runs: ShowcaseRun[];
  claims: ShowcaseClaim[];
  totals: LedgerTotals | null;
}
