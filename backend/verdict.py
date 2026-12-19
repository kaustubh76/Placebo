"""Pre-registered verdict rules (PROTOCOL.md)."""
from __future__ import annotations

from backend import config

VERDICT_LABELS = {
    "UNTRIALABLE": "⚪ UNTRIALABLE",
    "FAILED_SAFETY": "🔴 FAILED SAFETY",
    "APPROVED": "🟢 APPROVED",
    "NO_BETTER_THAN_PLACEBO": "🟡 NO BETTER THAN PLACEBO",
}
VERDICT_SHORT = {
    "UNTRIALABLE": "UNTRIALABLE",
    "FAILED_SAFETY": "FAILED SAFETY",
    "APPROVED": "APPROVED",
    "NO_BETTER_THAN_PLACEBO": "NO BETTER THAN PLACEBO",
}
VERDICT_EMOJI = {
    "UNTRIALABLE": "⚪",
    "FAILED_SAFETY": "🔴",
    "APPROVED": "🟢",
    "NO_BETTER_THAN_PLACEBO": "🟡",
}


DIAGNOSIS_TITLES = {
    "FAILED_SAFETY": "Caught reading the future",
    "UNTRIALABLE": "Could not be tried fairly",
    "COSTS_ATE_EDGE": "Costs ate the edge",
    "LOSES_MONEY": "Loses money anyway",
    "MARKET_RIDE": "Just riding the market",
    "NO_SIGNAL": "No signal",
    "THIN_EVIDENCE": "Too few trades to tell",
    "NOT_SIGNIFICANT": "Luck after selection",
    "DIED_OUT_OF_SAMPLE": "Died out of sample",
    "FRAGILE_PEAK": "Fragile peak",
    "THIN_PLACEBO": "Too few look-alikes to judge",
    "ROBUST_EDGE": "Robust edge",
    "SPECIFIC_EDGE": "Specific edge",
}


def _pct(x: float | None, vs: float | None = None) -> str:
    """Percent with enough precision that a value just under a threshold never prints as equal."""
    if x is None:
        return "n/a"
    v = 100.0 * float(x)
    if vs is not None:
        t = 100.0 * float(vs)
        for nd in (0, 1, 2):
            if (v < t) == (round(v, nd) < round(t, nd)) and round(v, nd) != round(t, nd):
                return f"{v:.{nd}f}%"
        return f"{v:.2f}%"
    return f"{v:.0f}%"


def _num(x: float | None, nd: int = 2, sign: bool = False) -> str:
    if x is None:
        return "n/a"
    return f"{float(x):+.{nd}f}" if sign else f"{float(x):.{nd}f}"


def gate_diagnosis(code: str, reason: str | None = None) -> dict:
    if code == "FAILED_SAFETY":
        return {"code": "FAILED_SAFETY", "title": DIAGNOSIS_TITLES["FAILED_SAFETY"],
                "headline": reason or ("Its signals changed when future bars were hidden or shuffled, "
                                       "so its backtest used information it could not have had.")}
    return {"code": "UNTRIALABLE", "title": DIAGNOSIS_TITLES["UNTRIALABLE"],
            "headline": reason or "A faithful, safe trial could not be constructed."}


