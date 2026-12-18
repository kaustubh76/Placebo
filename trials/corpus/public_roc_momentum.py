"""Rate-of-change momentum (classic public description: 60-bar ROC > 0 with 200-SMA filter)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    roc = df["close"].pct_change(60)
    sma = df["close"].rolling(200).mean()
    return ((roc > 0) & (df["close"] > sma)).astype(int).fillna(0)
