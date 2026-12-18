import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Bollinger z-score (20 bars ~ 3.3 days on 4h)
    n = 20
    ma = close.rolling(n).mean()
    sd = close.rolling(n).std(ddof=0)
    z = (close - ma) / sd.replace(0, np.nan)

    # RSI (14) using Wilder smoothing
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_gain = gain.ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    avg_loss = loss.ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    rsi = rsi.fillna(50)

    # Trend filter: avoid catching falling knives in strong downtrends
    ma_long = close.rolling(100).mean()
    slope = ma_long.diff(10) / ma_long
    trend_ok = slope > -0.03

    # Volatility filter via ATR relative to price
    tr = pd.concat(
        [high - low, (high - close.shift()).abs(), (low - close.shift()).abs()], axis=1
    ).max(axis=1)
    atr_pct = tr.rolling(14).mean() / close
    vol_ok = atr_pct < atr_pct.rolling(200, min_periods=50).quantile(0.95)

    entry = (z < -2.0) & (rsi < 35) & trend_ok & vol_ok
    exit_ = (z > -0.2) | (rsi > 55)

    # Stateful position with stop and max holding time
    pos = np.zeros(len(df), dtype=int)
    entry_v = entry.fillna(False).values
    exit_v = exit_.fillna(False).values
    c = close.values
    in_pos = False
    entry_price = np.nan
    bars_held = 0
    max_hold = 18  # ~3 days
    stop = 0.06

    for i in range(len(df)):
        if in_pos:
            bars_held += 1
            stopped = c[i] < entry_price * (1 - stop)
            if exit_v[i] or stopped or bars_held >= max_hold:
                in_pos = False
                bars_held = 0
            else:
                pos[i] = 1
        if not in_pos and entry_v[i]:
            in_pos = True
            entry_price = c[i]
            bars_held = 0
            pos[i] = 1

    sig = pd.Series(pos, index=df.index)
    # Shift by one bar to avoid lookahead: act on next bar after signal
    sig = sig.shift(1).fillna(0).astype(int)
    return sig
