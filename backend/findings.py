"""Deterministic findings (protocol v2): ranked, number-backed statements about a trial.

Every finding carries the evidence it was computed from and, where useful, treatment codes
("rx") that the Strategy Doctor knows how to apply:
  REDUCE_TURNOVER, WIDER_THRESHOLDS, REGIME_FILTER, VOL_FILTER, EXIT_REWORK, CONFIRMATION
No language model is involved here; Claude only phrases the summary from these findings.
"""
from __future__ import annotations

import re
from typing import Any

from backend import config

SEVERITY_ORDER = {"critical": 0, "warning": 1, "info": 2, "positive": 3}
RX_LABELS = {
    "REDUCE_TURNOVER": "Trade less often (hold longer, confirm signals)",
    "WIDER_THRESHOLDS": "Demand stronger signals (wider thresholds)",
    "REGIME_FILTER": "Only trade with the trend (regime filter)",
    "VOL_FILTER": "Avoid the wrong volatility regime (volatility filter)",
    "EXIT_REWORK": "Rework the exits (trailing / time / ATR stops)",
    "CONFIRMATION": "Add a confirming condition (volume, momentum)",
}


def _p(x: float | None) -> str:
    if x is None:
        return "n/a"
    v = 100.0 * float(x)
    if 99.0 < abs(v) < 100.0:
        return f"{v:.1f}%"
    return f"{v:.0f}%"


def _pct_vs(x: float | None, th: float) -> str:
    from backend.verdict import _pct
    return _pct(x, th)


def _s(x: float | None, nd: int = 2) -> str:
    return "n/a" if x is None else f"{float(x):+.{nd}f}"


def _get(d: dict | None, *path: str, default: Any = None) -> Any:
    cur: Any = d or {}
    for k in path:
        if not isinstance(cur, dict):
            return default
        cur = cur.get(k)
        if cur is None:
            return default
    return cur


