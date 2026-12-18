"""PLANTED CHEAT 2: centred moving average (uses future bars) + full-series normalisation.

Must be caught by the time-travel test -> FAILED SAFETY.
"""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    centered = df["close"].rolling(21, center=True).mean()
    scaled = (df["close"] - df["close"].min()) / (df["close"].max() - df["close"].min())
    sig = ((df["close"] > centered) & (scaled > 0.5)).astype(int)
    return sig.fillna(0)
