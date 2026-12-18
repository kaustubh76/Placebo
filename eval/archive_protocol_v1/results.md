# PLACEBO — public corpus results

Generated 2026-12-16 07:25 UTC · every corpus strategy was run; no verdict was excluded.

## Headline

- Strategies put on trial: **27**
- 🟢 APPROVED: **0**
- 🟡 NO BETTER THAN PLACEBO: **24**
- 🔴 FAILED SAFETY: **2**
- ⚪ UNTRIALABLE: **1**

## Verdicts

| id | origin | market | verdict | rank | placebo pct | DSR | holdout SR | N | safety | fidelity |
|---|---|---|---|---|---|---|---|---|---|---|
| ai_01 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 76/103 | 0.272 | 0.074 | -0.46 | 102 | pass | pass |
| ai_02 | ai-written | ETHUSDT 4h | 🟡 NO BETTER THAN PLACEBO | 62/124 | 0.508 | 0.000 | -1.21 | 123 | pass | pass |
| ai_03 | ai-written | SOLUSDT 1d | 🟡 NO BETTER THAN PLACEBO | 14/25 | 0.480 | 1.000 | 0.49 | 24 | pass | pass |
| ai_04 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 77/107 | 0.290 | 0.000 | -2.70 | 106 | pass | pass |
| ai_05 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 23/56 | 0.607 | 0.061 | -0.53 | 55 | pass | pass |
| ai_06 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 40/104 | 0.625 | 0.500 | -0.86 | 103 | pass | pass |
| ai_07 | ai-written | ETHUSDT 4h | 🟡 NO BETTER THAN PLACEBO | 70/121 | 0.430 | 0.000 | -0.92 | 120 | pass | pass |
| ai_08 | ai-written | SOLUSDT 1d | 🟡 NO BETTER THAN PLACEBO | 23/99 | 0.778 | 0.964 | -0.13 | 98 | pass | pass |
| ai_09 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 67/105 | 0.371 | 0.000 | -2.84 | 104 | pass | pass |
| ai_10 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | pass | not verifiable |
| ai_11 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 24/58 | 0.603 | 0.639 | -0.61 | 57 | pass | pass |
| ai_12 | ai-written | ETHUSDT 4h | 🟡 NO BETTER THAN PLACEBO | 55/128 | 0.578 | 0.003 | -0.62 | 127 | pass | pass |
| ai_13 | ai-written | SOLUSDT 1d | 🟡 NO BETTER THAN PLACEBO | 28/38 | 0.289 | 0.997 | 0.47 | 37 | pass | pass |
| ai_14 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 60/97 | 0.392 | 0.000 | -2.73 | 96 | pass | pass |
| ai_15 | ai-written | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 73/101 | 0.287 | 0.002 | -0.69 | 100 | pass | pass |
| cheat_future_close | planted_cheat | BTCUSDT 1h | 🔴 FAILED SAFETY | —/— | — | — | — | — | fail | not verifiable |
| cheat_centered_ma | planted_cheat | BTCUSDT 1h | 🔴 FAILED SAFETY | —/— | — | — | — | — | fail | not verifiable |
| control_trend_sma | control | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 46/77 | 0.416 | 0.240 | -0.72 | 76 | pass | pass |
| control_trend_slow | control | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 11/42 | 0.762 | 0.567 | 0.37 | 41 | pass | pass |
| public_rsi_reversion | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 91/98 | 0.082 | 0.000 | -2.11 | 97 | pass | pass |
| public_macd_cross | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 32/45 | 0.311 | 0.000 | -3.34 | 44 | pass | pass |
| public_bollinger_breakout | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 77/102 | 0.255 | 0.013 | -0.33 | 101 | pass | pass |
| public_donchian_breakout | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 38/42 | 0.119 | 0.000 | -1.02 | 41 | pass | pass |
| public_atr_trend | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 29/102 | 0.725 | 0.000 | -2.40 | 101 | pass | pass |
| public_zscore_reversion | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 62/98 | 0.378 | 0.000 | -1.50 | 97 | pass | pass |
| public_roc_momentum | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 80/103 | 0.233 | 0.000 | -2.04 | 102 | pass | pass |
| public_volume_trend | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 34/47 | 0.298 | 0.001 | -1.18 | 46 | pass | pass |

## Why strategies were untrialable

- **ai_10** — The squeeze filter uses a rolling percentile rank (`bandwidth.rolling(120).apply(lambda x: (x[:-1] < x[-1]).mean())`), which compares the current bar to the previous 119 values only. The language has no rolling-rank operator. `quantile` includes the current ba

## Notes

- Verdict rules and thresholds are pre-registered in `PROTOCOL.md` (placebo percentile ≥ 0.95, DSR ≥ 0.95, holdout Sharpe > 0, random-placebo percentile ≥ 0.95; safety runs before statistics).
- Market: chosen from the prompt when it names an asset/timeframe (ETHUSDT 4h, SOLUSDT 1d), otherwise BTCUSDT 1h. Fees 10 bps + slippage 5 bps on every trial.
- Both planted cheats must return 🔴 FAILED SAFETY; controls are reported whatever the outcome.
