"""Run one trial from the terminal (no UI).

Usage: python eval/run_trial.py --source-file path.py [--format python] [--asset BTCUSDT]
       [--timeframe 1h] [--fee 10] [--slippage 5] [--out report.json]
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.pipeline import execute_trial  # noqa: E402


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source-file", required=True)
    ap.add_argument("--format", default="auto")
    ap.add_argument("--asset", default="BTCUSDT")
    ap.add_argument("--timeframe", default="1h")
    ap.add_argument("--fee", type=float, default=10.0)
    ap.add_argument("--slippage", type=float, default=5.0)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    source = Path(args.source_file).read_text(encoding="utf-8")
    t0 = time.perf_counter()

    async def emit(type_: str, payload: dict) -> None:
        dt = time.perf_counter() - t0
        if type_ == "sibling_scored":
            if payload["i"] % 16 == 0 or payload["i"] <= 3:
                print(f"[{dt:6.2f}s] sibling #{payload['i']:3d} sharpe={payload['sharpe']:.3f} "
                      f"rank_so_far={payload['rank_so_far']}/{payload['of']}", flush=True)
        elif type_ == "phase_done":
            print(f"[{dt:6.2f}s] done {payload.get('phase')}: {payload.get('summary')}", flush=True)
        elif type_ == "verdict":
            print(f"[{dt:6.2f}s] VERDICT: {payload.get('label')} — {payload.get('explanation')}", flush=True)
        elif type_ == "error":
            print(f"[{dt:6.2f}s] ERROR: {payload}", flush=True)

    spec = {"trial_id": "cli", "source": source, "format": args.format, "asset": args.asset,
            "timeframe": args.timeframe, "fee_bps": args.fee, "slippage_bps": args.slippage,
            "seed": args.seed}
    report = await execute_trial(spec, emit)
    out = Path(args.out) if args.out else ROOT / "eval" / "last_report.json"
    out.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    st = report.get("stats") or {}
    print(json.dumps({
        "verdict": (report.get("verdict") or {}).get("code"),
        "duration_ms": report.get("duration_ms"),
        "placebo": {k: (report.get("placebo") or {}).get(k) for k in
                    ("requested", "valid", "exact_dups", "near_dups", "n_distinct", "source")},
        "stats": {k: st.get(k) for k in ("placebo_rank", "of", "placebo_percentile", "dsr", "pbo",
                                          "holdout_sharpe", "random_percentile", "candidate_is_sharpe")},
        "safety_pass": (report.get("safety") or {}).get("pass"),
        "fidelity": (report.get("fidelity") or {}).get("pass"),
    }, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
