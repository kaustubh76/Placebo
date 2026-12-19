"""Exit semantics: the same strategy with exits checked on closes vs inside the bar (descriptive).

PLACEBO's engine decides every exit on a bar's close and fills it at the next bar's open. A live
stop or target order sits at the exchange and fills inside the bar the moment price touches it.
`simulate` runs one event loop in either mode so the two can be compared on the same rules:

* mode="close"    — exactly the engine's semantics. Tests assert the signal series equals
                    `compile_signals` and the equity curve equals `backtest` on the same data.
* mode="intrabar" — the same close-based rules, plus price-level exit leaves (stop_loss_pct,
                    take_profit_pct, trailing_stop_pct, atr_trail) that also trigger inside a bar:
  - each level uses only what was known before the bar opened: the entry fill, the running peak
    up to the previous bar, ATR at the previous bar (no look-ahead);
  - a stop fills at its level, or at the open when the bar gaps through it; a target likewise;
  - when one bar touches both a stop and a target, the stop is assumed to fill first
    (the bar's path inside is unknown, so the conservative order is used);
  - after an intrabar exit, entries are looked for from the next bar's close, as after any exit.

Only long-only strategies whose exit is a price leaf, or a top-level "any" holding price leaves,
are re-simulated; for anything else `applicable` is False with the reason. Nothing here affects
a verdict.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

from backend.dsl.compile import (PRICE_COLS, _atr, _make_exit_eval, compile_static,
                                 compute_features)
from backend.engine.backtest import daily_returns

PRICE_LEAVES = ("stop_loss_pct", "take_profit_pct", "trailing_stop_pct", "atr_trail")


@dataclass
class SimResult:
    applicable: bool
    reason: str | None = None
    signals: np.ndarray | None = None
    equity: np.ndarray | None = None
    trades: list[dict] = field(default_factory=list)
    daily: pd.Series | None = None
    intrabar_exits: int = 0


def price_leaves(exit_expr: dict) -> tuple[list[dict], str | None]:
    """The price-level exit leaves that can be re-checked intrabar, or a reason they cannot."""
    if any(k in exit_expr for k in PRICE_LEAVES):
        return [exit_expr], None
    if "any" in exit_expr:
        leaves = [c for c in exit_expr["any"] if isinstance(c, dict) and any(k in c for k in PRICE_LEAVES)]
        nested = [c for c in exit_expr["any"] if isinstance(c, dict) and not any(k in c for k in PRICE_LEAVES)
                  and _has_price_leaf(c)]
        if nested:
            return [], "a stop or target sits inside a combined condition; only plain stops are re-checked"
        if leaves:
            return leaves, None
        return [], "the strategy has no stop, target or trailing exit"
    if _has_price_leaf(exit_expr):
        return [], "a stop or target sits inside a combined condition; only plain stops are re-checked"
    return [], "the strategy has no stop, target or trailing exit"


def _has_price_leaf(expr) -> bool:
    if isinstance(expr, dict):
        if any(k in expr for k in PRICE_LEAVES):
            return True
        return any(_has_price_leaf(v) for v in expr.values())
    if isinstance(expr, list):
        return any(_has_price_leaf(v) for v in expr)
    return False


def simulate(df: pd.DataFrame, strategy: dict, fee_bps: float, slippage_bps: float,
             mode: str = "close") -> SimResult:
    if mode not in ("close", "intrabar"):
        raise ValueError("mode must be 'close' or 'intrabar'")
    if strategy.get("direction", "long_only") != "long_only":
        return SimResult(False, "only long-only strategies are re-simulated")
    if int(strategy.get("signal_lag", 0) or 0) > 0:
        return SimResult(False, "a lagged signal series cannot be combined with intrabar exits")
    leaves, why = price_leaves(strategy["exit"])
    if mode == "intrabar" and not leaves:
        return SimResult(False, why)

    n = len(df)
    opens = df["open"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    closes = df["close"].to_numpy(dtype=float)
    feats = compute_features(df, strategy)
    vals = {c: df[c].to_numpy(dtype=float) for c in PRICE_COLS}
    vals.update(feats)
    entry = compile_static(strategy["entry"], vals, n).tolist()
    slip = float(slippage_bps) / 1e4
    fee = float(fee_bps) / 1e4
    frac = float(strategy["sizing"].get("fraction", 1.0))

    atr_cache: dict[tuple[int, str], np.ndarray] = {}

    def atr_for(window: int, method: str) -> np.ndarray:
        key = (window, method)
        if key not in atr_cache:
            atr_cache[key] = _atr(df, window, method)
        return atr_cache[key]

    ctx = {"entry_bar": -1, "entry_px": 0.0, "close": closes, "high": highs, "atr": atr_for}
    exit_fn = _make_exit_eval(strategy["exit"], vals, n, ctx, df)

    # intrabar level trackers, one per price leaf: running peaks up to the previous bar
    trackers = []
    for leaf in (leaves if mode == "intrabar" else []):
        if "stop_loss_pct" in leaf:
            trackers.append({"kind": "stop", "pct": float(leaf["stop_loss_pct"])})
        elif "take_profit_pct" in leaf:
            trackers.append({"kind": "target", "pct": float(leaf["take_profit_pct"])})
        elif "trailing_stop_pct" in leaf:
            trackers.append({"kind": "trail", "pct": float(leaf["trailing_stop_pct"]), "src": closes})
        else:
            spec = leaf["atr_trail"]
            trackers.append({"kind": "atr", "mult": float(spec["mult"]),
                             "src": highs if spec.get("src", "close") == "high" else closes,
                             "atr": atr_for(int(spec["window"]), spec.get("method", "wilder"))})

    sig = np.zeros(n, dtype=np.int8)
    trades: list[dict] = []   # {"e": fill bar, "x": exit bar, "px": exit price or None (= open of x)}
    state = 0
    sig_bar = -1
    entry_fill = -1
    peaks: list[float] = []
    n_intra = 0
    for t in range(n):
        if state == 0:
            if entry[t]:
                state = 1
                sig_bar = t
                ctx["entry_bar"] = t
                nxt = opens[t + 1] if t + 1 < n else closes[t]
                ctx["entry_px"] = nxt * (1.0 + slip)
                entry_fill = t + 1
                peaks = [float(tr["src"][t]) if "src" in tr else 0.0 for tr in trackers]
            sig[t] = state
            continue
        # long: on the fill bar and after it, check resting price levels first (intrabar mode)
        if trackers and t >= entry_fill:
            hit_px = None
            stop_px = None
            target_px = None
            for i, tr in enumerate(trackers):
                if tr["kind"] == "stop":
                    lvl = ctx["entry_px"] * (1.0 - tr["pct"] / 100.0)
                elif tr["kind"] == "target":
                    lvl = ctx["entry_px"] * (1.0 + tr["pct"] / 100.0)
                elif tr["kind"] == "trail":
                    lvl = peaks[i] * (1.0 - tr["pct"] / 100.0)
                else:
                    a = tr["atr"][t - 1] if t >= 1 else np.nan
                    lvl = peaks[i] - tr["mult"] * a if np.isfinite(a) else -math.inf
                if tr["kind"] == "target":
                    if highs[t] >= lvl:
                        px = max(opens[t], lvl) if t > entry_fill else lvl
                        target_px = px if target_px is None else min(target_px, px)
                elif lows[t] <= lvl:
                    px = min(opens[t], lvl) if t > entry_fill else min(lvl, opens[t])
                    stop_px = px if stop_px is None else max(stop_px, px)
            hit_px = stop_px if stop_px is not None else target_px   # both touched: stop first
            if hit_px is not None:
                trades.append({"e": entry_fill, "x": t, "px": float(hit_px), "sig_bar": sig_bar})
                n_intra += 1
                state = 0
                ctx["entry_bar"] = -1
                ctx["entry_px"] = 0.0
                sig[t] = 0
                continue
        if exit_fn(t):
            state = 0
            trades.append({"e": entry_fill, "x": t + 1, "px": None, "sig_bar": sig_bar})
            ctx["entry_bar"] = -1
            ctx["entry_px"] = 0.0
        else:
            for i, tr in enumerate(trackers):
                if "src" in tr:
                    peaks[i] = max(peaks[i], float(tr["src"][t]))
        sig[t] = state
    if state == 1 and entry_fill < n:
        trades.append({"e": entry_fill, "x": n, "px": None, "sig_bar": sig_bar})

    equity, out_trades = _account(opens, closes, trades, fee, slip, frac)
    return SimResult(True, None, sig, equity, out_trades, daily_returns(equity, df.index), n_intra)


def _account(opens: np.ndarray, closes: np.ndarray, trades: list[dict], fee: float, slip: float,
             frac: float) -> tuple[np.ndarray, list[dict]]:
    """Per-bar equity factors from fills, with the engine's conventions: returns on raw prices,
    fee + slippage charged on the traded fraction at each side."""
    n = len(opens)
    c = (fee + slip) * frac
    factors = np.ones(n, dtype=float)
    prev_close = np.empty(n, dtype=float)
    if n:
        prev_close[0] = opens[0]
        prev_close[1:] = closes[:-1]
    out: list[dict] = []
    for tr in trades:
        e, x, px = tr["e"], tr["x"], tr["px"]
        if e >= n:
            continue
        if px is not None and x == e:                      # in and out inside the fill bar
            factors[e] *= (1.0 - c) * (1.0 + frac * (px / opens[e] - 1.0)) * (1.0 - c)
        else:
            factors[e] *= (1.0 - c) * (1.0 + frac * (closes[e] / opens[e] - 1.0))
            last_full = (x - 1) if px is not None else (x - 1)
            if last_full > e:
                seg = slice(e + 1, last_full + 1)
                factors[seg] *= 1.0 + frac * (closes[seg] / prev_close[seg] - 1.0)
            if px is not None:                              # exit inside bar x
                factors[x] *= (1.0 - c) * (1.0 + frac * (px / prev_close[x] - 1.0))
            elif x < n:                                     # exit at the open of bar x
                factors[x] *= (1.0 - c) * (1.0 + frac * (opens[x] / prev_close[x] - 1.0))
        entry_px = opens[e] * (1.0 + slip)
        if x >= n:
            exit_px, end = float(closes[-1]), True
            xb = n - 1
        else:
            exit_px = (px if px is not None else opens[x]) * (1.0 - slip)
            end = False
            xb = x
        gross = exit_px / entry_px - 1.0
        rec = {"entry_bar": int(e), "exit_bar": int(xb), "entry_price": float(entry_px),
               "exit_price": float(exit_px), "return_pct": float((gross - 2.0 * fee * frac) * 100.0),
               "bars_held": int(xb - e), "side": "long", "intrabar": px is not None}
        if end:
            rec["open_at_end"] = True
        out.append(rec)
    return np.cumprod(factors), out
