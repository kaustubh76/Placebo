"""MACD signal-line crossover (classic public description: Investopedia MACD)."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    ema12 = df["close"].ewm(span=12, adjust=False).mean()
    ema26 = df["close"].ewm(span=26, adjust=False).mean()
    macd = ema12 - ema26
    signal = macd.ewm(span=9, adjust=False).mean()
    return (macd > signal).astype(int)
