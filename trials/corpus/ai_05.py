import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Parameters
    bb_len = 20
    bb_std = 2.0
    atr_len = 14
    atr_mult = 2.5
    atr_ma_len = 50
    trend_len = 100
    min_hold = 2

    # Bollinger Bands
    ma = close.rolling(bb_len).mean()
    sd = close.rolling(bb_len).std(ddof=0)
    upper = ma + bb_std * sd
    bandwidth = (upper - (ma - bb_std * sd)) / ma

    # ATR (Wilder)
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    atr = tr.ewm(alpha=1.0 / atr_len, adjust=False, min_periods=atr_len).mean()
    atr_avg = atr.rolling(atr_ma_len).mean()

    # Volatility expansion filter: ATR rising above its average, bandwidth expanding
    vol_expansion = (atr > atr_avg) & (bandwidth > bandwidth.rolling(bb_len).mean())

    # Trend filter
    trend_ok = close > close.rolling(trend_len).mean()

    # Entry: close breaks above upper band with volatility expansion
    entry = (close > upper) & vol_expansion & trend_ok

    # Exit: close falls below middle band or ATR-based trailing stop
    entry_arr = entry.fillna(False).values
    close_arr = close.values
    ma_arr = ma.values
    atr_arr = atr.values

    n = len(df)
    pos = np.zeros(n, dtype=np.int8)
    in_pos = False
    highest = np.nan
    bars_held = 0

    for i in range(n):
        if np.isnan(ma_arr[i]) or np.isnan(atr_arr[i]):
            pos[i] = 0
            continue
        if not in_pos:
            if entry_arr[i]:
                in_pos = True
                highest = close_arr[i]
                bars_held = 0
        else:
            bars_held += 1
            highest = max(highest, close_arr[i])
            stop = highest - atr_mult * atr_arr[i]
            if bars_held >= min_hold and (close_arr[i] < ma_arr[i] or close_arr[i] < stop):
                in_pos = False
        pos[i] = 1 if in_pos else 0

    signal = pd.Series(pos, index=df.index, dtype=int)

    # Shift by one bar so the signal acts on the next bar (avoid look-ahead)
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
