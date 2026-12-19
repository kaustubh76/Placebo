"""Claim on trial: what a post's headline is made of, next to the trial's own evidence (descriptive).

Nothing in this module feeds a verdict. It runs after a trial, from the stored report:

* `derive(report, source)` — read-time, no market data: honest-N what-ifs (break-even tries),
  source flags (Pine/TradingView assumptions), transplant labels, the six backtest killers and an
  evidence fingerprint. Works on every stored report, old ones included.
* `claim_check(report, df, ...)` — on demand, with the trial's market data: the headline
  decomposition (post-style fills and zero costs -> next-open fills -> costs -> live intrabar stops),
  buy-and-hold and exposure-matched random timing over the same window, and the post's claimed
  number next to the measured one. The costed step must reproduce the stored candidate exactly,
  otherwise the check refuses to answer (`data_changed`).
"""
from __future__ import annotations

import hashlib
import json
import math
from typing import Any

import numpy as np
import pandas as pd

from backend import config
from backend.dsl.compile import compile_signals
from backend.engine.backtest import backtest, backtest_same_close
from backend.engine.intrabar import simulate
from backend.safety.source_flags import pine_flags, transplant
from backend.stats.dsr import breakeven_n, dsr_at
from backend.stats.random_null import NullBank, _resolve_trades
from backend.stats.rank import sharpe

DERIVED_VERSION = 1
CLAIM_METRICS = {
    "total_return_pct": ("total return", "%"),
    "monthly_return_pct": ("monthly return", "%"),
    "win_rate_pct": ("win rate", "%"),
    "profit_factor": ("profit factor", ""),
    "sharpe": ("Sharpe ratio", ""),
}
CURVE_N = [2, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536]
N_FULL_NULLS = 256


def _r(x: Any, nd: int = 4) -> Any:
    if x is None:
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v):
        return None
    return round(v, nd)


# ============================================================================ honest N
def honest_n(report: dict, declared_tries: int | None = None) -> dict | None:
    """Re-evaluate the stored deflated Sharpe for other N (variants tried), holding its inputs fixed.

    `breakeven_n` is the largest N for which DSR still clears the E2 threshold. It is only as
    good as the Sharpe spread of the look-alikes, so it is marked unreliable when gate E6 (enough
    look-alikes) fails. `declared_tries` is a what-if: the verdict never uses it.
    """
    st = report.get("stats") or {}
    d = st.get("dsr_detail") or {}
    sr = st.get("candidate_is_sharpe_nonannual")
    if not d or sr is None or d.get("note") or "v_sr" not in d:
        return None
    T, sk, ku, v = int(d["T"]), float(d["skew"]), float(d["kurt"]), float(d["v_sr"])
    n_now = int(d["N"])
    recomputed = dsr_at(float(sr), v, T, sk, ku, n_now)
    n_look = (report.get("placebo") or {}).get("n_distinct")
    reliable = n_look is not None and n_look >= config.TH_MIN_LOOKALIKES
    be = breakeven_n(float(sr), v, T, sk, ku, config.TH_DSR)
    out = {
        "n_in_dsr": n_now, "lineage_tries": (report.get("ledger") or {}).get("tries_before") or 0,
        "n_lookalikes": n_look, "dsr": _r(recomputed), "threshold": config.TH_DSR,
        "consistent": abs(recomputed - float(d.get("dsr", recomputed))) < 1e-9,
        "breakeven_n": None if be is None else ("unbounded" if math.isinf(be) else int(be)),
        "extra_tries_absorbed": (None if be is None or math.isinf(be) else max(0, int(be) - n_now)),
        "passes_now": recomputed >= config.TH_DSR,
        "reliable": bool(reliable),
        "note": None if reliable else (
            f"only {n_look or 0} distinct look-alikes (E6 needs {config.TH_MIN_LOOKALIKES}): their Sharpe "
            "spread is too thin to say how many hidden tries this result could absorb"),
        "curve": [{"n": n, "dsr": _r(dsr_at(float(sr), v, T, sk, ku, n))} for n in CURVE_N],
    }
    if declared_tries is not None and declared_tries > 0:
        n_what_if = n_now + int(declared_tries)
        d_what_if = dsr_at(float(sr), v, T, sk, ku, n_what_if)
        out["what_if"] = {"declared_tries": int(declared_tries), "n": n_what_if, "dsr": _r(d_what_if),
                          "e2_would_pass": d_what_if >= config.TH_DSR}
    return out


