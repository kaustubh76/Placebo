"""The trial pipeline (protocol v2).

intake -> safety -> translate -> fidelity -> placebo (AI look-alikes) -> backtest (random-timing
arm) -> stats -> diagnose -> verdict.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Awaitable, Callable

import numpy as np
import pandas as pd

from backend import config
from backend.dsl.compile import compile_signals, validate_strategy
from backend.dsl.manifest import auto_manifest
from backend.dsl.paths import get_path, value_in_choice
from backend.engine.backtest import backtest, daily_returns, slice_returns, split_index
from backend.findings import build_findings, ungrounded_numbers
from backend.models import prompts
from backend.models.client import ModelResult, claude_complete, ultra_chat
from backend.models.jsonutil import extract_json
from backend.placebo.dedupe import max_abs_corr, validate_sibling
from backend.placebo.generate import generate_siblings
from backend.safety.timetravel import safety_report
from backend.sandbox.runner import SandboxError, run_python_batch, sandbox_mode
from backend.stats import edge as edge_mod
from backend.stats.dsr import deflated_sharpe
from backend.stats.pbo import cscv_pbo
from backend.stats.random_null import NullBank
from backend.stats.rank import (nonannual_sharpe, placebo_percentile, random_percentile,
                                sharpe)
from backend.verdict import (decide, decide_v2, fallback_explanation, metrics_from_report,
                             thresholds_v2)

PHASES = [
    ("intake", "Intake"),
    ("translate", "Translate"),
    ("fidelity", "Fidelity gate"),
    ("safety", "Safety (time-travel)"),
    ("placebo", "Placebo group"),
    ("backtest", "Random-timing arm"),
    ("stats", "Statistics"),
    ("diagnose", "Diagnosis"),
    ("verdict", "Verdict"),
]
SQRT_A = math.sqrt(365.0)
# CPU work (look-alike backtests, nulls, diagnostics) runs here so the event loop keeps streaming
PROGRESS_HZ = 4.0  # placebo_progress events per second, at most (plus the final one)
# Ultra-fast responses; numpy releases the GIL for most of it, so a few workers help.
EVAL_POOL = ThreadPoolExecutor(max_workers=int(os.environ.get("PLACEBO_EVAL_WORKERS", "4")),
                               thread_name_prefix="placebo-eval")

Emit = Callable[[str, dict], Awaitable[None]]


async def _in_pool(fn, *args):
    return await asyncio.get_running_loop().run_in_executor(EVAL_POOL, fn, *args)


def detect_format(source: str, requested: str = "auto") -> str:
    if requested and requested != "auto":
        return requested
    s = source.lower()
    st = source.lstrip()
    if st.startswith("{") and '"features"' in source and '"entry"' in source:
        return "dsl"
    if ("def generate_signals" in s or "import pandas" in s or "import numpy" in s
            or "pd.dataframe" in s or "def strategy" in s):
        return "python"
    if "//@version" in s or "strategy(" in s or "ta." in s or "indicator(" in s:
        return "pine"
    return "english"


def scope_check(source: str) -> str | None:
    s = source.lower()
    for kw, label in [
        ("order book", "order-book strategies"), ("orderbook", "order-book strategies"),
        ("tick data", "tick strategies"), ("options strategy", "options strategies"),
        ("multi-asset", "multi-asset strategies"), ("multi asset", "multi-asset strategies"),
        ("pairs trading", "pairs trading"), ("portfolio optimisation", "portfolio strategies"),
        ("portfolio optimization", "portfolio strategies"),
    ]:
        if kw in s:
            return f"{label} are not supported in v1"
    return None


def _daily_states(signals: np.ndarray, timestamps) -> pd.Series:
    idx = pd.DatetimeIndex(pd.to_datetime(timestamps, utc=True))
    s = pd.Series(np.asarray(signals, dtype=float), index=idx)
    return s.groupby(idx.normalize()).last()


def _eval_strategy(df: pd.DataFrame, strategy: dict, fee_bps: float, slippage_bps: float,
                   split_bar: int) -> dict:
    slip = float(strategy["execution"].get("slippage_bps", slippage_bps))
    signals = compile_signals(df, strategy, slippage_bps=slip)
    res = backtest(df, signals, fee_bps=fee_bps, slippage_bps=slip,
                   direction=strategy.get("direction", "long_only"),
                   fraction=float(strategy["sizing"].get("fraction", 1.0)))
    daily = res.daily_returns
    is_r, ho_r = slice_returns(daily, df.index, split_bar)
    tc, hold = edge_mod.trade_shape(edge_mod.is_trades(res.trades, split_bar))
    return {
        "signals": signals, "result": res, "daily": daily, "is_returns": is_r, "ho_returns": ho_r,
        "is_sharpe": sharpe(is_r), "is_sharpe_nonannual": nonannual_sharpe(is_r),
        "holdout_sharpe": sharpe(ho_r), "is_trades": tc, "is_hold": hold, "slippage_bps": slip,
    }


def _manifest_clean(strategy: dict, manifest: Any, notes: list[str]) -> tuple[dict | None, str | None]:
    if not isinstance(manifest, dict) or not isinstance(manifest.get("choices"), list):
        return None, "choice manifest missing or malformed"
    good = []
    for ch in manifest["choices"]:
        if not isinstance(ch, dict) or "path" not in ch or "type" not in ch:
            continue
        try:
            val = get_path(strategy, ch["path"])
        except Exception:  # noqa: BLE001
            notes.append(f"dropped manifest choice {ch.get('path')!r}: path not found")
            continue
        if not value_in_choice(val, ch):
            notes.append(f"dropped manifest choice {ch['path']!r}: current value {val!r} outside range")
            continue
        good.append(ch)
    if len(good) < 2:
        return None, "choice manifest has fewer than 2 usable choices"
    out = dict(manifest)
    out["choices"] = good
    out.setdefault("family", "unspecified")
    return out, None


def native_strategy(source: str, asset: str, timeframe: str,
                    parent_manifest: Any = None) -> dict:
    """A strategy-language (JSON) submission: validate it and build its manifest."""
    try:
        strategy = json.loads(source)
    except json.JSONDecodeError as exc:
        return {"ok": False, "untrialable_reason": f"strategy JSON does not parse: {exc}"}
    errs = validate_strategy(strategy)
    if errs:
        return {"ok": False, "untrialable_reason": "invalid strategy: " + "; ".join(errs[:4])}
    strategy["asset"], strategy["timeframe"] = asset, timeframe
    notes: list[str] = []
    manifest = None
    if parent_manifest:
        manifest, _err = _manifest_clean(strategy, parent_manifest, notes)
        if manifest is not None:
            notes.append("placebo choices inherited from the parent trial")
    if manifest is None:
        manifest, err = _manifest_clean(strategy, auto_manifest(strategy), notes)
        if manifest is None:
            return {"ok": False, "untrialable_reason": f"cannot build a placebo group: {err}"}
        notes.append("placebo choices derived automatically from the strategy's numeric settings")
    return {"ok": True, "strategy": strategy, "manifest": manifest, "notes": notes,
            "family": manifest.get("family")}


async def translate_strategy(source: str, fmt: str, asset: str, timeframe: str,
                             fee_bps: float, slippage_bps: float,
                             claude_fn=claude_complete, log: list | None = None) -> dict:
    log = log if log is not None else []
    last_err = None
    for attempt in range(2):
        user = prompts.translate_user(source, fmt, asset, timeframe, fee_bps, slippage_bps)
        if attempt == 1:
            user += f"\n\nYour previous output was invalid: {last_err}. Return a valid JSON object."
        res: ModelResult = await claude_fn(prompts.TRANSLATE_SYSTEM, user,
                                           max_tokens=2200, temperature=0.2)
        log.append(res.log_record(phase="translate"))
        if not res.ok:
            last_err = f"model error: {res.error}"
            continue
        obj = extract_json(res.content)
        if obj is None:
            last_err = "output was not valid JSON"
            continue
        if not obj.get("supported", True):
            return {"ok": False, "untrialable_reason": obj.get("unsupported_reason")
                    or "the strategy language cannot express this strategy", "notes": obj.get("notes") or []}
        strategy = obj.get("strategy")
        errs = validate_strategy(strategy)
        if errs:
            last_err = "; ".join(errs[:5])
            continue
        if strategy.get("asset") != asset:
            strategy["asset"] = asset
        if strategy.get("timeframe") != timeframe:
            strategy["timeframe"] = timeframe
        notes = list(obj.get("notes") or [])
        manifest, merr = _manifest_clean(strategy, obj.get("manifest"), notes)
        if manifest is None:
            last_err = merr
            continue
        return {"ok": True, "strategy": strategy, "manifest": manifest, "notes": notes,
                "family": manifest.get("family")}
    return {"ok": False, "untrialable_reason": f"translation failed: {last_err}",
            "notes": []}


def _verdict_event(verdict: dict, explanation: str, stats: dict | None = None) -> dict:
    ev = {"verdict": verdict["code"], "label": verdict["label"], "emoji": verdict["emoji"],
          "explanation": explanation, "diagnosis": verdict.get("diagnosis"),
          "protocol": verdict.get("protocol")}
    if verdict.get("gates"):
        ev["gates"] = [{"id": g["id"], "name": g["name"], "value": g["value"],
                        "threshold": g["threshold"], "pass": g["pass"]} for g in verdict["gates"]]
    if stats is not None:
        ev["stats"] = stats
    return ev


def _r4(x: Any) -> Any:
    if isinstance(x, float):
        return round(x, 4) if math.isfinite(x) else None
    return x


async def execute_trial(
    spec: dict,
    emit: Emit,
    *,
    claude_fn=claude_complete,
    ultra_fn=ultra_chat,
    sandbox_fn=run_python_batch,
    log: list | None = None,
) -> dict:
    """Run one trial end to end and return the report dict. Never raises for trial failures."""
    from data.loader import DataUnavailable, load_klines

    log = log if log is not None else []
    t_start = time.perf_counter()
    seed = int(spec.get("seed", config.DEFAULT_SEED))
    source = spec["source"]
    fmt_req = spec.get("format", "auto")
    asset = spec["asset"]
    timeframe = spec["timeframe"]
    fee_bps = float(spec.get("fee_bps", config.DEFAULT_FEE_BPS))
    slippage_bps = float(spec.get("slippage_bps", config.DEFAULT_SLIPPAGE_BPS))
    lin = spec.get("lineage") or {}
    tries_before = int(lin.get("tries_before") or 0)
    looks_before = int(lin.get("holdout_looks_before") or 0)
    report: dict = {
        "trial_id": spec.get("trial_id"),
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "input": {"format_requested": fmt_req, "asset": asset, "timeframe": timeframe,
                  "fee_bps": fee_bps, "slippage_bps": slippage_bps,
                  "source_chars": len(source)},
        "seed": seed,
        "protocol": {"version": config.PROTOCOL_VERSION, "thresholds": thresholds_v2()},
        "thresholds": thresholds_v2(),
        "disclaimer": config.DISCLAIMER,
        "sandbox_mode": sandbox_mode(),
        "ledger": {"lineage_id": lin.get("id") or spec.get("trial_id"),
                   "parent_trial_id": lin.get("parent_trial_id"),
                   "tries_before": tries_before, "holdout_looks_before": looks_before},
    }
    if spec.get("claim"):
        # what a post claimed: stored for the report page's claim check, never read by any phase
        report["input"]["claim"] = dict(spec["claim"])
    timings: dict[str, dict] = {}

    async def phase(name: str, fn):
        label = dict(PHASES)[name]
        await emit("phase_started", {"phase": name, "label": label})
        tp0 = time.perf_counter()
        try:
            out = await fn()
        except Exception as exc:  # noqa: BLE001
            timings[name] = {"started_ms": round((tp0 - t_start) * 1000, 1),
                             "duration_ms": round((time.perf_counter() - tp0) * 1000, 1)}
            await emit("phase_done", {"phase": name, "ok": False, "error": str(exc)[:300]})
            raise
        timings[name] = {"started_ms": round((tp0 - t_start) * 1000, 1),
                         "duration_ms": round((time.perf_counter() - tp0) * 1000, 1)}
        await emit("phase_done", {"phase": name, "ok": True,
                                  "summary": (out or {}).get("summary") if isinstance(out, dict) else None})
        return out

    def finish(verdict: dict, explanation: str, extra: dict | None = None) -> dict:
        report["verdict"] = verdict
        report["diagnosis"] = verdict.get("diagnosis")
        report["explanation"] = explanation
        if extra:
            report.update(extra)
        report["run_log"] = log
        report["timings"] = timings
        report["duration_ms"] = round((time.perf_counter() - t_start) * 1000, 1)
        report["speed"] = _compute_speed(log, timings)
        return report

    async def gate_exit(verdict: dict) -> dict:
        expl = fallback_explanation({**report, "verdict": verdict})
        await emit("verdict", _verdict_event(verdict, expl))
        return finish(verdict, expl)

    # ---------------------------------------------------------------- 0 intake
    async def _intake():
        fmt = detect_format(source, fmt_req)
        report["input"]["format_detected"] = fmt
        reason = scope_check(source) if fmt != "dsl" else None
        if reason:
            report["untrialable_reason"] = reason
            return {"summary": {"format": fmt, "untrialable": reason}}
        try:
            df, info = load_klines(asset, timeframe)
        except DataUnavailable as exc:
            report["untrialable_reason"] = str(exc)
            return {"summary": {"format": fmt, "untrialable": str(exc)}}
        report["data"] = info
        split_bar = split_index(len(df), config.IS_FRACTION)
        report["split"] = {
            "is_fraction": config.IS_FRACTION, "split_bar": int(split_bar),
            "is_start": str(df.index[0]), "is_end": str(df.index[split_bar - 1]),
            "holdout_start": str(df.index[split_bar]), "holdout_end": str(df.index[-1]),
        }
        return {"summary": {"format": fmt, "bars": info["bars"], "range": [info["range_start"], info["range_end"]]},
                "df": df, "fmt": fmt, "split_bar": split_bar}

    intake = await phase("intake", _intake)
    if report.get("untrialable_reason"):
        return await gate_exit(decide(untrialable_reason=report["untrialable_reason"]))
    df: pd.DataFrame = intake["df"]
    fmt: str = intake["fmt"]
    split_bar: int = intake["split_bar"]
    is_python = fmt == "python"
    is_native = fmt == "dsl"

    # ---------------------------------------------------------------- 1 safety (overlaps translate)
    sandbox_outs_task = None
    tt_df = df.iloc[-config.TIME_TRAVEL_MAX_BARS:] if len(df) > config.TIME_TRAVEL_MAX_BARS else df
    if is_python:
        from backend.safety.timetravel import time_travel_frames
        _tt_list, tt_frames = time_travel_frames(tt_df, k=config.K_CHECKPOINTS, seed=seed)

        async def _sandbox_work():
            # full-data run keeps the strict 10 s wall budget; the time-travel batch (2K frames)
            # gets 10 s + 1 s per frame so a legitimately slow strategy is not misjudged
            full = await asyncio.to_thread(sandbox_fn, source, [df],
                                           config.SANDBOX_TIMEOUT_S + config.SANDBOX_STARTUP_ALLOWANCE_S)
            tt = await asyncio.to_thread(sandbox_fn, source, tt_frames,
                                         config.SANDBOX_TIMEOUT_S + config.SANDBOX_STARTUP_ALLOWANCE_S
                                         + float(len(tt_frames)))
            return full, tt

        sandbox_outs_task = asyncio.create_task(_sandbox_work())

    if is_native:
        async def _native():
            return native_strategy(source, asset, timeframe, spec.get("parent_manifest"))
        tr_task = asyncio.create_task(_native())
    else:
        tr_task = asyncio.create_task(
            translate_strategy(source, fmt, asset, timeframe, fee_bps, slippage_bps,
                               claude_fn=claude_fn, log=log))

    async def _cancel_translate():
        def _consume(t: asyncio.Task) -> None:
            if not t.cancelled():
                try:
                    t.exception()
                except BaseException:  # noqa: BLE001
                    pass
        tr_task.add_done_callback(_consume)

    async def _safety():
        if is_native:
            sr = {"pass": True, "by_construction": True, "dynamic": None,
                  "static": {"warnings": [], "violations": [], "parse_error": None},
                  "first_diff": None, "error": None,
                  "note": "strategy-language submission: every operator reads only past bars, so "
                          "look-ahead is impossible by construction"}
        elif not is_python:
            sr = safety_report(df, None, None, is_python=False)
        else:
            try:
                _full, outs_tt = await sandbox_outs_task
                sr = safety_report(tt_df, source, None, True, seed=seed, precomputed=outs_tt)
                sr["window_bars"] = int(len(tt_df))
            except Exception as exc:  # noqa: BLE001
                sr = {"pass": False, "first_diff": None, "error": str(exc),
                      "note": "original could not be executed"}
        report["safety"] = sr
        return {"summary": {"pass": sr.get("pass"), "error": sr.get("error")}}

    await phase("safety", _safety)
    if is_python and report["safety"].get("error"):
        await _cancel_translate()
        report["untrialable_reason"] = f"original could not be executed: {report['safety']['error']}"
        return await gate_exit(decide(untrialable_reason=report["untrialable_reason"]))
    if not report["safety"].get("pass"):
        await _cancel_translate()
        return await gate_exit(decide(safety_pass=False))

    # ---------------------------------------------------------------- 2 translate
    async def _translate():
        out = await tr_task
        if isinstance(out, dict):
            out = {**out, "summary": {"ok": out.get("ok"), "native": is_native}}
        return out

    tr = await phase("translate", _translate)
    if not tr.get("ok"):
        if sandbox_outs_task is not None:
            try:
                await sandbox_outs_task
            except Exception:  # noqa: BLE001
                pass
        report["untrialable_reason"] = tr.get("untrialable_reason", "translation failed")
        report["translation"] = {"notes": tr.get("notes", [])}
        return await gate_exit(decide(untrialable_reason=report["untrialable_reason"]))
    strategy = tr["strategy"]
    manifest = tr["manifest"]
    report["translation"] = {"strategy": strategy, "manifest": manifest,
                             "family": tr.get("family"), "notes": tr.get("notes", []),
                             "native": is_native}
    if fmt == "english":
        report["interpretation"] = {
            "interpreted": True,
            "assumptions": list(tr.get("notes") or []),
            "note": "English description formalised into explicit rules by Claude; "
                    "fidelity is not verifiable (no executable original).",
        }

    # candidate evaluation (needed early for the live histogram marker)
    cand = await asyncio.to_thread(_eval_strategy, df, strategy, fee_bps, slippage_bps, split_bar)
    cand_res = cand["result"]
    ho_tr = edge_mod.ho_trades(cand_res.trades, split_bar)
    tc_ho, hold_ho = edge_mod.trade_shape(ho_tr)
    report["candidate"] = {
        "is_sharpe": cand["is_sharpe"], "holdout_sharpe": cand["holdout_sharpe"],
        "total_return": cand_res.total_return, "trade_count": cand_res.trade_count,
        "avg_hold_bars": cand_res.avg_hold_bars, "is_trades": cand["is_trades"],
        "holdout_trades": tc_ho, "equity_curve": None,
    }

    # ---------------------------------------------------------------- 3 fidelity gate
    async def _fidelity():
        if is_native:
            report["fidelity"] = {"verifiable": False, "pass": None, "native": True,
                                  "note": "not applicable: submitted in the strategy language itself"}
            return {"summary": {"verifiable": False, "native": True}}
        if not is_python:
            report["fidelity"] = {"verifiable": False, "pass": None,
                                  "note": "not verifiable (source not executable)"}
            return {"summary": {"verifiable": False}}
        try:
            outs_full, _outs_tt = await sandbox_outs_task
            outs = outs_full
        except Exception as exc:  # noqa: BLE001
            report["fidelity"] = {"verifiable": True, "pass": False,
                                  "error": f"original could not be executed: {exc}"}
            report["untrialable_reason"] = f"original could not be executed: {exc}"
            return {"summary": {"pass": False, "error": str(exc)[:200]}}
        orig_sig = outs[0]
        report["original_signals_summary"] = {
            "bars": int(len(orig_sig)),
            "nonzero_share": float(np.mean(orig_sig != 0)) if len(orig_sig) else 0.0,
        }
        orig_res = backtest(df, orig_sig, fee_bps=fee_bps, slippage_bps=slippage_bps,
                            direction=strategy.get("direction", "long_only"),
                            fraction=float(strategy["sizing"].get("fraction", 1.0)))
        ret_orig = orig_res.total_return
        ret_trans = cand_res.total_return
        ds_o = _daily_states(orig_sig, df.index)
        ds_t = _daily_states(cand["signals"], df.index)
        common = ds_o.index.intersection(ds_t.index)
        match = float(np.mean(ds_o.loc[common].to_numpy() == ds_t.loc[common].to_numpy())) if len(common) else 0.0
        denom = max(abs(ret_orig), 0.01)
        rel_diff = abs(ret_orig - ret_trans) / denom
        passed = bool(match >= config.FIDELITY_SIGNAL_MATCH and rel_diff <= config.FIDELITY_RETURN_REL)
        report["fidelity"] = {
            "verifiable": True, "pass": passed,
            "daily_signal_match": match, "orig_total_return": ret_orig,
            "translated_total_return": ret_trans, "return_rel_diff": rel_diff,
            "thresholds": {"signal_match": config.FIDELITY_SIGNAL_MATCH,
                           "return_rel_diff": config.FIDELITY_RETURN_REL},
        }
        if not passed:
            report["untrialable_reason"] = (
                f"fidelity gate failed (daily signal match {match:.1%}, "
                f"total-return difference {rel_diff:.1%})")
        return {"summary": {"pass": passed, "match": round(match, 3)}}

    await phase("fidelity", _fidelity)
    if report.get("untrialable_reason"):
        return await gate_exit(decide(untrialable_reason=report["untrialable_reason"]))

    # ---------------------------------------------------------------- 4 placebo (AI look-alikes)
    kept: list[dict] = []
    kept_is_returns: list[np.ndarray] = []
    kept_scores: list[dict] = []
    sib_stats: list[dict] = []
    sib_daily: list[pd.Series] = []

    async def on_sibling(sib: dict, meta: dict) -> bool:
        try:
            ev = await _in_pool(_eval_strategy, df, sib, fee_bps, slippage_bps, split_bar)
        except Exception:  # noqa: BLE001
            return False
        arr = ev["is_returns"].to_numpy(dtype=float)
        if any(max_abs_corr(arr, other) > config.NEAR_DUP_CORR for other in kept_is_returns):
            return False
        kept.append(sib)
        kept_is_returns.append(arr)
        score = {
            "i": len(kept), "is_sharpe": ev["is_sharpe"],
            "is_sharpe_nonannual": ev["is_sharpe_nonannual"],
            "total_return": ev["result"].total_return, "trade_count": ev["result"].trade_count,
            "is_trades": ev["is_trades"], "is_hold": ev["is_hold"],
        }
        kept_scores.append(score)
        sib_stats.append({"is_non": ev["is_sharpe_nonannual"], "tc": ev["is_trades"], "hold": ev["is_hold"]})
        sib_daily.append(ev["is_returns"])
        srs = [s["is_sharpe"] for s in kept_scores]
        rank_so_far = 1 + sum(1 for x in srs if x > cand["is_sharpe"])
        await emit("sibling_scored", {
            "i": score["i"], "sharpe": round(score["is_sharpe"], 4),
            "total_return": round(score["total_return"], 5), "trade_count": score["trade_count"],
            "n": len(kept), "rank_so_far": rank_so_far, "of": len(kept) + 1,
            "candidate_sharpe": round(cand["is_sharpe"], 4),
        })
        return True

    async def _placebo():
        # live pace for the chamber's meter: at most PROGRESS_HZ events a second, plus a final one
        t_gen = time.perf_counter()
        last_emit = [0.0]

        async def on_progress(p: dict, final: bool = False) -> None:
            now = time.perf_counter()
            if not final and now - last_emit[0] < 1.0 / PROGRESS_HZ:
                return
            last_emit[0] = now
            await emit("placebo_progress", {**p, "elapsed_ms": round((now - t_gen) * 1000), "final": final})

        stats = await generate_siblings(
            strategy, manifest, n=config.N_SIBLINGS, batch_size=config.BATCH_SIZE, seed=seed,
            call_fn=ultra_fn, on_sibling=on_sibling, extra_batches=config.MAX_EXTRA_BATCHES,
            min_distinct=config.MIN_DISTINCT_SIBLINGS, phase="placebo", log=log,
            max_output_tokens=config.TRIAL_OUTPUT_TOKEN_CAP, on_progress=on_progress)
        await on_progress({"done": stats["requested"], "planned": stats["planned"],
                           "tokens": stats["output_tokens"], "in_flight": 0,
                           "decode_tok_s": stats.get("decode_tok_s"), "ttft_ms": stats.get("ttft_ms")},
                          final=True)
        report["placebo"] = {
            "requested": stats["requested"], "valid": stats["valid"],
            "invalid_dropped": stats["invalid_dropped"], "exact_dups": stats["exact_dups"],
            "near_dups": stats["near_dups"], "n_distinct": stats["kept"],
            "source": stats["source"], "fallback_used": stats["fallback_used"],
            "manifest_sampled": stats["manifest_sampled"], "reroutes": stats["reroutes"],
            "model_errors": stats["model_errors"], "output_tokens": stats["output_tokens"],
            "budget_stopped": stats["budget_stopped"],
            "stragglers_cancelled": stats.get("stragglers_cancelled", 0),
            "sharpes": [s["is_sharpe"] for s in kept_scores],
            "sharpe_bins": _histogram([s["is_sharpe"] for s in kept_scores] + [cand["is_sharpe"]]),
            "scores": [{"i": s["i"], "sharpe": s["is_sharpe"], "total_return": s["total_return"],
                        "is_trades": s["is_trades"]} for s in kept_scores],
        }
        return {"summary": {"n_distinct": stats["kept"], "source": stats["source"]}}

    await phase("placebo", _placebo)

    # ---------------------------------------------------------------- 5 random-timing arm (inert placebo)
    fraction = float(strategy["sizing"].get("fraction", 1.0))
    slip_eff = cand["slippage_bps"]
    tc_is, hold_is = cand["is_trades"], cand["is_hold"]
    arm: dict = {}

    async def _backtest():
        def work():
            bank_is = NullBank(df.iloc[:split_bar], fee_bps, slip_eff, seed, fraction=fraction)
            net, gross = bank_is.sharpes(tc_is, hold_is, config.N_RANDOM_NULLS, 1, gross_too=True)
            ho = None
            if tc_ho >= 1 and len(df) - split_bar > 10:
                bank_ho = NullBank(df.iloc[split_bar:], fee_bps, slip_eff, seed, fraction=fraction)
                ho, _ = bank_ho.sharpes(tc_ho, hold_ho, config.N_RANDOM_NULLS, 2)
            return bank_is, net, gross, ho

        bank_is, net, gross, ho = await asyncio.to_thread(work)
        arm.update({"bank_is": bank_is, "net": net, "gross": gross, "ho": ho})
        report["random_null"] = {
            "n": int(len(net)), "trade_count_matched": int(tc_is), "avg_hold_matched": float(hold_is),
            "seed": seed, "sharpes": [float(x) * SQRT_A for x in net],
            "nonannual_sharpes": [float(x) for x in net],
            "gross_sharpes": [float(x) * SQRT_A for x in gross],
            "holdout": None if ho is None else {
                "n": int(len(ho)), "trade_count_matched": int(tc_ho), "avg_hold_matched": float(hold_ho),
                "sharpes": [float(x) * SQRT_A for x in ho]},
            "method": "random entry bars, geometric holding periods; same trade count and mean holding "
                      "period as the candidate, so exposure and turnover match; position held from entry "
                      "to exit; same fees and slippage",
        }
        return {"summary": {"n": int(len(net)), "trade_count": int(tc_is)}}

    await phase("backtest", _backtest)

    # ---------------------------------------------------------------- 6 statistics
    async def _stats():
        placebo_srs_ann = [s["is_sharpe"] for s in kept_scores]
        placebo_srs_non = [s["is_sharpe_nonannual"] for s in kept_scores]
        pct = placebo_percentile(cand["is_sharpe"], placebo_srs_ann)
        n_trials = len(kept_scores) + tries_before
        dsr = deflated_sharpe(cand["is_sharpe_nonannual"], placebo_srs_non,
                              cand["is_returns"].to_numpy(dtype=float), n_trials=n_trials)
        mats = [cand["is_returns"]]
        for arr in kept_is_returns:
            mats.append(pd.Series(arr, index=cand["is_returns"].index[: len(arr)]))
        common_idx = mats[0].index
        for s in mats[1:]:
            common_idx = common_idx.intersection(s.index)
        mat = np.column_stack([s.reindex(common_idx).to_numpy(dtype=float) for s in mats])
        pbo = cscv_pbo(mat, S=10)
        rpct = random_percentile(cand["is_sharpe_nonannual"], arm["net"])
        ho_rpct = None
        if arm.get("ho") is not None and tc_ho >= config.TH_MIN_HOLDOUT_TRADES:
            ho_rpct = random_percentile(nonannual_sharpe(cand["ho_returns"]), arm["ho"])
        n = len(kept_scores)
        rank = 1 + sum(1 for x in placebo_srs_ann if x > cand["is_sharpe"])
        report["stats"] = {
            "placebo_rank": int(rank), "of": int(n + 1),
            "placebo_percentile": pct,
            "dsr": dsr["dsr"], "dsr_detail": dsr, "n_trials": int(dsr["N"]),
            "pbo": pbo["pbo"], "pbo_detail": pbo,
            "holdout_sharpe": cand["holdout_sharpe"],
            "random_percentile": rpct,
            "holdout_random_percentile": ho_rpct,
            "is_trades": int(tc_is), "holdout_trades": int(tc_ho),
            "candidate_is_sharpe": cand["is_sharpe"],
            "candidate_is_sharpe_nonannual": cand["is_sharpe_nonannual"],
            "placebo_is_sharpe_median": float(np.median(placebo_srs_ann)) if placebo_srs_ann else 0.0,
        }
        report["ledger"]["n_trials_in_dsr"] = int(dsr["N"])
        return {"summary": {"rank": rank, "of": n + 1, "dsr": round(dsr["dsr"], 4),
                            "random_pct": round(rpct, 4),
                            "holdout_random_pct": None if ho_rpct is None else round(ho_rpct, 4),
                            "is_trades": int(tc_is), "n_trials": int(dsr["N"])}}

    await phase("stats", _stats)

    # ---------------------------------------------------------------- 7 diagnosis
    async def _diagnose():
        st = report["stats"]
        parts_ms: dict[str, float] = {}

        def timed(name: str, fn, *args):
            def run():
                t0 = time.perf_counter()
                out = fn(*args)
                parts_ms[name] = round((time.perf_counter() - t0) * 1000, 1)
                return out
            return _in_pool(run)

        und = await timed("underlying", edge_mod.underlying_daily, df)

        def local():
            market = edge_mod.market_profile(df, cand["signals"], split_bar, cand["daily"], und)
            return (market, edge_mod.yearly(cand["daily"], und, market.get("exposure_is") or 0.0),
                    edge_mod.regimes(df, cand["daily"]),
                    edge_mod.trade_stats(edge_mod.is_trades(cand_res.trades, split_bar)),
                    edge_mod.drawdowns(cand_res.equity, df.index, cand["daily"]))

        (costs, (market, years, regs, trades, dds), reps, fam, curves) = await asyncio.gather(
            timed("costs", edge_mod.cost_profile, df, cand["signals"], split_bar, fee_bps, slip_eff,
                  strategy.get("direction", "long_only"), fraction, cand["is_returns"], arm["gross"], tc_is),
            timed("market_years_regimes_trades", local),
            timed("replication", edge_mod.replication, strategy, asset, timeframe, config.ASSETS, fee_bps,
                  slippage_bps, seed, config.IS_FRACTION, config.N_REPLICATION_NULLS, load_klines),
            timed("family", edge_mod.family_skill, sib_stats, arm["bank_is"], config.N_FAMILY_NULLS,
                  config.MAX_FAMILY_BUCKETS),
            timed("curves", _curves, df, cand, und, split_bar, sib_daily, kept_scores, arm["bank_is"],
                  tc_is, hold_is, seed),
        )
        net = arm["net"]
        report["edge"] = {
            "costs": costs, "market": market, "years": years, "regimes": regs, "trades": trades,
            "drawdowns": dds, "replication": reps, "family": fam,
            "inert": {
                "n_is": int(len(net)), "is_trades": int(tc_is), "is_hold_bars": _r4(float(hold_is)),
                "null_median_is_sharpe": _r4(float(np.median(net)) * SQRT_A) if len(net) else None,
                "null_p95_is_sharpe": _r4(float(np.quantile(net, 0.95)) * SQRT_A) if len(net) else None,
                "holdout_trades": int(tc_ho),
                "null_median_holdout_sharpe": (_r4(float(np.median(arm["ho"])) * SQRT_A)
                                               if arm.get("ho") is not None else None),
            },
        }
        report["edge"]["timings_ms"] = parts_ms
        report["curves"] = curves
        verdict = decide_v2(metrics_from_report(report))
        report["verdict"] = verdict
        report["diagnosis"] = verdict["diagnosis"]
        report["findings"] = build_findings(report)
        # the verdict is final here; Claude only writes the summary next, so show it right away
        await emit("diagnosis", {
            **_verdict_event(verdict, fallback_explanation({**report, "verdict": verdict})),
            "findings": [{k: f[k] for k in ("id", "severity", "title", "detail", "rx")}
                         for f in report["findings"][:8]],
            # the measurements behind the diagnosis, so the live stage shows numbers, not just ticks
            "edge": {k: v for k, v in report["edge"].items() if k != "timings_ms"},
        })
        return {"summary": {"diagnosis": verdict["diagnosis"]["code"], "verdict": verdict["code"],
                            "family_skill": fam.get("rate")}}

    await phase("diagnose", _diagnose)

    # ---------------------------------------------------------------- 8 verdict (grounded case summary)
    async def _verdict():
        st = report["stats"]
        verdict = report["verdict"]
        payload = {
            "verdict": verdict["short"],
            "diagnosis": {"title": verdict["diagnosis"]["title"],
                          "headline": verdict["diagnosis"]["headline"]},
            "gates": [{"name": g["name"], "value": _r4(g["value"]) if isinstance(g["value"], float) else g["value"],
                       "threshold": g["threshold"], "pass": g["pass"], "note": g.get("note")}
                      for g in verdict["gates"]],
            "findings": [{"severity": f["severity"], "title": f["title"], "detail": f["detail"]}
                         for f in (report.get("findings") or [])[:6]],
            "market": f"{asset} {timeframe}",
            "look_alike_variants": st["n_trials"],
        }
        if report.get("interpretation"):
            payload["note"] = "the strategy was interpreted from a plain-English description"
        explanation = fallback_explanation({**report, "verdict": verdict})
        check: dict = {"used": "fallback"}
        try:
            res = await claude_fn(prompts.CASE_SYSTEM, prompts.case_user(payload),
                                  max_tokens=450, temperature=0.2)
            log.append(res.log_record(phase="explain"))
            if res.ok and res.content.strip():
                text = " ".join(res.content.split())
                bad = ungrounded_numbers(text, json.dumps(payload, default=str))
                if len(text.split()) <= 150 and not bad:
                    explanation = text
                    check = {"used": "claude", "numbers_checked": True}
                else:
                    check = {"used": "fallback", "reason": "ungrounded numbers" if bad else "too long",
                             "ungrounded": bad[:6]}
        except Exception as exc:  # noqa: BLE001
            check = {"used": "fallback", "reason": f"model error: {str(exc)[:120]}"}
        report["explanation_check"] = check
        await emit("verdict", _verdict_event(verdict, explanation, {
            "placebo_percentile": st["placebo_percentile"], "dsr": st["dsr"],
            "holdout_sharpe": st["holdout_sharpe"], "random_percentile": st["random_percentile"],
            "holdout_random_percentile": st.get("holdout_random_percentile"),
            "rank": st["placebo_rank"], "of": st["of"]}))
        return {"verdict": verdict, "explanation": explanation}

    vout = await phase("verdict", _verdict)
    return finish(vout["verdict"], vout["explanation"])


def _curves(df: pd.DataFrame, cand: dict, und: pd.Series, split_bar: int, sib_daily: list[pd.Series],
            kept_scores: list[dict], bank_is: NullBank, tc: int, hold: float, seed: int) -> dict:
    """Downsampled equity curves for the report chart and the double-blind game."""
    daily = cand["daily"]
    j = pd.concat([daily.rename("s"), und.rename("u")], axis=1).dropna()
    eq_s = edge_mod.equity_from_daily(j["s"].to_numpy())
    eq_u = edge_mod.equity_from_daily(j["u"].to_numpy())
    cs = edge_mod.downsample(j.index, eq_s, 240)
    cu = edge_mod.downsample(j.index, eq_u, 240)
    boundary = str(pd.DatetimeIndex(df.index)[split_bar].date()) if split_bar < len(df) else None
    equity = {"t": cs["t"], "strategy": cs["v"], "buy_hold": cu["v"], "holdout_start": boundary}

    # double-blind: candidate + 5 look-alikes (10/30/50/70/90th pct) + 2 random-timing paths (IS)
    rng = np.random.default_rng([int(seed), 4242])
    entries: list[dict] = []
    is_r = cand["is_returns"].to_numpy(dtype=float)
    entries.append({"kind": "candidate", "label": "Your strategy", "daily": is_r,
                    "sharpe": float(cand["is_sharpe"])})
    if kept_scores:
        order = sorted(range(len(kept_scores)), key=lambda i: kept_scores[i]["is_sharpe"])
        picks = []
        for q in (0.1, 0.3, 0.5, 0.7, 0.9):
            i = order[min(len(order) - 1, int(round(q * (len(order) - 1))))]
            if i not in picks:
                picks.append(i)
        for i in picks:
            rank = 1 + sum(1 for s in kept_scores if s["is_sharpe"] > kept_scores[i]["is_sharpe"])
            entries.append({"kind": "lookalike", "label": f"AI look-alike (ranked {rank} of {len(kept_scores)})",
                            "daily": sib_daily[i].to_numpy(dtype=float),
                            "sharpe": float(kept_scores[i]["is_sharpe"])})
    for k in range(2):
        d = bank_is.path_daily_returns(tc, hold, np.random.default_rng([int(seed), 777, k]))
        entries.append({"kind": "random", "label": "Random timing (same exposure)", "daily": d,
                        "sharpe": float(sharpe(d))})
    perm = rng.permutation(len(entries))
    letters = "ABCDEFGHIJ"
    blind = []
    answer = None
    for pos, ei in enumerate(perm):
        e = entries[int(ei)]
        eq = edge_mod.equity_from_daily(e["daily"]) if len(e["daily"]) else np.array([1.0])
        sel = np.unique(np.linspace(0, len(eq) - 1, min(160, len(eq))).round().astype(int))
        cid = letters[pos]
        if e["kind"] == "candidate":
            answer = cid
        blind.append({"id": cid, "v": [round(float(eq[i]), 5) for i in sel], "kind": e["kind"],
                      "label": e["label"], "sharpe": round(e["sharpe"], 3)})
    t0 = str(df.index[0].date())
    t1 = str(df.index[split_bar - 1].date()) if split_bar > 0 else t0
    return {"equity": equity, "blind": {"curves": blind, "answer": answer, "period": [t0, t1]}}


def _median(xs: list[float]) -> float | None:
    xs = sorted(x for x in xs if x is not None and np.isfinite(x))
    if not xs:
        return None
    n = len(xs)
    return float(xs[n // 2]) if n % 2 else float((xs[n // 2 - 1] + xs[n // 2]) / 2.0)


def _decode_tok_s(r: dict) -> float | None:
    tt, tm, ot = r.get("ttft_ms"), r.get("total_ms"), r.get("output_tokens") or 0
    if tt is None or not tm or tm <= tt or ot <= 0:
        return None
    return ot / ((tm - tt) / 1000.0)


def _fallback_speed(rows: list[dict]) -> dict | None:
    """Calls the router served on another model (same prompts, same trial): the in-trial control."""
    if not rows:
        return None
    ttft = _median([float(r["ttft_ms"]) for r in rows if r.get("ttft_ms")])
    dec = _median([d for d in (_decode_tok_s(r) for r in rows) if d is not None])
    return {
        "calls": len(rows),
        "served_models": sorted({str(r.get("served_model")) for r in rows if r.get("served_model")}),
        "ttft_median_ms": round(ttft, 1) if ttft is not None else None,
        "per_stream_tok_s_median": round(dec, 1) if dec is not None else None,
    }


def _compute_speed(run_log: list[dict], timings: dict, ultra_phase: str = "placebo") -> dict:
    """Compare Claude's output rate with Nexus Ultra-fast's generation throughput."""
    claude = [r for r in run_log if r.get("role") == "claude" and r.get("status") == 200]
    by_phase: dict[str, dict] = {}
    for r in claude:
        ph = r.get("phase") or "claude"
        d = by_phase.setdefault(ph, {"calls": 0, "output_tokens": 0, "prompt_tokens": 0,
                                     "total_ms": 0.0})
        d["calls"] += 1
        d["output_tokens"] += int(r.get("output_tokens") or 0)
        d["prompt_tokens"] += int(r.get("prompt_tokens") or 0)
        d["total_ms"] += float(r.get("total_ms") or 0.0)
    for d in by_phase.values():
        d["seconds"] = round(d["total_ms"] / 1000.0, 3)
        d["tok_s"] = round(d["output_tokens"] / (d["total_ms"] / 1000.0), 1) if d["total_ms"] > 0 else None
    claude_out = sum(d["output_tokens"] for d in by_phase.values())
    claude_ms = sum(d["total_ms"] for d in by_phase.values())
    claude_tok_s = round(claude_out / (claude_ms / 1000.0), 1) if claude_ms > 0 else None

    served = [r for r in run_log if r.get("role") == "ultra" and r.get("status") == 200]
    # only calls Ultra-fast actually served count as Ultra-fast; any the router served elsewhere are
    # reported apart, as an in-trial control on the same model
    other = [r for r in served if r.get("served_model") and not config.is_ultra_served(r["served_model"])]
    ultra = [r for r in served if r not in other]
    u_out = sum(int(r.get("output_tokens") or 0) for r in ultra)
    u_prompt = sum(int(r.get("prompt_tokens") or 0) for r in ultra)
    u_cached = sum(int(r.get("cached_tokens") or 0) for r in ultra)
    ttfts = [float(r["ttft_ms"]) for r in ultra if r.get("ttft_ms")]
    decode_rates = []
    for r in ultra:
        tt = r.get("ttft_ms")
        tm = r.get("total_ms")
        ot = r.get("output_tokens") or 0
        if tt is not None and tm and tm > tt and ot > 0:
            decode_rates.append(ot / ((tm - tt) / 1000.0))
    placebo_ms = float((timings.get(ultra_phase) or {}).get("duration_ms") or 0.0)
    nexus_wall_s = round(placebo_ms / 1000.0, 3) if placebo_ms > 0 else None
    nexus_agg = round(u_out / (placebo_ms / 1000.0), 1) if placebo_ms > 0 and u_out else None
    ratio = round(nexus_agg / claude_tok_s, 1) if nexus_agg and claude_tok_s else None
    claude_equiv_s = round(u_out / claude_tok_s, 1) if claude_tok_s and u_out else None
    speedup = round(claude_equiv_s / nexus_wall_s, 1) if claude_equiv_s and nexus_wall_s else None
    return {
        "claude": {
            "calls": len(claude), "output_tokens": claude_out,
            "wall_s": round(claude_ms / 1000.0, 3), "tok_s": claude_tok_s,
            "by_phase": by_phase,
        },
        "nexus": {
            "calls": len(ultra), "output_tokens": u_out, "prompt_tokens": u_prompt,
            "cached_tokens": u_cached,
            "cache_hit_pct": round(100.0 * u_cached / u_prompt, 1) if u_prompt else None,
            "ttft_median_ms": round(_median(ttfts), 1) if _median(ttfts) is not None else None,
            "per_stream_tok_s_median": round(_median(decode_rates), 1) if _median(decode_rates) is not None else None,
            "wall_s": nexus_wall_s, "aggregate_tok_s": nexus_agg,
            "reroutes": sum(int(r.get("reroutes") or 0) for r in served),
            "fallback": _fallback_speed(other),
        },
        "comparison": {
            "nexus_to_claude_tok_s_ratio": ratio,
            "claude_equivalent_s": claude_equiv_s,
            "speedup_vs_claude": speedup,
            "note": "Claude tok/s is end-to-end output rate of the translation + explanation calls; "
                    "Nexus aggregate tok/s is sibling output tokens divided by the placebo phase wall time.",
        },
    }


def _histogram(values: list[float], bins: int = 24) -> dict:
    vals = [v for v in values if np.isfinite(v)]
    if not vals:
        return {"bins": [], "counts": []}
    lo, hi = float(min(vals)), float(max(vals))
    if hi <= lo:
        hi = lo + 1e-6
    counts, edges = np.histogram(vals, bins=bins, range=(lo, hi))
    return {"bins": [float(x) for x in edges], "counts": [int(c) for c in counts]}
