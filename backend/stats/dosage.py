"""'If I invest $X' -- outcome ranges and position sizing from a strategy's own daily returns.

Method (PROTOCOL.md): a seeded stationary block bootstrap (Politis & Romano; mean block 10 days,
2,000 paths) of the strategy's daily net returns over the chosen horizon, under three scenarios:
  edge_holds   -- the returns as backtested (optimistic: backtests overstate the future)
  edge_is_luck -- the same returns with their mean removed (same risk, no edge)
  buy_hold     -- the underlying asset's daily returns (same bootstrap indices where possible)
Sizing: the largest fraction of capital (0.05-1.00) whose 1-in-20 worst drawdown stays within the
user's limit, under the edge_holds scenario. Not a recommendation.
"""
from __future__ import annotations

import numpy as np

MEAN_BLOCK = 10.0
N_PATHS = 2000


def bootstrap_indices(T: int, horizon: int, n_paths: int, rng: np.random.Generator,
                      mean_block: float = MEAN_BLOCK) -> np.ndarray:
    p = 1.0 / max(mean_block, 1.0)
    idx = np.empty((n_paths, horizon), dtype=np.int64)
    idx[:, 0] = rng.integers(0, T, n_paths)
    jumps = rng.random((n_paths, horizon)) < p
    fresh = rng.integers(0, T, (n_paths, horizon))
    for t in range(1, horizon):
        idx[:, t] = np.where(jumps[:, t], fresh[:, t], (idx[:, t - 1] + 1) % T)
    return idx


def _paths_stats(rets: np.ndarray, capital: float, fraction: float = 1.0, fan_points: int = 40) -> dict:
    growth = np.cumprod(1.0 + fraction * rets, axis=1)
    eq = capital * growth
    final = eq[:, -1]
    peak = np.maximum.accumulate(np.concatenate([np.ones((eq.shape[0], 1)), growth], axis=1), axis=1)[:, 1:]
    dd = growth / peak - 1.0
    max_dd = dd.min(axis=1)
    h = eq.shape[1]
    cols = np.unique(np.linspace(0, h - 1, min(fan_points, h)).round().astype(int))
    fan = {f"p{q}": [round(float(x), 2) for x in np.percentile(eq[:, cols], q, axis=0)]
           for q in (5, 25, 50, 75, 95)}
    fan["day"] = [int(c) + 1 for c in cols]
    return {
        "final_p5": round(float(np.percentile(final, 5)), 2),
        "final_p25": round(float(np.percentile(final, 25)), 2),
        "final_p50": round(float(np.percentile(final, 50)), 2),
        "final_p75": round(float(np.percentile(final, 75)), 2),
        "final_p95": round(float(np.percentile(final, 95)), 2),
        "p_loss": round(float(np.mean(final < capital)), 4),
        "max_dd_median": round(float(np.median(max_dd)), 4),
        "max_dd_1_in_20": round(float(np.percentile(max_dd, 5)), 4),
        "fan": fan,
    }


def dosage(strategy_daily: np.ndarray, underlying_daily: np.ndarray, capital: float,
           horizon_days: int, max_drawdown_pct: float, seed: int = 42,
           n_paths: int = N_PATHS) -> dict:
    r = np.asarray(strategy_daily, dtype=float)
    r = r[np.isfinite(r)]
    u = np.asarray(underlying_daily, dtype=float)
    u = u[np.isfinite(u)]
    horizon = int(max(5, min(int(horizon_days), 730)))
    if len(r) < 30:
        return {"error": "fewer than 30 daily returns; cannot bootstrap"}
    rng = np.random.default_rng([int(seed), 31337, horizon])
    idx = bootstrap_indices(len(r), horizon, n_paths, rng)
    holds = r[idx]
    luck = (r - r.mean())[idx]
    n = min(len(r), len(u))
    bh = u[-n:][np.minimum(idx, n - 1)] if n >= 30 else None
    limit = -abs(float(max_drawdown_pct)) / 100.0
    # largest fraction whose 1-in-20 drawdown stays within the limit (edge_holds scenario)
    lo, hi = 0.0, 1.0
    full = _paths_stats(holds, capital, 1.0)
    if full["max_dd_1_in_20"] >= limit:
        size = 1.0
    else:
        for _ in range(14):
            mid = 0.5 * (lo + hi)
            g = np.cumprod(1.0 + mid * holds, axis=1)
            peak = np.maximum.accumulate(np.concatenate([np.ones((g.shape[0], 1)), g], axis=1), axis=1)[:, 1:]
            dd5 = float(np.percentile((g / peak - 1.0).min(axis=1), 5))
            if dd5 >= limit:
                lo = mid
            else:
                hi = mid
        size = round(lo, 3)
    out = {
        "capital": float(capital), "horizon_days": horizon, "max_drawdown_pct": abs(float(max_drawdown_pct)),
        "paths": n_paths, "mean_block_days": MEAN_BLOCK, "daily_returns_used": int(len(r)),
        "scenarios": {
            "edge_holds": full,
            "edge_is_luck": _paths_stats(luck, capital, 1.0),
            "buy_hold": _paths_stats(bh, capital, 1.0) if bh is not None else None,
        },
        "size_for_limit": size,
        "at_size": _paths_stats(holds, capital, max(size, 0.0)) if size > 0 else None,
        "method": "stationary block bootstrap of the strategy's daily net returns (mean block 10 days); "
                  "'edge is luck' removes the mean; sizing keeps the 1-in-20 worst drawdown within your "
                  "limit under 'edge holds'",
        "disclaimer": "Computed from backtested returns, which overstate future performance. "
                      "Not a recommendation.",
    }
    return out
