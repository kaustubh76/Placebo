"""Load cached klines with integrity checks. Prices are never forward-filled.

Gap policy (PROTOCOL.md v2): exchange-maintenance gaps of up to MAX_GAP_BARS[timeframe] missing
bars are kept as-is -- the rows on either side simply become consecutive, nothing is invented.
Only a larger gap splits the series, in which case the largest contiguous segment is used and
the dropped ranges are reported.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

import pandas as pd

from backend.config import KLINES_DIR, MAX_GAP_BARS

_EXPECTED = {"1h": pd.Timedelta(hours=1), "4h": pd.Timedelta(hours=4), "1d": pd.Timedelta(days=1)}


class DataUnavailable(RuntimeError):
    pass


def clean_klines(raw: pd.DataFrame, timeframe: str) -> tuple[pd.DataFrame, dict]:
    """Apply the integrity checks + gap policy to a raw kline frame with a `timestamp` column."""
    n_orig = len(raw)
    raw = raw.dropna(subset=["open", "high", "low", "close"]).drop_duplicates("timestamp")
    duplicates_dropped = int(n_orig - len(raw))
    raw = raw.sort_values("timestamp").reset_index(drop=True)
    raw["timestamp"] = pd.to_datetime(raw["timestamp"], utc=True)
    step = _EXPECTED[timeframe]
    max_gap = int(MAX_GAP_BARS.get(timeframe, 0))
    diffs = raw["timestamp"].diff()
    missing = ((diffs / step).round() - 1).fillna(0).clip(lower=0).astype(int)
    split_idx = list(missing.index[missing > max_gap])
    dropped_ranges: list[dict] = []
    if split_idx:
        bounds = [0] + split_idx + [len(raw)]
        segs = [(bounds[i], bounds[i + 1]) for i in range(len(bounds) - 1)]
        best = max(segs, key=lambda ab: ab[1] - ab[0])
        for a, b in segs:
            if (a, b) != best:
                dropped_ranges.append({
                    "start": str(raw["timestamp"].iloc[a]), "end": str(raw["timestamp"].iloc[b - 1]),
                    "bars": int(b - a),
                })
        raw = raw.iloc[best[0]:best[1]].reset_index(drop=True)
        missing = missing.iloc[best[0]:best[1]].reset_index(drop=True)
        if len(missing):
            missing.iloc[0] = 0
    small = missing[missing > 0]
    df = raw.set_index("timestamp")[["open", "high", "low", "close", "volume"]].astype(float)
    info = {
        "timeframe": timeframe,
        "bars": int(len(df)),
        "range_start": str(df.index[0]) if len(df) else None,
        "range_end": str(df.index[-1]) if len(df) else None,
        "gaps_found": int(len(small) + len(split_idx)),
        "gaps_kept": int(len(small)),
        "missing_bars": int(small.sum()) if len(small) else 0,
        "max_gap_bars": int(small.max()) if len(small) else 0,
        "gap_policy": (f"gaps of up to {max_gap} missing bars are kept as-is (no forward-fill); "
                       "larger gaps split the series and the largest segment is used"),
        "dropped_ranges": len(dropped_ranges),
        "dropped_bars": int(sum(d["bars"] for d in dropped_ranges)),
        "dropped_first": dropped_ranges[0]["start"] if dropped_ranges else None,
        "dropped_last": dropped_ranges[-1]["end"] if dropped_ranges else None,
        "duplicates_dropped": duplicates_dropped,
    }
    return df, info


@lru_cache(maxsize=16)
def _load_cached(path_str: str, mtime_ns: int, asset: str, timeframe: str) -> tuple[pd.DataFrame, dict]:
    raw = pd.read_parquet(path_str)
    df, info = clean_klines(raw, timeframe)
    return df, {"asset": asset, **info}


def load_klines(asset: str, timeframe: str) -> tuple[pd.DataFrame, dict]:
    """Return (df, info). df has UTC DatetimeIndex + open/high/low/close/volume columns.

    Parsed files are cached per (path, mtime); callers always get their own copy.
    """
    path: Path = KLINES_DIR / f"{asset}_{timeframe}.parquet"
    if not path.exists():
        raise DataUnavailable(f"no cached klines for {asset} {timeframe}; run data/fetch_klines.py")
    df, info = _load_cached(str(path), path.stat().st_mtime_ns, asset, timeframe)
    return df.copy(), dict(info)
