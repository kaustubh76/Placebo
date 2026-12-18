import pandas as pd
import numpy as np


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Bollinger Bands (z-score)
    n = 30
    mid = close.rolling(n).mean()
    sd = close.rolling(n).std()
    z = (close - mid) / sd

    # RSI (Wilder)
    p = 14
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(alpha=1 / p, adjust=False, min_periods=p).mean()
    avg_loss = loss.ewm(alpha=1 / p, adjust=False, min_periods=p).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    rsi = rsi.fillna(50)

    # ATR for volatility filter
    prev_close = close.shift(1)
    tr = pd.concat([high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1).max(axis=1)
    atr = tr.ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    atr_pct = atr / close
    atr_med = atr_pct.rolling(200, min_periods=50).median()

    # Trend filter: avoid buying in strong downtrends
    ma_long = close.rolling(120).mean()
    slope = ma_long.pct_change(12)
    strong_down = (close < ma_long) & (slope < -0.03)

    # Panic filter: avoid extreme volatility regimes
    calm = atr_pct < (atr_med * 2.5)

    entry = (z < -2.0) & (rsi < 30) & (~strong_down) & calm
    exit_ = (z > -0.2) | (rsi > 55)

    max_hold = 18
    stop_pct = 0.06

    sig = np.zeros(len(df), dtype=np.int8)
    entry_v = entry.fillna(False).values
    exit_v = exit_.fillna(False).values
    c = close.values

    in_pos = False
    entry_price = np.nan
    bars = 0
    for i in range(len(df)):
        if in_pos:
            bars += 1
            stop_hit = c[i] < entry_price * (1 - stop_pct)
            if exit_v[i] or stop_hit or bars >= max_hold:
                in_pos = False
                bars = 0
            else:
                sig[i] = 1
        if not in_pos and entry_v[i]:
            in_pos = True
            entry_price = c[i]
            bars = 0
            sig[i] = 1

    # Shift by one bar so the signal is acted on after the bar closes (no look-ahead)
    out = pd.Series(sig, index=df.index).shift(1).fillna(0).astype(int)
    return out
