"""RSI mean reversion (classic public description: Wilder RSI; Binance Academy / Investopedia).
Entry when RSI < 30, exit when RSI > 55."""
import pandas as pd


def generate_signals(df: pd.DataFrame) -> pd.Series:
    delta = df["close"].diff()
    gain = delta.clip(lower=0).rolling(14).mean()
    loss = (-delta.clip(upper=0)).rolling(14).mean()
    rs = gain / loss.replace(0, float("nan"))
    rsi = 100 - 100 / (1 + rs)
    pos = 0
    out = []
    for v in rsi:
        if pos == 0 and v < 30:
            pos = 1
        elif pos == 1 and v > 55:
            pos = 0
        out.append(pos)
    return pd.Series(out, index=df.index)
