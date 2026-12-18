# PLACEBO
### A control group for every AI trading strategy

> **One line:** Paste any trading strategy, whether an AI wrote it or you did. PLACEBO puts it on trial in about 20 seconds: a safety check for look-ahead cheating, then a placebo group of 128 sibling strategies, then a verdict.
>
> **Verdicts:** 🟢 **APPROVED** · 🟡 **NO BETTER THAN PLACEBO** · 🔴 **FAILED SAFETY** · ⚪ **UNTRIALABLE**

| | |
|---|---|
| Event | Fireworks Ultra-fast Buildathon (HackerSquad, build week 14–20 Dec 2026) |
| Track | **Indie**, model category **Open + Closed** |
| Builder | Kaushtubh (solo) |
| Submission deadline | **21 Dec 2026, 07:59 UTC (1:29 PM IST)** |
| Early-build demo | 17 Dec 2026, 02:00 UTC (7:30 AM IST) |
| Status | Spec v1, written before the build. Numbers marked *(est.)* are estimates; numbers marked *(measured)* come from the T1–T8 harness. |

---

## Table of contents
1. [Narrative](#1-narrative)
2. [Problem](#2-problem)
3. [Insight](#3-insight)
4. [Product](#4-product)
5. [The trial protocol](#5-the-trial-protocol)
6. [System architecture](#6-system-architecture)
7. [Model layer: open + closed](#7-model-layer-open--closed)
8. [Strategy language (the safe intermediate format)](#8-strategy-language-the-safe-intermediate-format)
9. [Phase details](#9-phase-details)
10. [Statistics](#10-statistics)
11. [Verdict logic](#11-verdict-logic)
12. [Data](#12-data)
13. [Performance budget](#13-performance-budget)
14. [Failure handling](#14-failure-handling)
15. [Security and safety](#15-security-and-safety)
16. [User interface](#16-user-interface)
17. [API](#17-api)
18. [Repository layout](#18-repository-layout)
19. [Evaluation: proving user value](#19-evaluation-proving-user-value)
20. [Go / no-go tests (run before building)](#20-go--no-go-tests-run-before-building)
21. [Build plan](#21-build-plan)
22. [Demo and video script](#22-demo-and-video-script)
23. [Submission text (drafts)](#23-submission-text-drafts)
24. [Judging map](#24-judging-map)
25. [Competitors and prior work](#25-competitors-and-prior-work)
26. [Risks and mitigations](#26-risks-and-mitigations)
27. [Booster challenge plan: "Public Trials"](#27-booster-challenge-plan-public-trials)
28. [Glossary](#28-glossary)
29. [References](#29-references)

---

## 1. Narrative

**Hook:** *"AI made trading strategies free. It didn't make edges free."*

| Beat | Line |
|---|---|
| Problem | Ask any AI for a strategy and you get a beautiful backtest. Nice-looking backtests are cheap now. Retail traders can't tell a real edge from luck, and they pay for that with real money. |
| Insight | Medicine solved this a century ago: no drug gets approved unless it beats a placebo. Every strategy deserves a control group, and that's only practical if the control group can be generated in seconds. |
| Product | PLACEBO puts any strategy on trial. **Phase 1, safety:** does it cheat by peeking at the future? **Phase 2, placebo group:** 128 of its own siblings, backtested on the same data. Then a verdict. |
| Why Fireworks | A placebo group of 128 is about 90–100K tokens of strategy generation. On Ultra-fast a full trial takes about 20 s *(est.)*, so testing becomes a habit instead of an afternoon. |
| Proof | "We put N public AI-written strategies on trial. X failed safety. Y were no better than placebo. Only Z were approved." *(fill in from the public trials)* |

**Why the name works:** it explains the method (the siblings *are* the placebo group), it borrows trust from medicine, and it ends every trial with a stamp people remember.

---

## 2. Problem

1. **Generating strategies now costs nothing.** LLMs write strategies, indicators and backtests in seconds. A practitioner put it bluntly: test 10,000 parameter combinations and some will look spectacular.
2. **Selection bias is invisible.** The expected maximum Sharpe ratio grows with the number of trials. A strategy that loses money can still show a high in-sample Sharpe if enough variants were tried. When an AI writes your strategy, you don't know how many variants it implicitly explored.
3. **Statistics alone can be fooled.** A 2026 study showed a deliberately leaky "oracle" strategy with a Sharpe of 35 completely survived both Deflated Sharpe and probability-of-backtest-overfitting testing. Look-ahead needs a structural check, not just a statistical one.
4. **The proper tools are expert-only.** Combinatorially symmetric cross-validation (CSCV), Deflated Sharpe and look-ahead audits take hours of quant work. Retail traders skip them.

**Who it hurts:** retail and semi-pro traders using ChatGPT, Claude or Copilot to write strategies; AI-trading educators and communities; developers building strategy-generation agents.

---

## 3. Insight

> **You can't know how many variants the AI tried, so build the control group yourself.**

Generate the strategy's **siblings**: same family, same idea, different free choices (indicators, windows, thresholds, filters, exits). Backtest all of them on the same data. Their performance distribution is the strategy's **noise floor**. A strategy with a real edge stands clearly above its own siblings. A lucky one sits inside the crowd.

Two supporting insights:
- **Safety before statistics.** Run a deterministic **time-travel test** first, because leaky strategies fool the statistics.
- **Never execute AI-generated code for the placebo group.** Siblings are *data* in a safe strategy language. They're fast to backtest, and look-ahead is impossible by construction.

---

## 4. Product

**Input:** a strategy as Python (pandas-style) or Pine Script, or a plain-English description. Optional: asset, timeframe, fees.

**Output:** a **Trial Report** containing:
- Verdict stamp and a one-paragraph plain-English explanation
- Placebo histogram showing your strategy's rank (e.g. *61st of 128*)
- Safety result (time-travel test, fill-timing check), with the offending line if any
- Statistics: in-sample Sharpe, percentile within the placebo group, Deflated Sharpe probability, PBO, holdout Sharpe
- Fidelity check result (translated vs original)
- A shareable link, plus an entry on the public scoreboard (opt-in)

**Surfaces:**
1. **Trial page:** paste, run, watch the phases stream in live.
2. **Public Trials scoreboard:** every opted-in trial, including approvals.
3. **Report page:** a shareable permalink for each trial.

**Not in scope:** trade recommendations, live trading, portfolio construction, multi-asset strategies (v1).

---

## 5. The trial protocol

```
Intake → [0] Parse & classify
       → [1] Translate to strategy language (Claude)        ─┐
       → [2] FIDELITY GATE (translated ≈ original?)         ─┤ fail → ⚪ UNTRIALABLE
       → [3] SAFETY PHASE (time-travel + fill-timing)       ─┤ fail → 🔴 FAILED SAFETY
       → [4] PLACEBO ARM (128 siblings, Ultra-fast)          │
       → [5] BACKTEST all (candidate + placebo + random)     │
       → [6] STATISTICS (rank, DSR, PBO, holdout)            │
       → [7] VERDICT + explanation (Claude)                 ─┘ → 🟢 / 🟡
```

The protocol is **pre-registered**: thresholds are fixed before any public trial runs and printed on every report.

---

## 6. System architecture

```
┌──────────────┐   SSE    ┌──────────────────────────────────────────────┐
│  Web UI      │◀────────▶│  API (FastAPI, async)                        │
│  (React)     │          │   ├─ Trial orchestrator (state machine)      │
└──────────────┘          │   ├─ Model client (auto router + checks)     │
                          │   ├─ Sandbox runner (user Python only)       │
                          │   ├─ Strategy-language compiler + backtester │
                          │   ├─ Stats engine (rank, DSR, PBO, holdout)  │
                          │   └─ Store (SQLite: trials, reports)         │
                          └───────┬───────────────┬──────────────────────┘
                                  │               │
               ┌──────────────────▼───┐   ┌───────▼──────────────────┐
               │ Fireworks Nexus      │   │ Market data cache        │
               │  auto router         │   │  Binance public klines   │
               │  → DeepSeek V4.1     │   │  (parquet, local)        │
               │    Flash Ultra-fast  │   └──────────────────────────┘
               │  → Claude (closed)   │
               └──────────────────────┘
```

**Stack:** Python 3.11, FastAPI, asyncio + httpx (reuse the PRISM test client), pandas/numpy (vectorised backtests), SQLite; React + Recharts/D3 for the live histogram; Server-Sent Events (SSE) for streaming each phase; Docker for the sandbox.

---

## 7. Model layer: open + closed

| Role | Model | Why this model | Calls per trial |
|---|---|---|---|
| Translate the strategy, extract free choices ("choice manifest"), explain the verdict | **Claude** (closed) | Correctness-critical judgement, done rarely | 2–3 |
| Generate the placebo group (128 siblings, fixed JSON format) | **DeepSeek V4.1 Flash, Ultra-fast** (open), through the Nexus auto router | Volume plus speed; schema-valid output was 50/50 in T4 *(measured)* | 128 (4 batches × 32) |

**Settings (from the measured harness):**
- Auto router only (direct model IDs returned 403 on this plan). **Check the served model on every response.** If it isn't Ultra-fast (~3% of the time, *measured*), re-send and count it.
- `reasoning_effort: "none"` for siblings. With reasoning on, hidden reasoning used 100% of a 200/1,000-token cap *(measured)*.
- Fixed shared prompt prefix (strategy-language spec + choice manifest) to hit the cache. Cached-prefix reuse was 98% *(measured)*.
- JSON schema mode for siblings; validate every object and re-send if it fails.
- **Open question for organisers:** can the app's own Claude calls go direct to Anthropic, or must they go through Nexus? Ask on Discord. Either way, build *with* Claude Code through Nexus so the dashboards show real usage.

---

## 8. Strategy language (the safe intermediate format)

A small JSON-based strategy language that can only express **causal** (past-only) logic.

```json
{
  "version": "1",
  "asset": "BTCUSDT",
  "timeframe": "1h",
  "direction": "long_only",            // long_only | long_short
  "features": [
    {"id": "f1", "op": "sma",  "src": "close", "window": 50},
    {"id": "f2", "op": "sma",  "src": "close", "window": 200},
    {"id": "f3", "op": "rsi",  "src": "close", "window": 14}
  ],
  "entry": {"all": [ {"cmp": ">", "a": "f1", "b": "f2"},
                     {"cmp": "<", "a": "f3", "b": 70} ]},
  "exit":  {"any": [ {"cmp": "<", "a": "f1", "b": "f2"},
                     {"stop_loss_pct": 5},
                     {"max_hold_bars": 72} ]},
  "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
  "sizing": {"type": "fixed_fraction", "fraction": 1.0}
}
```

**Allowed operators (v1):** `sma, ema, wma, rsi, atr, bbands_upper/lower, donchian_high/low, roc, zscore, vol (stdev of returns), lag(n≥1), crossover/crossunder, cmp (<, >, ≤, ≥), and/or/not`.

**Guarantees by construction:**
- Every feature at bar *t* uses only data from bars ≤ *t*.
- Signals at bar *t* fill at the **next bar's open** (`next_open`), so trading on the same bar's close is impossible.
- No arbitrary code, so nothing generated by the model is ever executed.

**Choice manifest** (written by Claude alongside the translation): the free choices a researcher could have made differently.
```json
{
  "choices": [
    {"path": "features.f1.window", "type": "int",  "range": [5, 100]},
    {"path": "features.f2.window", "type": "int",  "range": [50, 300]},
    {"path": "features.f3",        "type": "swap", "options": ["rsi", "roc", "zscore"]},
    {"path": "entry.all[1].b",     "type": "float","range": [55, 80]},
    {"path": "exit.any[1].stop_loss_pct", "type": "float", "range": [2, 15]},
    {"path": "exit.any[2].max_hold_bars", "type": "int", "range": [12, 240]}
  ],
  "family": "trend-following with momentum filter"
}
```

---

## 9. Phase details

### Phase 0: intake
- Detect format (Python / Pine / English). Reject multi-asset, options, order-book or tick strategies with a clear reason (→ ⚪ UNTRIALABLE).
- Normalise asset and timeframe; load cached data.

### Phase 1: translate (Claude)
- Output: a strategy-language object plus a choice manifest plus a "translation notes" list (anything approximated).
- If the strategy uses something the language can't express → ⚪ UNTRIALABLE, naming the unsupported construct.

### Phase 2: fidelity gate
- **Python input:** run the original in the sandbox and the translated version in the engine on the same data. They must match on **≥ 95% of daily signal states** and **within 10% relative on total return** *(pre-registered thresholds)*.
- **Pine / English input:** no executable original. Mark the report "fidelity: not verifiable (source not executable)". The verdict still runs but carries this flag.
- Fail → ⚪ UNTRIALABLE (never give a verdict on a strategy you didn't faithfully reproduce).

### Phase 3: safety
1. **Time-travel test (Python originals):** choose K = 8 checkpoints. For each checkpoint *t*:
   - Run on `data[:t]`, then on full data with bars after *t* **shuffled**.
   - Signals at every bar < *t* must be identical across both runs.
   - Any difference means the strategy reads future data → 🔴 FAILED SAFETY. Report the first bar that differs and, where traceable, the source line.
2. **Fill-timing check:** detect fills at prices from the same bar that produced the signal (e.g. a signal on today's close filled at today's open or close) → 🔴 FAILED SAFETY.
3. **Static flags (advisory):** `shift(-n)`, `.iloc[i+1]`, a centred `rolling(center=True)`, `future`, or a full-series normalisation (min/max or mean over the whole history). These are reported as warnings; the dynamic tests decide.

### Phase 4: placebo group (Ultra-fast)
- **Sibling rules:** each sibling changes **≥ 2 choices** from the manifest and stays inside its ranges and family.
- **Generation:** 4 batches × 32 parallel requests. Each request returns 1 sibling as a strategy-language JSON object (~600–800 tokens *(est.)*). Fixed prefix for caching.
- **De-duplication:** hash each sibling's canonical form; drop exact duplicates. After backtesting, cap near-duplicates (daily-return correlation > 0.95 with an existing sibling).
- **Diversity check:** if fewer than 96 distinct siblings survive, generate more (up to 2 extra batches). If still short, fall back to **manifest sampling**: pick choice values directly from their ranges, deterministically and without an LLM, and flag the report.
- **Random placebo (deterministic baseline):** also run 256 random-entry strategies matched to the candidate's trade count and average holding period. This is the classic Monte Carlo null and needs no LLM.

### Phase 5: backtest
- Vectorised engine: next-open fills, fees plus slippage, long/flat (long/short optional), no leverage.
- Split: **in-sample (IS) = first 80%**, **holdout = last 20%**, fixed per asset and timeframe and printed on the report.
- Compute daily returns per strategy, giving a return matrix *R* (T × (1 + N)).

### Phase 6: statistics (see §10)

### Phase 7: verdict plus explanation (see §11)
- Claude writes a ≤ 120-word plain-English explanation from the computed numbers only. It's given the numbers; it doesn't compute them.

---

## 10. Statistics

Let the candidate's IS Sharpe be **SR\***, and the placebo group's IS Sharpes be SR₁…SR_N (N = number of distinct siblings).

1. **Placebo percentile:** `pct = rank(SR* among {SR*, SR₁..SR_N}) / (N+1)`.
2. **Deflated Sharpe probability (DSR)** (Bailey & López de Prado, 2014):
   - Expected maximum Sharpe under the null after N trials:
     `SR₀ = sqrt(V[SR]) · ((1−γ)·Φ⁻¹(1 − 1/N) + γ·Φ⁻¹(1 − 1/(N·e)))`, with γ ≈ 0.5772 (Euler–Mascheroni) and V[SR] the variance of the placebo Sharpes.
   - `DSR = Φ( (SR* − SR₀)·sqrt(T−1) / sqrt(1 − skew·SR* + ((kurt−1)/4)·SR*²) )`
   - T = number of return observations; skew and kurt are those of the candidate's returns.
   - N is **declared honestly**: the number of distinct siblings tested.
3. **Probability of backtest overfitting (PBO)**, using CSCV (Bailey, Borwein, López de Prado, Zhu):
   - Split the IS return matrix (candidate plus placebo) into S = 10 equal blocks, giving C(10, 5) = 252 train/test combinations.
   - For each combination, pick the best-Sharpe strategy on the train blocks and find its relative rank ω on the test blocks. Compute λ = ln(ω / (1−ω)).
   - `PBO = share of combinations with λ ≤ 0`.
   - This describes the **family**: how likely it is that "pick the best" fails out of sample.
4. **Holdout Sharpe:** the candidate's Sharpe on the untouched last 20%.
5. **Random-placebo percentile:** where SR\* sits among the 256 random-entry nulls.

All statistics are pure numpy/scipy and deterministic given a seed (seed printed on the report).

---

## 11. Verdict logic

Pre-registered and printed on every report.

| Verdict | Rule |
|---|---|
| ⚪ **UNTRIALABLE** | Unsupported construct, **or** fidelity gate failed |
| 🔴 **FAILED SAFETY** | Time-travel test differs at any checkpoint, **or** fill-timing violation |
| 🟢 **APPROVED** | Placebo percentile **≥ 95th** **and** DSR **≥ 0.95** **and** holdout Sharpe **> 0** **and** random-placebo percentile ≥ 95th |
| 🟡 **NO BETTER THAN PLACEBO** | Everything else |

**Report always shows:** all numbers, the thresholds, N, the seed, the data range, and the IS/holdout split. **Disclaimer on every page:** *"PLACEBO tests strategies. It does not recommend trades. Past performance does not predict future results."*

---

## 12. Data

- **Source:** Binance public spot klines (data.binance.vision), downloaded once and stored as local parquet. No API keys.
- **v1 universe:** BTCUSDT, ETHUSDT, SOLUSDT at timeframes 1h, 4h, 1d, roughly 2019–2026 (exact range printed per report).
- **Costs:** default fee 10 bps per side plus 5 bps slippage, editable per trial.
- **Splits:** IS = first 80%, holdout = last 20%, fixed.
- **Data integrity:** check gaps and duplicates at load time; forward-fill is never used for prices.

---

## 13. Performance budget

| Step | Budget | Basis |
|---|---|---|
| Intake plus data load | < 0.5 s | local parquet |
| Translation (Claude) | 5–10 s *(est.)* | single call; can overlap with the safety phase |
| Fidelity plus safety (sandbox, K = 8) | 2–4 s *(est.)* | vectorised pandas |
| Placebo generation, 128 siblings | **~16–20 s** *(est. from measurements)* | ~90–100K output tokens at **~5,500 tok/s sustained** *(measured, T8)*, plus ~2 s time-to-first-token per batch *(measured)* |
| Backtest 1 + 128 + 256 strategies | 1–3 s *(est.)* | vectorised numpy |
| Statistics (CSCV, 252 combinations) | < 1 s *(est.)* | numpy |
| Verdict explanation (Claude) | 3–6 s *(est.)* | streams while the UI renders numbers |
| **Total trial** | **~25–35 s** *(est.)* | sibling generation streams into the histogram live |

**Measured envelope (T1–T8):**
- ~1.8–2.6 s time-to-first-token, rising under load.
- ~1,529 tok/s per stream at 1,000-token outputs.
- **~5,500 tok/s sustained combined**, best burst ~8,400.
- Going from 16 → 32 streams raised throughput **only 1.35×**.
- 0 errors and 0 rate-limit (429) responses across 1,532 calls.

**Speed claim we make:** *"A full placebo group in about 20 seconds."* We don't claim sub-second anything.

---

## 14. Failure handling

| Failure | Handling |
|---|---|
| Non-Ultra routing from auto router | Detect via served model; re-send; count and show in the run log |
| Sibling JSON invalid or outside manifest ranges | Validate; re-send once; drop if still invalid |
| Too few distinct siblings | Extra batches → manifest sampling fallback → flag on report |
| Claude translation fails or times out | Retry once; else ⚪ UNTRIALABLE with reason |
| Sandbox timeout (> 10 s) or crash | ⚪ UNTRIALABLE ("original could not be executed") |
| Data gap in requested range | Narrow range automatically; print the range used |
| Budget guard | Per-trial token cap; global daily cap; refuse new trials past the cap |

Every trial stores a **run log**: calls, served models, retries, tokens, cache hits, timings.

---

## 15. Security and safety

- **User Python runs only in a sandbox:** Docker, no network, read-only data mount, 1 CPU, 512 MB, 10 s wall time, non-root, seccomp default.
- **AI output is never executed:** siblings and translations are strategy-language JSON, interpreted by our engine.
- **No secrets in the browser:** model keys live server-side only.
- **Not financial advice:** disclaimer everywhere, no recommendations, no live trading or broker connections.
- **Public trials are opt-in:** strip personal info, show only the strategy and verdict.

---

## 16. User interface

1. **Trial page:**
   - Left side: a code paste box and settings (asset, timeframe, fees).
   - Right side: a **phase timeline** (Translate → Fidelity → Safety → Placebo → Stats → Verdict) that lights up as each phase completes.
2. **Live placebo histogram:** bars fill in as siblings finish backtesting; a vertical marker shows the candidate's Sharpe, with a running rank label ("currently 58th of 97…").
3. **Verdict stamp:** large, animated stamp with a one-paragraph explanation. Underneath: a numbers table, thresholds, and the safety detail (offending line highlighted).
4. **Report permalink:** read-only version for sharing (X/LinkedIn preview image showing the stamp and histogram).
5. **Public Trials scoreboard:** table of trials (source, verdict, rank, date) with totals: *Trials run · Approved · Failed safety · No better than placebo*.

---

## 17. API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/trials` | Create a trial `{source, format, asset, timeframe, fee_bps, slippage_bps, public}` → `{trial_id}` |
| GET | `/api/trials/{id}/events` | SSE stream: `phase_started`, `phase_done`, `sibling_scored`, `verdict` |
| GET | `/api/trials/{id}` | Full report JSON |
| GET | `/api/scoreboard` | Public trials summary |
| GET | `/api/health` | Health plus model-routing stats |

---

## 18. Repository layout

```
placebo/
├── README.md                 # setup, dependencies, model settings, protocol, credits
├── PROTOCOL.md               # pre-registered thresholds + verdict rules
├── backend/
│   ├── app.py                # FastAPI + SSE
│   ├── orchestrator.py       # trial state machine
│   ├── models/client.py      # auto router, served-model check, retries, cache prefix
│   ├── models/prompts/       # translate.md, siblings.md, explain.md
│   ├── dsl/schema.json       # strategy-language schema
│   ├── dsl/compile.py        # strategy language → vectorised signals
│   ├── engine/backtest.py    # next-open fills, fees, slippage
│   ├── safety/timetravel.py  # checkpoint + shuffle test, fill-timing
│   ├── sandbox/runner.py     # docker runner for user Python
│   ├── stats/{rank,dsr,pbo}.py
│   ├── placebo/{generate,dedupe,random_null}.py
│   └── store.py              # SQLite
├── data/                     # parquet klines (gitignored) + fetch script
├── frontend/                 # React app: trial page, histogram, report, scoreboard
├── trials/corpus/            # public test strategies + provenance.csv
└── eval/                     # public-trials runner + results.md
```

---

## 19. Evaluation: proving user value

**A. Public corpus trial (pre-registered).**
- **Corpus:** 25–30 strategies:
  - ~15 AI-written (fresh outputs from ChatGPT, Claude and DeepSeek for prompts like "write a profitable BTC strategy", saved with prompt and date).
  - ~8 from public GitHub and blog posts (licence-compatible, with links).
  - 2 **planted cheats** (known look-ahead).
  - 2 **expected-robust controls** (e.g. a long-horizon trend rule).
- **Rule:** run every one; publish every verdict; no exclusions after running.
- **Headline metric:** distribution of verdicts. **Sanity metrics:** both planted cheats → 🔴; controls reported whatever the outcome.

**B. Real users (Public Trials).** Open the X/LinkedIn call: "Send me your AI-written strategy." Target 10–20 submissions by 20 Dec. Track trials run, verdict mix, time per trial, and 1-line user feedback.

**C. Time saved.** Compare doing the same checks by hand (setting up CSCV, DSR and a look-ahead audit, which takes an experienced quant hours) with PLACEBO's measured trial time. State it as "hours → ~30 s", only with the measured number.

**D. Robustness checks for our own method.**
- Run the same strategy 3 times with different seeds and report how stable the verdict and percentile are.
- Placebo built by the LLM vs by manifest sampling: compare the distributions and report the difference.

---

## 20. Go / no-go tests (run before building)

| # | Test | Pass condition | If it fails |
|---|---|---|---|
| G1 | **Sibling diversity:** 64 siblings for one strategy | ≥ 70% distinct after de-duplication; spread of Sharpe values is clearly non-trivial | Switch to manifest sampling as the main method; Ultra-fast only proposes structural swaps |
| G2 | **Time-travel catches a planted cheat** | Flags 2/2 cheats, 0/3 clean strategies | Fix checkpoint/shuffle logic before anything else |
| G3 | **Translation fidelity:** 3 public Python strategies | ≥ 2/3 pass the fidelity gate | Narrow the supported strategy set (single-indicator families) |
| G4 | **Trial time end to end (no UI)** | ≤ 40 s for 128 siblings | Cut to 64 siblings and state that honestly |

**Kill rule:** if G1 *and* G3 fail, stop and fall back to LabPulse (see the earlier analysis).

---

## 21. Build plan

| Date (IST) | Goal | Done when |
|---|---|---|
| **Wed 16 Dec** | G1–G4 tests; data fetch; strategy-language schema plus compiler; backtester; time-travel test. Booster post by 10:30 PM. | G1–G3 pass; one strategy backtests correctly |
| **Thu 17 Dec, 7:30 AM** | **Early build demo:** paste → translate → placebo → histogram (rough UI) | "AI wrote it, AI busts it" works once |
| Thu 17 Dec | Stats engine (rank, DSR, PBO, holdout, random placebo); verdict rules; SSE | Full trial in the terminal with a report JSON |
| Fri 18 Dec | Frontend: trial page, live histogram, verdict stamp, report page; sandbox hardening | End-to-end in the browser |
| Sat 19 Dec | Public corpus trial (§19A); Public Trials scoreboard; open user submissions | Corpus results published |
| Sun 20 Dec | Video recording, README, PROTOCOL.md, Nexus screenshots, polish | Video final |
| **Mon 21 Dec** | Submit **before 1:29 PM IST** | Submitted |

**Daily:** booster challenge (posts at 17:00 UTC; submit before 23:00 UTC). Every booster post is a "Public Trial #n".

---

## 22. Demo and video script

**Self-recorded, your own voice, no AI-generated video or voice. Order required: problem → walkthrough → working demo → favourite Nexus feature. About 2.5 min.**

| Time | Scene | Voice-over |
|---|---|---|
| 0:00–0:20 | Ask an AI for "a profitable BTC strategy"; it returns code showing Sharpe 2.6 | "AI made trading strategies free. It didn't make edges free." |
| 0:20–0:45 | Title card: PLACEBO | "Medicine never approves a drug without a placebo. Why do we trust strategies without one?" |
| 0:45–1:00 | Architecture slide (the Excalidraw diagram) | "Claude translates and judges. Ultra-fast builds a placebo group of 128 siblings in about 20 seconds." |
| 1:00–1:30 | **Trial 1:** paste the AI strategy → histogram builds live → 🟡 *61st of 128* | "No better than placebo. That edge is luck." |
| 1:30–1:50 | **Trial 2:** a Sharpe-4.1 strategy → 🔴 FAILED SAFETY, line 14 highlighted | "Statistics can't catch this. A leaky strategy can survive the textbook tests. That's why safety runs first." |
| 1:50–2:05 | **Trial 3:** a robust control → 🟢 APPROVED | "And when an edge is real, PLACEBO says so." |
| 2:05–2:20 | Public Trials scoreboard | "We've run N public trials. Only Z were approved." |
| 2:20–2:35 | Favourite Nexus feature | (your honest pick; see §23) |

**Early demo (17 Dec):** only scene "Trial 1". Rough UI is fine.

---

## 23. Submission text (drafts)

**Problem:**
AI tools generate trading strategies with impressive backtests, but retail traders can't tell a real edge from luck or look-ahead cheating, and standard statistical tests can be fooled by leaky strategies.

**What I built:**
PLACEBO puts any strategy on trial in about 30 seconds.
- Claude translates it into a safe strategy language that can only see the past.
- A fidelity gate proves the translation matches the original.
- A time-travel test catches look-ahead.
- DeepSeek V4.1 Flash on Fireworks Ultra-fast generates a placebo group of 128 sibling strategies, which are backtested on the same data.
- Deflated Sharpe, PBO and holdout tests produce a verdict: Approved, No better than placebo, or Failed safety.

**Live example:**
"ChatGPT's BTC momentum strategy (in-sample Sharpe 2.6) ranked 61st of 128 placebo siblings. Verdict: No better than placebo." *(replace with your real run)*

**My favorite feature about Fireworks Nexus is…**
Write from your own experience. A grounded option: *"…the auto router: it put my parallel workload on Ultra-fast about 97% of the time with no setup, and prompt caching reused 98% of my shared prefix, so 128-sibling placebo groups stayed fast."* Don't lead with cost savings; savings earn no judging points.

---

## 24. Judging map

| Criterion (Indie) | Weight | What PLACEBO shows |
|---|---|---|
| User value | **40%** | Clear user (retail and AI-assisted traders); hours of quant checks → ~30 s; a public corpus trial plus real-user trials with every verdict published |
| Technical execution | **30%** | 4 gates (fidelity, time-travel, placebo group, deflated statistics); AI output never executed; served-model checks and re-sends; deterministic and seeded; clear failure states |
| Presentation and demo | **25%** | "AI wrote it, AI busts it"; live histogram; three stamps; real inputs |
| Documentation | **5%** | README (setup, dependencies, model settings), PROTOCOL.md, credits |

**Remember:** token count, spend and estimated savings earn **no** judging points. Don't pitch cost.

---

## 25. Competitors and prior work

| Who | What they do | Where PLACEBO differs |
|---|---|---|
| BacktestLoop | Plain English → Python backtests; adding parallel out-of-sample tests on many ranges and tickers | Tests *your* strategy on more data; doesn't measure luck relative to a sibling placebo group or check for look-ahead |
| QuantConnect (LEAN + Mia), TrendSpider, Trade Ideas | Strategy building, backtesting, AI assistants | Built to *find* strategies, not to put them on trial |
| Research: Gençay 2026 ("What survives honest evaluation?"), MadEvolve, AlphaForgeBench, BacktestBench | Leakage-safe, search-aware evaluation inside research pipelines | No paste-and-trial product for retail; **credit them in the README** |
| Classic methods: DSR, PBO/CSCV, Monte Carlo random-entry nulls | The statistics PLACEBO uses | PLACEBO packages them with a generated placebo group plus a structural safety test, in ~30 s |

Novelty statement (honest): *"We found no product that generates a sibling placebo group for a given strategy and pairs it with a structural look-ahead test. The statistics are established; the packaging, the speed and the placebo-group generation are ours."*

---

## 26. Risks and mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| Siblings too similar (the model tends to converge; seen in PRISM T5) | High | Manifest-driven generation with ≥ 2 changed choices; de-duplicate; manifest-sampling fallback (G1) |
| Strategy language too narrow | Medium | Scope v1 to single-asset, indicator-based strategies; refuse others clearly |
| Translation drift | High | Mandatory fidelity gate; never give a verdict without it (Pine/English flagged) |
| Look-ahead slips through (e.g. normalisation over the whole series) | Medium | Shuffle-after-t test catches most dynamic leaks; static warnings; planted-cheat test G2 |
| Seen as financial advice | Medium | Testing tool only, disclaimers, no recommendations |
| Judges see trading as off-theme | Medium | Rubric scores user value, not domain; lead with "AI makes fake edges cheap" |
| Claude call routing unclear on this plan | Medium | Ask organisers; build with Claude Code through Nexus regardless |
| Time-to-first-token rises under load | Low | Never claim sub-second; stream the histogram so waiting is visible progress |
| Solo time | High | Cut order: random placebo → PBO → Pine input → scoreboard UI. Never cut: fidelity gate, time-travel test, placebo group, histogram. |

---

## 27. Booster challenge plan: "Public Trials"

Booster challenges post daily at 17:00 UTC (10:30 PM IST); submit the post link plus a screenshot before 23:00 UTC.

**Post template:**
> **Public Trial #n.** I asked [AI] for "a profitable BTC strategy". Backtest Sharpe: 2.6.
> Then I put it on trial against a placebo group of 128 of its own siblings, built in ~20 s on @FireworksAI_HQ Ultra-fast.
> Verdict: 🟡 NO BETTER THAN PLACEBO (61st of 128).
> Send me your AI-written strategy and I'll put it on trial next. #UltraFastBuildathon

Reply to any challenge-specific prompt while keeping the series running. Each post adds a real trial to the scoreboard.

---

## 28. Glossary

| Term | Meaning |
|---|---|
| **Placebo group (placebo arm)** | The set of sibling strategies (plus random-entry nulls) the candidate is compared against |
| **Sibling** | A strategy from the same family with ≥ 2 free choices changed |
| **Choice manifest** | List of free choices and their allowed ranges, extracted from the candidate |
| **Strategy language** | PLACEBO's safe JSON format for strategies; only past data can be read |
| **Time-travel test** | Truncate or shuffle data after time t; signals before t must not change |
| **DSR** | Deflated Sharpe ratio: probability the true Sharpe exceeds the maximum expected by chance after N trials |
| **PBO** | Probability of backtest overfitting: how often the in-sample best ranks below the median out of sample (CSCV) |
| **IS / holdout** | In-sample first 80% / untouched last 20% of the data |

---

## 29. References

- Bailey, D. & López de Prado, M. (2014). *The Deflated Sharpe Ratio.* Journal of Portfolio Management 40(5).
- Bailey, D., Borwein, J., López de Prado, M., Zhu, Q. (2017). *The Probability of Backtest Overfitting.* Journal of Computational Finance 20(4).
- Gençay, E. (2026). *What survives honest evaluation? Leakage-safe, search-aware assessment of LLM-driven trading strategy discovery.* arXiv:2608.27734.
- *MadEvolve: Evolutionary Optimization of Trading Systems with LLMs* (2026). arXiv:2605.23007.
- Longmore, K. (2026). *AI Will Create Millions of Quants (Most of Them Will Lose Money).* Robot Wealth / IBKR Quant.
- Fireworks AI (2 Dec 2026). *DeepSeek V4.1 Flash 1017 Ultra-fast is now generally available.*
- Fireworks Ultra-fast Buildathon kickoff slides (14 Dec 2026): judging weights, submission requirements.
- Internal: PRISM test harness results T1–T8 (`prism-tests/results/REPORT.md`): measured routing, latency, throughput and caching.
