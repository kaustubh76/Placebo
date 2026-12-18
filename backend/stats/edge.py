"""Edge diagnostics (protocol v2): what a strategy's returns are actually made of.

Every function is pure and deterministic. They answer, with numbers:
  costs        -- is there a gross edge, and do fees/slippage eat it? (break-even cost per side)
  market       -- how much is just exposure to the market (beta / alpha)?
  years        -- which calendar years made the money?
  regimes      -- up/down trend and calm/normal/wild volatility
  trades       -- win rate, payoff, concentration in the best trades
  drawdowns    -- depth and duration
  replication  -- do the same rules work on the other assets?
  family       -- do the AI look-alikes share the edge (robust idea) or not (fragile pick)?
"""
from __future__ import annotations

import copy
import math
from typing import Any

import numpy as np
import pandas as pd

from backend.engine.backtest import backtest, slice_returns, split_index
from backend.stats.random_null import NullBank
from backend.stats.rank import ANNUALIZATION, nonannual_sharpe, random_percentile, sharpe

SQRT_A = math.sqrt(ANNUALIZATION)


def _f(x: Any, nd: int = 4) -> float | None:
    if x is None:
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v):
        return None
    return round(v, nd)


def is_trades(trades: list[dict], split: int) -> list[dict]:
    return [t for t in trades if t["entry_bar"] < split]


def ho_trades(trades: list[dict], split: int) -> list[dict]:
    return [t for t in trades if t["entry_bar"] >= split]


def trade_shape(trades: list[dict]) -> tuple[int, float]:
    if not trades:
        return 0, 0.0
    return len(trades), float(np.mean([t["bars_held"] for t in trades]))


def underlying_daily(df: pd.DataFrame) -> pd.Series:
    """Buy-and-hold daily returns on the same day grid as every strategy (no costs)."""
    return backtest(df, np.ones(len(df), dtype=np.int8), 0.0, 0.0).daily_returns


# ----------------------------------------------------------------------------- costs
def cost_profile(df: pd.DataFrame, signals: np.ndarray, split: int, fee_bps: float,
                 slippage_bps: float, direction: str, fraction: float,
                 net_is_returns: pd.Series, gross_null_non: np.ndarray, n_is_trades: int) -> dict:
    gross = backtest(df, signals, 0.0, 0.0, direction=direction, fraction=fraction)
    g_is, g_ho = slice_returns(gross.daily_returns, df.index, split)
    net_is = np.asarray(net_is_returns, dtype=float)
    gross_is_non = nonannual_sharpe(g_is)
    df_is = df.iloc[:split]
    sig_is = np.asarray(signals)[:split]

    def sr_at(cost: float) -> float:
        return sharpe(backtest(df_is, sig_is, cost, 0.0, direction=direction,
                               fraction=fraction).daily_returns)

    assumed = float(fee_bps) + float(slippage_bps)
    s0 = sr_at(0.0)
    breakeven: float | None
    if n_is_trades == 0:
        breakeven, status = None, "no trades"
    elif s0 <= 0:
        breakeven, status = 0.0, "no gross edge"
    elif sr_at(100.0) > 0:
        breakeven, status = None, "above 100 bps"
    else:
        lo, hi = 0.0, 100.0
        for _ in range(16):
            mid = 0.5 * (lo + hi)
            if sr_at(mid) > 0:
                lo = mid
            else:
                hi = mid
        breakeven, status = 0.5 * (lo + hi), "found"
    days = max(1.0, (df.index[split - 1] - df.index[0]).total_seconds() / 86400.0) if split > 1 else 1.0
    g_mean = float(np.mean(g_is)) if len(g_is) else 0.0
    n_mean = float(np.mean(net_is)) if len(net_is) else 0.0
    cost_share = (g_mean - n_mean) / g_mean if g_mean > 0 else None
    return {
        "gross_is_sharpe": _f(gross_is_non * SQRT_A),
        "net_is_sharpe": _f(nonannual_sharpe(net_is) * SQRT_A),
        "gross_holdout_sharpe": _f(sharpe(g_ho)),
        "gross_random_pct": _f(random_percentile(gross_is_non, gross_null_non)),
        "breakeven_bps_per_side": _f(breakeven, 2),
        "breakeven_status": status,
        "assumed_bps_per_side": _f(assumed, 2),
        "headroom_x": _f(breakeven / assumed, 2) if (breakeven is not None and assumed > 0) else None,
        "trades_per_year": _f(n_is_trades / (days / 365.25), 1),
        "cost_share_of_gross": _f(cost_share, 4),
    }


