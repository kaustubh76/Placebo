import numpy as np
import pandas as pd


def _rsi(close, period=14):
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    rsi = rsi.where(avg_loss != 0, 100.0)
    return rsi


def _macd(close, fast=12, slow=26, signal=9):
    ema_fast = close.ewm(span=fast, adjust=False, min_periods=fast).mean()
    ema_slow = close.ewm(span=slow, adjust=False, min_periods=slow).mean()
    macd = ema_fast - ema_slow
    sig = macd.ewm(span=signal, adjust=False, min_periods=signal).mean()
    hist = macd - sig
    return macd, sig, hist


def generate_signals(df):
    close = df["close"].astype(float)

    rsi = _rsi(close, 14)
    macd, sig, hist = _macd(close, 12, 26, 9)

    # Trend filter: long-term EMA (approx. 8 days on 1h bars)
    trend = close.ewm(span=200, adjust=False, min_periods=200).mean()
    uptrend = close > trend

    # Entry: MACD histogram positive and rising, RSI shows momentum but not overheated
    macd_bull = (hist > 0) & (hist > hist.shift(1))
    rsi_ok = (rsi > 50) & (rsi < 72)
    entry = macd_bull & rsi_ok & uptrend

    # Exit: momentum loss (MACD bearish cross) or RSI overheated / broken down
    exit_ = (hist < 0) | (rsi > 80) | (rsi < 42) | (close < trend)

    # Stateful position: hold from entry until exit
    state = np.zeros(len(close), dtype=np.int8)
    entry_v = entry.fillna(False).to_numpy()
    exit_v = exit_.fillna(False).to_numpy()
    pos = 0
    for i in range(len(close)):
        if pos == 0:
            if entry_v[i]:
                pos = 1
        else:
            if exit_v[i]:
                pos = 0
        state[i] = pos

    signal = pd.Series(state, index=df.index, dtype=int)

    # Shift by one bar to avoid look-ahead: act on the next bar after the signal
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
