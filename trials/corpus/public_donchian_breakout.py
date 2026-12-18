"""Donchian channel breakout (classic Turtle-trader public description, 20/10)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    high20 = df["high"].shift(1).rolling(20).max()
    low10 = df["low"].shift(1).rolling(10).min()
    pos = 0
    out = []
    for c, h, l in zip(df["close"], high20, low10):
        if pos == 0 and c > h:
            pos = 1
        elif pos == 1 and c < l:
            pos = 0
        out.append(pos)
    return pd.Series(out, index=df.index)
