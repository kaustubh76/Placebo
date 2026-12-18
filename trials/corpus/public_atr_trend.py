"""ATR trailing-stop trend (classic public description: Chandelier Exit)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    high, low, close = df["high"], df["low"], df["close"]
    tr = pd.concat([high - low, (high - close.shift(1)).abs(), (low - close.shift(1)).abs()], axis=1).max(axis=1)
    atr = tr.rolling(14).mean()
    fast = close.rolling(20).mean()
    slow = close.rolling(100).mean()
    pos = 0
    peak = 0.0
    out = []
    for c, f, s, a in zip(close, fast, slow, atr):
        if pos == 0 and f > s and pd.notna(a):
            pos = 1
            peak = c
        elif pos == 1:
            peak = max(peak, c)
            if c < peak - 3 * a:
                pos = 0
        out.append(pos)
    return pd.Series(out, index=df.index)