# ============================================================================ killers
def _p(x: float | None, nd: int = 0) -> str:
    return "n/a" if x is None else f"{100.0 * float(x):.{nd}f}%"


def _s(x: float | None) -> str:
    return "n/a" if x is None else f"{float(x):+.2f}"


def _n(x: Any) -> str:
    if isinstance(x, str):
        return x
    return "n/a" if x is None else f"{int(x):,}"


def six_killers(report: dict, flags: list[dict], hn: dict | None) -> list[dict]:
    """The six usual ways a backtest lies, each with what this trial did about it."""
    v = report.get("verdict") or {}
    code = v.get("code")
    gates = {g["id"]: g for g in (v.get("gates") or [])}
    st = report.get("stats") or {}
    edge = report.get("edge") or {}
    safety = report.get("safety") or {}
    stopped = code in ("UNTRIALABLE", "FAILED_SAFETY") or not st
    rows: list[dict] = []

    def row(kid: str, name: str, status: str, detail: str, anchor: str | None = None) -> None:
        rows.append({"id": kid, "name": name, "status": status, "detail": detail, "anchor": anchor})

    # 1 look-ahead ---------------------------------------------------------------------------
    leak = [f for f in flags if f["rule"] == "lookahead"]
    if code == "FAILED_SAFETY":
        fd = safety.get("first_diff") or {}
        where = fd.get("time") or (f"line {fd['line']}" if fd.get("line") else "a checkpoint")
        row("lookahead", "Look-ahead", "flagged",
            f"Caught: its signals changed when future bars were hidden or shuffled ({where}).", "safety")
    elif safety.get("by_construction"):
        row("lookahead", "Look-ahead", "checked",
            "Strategy-language submission: every operator reads only past bars.", "safety")
    elif (safety.get("dynamic") or {}).get("checkpoints"):
        k = len(safety["dynamic"]["checkpoints"])
        row("lookahead", "Look-ahead", "checked",
            f"Time-travel test passed: signals before each of {k} checkpoints were identical with the "
            "future hidden or shuffled.", "safety")
    elif leak:
        row("lookahead", "Look-ahead", "flagged",
            f"The original reads future bars on TradingView (line {leak[0]['line']}: look-ahead). This "
            "trial tests a causal translation, so TradingView's numbers will look better than these.", "flags")
    elif code == "UNTRIALABLE" and not report.get("translation", {}).get("strategy"):
        row("lookahead", "Look-ahead", "not covered", "The trial stopped before a causal strategy existed.")
    else:
        row("lookahead", "Look-ahead", "checked",
            "No executable original: the translated strategy is causal by construction (fills at the "
            "next bar's open).", "safety")

    # 2 survivorship -------------------------------------------------------------------------
    row("survivorship", "Survivorship", "not covered",
        "BTC, ETH and SOL are coins that survived and grew. A rule that worked on them may have failed on "
        "coins that died, and PLACEBO has no dead-coin data; replicating on the other two survivors "
        "does not fix this.")

    if stopped:
        reason = "the trial stopped before statistics were computed"
        for kid, name in (("overfitting", "Overfitting"), ("snooping", "Data snooping"),
                          ("costs", "Ignoring costs"), ("regime", "Regime change")):
            row(kid, name, "not covered", f"Not measured: {reason}.")
        return rows

    n_trials = st.get("n_trials") or (st.get("dsr_detail") or {}).get("N")
    legacy = not gates or not edge        # protocol v1 report: no gates, no edge profile
    looks = (report.get("ledger") or {}).get("holdout_looks_before") or 0

    # 3 overfitting --------------------------------------------------------------------------
    fam = edge.get("family") or {}
    pbo = st.get("pbo")
    e5 = gates.get("E5") or {}
    parts = []
    if pbo is not None:
        parts.append(f"probability of backtest overfitting {_f(pbo, 2)}")
    if fam.get("rate") is not None:
        parts.append(f"{_p(fam['rate'])} of {fam.get('n') or 0} AI look-alikes share the edge")
    if st.get("placebo_rank") is not None and st.get("of") is not None:
        parts.append(f"it ranks {st['placebo_rank']} of {st['of']} against its look-alikes")
    bad = (pbo is not None and pbo >= 0.5) or (bool(e5) and not e5.get("pass"))
    row("overfitting", "Overfitting", "flagged" if bad else ("checked" if parts else "not covered"),
        (_sentence(parts) if parts else "Not measured in this report."), "histogram")

    # 4 data snooping ------------------------------------------------------------------------
    dsr = st.get("dsr")
    if dsr is None:
        row("snooping", "Data snooping", "not covered", "No deflated Sharpe in this report.")
    else:
        txt = f"Deflated Sharpe {_f(dsr, 3)} after N = {_n(n_trials)} variants (needs {config.TH_DSR})."
        if hn and hn.get("reliable") and isinstance(hn.get("breakeven_n"), int):
            txt += f" It would still clear the bar with up to {_n(hn['breakeven_n'])} variants tried."
        elif hn and hn.get("reliable") and hn.get("breakeven_n") == "unbounded":
            txt += " More variants tried would not lower it (the look-alikes' Sharpes do not spread)."
        elif hn and not hn.get("reliable"):
            txt += f" How many hidden tries it could absorb is not judged: {hn.get('note')}."
        if looks:
            txt += f" The holdout had already been looked at {looks} time(s) in this lineage."
        ok = dsr >= config.TH_DSR and not looks
        row("snooping", "Data snooping", "checked" if ok else "flagged", txt, "gates")

    # 5 costs --------------------------------------------------------------------------------
    inp = report.get("input") or {}
    c = edge.get("costs") or {}
    if not c:
        row("costs", "Ignoring costs", "partial",
            f"Charged {_g(inp.get('fee_bps'))} + {_g(inp.get('slippage_bps'))} bps per side on every trade, "
            "but this older (protocol v1) report has no gross-vs-net breakdown.", "edge")
    else:
        be, assumed = c.get("breakeven_bps_per_side"), c.get("assumed_bps_per_side")
        status = c.get("breakeven_status")
        eaten = status == "found" and be is not None and assumed and be < assumed
        be_txt = ("above 100 bps" if status == "above 100 bps" else
                  ("none: no edge even before costs" if status == "no gross edge" else
                   ("none: no trades" if status == "no trades" else
                    (f"{be:.1f} bps" if be is not None else "n/a"))))
        row("costs", "Ignoring costs", "flagged" if eaten else "checked",
            f"Charged {_g(assumed)} bps per side on about {_g(c.get('trades_per_year'), 0)} trades a year: "
            f"gross Sharpe {_s(c.get('gross_is_sharpe'))} becomes {_s(c.get('net_is_sharpe'))} after costs. "
            f"Break-even cost per side: {be_txt}.", "edge")

    # 6 regime change ------------------------------------------------------------------------
    if legacy:
        row("regime", "Regime change", "partial",
            f"Holdout Sharpe {_s(st.get('holdout_sharpe'))}; this older (protocol v1) report has no "
            "random-timing holdout test and no regime or calendar-year breakdown.", "edge")
        return rows
    e3 = gates.get("E3") or {}
    years = edge.get("years") or {}
    regs = edge.get("regimes") or {}
    parts = []
    if e3.get("value") is None:
        parts.append(f"the holdout is too thin to test ({e3.get('note') or 'too few trades'})")
    else:
        parts.append(f"on the unseen holdout it beats {_p(e3['value'])} of random timing (needs "
                     f"{_p(config.TH_HOLDOUT_RANDOM_PCT)})")
    trend = [r for r in (regs.get("trend") or []) if r.get("strategy_ann_return") is not None]
    if trend:
        worst = min(trend, key=lambda r: r["strategy_ann_return"])
        parts.append(f"its weakest trend regime ({worst['regime']}) returns {_p(worst['strategy_ann_return'])} "
                     "a year")
    share = years.get("best_year_share_of_gains")
    if share is not None and years.get("best_year"):
        parts.append(f"its best year, {years['best_year']}, made {_p(share)} of all gains")
    one_year = share is not None and share >= 0.6 and (years.get("years") or 0) >= 3
    status6 = ("partial" if e3.get("value") is None else
               ("flagged" if (not e3.get("pass")) or one_year else "checked"))
    row("regime", "Regime change", status6,
        _sentence(parts) + " A paper forward trial keeps testing it on bars that did not exist yet.", "edge")
    return rows


