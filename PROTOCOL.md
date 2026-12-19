# PLACEBO — pre-registered protocol (v2.1)

These thresholds, formulas and rules are fixed before any public trial runs and are printed on
every report. The report always shows: all numbers, the thresholds, N, the seed, the data range,
and the IS/holdout split.

**Protocol v2 was registered on 2026-12-16 11:20 UTC, before any v2 corpus trial was run.** Its
thresholds were chosen on principle (below) and were not tuned to corpus outcomes. v1 results are
archived in `eval/archive_protocol_v1/` and published next to the v2 results.

## v2.1 — minimum look-alike check (registered 2026-12-17 06:53 UTC)

- **New gate E6 "Enough look-alikes":** at least **30** distinct AI look-alikes must survive
  de-duplication. APPROVED now needs E1–E6. Rationale: E2's deflated Sharpe takes its N and Sharpe
  variance from the look-alikes, and E5's family skill is a share of them; with a handful of variants
  both are noise. 30 is the same small-sample floor E4 uses for trades.
- Failing E6 gives the diagnosis **"Too few look-alikes to judge"**, placed after E4 and before E2 in
  the priority list. It is a statement that the test cannot judge, not evidence of no edge.
- **Disclosure:** this check and its minimum were chosen *after* the strategy library's results were
  known: its 4 approvals had 38, 18, 5 and 5 distinct look-alikes. Every stored v2 result (library,
  corpus, other trials) was re-judged from its stored numbers (`eval/rejudge_v21.py`, no statistics
  recomputed). Each report keeps its v2 verdict as `verdict_v2`, and both verdicts are published.
  Reports whose verdict or diagnosis changed use the deterministic summary instead of Claude's text.

## Why v2 (changelog)

An audit of the 24 v1 corpus verdicts (all 🟡) found four structural problems:

1. **Random-placebo bug.** The v1 null set the signal only on the entry bar. Signals are *states*,
   so every random trade lasted one bar and paid full costs: 20 of 24 strategies "beat 100% of
   random entries", including one with Sharpe −2.12. v2 holds the position from entry to exit,
   so the null matches the candidate's exposure and turnover.
2. **The look-alike gate penalised robustness.** v1 required beating 95% of the AI siblings. A
   strategy whose whole family works sits mid-pack and failed. v2 treats the siblings as an
   *active comparator* and the random-timing strategies as the *inert placebo* (the clinical-trial
   design), and asks both questions separately.
3. **The holdout was a falling market** in 8 of 9 markets, so "holdout Sharpe > 0" mostly measured
   market direction for long-only strategies. v2 compares the holdout against random timing with the
   same exposure in the same window.
4. **Data.** v1 kept only the largest gap-free span, discarding 53% of the 1h history over 59
   missing maintenance bars. v2 keeps small gaps as-is (still no forward-fill).

## Verdicts (pre-registered)

| Verdict | Rule |
|---|---|
| ⚪ **UNTRIALABLE** | Unsupported construct, sandbox failure (original could not be executed), **or** fidelity gate failed |
| 🔴 **FAILED SAFETY** | Time-travel test differs at any checkpoint, **or** fill-timing violation |
| 🟢 **APPROVED** | All six gates E1–E6 pass (below; E6 since v2.1) |
| 🟡 **NO BETTER THAN PLACEBO** | Everything else |

Precedence: UNTRIALABLE → FAILED SAFETY → APPROVED → NO BETTER THAN PLACEBO.

### The five gates (v2)

| Gate | Question | Rule |
|---|---|---|
| **E1** Timing skill | Does it beat random entries with the same exposure and turnover? | IS percentile vs the 256 random-timing nulls (net of costs) **≥ 0.95** |
| **E2** Survives selection | Is the Sharpe significant after all the variants tried? | DSR **≥ 0.95** with N = distinct siblings + earlier variants in the lineage |
| **E3** Holds out of sample | On the unseen holdout, does it still beat random timing? | holdout percentile vs 256 holdout random-timing nulls **≥ 0.50**, with **≥ 3** holdout trades |
| **E4** Enough evidence | Enough trades to tell skill from luck? | **≥ 30** in-sample trades |
| **E5** Robust, not a lucky pick | Do the look-alikes share the edge, or does yours clearly beat them? | family skill **≥ 0.50** **or** look-alike (placebo) percentile **≥ 0.95** |
| **E6** Enough look-alikes (v2.1) | Are there enough distinct variants to trust E2 and E5? | **≥ 30** distinct AI look-alikes after de-duplication |

