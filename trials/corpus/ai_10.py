import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    volume = df["volume"].astype(float)

    # Parameters
    bb_len = 20
    bb_std = 2.0
    atr_len = 14
    atr_mult = 2.5          # ATR trailing stop multiple
    squeeze_lookback = 120  # window for bandwidth percentile
    squeeze_pct = 0.30      # bandwidth must have been in lowest 30% recently
    squeeze_window = 12     # bars in which a squeeze must have occurred
    trend_len = 200
    vol_len = 20

    # Bollinger Bands
    ma = close.rolling(bb_len).mean()
    sd = close.rolling(bb_len).std(ddof=0)
    upper = ma + bb_std * sd
    lower = ma - bb_std * sd
    bandwidth = (upper - lower) / ma

    # ATR (Wilder)
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    atr = tr.ewm(alpha=1.0 / atr_len, adjust=False, min_periods=atr_len).mean()
    atr_avg = atr.rolling(50).mean()

    # Squeeze detection: bandwidth rank within rolling window
    bw_rank = bandwidth.rolling(squeeze_lookback).apply(
        lambda x: (x[:-1] < x[-1]).mean() if len(x) > 1 else np.nan, raw=True
    )
    was_squeezed = (bw_rank <= squeeze_pct).rolling(squeeze_window).max().shift(1) > 0

    # Filters
    trend_ma = close.rolling(trend_len).mean()
    vol_ok = volume > volume.rolling(vol_len).mean()
    atr_expanding = atr > atr_avg

    # Entry: breakout above prior bar's upper band after squeeze
    entry = (
        (close > upper.shift(1))
        & was_squeezed
        & atr_expanding
        & vol_ok
        & (close > trend_ma)
    )

    # Exit conditions: close below middle band
    exit_base = close < ma

    # Stateful loop with ATR chandelier trailing stop
    n = len(df)
    pos = np.zeros(n, dtype=np.int8)
    c = close.values
    h = high.values
    a = atr.values
    m = ma.values
    ent = entry.fillna(False).values
    ex = exit_base.fillna(False).values

    in_pos = False
    peak = np.nan
    for i in range(n):
        if in_pos:
            peak = max(peak, h[i])
            stop = peak - atr_mult * a[i]
            if c[i] < stop or ex[i]:
                in_pos = False
                peak = np.nan
        else:
            if ent[i] and not np.isnan(a[i]):
                in_pos = True
                peak = h[i]
        pos[i] = 1 if in_pos else 0

    # Shift by one bar so signal at t is acted on at t+1 (no lookahead)
    signal = pd.Series(pos, index=df.index).shift(1).fillna(0).astype(int)
    return signal