def _f(x: float | None, nd: int) -> str:
    """Fixed decimals, never rounding a value up onto a threshold it misses (0.9954 -> 0.995)."""
    if x is None:
        return "n/a"
    q = 10 ** nd
    return f"{math.floor(float(x) * q) / q:.{nd}f}"


def _g(x: Any, nd: int = 1) -> str:
    if x is None:
        return "n/a"
    v = round(float(x), nd)
    return f"{v:.0f}" if v == int(v) else f"{v:.{nd}f}"


def _sentence(parts: list[str]) -> str:
    t = "; ".join(parts)
    return (t[:1].upper() + t[1:] + ".") if t else ""


# ============================================================================ fingerprint
def fingerprint(report: dict, source: str | None) -> dict:
    """SHA-256 of exactly what this verdict was computed from (not a reproducibility promise:
    the AI look-alikes are sampled, so a re-run gives a different but comparable placebo group)."""
    st = report.get("stats") or {}
    v = report.get("verdict") or {}
    tr = report.get("translation") or {}
    pl = report.get("placebo") or {}
    rn = report.get("random_null") or {}
    inp = {k: w for k, w in (report.get("input") or {}).items() if k != "claim"}
    data = report.get("data") or {}
    covered = {
        "source_sha256": hashlib.sha256(source.encode("utf-8")).hexdigest() if source else None,
        "input": inp, "seed": report.get("seed"),
        "protocol": (report.get("protocol") or {}).get("version"),
        "data": {k: data.get(k) for k in ("asset", "timeframe", "bars", "range_start", "range_end")},
        "split": report.get("split"), "strategy": tr.get("strategy"), "manifest": tr.get("manifest"),
        "lookalike_sharpes": pl.get("sharpes"), "random_null": {k: rn.get(k) for k in
                                                                ("n", "seed", "trade_count_matched",
                                                                 "avg_hold_matched")},
        "stats": {k: st.get(k) for k in ("placebo_percentile", "dsr", "n_trials", "pbo", "random_percentile",
                                         "holdout_random_percentile", "is_trades", "holdout_trades",
                                         "candidate_is_sharpe", "holdout_sharpe")},
        "verdict": {"code": v.get("code"), "diagnosis": (v.get("diagnosis") or {}).get("code"),
                    "gates": [[g.get("id"), g.get("value"), g.get("pass")] for g in (v.get("gates") or [])]},
    }
    blob = json.dumps(covered, sort_keys=True, separators=(",", ":"), default=str)
    h = hashlib.sha256(blob.encode("utf-8")).hexdigest()
    return {"sha256": h, "short": h[:12], "covers": sorted(covered),
            "note": "Fingerprint of the inputs, data window, translated strategy, look-alike results, "
                    "statistics and verdict. Change any of them and it changes. The AI look-alikes are "
                    "sampled, so a re-run of the same strategy gets a new fingerprint."}


