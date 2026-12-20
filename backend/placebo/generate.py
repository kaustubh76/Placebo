"""Generate the placebo arm: 128 sibling requests on Ultra-fast with at most 32 in flight.

Invalid siblings get ONE re-send, then are dropped. Exact duplicates are dropped by canonical
hash. The caller's `on_sibling` callback backtests the sibling, applies the near-duplicate
correlation cap, emits `sibling_scored`, and returns True if the sibling is kept.

Requests run through a concurrency window (default 64), so a finished request immediately frees a slot
for the next one instead of waiting for a whole batch barrier; results are processed as they
arrive so the live histogram fills while generation is still running.
"""
from __future__ import annotations

import asyncio
import inspect
from typing import Awaitable, Callable

from backend.config import (BATCH_SIZE, MAX_EXTRA_BATCHES, MIN_DISTINCT_SIBLINGS, N_SIBLINGS,
                            PLACEBO_CONCURRENCY)
from backend.dsl.compile import SCHEMA
from backend.models import prompts
from backend.models.client import ModelResult, ultra_chat
from backend.models.jsonutil import extract_json
from backend.placebo.dedupe import canonical_hash, manifest_sample, validate_sibling

STRATEGY_FORMAT = {
    "type": "json_schema",
    "json_schema": {"name": "sibling_strategy", "schema": SCHEMA, "strict": True},
}

CallFn = Callable[..., Awaitable[ModelResult]]
# Tail-latency cut: once this share of a wave has answered, the rest get a short grace period.
STRAGGLER_SHARE = 0.90
STRAGGLER_GRACE_S = 3.0
OnSibling = Callable[[dict, dict], Awaitable[bool] | bool]
# progress after every finished request: {"done", "planned", "tokens", "in_flight"}
OnProgress = Callable[[dict], Awaitable[None] | None]


def _median_round(xs: list[float]) -> int | None:
    if not xs:
        return None
    v = sorted(xs)
    n = len(v)
    return round(v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2.0)


def _default_call(messages: list[dict], **kw) -> Awaitable[ModelResult]:
    return ultra_chat(messages, **kw)


async def _request_one(call_fn: CallFn, candidate: dict, manifest: dict, index: int,
                       retry_note: str | None = None) -> tuple[dict | None, list[ModelResult], str | None]:
    system = prompts.SIBLINGS_SYSTEM
    user = prompts.siblings_user(candidate, manifest, index)
    if retry_note:
        user += f"\n\nYour previous output was invalid: {retry_note}. Return only a valid sibling JSON object."
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    res = await call_fn(messages, max_tokens=1600, temperature=1.0,
                        response_format=STRATEGY_FORMAT)
    logs = [res]
    if not res.ok:
        return None, logs, f"model error: {res.error}"
    obj = extract_json(res.content)
    if obj is None:
        return None, logs, "unparseable JSON"
    return obj, logs, None


async def _one_with_retry(call_fn: CallFn, candidate: dict, manifest: dict,
                          index: int) -> tuple[dict | None, list[ModelResult], str | None]:
    obj, logs, err = await _request_one(call_fn, candidate, manifest, index)
    if obj is not None:
        ok, reasons = validate_sibling(candidate, obj, manifest)
        if ok:
            return obj, logs, None
        err = "; ".join(reasons)
    # exactly one re-send
    obj2, logs2, err2 = await _request_one(call_fn, candidate, manifest, index, retry_note=err)
    logs.extend(logs2)
    if obj2 is not None:
        ok, reasons = validate_sibling(candidate, obj2, manifest)
        if ok:
            return obj2, logs, None
        err2 = "; ".join(reasons)
    return None, logs, err2 or err


