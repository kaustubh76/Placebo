"""Volume-confirmed trend (classic public description: 20/50 SMA + volume above 20-bar mean)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    fast = df["close"].rolling(20).mean()
    slow = df["close"].rolling(50).mean()
    vol_ma = df["volume"].rolling(20).mean()
    entry = (fast > slow) & (df["volume"] > vol_ma)
    exit_ = fast < slow
    pos = 0
    out = []
    for e, x in zip(entry, exit_):
        if pos == 0 and bool(e):
            pos = 1
        elif pos == 1 and bool(x):
            pos = 0
        out.append(pos)
    return pd.Series(out, index=df.index)
