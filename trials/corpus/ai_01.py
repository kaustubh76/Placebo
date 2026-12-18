import pandas as pd
import numpy as np


def generate_signals(df):
    close = df["close"]
    high = df["high"]
    low = df["low"]
    volume = df["volume"]

    # Trend filter: long-term EMA regime
    ema_fast = close.ewm(span=48, adjust=False).mean()
    ema_slow = close.ewm(span=200, adjust=False).mean()
    trend_up = (ema_fast > ema_slow) & (close > ema_slow)

    # Breakout: close above prior N-bar high (shifted to avoid lookahead)
    breakout_high = high.rolling(24).max().shift(1)
    breakout = close > breakout_high

    # Momentum confirmation via RSI
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    rsi = rsi.fillna(50)
    mom_ok = rsi > 55

    # Volume confirmation
    vol_ok = volume > volume.rolling(48).mean()

    # Volatility filter using ATR
    tr = pd.concat(
        [high - low, (high - close.shift(1)).abs(), (low - close.shift(1)).abs()],
        axis=1,
    ).max(axis=1)
    atr = tr.ewm(alpha=1 / 14, adjust=False).mean()

    # Exit conditions
    exit_low = low.rolling(12).min().shift(1)
    exit_break = close < exit_low
    exit_trend = close < ema_fast
    trail_stop_level = close.rolling(24).max() - 3.0 * atr
    exit_trail = close < trail_stop_level

    entry = (trend_up & breakout & mom_ok & vol_ok).fillna(False).values
    exit_ = (exit_break | exit_trend | exit_trail | ~trend_up).fillna(True).values

    # Stateful position: enter on entry, hold until exit
    n = len(df)
    pos = np.zeros(n, dtype=np.int8)
    state = 0
    for i in range(n):
        if state == 0:
            if entry[i]:
                state = 1
        else:
            if exit_[i]:
                state = 0
        pos[i] = state

    signal = pd.Series(pos, index=df.index)

    # Shift by one bar so the signal is acted on at the next bar (no lookahead)
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