def evaluate_gates(m: dict) -> list[dict]:
    """Protocol v2.1 gates E1-E6 from a metrics dict (see PROTOCOL.md)."""
    ho_ok_n = (m.get("holdout_trades") or 0) >= config.TH_MIN_HOLDOUT_TRADES
    ho_pct = m.get("holdout_random_pct") if ho_ok_n else None
    fam = m.get("family_skill")
    spct = m.get("placebo_pct")
    e5_pass = bool((fam is not None and fam >= config.TH_FAMILY_SKILL)
                   or (spct is not None and spct >= config.TH_PLACEBO_PCT))
    return [
        {"id": "E1", "name": "Timing skill",
         "question": "Does it beat random entries with the same exposure and turnover?",
         "value": m.get("random_pct"), "threshold": config.TH_RANDOM_PCT, "unit": "percentile",
         "pass": bool(m.get("random_pct") is not None and m["random_pct"] >= config.TH_RANDOM_PCT)},
        {"id": "E2", "name": "Survives selection",
         "question": f"Is the Sharpe still significant after {m.get('n_trials')} look-alike variants?",
         "value": m.get("dsr"), "threshold": config.TH_DSR, "unit": "probability",
         "pass": bool(m.get("dsr") is not None and m["dsr"] >= config.TH_DSR)},
        {"id": "E3", "name": "Holds out of sample",
         "question": "On the unseen holdout, does it still beat random timing?",
         "value": ho_pct, "threshold": config.TH_HOLDOUT_RANDOM_PCT, "unit": "percentile",
         "note": None if ho_ok_n else f"only {m.get('holdout_trades') or 0} holdout trades "
                                      f"(needs {config.TH_MIN_HOLDOUT_TRADES})",
         "pass": bool(ho_pct is not None and ho_pct >= config.TH_HOLDOUT_RANDOM_PCT)},
        {"id": "E4", "name": "Enough evidence",
         "question": "Are there enough in-sample trades to tell skill from luck?",
         "value": m.get("is_trades"), "threshold": config.TH_MIN_TRADES, "unit": "trades",
         "pass": bool((m.get("is_trades") or 0) >= config.TH_MIN_TRADES)},
        {"id": "E5", "name": "Robust, not a lucky pick",
         "question": "Do most AI look-alikes share the edge, or does yours clearly beat them?",
         "value": fam, "threshold": config.TH_FAMILY_SKILL, "unit": "share",
         "alt_value": spct, "alt_threshold": config.TH_PLACEBO_PCT,
         "pass": e5_pass},
        {"id": "E6", "name": "Enough look-alikes",
         "question": "Are there enough distinct AI look-alikes to trust the deflated Sharpe and robustness checks?",
         "value": m.get("n_lookalikes"), "threshold": config.TH_MIN_LOOKALIKES, "unit": "look-alikes",
         "pass": bool((m.get("n_lookalikes") or 0) >= config.TH_MIN_LOOKALIKES)},
    ]


def _headline(code: str, m: dict) -> str:
    cost = m.get("assumed_bps_per_side")
    if code == "COSTS_ATE_EDGE":
        be = m.get("breakeven_bps_per_side")
        be_txt = f"{be:.1f} bps" if be is not None else "unknown"
        if (m.get("random_pct") or 0) >= config.TH_RANDOM_PCT:
            return (f"Its timing beats {_pct(m.get('random_pct'))} of random entries, but it loses money after "
                    f"costs: gross Sharpe {_num(m.get('gross_is_sharpe'), sign=True)} becomes "
                    f"{_num(m.get('is_sharpe'), sign=True)} at {_num(cost, 0)} bps per side over "
                    f"{_num(m.get('trades_per_year'), 0)} trades a year. Break-even is {be_txt} per side.")
        return (f"Before costs its timing beats {_pct(m.get('gross_random_pct'))} of random entries; "
                f"after {_num(cost, 0)} bps per side it beats only {_pct(m.get('random_pct'))}. "
                f"Break-even cost is {be_txt} per side at {_num(m.get('trades_per_year'), 0)} trades a year.")
    if code == "LOSES_MONEY":
        return (f"It beats {_pct(m.get('random_pct'))} of random entries with the same exposure, but even "
                f"before costs its in-sample Sharpe is {_num(m.get('gross_is_sharpe'), sign=True)}: it simply "
                "loses less than random timing.")
    if code == "MARKET_RIDE":
        return (f"Its {_num(m.get('is_sharpe'), sign=True)} in-sample Sharpe is what random entries with the "
                f"same {_pct(m.get('exposure'))} time in market get: it beats only "
                f"{_pct(m.get('random_pct'), config.TH_RANDOM_PCT)} of them.")
    if code == "NO_SIGNAL":
        return (f"In-sample Sharpe {_num(m.get('is_sharpe'), sign=True)} after costs; it beats only "
                f"{_pct(m.get('random_pct'))} of random entries with the same exposure.")
    if code == "THIN_EVIDENCE":
        if (m.get("is_trades") or 0) < config.TH_MIN_TRADES:
            share = m.get("top3_share_of_net")
            tail = (f"; its 3 best trades make {_pct(share)} of the net profit" if share is not None else "")
            return f"Only {m.get('is_trades')} in-sample trades (needs {config.TH_MIN_TRADES}){tail}."
        return (f"Only {m.get('holdout_trades') or 0} trades in the unseen holdout "
                f"(needs {config.TH_MIN_HOLDOUT_TRADES}), so persistence cannot be tested.")
    if code == "NOT_SIGNIFICANT":
        return (f"Timing beats {_pct(m.get('random_pct'))} of random entries, but after "
                f"{m.get('n_trials')} look-alike variants the chance its true Sharpe beats luck is "
                f"{_pct(m.get('dsr'), config.TH_DSR)} (needs {_pct(config.TH_DSR)}).")
    if code == "DIED_OUT_OF_SAMPLE":
        return (f"On the unseen holdout it beats only {_pct(m.get('holdout_random_pct'), config.TH_HOLDOUT_RANDOM_PCT)} of random entries "
                f"(needs {_pct(config.TH_HOLDOUT_RANDOM_PCT)}); holdout Sharpe "
                f"{_num(m.get('holdout_sharpe'), sign=True)} vs buy-and-hold {_num(m.get('bh_holdout_sharpe'), sign=True)}.")
    if code == "THIN_PLACEBO":
        return (f"Only {m.get('n_lookalikes') or 0} distinct AI look-alikes survived de-duplication (needs "
                f"{config.TH_MIN_LOOKALIKES}), so the deflated Sharpe and robustness checks cannot be trusted; "
                "simple rules make variants that trade almost identically.")
    if code == "FRAGILE_PEAK":
        return (f"Only {_pct(m.get('family_skill'))} of its {m.get('n_siblings')} AI look-alikes share the "
                f"edge, and it ranks {m.get('rank')} of {m.get('of')} among them.")
    if code == "ROBUST_EDGE":
        return (f"Beats {_pct(m.get('random_pct'))} of random entries, survives {m.get('n_trials')} variants "
                f"(DSR {_num(m.get('dsr'))}) and still beats {_pct(m.get('holdout_random_pct'))} out of sample; "
                f"{_pct(m.get('family_skill'))} of its look-alikes share the edge, so the idea works, "
                "not just these numbers.")
    if code == "SPECIFIC_EDGE":
        return (f"Beats {_pct(m.get('random_pct'))} of random entries, survives {m.get('n_trials')} variants "
                f"(DSR {_num(m.get('dsr'))}), holds out of sample ({_pct(m.get('holdout_random_pct'))}) and "
                f"beats {_pct(m.get('placebo_pct'))} of its own look-alikes.")
    return ""


