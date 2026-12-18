import numpy as np
import pandas as pd


def generate_signals(df):
    close = df['close'].astype(float)
    high = df['high'].astype(float)
    low = df['low'].astype(float)
    volume = df['volume'].astype(float)

    # Trend filter: long-term EMA regime
    ema_fast = close.ewm(span=48, adjust=False).mean()
    ema_slow = close.ewm(span=200, adjust=False).mean()
    trend_up = (ema_fast > ema_slow) & (close > ema_slow)

    # Breakout: close above prior Donchian high
    don_high = high.rolling(55).max().shift(1)
    don_exit = low.rolling(20).min().shift(1)
    breakout = close > don_high

    # Momentum confirmation via RSI
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1/14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1/14, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    rsi = rsi.fillna(50)

    # Volume confirmation
    vol_ok = volume > volume.rolling(48).mean()

    # Volatility filter: avoid dead markets
    tr = pd.concat([high - low,
                    (high - close.shift()).abs(),
                    (low - close.shift()).abs()], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1/14, adjust=False).mean()
    vol_regime = (atr / close) > (atr / close).rolling(200).median()

    entry = (breakout & trend_up & (rsi > 55) & vol_ok & vol_regime).fillna(False).values
    exit_ = ((close < don_exit) | (close < ema_fast) & ~trend_up).fillna(False).values

    # Stateful position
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

    sig = pd.Series(pos, index=df.index)
    # Shift by one bar to avoid look-ahead (act on next bar)
    sig = sig.shift(1).fillna(0).astype(int)
    return sig
