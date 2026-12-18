"""Expected-robust control 2: slow trend following (SMA 50/200)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    fast = df["close"].rolling(50).mean()
    slow = df["close"].rolling(200).mean()
    return (fast > slow).astype(int).fillna(0)
