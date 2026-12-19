# PLACEBO Robustness Playbook

> Repo add-on: this document lives in the PLACEBO repository as `ROBUSTNESS.md`. See [`README.md`](README.md) for setup, [`PROTOCOL.md`](PROTOCOL.md) for the pre-registered trial protocol (gates E1–E6), and [`docs/PLACEBO_Spec.md`](docs/PLACEBO_Spec.md) for the buildathon spec. It does not change any protocol threshold. What was built from it, and what was deliberately not, is in [§9 Integration status](#9-integration-status-19-dec-2026).

## Making a basic trading-strategy tester into a real-time, trustworthy product

**Project:** PLACEBO (`kaustubh76/placebo`) — a control group for every AI trading strategy  
**Date:** 18 December 2026 (v2: second Instagram sweep, Fireworks fit, judging map, Public Trials)  
**Deadline noted in spec:** 21 December 2026, 07:59 UTC / 13:29 IST  
**Purpose of this document:** Turn what Instagram Reels and viral trading content actually do into a robust implementation and testing plan for PLACEBO, so the product does not merely backtest a strategy — it puts the claim on trial.

> **Disclaimer:** PLACEBO tests strategies. It does not recommend trades. Past performance does not predict future results. Forward trials are paper only. No orders, no keys. An APPROVED verdict means "passed these controls on this data", never "safe to trade".

---

## 1. Executive summary

Reel culture has already normalised the workflow PLACEBO is built for:

1. See a strategy claim in a Reel, YouTube video, or post.
2. Ask ChatGPT/Claude to turn it into Pine Script or Python.
3. Run it in TradingView Strategy Tester.
4. Screenshot the profit.

What that workflow almost never does is the part that decides whether the profit is real:

- prove the generated code matches the stated rules (fidelity),
- prove no future data leaks into signals (causality / repainting),
- use realistic fills (next bar, not the same close that confirmed the signal),
- charge realistic costs, spread, slippage, funding/swap, and market impact,
- compare against buy-and-hold, exposure-matched random timing, and look-alike strategies (controls),
- penalise the number of variants tried (multiple testing / honest N),
- keep a holdout untouched until the end,
- and then watch the same rules on fresh data (paper forward trial).

That missing layer is PLACEBO's wedge. PLACEBO is not "another backtester". Reels already have TradingView, Claude, ChatGPT, and PyneCore for that. PLACEBO is **the control group**:

> The reel showed +277%. We asked what random timing with the same exposure would have made.

This playbook defines how to make that claim robust in implementation, in tests, in the real-time product, and in how a Muse (or any coding) agent can safely work on the repo.

---

## 2. Evidence: what the Reels actually do

The following reels were reviewed on 18 December 2026 via Instagram search and stored transcript/on-screen text. Two reels could not be loaded directly and are marked unverified; their summaries come from search results only.

### 2.1 Reel-by-reel findings

| Creator | Claim / workflow | What is missing or risky |
|---|---|---|
| [@realjaypelle](https://www.instagram.com/reel/DUBgrccETiy/) | ChatGPT TradingView GPT generates long-only daily SuperTrend (ATR 10, multiplier 3) Pine; Silver Futures backtest **+$469,375 / +277.28%**, 357 trades, 35.01% profitable, apparently 1970–2026. Entry/exit at the close of the flip candle. CTA: comment "CODE". | Same-close fill optimism; no costs in headline; no buy-and-hold or random-timing control; 56-year window on a rising asset; fidelity of GPT code unchecked. |
| [@yash.bedii](https://www.instagram.com/reel/Dd8S_W-zY6u/) | **+₹3.02L realised P&L last month** claim, then YouTube "Simple EMA Crossover" transcript → Claude → Pine 9/21 EMA → TradingView on Nifty 15m: **+44,535.10 / +44.54%**, 392 trades, 33.67% profitable. CTA: comment "3L". | Live P&L and a separate backtest presented together; costs absent from headline; trend-filter rule ambiguous; high turnover makes costs decisive. |
| [@side.tick](https://www.instagram.com/reel/DTLSoqMklzA/) | Codes a popular "Best Gold Trading Strategy" (XAUUSD 5m, FIB) in Pine: profit factor **0.747** Sep 2025–Jan 2026, **1.103** over 1 year, **1.014** since 2006 over 4,085 trades. Caption mocks the "best" claim. | Honest disclosure, but proves window-shopping: the same strategy is losing, decent, or breakeven depending on the chosen period. |
| [@side.tick](https://www.instagram.com/reel/DSuq_DyCKQE/) | Googles "best EMA crossover settings", tests 8/21 (about **9.72% in 1 year, 923 trades**, noting brokerage would reduce it) and 9/21 on 15m (about **96% since 2014**). | Parameter search without multiple-testing accounting; 923 trades means brokerage/spread can erase the edge. |
| [@proplensapp](https://www.instagram.com/reel/DfzBK91Bcqa/) | Backtests YouTube's top 4 — 9/21 EMA, RSI 30/70, VWAP bounce, MACD+200EMA — 2021–2026 **with costs**: 3 of 4 lost; only MACD+200EMA made money (+36R, PF about 1.13–1.15). | Good costs practice; still, the winner was best-of-4, so selection must be penalised. Transcript and on-screen profit factors disagree slightly for losers — a reporting-quality flag. |
| [@bhupesh.thukral](https://www.instagram.com/reel/Dgm0XIVPTTH/) | PyneCore Strategies: **449 strategies, 471 indicators, 85 libraries** from TradingView's 1,000 most-liked Pine scripts, compiled to Python, claimed checked trade-by-trade/bit-exact against TradingView; offline backtests, agent skills. CTA: comment "STRATEGIES". | Fidelity is the whole pitch — this validates PLACEBO's fidelity gate as a real differentiator. Scale also creates selection effects across hundreds of strategies. |
| [@italian_founder](https://www.instagram.com/reel/DejEnwmBclA/) | Time-Series Momentum from *151 Trading Strategies* across 6 markets: look-back tuned per market on old data, then one run on unseen data, tick data with commission/swap. PF: Gold 2.00, NASDAQ 2.10, Japan 225 2.41, S&P 500 1.84, Euro 0.92, Pound 0.73. | Most methodologically explicit reel in the set. Still no Deflated Sharpe/PBO or control arm. |
| [@quantifiedstrategies](https://www.instagram.com/reel/DfhmpMnk_NY/) | RSI(2)+EMA(50)+10-day rolling VWAP on ES futures, about 30 years, **next-open orders**, 359 trades, PF **3.18 before costs, 3.02 after modelled $30 round-trip**; recommends 3–6 months paper tracking. | Robust presentation; "one combination" selection history not disclosed. |
| [@prince.cotrader](https://www.instagram.com/reel/Dgj6QRTIKjo/) *(unverified)* | Gave Claude 7 years of Nasdaq data to test first-hour momentum. | Session/timezone, opening fills, news-day outliers, and constituent survivorship are the risks to test. |
| [@jantje.algo](https://www.instagram.com/reel/DgzK4fWun7w/) *(unverified)* | Stress-testing a USDJPY Tokyo range-breakout forex bot using seven AI agents. | Spread widening at session open, swap, and false-breakout whipsaw costs are the risks to test. |

### 2.2 Recurring weaknesses to design against

1. **Headline P&L first, method second.** Live P&L, backtest P&L, and strategy validity are conflated. PLACEBO must visually and statistically separate them.
2. **AI generates code, TradingView blesses it.** No fidelity check, no lookahead/repaint test. PLACEBO's fidelity gate and time-travel test are differentiators — keep them front and centre.
3. **Fill-timing optimism.** Transacting at the same close that confirms the signal. PLACEBO must enforce signal timestamp < fill timestamp, defaulting to next-bar open (or a clearly labelled, conservative fill model).
4. **Period/window shopping.** Results flip by window. PLACEBO must report multiple windows, walk-forward segments, calendar years, and regimes — not one chosen period.
5. **Parameter search without honest N.** "Best settings" are searched, then reported as if pre-registered. Every variant, Doctor treatment, and look-alike winner must increment the trial ledger and feed Deflated Sharpe / PBO.
6. **Costs mentioned inconsistently.** High-turnover basic strategies live or die on costs. PLACEBO must always show gross vs net, break-even fee, and cost sensitivity.
7. **No benchmark or control.** Long-only trend on a rising asset is never compared with buy-and-hold or random timing at the same exposure. Beta masquerading as alpha is PLACEBO's core diagnosis.
8. **Distribution funnel over reproducibility.** Comment-for-code CTAs gate the exact rules. PLACEBO should do the opposite: paste the rules, get a reproducible trial with seeds, data window, costs, and code/DSL shown.
9. **Scale as credibility.** 449 strategies, 151 strategies, 7 agents. Breadth without selection penalty is marketing, not evidence.

---


## 2A. Second sweep: AI bots, India algo, and the trust backdrop (18 Dec 2026)

A second Instagram sweep covered AI trading bots, ChatGPT/Claude-made-money claims, India/Nifty/BankNifty algo content, Pine indicator selling, backtest overfitting/lookahead education, paper vs real trading, guru/SEBI finfluencer content, and prop-firm/crypto-bot angles. Top items were verified directly; search-summary-only items are labelled.

| Creator | Claim / workflow | Engagement returned | Weakness / opportunity for PLACEBO |
|---|---|---|---|
| [@miles_deutscher](https://www.instagram.com/reel/DYpQv5PMsTI/) | "I gave Claude $20,000 to trade crypto" via Bybit MCP, trades while he sleeps; CTA comment "TRADE" | 23,664 likes, 65,241 comments | Biggest signal: **AI-with-keys + live execution** is the viral fantasy. PLACEBO's opposite stance — no orders, no keys, paper forward only — is a trust differentiator. Demo must contrast "agent that trades" vs "agent that trials". |
| [@seb.ai](https://www.instagram.com/reel/Dgbq5-DPTv_/) | Claude/Hyperliquid desk reportedly turned $250 into $5,184 in 14 hours: HMM regime model, 80% confidence, half-Kelly, 148 trades, 68.2% win rate | 1,968 likes, 6,592 comments | Sophisticated language, 14-hour window. 148 trades in 14h means costs/funding/slippage decide; regime labels can leak future info; win rate without payoff/drawdown is meaningless. |
| [@theamanbhatia](https://www.instagram.com/reel/DX2LQX9zt-U/) | Built own AI trading bot with Claude Code in under 4 hours, runs 24/7, "20% monthly Profit" | 2,174 likes, 729 comments | Build time + monthly % as proof; no rules, backtest, or drawdown. Intake angle: "Built in 4 hours? Trial it in 30 seconds." |
| [@withaarit](https://www.instagram.com/reel/DZofDUaxCA0/) | Gave 4 AIs $10k paper money each to compete | 2,492 likes, 249 comments | Model-vs-model paper competition is already a Reel format. PLACEBO upgrade: 128 siblings + 512 random controls falsifying one claim. |
| [@algo.sid](https://www.instagram.com/reel/DTqDfYGk9Ck/) | Backtested "Power of Stocks" traffic-light strategy, BankNifty 1m/5m range break: ₹39,000+ in 1 year from ₹1 lakh | 1,492 likes, 319 comments | India named-strategy backtest — a Public Trial candidate. 1-minute BankNifty means spread/slippage/expiry dominate; pattern entry is vague-rule territory. |
| [@mindfluential_trading](https://www.instagram.com/reel/De_0dWUzxrN/) | "Same Nifty trade. Why ₹38K less live?" — overall SL/target and lock-and-trail checked only at candle close in backtest, intrabar live | 48 likes, 44 comments | **Most technically valuable find.** Intrabar vs close-only exit checking is a fill-model bug class PLACEBO must name and test. Low likes, high practitioner pain. |
| [@quantfinance.ai](https://www.instagram.com/reel/Dg-WID4NezX/) | "Backtest Killers: 6 ways your backtest is lying" — look-ahead, survivorship, overfitting, data snooping, ignoring costs, regime change (15 Dec 2026, during build week) | 292 likes, 5 comments | Debunk/education format is current. PLACEBO maps 1:1 onto the six killers; use this framing in demo/docs. |
| [@quantinstian](https://www.instagram.com/reel/DfKcItnuy4i/) | QuantInsti: 100 strategies overnight, 5 look great by pure noise; 1 lookahead, 2 only worked if trading free, 1 copy, 1 held on 3 unseen years | 15 likes, 3 comments | Institutional validation: **about 5/100 noise strategies look great** — the one-sentence justification for 128 siblings + DSR. Cite in docs. |
| [@the.consistent.kid](https://www.instagram.com/reel/DR7J53nAQxc/) | Caption "Selling HOPE!"; SEBI/finfluencer enforcement backdrop (summary claim not verified in caption) | 5,277 likes, 154 comments | Regulatory trust backdrop in India. Disclaimer and no-advice framing are market requirements, not boilerplate. |

**Pattern:** engagement concentrates on *AI agent + real money + short window + comment CTA*, while methodological content gets tiny likes but practitioner comments. PLACEBO's opportunity is to borrow the first format's hook and deliver the second format's substance in 30 seconds.

## 2B. Content formats PLACEBO may ethically reuse

- **Hook in first 2 seconds with the claim, not the method:** "$250 → $5,184 in 14 hours. We put it on trial." Claim first, verdict second; never endorse the claim.
- **Screen recording of a live run:** paste rules, histogram of 128 siblings building, verdict stamp. Uncut trial = credibility.
- **P&L screenshot → evidence screenshot:** verdict card with percentile vs random, gross vs net, break-even fee, evidence hash.
- **Comment-for-code CTA → comment-for-trial CTA:** "Comment TRIAL and we'll run your rules." Output is a test, not a tip. Pin disclaimer; moderate advice-seeking replies.
- **Debunk format without a villain:** debunk methods ("6 ways your backtest is lying"), never people. Test rules, never accuse creators.
- **Series / Day-N:** "Day 11 of the paper forward trial", "Public Trial #7" — return visits for the booster scoreboard.
- **Before–after:** reel headline before; same rules with next-bar fills, costs, controls after. The delta is the content.
- **Duel:** candidate vs 128 siblings vs 512 random — same drama as model-vs-model, paper only.
- **Iceberg visual:** headline return above water; fidelity, causality, costs, DSR, holdout below.
- **Never reuse:** rented-lifestyle shots, live-money risk, "comment for my profitable settings", win-rate without payoff, P&L without period/costs/drawdown, creator mockery, "APPROVED = trade this".

## 3A. Fireworks Ultra-fast fit

Falsification is a **volume workload**: 128 sibling strategies plus 48 Strategy Doctor treatments, each needing generation, DSL validation, and scoring. On a slow model that is an overnight batch job — exactly how reel creators do not test: they test one variant, screenshot it, post it. Ultra-fast generation (about 20s estimated for the sibling arm in the spec) turns falsification into a **habit at the moment of temptation**: paste claim, watch the sibling histogram build live, get a verdict before you would have opened TradingView. Speed changes user behaviour from "test once, believe" to "trial every claim".

**Prove it in the 2.5-minute demo:**
1. Live sibling histogram building, candidate marker inside (luck) or outside (robust) the distribution. Judges see volume, not a claim about volume.
2. SpeedRace framed honestly: same sibling-generation prompt, Claude vs DeepSeek V4.1 Flash Ultra-fast via Nexus, wall-clock on screen. Generation speed for this workload only.
3. Served-model checks on screen: requested vs served model per call (auto router about 97% on Ultra-fast, measured).
4. Cache reuse as latency consistency (shared prefix, about 98% measured) — never as savings. Token count/spend/savings earn no points; do not mention cost.
5. Manifest-sampling fallback labelled on screen if generation stalls. Visible graceful degradation beats a frozen demo.
6. Favourite Nexus feature, own voice: Claude does careful translation/judging where quality matters; DeepSeek Flash Ultra-fast does volume where speed matters. Open + Closed split is the architecture story.

**Never claim:** cost/token savings, sub-second trials, unmeasured timings, model superiority beyond this workload, or that siblings are independent traders — they are look-alike controls, and similarity limits must be disclosed.

---

## 3. Product definition: what "robust" means for PLACEBO

A PLACEBO trial is robust only if all six gates are explicit and machine-checked. This also fixes the observed doc drift (README describing gates E1–E5 while PROTOCOL.md describes E1–E6): pick one numbering, use it everywhere, and test it.

### Gate 1 — Intake and translation
- Accept Python, Pine Script, and plain English.
- Translate into a safe, causal strategy DSL. Never execute arbitrary user code outside a sandbox.
- If rules are vague ("buy strong momentum near support", "only trade with the trend" with no trend definition), never invent parameters silently. *As built:* plain English is formalised by Claude with **every assumption listed** on the report, fidelity marked not verifiable, and the verdict stated as applying to that interpretation (an UNTRIALABLE-with-questions path would make most reel claims untestable); Python/Pine that cannot be reproduced exactly is UNTRIALABLE.
- Record: original text/code hash, translated DSL, translator model/version, assumptions made, and questions asked.

### Gate 2 — Fidelity
- For Python/Pine, prove the translation matches the original on the same data: same signals, same trades, within stated tolerance.
- Report signal-level and trade-level agreement, first divergence point, and likely cause (warm-up, timezone, indicator definition, fill model).
- A fidelity failure is not a verdict on the strategy; it is a translation failure. Label it as such.

### Gate 3 — Safety (causality)
- **Time-travel test:** truncate or shuffle the future; signals before the checkpoint must not change.
- **Repaint test:** unconfirmed-bar signals, `request.security` lookahead, centred indicators, and future-volume VWAP must be caught.
- **Fill-timing check:** signal bar, decision timestamp, and fill timestamp are separate fields; same-close fills are rejected or explicitly re-priced to next open with a warning.
- Deterministic expectation: future-peeking or repainting → **FAILED SAFETY**.

### Gate 4 — Controls
- **Inert arm:** at least 512 random-timing strategies matched on exposure *and* turnover, in-sample and on holdout.
- **Active arm:** AI look-alikes (protocol v2.1: 128) generated without leaking candidate parameters; family skill reported separately.
- **Benchmarks:** buy-and-hold, cash, and exposure-matched random timing always shown next to candidate returns.
- Seeds reproducible; control generation logged; look-alike prompts and model versions recorded.

### Gate 5 — Statistics and verdict
- Timing percentile vs random entries, Deflated Sharpe with honest N, PBO, holdout persistence, look-alike family skill.
- Holdout opened once for the winner; every Doctor treatment increments N.
- Verdicts: **APPROVED**, **NO BETTER THAN PLACEBO**, **FAILED SAFETY**, **UNTRIALABLE** — each with one specific diagnosis from PROTOCOL.md's fixed list: *Costs ate the edge*, *Loses money anyway*, *Just riding the market*, *No signal*, *Too few trades to tell*, *Too few look-alikes to judge*, *Luck after selection*, *Died out of sample*, *Fragile peak*, *Robust edge*, *Specific edge* (plus *Caught reading the future* / *Could not be tried fairly*). Regime dependence, one-year dependence and trade concentration are **findings** (*Loses in downtrends*, *One year carried it*, *Profit hangs on a few trades*), not diagnoses.
- Every number in the AI case summary machine-checked against the evidence object. If a number cannot be traced, it does not ship.

### Gate 6 — Forward trial (real-time product)
- Phase IV paper forward trial on fresh closed bars only (e.g. Binance public feed), starting after trial data ends.
- Compare forward behaviour with backtest promise; drift alert when live paper results leave the expected band.
- Leaderboard at `/forward`; no orders, no keys, no account connection.
- "If I invest $X" bootstrap ranges (edge holds / edge is luck / buy-and-hold) with position size that keeps a 1-in-20 drawdown inside the user's limit — framed as risk education, not advice.

---

## 4. Robust test matrix: reel-style basic strategies

Pre-register the expectation: most basic reel strategies should **not** be APPROVED unless they beat controls after costs on holdout. A tester that approves everything is a marketing tool, not a control group.

Diagnosis names in this table are shorthand; the protocol's fixed names are listed in Gate 5 above ("Beta, not timing" is *Just riding the market*; "Regime-/Window-dependent" and "Concentrated in few days" surface as findings).

| Case | Implementation checks | Plausible verdict / diagnosis |
|---|---|---|
| EMA 9/21 crossover, long-only, 15m | Undefined trend filter → clarify or UNTRIALABLE variant; next-bar fills; turnover/costs at 392–923 trades; Nifty/crypto session rules | NO BETTER THAN PLACEBO — *Costs ate the edge* or *Just riding the market* |
| EMA 8/21 vs 9/21 parameter sweep | Every setting tried increments honest N; best-of-sweep penalised | NO BETTER — *Luck after selection* unless holdout + DSR survive |
| RSI(14) 30/70 reversal | Mean-reversion in downtrends, gap risk, stop definition, next-open fills | NO BETTER, or *Regime-dependent* |
| RSI(2) + EMA(50) + rolling VWAP | VWAP definition (session vs rolling), next-open, modelled costs, selection history | APPROVED only if holdout, DSR, and controls all survive |
| SuperTrend ATR 10 × 3, daily long-only | Same-close fill rejected/corrected; futures roll and contract sizing normalised; beta vs random timing | Re-run honestly; likely NO BETTER — *Beta, not timing* |
| First-hour momentum (Nasdaq) | Session/timezone/DST, opening auction fills, news-day outliers, index constituent survivorship | NO BETTER or *Concentrated in few days* |
| Tokyo range breakout (USDJPY) | Spread widening at session open, swap, false-breakout whipsaw | NO BETTER — *Costs ate the edge* |
| VWAP bounce intraday | VWAP anchoring, volume data quality (crypto vs equity), intraday repainting | NO BETTER; FAILED SAFETY if future volume leaks |
| MACD + 200EMA | Best-of-4 selection penalised (N ≥ 4); holdout persistence required | Borderline; never APPROVE on PF about 1.15 alone |
| Time-series momentum, 6 markets | Per-market tuning disclosed; unseen-data run; commission/swap; cross-market replication | Strongest reel case; still needs controls + DSR before APPROVED |
| Gold FIB strategy, multiple windows | Report all windows, not the flattering one; walk-forward segments | NO BETTER if edge exists only in one window — *Window-dependent* |

### 4.1 Adversarial cases with deterministic expectations

These must be unit/integration tests, not aspirations:

1. **Future-peeking indicator** (centred moving average, tomorrow's close) → FAILED SAFETY.
2. **Repainting Pine** (`request.security` lookahead, unconfirmed bar) → FAILED SAFETY or UNTRIALABLE until causal rewrite passes fidelity.
3. **Vague plain English** → UNTRIALABLE with specific questions; no invented parameters.
4. **Cost-eaten scalper** (gross PF > 1, net PF < 1 at realistic spread/fees) → NO BETTER / *Costs ate the edge*, break-even fee shown.
5. **Beta-only long-only in a bull market** → NO BETTER / *Just riding the market*, alpha about 0 vs exposure-matched random timing.
6. **Luck after selection** (best of 128 look-alikes or parameter sweep) → DSR with honest N and PBO downgrade to NO BETTER / *Luck after selection*.
7. **Single-coin / single-regime winner** failing replication on other coins/years → NO BETTER / *Regime-dependent*; holdout opened once only.
8. **Same-close fill claim** → fill model corrected to next open, delta reported ("your +277% becomes X% with realistic fills").
9. **Cherry-picked window** → multi-window report exposes sign flips; verdict uses pre-registered window + holdout, not the best window.
10. **High-turnover churn** → turnover-matched controls; if random timing with same turnover loses similarly to costs, diagnosis names costs, not timing.

### 4.2 Implementation invariants (assert in code and tests)

- Signal timestamp < fill timestamp, always.
- Exit-check granularity (intrabar high/low vs candle close) must match live semantics; mismatch is a fidelity failure (the ₹38K-live-gap bug class).
- Indicator warm-up period excluded from signals and returns.
- Timezone, DST, session calendar, and bar-close definition explicit per market.
- Corporate actions, futures rolls, contract multipliers, and funding/swap handled or explicitly excluded with a warning.
- Shorting, leverage, and position-size constraints enforced; P&L % comparable across strategies.
- Random-timing controls match exposure **and** turnover; look-alikes cannot leak candidate parameters.
- Seeds reproducible: the random-timing arm, manifest sampling and the claim check's benchmark are deterministic for the same input, data and seed. The AI look-alikes are sampled at temperature 1.0, so a re-run gets a new but comparable placebo group (measured verdict stability: `eval/robustness.py`).
- Every Strategy Doctor treatment increments the honest-N ledger; holdout opened once for the winner.
- Case-summary numbers traced to evidence fields; untraceable numbers blocked.
- No real `.env` committed; only `.env.example` with dummy names. No orders, no exchange keys, ever.

---

## 5. Real-time product architecture

PLACEBO already has the right separation (`backend/` FastAPI pipeline/verdict/doctor/stats/safety/sandbox, `frontend/` React/Vite/TypeScript, `tests/`, `data/`, `eval/`, `trials/`). To become a real-time product without losing trust:

### 5.1 Trial pipeline (30-second promise)
1. **Intake** — paste strategy; detect language; hash and store original.
2. **Translate** — LLM to DSL with assumption log; vague → UNTRIALABLE questions.
3. **Fidelity + safety** — fast deterministic checks first; fail fast with a clear reason.
4. **Backtest** — causal engine, next-bar fills, cost model per market, multi-window report.
5. **Controls** — inert random-timing arm and active look-alike arm in parallel; progress streamed to UI.
6. **Statistics + verdict** — DSR, PBO, holdout, diagnosis; evidence object frozen and hashed.
7. **Doctor (optional)** — targeted treatments chosen on train, checked on validation, holdout once; ledger increments.
8. **Forward trial** — paper tracking on fresh closed bars; drift alerts; leaderboard.

Stream each stage to the frontend (server-sent events or websockets) so a 30-second trial feels alive: "Translating… Fidelity 100%… Time-travel passed… 512 random controls… Verdict: NO BETTER THAN PLACEBO — costs ate the edge."

### 5.2 Data layer
- Public klines only for forward trials (e.g. Binance public feed); cache with provenance (source, symbol, timeframe, fetched-at, bar-close rule).
- Data quality checks: gaps, duplicates, out-of-order bars, timezone, corporate actions, futures rolls.
- Never silently forward-fill missing bars into signals.
- Store trial evidence immutably: input hash, DSL, data window, costs, seeds, model versions, verdict, diagnosis.

### 5.3 Trust and safety layer
- Sandbox all user code (Docker, with OS sandbox fallback); no network, no filesystem escape, CPU/time/memory limits.
- Rate limits, trial quotas, and abuse controls for LLM-backed translation/look-alikes.
- Disclaimer on every verdict surface; APPROVED labelled "passed these controls on this data".
- India-facing content: extra care not to present verdicts as investment advice or assured returns. Test the rules, never accuse the creator; invite creators to submit their own strategy.

### 5.4 Content loop (the Reel flywheel)
Demo hook: take a generic reel-style claim — EMA 9/21 "+44%", SuperTrend "+277% since 1970" — paste the exact public rules, run the trial live, reveal verdict + diagnosis + double-blind equity-curve test ("spot your curve among look-alikes and random timing"). Every verdict page is shareable with its evidence hash, so the content itself is reproducible.

---

## 6. Functionality test plan

### 6.1 What exists today (from read-only health check, 18 Dec 2026)
- Single git commit dated 18 Dec 2026; 0 open issues, 0 open PRs.
- Clean layout: `backend/` (app, pipeline, verdict, doctor, findings, store, config, `dsl/`, `engine/`, `safety/`, `sandbox/`, `stats/`, `placebo/`, `models/`, `live/`), `frontend/` React/Vite/TypeScript with lockfile, `tests/` 9 files, `data/` fetch/loader scripts, `eval/`, `trials/{corpus,library}`.
- Strong docs: README (quick start/layout/tests), `PLACEBO_Spec.md` (29 sections), `PROTOCOL.md` (pre-registered v2.1, gates, thresholds/seeds/disclaimer).
- README claims 61 tests covering DSL/causality, fills/costs, time-travel, DSR/PBO, verdict precedence, mocked end-to-end, Doctor, live feed. **Live run on 18 Dec 2026: 69 passed, 1 failed (70 total)** — see Appendix A. The README count is stale in the good direction.
- Secrets/data hygiene: no real `.env` in root (only `.env.example`); `.gitignore` covers `.env`, `data/klines/`, sqlite, logs, `node_modules`, `dist`.

### 6.2 Gaps to close
1. **CI.** Not in the robustness PR itself (its GitHub App lacked workflows permission). `.github/workflows/ci.yml` (pytest with pinned deps + frontend type-check and build) was then added on `main` (8f5cfd5). As of 19 Dec 2026 GitHub has not started its jobs (an account billing block), so no green CI run exists yet.
2. **Unpinned Python deps.** No `requirements.txt`/`pyproject.toml`; README installs unpinned packages. Pin versions and add a lockfile for fresh-clone reproducibility, especially near a deadline.
3. **Doc drift.** README gates E1–E5 vs PROTOCOL E1–E6. One numbering everywhere, with a test that checks docs against code constants if feasible.
4. **Single-commit history vs pre-registration.** PROTOCOL says v2 registered 16 Dec and v2.1 on 17 Dec, but the only visible commit is 18 Dec. Git alone cannot corroborate pre-registration timing. Link external timestamp/hash evidence from PROTOCOL.md, and commit incrementally from here.
5. **Large modules.** `backend/pipeline.py` about 44 KB, `app.py` about 26 KB, `doctor.py` about 23 KB. Manageable, but pipeline is the likely hotspot for agent edits; consider splitting by stage (intake/translate/fidelity/safety/controls/stats/verdict).
6. **Frontend has no test/lint script** (only dev/build/preview). Add at least build + typecheck in CI.

### 6.3 Test layers to implement
- **Unit:** DSL causality, indicator warm-up, fill timing, cost model, DSR/PBO math, verdict precedence, random-control matching (exposure + turnover).
- **Adversarial:** the 10 deterministic cases in Section 4.1, each asserting exact verdict/diagnosis.
- **Golden trials:** EMA 9/21, RSI 30/70, SuperTrend, MACD+200EMA, first-hour momentum, range breakout on fixed fixture data with frozen expected verdicts. If a refactor changes a golden verdict, it must be intentional and reviewed.
- **Fidelity:** Python and Pine fixtures where translation must match trade-for-trade; divergence reporting tested.
- **End-to-end (mocked LLM):** paste → translate → safety → controls → verdict, with mocked Claude/DeepSeek/Fireworks responses; no live keys in CI.
- **Frontend:** build, typecheck, and a smoke test that a verdict page renders evidence numbers matching the API payload.
- **Forward trial:** fresh-bar ingestion, drift alert thresholds, leaderboard ordering, no-orders/no-keys invariant.
- **Reproducibility:** deterministic parts (random-timing arm, claim-check benchmark, fingerprint of a stored report) identical across runs; fresh clone + pinned deps passes; CI green once GitHub runs it. The evidence fingerprint identifies what a verdict was computed from; it is not a promise that a re-run hashes the same (look-alikes are sampled).

### 6.4 Acceptance criteria for "functionality properly working"
PLACEBO functionality is properly working when:
- [ ] Fresh clone installs from pinned deps and CI runs pytest + frontend build green.
- [ ] All adversarial cases return their deterministic verdicts.
- [ ] Golden reel-style trials return frozen verdicts/diagnoses.
- [ ] Same-close fill, repaint, and future-peek are caught every time.
- [ ] Costs, break-even fee, buy-and-hold, and random-timing controls appear on every verdict.
- [ ] Honest N increments for every variant/Doctor treatment; DSR/PBO use it.
- [ ] Holdout is opened once; forward trial uses only fresh closed bars.
- [ ] Case-summary numbers all trace to evidence fields.
- [ ] No secrets committed; sandbox has no network/keys; disclaimer on every verdict.

---

## 7. Muse-agent friendliness

How good is this repo for a Muse (or any coding) agent to work on safely?

**Strengths**
- Clear module separation and strong spec/protocol docs give an agent a map before it edits.
- Tests exist across the critical surfaces (causality, fills/costs, DSR/PBO, verdict precedence, Doctor, live feed) — an agent can verify a change instead of guessing.
- `.env.example`, gitignored data/db, and no committed secrets make read-only exploration safe.
- Pre-registered protocol with thresholds/seeds constrains agent "improvements" that would quietly move goalposts.

**Weaknesses**
- No CI means an agent's change is only as verified as the local run it remembers to do.
- Unpinned deps mean "works on my machine" can differ from a fresh clone.
- Single-commit history gives no bisectable past and weakens pre-registration evidence.
- Large pipeline module increases blast radius of an edit.
- Doc drift (E1–E5 vs E1–E6) can mislead an agent into implementing the wrong gate set.

**Agent rules for this repo**
1. Read `PROTOCOL.md` and `PLACEBO_Spec.md` before changing verdict logic; thresholds/seeds are pre-registered, not tuning knobs.
2. Never weaken a safety/fidelity/control check to make a strategy pass.
3. Every new variant or Doctor treatment increments honest N.
4. Run pytest and frontend build before claiming a change works; report exact counts.
5. No live trading, no orders, no keys, no real `.env` values in code, docs, or chat.
6. Commit incrementally with messages that state what changed and what was verified.

With CI + pinned deps + doc-drift fix, this repo moves from "good for an agent" to "excellent for an agent": an agent can clone, install, test, change one stage, and prove the verdicts did not move unless intended.

---

## 8. Prioritised roadmap

### Before 21 Dec 2026 deadline
1. Add minimal CI (pytest + frontend build) and confirm the full test suite passes on a clean checkout. (Workflow on `main`; jobs not yet started by GitHub. Local suite: 118 passed after integration.)
2. Pin Python dependencies (`requirements.txt` or `pyproject.toml` + lock) and fix E1–E5/E1–E6 doc drift.
3. Add/verify adversarial tests: future-peek, repaint, same-close fill, cost-eaten, beta-only, luck-after-selection.
4. Link pre-registration evidence (timestamps/hashes) from `PROTOCOL.md`; commit incrementally.
5. Freeze a demo trial: one reel-style EMA or SuperTrend claim, live 30-second run, verdict + diagnosis + double-blind curve.

### After deadline (real-time product)
1. Streaming trial progress, shareable verdict pages with evidence hash.
2. Forward-trial leaderboard polish, drift alerts, "If I invest $X" risk ranges.
3. Strategy library expansion with pre-registered classic strategies, failures published.
4. Creator submissions: invite reel creators to trial their own rules; publish verdicts with consent.
5. Split `pipeline.py` by stage; add frontend tests; property-based tests for causality and control matching.

---

## Appendix A — Live functionality test (18 December 2026)

**Verdict: mostly working — partial on a fresh Linux clone.** Repo reconstructed read-only locally (215/216 files; only the 168 KB `.excalidraw` skipped). No GitHub writes, no API keys, no live calls.

- **Tests: 69 passed, 1 failed (70 total, 32s)** on Python 3.12 (README says 3.11 and claims 61 tests — stale count, in the good direction). The failure is real: `test_manifest_only_with_dsl_and_validated` expects 200, gets **503 "market data for BTCUSDT 1d is not cached"** — the suite is not hermetic on a fresh clone because klines are gitignored and that test does not mock the data check.
- **Frontend: `npm ci` + `npm run build` pass** (`tsc` clean, 512 modules, 1.45s; one 575 kB chunk warning). No frontend tests/lint.
- **Backend smoke: pass** — app imports, uvicorn boots, `/api/health`, `/`, `/api/examples` all 200.
- **Sandbox bug:** health reports `sandbox_mode: "seatbelt"` on Linux, but running the clean Python example raises uncaught `FileNotFoundError: /usr/bin/sandbox-exec`. Python-strategy trials cannot run in a Linux VM without Docker; DSL trials bypass it. The health endpoint is misleading and must be fixed.
- **Not verified:** full live trial — needs Binance klines fetch plus Claude/Fireworks keys, which were not used.

**Reel-style trace:** an EMA 9/21 + RSI<70 strategy was traced offline (synthetic data, fake models): full pipeline in 4.5s → **NO BETTER THAN PLACEBO / No signal**, Sharpe -0.28 after costs, random-timing percentile 0.74, DSR 0.10, holdout 0.28 — exactly the deflation a Reel claim needs. Coverage is strong for crypto 1h/4h/1d (EMA/SMA/RSI/MACD/Bollinger/Donchian/momentum in DSL; pre-registered library). It catches lookahead/centred-MA (planted cheats FAILED SAFETY), same-bar fills (next-open), no-cost claims (forced 10+5 bps, break-even fee), cherry-picked periods (no date picker, 80/20 holdout), overfit params (128 look-alikes + DSR + family gate), too-few-trades, and market-riding (exposure-matched random timing).

**Caveats:** vague English/Pine rules are formalised by Claude with listed assumptions and fidelity is unverifiable (only Python gets the fidelity gate) — the verdict applies to the interpretation, not the original claim. DSR's N does not count the Reel creator's hidden tries. Scope is only BTC/ETH/SOL at 1h/4h/1d — NIFTY, 5m scalping, and options are untrialable, so "paste any strategy" overpromises.

**Agent-friendliness: 7/10** (6/10 in a Linux VM). Great docs/protocol, deterministic verdict, offline mocked tests, clean modules, good secrets hygiene — an agent can safely change DSL/stats/verdict and verify in about 32s. Dragged down by single-commit history, no CI, unpinned deps, the non-hermetic test, README drift, and the macOS/Docker-only sandbox.

**Priority fixes:** 1) hermetic tests + CI, 2) pin Python deps, 3) fix sandbox detection/health on Linux, 4) README drift + incremental commits, 5) surface English/Pine interpretation assumptions prominently.

**Robustness PR update (18 Dec 2026):** those five fixes are implemented in the accompanying PR — hermetic klines-cache test, a CI workflow *prepared* in the PR description (it was not part of the branch; `main` added it separately), sandbox detection/health honesty on Linux (`sandbox_mode: unavailable`, graceful `SandboxError`; on merging with `main`'s hosted copy the value became `none`, the wording `main` already deployed), README gates E1–E6 and scope honesty, and close-only exit semantics documented/tested. Local verification with a fresh venv from the pinned requirements: **74 passed** (70 original + 4 new robustness tests). *Integration note (19 Dec 2026): the branch pinned pandas 2.3.3 / numpy 2.3.5 / scipy 1.16.3, but every published result was produced with pandas 3.1.2 / numpy 2.4.6 / scipy 1.17.1; the merge keeps `main`'s pins, which match those.*

## Appendix B — Sources

- PLACEBO repo: `kaustubh76/placebo` README, `PLACEBO_Spec.md`, `PROTOCOL.md` (read 18 Dec 2026).
- Instagram Reels listed in Section 2.1 (reviewed 18 Dec 2026; two marked unverified).
- Read-only health check of `kaustubh76/placebo` and `kaustubh76/faultline`, 18 Dec 2026.

---

## 8A. Judging map: 19–21 December priorities

Judging (Indie, per spec): user value 40%, technical execution 30%, presentation/demo 25%, documentation 5%. Token count, spend, and estimated savings earn no points.

| Add-on | Bucket | Effort | Impact |
|---|---|---|---|
| Live sibling histogram + candidate marker in demo trial | Presentation + User value | Low–Med | Very high |
| SpeedRace panel (Claude vs Ultra-fast, served-model readout) | Technical + Presentation | Low | Very high |
| "6 Backtest Killers" mapping to PLACEBO gates | User value + Docs | Low | High |
| Intrabar vs close-only exit check named in fidelity/safety | Technical | Low–Med | High |
| Public Trials booster: 3 pre-run trials (luck / leaky FAILED SAFETY / robust APPROVED) with verdict cards | User value + Presentation | Med | High |
| Comment-for-trial CTA + pinned disclaimer template | User value | Low | Medium |
| Day-N paper forward trial post template (drift vs promise) | User value + Presentation | Low | Medium |
| Manifest-sampling fallback with on-screen label | Technical | Low–Med | Medium–High |
| Sibling-diversity metric shown (family spread) | Technical | Med | Medium |
| One-page "How to trial a reel claim" + agent rules | Docs + User value | Low | Medium |
| CI + pinned deps + E1–E6 doc-drift fix + Linux sandbox fix | Technical | Low | Medium |
| New markets/options engine (BankNifty expiry, Greeks) | User value | High | Low for deadline — defer |

**Solo-time rule:** freeze features after histogram + SpeedRace + fallback; everything else is writing, curation, and rehearsal. Demo reliability beats one more gate.

## Appendix C — Public Trial post templates

Each post: claim hook, uncut trial screen recording, verdict card, pinned disclaimer, "Comment TRIAL with your rules" CTA. Never "comment for settings". Test rules, never accuse creators; publish the verdict either way.

1. **"$250 → $5,184 in 14 hours?"** Hook: "148 trades in 14 hours. We asked what costs and random timing do to that." Expected: NO BETTER THAN PLACEBO — *Costs ate the edge* / *Concentrated in one regime*.
2. **"20% monthly, bot built in 4 hours"** Hook: "Built in 4 hours. Trialled in 30 seconds." Expected: NO BETTER — *Just riding the market*, or UNTRIALABLE if rules are too vague. Both are good content.
3. **"₹39,000 on ₹1 lakh, BankNifty 1-minute"** Hook: "1-minute BankNifty backtest. Now with spread, slippage, and 128 siblings." Intrabar-exit check highlighted. Expected: NO BETTER — *Costs ate the edge*; if it survives, praise the rules.
4. **"4 AIs, $10k paper each — but who beats random?"** Hook: "Model-vs-model is entertainment. Candidate-vs-controls is evidence." Expected: NO BETTER — *Luck after selection*, unless DSR/holdout survive.
5. **"The backtest that used tomorrow's price"** Hook: "This strategy is perfect — because it peeks." Deliberately leaky demo strategy. Expected: FAILED SAFETY in seconds, time-travel test shown. Safest viral post: no creator, pure method.


## 9. Integration status (19 Dec 2026)

The robustness branch was merged into `integrate/robustness-reel-check` together with a **Claim on trial** layer built from this playbook. Rule for everything added: it is descriptive and never touches the verdict path (gates, diagnosis, findings, Doctor, case summary), so all stored results stand. Definitions are in PROTOCOL.md, "Claim on trial".

| Playbook item | Status | Where |
|---|---|---|
| Headline P&L vs method (§2.2 #1); "your +277% becomes X%" (§4.1 #8); before–after (§2B) | **Implemented** | Claim on trial: post-style (same-close, no costs) → next open → costs → live intrabar stops, against buy & hold and exposure-matched random timing; the post's claimed number next to the measured one (`backend/claim.py`, `POST /api/trials/{id}/claim`) |
| AI writes Pine, TradingView blesses it; repaint / `request.security` look-ahead (§2.2 #2, Gate 3) | **Implemented (advisory)** | Pine flags: look-ahead (the `[1]` idiom recognised), same-close fills, zero default costs, realtime recalculation, varip, intrabar exits, pyramiding (`backend/safety/source_flags.py`). Static, so they never decide; the trial tests the causal translation |
| Same-close fill optimism (§2.2 #3) | **Implemented, measured** | Same-close step vs next-open step. On 24/7 crypto the gap is small (1.9 points on +741% for the 9/21 EMA reel rules on BTC 1h); costs are what flip it (to −92%) |
| Parameter search without honest N; 449 strategies; best of 4 (§2.2 #5, #9) | **Implemented** | Break-even tries (largest N still clearing DSR 0.95; e.g. 29,188 for 28-day momentum on BTC) and a declared-tries what-if; *not judged* when E6 fails |
| Intrabar vs close-only exits, the "₹38K less live" bug class (§2A, §4.2) | **Implemented, measured** | `backend/engine/intrabar.py`: close mode equals the engine bit for bit on all stored strategies; intrabar mode adds live resting stops |
| No benchmark or control (§2.2 #7) | Already existed + extended | Two control arms (protocol v2); claim check adds whole-window buy & hold and random timing |
| Costs inconsistent (§2.2 #6) | Already existed | Gross vs net, break-even fee (`backend/stats/edge.py`) |
| Window shopping (§2.2 #4) | Already existed | Calendar years, regimes, holdout, findings (*One year carried it*) |
| "6 Backtest Killers" mapping (§8A) | **Implemented** | Six-killers panel on every report, with this trial's numbers; survivorship stated as not covered |
| Comment-for-trial CTA, reproducible verdict cards (§2B, §5.4) | **Implemented** | Evidence fingerprint on the report and the share image; three reel-style examples with their claims (no creator handles) |
| Transplanted markets ("paste any strategy" overpromises, App. A) | **Implemented** | Transplant label quoting the triggering words; README scope corrected (they were not refused, they ran on the chosen crypto market unlabelled) |
| CI, pinned deps, E1–E6 drift, Linux sandbox honesty (§6.2) | Merged / on `main` | Sandbox honesty + health fields from this branch (UI now shows them); pins and CI from `main` |
| Vague English → UNTRIALABLE with questions (Gate 1) | **Deliberately not done** | Product keeps formalise-with-listed-assumptions; refusing would make most reel claims untestable. The verdict states it applies to the interpretation |
| SuperTrend (§4 table) | **Not expressible** | The strategy language has no recursive (ratcheting) bands: Python/Pine using it is UNTRIALABLE rather than approximated; a plain-English description is formalised with the approximation listed as an assumption |
| First-hour momentum, Tokyo range breakout, NIFTY/ES/forex (§4 table) | **Out of data scope** | BTC/ETH/SOL 1h/4h/1d only; session rules cannot be expressed. Rules are trialled as a labelled transplant |
| Golden trials, frozen expected verdicts (§6.3) | Not done | Needs a mocked look-alike corpus; the mocked end-to-end test and the verdict decision table cover the decision logic |
| Public Trials library run (§8A, App. C) | Not done (by choice) | The reel examples are ready to run from the trial page |

*End of playbook. Test the rules, publish the evidence, and let the control group speak.*
