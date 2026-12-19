"""Vectorised-style next-open backtester for the strategy language.

Fill model: the signal decided at bar t's close is executed at bar t+1's open.
Slippage is applied against the trade (buys pay more, sells receive less); fees are charged
on the traded notional on each side. No leverage; sizing fraction <= 1.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import pandas as pd


@dataclass
class BacktestResult:
    equity: np.ndarray
    total_return: float
    trades: list[dict] = field(default_factory=list)
    trade_count: int = 0
    avg_hold_bars: float = 0.0
    daily_returns: pd.Series | None = None

    def to_summary(self) -> dict:
        return {
            "total_return": self.total_return,
            "trade_count": self.trade_count,
            "avg_hold_bars": self.avg_hold_bars,
        }


def backtest(df: pd.DataFrame, signals: np.ndarray, fee_bps: float = 10.0,
             slippage_bps: float = 5.0, direction: str = "long_only",
             fraction: float = 1.0) -> BacktestResult:
    """Vectorised next-open backtest.

    The position held during bar t is the signal decided at bar t-1's close, filled at bar t's
    open. A position change pays (fee + slippage) per side on the traded fraction.
    """
    n = len(df)
    if n == 0:
        return BacktestResult(equity=np.zeros(0), total_return=0.0, daily_returns=pd.Series(dtype=float))
    opens = df["open"].to_numpy(dtype=float)
    closes = df["close"].to_numpy(dtype=float)
    sig = np.asarray(signals, dtype=np.int8)
    if direction != "long_short":
        sig = (sig > 0).astype(np.int8)
    p = np.zeros(n, dtype=np.int8)
    if n > 1:
        p[1:] = sig[:-1]
    prev_p = np.zeros(n, dtype=np.int8)
    if n > 1:
        prev_p[1:] = p[:-1]
    prev_close = np.empty(n, dtype=float)
    prev_close[0] = opens[0]
    if n > 1:
        prev_close[1:] = closes[:-1]
    fee = float(fee_bps) / 1e4
    slip = float(slippage_bps) / 1e4
    frac = float(fraction)
    changed = p != prev_p
    with np.errstate(divide="ignore", invalid="ignore"):
        pre = np.where(changed, prev_p * frac * (opens / prev_close - 1.0), 0.0)
        same_ret = p * frac * (closes / prev_close - 1.0)
        new_ret = p * frac * (closes / opens - 1.0)
        post = np.where(changed, new_ret, same_ret)
    cost = np.where(changed, (fee + slip) * frac * np.abs(p - prev_p).astype(float), 0.0)
    factors = (1.0 - cost) * (1.0 + pre) * (1.0 + post)
    eq = np.cumprod(factors)

    # trades from position transitions
    trans = np.flatnonzero(changed)
    trades: list[dict] = []
    entry_bar = -1
    entry_px = 0.0
    pos = 0
    for t in trans:
        t = int(t)
        target = int(p[t])
        if pos != 0:
            exit_px = opens[t] * (1.0 - slip) if pos > 0 else opens[t] * (1.0 + slip)
            if entry_bar >= 0:
                gross = (exit_px / entry_px - 1.0) if pos > 0 else (1.0 - exit_px / entry_px)
                trades.append({
                    "entry_bar": int(entry_bar), "exit_bar": t,
                    "entry_price": float(entry_px), "exit_price": float(exit_px),
                    "return_pct": float((gross - 2.0 * fee * frac) * 100.0),
                    "bars_held": int(t - entry_bar),
                    "side": "long" if pos > 0 else "short",
                })
            entry_bar = -1
        if target != 0:
            entry_px = opens[t] * (1.0 + slip) if target > 0 else opens[t] * (1.0 - slip)
            entry_bar = t
        pos = target
    if entry_bar >= 0 and pos != 0:
        exit_px = float(closes[-1])
        gross = (exit_px / entry_px - 1.0) if pos > 0 else (1.0 - exit_px / entry_px)
        trades.append({
            "entry_bar": int(entry_bar), "exit_bar": int(n - 1),
            "entry_price": float(entry_px), "exit_price": exit_px,
            "return_pct": float((gross - 2.0 * fee * frac) * 100.0),
            "bars_held": int(n - 1 - entry_bar),
            "side": "long" if pos > 0 else "short", "open_at_end": True,
        })
    daily = daily_returns(eq, _timestamps(df))
    avg_hold = float(np.mean([tr["bars_held"] for tr in trades])) if trades else 0.0
    return BacktestResult(
        equity=eq, total_return=float(eq[-1] - 1.0),
        trades=trades, trade_count=len(trades), avg_hold_bars=avg_hold, daily_returns=daily,
    )


def backtest_same_close(df: pd.DataFrame, signals: np.ndarray, fee_bps: float = 0.0,
                        slippage_bps: float = 0.0, direction: str = "long_only",
                        fraction: float = 1.0) -> BacktestResult:
    """The fill model many posted backtests use: the signal decided at bar t's close is filled at
    that same close (TradingView's process_orders_on_close, or a hand-rolled signal * return).

    Descriptive only (the claim check's "as a post would show it" step). It is not tradable: the
    close that confirms a signal is already gone by the time an order can be sent. Trials always
    use `backtest` (next-open fills).
    """
    n = len(df)
    if n == 0:
        return BacktestResult(equity=np.zeros(0), total_return=0.0, daily_returns=pd.Series(dtype=float))
    closes = df["close"].to_numpy(dtype=float)
    sig = np.asarray(signals, dtype=np.int8)
    if direction != "long_short":
        sig = (sig > 0).astype(np.int8)
    held = np.zeros(n, dtype=np.int8)          # position held over (close t-1, close t]
    held[1:] = sig[:-1]
    prev_sig = np.zeros(n, dtype=np.int8)
    prev_sig[1:] = sig[:-1]
    frac = float(fraction)
    c = (float(fee_bps) + float(slippage_bps)) / 1e4 * frac
    prev_close = np.empty(n, dtype=float)
    prev_close[0] = closes[0]
    prev_close[1:] = closes[:-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        ret = held * frac * (closes / prev_close - 1.0)
    cost = c * np.abs(sig - prev_sig).astype(float)
    eq = np.cumprod((1.0 + ret) * (1.0 - cost))
    slip = float(slippage_bps) / 1e4
    fee = float(fee_bps) / 1e4
    trades: list[dict] = []
    pos, entry_bar, entry_px = 0, -1, 0.0
    for t in np.flatnonzero(sig != prev_sig):
        t = int(t)
        if pos != 0:
            exit_px = closes[t] * (1.0 - slip) if pos > 0 else closes[t] * (1.0 + slip)
            gross = (exit_px / entry_px - 1.0) if pos > 0 else (1.0 - exit_px / entry_px)
            trades.append({"entry_bar": entry_bar, "exit_bar": t, "entry_price": float(entry_px),
                           "exit_price": float(exit_px), "return_pct": float((gross - 2.0 * fee * frac) * 100.0),
                           "bars_held": t - entry_bar, "side": "long" if pos > 0 else "short"})
        pos = int(sig[t])
        if pos != 0:
            entry_bar = t
            entry_px = closes[t] * (1.0 + slip) if pos > 0 else closes[t] * (1.0 - slip)
    if pos != 0 and entry_bar < n - 1:
        exit_px = float(closes[-1])
        gross = (exit_px / entry_px - 1.0) if pos > 0 else (1.0 - exit_px / entry_px)
        trades.append({"entry_bar": entry_bar, "exit_bar": n - 1, "entry_price": float(entry_px),
                       "exit_price": exit_px, "return_pct": float((gross - 2.0 * fee * frac) * 100.0),
                       "bars_held": n - 1 - entry_bar, "side": "long" if pos > 0 else "short",
                       "open_at_end": True})
    daily = daily_returns(eq, _timestamps(df))
    avg_hold = float(np.mean([tr["bars_held"] for tr in trades])) if trades else 0.0
    return BacktestResult(equity=eq, total_return=float(eq[-1] - 1.0), trades=trades,
                          trade_count=len(trades), avg_hold_bars=avg_hold, daily_returns=daily)


def daily_returns(equity: np.ndarray, timestamps: pd.Series | pd.DatetimeIndex) -> pd.Series:
    idx = pd.DatetimeIndex(pd.to_datetime(timestamps, utc=True))
    s = pd.Series(equity, index=idx)
    if len(s) == 0:
        return pd.Series(dtype=float)
    # collapse intraday bars to the UTC day's last equity value
    day = s.groupby(idx.normalize()).last()
    rets = day.pct_change().dropna()
    rets.index = pd.DatetimeIndex(rets.index, tz="UTC")
    return rets.astype(float)


def _timestamps(df: pd.DataFrame):
    return df["timestamp"] if "timestamp" in df.columns else df.index


def split_index(n_bars: int, frac: float = 0.80) -> int:
    return int(np.floor(frac * n_bars))


def slice_returns(daily: pd.Series, timestamps, split_bar: int) -> tuple[pd.Series, pd.Series]:
    """Split daily returns into IS and holdout by the bar-boundary timestamp."""
    idx = pd.DatetimeIndex(pd.to_datetime(timestamps, utc=True))
    boundary = idx[split_bar] if split_bar < len(idx) else idx[-1]
    is_r = daily[daily.index < boundary]
    ho_r = daily[daily.index >= boundary]
    return is_r, ho_r