# ============================================================================ derive (read time)
def derive(report: dict | None, source: str | None) -> dict | None:
    """Everything the report page adds after the fact, from stored data only. Never raises."""
    if not report or not report.get("verdict"):
        return None
    inp = report.get("input") or {}
    fmt = inp.get("format_detected") or inp.get("format_requested") or "auto"
    claim = inp.get("claim") or {}
    try:
        flags = pine_flags(source) if fmt == "pine" else []
        tp = transplant(source, fmt, inp.get("asset", ""), inp.get("timeframe", ""), claim.get("note"))
        hn = honest_n(report)
        return {"version": DERIVED_VERSION, "honest_n": hn, "source_flags": flags, "transplant": tp,
                "killers": six_killers(report, flags, hn), "fingerprint": fingerprint(report, source)}
    except Exception as exc:  # noqa: BLE001 - a malformed old report must never break the page
        return {"version": DERIVED_VERSION, "error": f"{type(exc).__name__}: {str(exc)[:200]}"}


# ============================================================================ claim check (on demand)
def _years(index) -> float:
    idx = pd.DatetimeIndex(index)
    return max((idx[-1] - idx[0]).total_seconds() / (365.25 * 86400.0), 1e-9) if len(idx) > 1 else 1e-9


def _metrics(equity: np.ndarray, trades: list[dict], daily: pd.Series, years: float,
             n_bars: int, held_bars: int | None = None) -> dict:
    eq = np.asarray(equity, dtype=float)
    total = float(eq[-1] - 1.0) if len(eq) else 0.0
    cagr = (1.0 + total) ** (1.0 / years) - 1.0 if total > -1.0 else -1.0
    peak = np.maximum.accumulate(eq) if len(eq) else eq
    mdd = float(np.min(eq / peak - 1.0)) if len(eq) else 0.0
    rets = [float(t["return_pct"]) for t in trades]
    wins = [r for r in rets if r > 0]
    losses = [r for r in rets if r <= 0]
    gl = abs(sum(losses))
    out = {
        "total_return_pct": _r(total * 100.0, 2),
        "cagr_pct": _r(cagr * 100.0, 2),
        "monthly_return_pct": _r(((1.0 + cagr) ** (1.0 / 12.0) - 1.0) * 100.0, 3) if cagr > -1.0 else -100.0,
        "max_drawdown_pct": _r(mdd * 100.0, 2),
        "trades": len(rets),
        "win_rate_pct": _r(100.0 * len(wins) / len(rets), 2) if rets else None,
        "profit_factor": _r(sum(wins) / gl, 3) if gl > 0 else None,
        "sharpe": _r(sharpe(daily), 3),
    }
    if held_bars is not None:
        out["exposure_pct"] = _r(100.0 * held_bars / max(n_bars, 1), 2)
    return out


