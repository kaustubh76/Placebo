import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Trend filter: fast/slow EMA
    ema_fast = close.ewm(span=20, adjust=False).mean()
    ema_slow = close.ewm(span=100, adjust=False).mean()
    trend = ema_fast > ema_slow

    # Momentum: 60-day rate of change and 20-day rate of change both positive
    roc_long = close.pct_change(60)
    roc_short = close.pct_change(20)
    mom = (roc_long > 0) & (roc_short > 0)

    # Breakout confirmation: close above prior 30-day high
    prior_high = high.rolling(30).max().shift(1)
    breakout = close > prior_high

    # Volatility-based trailing exit (ATR)
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    atr = tr.rolling(14).mean()

    entry = (trend & mom & breakout).fillna(False).values
    trend_v = trend.fillna(False).values
    close_v = close.values
    atr_v = atr.values

    n = len(df)
    pos = np.zeros(n, dtype=int)
    in_pos = False
    peak = np.nan

    for i in range(n):
        if not in_pos:
            if entry[i]:
                in_pos = True
                peak = close_v[i]
        else:
            peak = max(peak, close_v[i])
            stop = peak - 3.0 * atr_v[i] if not np.isnan(atr_v[i]) else -np.inf
            if close_v[i] < stop or not trend_v[i]:
                in_pos = False
                peak = np.nan
        pos[i] = 1 if in_pos else 0

    signal = pd.Series(pos, index=df.index)
    # Shift by one bar to avoid lookahead: act on next bar after signal
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
