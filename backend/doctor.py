"""Strategy Doctor (protocol v2): Ultra-fast writes targeted treatments; PLACEBO tests them honestly.

Pre-registered selection protocol (PROTOCOL.md):
  in-sample = train (first 75%) + validation (last 25%); the holdout stays sealed.
  1. Ultra-fast writes N treatments, each targeting one diagnosed weakness (rx code).
  2. Every treatment is scored on train: net Sharpe, timing percentile vs 64 matched random-timing
     nulls; at least 20 train trades to be eligible.
  3. The 5 best train Sharpes go to validation. Winner = best validation Sharpe among finalists whose
     validation timing percentile >= 0.50.
  4. Only the winner's holdout is opened, once. DSR uses N = treatments + look-alikes + lineage tries.
The treatment's description is computed by diffing the JSON (no model prose is trusted).
"""
from __future__ import annotations

import asyncio
import json
import math
import random
import time
from typing import Any, Awaitable, Callable

import numpy as np
import pandas as pd

from backend import config
from backend.dsl.compile import compile_signals, validate_strategy
from backend.engine.backtest import backtest, slice_returns, split_index
from backend.findings import rx_from_findings
from backend.models import prompts
from backend.models.client import ModelResult, ultra_chat
from backend.models.jsonutil import extract_json
from backend.placebo.dedupe import canonical_hash
from backend.placebo.generate import STRATEGY_FORMAT
from backend.stats.dsr import deflated_sharpe
from backend.stats.random_null import NullBank
from backend.stats.rank import nonannual_sharpe, random_percentile, sharpe

N_TREATMENTS = 48
TRAIN_SHARE_OF_IS = 0.75
N_TRAIN_NULLS = 64
N_VAL_NULLS = 128
N_HO_NULLS = 256
MIN_TRAIN_TRADES = 20
N_FINALISTS = 5
VAL_PCT_MIN = 0.50
DEFAULT_RX = ["REDUCE_TURNOVER", "REGIME_FILTER", "EXIT_REWORK", "CONFIRMATION", "VOL_FILTER",
              "WIDER_THRESHOLDS"]

Emit = Callable[[str, dict], Awaitable[None]]


def _r(x: Any, nd: int = 4) -> Any:
    if x is None:
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return round(v, nd) if math.isfinite(v) else None


# ----------------------------------------------------------------------------- treatment variants
def _hint(rx: str, index: int, timeframe: str) -> str:
    r = random.Random(f"placebo-doctor-{rx}-{index}")
    hold = {"1h": (6, 72), "4h": (3, 24), "1d": (2, 10)}.get(timeframe, (3, 30))
    reg = {"1h": (200, 500), "4h": (100, 300), "1d": (50, 200)}.get(timeframe, (100, 300))
    if rx == "REDUCE_TURNOVER":
        v = r.choice(["min_hold", "two_bar", "slower", "min_hold+slower"])
        if v == "min_hold":
            return f"use a minimum hold of {r.randint(*hold)} bars on the signal exit (keep stops outside it)"
        if v == "two_bar":
            return "require the entry condition on two consecutive bars (cond + lag 1)"
        if v == "slower":
            return f"make the signal's indicator windows about {r.choice([1.5, 2, 2.5, 3])}x longer"
        return (f"minimum hold {r.randint(*hold)} bars AND indicator windows about "
                f"{r.choice([1.5, 2])}x longer")
    if rx == "WIDER_THRESHOLDS":
        return f"make every entry threshold about {r.choice([15, 20, 30, 40, 50])}% stricter"
    if rx == "REGIME_FILTER":
        w = r.randint(*reg)
        slope = r.choice([None, 5, 10, 24])
        s = f"regime filter close > sma(close, {w})"
        return s + (f" and sma rising vs {slope} bars ago" if slope else "")
    if rx == "VOL_FILTER":
        side = r.choice(["calm (v < median)", "active (v > median)"])
        return f"vol window {r.choice([20, 30, 48])}, median window {r.choice([200, 300, 500])}, trade only when {side}"
    if rx == "EXIT_REWORK":
        v = r.choice(["trail", "atr", "tp_sl", "time"])
        if v == "trail":
            return f"trailing_stop_pct {r.choice([3, 5, 8, 12])}"
        if v == "atr":
            return f"atr_trail mult {r.choice([2, 2.5, 3, 4])}, window {r.choice([14, 20, 30])}, src {r.choice(['close', 'high'])}"
        if v == "tp_sl":
            sl = r.choice([2, 3, 5, 8])
            return f"take_profit_pct {sl * r.choice([1.5, 2, 3])} with stop_loss_pct {sl}"
        return f"add max_hold_bars {r.randint(hold[0] * 2, hold[1] * 3)} to the original exit via any"
    if rx == "CONFIRMATION":
        v = r.choice(["volume", "momentum", "bullish_bar"])
        if v == "volume":
            return f"volume > {r.choice([1.2, 1.5, 2.0])} * sma(volume, {r.choice([20, 48])})"
        if v == "momentum":
            return f"roc(close, {r.choice([12, 24, 48])}) > 0"
        return "bullish bar: close > open"
    return "apply the treatment with sensible parameters"


