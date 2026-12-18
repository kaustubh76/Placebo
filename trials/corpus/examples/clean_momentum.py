"""Trend-following: long when the fast SMA is above the slow SMA and RSI is not overbought.

Causal by construction: every rolling window is trailing and the engine fills at the
next bar's open. RSI uses Wilder's smoothing (alpha = 1/window), matching the strategy
language's `rsi` operator exactly.
"""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    close = df["close"]

    fast = close.rolling(20, min_periods=20).mean()
    slow = close.rolling(50, min_periods=50).mean()

    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / 14, adjust=False, min_periods=14).mean()
    avg_loss = loss.ewm(alpha=1.0 / 14, adjust=False, min_periods=14).mean()
    rs = avg_gain / avg_loss.replace(0.0, float("nan"))
    rsi = 100.0 - 100.0 / (1.0 + rs)
    rsi = rsi.where(avg_loss != 0.0, 100.0)

    long = (fast > slow) & (rsi < 70.0)
    return long.astype(int).fillna(0)