async def generate_siblings(
    candidate: dict,
    manifest: dict,
    *,
    n: int = N_SIBLINGS,
    batch_size: int = BATCH_SIZE,
    concurrency: int | None = None,
    seed: int = 42,
    call_fn: CallFn | None = None,
    on_sibling: OnSibling | None = None,
    extra_batches: int = MAX_EXTRA_BATCHES,
    min_distinct: int = MIN_DISTINCT_SIBLINGS,
    phase: str = "placebo",
    log: list[dict] | None = None,
    max_output_tokens: int | None = None,
    on_progress: OnProgress | None = None,
) -> dict:
    call_fn = call_fn or _default_call
    log = log if log is not None else []
    stats = {
        "requested": 0, "valid": 0, "invalid_dropped": 0, "exact_dups": 0,
        "near_dups": 0, "kept": 0, "reroutes": 0, "model_errors": 0,
        "source": "llm", "fallback_used": False, "manifest_sampled": 0,
        "siblings": [], "output_tokens": 0, "budget_stopped": False, "stragglers_cancelled": 0,
        "planned": 0, "in_flight": 0,
    }
    decode_rates: list[float] = []  # per-stream tokens/s of each answered call, for the live meter
    first_tokens: list[float] = []
    seen: set[str] = set()
    sem = asyncio.Semaphore(max(1, concurrency or PLACEBO_CONCURRENCY))
    pending: list[asyncio.Task] = []

    async def judge(obj: dict, h: str, index: int) -> None:
        # backtest + near-duplicate check run concurrently with generation; counted when done
        kept = True
        if on_sibling is not None:
            res = on_sibling(obj, {"hash": h, "index": index})
            kept = bool(await res) if inspect.isawaitable(res) else bool(res)
        if kept:
            stats["kept"] += 1
            stats["siblings"].append(obj)
        else:
            stats["near_dups"] += 1

    async def guarded(index: int):
        async with sem:
            if max_output_tokens is not None and stats["output_tokens"] >= max_output_tokens:
                stats["budget_stopped"] = True
                return index, (None, [], "per-trial token cap reached")
            stats["in_flight"] += 1
            try:
                return index, await _one_with_retry(call_fn, candidate, manifest, index)
            finally:
                stats["in_flight"] -= 1

    async def process(obj: dict | None, logs: list[ModelResult], err: str | None) -> None:
        stats["requested"] += 1
        for r in logs:
            stats["output_tokens"] += int(r.output_tokens or 0)
            stats["reroutes"] += r.reroutes
            if not r.ok:
                stats["model_errors"] += 1
            log.append(r.log_record(phase=phase))
            if r.ok and r.ttft_ms is not None and r.total_ms > r.ttft_ms and r.output_tokens > 1:
                decode_rates.append(r.output_tokens / ((r.total_ms - r.ttft_ms) / 1000.0))
                first_tokens.append(r.ttft_ms)
        if on_progress is not None:
            res = on_progress({"done": stats["requested"], "planned": stats["planned"],
                               "tokens": stats["output_tokens"], "in_flight": stats["in_flight"],
                               # a median of a handful is noise (one burst reads as 100k tok/s): wait for 8
                               "decode_tok_s": _median_round(decode_rates) if len(decode_rates) >= 8 else None,
                               "ttft_ms": _median_round(first_tokens) if len(first_tokens) >= 8 else None})
            if inspect.isawaitable(res):
                await res
        if obj is None:
            stats["invalid_dropped"] += 1
            return
        stats["valid"] += 1
        h = canonical_hash(obj)
        if h in seen:
            stats["exact_dups"] += 1
            return
        seen.add(h)
        pending.append(asyncio.create_task(judge(obj, h, stats["requested"])))

    async def run_wave(count: int, start_index: int) -> int:
        stats["planned"] += count
        tasks = {asyncio.create_task(guarded(start_index + k)) for k in range(count)}
        done_n = 0
        deadline: float | None = None
        loop = asyncio.get_running_loop()
        while tasks:
            timeout = None if deadline is None else max(0.0, deadline - loop.time())
            finished, tasks = await asyncio.wait(tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            for fut in finished:
                _idx, (obj, logs, err) = fut.result()
                done_n += 1
                await process(obj, logs, err)
            if deadline is None and done_n >= STRAGGLER_SHARE * count:
                deadline = loop.time() + STRAGGLER_GRACE_S
            if deadline is not None and loop.time() >= deadline and tasks:
                # tail latency: the slowest few requests are cut, not waited for (counted, not hidden)
                for t in tasks:
                    t.cancel()
                stats["stragglers_cancelled"] += len(tasks)
                await asyncio.gather(*tasks, return_exceptions=True)
                tasks = set()
        if pending:
            await asyncio.gather(*pending)
            pending.clear()
        return start_index + count

    next_index = 1
    next_index = await run_wave(n, next_index)

    extra = 0
    while stats["kept"] < min_distinct and extra < extra_batches:
        extra += 1
        next_index = await run_wave(batch_size, next_index)

    if stats["kept"] < min_distinct:
        import numpy as np
        rng = np.random.default_rng(seed)
        need = n - stats["kept"]
        sampled = manifest_sample(candidate, manifest, rng, need)
        stats["fallback_used"] = True
        stats["source"] = "llm+manifest_fallback"
        async def judge_sampled(obj: dict, h: str, index: int) -> None:
            kept = True
            if on_sibling is not None:
                res = on_sibling(obj, {"hash": h, "index": index})
                kept = bool(await res) if inspect.isawaitable(res) else bool(res)
            if kept:
                stats["kept"] += 1
                stats["manifest_sampled"] += 1
                stats["siblings"].append(obj)
            else:
                stats["near_dups"] += 1

        jobs = []
        for obj in sampled:
            h = canonical_hash(obj)
            if h in seen:
                continue
            seen.add(h)
            jobs.append(judge_sampled(obj, h, stats["requested"] + 1 + len(jobs)))
        if jobs:
            await asyncio.gather(*jobs)
    stats["decode_tok_s"] = _median_round(decode_rates)
    stats["ttft_ms"] = _median_round(first_tokens)
    return stats