# ----------------------------------------------------------------------------- change description
def _feat_sig(f: dict) -> str:
    keys = sorted(k for k in f if k not in ("id",))
    return f"{f.get('op')}(" + ",".join(f"{k}={f[k]}" for k in keys if k != "op" and not isinstance(f[k], dict)) + ")"


def _leaves(expr: Any, out: list[str]) -> None:
    if isinstance(expr, dict):
        for leaf in ("stop_loss_pct", "take_profit_pct", "trailing_stop_pct", "max_hold_bars", "min_hold_bars"):
            if leaf in expr:
                out.append(f"{leaf} {expr[leaf]}")
        if "atr_trail" in expr and isinstance(expr["atr_trail"], dict):
            a = expr["atr_trail"]
            out.append(f"atr_trail {a.get('mult')}x{a.get('window')}")
        for k in ("all", "any"):
            for sub in expr.get(k) or []:
                _leaves(sub, out)
        if "not" in expr:
            _leaves(expr["not"], out)


def describe_change(orig: dict, new: dict) -> str:
    parts: list[str] = []
    of = {f["id"]: f for f in orig.get("features") or []}
    nf = {f["id"]: f for f in new.get("features") or []}
    o_sigs = {_feat_sig(f) for f in of.values()}
    for fid, f in nf.items():
        if fid in of and of[fid].get("op") == f.get("op"):
            for k, v in f.items():
                if k in ("id", "op") or isinstance(v, (dict, list)):
                    continue
                if of[fid].get(k) != v:
                    parts.append(f"{fid}.{k} {of[fid].get(k)}->{v}")
        elif _feat_sig(f) not in o_sigs:
            parts.append(f"+{f.get('op')}" + (f"({f.get('src', '')},{f.get('window', f.get('n', ''))})"
                                              if f.get("window") or f.get("n") else ""))
    for fid in of:
        if fid not in nf:
            parts.append(f"-{fid}")
    if json.dumps(orig.get("entry"), sort_keys=True) != json.dumps(new.get("entry"), sort_keys=True):
        parts.append("entry rule changed")
    lo, ln = [], []
    _leaves(orig.get("exit"), lo)
    _leaves(new.get("exit"), ln)
    for leaf in ln:
        if leaf not in lo:
            parts.append(f"exit +{leaf}")
    for leaf in lo:
        if leaf not in ln:
            parts.append(f"exit -{leaf}")
    if not any(p.startswith("exit") for p in parts) and \
            json.dumps(orig.get("exit"), sort_keys=True) != json.dumps(new.get("exit"), sort_keys=True):
        parts.append("exit rule changed")
    if (orig.get("signal_lag") or 0) != (new.get("signal_lag") or 0):
        parts.append(f"signal_lag {orig.get('signal_lag') or 0}->{new.get('signal_lag') or 0}")
    return "; ".join(parts[:8]) or "minor rewrite"