Rationale: E1 and E2 are the v1 random-placebo and DSR tests (bug fixed). E3 is a minimal persistence
check (better than the median random-timing strategy on unseen data) that does not depend on market
direction. E4 is the usual small-sample floor. E5 keeps v1's look-alike test as one of two ways to pass:
the idea is robust when most look-alikes also show timing skill, and specific when yours beats 95% of them.

### Diagnosis (one per trial, fixed priority)

Every trial also gets exactly one diagnosis, chosen in this order. All failed gates are still listed.

1. FAILED SAFETY → *Caught reading the future*; UNTRIALABLE → *Could not be tried fairly*
2. E1 fails: gross (zero-cost) timing percentile ≥ 0.95 → **Costs ate the edge**; otherwise net IS
   Sharpe > 0 → **Just riding the market**; otherwise → **No signal**
3. E1 passes but net IS Sharpe ≤ 0: gross IS Sharpe > 0 → **Costs ate the edge**; otherwise → **Loses money anyway**
4. E4 fails → **Too few trades to tell**
5. E6 fails → **Too few look-alikes to judge** (v2.1)
6. E2 fails → **Luck after selection**
7. E3 fails → **Died out of sample** (or **Too few trades to tell** if < 3 holdout trades)
8. E5 fails → **Fragile peak**
9. All pass → **Robust edge** (family skill ≥ 0.50) or **Specific edge**

## Trial protocol

```
0 Intake → 1 Safety (time-travel + fill timing; overlaps 2) → 2 Translate (Claude)
→ 3 Fidelity gate → 4 Placebo group: 128 AI look-alikes (Ultra-fast) → 5 Random-timing arm (256 IS +
256 holdout) → 6 Statistics → 7 Diagnosis (edge profile + findings) → 8 Verdict + case summary (Claude)
```

## Two-arm design

- **Inert arm (placebo):** random-timing strategies with the candidate's trade count and average holding
  period (so the same exposure and turnover), the same fees, slippage and position size. Only the timing
  is random.
- **Active arm (comparators):** AI-written look-alikes of the same idea (≥ 2 free choices changed).
- **Family skill:** each look-alike is scored against random timing matched to *its own* trade count and
  holding period. Look-alikes are bucketed into ≤ 16 groups by quantiles of log(trade count) and
  log(holding period); each bucket gets 64 matched nulls at its median shape. Family skill = share of
  all look-alikes whose IS Sharpe exceeds their bucket's 95th null percentile.

## Edge profile and findings (descriptive, never decide the verdict)

- **Costs:** gross (zero-cost) vs net IS Sharpe; gross timing percentile; break-even cost per side =
  the fee+slippage per side at which IS net Sharpe reaches 0 (bisection on [0, 100] bps); trades per year.
- **Market:** IS exposure; OLS of daily strategy returns on daily buy-and-hold returns (beta, annualised
  alpha, alpha t-stat) for IS and holdout; holdout return vs buy-and-hold.
- **Years:** each calendar year vs buy-and-hold and an exposure-matched buy-and-hold; best year's share of
  gains (log returns).
- **Regimes:** daily close vs its 200-day SMA (uptrend/downtrend) and 30-day realised-volatility terciles
  (calm/normal/wild); labels known at the previous day's close.
- **Trades:** win rate, payoff, expectancy, the 3 best trades' share of net profit, longest losing streak.
- **Drawdowns:** maximum drawdown, longest time under water, worst month.
- **Replication:** the same rules, unchanged, on the other two assets at the same timeframe: IS Sharpe
  and timing percentile vs 128 matched nulls.
