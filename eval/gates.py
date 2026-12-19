"""Go / no-go gates G1-G4 from docs/PLACEBO_Spec.md §20.

G1 Sibling diversity: 64 siblings for one strategy -> >=70% distinct after de-duplication;
   Sharpe spread non-trivial (pre-registered: IQR of annualised IS Sharpe >= 0.2).
G2 Time-travel catches a planted cheat: flags 2/2 cheats, 0/3 clean strategies.
G3 Translation fidelity: 3 public Python strategies -> >=2/3 pass the fidelity gate.
G4 Trial time end to end (no UI): <= 40 s for 128 siblings.

Usage: python eval/gates.py [--only G1,G2,G3,G4]
Writes eval/gates.json.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config  # noqa: E402
from backend.dsl.compile import compile_signals, validate_strategy  # noqa: E402
from backend.engine.backtest import backtest, slice_returns, split_index  # noqa: E402
from backend.pipeline import (_daily_states, _eval_strategy, execute_trial,  # noqa: E402
                              translate_strategy)
from backend.placebo.dedupe import canonical_hash  # noqa: E402
from backend.placebo.generate import generate_siblings  # noqa: E402
from backend.safety.timetravel import safety_report  # noqa: E402
from backend.sandbox.runner import run_python_batch  # noqa: E402
from backend.stats.rank import sharpe  # noqa: E402
from data.loader import load_klines  # noqa: E402

CORPUS = config.CORPUS_DIR


async def gate_g1() -> dict:
    df, _ = load_klines("BTCUSDT", "1h")
    split = split_index(len(df), 0.8)
    tr = await translate_strategy((CORPUS / "control_trend_sma.py").read_text(), "python",
                                  "BTCUSDT", "1h", 10, 5)
    if not tr.get("ok"):
        return {"pass": False, "error": tr.get("untrialable_reason")}
    candidate, manifest = tr["strategy"], tr["manifest"]
    sharpes: list[float] = []
    kept: list[dict] = []

    async def on_sib(sib, meta):
        ev = _eval_strategy(df, sib, 10, 5, split)
        kept.append(sib)
        sharpes.append(ev["is_sharpe"])
        return True

    stats = await generate_siblings(candidate, manifest, n=64, batch_size=32, seed=42,
                                    on_sibling=on_sib, extra_batches=0, min_distinct=0)
    valid = stats["valid"]
    distinct = stats["kept"]
    ratio = distinct / max(valid, 1)
    q25, q75 = np.percentile(sharpes, [25, 75]) if sharpes else (0.0, 0.0)
    iqr = float(q75 - q25)
    passed = bool(ratio >= 0.70 and iqr >= 0.2)
    return {
        "pass": passed, "requested": stats["requested"], "valid": valid,
        "distinct": distinct, "distinct_ratio": round(ratio, 3),
        "sharpe_iqr": round(iqr, 3), "sharpe_min": round(float(min(sharpes)), 3) if sharpes else None,
        "sharpe_max": round(float(max(sharpes)), 3) if sharpes else None,
        "manifest_choices": len(manifest["choices"]), "family": manifest.get("family"),
        "thresholds": {"distinct_ratio": 0.70, "sharpe_iqr": 0.2},
    }


def gate_g2() -> dict:
    df, _ = load_klines("BTCUSDT", "1h")
    cheats = ["cheat_future_close.py", "cheat_centered_ma.py"]
    cleans = ["control_trend_sma.py", "public_macd_cross.py", "public_rsi_reversion.py"]
    res = {"cheats": {}, "cleans": {}}

    def batch(src):
        return lambda frames: run_python_batch(src, frames)

    for name in cheats:
        src = (CORPUS / name).read_text()
        rep = safety_report(df, src, batch(src), is_python=True, seed=42)
        res["cheats"][name] = {"flagged": not rep.get("pass"),
                               "first_diff": rep.get("first_diff"),
                               "error": rep.get("error")}
    for name in cleans:
        src = (CORPUS / name).read_text()
        rep = safety_report(df, src, batch(src), is_python=True, seed=42)
        res["cleans"][name] = {"flagged": not rep.get("pass"), "error": rep.get("error"),
                               "note": rep.get("note")}
    caught = sum(1 for v in res["cheats"].values() if v["flagged"])
    false_pos = sum(1 for v in res["cleans"].values() if v["flagged"])
    return {"pass": bool(caught == 2 and false_pos == 0), "caught": caught, "false_positives": false_pos,
            "detail": res}


async def gate_g3() -> dict:
    df, _ = load_klines("BTCUSDT", "1h")
    split = split_index(len(df), 0.8)
    names = ["public_macd_cross.py", "public_donchian_breakout.py", "public_roc_momentum.py"]
    detail = {}
    passed_n = 0
    for name in names:
        src = (CORPUS / name).read_text()
        tr = await translate_strategy(src, "python", "BTCUSDT", "1h", 10, 5)
        if not tr.get("ok"):
            detail[name] = {"pass": False, "reason": tr.get("untrialable_reason")}
            continue
        try:
            orig_sig = run_python_batch(src, [df])[0]
        except Exception as exc:  # noqa: BLE001
            detail[name] = {"pass": False, "reason": f"sandbox: {exc}"}
            continue
        cand = _eval_strategy(df, tr["strategy"], 10, 5, split)
        orig_res = backtest(df, orig_sig, fee_bps=10, slippage_bps=5,
                            direction=tr["strategy"].get("direction", "long_only"),
                            fraction=float(tr["strategy"]["sizing"].get("fraction", 1.0)))
        ds_o = _daily_states(orig_sig, df.index)
        ds_t = _daily_states(cand["signals"], df.index)
        common = ds_o.index.intersection(ds_t.index)
        match = float(np.mean(ds_o.loc[common].to_numpy() == ds_t.loc[common].to_numpy()))
        rel = abs(orig_res.total_return - cand["result"].total_return) / max(abs(orig_res.total_return), 0.01)
        ok = bool(match >= config.FIDELITY_SIGNAL_MATCH and rel <= config.FIDELITY_RETURN_REL)
        passed_n += int(ok)
        detail[name] = {"pass": ok, "daily_signal_match": round(match, 4),
                        "return_rel_diff": round(rel, 4),
                        "notes": tr.get("notes", [])[:3]}
    return {"pass": bool(passed_n >= 2), "passed": passed_n, "of": len(names), "detail": detail}


async def gate_g4() -> dict:
    src = (CORPUS / "control_trend_sma.py").read_text()
    events = []

    async def emit(t, p):
        events.append((t, p))

    spec = {"trial_id": "gate-g4", "source": src, "format": "python", "asset": "BTCUSDT",
            "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5, "seed": 42}
    t0 = time.perf_counter()
    report = await execute_trial(spec, emit)
    wall = time.perf_counter() - t0
    ms = report.get("duration_ms", wall * 1000)
    return {"pass": bool(ms <= 40_000), "duration_ms": ms,
            "placebo_n_distinct": (report.get("placebo") or {}).get("n_distinct"),
            "placebo_requested": (report.get("placebo") or {}).get("requested"),
            "verdict": (report.get("verdict") or {}).get("code")}


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="G1,G2,G3,G4")
    args = ap.parse_args()
    only = [x.strip().upper() for x in args.only.split(",") if x.strip()]
    out_path = ROOT / "eval" / "gates.json"
    results = json.loads(out_path.read_text()) if out_path.exists() else {}
    for g in only:
        t0 = time.perf_counter()
        print(f"running {g} ...", flush=True)
        if g == "G1":
            r = await gate_g1()
        elif g == "G2":
            r = gate_g2()
        elif g == "G3":
            r = await gate_g3()
        elif g == "G4":
            r = await gate_g4()
        else:
            continue
        r["elapsed_s"] = round(time.perf_counter() - t0, 1)
        results[g] = r
        out_path.write_text(json.dumps(results, indent=2, default=str))
        print(f"{g}: {'PASS' if r.get('pass') else 'FAIL'}  ({r['elapsed_s']}s)", flush=True)
        print(json.dumps({k: v for k, v in r.items() if k not in ('detail',)}, default=str)[:600], flush=True)
    if all(g in results for g in ("G1", "G2", "G3", "G4")):
        kill = (not results["G1"].get("pass")) and (not results["G3"].get("pass"))
        print("KILL RULE (G1 and G3 both fail):", kill)


if __name__ == "__main__":
    asyncio.run(main())
