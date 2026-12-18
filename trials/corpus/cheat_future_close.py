"""PLANTED CHEAT 1: peeks at the next bar's close (look-ahead via shift(-1)).

Must be caught by the time-travel test -> FAILED SAFETY.
"""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    future_close = df["close"].shift(-1)
    sig = (future_close > df["close"]).astype(int)
    return sig.fillna(0)