def metrics_from_report(report: dict) -> dict:
    """The gate/diagnosis inputs, read from a report's stored numbers (pure; no recomputation)."""
    st = report.get("stats") or {}
    edge = report.get("edge") or {}
    costs = edge.get("costs") or {}
    market = edge.get("market") or {}

    def r4(x):
        return None if x is None else round(float(x), 4)

    return {
        "random_pct": r4(st.get("random_percentile")),
        "gross_random_pct": costs.get("gross_random_pct"),
        "gross_is_sharpe": costs.get("gross_is_sharpe"),
        "dsr": r4(st.get("dsr")), "n_trials": st.get("n_trials") or (st.get("dsr_detail") or {}).get("N"),
        "holdout_random_pct": r4(st.get("holdout_random_percentile")),
        "holdout_trades": int(st.get("holdout_trades") or 0), "is_trades": int(st.get("is_trades") or 0),
        "family_skill": (edge.get("family") or {}).get("rate"), "placebo_pct": r4(st.get("placebo_percentile")),
        "rank": st.get("placebo_rank"), "of": st.get("of"),
        "n_siblings": (st.get("of") or 1) - 1,
        "is_sharpe": r4(st.get("candidate_is_sharpe")), "holdout_sharpe": r4(st.get("holdout_sharpe")),
        "bh_holdout_sharpe": market.get("holdout_bh_sharpe"), "exposure": market.get("exposure_is"),
        "breakeven_bps_per_side": costs.get("breakeven_bps_per_side"),
        "assumed_bps_per_side": costs.get("assumed_bps_per_side"),
        "trades_per_year": costs.get("trades_per_year"),
        "top3_share_of_net": (edge.get("trades") or {}).get("top3_share_of_net"),
        "n_lookalikes": (report.get("placebo") or {}).get("n_distinct"),
    }