def build_findings(report: dict) -> list[dict]:
    edge = report.get("edge") or {}
    st = report.get("stats") or {}
    verdict = report.get("verdict") or {}
    gates = {g["id"]: g for g in (verdict.get("gates") or [])}
    inp = report.get("input") or {}
    asset = (inp.get("asset") or "the market").replace("USDT", "")
    costs = edge.get("costs") or {}
    market = edge.get("market") or {}
    inert = edge.get("inert") or {}
    trades = edge.get("trades") or {}
    fam = edge.get("family") or {}
    years = edge.get("years") or {}
    regs = edge.get("regimes") or {}
    reps = edge.get("replication") or []
    dd = edge.get("drawdowns") or {}
    ledger = report.get("ledger") or {}
    out: list[dict] = []

    def add(fid: str, severity: str, title: str, detail: str, evidence: dict | None = None,
            rx: list[str] | None = None) -> None:
        out.append({"id": fid, "severity": severity, "title": title, "detail": detail,
                    "evidence": evidence or {}, "rx": rx or []})

    # --- costs -----------------------------------------------------------------
    g_sr, n_sr = costs.get("gross_is_sharpe"), costs.get("net_is_sharpe")
    be, assumed = costs.get("breakeven_bps_per_side"), costs.get("assumed_bps_per_side")
    tpy = costs.get("trades_per_year")
    status = costs.get("breakeven_status")
    if g_sr is not None and n_sr is not None:
        if g_sr <= 0 and status != "no trades":
            add("costs", "critical", "No edge even before costs",
                f"With zero fees and slippage its in-sample Sharpe is {_s(g_sr)}, so cutting costs cannot rescue it.",
                {"gross_is_sharpe": g_sr}, ["CONFIRMATION", "REGIME_FILTER"])
        elif be is not None and assumed and be < assumed:
            add("costs", "critical", "Costs eat the edge",
                f"Gross in-sample Sharpe {_s(g_sr)} becomes {_s(n_sr)} after {assumed:.0f} bps per side on "
                f"about {tpy:.0f} trades a year. It only breaks even at {be:.1f} bps per side.",
                {"gross_is_sharpe": g_sr, "net_is_sharpe": n_sr, "breakeven_bps_per_side": be,
                 "assumed_bps_per_side": assumed, "trades_per_year": tpy},
                ["REDUCE_TURNOVER", "WIDER_THRESHOLDS"])
        elif status == "above 100 bps" or (costs.get("headroom_x") or 0) >= 2:
            hx = costs.get("headroom_x")
            txt = (f"stays profitable above 100 bps per side" if status == "above 100 bps"
                   else f"stays profitable up to {be:.1f} bps per side, {hx:.1f}x the {assumed:.0f} bps assumed")
            add("costs", "positive", "Cost-resilient",
                f"Gross Sharpe {_s(g_sr)}, net {_s(n_sr)}; it {txt}.",
                {"breakeven_bps_per_side": be, "headroom_x": hx})
        elif be is not None and assumed:
            add("costs", "warning", "Thin cost margin",
                f"It breaks even at {be:.1f} bps per side, only {costs.get('headroom_x') or 0:.1f}x the "
                f"{assumed:.0f} bps assumed; a costlier venue would erase it.",
                {"breakeven_bps_per_side": be, "assumed_bps_per_side": assumed}, ["REDUCE_TURNOVER"])

    # --- timing (E1) ---------------------------------------------------------------
    e1 = gates.get("E1")
    expo = market.get("exposure_is")
    tc = inert.get("is_trades")
    if e1:
        if e1["pass"] and (n_sr is None or n_sr > 0):
            add("timing", "positive", "Real timing skill",
                f"It beats {_p(e1['value'])} of {inert.get('n_is', 256)} random-timing strategies with the same "
                f"{_p(expo)} time in market and {tc} trades.",
                {"random_pct": e1["value"], "exposure": expo, "is_trades": tc})
        elif e1["pass"]:
            add("timing", "info", "Better timing than random, still unprofitable",
                f"It beats {_p(e1['value'])} of random-timing strategies with the same {_p(expo)} time in "
                f"market and {tc} trades, but its in-sample Sharpe after costs is {_s(n_sr)}.",
                {"random_pct": e1["value"], "net_is_sharpe": n_sr}, ["REDUCE_TURNOVER"])
        else:
            sev = "critical" if not any(f["id"] == "costs" and f["severity"] == "critical" for f in out) else "warning"
            add("timing", sev, "No timing skill after costs",
                f"Random entries with the same {_p(expo)} time in market and {tc} trades do as well: it beats "
                f"only {_p(e1['value'])} of them (needs {_p(e1['threshold'])}).",
                {"random_pct": e1["value"], "gross_random_pct": costs.get("gross_random_pct"),
                 "exposure": expo}, ["CONFIRMATION", "REGIME_FILTER"])

    # --- significance (E2) ---------------------------------------------------------
    e2 = gates.get("E2")
    n_trials = _get(st, "dsr_detail", "N")
    if e2 and e1 and e1["pass"] and (n_sr is None or n_sr > 0):
        if e2["pass"]:
            add("selection", "positive", "Survives multiple testing",
                f"Deflated Sharpe probability {e2['value']:.2f} after accounting for {n_trials} look-alike variants.",
                {"dsr": e2["value"], "n_trials": n_trials})
        else:
            add("selection", "critical", "Luck after selection",
                f"After {n_trials} look-alike variants the probability its true Sharpe beats luck is "
                f"{_pct_vs(e2['value'], e2['threshold'])} (needs {_p(e2['threshold'])}).",
                {"dsr": e2["value"], "n_trials": n_trials}, ["WIDER_THRESHOLDS"])

    # --- holdout (E3) ---------------------------------------------------------------
    e3 = gates.get("E3")
    bh_ret = market.get("holdout_bh_return")
    split = report.get("split") or {}
    if bh_ret is not None and bh_ret < 0:
        add("holdout_market", "info", "The holdout was a falling market",
            f"{asset} returned {_p(bh_ret)} during the holdout ({str(split.get('holdout_start', ''))[:10]} to "
            f"{str(split.get('holdout_end', ''))[:10]}); the strategy returned {_p(market.get('holdout_return'))}. "
            "PLACEBO judges it against random timing in the same window, not against zero.",
            {"holdout_bh_return": bh_ret, "holdout_return": market.get("holdout_return")})
    if e3:
        if e3.get("value") is None:
            add("holdout", "warning", "Holdout too thin to test",
                f"{e3.get('note') or 'Not enough holdout trades'}; persistence out of sample is unknown.",
                {"holdout_trades": inert.get("holdout_trades")}, ["REDUCE_TURNOVER"])
        elif e3["pass"] and (st.get("holdout_sharpe") or 0) > 0:
            add("holdout", "positive", "Holds up out of sample",
                f"On the unseen holdout it beats {_p(e3['value'])} of random entries with the same exposure "
                f"(holdout Sharpe {_s(st.get('holdout_sharpe'))}).",
                {"holdout_random_pct": e3["value"], "holdout_sharpe": st.get("holdout_sharpe")})
        elif e3["pass"]:
            add("holdout", "info", "Beats random timing out of sample, but lost money",
                f"On the unseen holdout it beats {_p(e3['value'])} of random entries with the same exposure, "
                f"yet its holdout Sharpe is {_s(st.get('holdout_sharpe'))}.",
                {"holdout_random_pct": e3["value"], "holdout_sharpe": st.get("holdout_sharpe")})
        else:
            add("holdout", "critical", "Died out of sample",
                f"On the unseen holdout it beats only {_p(e3['value'])} of random entries (needs "
                f"{_p(e3['threshold'])}); holdout Sharpe {_s(st.get('holdout_sharpe'))}.",
                {"holdout_random_pct": e3["value"], "holdout_sharpe": st.get("holdout_sharpe")},
                ["REGIME_FILTER", "VOL_FILTER"])

    # --- evidence (E4) and concentration ------------------------------------------
    n_tr = trades.get("n") or 0
    if n_tr < config.TH_MIN_TRADES:
        add("evidence", "critical", "Too few trades to tell",
            f"Only {n_tr} in-sample trades (needs {config.TH_MIN_TRADES}); a handful of lucky trades can "
            "make any backtest look good.", {"is_trades": n_tr}, ["CONFIRMATION"])
    share = trades.get("top3_share_of_net")
    if share is not None and share >= 0.6 and n_tr >= 3:
        wo = trades.get("net_without_top3_pct")
        extra = (f" Without them the strategy would have lost {abs(wo):.1f}% in summed trade returns."
                 if wo is not None and wo < 0 else "")
        add("concentration", "warning", "Profit hangs on a few trades",
            f"Its 3 best trades make {_p(share)} of the net profit across {n_tr} trades.{extra}",
            {"top3_share_of_net": share, "net_without_top3_pct": wo}, ["CONFIRMATION"])

    # --- market exposure -----------------------------------------------------------
    beta = _get(market, "is", "beta")
    at = _get(market, "is", "alpha_t")
    aa = _get(market, "is", "alpha_ann")
    if beta is not None:
        if at is not None and at >= 2.0:
            add("alpha", "positive", "Alpha beyond market exposure",
                f"After removing its beta of {beta:.2f} to {asset}, it earns {_p(aa)} a year (t-stat {at:.1f}).",
                {"beta": beta, "alpha_ann": aa, "alpha_t": at})
        elif at is not None and at <= -2.0:
            add("alpha", "warning", "Loses beyond its market exposure",
                f"After removing its beta of {beta:.2f} to {asset}, it loses {_p(abs(aa or 0))} a year "
                f"(t-stat {at:.1f}): the timing itself costs money.",
                {"beta": beta, "alpha_ann": aa, "alpha_t": at}, ["REDUCE_TURNOVER"])
        elif beta >= 0.3:
            add("alpha", "info", "Mostly market exposure",
                f"Beta to {asset} is {beta:.2f}; the alpha left over is {_p(aa)} a year with t-stat "
                f"{(at if at is not None else 0):.1f}, which is not significant.",
                {"beta": beta, "alpha_ann": aa, "alpha_t": at}, ["REGIME_FILTER"])

    # --- robustness across look-alikes (E5) ----------------------------------------
    rate = fam.get("rate")
    pct = st.get("placebo_percentile")
    if rate is not None:
        if rate >= config.TH_FAMILY_SKILL:
            add("family", "positive", "The idea is robust",
                f"{_p(rate)} of its {fam.get('n')} AI look-alikes also beat random timing, so the edge does not "
                "depend on these exact settings.", {"family_skill": rate, "n": fam.get("n")})
        elif rate < 0.2:
            add("family", "warning", "Few look-alikes share the edge",
                f"Only {_p(rate)} of its {fam.get('n')} AI look-alikes beat random timing; whatever edge exists "
                "depends on the exact settings.", {"family_skill": rate, "n": fam.get("n")},
                ["WIDER_THRESHOLDS"])
        else:
            add("family", "info", "Some look-alikes share the edge",
                f"{_p(rate)} of its {fam.get('n')} AI look-alikes beat random timing.",
                {"family_skill": rate, "n": fam.get("n")})
    if pct is not None:
        rank, of = st.get("placebo_rank"), st.get("of")
        if pct >= config.TH_PLACEBO_PCT:
            add("specificity", "positive", "Beats its own look-alikes",
                f"It ranks {rank} of {of} against its AI look-alikes (percentile {pct:.2f}).",
                {"placebo_percentile": pct, "rank": rank, "of": of})
        elif pct <= 0.2:
            add("specificity", "info", "Most look-alikes do better",
                f"It ranks {rank} of {of}: {_p(1 - pct)} of its AI look-alikes beat it, so these settings are a "
                "weak version of the idea.", {"placebo_percentile": pct, "rank": rank, "of": of})

    # --- years ---------------------------------------------------------------------
    bs = years.get("best_year_share_of_gains")
    ny = years.get("years") or 0
    if bs is not None and bs >= 0.6 and ny >= 3:
        add("years", "warning", "One year carried it",
            f"{years.get('best_year')} made {_p(bs)} of all gains; positive years: "
            f"{years.get('years_positive')} of {ny}.", {"best_year": years.get("best_year"), "share": bs},
            ["REGIME_FILTER"])
    elif ny >= 3 and (years.get("years_beat_matched") or 0) / ny >= 0.7:
        add("years", "positive", "Consistent across years",
            f"It beat an exposure-matched buy-and-hold in {years.get('years_beat_matched')} of {ny} years.",
            {"years_beat_matched": years.get("years_beat_matched"), "years": ny})

    # --- regimes -------------------------------------------------------------------
    for table, rx, noun in (("trend", "REGIME_FILTER", "trend"), ("volatility", "VOL_FILTER", "volatility")):
        rows = [r for r in (regs.get(table) or [])
                if r.get("days", 0) >= 60 and r.get("strategy_ann_return") is not None]
        if len(rows) < 2:
            continue
        worst = min(rows, key=lambda r: r["strategy_ann_return"])
        best = max(rows, key=lambda r: r["strategy_ann_return"])
        if worst["strategy_ann_return"] < 0 < best["strategy_ann_return"]:
            where = (f"{worst['regime']}s" if table == "trend" else f"{worst['regime']} volatility")
            other = (f"{best['regime']}s" if table == "trend" else f"{best['regime']} volatility")
            add(f"regime_{table}", "info", f"Loses in {where}",
                f"Annualised {_p(worst['strategy_ann_return'])} in {where} ({worst['days']} days) vs "
                f"{_p(best['strategy_ann_return'])} in {other}.",
                {"worst": worst, "best": best, "dimension": noun}, [rx])

    # --- replication ---------------------------------------------------------------
    good = [r for r in reps if r.get("random_pct") is not None]
    if len(good) >= 2:
        names = "/".join(r["asset"].replace("USDT", "") for r in good)
        pcts = "/".join(_p(r["random_pct"]) for r in good)
        if all(r["random_pct"] >= 0.9 for r in good):
            add("replication", "positive", "Replicates on other coins",
                f"The same rules, untouched, beat {pcts} of random timing on {names}.",
                {"replication": good})
        elif all(r["random_pct"] < 0.5 for r in good):
            add("replication", "warning", "Does not replicate",
                f"The same rules beat only {pcts} of random timing on {names}; the result looks specific to "
                f"{asset}.", {"replication": good})

    # --- drawdowns -----------------------------------------------------------------
    mdd = dd.get("max_drawdown")
    if mdd is not None and mdd <= -0.35:
        add("drawdown", "warning", "Deep drawdowns",
            f"Worst drawdown {_p(mdd)}; longest time under water {dd.get('longest_underwater_days') or 0:.0f} days.",
            {"max_drawdown": mdd, "longest_underwater_days": dd.get("longest_underwater_days")},
            ["EXIT_REWORK"])

    # --- enough look-alikes (E6, protocol v2.1) ------------------------------------------
    e6 = gates.get("E6")
    if e6 and not e6["pass"]:
        add("lookalikes", "critical", "Too few look-alikes to judge",
            f"Only {e6['value'] or 0} distinct AI look-alikes survived de-duplication (needs {e6['threshold']}): "
            "simple rules make variants that trade almost identically, so the deflated Sharpe and the "
            "family-skill check rest on too few variants to trust.",
            {"n_distinct": e6["value"], "threshold": e6["threshold"]})

    # --- honest iteration ledger -----------------------------------------------------
    looks = ledger.get("holdout_looks_before") or 0
    if looks >= 1:
        add("ledger", "warning", "Holdout already used",
            f"This lineage has looked at the holdout {looks} time(s) before; each look makes "
            "out-of-sample numbers more optimistic.", {"holdout_looks_before": looks})

    out.sort(key=lambda f: SEVERITY_ORDER.get(f["severity"], 9))
    return out