def _held(trades: list[dict]) -> int:
    return int(sum(t["bars_held"] for t in trades))


def trial_window(report: dict, df: pd.DataFrame) -> tuple[pd.DataFrame | None, str | None]:
    """The exact bars the trial saw, or the reason they can no longer be reproduced."""
    data = report.get("data") or {}
    try:
        start, end = pd.Timestamp(data["range_start"]), pd.Timestamp(data["range_end"])
    except (KeyError, TypeError, ValueError):
        return None, "the report does not record its data window"
    w = df.loc[(df.index >= start) & (df.index <= end)]
    if len(w) != int(data.get("bars") or -1):
        return None, (f"the cached market data no longer matches the trial's window "
                      f"({len(w)} bars now vs {data.get('bars')} then)")
    return w, None


def decomposition(report: dict, df_full: pd.DataFrame) -> dict:
    """The data-dependent part of the claim check (cacheable per trial)."""
    strategy = (report.get("translation") or {}).get("strategy")
    if not strategy:
        return {"available": False, "reason": "this trial has no translated strategy to re-run"}
    df, why = trial_window(report, df_full)
    if df is None:
        return {"available": False, "reason": "data_changed", "detail": why}
    inp = report.get("input") or {}
    fee = float(inp.get("fee_bps", config.DEFAULT_FEE_BPS))
    slip = float((strategy.get("execution") or {}).get("slippage_bps", inp.get("slippage_bps",
                                                                                 config.DEFAULT_SLIPPAGE_BPS)))
    direction = strategy.get("direction", "long_only")
    frac = float((strategy.get("sizing") or {}).get("fraction", 1.0))
    years = _years(df.index)
    n = len(df)

    sig = compile_signals(df, strategy, slippage_bps=slip)
    net = backtest(df, sig, fee, slip, direction=direction, fraction=frac)
    stored = (report.get("candidate") or {}).get("total_return")
    if stored is None or abs(net.total_return - float(stored)) > 1e-9 * max(1.0, abs(float(stored))):
        return {"available": False, "reason": "data_changed",
                "detail": f"re-running the stored strategy gives a total return of {net.total_return:.6f}, "
                          f"the trial recorded {stored}"}
    post = backtest_same_close(df, sig, 0.0, 0.0, direction=direction, fraction=frac)
    nxt = backtest(df, sig, 0.0, 0.0, direction=direction, fraction=frac)
    steps = [
        {"id": "post_style", "label": "As a post would show it",
         "detail": "fills at the signal bar's close, no fees, no slippage",
         **_metrics(post.equity, post.trades, post.daily_returns, years, n, _held(post.trades))},
        {"id": "next_open", "label": "Fill at the next bar's open",
         "detail": "the earliest price a live order can get after the signal; still no costs",
         **_metrics(nxt.equity, nxt.trades, nxt.daily_returns, years, n, _held(nxt.trades))},
        {"id": "net", "label": f"Charge {fee:g} + {slip:g} bps per side",
         "detail": "fees and slippage on every entry and exit: the trial's own numbers",
         **_metrics(net.equity, net.trades, net.daily_returns, years, n, _held(net.trades))},
    ]
    sim_c = simulate(df, strategy, fee, slip, "close")
    sim_i = simulate(df, strategy, fee, slip, "intrabar")
    exit_sem: dict = {"applicable": sim_i.applicable, "reason": sim_i.reason}
    if sim_i.applicable and sim_c.applicable:
        steps.append({"id": "intrabar", "label": "Stops and targets fill inside the bar",
                      "detail": "how live resting orders behave: a wick through the level exits the trade",
                      **_metrics(sim_i.equity, sim_i.trades, sim_i.daily, years, n, _held(sim_i.trades))})
        first = None
        for a, b in zip(sim_c.trades, sim_i.trades):
            if a["exit_bar"] != b["exit_bar"] or a["entry_bar"] != b["entry_bar"]:
                first = {"entry_time": str(df.index[b["entry_bar"]]),
                         "close_exit_time": str(df.index[a["exit_bar"]]),
                         "intrabar_exit_time": str(df.index[b["exit_bar"]]),
                         "intrabar_exit_price": _r(b["exit_price"], 6)}
                break
        exit_sem.update({
            "intrabar_exits": sim_i.intrabar_exits, "trades_close": len(sim_c.trades),
            "trades_intrabar": len(sim_i.trades),
            "total_return_close_pct": _r((sim_c.equity[-1] - 1.0) * 100.0, 2),
            "total_return_intrabar_pct": _r((sim_i.equity[-1] - 1.0) * 100.0, 2),
            "sharpe_close": _r(sharpe(sim_c.daily), 3), "sharpe_intrabar": _r(sharpe(sim_i.daily), 3),
            "first_difference": first,
            "rules": "levels use only the entry fill and bars before the current one; gaps fill at the "
                     "open; a bar touching both stop and target counts as the stop",
        })

    # benchmarks over the same window ---------------------------------------------------------
    bh = backtest(df, np.ones(n, dtype=np.int8), 0.0, 0.0)
    trades_n, hold = len(net.trades), (float(np.mean([t["bars_held"] for t in net.trades]))
                                       if net.trades else 0.0)
    seed = int(report.get("seed", config.DEFAULT_SEED))
    rt: dict = {"n": 0, "trade_count_matched": trades_n, "avg_hold_matched": _r(hold, 2)}
    if trades_n > 0 and direction == "long_only":
        bank = NullBank(df, fee, slip, seed, fraction=frac)
        rng = bank.rng(7, 1)        # its own stream: never collides with the trial's IS/holdout nulls
        totals, srs = [], []
        for _ in range(N_FULL_NULLS):
            es, xs = _resolve_trades(n, trades_n, hold, rng)
            a = np.asarray(es, dtype=np.int64) + 1
            b = np.asarray(xs, dtype=np.int64)
            le = bank._log_equity(a, b, True)
            totals.append(float(np.expm1(le[-1])) if len(le) else 0.0)
            srs.append(sharpe(np.expm1(np.diff(le))))
        totals_a = np.asarray(totals)
        rt.update({
            "n": N_FULL_NULLS, "seed_stream": [seed, 7, 1],
            "median_total_return_pct": _r(float(np.median(totals_a)) * 100.0, 2),
            "p95_total_return_pct": _r(float(np.quantile(totals_a, 0.95)) * 100.0, 2),
            "median_sharpe": _r(float(np.median(srs)), 3),
            "strategy_beats_share": _r(float(np.mean(totals_a < net.total_return)), 4),
        })
    elif direction != "long_only":
        rt["note"] = "random-timing benchmark over the full window is computed for long-only strategies"
    gap = (steps[0]["total_return_pct"] or 0.0) - (steps[1]["total_return_pct"] or 0.0)
    fill_note = (f"Same-close and next-open fills differ by {abs(gap):.2f} percentage points here: on a "
                 "24/7 market the next open is almost the signal close. Fill timing matters most where "
                 "markets gap overnight (stocks, index futures, NIFTY).")
    return {
        "available": True,
        "fill_timing_note": fill_note,
        "window": {"start": str(df.index[0]), "end": str(df.index[-1]), "bars": n, "years": _r(years, 2),
                   "asset": inp.get("asset"), "timeframe": inp.get("timeframe")},
        "steps": steps,
        "benchmarks": {
            "buy_hold": {"label": f"Buy and hold {str(inp.get('asset', '')).replace('USDT', '')}",
                         **_metrics(bh.equity, bh.trades, bh.daily_returns, years, n)},
            "random_timing": rt,
        },
        "exit_semantics": exit_sem,
        "consistency": {"stored_total_return": _r(float(stored), 9), "recomputed_total_return":
                        _r(net.total_return, 9), "ok": True},
    }