# ----------------------------------------------------------------------------- scoring
def _score_is(df_is: pd.DataFrame, strategy: dict, fee: float, slip: float, train_end: int) -> dict:
    sig = compile_signals(df_is, strategy, slippage_bps=slip)
    res = backtest(df_is, sig, fee, slip, direction=strategy.get("direction", "long_only"),
                   fraction=float((strategy.get("sizing") or {}).get("fraction", 1.0)))
    tr, va = slice_returns(res.daily_returns, df_is.index, train_end)
    t_tr = [t for t in res.trades if t["entry_bar"] < train_end]
    v_tr = [t for t in res.trades if t["entry_bar"] >= train_end]
    return {
        "res": res, "train_r": tr, "val_r": va, "is_r": res.daily_returns,
        "train_sharpe": sharpe(tr), "train_non": nonannual_sharpe(tr),
        "val_sharpe": sharpe(va), "val_non": nonannual_sharpe(va),
        "is_non": nonannual_sharpe(res.daily_returns),
        "train_trades": len(t_tr),
        "train_hold": float(np.mean([t["bars_held"] for t in t_tr])) if t_tr else 0.0,
        "val_trades": len(v_tr),
        "val_hold": float(np.mean([t["bars_held"] for t in v_tr])) if v_tr else 0.0,
    }


async def _one_treatment(call_fn, candidate: dict, diagnosis: dict, evidence: list[str], rx: str,
                         index: int, timeframe: str, seen: set[str], orig_hash: str) -> tuple[dict | None, list[ModelResult], str | None]:
    hint = _hint(rx, index, timeframe)
    logs: list[ModelResult] = []
    note = None
    for _attempt in range(2):
        user = prompts.doctor_user(candidate, diagnosis, evidence, rx, hint, index)
        if note:
            user += f"\n\nYour previous output was invalid: {note}. Return only a valid strategy JSON object."
        res = await call_fn([{"role": "system", "content": prompts.DOCTOR_SYSTEM},
                             {"role": "user", "content": user}],
                            max_tokens=1800, temperature=0.9, response_format=STRATEGY_FORMAT)
        logs.append(res)
        if not res.ok:
            return None, logs, f"model error: {res.error}"
        obj = extract_json(res.content)
        if obj is None:
            note = "unparseable JSON"
            continue
        obj["asset"], obj["timeframe"] = candidate.get("asset"), candidate.get("timeframe")
        obj["execution"] = candidate.get("execution")
        obj["sizing"] = candidate.get("sizing")
        errs = validate_strategy(obj)
        if errs:
            note = "; ".join(errs[:4])
            continue
        if obj.get("direction") != candidate.get("direction"):
            note = "direction must stay " + str(candidate.get("direction"))
            continue
        h = canonical_hash(obj)
        if h == orig_hash:
            note = "identical to the original strategy; apply the treatment"
            continue
        if h in seen:
            return None, logs, "duplicate treatment"
        seen.add(h)
        return obj, logs, None
    return None, logs, note


