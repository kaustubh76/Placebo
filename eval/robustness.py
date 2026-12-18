"""Robustness checks (§19D):
1. Same strategy, 3 seeds -> how stable are verdict and percentile?
2. LLM placebo vs manifest-sampling placebo -> compare distributions and candidate percentile.

Usage: python eval/robustness.py
Writes eval/robustness.json.
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config  # noqa: E402
from backend.engine.backtest import split_index  # noqa: E402
from backend.pipeline import _eval_strategy, execute_trial, translate_strategy  # noqa: E402
from backend.placebo.dedupe import canonical_hash, manifest_sample, max_abs_corr  # noqa: E402
from backend.placebo.generate import generate_siblings  # noqa: E402
from backend.stats.rank import placebo_percentile, sharpe  # noqa: E402
from data.loader import load_klines  # noqa: E402

CORPUS = config.CORPUS_DIR


async def seed_stability() -> list[dict]:
    src = (CORPUS / "control_trend_sma.py").read_text()
    out = []
    for seed in (42, 43, 44):
        events = []

        async def emit(t, p):
            events.append(t)

        spec = {"trial_id": f"robust-seed-{seed}", "source": src, "format": "python",
                "asset": "BTCUSDT", "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5,
                "seed": seed}
        rep = await execute_trial(spec, emit)
        st = rep.get("stats") or {}
        out.append({"seed": seed, "verdict": (rep.get("verdict") or {}).get("code"),
                    "placebo_percentile": st.get("placebo_percentile"), "rank": st.get("placebo_rank"),
                    "of": st.get("of"), "dsr": st.get("dsr"), "holdout_sharpe": st.get("holdout_sharpe"),
                    "n_distinct": (rep.get("placebo") or {}).get("n_distinct"),
                    "duration_ms": rep.get("duration_ms")})
        print("seed", seed, out[-1], flush=True)
    return out


async def llm_vs_manifest() -> dict:
    df, _ = load_klines("BTCUSDT", "1h")
    split = split_index(len(df), 0.8)
    tr = await translate_strategy((CORPUS / "control_trend_sma.py").read_text(), "python",
                                  "BTCUSDT", "1h", 10, 5)
    candidate, manifest = tr["strategy"], tr["manifest"]
    cand = _eval_strategy(df, candidate, 10, 5, split)
    cand_sr = cand["is_sharpe"]

    # LLM siblings (dedupe + correlation cap, as in a trial)
    kept: list[dict] = []
    arrs: list[np.ndarray] = []
    sr_llm: list[float] = []

    async def on_sib(sib, meta):
        ev = _eval_strategy(df, sib, 10, 5, split)
        a = ev["is_returns"].to_numpy(float)
        if any(max_abs_corr(a, o) > config.NEAR_DUP_CORR for o in arrs):
            return False
        arrs.append(a)
        kept.append(sib)
        sr_llm.append(ev["is_sharpe"])
        return True

    await generate_siblings(candidate, manifest, n=128, batch_size=32, seed=42,
                            on_sibling=on_sib, extra_batches=2, min_distinct=96)
    # manifest sampling siblings (deterministic, no LLM)
    rng = np.random.default_rng(42)
    sampled = manifest_sample(candidate, manifest, rng, 128)
    sr_man: list[float] = []
    seen: set[str] = set()
    arrs2: list[np.ndarray] = []
    for s in sampled:
        h = canonical_hash(s)
        if h in seen:
            continue
        seen.add(h)
        ev = _eval_strategy(df, s, 10, 5, split)
        a = ev["is_returns"].to_numpy(float)
        if any(max_abs_corr(a, o) > config.NEAR_DUP_CORR for o in arrs2):
            continue
        arrs2.append(a)
        sr_man.append(ev["is_sharpe"])

    def desc(xs):
        if not xs:
            return {}
        a = np.asarray(xs, float)
        return {"n": len(xs), "mean": float(a.mean()), "std": float(a.std(ddof=1)) if len(a) > 1 else 0.0,
                "q25": float(np.percentile(a, 25)), "median": float(np.median(a)),
                "q75": float(np.percentile(a, 75)), "min": float(a.min()), "max": float(a.max())}

    return {
        "candidate_is_sharpe": cand_sr,
        "llm": {"n_distinct": len(sr_llm), "sharpes": desc(sr_llm),
                "candidate_percentile": placebo_percentile(cand_sr, sr_llm)},
        "manifest_sampling": {"n_distinct": len(sr_man), "sharpes": desc(sr_man),
                              "candidate_percentile": placebo_percentile(cand_sr, sr_man)},
    }


async def main() -> None:
    out = {"seed_stability": await seed_stability(), "llm_vs_manifest": await llm_vs_manifest()}
    (ROOT / "eval" / "robustness.json").write_text(json.dumps(out, indent=2, default=str))
    print(json.dumps(out["llm_vs_manifest"], indent=2)[:1500])


if __name__ == "__main__":
    asyncio.run(main())
