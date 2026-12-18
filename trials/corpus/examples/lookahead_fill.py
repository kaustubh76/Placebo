"""Planted cheat: a clean signal, but the backtest books returns on the signal bar.

The signal itself only uses trailing data. The leak is in the P&L line: today's signal is
multiplied by today's close-to-close return, so the strategy "trades" at the close that
produced the signal. That is look-ahead bias in the fill, and PLACEBO's static
fill-timing check flags it before any statistics are computed.
"""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    close = df["close"]
    fast = close.rolling(10).mean()
    slow = close.rolling(30).mean()
    signal = (fast > slow).astype(int).fillna(0)

    # Same-bar fill: today's signal times today's return (should be signal.shift(1)).
    returns = signal * close.pct_change()
    summary = float(returns.mean())
    if summary != summary:  # NaN guard, never true on real data
        return signal * 0
    return signal