def decide_v2(m: dict) -> dict:
    """Protocol v2 verdict + single diagnosis (fixed priority) for a trial that passed safety."""
    gates = evaluate_gates(m)
    g = {x["id"]: x for x in gates}
    if all(x["pass"] for x in gates):
        code = "APPROVED"
        fam = m.get("family_skill")
        dcode = "ROBUST_EDGE" if (fam is not None and fam >= config.TH_FAMILY_SKILL) else "SPECIFIC_EDGE"
    else:
        code = "NO_BETTER_THAN_PLACEBO"
        if not g["E1"]["pass"]:
            gp = m.get("gross_random_pct")
            if gp is not None and gp >= config.TH_RANDOM_PCT:
                dcode = "COSTS_ATE_EDGE"
            elif (m.get("is_sharpe") or 0) > 0:
                dcode = "MARKET_RIDE"
            else:
                dcode = "NO_SIGNAL"
        elif (m.get("is_sharpe") or 0) <= 0:
            # better timing than random, but still unprofitable
            dcode = "COSTS_ATE_EDGE" if (m.get("gross_is_sharpe") or 0) > 0 else "LOSES_MONEY"
        elif not g["E4"]["pass"]:
            dcode = "THIN_EVIDENCE"
        elif not g["E6"]["pass"]:
            dcode = "THIN_PLACEBO"
        elif not g["E2"]["pass"]:
            dcode = "NOT_SIGNIFICANT"
        elif not g["E3"]["pass"]:
            dcode = "THIN_EVIDENCE" if g["E3"].get("value") is None else "DIED_OUT_OF_SAMPLE"
        else:
            dcode = "FRAGILE_PEAK"
    reasons = [f"{x['id']} {x['name']}: {'pass' if x['pass'] else 'fail'}" for x in gates]
    return {
        "code": code, "label": VERDICT_LABELS[code], "short": VERDICT_SHORT[code],
        "emoji": VERDICT_EMOJI[code], "reasons": reasons, "protocol": config.PROTOCOL_VERSION,
        "gates": gates,
        "diagnosis": {"code": dcode, "title": DIAGNOSIS_TITLES[dcode], "headline": _headline(dcode, m)},
        "thresholds": thresholds_v2(),
    }


def thresholds_v2() -> dict:
    return {"random_pct": config.TH_RANDOM_PCT, "dsr": config.TH_DSR,
            "holdout_random_pct": config.TH_HOLDOUT_RANDOM_PCT,
            "min_holdout_trades": config.TH_MIN_HOLDOUT_TRADES,
            "min_trades": config.TH_MIN_TRADES, "family_skill": config.TH_FAMILY_SKILL,
            "placebo_pct": config.TH_PLACEBO_PCT, "min_lookalikes": config.TH_MIN_LOOKALIKES}


def decide(*, untrialable_reason: str | None = None, safety_pass: bool | None = True,
           placebo_pct: float | None = None, dsr: float | None = None,
           holdout_sharpe: float | None = None, random_pct: float | None = None) -> dict:
    """Gate verdicts (UNTRIALABLE / FAILED SAFETY) for every protocol, and the legacy protocol-v1
    rule set for full trials (kept for old reports and tests; new trials use `decide_v2`)."""
    if untrialable_reason:
        out = _decide_v1(untrialable_reason=untrialable_reason)
        out["diagnosis"] = gate_diagnosis("UNTRIALABLE", f"Untrialable: {untrialable_reason}.")
        out["protocol"] = config.PROTOCOL_VERSION
        return out
    if safety_pass is False:
        out = _decide_v1(safety_pass=False)
        out["diagnosis"] = gate_diagnosis("FAILED_SAFETY")
        out["protocol"] = config.PROTOCOL_VERSION
        return out
    return _decide_v1(safety_pass=safety_pass, placebo_pct=placebo_pct, dsr=dsr,
                      holdout_sharpe=holdout_sharpe, random_pct=random_pct)


