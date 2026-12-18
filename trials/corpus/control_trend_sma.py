"""Expected-robust control: long-horizon trend following (SMA 20/100 crossover).

generate_signals(df) -> pd.Series of 0/1 aligned to df.index.
"""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    fast = df["close"].rolling(20).mean()
    slow = df["close"].rolling(100).mean()
    sig = (fast > slow).astype(int)
    return sig.fillna(0)