def compare_claim(decomp: dict, metric: str | None, value: float | None) -> dict | None:
    if not metric or value is None or not decomp.get("available"):
        return None
    label, unit = CLAIM_METRICS[metric]
    by_id = {s["id"]: s for s in decomp["steps"]}
    measured = {sid: by_id[sid].get(metric) for sid in by_id}
    net = measured.get("net")
    return {"metric": metric, "label": label, "unit": unit, "claimed": value, "measured": measured,
            "gap_vs_net": _r(None if net is None else net - value, 3)}


def claim_check(report: dict, df_full: pd.DataFrame, source: str | None, *, metric: str | None = None,
                value: float | None = None, note: str | None = None, declared_tries: int | None = None,
                decomp: dict | None = None) -> dict:
    """The full on-demand answer. `decomp` lets the caller pass a cached decomposition."""
    inp = report.get("input") or {}
    fmt = inp.get("format_detected") or inp.get("format_requested") or "auto"
    d = decomp if decomp is not None else decomposition(report, df_full)
    out = dict(d)
    out["claim"] = compare_claim(d, metric, value)
    if out["claim"] is not None:
        out["claim"]["note"] = note
    out["transplant"] = transplant(source, fmt, inp.get("asset", ""), inp.get("timeframe", ""), note)
    out["honest_n"] = honest_n(report, declared_tries)
    out["disclaimer"] = config.DISCLAIMER
    return out
