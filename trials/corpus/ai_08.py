import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Momentum components
    mom_fast = close.pct_change(20)
    mom_slow = close.pct_change(60)

    # Trend filter
    ema_fast = close.ewm(span=20, adjust=False).mean()
    ema_slow = close.ewm(span=50, adjust=False).mean()
    ema_long = close.ewm(span=100, adjust=False).mean()

    # Breakout filter (prior 30-day high, shifted to avoid lookahead)
    breakout = close > high.rolling(30).max().shift(1)

    # Volatility filter via ATR
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    atr = tr.ewm(span=14, adjust=False).mean()
    atr_pct = atr / close

    # Entry / exit conditions
    trend_up = (ema_fast > ema_slow) & (ema_slow > ema_long)
    mom_up = (mom_fast > 0) & (mom_slow > 0)
    entry = (trend_up & mom_up) | (breakout & mom_up)
    entry = entry & (atr_pct < 0.12)

    exit_cond = (close < ema_slow) | (mom_fast < -0.05)

    # Stateful position: enter on entry, hold until exit
    state = np.zeros(len(df), dtype=float)
    entry_v = entry.fillna(False).values
    exit_v = exit_cond.fillna(False).values
    pos = 0.0
    for i in range(len(df)):
        if pos == 0.0 and entry_v[i]:
            pos = 1.0
        elif pos == 1.0 and exit_v[i]:
            pos = 0.0
        state[i] = pos

    # Shift by one bar so signal at t uses info through t-1 (no lookahead)
    signal = pd.Series(state, index=df.index).shift(1).fillna(0).astype(int)
    return signal