- **Findings** are deterministic rules over these numbers, ranked critical → warning → info → positive.
  Claude writes a ≤ 110-word case summary from the verdict, diagnosis, gates and findings; every number in
  its text must trace back to those inputs (rounding and % allowed), otherwise the deterministic summary
  is used and the report says so (`explanation_check`).

## Honest iteration ledger (lineage)

- A trial started from another trial (`parent_trial_id`, e.g. a Strategy Doctor treatment) joins that
  trial's lineage. The lineage counts **tries** (every candidate trialled + every treatment the Doctor
  evaluated) and **holdout looks**.
- DSR uses `N = distinct siblings + tries before this trial`. Earlier holdout looks are reported as a
  warning: every look makes the holdout less unseen.
- Strategies may also be submitted directly in the strategy language (`format: dsl`): no translation,
  fidelity "not applicable", safety "causal by construction". The look-alike manifest is inherited from the
  parent trial when its paths still fit, otherwise derived from the strategy's numeric settings
  (≈0.5×–2× each window/exit, ±50% each threshold).

## Strategy Doctor (pre-registered selection protocol)

- Ultra-fast writes 48 treatments of the candidate, each targeting a diagnosed weakness (rx code).
  Each must be valid strategy language, same asset/timeframe/direction, and distinct (canonical hash).
- The in-sample period is split into **train** (first 75%) and **validation** (last 25%); the holdout
  stays **sealed**.
- Score every treatment on train (net Sharpe; timing percentile vs 64 matched nulls; ≥ 20 train trades).
  The 5 best train Sharpes go to validation. Winner = best validation Sharpe among those with validation
  timing percentile ≥ 0.50. Only the winner's holdout is opened, once.
- The lineage gains 48 tries and 1 holdout look. Promoting the winner to a full trial runs the normal v2
  protocol, with DSR N including those tries.
- The Doctor's own verdict: **improved** (better on validation, holdout timing ≥ 0.50 and DSR ≥ 0.95),
  **promising** (the first two only), **not better**, or **no survivor** (holdout stays sealed).
- The treatment's description is computed by diffing its JSON against the original; model prose is not used.

## Strategy library (pre-registered classic strategies)

- `trials/library/registry.json` was written on **2026-12-17 05:52 UTC, before any library trial ran**.
  It fixes 5 published strategies with textbook parameters, their look-alike manifests and the markets
  BTC/ETH/SOL, which makes 15 trials. Costs, seed, direction and sizing are the defaults above.
- Every candidate × market is trialled once under protocol v2 (`eval/run_library.py`) and every
  result is published at `/library`, failures included. **Passed** means 🟢 APPROVED; nothing is
  added, removed or re-parameterised after results are seen. Every trial also starts a paper forward
  trial.
- **Near-misses** (exactly one failed gate; up to 5, fewest failed gates then highest DSR) get the
  Strategy Doctor. A winner rated *improved* or *promising* is promoted to a full trial in the same
  lineage, so its DSR counts every earlier try. Approvals from this route are listed separately as
  "passed after the strategy doctor".
- **Run record.** The first run (2026-12-17 05:54–05:59 UTC) found no near-miss under v2: the closest
  trial (Bollinger on SOL) failed two gates, so the Doctor did not run on any library trial.
- **Amendment (2026-12-17, decided after the results were known).** Protocol v2.1 added gate E6. Three
  trials then failed only E6: 28-day momentum on SOL, and EMA 20/100 on BTC and ETH. The near-miss rule
  was written for five gates. It is now applied over all six gates, and those three trials were sent to
  the Doctor. Near-misses are read from the verdicts under the current protocol, not from the stored v2
  verdicts. The exact time and the keys are recorded in `trials/library/results.json`
  (`near_miss_amendment`) and shown on `/library`.
- **Look-alike rules for a promoted treatment.** These are set in `backend/dsl/manifest.py:child_manifest`:
  - a registered look-alike range is kept for every setting whose value still lies inside that range;
  - automatic ranges are added only for settings the treatment added, or moved outside the registered
    range, up to 6 settings in total.

  So a treated child is not judged against a wider set of look-alikes than its parent was registered with.