# ----------------------------------------------------------------------------- market
def _ols(y: np.ndarray, x: np.ndarray) -> dict:
    n = len(y)
    if n < 10 or float(np.var(x)) <= 0:
        return {"beta": None, "alpha_ann": None, "alpha_t": None, "r2": None, "days": n}
    beta = float(np.cov(y, x, ddof=1)[0, 1] / np.var(x, ddof=1))
    alpha = float(np.mean(y) - beta * np.mean(x))
    resid = y - alpha - beta * x
    se = float(np.std(resid, ddof=2) / math.sqrt(n)) if n > 2 else float("nan")
    ss_tot = float(np.sum((y - y.mean()) ** 2))
    r2 = 1.0 - float(np.sum(resid ** 2)) / ss_tot if ss_tot > 0 else 0.0
    return {"beta": _f(beta), "alpha_ann": _f(alpha * ANNUALIZATION),
            "alpha_t": _f(alpha / se if se and se > 0 else None, 2), "r2": _f(r2), "days": n}


def market_profile(df: pd.DataFrame, signals: np.ndarray, split: int, cand_daily: pd.Series,
                   und_daily: pd.Series) -> dict:
    j = pd.concat([cand_daily.rename("s"), und_daily.rename("u")], axis=1).dropna()
    s_is, s_ho = slice_returns(j["s"], df.index, split)
    u_is, u_ho = slice_returns(j["u"], df.index, split)
    sig = np.asarray(signals)
    ex_is = float(np.mean(sig[:split] != 0)) if split else 0.0
    ex_ho = float(np.mean(sig[split:] != 0)) if len(sig) > split else 0.0
    return {
        "exposure_is": _f(ex_is), "exposure_holdout": _f(ex_ho),
        "is": _ols(s_is.to_numpy(), u_is.to_numpy()),
        "holdout": _ols(s_ho.to_numpy(), u_ho.to_numpy()),
        "holdout_return": _f(float(np.prod(1 + s_ho.to_numpy()) - 1) if len(s_ho) else None),
        "holdout_bh_return": _f(float(np.prod(1 + u_ho.to_numpy()) - 1) if len(u_ho) else None),
        "holdout_bh_sharpe": _f(sharpe(u_ho)),
        "is_bh_sharpe": _f(sharpe(u_is)),
        "is_bh_return": _f(float(np.prod(1 + u_is.to_numpy()) - 1) if len(u_is) else None),
    }


# ----------------------------------------------------------------------------- years
def yearly(cand_daily: pd.Series, und_daily: pd.Series, exposure: float) -> dict:
    j = pd.concat([cand_daily.rename("s"), und_daily.rename("u")], axis=1).dropna()
    rows = []
    for y, g in j.groupby(j.index.year):
        s = float(np.prod(1 + g["s"].to_numpy()) - 1)
        u = float(np.prod(1 + g["u"].to_numpy()) - 1)
        m = float(np.prod(1 + exposure * g["u"].to_numpy()) - 1)
        rows.append({"year": int(y), "days": int(len(g)), "strategy": _f(s), "buy_hold": _f(u),
                     "exposure_matched": _f(m), "beat_matched": bool(s > m)})
    logs = [math.log1p(r["strategy"]) for r in rows if r["strategy"] is not None and r["strategy"] > -1]
    pos = sum(x for x in logs if x > 0)
    best = max(rows, key=lambda r: r["strategy"] if r["strategy"] is not None else -9) if rows else None
    best_share = (math.log1p(best["strategy"]) / pos) if (best and pos > 0 and best["strategy"] > 0) else None
    return {
        "rows": rows,
        "best_year": best["year"] if best else None,
        "best_year_share_of_gains": _f(best_share),
        "years_positive": int(sum(1 for r in rows if (r["strategy"] or 0) > 0)),
        "years_beat_matched": int(sum(1 for r in rows if r["beat_matched"])),
        "years": len(rows),
    }


