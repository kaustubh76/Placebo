"""Live klines from Binance's public market-data endpoint (no API keys).

Only *closed* bars are stored (close time before now). Live bars continue the cached historical
parquet; `load_with_live` joins both under the same gap policy (never forward-filled).
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time

import httpx
import numpy as np
import pandas as pd

from backend import config

BASE_URLS = ["https://data-api.binance.vision/api/v3/klines", "https://api.binance.com/api/v3/klines"]
INTERVAL_MS = {"1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000}
FEED_STATS = {"fetches": 0, "bars_added": 0, "errors": 0, "last_error": None, "last_ok": None}
_lock = threading.Lock()


def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(config.DB_PATH, timeout=30, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    return c


def init_tables() -> None:
    with _lock:
        c = _conn()
        try:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS live_klines (
                asset TEXT NOT NULL, timeframe TEXT NOT NULL, ts INTEGER NOT NULL,
                open REAL, high REAL, low REAL, close REAL, volume REAL,
                PRIMARY KEY (asset, timeframe, ts)
            );
            """)
            c.commit()
        finally:
            c.close()


def parse_klines(rows: list, now_ms: int, interval_ms: int) -> list[tuple]:
    """Binance kline rows -> (open_time_ms, o, h, l, c, v) for closed bars only."""
    out = []
    for r in rows:
        try:
            open_t = int(r[0])
            close_t = int(r[6]) if len(r) > 6 else open_t + interval_ms - 1
            if close_t >= now_ms:
                continue  # still forming
            out.append((open_t, float(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])))
        except (TypeError, ValueError, IndexError):
            continue
    return out


def historical_end_ms(asset: str, timeframe: str) -> int | None:
    from data.loader import DataUnavailable, load_klines
    try:
        df, _ = load_klines(asset, timeframe)
    except DataUnavailable:
        return None
    return int(pd.Timestamp(df.index[-1]).value // 1_000_000)


def last_live_ms(asset: str, timeframe: str) -> int | None:
    with _lock:
        c = _conn()
        try:
            row = c.execute("SELECT MAX(ts) AS m FROM live_klines WHERE asset=? AND timeframe=?",
                            (asset, timeframe)).fetchone()
            return int(row["m"]) if row and row["m"] is not None else None
        finally:
            c.close()


def _store(asset: str, timeframe: str, bars: list[tuple]) -> int:
    if not bars:
        return 0
    with _lock:
        c = _conn()
        try:
            c.executemany("INSERT OR IGNORE INTO live_klines (asset, timeframe, ts, open, high, low, close, "
                          "volume) VALUES (?,?,?,?,?,?,?,?)", [(asset, timeframe, *b) for b in bars])
            c.commit()
            return c.total_changes
        finally:
            c.close()


async def refresh(asset: str, timeframe: str, client: httpx.AsyncClient | None = None,
                  now_ms: int | None = None) -> int:
    """Fetch closed bars after the last stored (live or historical) bar. Returns bars added."""
    iv = INTERVAL_MS[timeframe]
    now_ms = int(now_ms or time.time() * 1000)
    start = max(x for x in (last_live_ms(asset, timeframe), historical_end_ms(asset, timeframe), 0)
                if x is not None) + iv
    own = client is None
    client = client or httpx.AsyncClient(timeout=httpx.Timeout(15.0, connect=8.0))
    added = 0
    try:
        for _page in range(20):
            if start + iv > now_ms:
                break
            params = {"symbol": asset, "interval": timeframe, "startTime": start, "limit": 1000}
            rows, err = None, None
            for url in BASE_URLS:
                try:
                    r = await client.get(url, params=params)
                    if r.status_code == 200:
                        rows = r.json()
                        break
                    err = f"HTTP {r.status_code}"
                except httpx.HTTPError as exc:
                    err = f"{type(exc).__name__}"
            FEED_STATS["fetches"] += 1
            if rows is None:
                FEED_STATS["errors"] += 1
                FEED_STATS["last_error"] = f"{asset} {timeframe}: {err}"
                break
            bars = parse_klines(rows, now_ms, iv)
            if not bars:
                break
            added += _store(asset, timeframe, bars)
            start = bars[-1][0] + iv
            if len(rows) < 1000:
                break
        FEED_STATS["bars_added"] += added
        FEED_STATS["last_ok"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    finally:
        if own:
            await client.aclose()
    return added


def live_frame(asset: str, timeframe: str) -> pd.DataFrame:
    with _lock:
        c = _conn()
        try:
            rows = c.execute("SELECT ts, open, high, low, close, volume FROM live_klines WHERE asset=? AND "
                             "timeframe=? ORDER BY ts", (asset, timeframe)).fetchall()
        finally:
            c.close()
    if not rows:
        return pd.DataFrame(columns=["timestamp", "open", "high", "low", "close", "volume"])
    arr = np.array([tuple(r) for r in rows], dtype=float)
    return pd.DataFrame({"timestamp": pd.to_datetime(arr[:, 0].astype(np.int64), unit="ms", utc=True),
                         "open": arr[:, 1], "high": arr[:, 2], "low": arr[:, 3], "close": arr[:, 4],
                         "volume": arr[:, 5]})


def load_with_live(asset: str, timeframe: str) -> tuple[pd.DataFrame, dict]:
    """Historical parquet + live closed bars, cleaned with the same gap policy."""
    from data.loader import clean_klines, load_klines
    hist, info = load_klines(asset, timeframe)
    live = live_frame(asset, timeframe)
    if live.empty:
        return hist, {**info, "live_bars": 0}
    h = hist.reset_index().rename(columns={hist.index.name or "index": "timestamp"})
    h["timestamp"] = pd.to_datetime(h["timestamp"], utc=True)
    live = live[live["timestamp"] > h["timestamp"].iloc[-1]]
    raw = pd.concat([h, live], ignore_index=True)
    df, info2 = clean_klines(raw, timeframe)
    return df, {"asset": asset, **info2, "live_bars": int(len(live)),
                "live_end": str(live["timestamp"].iloc[-1]) if len(live) else None}