async def run_doctor(report: dict, emit: Emit, *, ultra_fn=ultra_chat, n: int = N_TREATMENTS,
                     lineage: dict | None = None, load_fn=None, pool=None,
                     log: list | None = None) -> dict:
    from backend.pipeline import _compute_speed
    if load_fn is None:
        from data.loader import load_klines as load_fn  # noqa: N811
    log = log if log is not None else []
    t0 = time.perf_counter()
    lineage = lineage or {}
    strategy = (report.get("translation") or {}).get("strategy")
    if not strategy:
        raise ValueError("the Doctor needs a trial with a translated strategy")
    inp = report.get("input") or {}
    asset, timeframe = inp.get("asset"), inp.get("timeframe")
    fee = float(inp.get("fee_bps", config.DEFAULT_FEE_BPS))
    slip = float((strategy.get("execution") or {}).get("slippage_bps", inp.get("slippage_bps", config.DEFAULT_SLIPPAGE_BPS)))
    fraction = float((strategy.get("sizing") or {}).get("fraction", 1.0))
    seed = int(report.get("seed", config.DEFAULT_SEED))
    findings = report.get("findings") or []
    diagnosis = report.get("diagnosis") or (report.get("verdict") or {}).get("diagnosis") or {}
    targets = rx_from_findings(findings)
    for d in DEFAULT_RX:
        if len(targets) >= 4:
            break
        if d not in targets:
            targets.append(d)
    evidence = [f["detail"] for f in findings if f.get("severity") in ("critical", "warning")][:5]
    loop = asyncio.get_running_loop()

    async def cpu(fn, *a):
        return await loop.run_in_executor(pool, fn, *a)

    df, _info = await cpu(load_fn, asset, timeframe)
    split = split_index(len(df), config.IS_FRACTION)
    train_end = int(math.floor(split * TRAIN_SHARE_OF_IS))
    df_is = df.iloc[:split]
    bank_train = NullBank(df.iloc[:train_end], fee, slip, seed, fraction=fraction)
    bank_val = NullBank(df.iloc[train_end:split], fee, slip, seed, fraction=fraction)
    split_info = {"train": [str(df.index[0])[:10], str(df.index[train_end - 1])[:10]],
                  "validation": [str(df.index[train_end])[:10], str(df.index[split - 1])[:10]],
                  "holdout": [str(df.index[split])[:10], str(df.index[-1])[:10]]}
    await emit("phase_started", {"phase": "baseline", "label": "Original on train / validation"})

    def pct_vs(bank: NullBank, non: float, tc: int, hold: float, k: int, tag: int) -> float | None:
        if tc <= 0:
            return 0.0
        nulls, _ = bank.sharpes(tc, max(hold, 1.0), k, tag)
        return random_percentile(non, nulls)

    def baseline_work():
        b = _score_is(df_is, strategy, fee, slip, train_end)
        b["train_pct"] = pct_vs(bank_train, b["train_non"], b["train_trades"], b["train_hold"], N_TRAIN_NULLS, 1)
        b["val_pct"] = pct_vs(bank_val, b["val_non"], b["val_trades"], b["val_hold"], N_VAL_NULLS, 2)
        return b

    base = await cpu(baseline_work)
    st = report.get("stats") or {}
    baseline = {"train_sharpe": _r(base["train_sharpe"]), "train_pct": _r(base["train_pct"]),
                "train_trades": base["train_trades"], "val_sharpe": _r(base["val_sharpe"]),
                "val_pct": _r(base["val_pct"]), "holdout_sharpe": _r(st.get("holdout_sharpe")),
                "holdout_pct": _r(st.get("holdout_random_percentile"))}
    await emit("phase_done", {"phase": "baseline", "ok": True, "summary": baseline})

    # ---------------------------------------------------------------- generate + score on train
    await emit("phase_started", {"phase": "generate", "label": f"Ultra-fast writes {n} treatments"})
    gen_t0 = time.perf_counter()
    orig_hash = canonical_hash(strategy)
    seen: set[str] = set()
    scored: list[dict] = []
    counts = {"requested": 0, "valid": 0, "invalid": 0, "duplicates": 0, "model_errors": 0,
              "output_tokens": 0}
    sem = asyncio.Semaphore(min(n, config.PLACEBO_CONCURRENCY))
    scoring: list[asyncio.Task] = []

    async def score_one(i: int, rx: str, obj: dict) -> None:
        def work():
            s = _score_is(df_is, obj, fee, slip, train_end)
            s["train_pct"] = pct_vs(bank_train, s["train_non"], s["train_trades"], s["train_hold"],
                                    N_TRAIN_NULLS, 100 + i)
            return s
        try:
            s = await cpu(work)
        except Exception as exc:  # noqa: BLE001
            counts["invalid"] += 1
            await emit("treatment_failed", {"i": i, "rx": rx, "error": str(exc)[:160]})
            return
        item = {"i": i, "rx": rx, "change": describe_change(strategy, obj), "strategy": obj,
                "train_sharpe": _r(s["train_sharpe"]), "train_pct": _r(s["train_pct"]),
                "train_trades": s["train_trades"], "is_non": s["is_non"], "_s": s}
        scored.append(item)
        await emit("treatment_scored", {k: item[k] for k in ("i", "rx", "change", "train_sharpe",
                                                             "train_pct", "train_trades")}
                   | {"n": len(scored)})

    async def gen_one(i: int) -> None:
        rx = targets[(i - 1) % len(targets)]
        async with sem:
            obj, logs, err = await _one_treatment(ultra_fn, strategy, diagnosis, evidence, rx, i,
                                                  timeframe, seen, orig_hash)
        counts["requested"] += 1
        for r in logs:
            counts["output_tokens"] += int(r.output_tokens or 0)
            if not r.ok:
                counts["model_errors"] += 1
            log.append(r.log_record(phase="doctor"))
        if obj is None:
            counts["duplicates" if err == "duplicate treatment" else "invalid"] += 1
            return
        counts["valid"] += 1
        scoring.append(asyncio.create_task(score_one(i, rx, obj)))

    from backend.placebo.generate import STRAGGLER_GRACE_S, STRAGGLER_SHARE
    tasks = {asyncio.create_task(gen_one(i)) for i in range(1, n + 1)}
    deadline = None
    while tasks:
        timeout = None if deadline is None else max(0.0, deadline - loop.time())
        _done, tasks = await asyncio.wait(tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        if deadline is None and counts["requested"] >= STRAGGLER_SHARE * n:
            deadline = loop.time() + STRAGGLER_GRACE_S
        if deadline is not None and loop.time() >= deadline and tasks:
            for t in tasks:
                t.cancel()
            counts["stragglers_cancelled"] = len(tasks)
            await asyncio.gather(*tasks, return_exceptions=True)
            tasks = set()
    gen_ms = (time.perf_counter() - gen_t0) * 1000
    if scoring:
        await asyncio.gather(*scoring)
    await emit("phase_done", {"phase": "generate", "ok": True, "summary": {**counts, "scored": len(scored)}})

    # ---------------------------------------------------------------- validation (finalists only)
    await emit("phase_started", {"phase": "validate", "label": "Top 5 on validation"})
    eligible = [t for t in scored if t["train_trades"] >= MIN_TRAIN_TRADES]
    finalists = sorted(eligible, key=lambda t: t["train_sharpe"] if t["train_sharpe"] is not None else -9,
                       reverse=True)[:N_FINALISTS]

    def val_work(t: dict) -> None:
        s = t["_s"]
        t["val_sharpe"] = _r(s["val_sharpe"])
        t["val_trades"] = s["val_trades"]
        t["val_pct"] = _r(pct_vs(bank_val, s["val_non"], s["val_trades"], s["val_hold"], N_VAL_NULLS, 200 + t["i"]))
        t["finalist"] = True

    for t in finalists:
        await cpu(val_work, t)
        await emit("finalist", {k: t.get(k) for k in ("i", "rx", "change", "train_sharpe", "val_sharpe",
                                                      "val_pct", "val_trades")})
    survivors = [t for t in finalists if (t.get("val_pct") or 0) >= VAL_PCT_MIN]
    winner = max(survivors, key=lambda t: t["val_sharpe"] if t["val_sharpe"] is not None else -9) if survivors else None
    await emit("phase_done", {"phase": "validate", "ok": True,
                              "summary": {"finalists": len(finalists), "survivors": len(survivors)}})

    # ---------------------------------------------------------------- unblind the winner's holdout once
    win_out = None
    if winner is not None:
        await emit("phase_started", {"phase": "unblind", "label": "Open the sealed holdout (once)"})

        def unblind():
            w = winner["strategy"]
            sig = compile_signals(df, w, slippage_bps=slip)
            res = backtest(df, sig, fee, slip, direction=w.get("direction", "long_only"), fraction=fraction)
            is_r, ho_r = slice_returns(res.daily_returns, df.index, split)
            ho_tr = [t for t in res.trades if t["entry_bar"] >= split]
            ho_pct = None
            if len(ho_tr) >= config.TH_MIN_HOLDOUT_TRADES:
                bank_ho = NullBank(df.iloc[split:], fee, slip, seed, fraction=fraction)
                hold = float(np.mean([t["bars_held"] for t in ho_tr]))
                nulls, _ = bank_ho.sharpes(len(ho_tr), hold, N_HO_NULLS, 300)
                ho_pct = random_percentile(nonannual_sharpe(ho_r), nulls)
            n_trials = len(scored) + int((report.get("placebo") or {}).get("n_distinct") or 0) \
                + int(lineage.get("tries_before") or 0)
            dsr = deflated_sharpe(nonannual_sharpe(is_r), [t["is_non"] for t in scored],
                                  is_r.to_numpy(dtype=float), n_trials=n_trials)
            return {"holdout_sharpe": _r(sharpe(ho_r)), "holdout_pct": _r(ho_pct),
                    "holdout_trades": len(ho_tr), "is_sharpe": _r(sharpe(is_r)),
                    "dsr": _r(dsr["dsr"]), "n_trials": int(dsr["N"])}

        u = await cpu(unblind)
        win_out = {k: winner.get(k) for k in ("i", "rx", "change", "train_sharpe", "train_pct",
                                              "train_trades", "val_sharpe", "val_pct", "val_trades")}
        win_out.update(u)
        win_out["strategy"] = winner["strategy"]
        await emit("phase_done", {"phase": "unblind", "ok": True, "summary": {k: u[k] for k in ("holdout_sharpe", "holdout_pct", "dsr")}})

    # ---------------------------------------------------------------- verdict of the Doctor
    if win_out is None:
        outcome = "no_survivor"
        summary = (f"No treatment survived: {len(scored)} treatments were scored on train; none of the top "
                   f"{len(finalists)} beat the median random-timing strategy on validation. The holdout stayed sealed.")
    else:
        better_val = (win_out["val_sharpe"] or -9) > (baseline["val_sharpe"] or -9)
        ho_ok = (win_out.get("holdout_pct") or 0) >= config.TH_HOLDOUT_RANDOM_PCT
        sig_ok = (win_out.get("dsr") or 0) >= config.TH_DSR
        if better_val and ho_ok and sig_ok:
            outcome = "improved"
        elif better_val and ho_ok:
            outcome = "promising"
        else:
            outcome = "not_better"
        summary = (f"Best treatment #{win_out['i']} ({win_out['rx']}: {win_out['change']}): validation Sharpe "
                   f"{win_out['val_sharpe']:+.2f} vs original {baseline['val_sharpe'] or 0:+.2f}; sealed holdout "
                   f"Sharpe {(win_out['holdout_sharpe'] or 0):+.2f}, beats "
                   f"{100 * (win_out.get('holdout_pct') or 0):.0f}% of random timing; DSR {(win_out.get('dsr') or 0):.2f} "
                   f"over {win_out['n_trials']} variants.")
    timings = {"generate": {"duration_ms": round(gen_ms, 1)}}
    speed = _compute_speed(log, timings, ultra_phase="generate")
    result = {
        "trial_id": report.get("trial_id"), "asset": asset, "timeframe": timeframe,
        "targets": targets, "split": split_info, "baseline": baseline, "counts": counts,
        "n_scored": len(scored), "n_eligible": len(eligible),
        "treatments": [{k: t.get(k) for k in ("i", "rx", "change", "train_sharpe", "train_pct", "train_trades",
                                              "val_sharpe", "val_pct", "finalist")}
                       for t in sorted(scored, key=lambda t: t["i"])],
        "winner": win_out, "outcome": outcome, "summary": summary,
        "protocol": {"train_share_of_is": TRAIN_SHARE_OF_IS, "min_train_trades": MIN_TRAIN_TRADES,
                     "finalists": N_FINALISTS, "validation_pct_min": VAL_PCT_MIN,
                     "train_nulls": N_TRAIN_NULLS, "validation_nulls": N_VAL_NULLS, "holdout_nulls": N_HO_NULLS},
        "ledger": {"tries_added": len(scored), "holdout_looks_added": 1 if win_out else 0,
                   "tries_before": int(lineage.get("tries_before") or 0)},
        "speed": speed, "duration_ms": round((time.perf_counter() - t0) * 1000, 1),
        "run_log": log,
    }
    await emit("doctor_done", {k: result[k] for k in ("outcome", "summary", "n_scored", "baseline", "winner",
                                                       "duration_ms")} | {"speed": speed})
    return result