# ----------------------------------------------------------------------------- regimes
def regimes(df: pd.DataFrame, cand_daily: pd.Series) -> dict:
    """Causal regime labels on daily closes; day d's return gets the regime known at d-1's close."""
    idx = pd.DatetimeIndex(df.index)
    close = df["close"].groupby(idx.normalize()).last()
    close.index = pd.DatetimeIndex(close.index, tz="UTC") if close.index.tz is None else close.index
    sma = close.rolling(200, min_periods=200).mean()
    trend = pd.Series(np.where(close > sma, "uptrend", "downtrend"), index=close.index)
    trend[sma.isna()] = None
    lr = np.log(close).diff()
    vol = lr.rolling(30, min_periods=30).std()
    q1, q2 = vol.quantile(1 / 3), vol.quantile(2 / 3)
    vlab = pd.Series(np.where(vol <= q1, "calm", np.where(vol <= q2, "normal", "wild")), index=close.index)
    vlab[vol.isna()] = None
    trend = trend.shift(1)
    vlab = vlab.shift(1)
    s = cand_daily.copy()
    s.index = pd.DatetimeIndex(s.index)
    mkt = lr.reindex(s.index)

    def table(labels: pd.Series, order: list[str]) -> list[dict]:
        lab = labels.reindex(s.index)
        out = []
        total_log = float(np.log1p(s.clip(lower=-0.999)).sum())
        for name in order:
            m = lab == name
            r = s[m]
            if len(r) == 0:
                continue
            lg = float(np.log1p(r.clip(lower=-0.999)).sum())
            out.append({
                "regime": name, "days": int(len(r)),
                "strategy_ann_return": _f(float(r.mean()) * ANNUALIZATION),
                "strategy_sharpe": _f(sharpe(r)),
                "strategy_log_return": _f(lg),
                "share_of_total": _f(lg / total_log) if abs(total_log) > 1e-12 else None,
                "market_ann_return": _f(float(np.expm1(mkt[m]).mean()) * ANNUALIZATION) if m.any() else None,
            })
        return out

    return {"trend": table(trend, ["uptrend", "downtrend"]),
            "volatility": table(vlab, ["calm", "normal", "wild"]),
            "method": "trend: daily close vs 200-day SMA; volatility: 30-day realised vol terciles; "
                      "labels known at the previous day's close"}


# ----------------------------------------------------------------------------- trades
def trade_stats(trades: list[dict]) -> dict:
    rets = [float(t["return_pct"]) for t in trades]
    n = len(rets)
    if n == 0:
        return {"n": 0}
    wins = [r for r in rets if r > 0]
    losses = [r for r in rets if r <= 0]
    srt = sorted(rets, reverse=True)
    total = float(sum(rets))
    top3 = float(sum(srt[:3]))
    streak = best = 0
    for r in rets:
        streak = streak + 1 if r <= 0 else 0
        best = max(best, streak)
    avg_w = float(np.mean(wins)) if wins else 0.0
    avg_l = float(np.mean(losses)) if losses else 0.0
    return {
        "n": n, "win_rate": _f(len(wins) / n), "avg_win_pct": _f(avg_w, 3),
        "avg_loss_pct": _f(avg_l, 3),
        "payoff": _f(avg_w / abs(avg_l), 3) if avg_l < 0 else None,
        "expectancy_pct": _f(total / n, 4), "sum_return_pct": _f(total, 3),
        "top3_sum_pct": _f(top3, 3),
        "top3_share_of_net": _f(top3 / total, 4) if total > 0 else None,
        "net_without_top3_pct": _f(total - top3, 3),
        "longest_losing_streak": int(best),
        "avg_hold_bars": _f(float(np.mean([t["bars_held"] for t in trades])), 2),
    }


# ----------------------------------------------------------------------------- drawdowns
def drawdowns(equity: np.ndarray, index, daily: pd.Series) -> dict:
    eq = pd.Series(np.asarray(equity, dtype=float), index=pd.DatetimeIndex(index))
    if len(eq) == 0:
        return {}
    peak = eq.cummax()
    dd = eq / peak - 1.0
    max_dd = float(dd.min())
    trough = dd.idxmin()
    # longest underwater stretch in days
    under = (dd < -1e-12).to_numpy()
    longest = 0.0
    start = None
    ts = eq.index
    for i, u in enumerate(under):
        if u and start is None:
            start = ts[i]
        elif not u and start is not None:
            longest = max(longest, (ts[i] - start).total_seconds() / 86400.0)
            start = None
    if start is not None:
        longest = max(longest, (ts[-1] - start).total_seconds() / 86400.0)
    monthly = (1 + daily).groupby([daily.index.year, daily.index.month]).prod() - 1 if len(daily) else pd.Series(dtype=float)
    worst = monthly.idxmin() if len(monthly) else None
    return {
        "max_drawdown": _f(max_dd), "max_drawdown_at": str(trough.date()) if len(eq) else None,
        "longest_underwater_days": _f(longest, 1),
        "worst_month": f"{worst[0]}-{worst[1]:02d}" if worst is not None else None,
        "worst_month_return": _f(float(monthly.min())) if len(monthly) else None,
    }


