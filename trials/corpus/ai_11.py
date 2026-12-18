import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    volume = df["volume"].astype(float)

    # Trend filter: long-term EMA regime
    ema_fast = close.ewm(span=48, adjust=False).mean()
    ema_slow = close.ewm(span=200, adjust=False).mean()
    trend_up = (ema_fast > ema_slow) & (close > ema_slow)

    # Breakout: close above prior N-bar Donchian high
    don_high = high.rolling(55).max().shift(1)
    don_exit = low.rolling(20).min().shift(1)
    breakout = close > don_high

    # Momentum filter via RSI
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    rsi = rsi.fillna(50)
    mom_ok = rsi > 55

    # Volume confirmation
    vol_ok = volume > volume.rolling(48).mean()

    # Volatility filter: avoid dead markets
    tr = pd.concat(
        [high - low, (high - close.shift()).abs(), (low - close.shift()).abs()], axis=1
    ).max(axis=1)
    atr = tr.ewm(alpha=1 / 14, adjust=False).mean()
    vol_regime = (atr / close) > (atr / close).rolling(200).median()

    entry = (breakout & trend_up & mom_ok & vol_ok & vol_regime).fillna(False)
    exit_ = ((close < don_exit) | (ema_fast < ema_slow)).fillna(False)

    # Stateful position: enter on entry, hold until exit
    pos = np.zeros(len(df), dtype=np.int8)
    state = 0
    entry_v = entry.values
    exit_v = exit_.values
    for i in range(len(df)):
        if state == 0 and entry_v[i]:
            state = 1
        elif state == 1 and exit_v[i]:
            state = 0
        pos[i] = state

    # Shift by one bar to avoid lookahead: act on next bar after signal
    signal = pd.Series(pos, index=df.index).shift(1).fillna(0).astype(int)
    return signal