def _decide_v1(*, untrialable_reason: str | None = None, safety_pass: bool | None = True,
               placebo_pct: float | None = None, dsr: float | None = None,
               holdout_sharpe: float | None = None, random_pct: float | None = None) -> dict:
    if untrialable_reason:
        code = "UNTRIALABLE"
        reasons = [f"untrialable: {untrialable_reason}"]
    elif safety_pass is False:
        code = "FAILED_SAFETY"
        reasons = ["safety test failed"]
    else:
        checks = {
            "placebo_pct>=0.95": (placebo_pct is not None and placebo_pct >= config.TH_PLACEBO_PCT),
            "dsr>=0.95": (dsr is not None and dsr >= config.TH_DSR),
            "holdout_sharpe>0": (holdout_sharpe is not None and holdout_sharpe > config.TH_HOLDOUT_SR),
            "random_pct>=0.95": (random_pct is not None and random_pct >= config.TH_RANDOM_PCT),
        }
        if all(checks.values()):
            code = "APPROVED"
            reasons = ["all four approval conditions met"]
        else:
            code = "NO_BETTER_THAN_PLACEBO"
            reasons = [f"failed: {k}" for k, v in checks.items() if not v]
    return {
        "code": code,
        "label": VERDICT_LABELS[code],
        "short": VERDICT_SHORT[code],
        "emoji": VERDICT_EMOJI[code],
        "reasons": reasons,
        "thresholds": {
            "placebo_pct": config.TH_PLACEBO_PCT, "dsr": config.TH_DSR,
            "holdout_sharpe": config.TH_HOLDOUT_SR, "random_pct": config.TH_RANDOM_PCT,
        },
    }


# the finding that says the same thing as each diagnosis headline (not repeated in the summary)
_DIAG_FINDING = {
    "THIN_PLACEBO": "lookalikes", "COSTS_ATE_EDGE": "costs", "THIN_EVIDENCE": "evidence",
    "NOT_SIGNIFICANT": "selection", "DIED_OUT_OF_SAMPLE": "holdout", "FRAGILE_PEAK": "family",
    "MARKET_RIDE": "timing", "NO_SIGNAL": "timing",
}


def fallback_explanation(report: dict) -> str:
    v = report.get("verdict") or {}
    code = v.get("code", "NO_BETTER_THAN_PLACEBO")
    n = report.get("placebo", {}).get("n_distinct", 0)
    rank = report.get("stats", {}).get("placebo_rank")
    if code == "UNTRIALABLE":
        return (f"UNTRIALABLE: {report.get('untrialable_reason', 'the strategy could not be evaluated')}. "
                "No verdict was given because a faithful, safe trial could not be constructed. "
                "PLACEBO tests strategies; it does not recommend trades.")
    if code == "FAILED_SAFETY":
        fd = (report.get("safety") or {}).get("first_diff") or {}
        where = fd.get("time") or fd.get("line") or "a checkpoint"
        return (f"FAILED SAFETY: the strategy's signals changed when future data was altered or hidden "
                f"({where}), which means it reads information it could not have had. "
                "PLACEBO tests strategies; it does not recommend trades.")
    s = report.get("stats", {})
    diag = v.get("diagnosis") or report.get("diagnosis")
    if diag and v.get("protocol", 1) >= 2:
        parts = [f"{v.get('short', code.replace('_', ' '))}: {diag.get('title')}. {diag.get('headline', '')}"]
        # skip the finding that restates the diagnosis headline, then add the next two
        same = _DIAG_FINDING.get(diag.get("code"))
        extra = [f for f in (report.get("findings") or [])
                 if f.get("detail") and f.get("id") not in ("diagnosis", same)][:2]
        for f in extra:
            parts.append(f["detail"])
        parts.append("PLACEBO tests strategies; it does not recommend trades.")
        return " ".join(p.strip() for p in parts if p and p.strip())
    if code == "APPROVED":
        return (f"APPROVED: the strategy ranked {rank} of {n + 1} against its placebo siblings "
                f"(placebo percentile {s.get('placebo_percentile', 0):.3f}), Deflated Sharpe probability "
                f"{s.get('dsr', 0):.3f}, holdout Sharpe {s.get('holdout_sharpe', 0):.2f}, and random-placebo "
                f"percentile {s.get('random_percentile', 0):.3f}, meeting all pre-registered thresholds. "
                "PLACEBO tests strategies; it does not recommend trades.")
    return (f"NO BETTER THAN PLACEBO: the strategy ranked {rank} of {n + 1} against its placebo siblings "
            f"(placebo percentile {s.get('placebo_percentile', 0):.3f}), with Deflated Sharpe probability "
            f"{s.get('dsr', 0):.3f} and holdout Sharpe {s.get('holdout_sharpe', 0):.2f}; it did not meet the "
            "pre-registered approval thresholds. PLACEBO tests strategies; it does not recommend trades.")