- With 15 tests, a false approval by chance is possible even though all five gates must pass; the
  forward trials are the out-of-sample check. Passing is not a recommendation.

## Paper forward trials ("Phase IV")

- A finished trial can be enrolled. The run starts right after the last bar the trial saw and receives
  every new *closed* bar from Binance's public market-data endpoint (`data-api.binance.vision`, no keys),
  joined to the cached history under the same gap policy. Updates run every 60 s.
- Each update recomputes the strategy on history + live bars (every feature is causal) and backtests it
  with the trial's fees and slippage. Forward return = equity after the last forward bar ÷ equity at the
  last pre-forward bar.
- **What the backtest promised:** 1,000 stationary-bootstrap paths of the strategy's own pre-forward daily
  returns over the same number of days. Status: *DRIFT ALERT* below the 5th percentile, *AHEAD OF BACKTEST*
  above the 95th, otherwise *WITHIN EXPECTATIONS*; *TOO EARLY* under 3 days.
- No orders are placed anywhere. The paper position shown is what the rules say after the latest closed
  bar. Not a recommendation.

## "If I invest $X" (outcome ranges and sizing)

- Stationary block bootstrap (Politis & Romano; mean block 10 days; 2,000 seeded paths) of the strategy's
  daily net returns over the chosen horizon, in three scenarios: *edge holds* (as backtested — optimistic),
  *edge is luck* (same returns with the mean removed: same risk, no edge) and *buy & hold* of the asset.
- Reported per scenario: median, 1-in-20 worst and best final value, chance of a loss, 1-in-20 maximum
  drawdown. Sizing = the largest fraction of capital (binary search, 0–1) whose 1-in-20 drawdown under
  *edge holds* stays within the user's limit. Computed from backtested returns. Not a recommendation.

## Claim on trial (descriptive, added 2026-12-19; never decides the verdict)

Added after the strategy library and the corpus were run, to put claims from trading posts next to a
trial's evidence. **No gate, threshold, diagnosis or verdict changed.** Nothing below is read by
`decide_v2`, the findings, the Strategy Doctor or the case summary, and every stored verdict stands.

