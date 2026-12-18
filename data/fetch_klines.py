"""Download Binance public spot klines (data.binance.vision) into local parquet.

Usage: python data/fetch_klines.py [--force]
Universe: BTCUSDT, ETHUSDT, SOLUSDT x 1h, 4h, 1d, 2019-01 .. latest published monthly.
No API keys. Re-run is incremental (monthly zips cached in data/raw/).
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import io
import sys
import time
import urllib.request
import zipfile
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw"
OUT = ROOT / "klines"
BASE = "https://data.binance.vision/data/spot/monthly/klines"

SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
TIMEFRAMES = ["1h", "4h", "1d"]
START = (2019, 1)
# latest complete month verified available on data.binance.vision
END = (2026, 11)

COLS = ["open_time", "open", "high", "low", "close", "volume", "close_time",
        "quote_volume", "trades", "taker_buy_base", "taker_buy_quote", "ignore"]


def months(start: tuple[int, int], end: tuple[int, int]):
    y, m = start
    while (y, m) <= end:
        yield y, m
        m += 1
        if m == 13:
            y, m = y + 1, 1


def fetch_month(symbol: str, tf: str, y: int, m: int, force: bool = False) -> Path | None:
    name = f"{symbol}-{tf}-{y:04d}-{m:02d}.zip"
    path = RAW / name
    if path.exists() and not force and path.stat().st_size > 100:
        return path
    url = f"{BASE}/{symbol}/{tf}/{name}"
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                data = r.read()
            path.write_bytes(data)
            return path
        except Exception as exc:  # noqa: BLE001
            if getattr(exc, "code", None) == 404:
                return None
            if attempt == 2:
                print(f"  FAILED {name}: {exc}", file=sys.stderr)
                return None
            time.sleep(1.5 * (attempt + 1))
    return None


def parse_zip(path: Path) -> pd.DataFrame:
    with zipfile.ZipFile(path) as z:
        names = [n for n in z.namelist() if n.endswith(".csv")]
        raw = z.read(names[0])
    first = raw.split(b"\n", 1)[0]
    has_header = b"open_time" in first
    df = pd.read_csv(io.BytesIO(raw), header=0 if has_header else None)
    if not has_header:
        df.columns = COLS[: df.shape[1]]
    return df


def build(symbol: str, tf: str, force: bool = False) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    RAW.mkdir(parents=True, exist_ok=True)
    mlist = list(months(START, END))
    paths: list[Path] = []
    with cf.ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(fetch_month, symbol, tf, y, m, force) for y, m in mlist]
        for f in futs:
            p = f.result()
            if p is not None:
                paths.append(p)
    frames = [parse_zip(p) for p in sorted(paths)]
    df = pd.concat(frames, ignore_index=True)
    # timestamps: ms or us depending on file vintage (mixed across months -> per-row)
    ts = df["open_time"].astype("int64")
    ts = ts.where(ts < 10**14, ts // 1000)
    dt = pd.to_datetime(ts, unit="ms", utc=True)
    out = pd.DataFrame({
        "timestamp": dt,
        "open": pd.to_numeric(df["open"], errors="coerce"),
        "high": pd.to_numeric(df["high"], errors="coerce"),
        "low": pd.to_numeric(df["low"], errors="coerce"),
        "close": pd.to_numeric(df["close"], errors="coerce"),
        "volume": pd.to_numeric(df["volume"], errors="coerce"),
    })
    out = out.dropna().drop_duplicates("timestamp").sort_values("timestamp").reset_index(drop=True)
    target = OUT / f"{symbol}_{tf}.parquet"
    out.to_parquet(target, index=False)
    expected = {"1h": pd.Timedelta(hours=1), "4h": pd.Timedelta(hours=4), "1d": pd.Timedelta(days=1)}[tf]
    gaps = int((out["timestamp"].diff().dropna() > expected).sum())
    print(f"{symbol} {tf}: rows={len(out)} range={out.timestamp.min()} .. {out.timestamp.max()} gaps={gaps}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--symbols", nargs="*", default=SYMBOLS)
    ap.add_argument("--timeframes", nargs="*", default=TIMEFRAMES)
    args = ap.parse_args()
    for s in args.symbols:
        for tf in args.timeframes:
            build(s, tf, args.force)


if __name__ == "__main__":
    main()