# ----------------------------------------------------------------------------- replication
def replication(strategy: dict, asset: str, timeframe: str, assets: list[str], fee_bps: float,
                slippage_bps: float, seed: int, is_fraction: float, n_nulls: int,
                load_fn) -> list[dict]:
    from backend.dsl.compile import compile_signals

    out = []
    direction = strategy.get("direction", "long_only")
    fraction = float((strategy.get("sizing") or {}).get("fraction", 1.0))
    slip = float((strategy.get("execution") or {}).get("slippage_bps", slippage_bps))
    for k, other in enumerate(a for a in assets if a != asset):
        try:
            df2, _info = load_fn(other, timeframe)
            s2 = copy.deepcopy(strategy)
            s2["asset"] = other
            sig = compile_signals(df2, s2, slippage_bps=slip)
            res = backtest(df2, sig, fee_bps, slip, direction=direction, fraction=fraction)
            sp = split_index(len(df2), is_fraction)
            is_r, ho_r = slice_returns(res.daily_returns, df2.index, sp)
            tc, hold = trade_shape(is_trades(res.trades, sp))
            pct = None
            if tc > 0:
                bank = NullBank(df2.iloc[:sp], fee_bps, slip, seed, fraction=fraction)
                nulls, _ = bank.sharpes(tc, hold, n_nulls, 900 + k)
                pct = random_percentile(nonannual_sharpe(is_r), nulls)
            out.append({"asset": other, "is_sharpe": _f(sharpe(is_r)),
                        "holdout_sharpe": _f(sharpe(ho_r)), "is_trades": tc,
                        "random_pct": _f(pct), "total_return": _f(res.total_return)})
        except Exception as exc:  # noqa: BLE001
            out.append({"asset": other, "error": str(exc)[:200]})
    return out


# ----------------------------------------------------------------------------- family (look-alikes)
def family_skill(sib_stats: list[dict], bank: NullBank, n_nulls: int, max_buckets: int,
                 threshold_pct: float = 0.95) -> dict:
    """Share of look-alikes that beat the `threshold_pct` quantile of random timing matched to
    their own trade count and holding period (siblings are bucketed by those two numbers)."""
    good = [s for s in sib_stats if s.get("tc", 0) > 0]
    if len(good) < 5:
        return {"rate": None, "n": len(sib_stats), "note": "fewer than 5 look-alikes with trades"}
    x = np.log1p(np.array([s["tc"] for s in good], dtype=float))
    y = np.log1p(np.array([s["hold"] for s in good], dtype=float))
    per_axis = max(1, int(math.isqrt(max_buckets)))
    qs = np.linspace(0, 1, per_axis + 1)[1:-1]
    bx = np.searchsorted(np.unique(np.quantile(x, qs)), x, side="right")
    by = np.searchsorted(np.unique(np.quantile(y, qs)), y, side="right")
    keys = list(zip(bx.tolist(), by.tolist()))
    groups: dict[tuple[int, int], list[int]] = {}
    for i, key in enumerate(keys):
        groups.setdefault(key, []).append(i)
    skilled = np.zeros(len(good), dtype=bool)
    no_trade = sum(1 for s in sib_stats if s.get("tc", 0) <= 0)
    for g_i, (key, members) in enumerate(sorted(groups.items())):
        tc = float(np.median([good[i]["tc"] for i in members]))
        hold = float(np.median([good[i]["hold"] for i in members]))
        nulls, _ = bank.sharpes(int(round(tc)), hold, n_nulls, 500 + g_i)
        cut = float(np.quantile(nulls, threshold_pct))
        for i in members:
            skilled[i] = good[i]["is_non"] > cut
    rate = float(skilled.sum()) / float(len(sib_stats))
    return {"rate": _f(rate), "n": len(sib_stats), "n_skilled": int(skilled.sum()),
            "n_without_trades": int(no_trade), "buckets": len(groups),
            "nulls_per_bucket": int(n_nulls),
            "method": "each look-alike vs the 95th percentile of random timing matched to its own "
                      "trade count and holding period (look-alikes bucketed by those two numbers)"}


# ----------------------------------------------------------------------------- curves
def downsample(index, values, points: int) -> dict:
    idx = pd.DatetimeIndex(index)
    v = np.asarray(values, dtype=float)
    n = len(v)
    if n == 0:
        return {"t": [], "v": []}
    sel = np.unique(np.linspace(0, n - 1, min(points, n)).round().astype(int))
    return {"t": [idx[i].strftime("%Y-%m-%d") for i in sel], "v": [round(float(v[i]), 5) for i in sel]}


def equity_from_daily(daily: np.ndarray) -> np.ndarray:
    return np.cumprod(1.0 + np.asarray(daily, dtype=float))
