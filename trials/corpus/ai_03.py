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
    ema_slow = close.ewm(span=100, adjust=False).mean()
    trend_up = (close > ema_slow) & (ema_fast > ema_slow)

    # Breakout confirmation (prior-day channel to avoid lookahead)
    donchian_high = high.rolling(30).max().shift(1)
    breakout = close > donchian_high

    # Volatility-adjusted momentum score
    ret = close.pct_change()
    vol = ret.rolling(30).std()
    score = (mom_fast / (vol * np.sqrt(20))).replace([np.inf, -np.inf], np.nan)

    # Entry / exit conditions
    entry = trend_up & (mom_fast > 0) & (mom_slow > 0) & ((score > 1.0) | breakout)
    exit_ = (close < ema_fast) | (mom_fast < 0) | (close < ema_slow)

    # Stateful position
    state = pd.Series(np.nan, index=df.index)
    state[entry] = 1.0
    state[exit_ & ~entry] = 0.0
    position = state.ffill().fillna(0.0)

    # Shift by one bar so signals are traded on next bar (no lookahead)
    signal = position.shift(1).fillna(0).astype(int)
    return signal.reindex(df.index).fillna(0).astype(int)
