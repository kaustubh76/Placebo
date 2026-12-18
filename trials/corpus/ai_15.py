import numpy as np
import pandas as pd


def generate_signals(df: pd.DataFrame,
                     bb_window: int = 20,
                     bb_std: float = 2.0,
                     atr_window: int = 14,
                     atr_ma_window: int = 50,
                     atr_expansion: float = 1.0,
                     atr_stop_mult: float = 2.5,
                     trend_window: int = 200) -> pd.Series:
    """
    Volatility breakout (long-only, 0/1) using Bollinger Bands and ATR.

    Entry (evaluated on bar close, position taken on the next bar):
      - close breaks above the upper Bollinger Band
      - ATR is expanding (ATR > atr_expansion * its rolling mean)
      - close is above long-term trend MA (regime filter)
    Exit:
      - close falls below the Bollinger midline, or
      - close falls below a trailing ATR stop (highest close since entry - k*ATR)

    Signals are shifted by one bar to avoid look-ahead bias.
    """
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Bollinger Bands
    mid = close.rolling(bb_window).mean()
    sd = close.rolling(bb_window).std(ddof=0)
    upper = mid + bb_std * sd

    # ATR (Wilder smoothing)
    prev_close = close.shift(1)
    tr = pd.concat([
        high - low,
        (high - prev_close).abs(),
        (low - prev_close).abs(),
    ], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1.0 / atr_window, adjust=False, min_periods=atr_window).mean()
    atr_ma = atr.rolling(atr_ma_window).mean()

    trend = close.rolling(trend_window).mean()

    entry = (
        (close > upper)
        & (atr > atr_expansion * atr_ma)
        & (close > trend)
    )

    c = close.values
    a = atr.values
    m = mid.values
    ent = entry.values

    n = len(df)
    pos = np.zeros(n, dtype=np.int8)
    in_pos = False
    peak = np.nan

    for i in range(n):
        if np.isnan(a[i]) or np.isnan(m[i]):
            pos[i] = 0
            continue
        if not in_pos:
            if ent[i]:
                in_pos = True
                peak = c[i]
        else:
            peak = max(peak, c[i])
            stop = peak - atr_stop_mult * a[i]
            if c[i] < m[i] or c[i] < stop:
                in_pos = False
                peak = np.nan
        pos[i] = 1 if in_pos else 0

    signal = pd.Series(pos, index=df.index, dtype=float)
    # Act on the next bar to avoid look-ahead
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
