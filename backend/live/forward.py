"""Paper forward trials ("Phase IV"): the trial's exact rules, run on bars that did not exist when
the trial was run. No orders are placed anywhere; this is a test, not a recommendation.

Each run starts right after the last bar the trial saw. Every update recomputes the strategy on the
full history + live closed bars (all features are causal), and compares the forward result with what
the backtest promised: a bootstrap band from the strategy's own pre-forward daily returns.
"""
from __future__ import annotations

import asyncio
import json
import math
import sqlite3
import threading
import time
import uuid

import numpy as np
import pandas as pd

from backend import config
from backend.dsl.compile import compile_signals
from backend.engine.backtest import backtest
from backend.live.feed import load_with_live, refresh
from backend.stats.dosage import bootstrap_indices
from backend.stats.rank import sharpe

FORWARD_STATS = {"updates": 0, "errors": 0, "last_error": None, "last_run": None}
_lock = threading.Lock()


def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(config.DB_PATH, timeout=30, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    return c


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def init_tables() -> None:
    with _lock:
        c = _conn()
        try:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS forward_runs (
                id TEXT PRIMARY KEY, trial_id TEXT UNIQUE NOT NULL, asset TEXT NOT NULL,
                timeframe TEXT NOT NULL, strategy_json TEXT NOT NULL, fee_bps REAL NOT NULL,
                slippage_bps REAL NOT NULL, start_ts TEXT NOT NULL, enrolled_at TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'active', last_update TEXT, snapshot_json TEXT,
                verdict TEXT, diagnosis TEXT, title TEXT
            );
            """)
            c.commit()
        finally:
            c.close()


def _row(r: sqlite3.Row | None) -> dict | None:
    if r is None:
        return None
    d = dict(r)
    d["snapshot"] = json.loads(d["snapshot_json"]) if d.get("snapshot_json") else None
    d.pop("snapshot_json", None)
    return d


def get_run(run_id: str) -> dict | None:
    with _lock:
        c = _conn()
        try:
            return _row(c.execute("SELECT * FROM forward_runs WHERE id=?", (run_id,)).fetchone())
        finally:
            c.close()


def run_for_trial(trial_id: str) -> dict | None:
    with _lock:
        c = _conn()
        try:
            return _row(c.execute("SELECT * FROM forward_runs WHERE trial_id=?", (trial_id,)).fetchone())
        finally:
            c.close()


def list_runs(active_only: bool = False) -> list[dict]:
    with _lock:
        c = _conn()
        try:
            q = "SELECT * FROM forward_runs" + (" WHERE status='active'" if active_only else "") + \
                " ORDER BY enrolled_at DESC"
            return [_row(r) for r in c.execute(q).fetchall()]
        finally:
            c.close()


def enroll(trial: dict) -> dict:
    """Create (or return) the forward run for a finished trial with a strategy."""
    existing = run_for_trial(trial["id"])
    if existing:
        return existing
    rep = trial.get("report") or {}
    strategy = (rep.get("translation") or {}).get("strategy")
    data = rep.get("data") or {}
    if not strategy or not data.get("range_end"):
        raise ValueError("the trial has no strategy or data range to continue from")
    inp = rep.get("input") or {}
    v = rep.get("verdict") or {}
    diag = rep.get("diagnosis") or v.get("diagnosis") or {}
    run_id = "fw" + uuid.uuid4().hex[:10]
    with _lock:
        c = _conn()
        try:
            c.execute("INSERT INTO forward_runs (id, trial_id, asset, timeframe, strategy_json, fee_bps, "
                      "slippage_bps, start_ts, enrolled_at, status, verdict, diagnosis, title) "
                      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                      (run_id, trial["id"], trial["asset"], trial["timeframe"], json.dumps(strategy),
                       float(inp.get("fee_bps", config.DEFAULT_FEE_BPS)),
                       float(inp.get("slippage_bps", config.DEFAULT_SLIPPAGE_BPS)),
                       str(data["range_end"]), _now(), "active", v.get("code"), diag.get("code"),
                       diag.get("title")))
            c.commit()
        finally:
            c.close()
    return get_run(run_id)


def save_snapshot(run_id: str, snap: dict) -> None:
    with _lock:
        c = _conn()
        try:
            c.execute("UPDATE forward_runs SET snapshot_json=?, last_update=? WHERE id=?",
                      (json.dumps(snap, default=str), _now(), run_id))
            c.commit()
        finally:
            c.close()


def _r(x, nd=4):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return round(v, nd) if math.isfinite(v) else None


def compute_snapshot(run: dict, df: pd.DataFrame | None = None, now: pd.Timestamp | None = None) -> dict:
    """Pure: forward performance of the run on `df` (historical + live bars)."""
    if df is None:
        df, _info = load_with_live(run["asset"], run["timeframe"])
    strategy = json.loads(run["strategy_json"]) if isinstance(run.get("strategy_json"), str) \
        else run["strategy"]
    fee, slip = float(run["fee_bps"]), float(run["slippage_bps"])
    slip = float((strategy.get("execution") or {}).get("slippage_bps", slip))
    direction = strategy.get("direction", "long_only")
    fraction = float((strategy.get("sizing") or {}).get("fraction", 1.0))
    sig = compile_signals(df, strategy, slippage_bps=slip)
    res = backtest(df, sig, fee, slip, direction=direction, fraction=fraction)
    idx = pd.DatetimeIndex(df.index)
    start = pd.Timestamp(run["start_ts"])
    start = start.tz_localize("UTC") if start.tzinfo is None else start.tz_convert("UTC")
    k = int(idx.searchsorted(start, side="right"))
    base = {"asof": str(idx[-1]), "start": str(start), "bars_forward": int(max(0, len(df) - k)),
            "position": "LONG" if sig[-1] > 0 else ("SHORT" if sig[-1] < 0 else "FLAT"),
            "computed_at": _now()}
    if k >= len(df) or k == 0:
        base.update({"status": "WAITING", "status_note": "no closed bars after the trial's data yet"})
        return base
    eq = res.equity
    fwd = eq[k:] / eq[k - 1]
    closes = df["close"].to_numpy(dtype=float)
    bh = closes[k:] / closes[k - 1]
    days = (idx[-1] - idx[k - 1]).total_seconds() / 86400.0
    # current state: since when has the rule said the same thing?
    changes = np.flatnonzero(np.diff(sig.astype(np.int16)) != 0)
    since_bar = int(changes[-1] + 1) if len(changes) else 0
    last_trade = res.trades[-1] if res.trades else None
    open_trade = last_trade if (last_trade and last_trade.get("open_at_end")) else None
    fwd_trades = [t for t in res.trades if t["exit_bar"] >= k]
    trades_out = []
    for t in fwd_trades[-20:]:
        trades_out.append({
            "entry": str(idx[min(t["entry_bar"], len(idx) - 1)]), "exit": None if t.get("open_at_end")
            else str(idx[min(t["exit_bar"], len(idx) - 1)]),
            "entry_price": _r(t["entry_price"], 2), "exit_price": _r(t["exit_price"], 2),
            "return_pct": _r(t["return_pct"], 3), "open": bool(t.get("open_at_end")),
            "carried_in": bool(t["entry_bar"] < k)})
    # what the backtest promised: bootstrap of the strategy's pre-forward daily returns
    daily = res.daily_returns
    pre = daily[daily.index < start.normalize()].to_numpy(dtype=float)
    post = daily[daily.index > start.normalize()]
    horizon = max(1, int(round(days)))
    band = None
    pct = None
    if len(pre) >= 60:
        rng = np.random.default_rng([4242, horizon])
        bi = bootstrap_indices(len(pre), horizon, 1000, rng)
        cum = np.cumprod(1.0 + pre[bi], axis=1)
        final = cum[:, -1] - 1.0
        actual = float(fwd[-1] - 1.0)
        pct = float(np.mean(final < actual))
        cols = np.unique(np.linspace(0, horizon - 1, min(horizon, 60)).round().astype(int))
        band = {"day": [int(c) + 1 for c in cols],
                "p5": [_r(x) for x in np.percentile(cum[:, cols], 5, axis=0)],
                "p50": [_r(x) for x in np.percentile(cum[:, cols], 50, axis=0)],
                "p95": [_r(x) for x in np.percentile(cum[:, cols], 95, axis=0)],
                "final_p5": _r(np.percentile(final, 5)), "final_p50": _r(np.percentile(final, 50)),
                "final_p95": _r(np.percentile(final, 95))}
    if days < 3 or pct is None:
        status, note = "TOO EARLY", "fewer than 3 days of forward data"
    elif pct < 0.05:
        status, note = "DRIFT ALERT", "forward result is worse than the backtest's 1-in-20 worst case"
    elif pct > 0.95:
        status, note = "AHEAD OF BACKTEST", "forward result beats the backtest's 1-in-20 best case"
    else:
        status, note = "WITHIN EXPECTATIONS", "forward result is inside the backtest's 90% range"
    sel = np.unique(np.linspace(0, len(fwd) - 1, min(len(fwd), 200)).round().astype(int))
    base.update({
        "status": status, "status_note": note, "percentile_vs_backtest": _r(pct),
        "days": _r(days, 2), "forward_return": _r(fwd[-1] - 1.0), "bh_return": _r(bh[-1] - 1.0),
        "forward_sharpe": _r(sharpe(post)) if len(post) >= 7 else None,
        "max_drawdown": _r(float((fwd / np.maximum.accumulate(fwd) - 1.0).min())),
        "exposure": _r(float(np.mean(sig[k - 1:-1] != 0))) if len(sig) > k else None,
        "since": str(idx[min(since_bar, len(idx) - 1)]),
        "open_trade": None if not open_trade else {
            "entry": str(idx[min(open_trade["entry_bar"], len(idx) - 1)]),
            "entry_price": _r(open_trade["entry_price"], 2),
            "unrealised_pct": _r((closes[-1] / open_trade["entry_price"] - 1.0) * 100.0, 3)},
        "last_close": _r(closes[-1], 2), "trades": trades_out, "n_trades": len(fwd_trades),
        "curve": {"t": [str(idx[k + i]) for i in sel], "strategy": [_r(fwd[i], 5) for i in sel],
                  "buy_hold": [_r(bh[i], 5) for i in sel]},
        "band": band,
    })
    return base


async def update_market(asset: str, timeframe: str, pool=None, force: bool = False) -> int:
    """Pull new closed bars for one market and refresh every active run on it."""
    added = await refresh(asset, timeframe)
    runs = [r for r in list_runs(active_only=True) if r["asset"] == asset and r["timeframe"] == timeframe]
    loop = asyncio.get_running_loop()
    for run in runs:
        if not (force or added or run.get("snapshot") is None):
            continue
        try:
            snap = await loop.run_in_executor(pool, compute_snapshot, run)
            save_snapshot(run["id"], snap)
            FORWARD_STATS["updates"] += 1
        except Exception as exc:  # noqa: BLE001
            FORWARD_STATS["errors"] += 1
            FORWARD_STATS["last_error"] = f"{run['id']}: {type(exc).__name__}: {exc}"[:300]
    FORWARD_STATS["last_run"] = _now()
    return added


async def forward_loop(pool=None, interval_s: float = 60.0) -> None:
    while True:
        try:
            markets = {(r["asset"], r["timeframe"]) for r in list_runs(active_only=True)}
            for asset, tf in sorted(markets):
                await update_market(asset, tf, pool)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            FORWARD_STATS["errors"] += 1
            FORWARD_STATS["last_error"] = f"loop: {type(exc).__name__}: {exc}"[:300]
        await asyncio.sleep(interval_s)
