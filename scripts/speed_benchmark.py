"""Pre-registered speed benchmark: Fireworks Ultra-fast vs standard serving of the same model.

Method: docs/speed-method.md (written before any result). Writes bench/speed-benchmark.json.

    .venv/bin/python scripts/speed_benchmark.py            # the full pre-registered run (768 calls)
    .venv/bin/python scripts/speed_benchmark.py --dry-run  # print the plan, call nothing

Errors are recorded, never retried. The API key is read from the environment and never printed.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import httpx  # noqa: E402

from backend import speed  # noqa: E402
from backend.models.client import chat_on  # noqa: E402

N_CALLS = 128
CONCURRENCY = 64
ORDER = ["ultra", "standard", "standard", "ultra", "ultra", "standard"]
PAUSE_S = 5.0
STRATEGY_ID = "ema20_100"
OUT = ROOT / "bench" / "speed-benchmark.json"


async def one_run(lane: str, repeat: int) -> list[dict]:
    model = speed.LANES[lane]["model"]
    sem = asyncio.Semaphore(CONCURRENCY)
    client = httpx.AsyncClient(timeout=httpx.Timeout(180.0, connect=15.0, write=30.0, pool=60.0),
                               limits=httpx.Limits(max_connections=CONCURRENCY,
                                                   max_keepalive_connections=CONCURRENCY))
    t0 = time.perf_counter()

    async def call(i: int) -> dict:
        async with sem:
            start_ms = (time.perf_counter() - t0) * 1000
            r = await chat_on(model, speed.race_messages(STRATEGY_ID, i), max_tokens=speed.MAX_TOKENS,
                              temperature=speed.TEMPERATURE, response_format=speed.response_format(),
                              client=client)
        return {
            "lane": lane, "repeat": repeat, "i": i, "start_ms": round(start_ms, 1),
            "ttft_ms": round(r.ttft_ms, 1) if r.ttft_ms is not None else None,
            "total_ms": round(r.total_ms, 1), "output_tokens": r.output_tokens,
            "prompt_tokens": r.prompt_tokens, "cached_tokens": r.cached_tokens,
            "served_model": r.served_model, "status": r.status,
            "error": (r.error or "")[:300] or None, "cost_usd": round(r.cost_usd, 8),
        }

    try:
        rows = await asyncio.gather(*(call(i) for i in range(1, N_CALLS + 1)))
    finally:
        await client.aclose()
    return list(rows)


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    plan = [(lane, ORDER[:k + 1].count(lane)) for k, lane in enumerate(ORDER)]
    print(f"plan: {len(plan)} runs x {N_CALLS} calls at concurrency {CONCURRENCY}: "
          + ", ".join(f"{lane}#{rep}" for lane, rep in plan))
    for lane, spec in speed.LANES.items():
        print(f"  {lane}: {spec['model']}")
    if args.dry_run:
        return 0
    calls: list[dict] = []
    started = datetime.now(timezone.utc)
    for k, (lane, rep) in enumerate(plan):
        if k:
            await asyncio.sleep(PAUSE_S)
        t = time.perf_counter()
        rows = await one_run(lane, rep)
        calls.extend(rows)
        s = speed.summarize_run(rows)
        print(f"{lane}#{rep}: wall {s['wall_ms'] / 1000:.1f}s  t90 {s['t90_ms'] / 1000:.1f}s  "
              f"ok {s['ok']}/{s['calls']}  ttft~{s['ttft_median_ms']}ms  decode~{s['decode_median_tok_s']} tok/s  "
              f"({time.perf_counter() - t:.1f}s)", flush=True)
    try:
        sha = subprocess.run(["git", "rev-parse", "--short=12", "HEAD"], cwd=ROOT, capture_output=True,
                             text=True, check=False).stdout.strip() or None
    except OSError:
        sha = None
    body = {
        "meta": {
            "title": "Fireworks Ultra-fast vs standard serving, same model",
            "method": "docs/speed-method.md",
            "started_at": started.isoformat(timespec="seconds"),
            "finished_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "git": sha,
            "client": "a laptop on home broadband",
            "workload": {"strategy_id": STRATEGY_ID, "calls_per_run": N_CALLS, "concurrency": CONCURRENCY,
                         "max_tokens": speed.MAX_TOKENS, "temperature": speed.TEMPERATURE,
                         "response_format": "strict sibling JSON schema", "reasoning_effort": "none"},
            "order": ORDER,
            "lanes": {k: v["model"] for k, v in speed.LANES.items()},
        },
        "calls": calls,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(body, separators=(",", ":")) + "\n", encoding="utf-8")
    summary = speed.summarize_benchmark(body)
    print(json.dumps(summary["lanes"], indent=2))
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB, {len(calls)} calls)")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
