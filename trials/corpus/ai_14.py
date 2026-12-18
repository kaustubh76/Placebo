import pandas as pd
import numpy as np


def _rsi(close, n=14):
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(alpha=1.0 / n, adjust=False, min_periods=n).mean()
    avg_loss = loss.ewm(alpha=1.0 / n, adjust=False, min_periods=n).mean()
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
    """
    Trend-following with momentum confirmation, long/flat only.

    Entry (long): 
      - Trend filter: close above 200-period EMA
      - MACD histogram > 0 and rising (momentum turning up)
      - RSI between 50 and 70 (bullish momentum, not overextended)
    Exit (flat):
      - MACD histogram < 0, or RSI > 80 (overheated), or close falls below trend EMA,
      - or trailing stop hit (ATR-based, approximated via highest close since entry)

    Signals are shifted by one bar so that a decision made on bar t's close
    is applied to bar t+1 (no lookahead).
    """
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    rsi = _rsi(close, 14)
    macd, sig, hist = _macd(close, 12, 26, 9)
    trend = close.ewm(span=200, adjust=False, min_periods=200).mean()

    # ATR for trailing stop
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    atr = tr.ewm(alpha=1.0 / 14, adjust=False, min_periods=14).mean()

    entry_cond = (
        (close > trend)
        & (hist > 0)
        & (hist > hist.shift(1))
        & (rsi > 50)
        & (rsi < 70)
    )
    exit_cond = (hist < 0) | (rsi > 80) | (close < trend)

    entry_arr = entry_cond.fillna(False).to_numpy()
    exit_arr = exit_cond.fillna(False).to_numpy()
    close_arr = close.to_numpy()
    atr_arr = atr.to_numpy()

    n = len(df)
    pos = np.zeros(n, dtype=np.int8)
    in_pos = False
    peak = np.nan
    stop_mult = 3.0

    for i in range(n):
        if in_pos:
            peak = max(peak, close_arr[i])
            stopped = (
                not np.isnan(atr_arr[i])
                and close_arr[i] < peak - stop_mult * atr_arr[i]
            )
            if exit_arr[i] or stopped:
                in_pos = False
                peak = np.nan
        else:
            if entry_arr[i]:
                in_pos = True
                peak = close_arr[i]
        pos[i] = 1 if in_pos else 0

    signal = pd.Series(pos, index=df.index, dtype=float)
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