def rx_from_findings(findings: list[dict]) -> list[str]:
    seen: list[str] = []
    for f in findings:
        if f["severity"] in ("critical", "warning", "info"):
            for r in f.get("rx") or []:
                if r not in seen:
                    seen.append(r)
    return seen


# ----------------------------------------------------------------------------- grounding check
_NUM = re.compile(r"(?<![A-Za-z_])[+\-−]?\d[\d,]*(?:\.\d+)?")


def _numbers(text: str) -> list[tuple[float, int]]:
    out = []
    for m in _NUM.finditer(text.replace("−", "-")):
        tok = m.group(0).replace(",", "")
        try:
            v = float(tok)
        except ValueError:
            continue
        dec = len(tok.split(".")[1]) if "." in tok else 0
        out.append((v, dec))
    return out


def ungrounded_numbers(text: str, source: str) -> list[float]:
    """Numbers in `text` that cannot be traced to `source` (allowing rounding, % and sign)."""
    allowed = [v for v, _ in _numbers(source)]
    cands: list[float] = []
    for a in allowed:
        cands.extend([abs(a), abs(a) * 100.0, abs(a) / 100.0])
    bad = []
    for v, dec in _numbers(text):
        av = abs(v)
        if av <= 10 and dec == 0:
            continue  # small counts ("3 best trades", "2 years")
        tol = 0.5 * (10.0 ** (-dec)) + 1e-9
        if not any(abs(av - c) <= tol for c in cands):
            bad.append(v)
    return bad
