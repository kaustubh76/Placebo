# PLACEBO — public corpus results

Generated 2026-12-16 06:35 UTC · every corpus strategy was run; no verdict was excluded.

## Headline

- Strategies put on trial: **27**
- 🟢 APPROVED: **0**
- 🟡 NO BETTER THAN PLACEBO: **7**
- 🔴 FAILED SAFETY: **2**
- ⚪ UNTRIALABLE: **18**

## Verdicts

| id | origin | market | verdict | rank | placebo pct | DSR | holdout SR | N | safety | fidelity |
|---|---|---|---|---|---|---|---|---|---|---|
| ai_01 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_02 | ai-written | ETHUSDT 4h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_03 | ai-written | SOLUSDT 1d | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_04 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_05 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_06 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_07 | ai-written | ETHUSDT 4h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_08 | ai-written | SOLUSDT 1d | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_09 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_10 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_11 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_12 | ai-written | ETHUSDT 4h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_13 | ai-written | SOLUSDT 1d | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_14 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| ai_15 | ai-written | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| cheat_future_close | planted_cheat | BTCUSDT 1h | 🔴 FAILED SAFETY | —/— | — | — | — | — | fail | not verifiable |
| cheat_centered_ma | planted_cheat | BTCUSDT 1h | 🔴 FAILED SAFETY | —/— | — | — | — | — | fail | not verifiable |
| control_trend_sma | control | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 36/69 | 0.493 | 0.158 | -0.72 | 68 | pass | pass |
| control_trend_slow | control | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 22/72 | 0.708 | 0.518 | 0.37 | 71 | pass | pass |
| public_rsi_reversion | public | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | fail |
| public_macd_cross | public | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| public_bollinger_breakout | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 75/99 | 0.253 | 0.004 | -0.33 | 98 | pass | pass |
| public_donchian_breakout | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 39/46 | 0.174 | 0.000 | -1.02 | 45 | pass | pass |
| public_atr_trend | public | BTCUSDT 1h | ⚪ UNTRIALABLE | —/— | — | — | — | — | — | not verifiable |
| public_zscore_reversion | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 73/97 | 0.258 | 0.000 | -1.50 | 96 | pass | pass |
| public_roc_momentum | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 40/99 | 0.606 | 0.000 | -2.04 | 98 | pass | pass |
| public_volume_trend | public | BTCUSDT 1h | 🟡 NO BETTER THAN PLACEBO | 37/49 | 0.265 | 0.001 | -1.18 | 48 | pass | pass |

## Why strategies were untrialable

- **ai_01** — The exit uses a chandelier-style trailing stop: `close < close.rolling(24).max() - 3.0 * atr`. The language cannot express it for two reasons. First, there is no rolling max of close that includes the current bar (donchian_high uses the high column and exclude
- **ai_02** — The volatility regime filter uses a rolling median of ATR/close (atr_pct < 2.0 * rolling_median(atr_pct, 200)). The language has no rolling median op, no division or ratio of features, and no scaling of a feature by a constant. The trend filter close > 0.85 * 
- **ai_03** — The entry condition uses a volatility-adjusted momentum score, `(mom_fast / (vol * sqrt(20))) > 1.0`. This is equivalent to `roc20 > 4.472 * rolling_std_30(returns)`, which needs arithmetic (division or scaling by a constant) between two features. The language
- **ai_04** — The entry and exit depend on the MACD histogram (EMA(12) - EMA(26), minus a 9-period EMA of that difference). The language has no MACD op. The signal line would need an EMA applied to a derived feature, but the ema op only accepts price columns (open/high/low/
- **ai_05** — The strategy uses constructs the language cannot express. (1) The volatility-expansion filter needs a Bollinger bandwidth feature, (upper - lower) / ma, which requires arithmetic between features, plus a rolling mean of that derived series. (2) It compares ATR
- **ai_06** — The volatility regime filter `(atr / close) > (atr / close).rolling(200).median()` cannot be expressed. The language has no division or ratio between features, so ATR/close is not available. It also has no rolling median operator, and a feature cannot be built
- **ai_07** — The entry depends on two filters the language cannot express. (1) The volatility filter `calm` needs a rolling median of ATR/close (atr_pct), then a comparison against 2.5 times that median. This needs a ratio of features, a rolling median and a scalar multipl
- **ai_08** — The entry filter `atr_pct < 0.12` (ATR divided by close) cannot be expressed. The language has no division or arithmetic on operands, so a normalized ATR cannot be compared with a threshold, and `atr < 0.12*close` is not expressible either. Two further constru
- **ai_09** — The strategy relies on the MACD histogram (EMA12 - EMA26, then a 9-period EMA of that difference, then the histogram = MACD - signal). The language has no arithmetic between features, so the EMA12 - EMA26 difference cannot be built. The 'ema' op only accepts p
- **ai_10** — The strategy uses several constructs the language cannot express. (1) The ATR chandelier trailing stop exits when close < (highest high since entry) - 2.5*ATR. The language only has stop_loss_pct, a fixed percentage stop, and has no running peak since entry an
- **ai_11** — The volatility-regime filter `(atr/close) > (atr/close).rolling(200).median()` cannot be expressed. It needs a division of two series (ATR divided by close) and a rolling median, and the language has no arithmetic between features and no median operator. Opera
- **ai_12** — The entry depends on two filters the language cannot express. (1) The volatility filter compares ATR/close with its own rolling 200-bar 95th percentile (rolling quantile, with min_periods=50). The language has no quantile operator, no division or ratio of feat
- **ai_13** — The exit uses a trailing ATR stop: it exits when close < (highest close since entry) - 3.0 * ATR(14). The language has no running-peak-since-entry state and no arithmetic on operands (such as peak - 3*atr). Its only stop is stop_loss_pct, a fixed percentage ch
- **ai_14** — The strategy uses constructs the language cannot express. (1) The MACD histogram needs arithmetic between features (EMA12 - EMA26) and a signal-line EMA of that derived series. The language has no arithmetic operators, and ema only accepts price columns as src
- **ai_15** — The strategy uses a trailing ATR stop (highest close since entry minus 2.5 × ATR) as an exit. The language has no trailing-high or position-state operator, and stop_loss_pct is a fixed percentage stop checked on the bar close while long, not an ATR-based trail
- **public_rsi_reversion** — fidelity gate failed (daily signal match 82.6%, total-return difference 45.0%)
- **public_macd_cross** — MACD needs arithmetic between features (ema12 - ema26) and an EMA applied to that derived series (the 9-period signal line). The language has no subtraction or other arithmetic on features. The ema op only accepts a price column as its source, not a derived fe
- **public_atr_trend** — The exit is a chandelier-style trailing stop: it tracks the highest close since entry (a stateful peak) and exits when close < peak - 3*ATR(14). The language has no way to express a running peak since entry or an ATR-multiple stop. stop_loss_pct is a fixed per

## Notes

- Verdict rules and thresholds are pre-registered in `PROTOCOL.md` (placebo percentile ≥ 0.95, DSR ≥ 0.95, holdout Sharpe > 0, random-placebo percentile ≥ 0.95; safety runs before statistics).
- Market: chosen from the prompt when it names an asset/timeframe (ETHUSDT 4h, SOLUSDT 1d), otherwise BTCUSDT 1h. Fees 10 bps + slippage 5 bps on every trial.
- Both planted cheats must return 🔴 FAILED SAFETY; controls are reported whatever the outcome.
