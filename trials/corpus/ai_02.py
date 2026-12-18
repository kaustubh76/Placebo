import numpy as np
import pandas as pd


def generate_signals(df):
    close = df["close"].astype(float)
    high = df["high"].astype(float)
    low = df["low"].astype(float)

    # Parameters (4h bars)
    bb_n = 30
    bb_k = 2.0
    rsi_n = 14
    trend_n = 200
    exit_z = 0.0
    stop_pct = 0.06
    max_hold = 30

    # Bollinger z-score
    ma = close.rolling(bb_n).mean()
    sd = close.rolling(bb_n).std()
    z = (close - ma) / sd.replace(0, np.nan)

    # RSI (Wilder)
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    avg_g = gain.ewm(alpha=1 / rsi_n, adjust=False, min_periods=rsi_n).mean()
    avg_l = loss.ewm(alpha=1 / rsi_n, adjust=False, min_periods=rsi_n).mean()
    rs = avg_g / avg_l.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)

    # Volatility regime filter: avoid extremely high-vol breakdowns
    tr = pd.concat([
        high - low,
        (high - close.shift()).abs(),
        (low - close.shift()).abs(),
    ], axis=1).max(axis=1)
    atr_pct = tr.rolling(14).mean() / close
    atr_med = atr_pct.rolling(trend_n).median()
    vol_ok = atr_pct < 2.0 * atr_med

    # Long-term trend filter: don't catch knives far below long MA
    slow = close.rolling(trend_n).mean()
    not_crash = close > slow * 0.85

    entry = (z < -bb_k) & (rsi < 35) & vol_ok & not_crash
    exit_cond = z >= exit_z

    entry_v = entry.fillna(False).values
    exit_v = exit_cond.fillna(False).values
    close_v = close.values

    n = len(df)
    pos = np.zeros(n, dtype=np.int8)
    in_pos = False
    entry_price = 0.0
    held = 0

    # Signal at bar t is computed from data up to close of t; shift later to avoid lookahead
    raw = np.zeros(n, dtype=np.int8)
    for i in range(n):
        if in_pos:
            held += 1
            if (
                exit_v[i]
                or held >= max_hold
                or close_v[i] <= entry_price * (1 - stop_pct)
            ):
                in_pos = False
                held = 0
        if not in_pos and entry_v[i]:
            in_pos = True
            entry_price = close_v[i]
            held = 0
        raw[i] = 1 if in_pos else 0

    signal = pd.Series(raw, index=df.index)
    # Execute on next bar to avoid lookahead
    signal = signal.shift(1).fillna(0).astype(int)
    return signal