- **Read-time evidence** (`GET /api/trials/{id}` → `derived`, from the stored report and source only):
  - *Honest N.* `DSR(N)` re-evaluates the stored deflated Sharpe (same T, skew, kurtosis, candidate
    Sharpe and look-alike Sharpe variance) for other N. It reproduces the stored DSR at the stored N.
    **Break-even tries** = the largest N with `DSR(N) ≥ 0.95` (DSR falls as N grows; bisection on log N).
    It is marked *not judged* when E6 fails: with fewer than 30 look-alikes the variance is too thin to
    say. A declared number of hidden tries is a **what-if** (`N + declared`) and never enters E2.
  - *Source flags (Pine).* Static, advisory, consistent with "static warnings never decide" below:
    - look-ahead: `request.security` with `lookahead_on` and no `[1]` offset (with the offset it is info);
    - `process_orders_on_close=true`, i.e. same-close fills;
    - `calc_on_every_tick` and `calc_on_order_fills`;
    - `varip` and live-bar branches;
    - `strategy()` without `commission_value` or `slippage` (TradingView's default for both is 0);
    - pyramiding, leverage above 100% of equity;
    - `strategy.exit` stops/targets (TradingView checks these intrabar) and limit/stop entries;
    - late-confirming pivots.
  - *Transplant.* Markets (NIFTY, S&P/ES, NASDAQ, gold, forex, stocks, ...), other crypto and other
    timeframes mentioned in the source (English/Pine; Python for markets only) or in the claim, compared
    with the market the trial ran on. The trial is unchanged; the report labels it.
  - *Six backtest killers.* Look-ahead, survivorship (always "not covered": BTC/ETH/SOL are survivors),
    overfitting, data snooping, costs and regime change, each stated from the report's own numbers.
  - *Evidence fingerprint.* SHA-256 of the source hash, inputs (excluding the claim), seed, protocol,
    data window, split, translated strategy, manifest, look-alike Sharpes, null settings, key
    statistics and the verdict. It is not a reproducibility promise: the AI look-alikes are sampled.
- **Claim check** (`POST /api/trials/{id}/claim`, never written to the report). It re-runs the stored
  strategy on the trial's exact bars; the costed step must equal the stored total return (1e-9),
  otherwise it answers `data_changed`. Steps, over the whole trial window:
  1. **post-style**: the signal bar's close as the fill, zero costs (`backtest_same_close`; not tradable);
  2. next-open fills, zero costs;
  3. the trial's fees and slippage (= the stored candidate);
  4. **live intrabar stops** (long-only; price leaves alone or under a top-level `any`):
     - every level comes from the entry fill and bars before the current one;
     - a stop triggers on the bar's low and a target on its high;
     - a fill is at the level, or at the open if the bar gaps through it;
     - a bar touching both counts as the stop;
     - all close-based rules still apply.

  Benchmarks over the same window: buy and hold (no costs), and 256 random-timing paths matched to the
  whole window's trade count and mean holding period, with the same costs, seed stream `[seed, 7, 1]`.
  These whole-window numbers are descriptive; E1 and E3 keep their in-sample and holdout definitions.
  The post's claimed number is shown next to the same metric at each step.

## Definitions and thresholds

### Sharpe ratios
- Daily returns come from the UTC-day equity curve (last equity of each UTC day, `pct_change`).
- Annualised Sharpe = `mean(r) / std(r, ddof=1) * sqrt(365)` (crypto trades every day; rf = 0).
- **Non-annualised** Sharpe (`mean/std`, same frequency as the return series) is used inside the
  DSR and PBO formulas, where T is the number of daily return observations.

### In-sample / holdout split
- Split at `floor(0.80 × n_bars)` of the loaded series.
- IS daily returns = days before the split bar; holdout = days on or after.
- All strategies trade continuously over the full series; returns are sliced at the split.

### Placebo percentile
- `pct = (1 + #{placebo SR < SR*}) / (N + 1)`, where SR* is the candidate's annualised IS Sharpe
  and N is the number of distinct placebo siblings. Ties count below the candidate.
- Rank printed on the report: `1 + #{placebo SR > SR*}` of `N + 1`.

### Deflated Sharpe probability (DSR)
Bailey & López de Prado (2014), computed on non-annualised Sharpes with `T` = number of IS daily
returns, `N = max(N, 2)`:
- `V[SR]` = variance (ddof=1) of the non-annualised placebo Sharpes.
- `SR₀ = sqrt(V[SR]) · ((1 − γ)·Φ⁻¹(1 − 1/N) + γ·Φ⁻¹(1 − 1/(N·e)))`, γ = 0.5772156649.
- `DSR = Φ( (SR* − SR₀)·sqrt(T−1) / sqrt(1 − skew·SR* + ((kurt−1)/4)·SR*²) )`,
  with skew and raw kurtosis of the candidate's IS daily returns (normal kurtosis = 3).
- The denominator is clamped to `1e-12`. N is declared honestly: the number of distinct siblings tested.

### PBO (CSCV)
Bailey, Borwein, López de Prado & Zhu:
- Matrix `T × (N+1)` = candidate + distinct siblings (random nulls excluded), trimmed from the
  oldest end to a multiple of S = 10 equal contiguous blocks.
- All C(10, 5) = 252 train/test combinations. For each: best strategy = argmax train Sharpe;
  ω = average rank of its test Sharpe / (M + 1); λ = ln(ω / (1 − ω)).
- `PBO = share of combinations with λ ≤ 0`.

### Random-timing placebo (deterministic null)
- 256 random-entry strategies on the IS bars, seed = trial seed (default 42), matched to the candidate's
  **IS** trade count and IS average holding period; 256 more on the holdout bars matched to the holdout
  trades.
- Generation: draw `trade_count` entry bars uniformly without replacement; each trade's holding period
  ~ geometric with mean = avg hold (min 1); walk entries in sorted order and push any overlapping entry
  to `prev_exit + 1`; the position is **held from the entry bar to the exit bar** (v2 fix); cap at the
  end of the slice. Same fill model, fees, slippage and position fraction as the candidate.
- Evaluation is exact and vectorised (prefix sums over the same per-bar factors as the engine; verified
  equal to the engine to 1e-9).
- Percentile = `#{null Sharpe < candidate Sharpe} / 256` (gross variant: zero costs on both sides).

### Safety
- **Time-travel:** K = 8 checkpoints at `t_i = floor(n·i/9)`, i = 1..8. For each t: run the
  original on `df[:t]` and on the full data with rows after t shuffled as whole bars (seed 42).
  Signals at bars `< t` must be identical. Any difference → FAILED SAFETY; the first differing
  bar and time are reported.
- **Fill-timing:** the engine fills at the next bar's open by construction. On Python source,
  static AST rules fail a strategy that multiplies a signal by a same-bar return without
  `shift(1)`. Advisory warnings: `shift(-n)`, `pct_change(-n)`, `.iloc[i+n]`, `rolling(center=True)`,
  backfill, full-series min/max/mean, identifiers containing "future".
- Static warnings never decide; the dynamic time-travel test decides.

### Fidelity gate
- **Python input:** run the original in the sandbox and the translated strategy in the engine on
  the same data. "Daily signal state" = the last bar's signal of each UTC day.
  Pass iff daily-state match **≥ 95%** **and**
  `|ret_orig − ret_trans| ≤ 0.10 × max(|ret_orig|, 0.01)`, both returns from the same next-open
  engine applied to the respective signals.
- **Pine / English input:** no executable original → report carries
  `fidelity: not verifiable (source not executable)`; the verdict still runs with this flag.

### Placebo group
- **Sibling rules:** each sibling changes **≥ 2** manifest choices, stays inside its ranges/options
  and in the same family. Invalid → one re-send → drop.
- **Generation:** 128 requests on Ultra-fast (`auto` router, `reasoning_effort: "none"`, JSON
  schema), at most 64 in flight, fixed shared prefix for prompt caching. (The spec's design point
  was 4 batches × 32; measured 64 in flight: 64 requests in 3.0 s vs 8.8 s at 32, 0 errors,
  0 rate-limits.)
- **De-duplication:** canonical JSON hash (feature ids renumbered, keys sorted, numbers
  normalised) drops exact duplicates.
- **Near-duplicate cap:** after backtesting, a sibling whose IS daily-return Pearson correlation
  with an already-kept sibling exceeds **0.95** is dropped.
- **Diversity top-up:** if fewer than 96 distinct siblings survive, up to 2 extra batches of 32
  are requested, then deterministic **manifest sampling** fills the rest and the report is
  flagged (`placebo_source = llm+manifest_fallback`).
- **Tail-latency cut:** once 90% of a batch has answered, the remaining requests get 3 s, then are
  cancelled and counted (`stragglers_cancelled`); they are treated like dropped siblings. (Measured on
  one trial: median call 3.2 s, slowest 14.6 s.) The Strategy Doctor uses the same cut.
- Look-alikes are backtested on a small worker pool while generation continues, so scoring overlaps
  the model calls; the near-duplicate check is applied in completion order.

### Strategy language semantics
- Features are causal (trailing windows only); `donchian_high/low` use the previous `window` bars
  excluding the current bar. Every `src` is a price column or an **earlier** feature id (no cycles).
- Feature ops (all trailing; NaN warm-up, never forward-filled):
  - rolling on any series: `sma, ema, wma, roc, zscore, vol, median, std, max, min, quantile`
    (`min_periods` optional, default = window; `ddof` optional for `std`/`vol`, default 0;
    `max`/`min` include the current bar; `roc` returns percent ×100; `vol` is the stdev of
    `pct_change` returns).
  - `rsi` and `atr` accept `method`: `"wilder"` (default), `"sma"` (simple rolling mean — Cutler's
    RSI / SMA true range) or `"ema"` (`ewm(span=window, adjust=False)`).
  - `bbands_upper/lower`, `donchian_high/low`, `lag`.
  - `macd`, `macd_signal`, `macd_hist` (`fast`, `slow`, `signal`; EMA `adjust=False`, `min_periods`
    default 1).
  - `cond` (boolean expr → 1.0/0.0 series) and `arith` (numeric arithmetic series).
- Arithmetic operands (allowed anywhere an operand is expected): numbers, price columns, feature
  ids, `{"add"|"sub"|"mul"|"div"|"max"|"min":[a,b]}`, `{"abs":a}`, `{"neg":a}`; division by zero
  gives NaN (comparisons with NaN are false).
- Signals are decided at bar t's close and filled at bar t+1's open. An optional top-level
  `signal_lag` (0..5, default 0) delays the signal series by that many bars — it reproduces sources
  that return `signal.shift(1)` (the engine's next-open fill applies on top of it).
- Exit leaves (checked on each bar's close while long, filled at the next bar's open):
  `stop_loss_pct` (fixed % from the entry fill), `take_profit_pct` (fixed % profit target from the
  entry fill), `trailing_stop_pct` (running peak of close since entry; exits when
  `close ≤ peak·(1 − pct/100)`), `max_hold_bars`, `min_hold_bars`, and `atr_trail`
  (`{mult, window, src: close|high, method?}` — running peak since entry; exits when
  `close < peak − mult·ATR(window)`). No intrabar assumptions.
- **English descriptions** (no executable code) are formalised into explicit rules by Claude using
  standard textbook definitions and sensible parameters; every assumption is listed in the report
  (`interpretation.assumptions`) and fidelity is marked not verifiable. Python/Pine sources are
  translated exactly and refused (`UNTRIALABLE`) if they cannot be reproduced faithfully.
- `long_only`: 0/1. `long_short`: entry → long (+1), exit → short (−1) (flip).
- Sizing: fixed fraction of equity, no leverage; fees and slippage are charged on each side.
- AI output is never executed: the language is data only, interpreted by the engine.

### Python contract
Pasted Python must define `generate_signals(df) -> pd.Series` aligned to `df.index`, values in
`{0, 1}` (or `{-1, 0, 1}` for long/short), where `df` has columns `open, high, low, close, volume`
and a UTC DatetimeIndex. Missing function, wrong length or other values → UNTRIALABLE.
User Python runs only in the sandbox (Docker: no network, read-only root, 1 CPU, 512 MB, non-root,
10 s wall for the strategy plus a 5 s container start-up allowance; fallback macOS seatbelt profile denies
network and writes outside a temp dir). A sandbox timeout makes the trial UNTRIALABLE ("original could not
be executed"); it is never read as a safety failure.

### Data
- Binance public spot klines (data.binance.vision), monthly archives 2019-01 → 2026-11, stored as
  local parquet. No API keys. Universe: BTCUSDT, ETHUSDT, SOLUSDT × 1h, 4h, 1d.
- Duplicates dropped; prices are never forward-filled. Gaps of up to 24 missing bars (1h), 6 (4h) or
  2 (1d) — exchange maintenance — are kept as-is: the bars either side simply become consecutive. A
  larger gap splits the series and the largest segment is used; dropped ranges are printed on the report.
  (BTC/ETH 1h: 20 small gaps, 59 missing bars, longest 10 bars; no splits.)
- The time-travel test runs on the most recent 20,000 bars (causality holds on any window); the full
  series is used for fidelity and every statistic.
- Default costs: 10 bps fee + 5 bps slippage per side, editable per trial.

### Seeds and model settings
- Trial seed: 42 (stored and printed). Random-null and manifest-sampling RNGs derive from it.
- Temperatures: translate 0.2, siblings 1.0, Doctor treatments 0.9, case summary 0.2.
- Claude calls: translation and the case summary only (2–3 per trial); Ultra-fast generates the
  look-alikes and the Doctor's treatments.
- Budget guard: per-trial output-token cap 250K; daily cap 2M output tokens. Past the cap new
  trials are refused.

### Disclaimer (on every page)
*PLACEBO tests strategies. It does not recommend trades. Past performance does not predict future results.*
