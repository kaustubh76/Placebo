"""Bollinger Band breakout (classic public description: Bollinger Bands, 20/2)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    mid = df["close"].rolling(20).mean()
    sd = df["close"].rolling(20).std(ddof=0)
    upper = mid + 2 * sd
    lower = mid - 2 * sd
    pos = 0
    out = []
    for c, u, l in zip(df["close"], upper, lower):
        if pos == 0 and c > u:
            pos = 1
        elif pos == 1 and c < l:
            pos = 0
        out.append(pos)
    return pd.Series(out, index=df.index)
