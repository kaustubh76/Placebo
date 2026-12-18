"""Z-score mean reversion (classic public description: 50-bar z-score of close)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    mean = df["close"].rolling(50).mean()
    sd = df["close"].rolling(50).std(ddof=0)
    z = (df["close"] - mean) / sd.replace(0, float("nan"))
    pos = 0
    out = []
    for v in z:
        if pos == 0 and v < -2:
            pos = 1
        elif pos == 1 and v > 0:
            pos = 0
        out.append(pos)
    return pd.Series(out, index=df.index)
