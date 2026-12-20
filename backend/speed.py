"""Ultra-fast vs standard serving of the same model: the live race and the measured benchmark.

* Two lanes, one model (DeepSeek V4.1 Flash 1214): Fireworks Ultra-fast and Fireworks standard serving.
* Both lanes get byte-identical requests: the production look-alike prompt and settings.
* `POST /api/race` streams a live race (8 requests per lane, all at once) as server-sent events.
* `GET /api/speed` serves the pre-registered benchmark (bench/speed-benchmark.json, method in
  docs/speed-method.md), the run log's per-served-model figures and the live-race ledger.
* Errors are reported, never retried. Every figure is measured; nothing is extrapolated here.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import time
import uuid
from collections import deque
from functools import lru_cache
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

from backend import config, store
from backend.models import prompts
from backend.models.client import chat_on

LANES: dict[str, dict[str, str]] = {
    "ultra": {"label": "Ultra-fast",
              "model": os.environ.get("PLACEBO_RACE_ULTRA",
                                      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast")},
    "standard": {"label": "Standard serving",
                 "model": os.environ.get("PLACEBO_RACE_STANDARD",
                                         "accounts/fireworks/models/deepseek-v4p1-flash-1214")},
}
MODEL_NAME = "DeepSeek V4.1 Flash"
MAX_TOKENS = 1600          # production look-alike settings (backend/placebo/generate.py)
TEMPERATURE = 1.0
RACE_CELLS = 4             # requests per lane in a live race
# The Fireworks plan has a rolling 5-hour usage cap that trials share, so races get a site-wide budget
RACE_BUDGET = int(os.environ.get("PLACEBO_RACE_BUDGET", "6"))
RACE_WINDOW_S = float(os.environ.get("PLACEBO_RACE_WINDOW_H", "5")) * 3600.0
REGISTERED_REPEATS = 3     # docs/speed-method.md
RACE_STRATEGIES = ("ema20_100", "tsmom28", "boll20")
FLUSH_S = 0.06             # live text is batched per lane at this interval
BENCH_PATH = config.ROOT / "bench" / "speed-benchmark.json"
LIBRARY_REGISTRY = config.ROOT / "trials" / "library" / "registry.json"

router = APIRouter()
_race_lock = asyncio.Lock()
_race_starts: deque = deque()  # monotonic start times of races in the budget window


def race_budget_left() -> int:
    now = time.monotonic()
    while _race_starts and now - _race_starts[0] >= RACE_WINDOW_S:
        _race_starts.popleft()
    return max(0, RACE_BUDGET - len(_race_starts))


# ----------------------------------------------------------------------------- workload
@lru_cache(maxsize=1)
def _registry() -> dict[str, dict]:
    if not LIBRARY_REGISTRY.exists():
        return {}
    reg = json.loads(LIBRARY_REGISTRY.read_text(encoding="utf-8"))
    return {c["id"]: c for c in reg.get("candidates", [])}


def race_strategies() -> list[dict]:
    reg = _registry()
    return [{"id": cid, "name": reg[cid]["name"], "timeframe": reg[cid]["timeframe"]}
            for cid in RACE_STRATEGIES if cid in reg]


def race_messages(strategy_id: str, index: int) -> list[dict]:
    """The production look-alike request for library strategy `strategy_id`, look-alike #index."""
    c = _registry()[strategy_id]
    return [{"role": "system", "content": prompts.SIBLINGS_SYSTEM},
            {"role": "user", "content": prompts.siblings_user(c["strategy"], c["manifest"], index)}]


def response_format() -> dict:
    from backend.placebo.generate import STRATEGY_FORMAT
    return STRATEGY_FORMAT


# ----------------------------------------------------------------------------- summaries
def _median(xs: list[float]) -> float | None:
    xs = sorted(x for x in xs if x is not None and math.isfinite(x))
    if not xs:
        return None
    n = len(xs)
    return float(xs[n // 2]) if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2.0


def _decode_rate(row: dict) -> float | None:
    tt, tm, ot = row.get("ttft_ms"), row.get("total_ms"), row.get("output_tokens") or 0
    if tt is None or not tm or tm <= tt or ot <= 1:
        return None
    return ot / ((tm - tt) / 1000.0)


def _ok(row: dict) -> bool:
    return str(row.get("status")) == "200" and not row.get("error")


def err_kind(row: dict) -> str | None:
    """Why a call has no answer, in words. None when it answered."""
    if _ok(row):
        return None
    err = str(row.get("error") or "")
    if "usage_limit_reached" in err:
        return "plan usage cap"
    if str(row.get("status")) == "429":
        return "rate limited"
    if "Timeout" in str(row.get("status")) or "timeout" in err.lower():
        return "timed out"
    return f"error {row.get('status')}"


def summarize_run(rows: list[dict]) -> dict:
    """One lane's run: wall time from the first request to the last answer (errors count as answered
    when their error returned), time to 90% answered, medians over successful calls."""
    ends = sorted(float(r.get("start_ms") or 0.0) + float(r.get("total_ms") or 0.0) for r in rows)
    ok = [r for r in rows if _ok(r)]
    out_tokens = sum(int(r.get("output_tokens") or 0) for r in ok)
    wall = ends[-1] if ends else 0.0
    t90 = ends[max(0, math.ceil(0.9 * len(ends)) - 1)] if ends else 0.0
    ttft = _median([r.get("ttft_ms") for r in ok])
    dec = _median([_decode_rate(r) for r in ok])
    errors: dict[str, int] = {}
    for r in rows:
        k = err_kind(r)
        if k:
            errors[k] = errors.get(k, 0) + 1
    return {
        "calls": len(rows), "ok": len(ok), "errors": errors, "complete": bool(rows) and len(ok) == len(rows),
        "wall_ms": round(wall, 1), "t90_ms": round(t90, 1),
        "ttft_median_ms": round(ttft, 1) if ttft is not None else None,
        "decode_median_tok_s": round(dec, 1) if dec is not None else None,
        "output_tokens": out_tokens,
        "aggregate_tok_s": round(out_tokens / (wall / 1000.0), 1) if wall > 0 and out_tokens else None,
        "served_models": sorted({r.get("served_model") for r in ok if r.get("served_model")}),
    }


def _ratio(a: float | None, b: float | None, digits: int = 3) -> float | None:
    return round(a / b, digits) if a and b else None


def summarize_benchmark(body: dict) -> dict:
    """Per lane: every repeat's summary, the pre-registered headline (median wall time over the
    registered repeats, only when every one of them completed), medians over every answered call,
    and one run's per-call timeline (start, first token, end; ms)."""
    calls = body.get("calls") or []
    lanes: dict[str, dict] = {}
    for lane in LANES:
        lane_calls = [c for c in calls if c.get("lane") == lane]
        reps = sorted({int(c["repeat"]) for c in lane_calls})
        runs = [{"repeat": rep, **summarize_run([c for c in lane_calls if int(c["repeat"]) == rep])}
                for rep in reps]
        if not runs:
            continue
        complete = [r for r in runs if r["complete"]]
        registered = len(complete) == REGISTERED_REPEATS == len(runs)
        ok_rows = [c for c in lane_calls if _ok(c)]
        # the timeline: the median complete run, else the run with the most answers
        mid = (sorted(complete, key=lambda r: r["wall_ms"])[(len(complete) - 1) // 2] if complete
               else max(runs, key=lambda r: (r["ok"], -r["repeat"])))
        rows = sorted((c for c in lane_calls if int(c["repeat"]) == mid["repeat"]), key=lambda c: int(c["i"]))
        dec = _median([_decode_rate(c) for c in ok_rows])
        ttft = _median([c.get("ttft_ms") for c in ok_rows])
        refused: dict[str, int] = {}
        for c in lane_calls:
            k = err_kind(c)
            if k:
                refused[k] = refused.get(k, 0) + 1
        wall = _median([r["wall_ms"] for r in complete])
        lanes[lane] = {
            "label": LANES[lane]["label"], "model": (body.get("meta") or {}).get("lanes", {}).get(lane),
            "runs": runs,
            "complete_runs": len(complete),
            "measured_as_registered": registered,
            "wall_median_ms": round(wall, 1) if registered and wall is not None else None,
            "ttft_median_ms": round(ttft, 1) if ttft is not None else None,
            "decode_median_tok_s": round(dec, 1) if dec is not None else None,
            "calls": len(lane_calls), "answered": len(ok_rows), "unanswered": refused,
            "served_models": sorted({m for r in runs for m in r["served_models"]}),
            # every answered call, for the per-call distributions
            "per_call": {
                "decode": [round(d) for d in (_decode_rate(c) for c in ok_rows) if d is not None],
                "ttft": [round(float(c["ttft_ms"])) for c in ok_rows if c.get("ttft_ms") is not None],
            },
            "timeline": {
                "repeat": mid["repeat"], "complete": mid["complete"], "wall_ms": mid["wall_ms"],
                "s": [round(float(c.get("start_ms") or 0)) for c in rows],
                "f": [round(float(c.get("start_ms") or 0) + float(c["ttft_ms"])) if c.get("ttft_ms") is not None
                      else None for c in rows],
                "e": [round(float(c.get("start_ms") or 0) + float(c.get("total_ms") or 0)) for c in rows],
                "ok": [_ok(c) for c in rows],
            },
        }
    u, s = lanes.get("ultra"), lanes.get("standard")
    answered = sum(1 for c in calls if _ok(c))
    unanswered: dict[str, int] = {}
    for c in calls:
        k = err_kind(c)
        if k:
            unanswered[k] = unanswered.get(k, 0) + 1
    both_registered = bool(u and s and u["measured_as_registered"] and s["measured_as_registered"])
    return {
        "meta": body.get("meta") or {},
        "lanes": lanes,
        "outcome": {"calls": len(calls), "answered": answered, "unanswered": unanswered,
                    "headline_measured": both_registered},
        "headline": {
            "wall_x": _ratio(s["wall_median_ms"], u["wall_median_ms"]) if both_registered else None,
            "decode_x": _ratio(u["decode_median_tok_s"], s["decode_median_tok_s"]),
            "ttft_x": _ratio(s["ttft_median_ms"], u["ttft_median_ms"]),
        } if u and s else None,
    }


@lru_cache(maxsize=1)
def _benchmark_cached(mtime: float) -> dict | None:
    try:
        body = json.loads(BENCH_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return summarize_benchmark(body)


def load_benchmark() -> dict | None:
    try:
        mtime = BENCH_PATH.stat().st_mtime
    except OSError:
        return None
    return _benchmark_cached(mtime)


def production_speeds() -> list[dict]:
    """The run log, grouped by the model that actually served each look-alike call."""
    groups: dict[str, list[dict]] = {}
    for r in store.served_model_speeds():
        groups.setdefault(r["served_model"], []).append(r)
    out = []
    for model, rows in groups.items():
        ttft = _median([r.get("ttft_ms") for r in rows])
        dec = _median([_decode_rate(r) for r in rows])
        out.append({
            "served_model": model, "ultra": config.is_ultra_served(model),
            "calls": len(rows), "trials": len({r["trial_id"] for r in rows}),
            "ttft_median_ms": round(ttft, 1) if ttft is not None else None,
            "decode_median_tok_s": round(dec, 1) if dec is not None else None,
            "total_median_ms": round(_median([r.get("total_ms") for r in rows]) or 0.0, 1),
        })
    return sorted(out, key=lambda d: -d["calls"])


def race_ledger() -> dict:
    """Finished races (both lanes answered every request) and the latest one, for replay."""
    races = store.list_races()
    done = [r for r in races if r["summary"].get("first")]
    xs = [r["summary"].get("wall_x") for r in done]
    ds = [r["summary"].get("decode_x") for r in done]
    return {
        "count": len(done),
        "unfinished": len(races) - len(done),
        "ultra_first": sum(1 for r in done if r["summary"].get("first") == "ultra"),
        "wall_x_median": round(_median(xs), 2) if _median(xs) is not None else None,
        "decode_x_median": round(_median(ds), 2) if _median(ds) is not None else None,
        "last": done[0] if done else None,
    }


def lane_summary(cells: list[dict]) -> dict:
    s = summarize_run(cells)
    return {k: s[k] for k in ("calls", "ok", "errors", "wall_ms", "ttft_median_ms", "decode_median_tok_s",
                              "output_tokens", "served_models")}


def race_summary(cells: list[dict]) -> dict:
    lanes = {lane: lane_summary([c for c in cells if c["lane"] == lane]) for lane in LANES}
    u, s = lanes["ultra"], lanes["standard"]
    complete = u["ok"] == u["calls"] > 0 and s["ok"] == s["calls"] > 0
    return {
        "lanes": lanes,
        "first": ("ultra" if u["wall_ms"] <= s["wall_ms"] else "standard") if complete else None,
        "wall_x": _ratio(s["wall_ms"], u["wall_ms"]) if complete else None,
        "decode_x": _ratio(u["decode_median_tok_s"], s["decode_median_tok_s"]),
        "ttft_x": _ratio(s["ttft_median_ms"], u["ttft_median_ms"]),
        "cap_reached": any(err_kind(c) == "plan usage cap" for c in cells),
    }


# ----------------------------------------------------------------------------- API
_speed_cache: dict[str, Any] = {"at": 0.0, "body": None}


def _race_terms() -> dict:
    return {"cells": RACE_CELLS, "strategies": race_strategies(), "per_hour": _hosted_race_limit(),
            "budget": {"per_window": RACE_BUDGET, "window_h": round(RACE_WINDOW_S / 3600.0, 2),
                       "left": race_budget_left()},
            "running": _race_lock.locked()}


@router.get("/api/speed")
async def speed_info():
    now = time.monotonic()
    if _speed_cache["body"] is None or now - _speed_cache["at"] > 60.0:
        bench, prod, ledger = await asyncio.gather(
            asyncio.to_thread(load_benchmark), asyncio.to_thread(production_speeds),
            asyncio.to_thread(race_ledger))
        _speed_cache["body"] = {
            "model": MODEL_NAME,
            "lanes": {k: {"label": v["label"], "model": v["model"]} for k, v in LANES.items()},
            "benchmark": bench, "production": prod, "races": ledger,
        }
        _speed_cache["at"] = now
    return JSONResponse({**_speed_cache["body"], "race": _race_terms()})


@router.get("/api/races")
async def race_history(limit: int = 20):
    """The latest races (summaries only), newest first: for the race-history menu."""
    rows = await asyncio.to_thread(store.list_races, max(1, min(int(limit), 100)))
    return JSONResponse({"races": rows})


@router.get("/api/race/{race_id}")
async def race_replay(race_id: str):
    row = await asyncio.to_thread(store.get_race, race_id)
    if row is None:
        raise HTTPException(404, "race not found")
    return JSONResponse(row)


def _hosted_race_limit() -> int | None:
    if not config.HOSTED:
        return None
    from backend.app import HOSTED_LIMITS
    return HOSTED_LIMITS.get("race")


class RaceRequest(BaseModel):
    strategy_id: str = RACE_STRATEGIES[0]


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj, separators=(',', ':'))}\n\n"


async def run_race(strategy_id: str, *, call_fn=None, cells: int = RACE_CELLS):
    """Yield race events. All 2 x cells requests start at once, interleaved lane by lane.
    The text and cell events are stored with the race, so it can be replayed with its real timing."""
    call_fn = call_fn or chat_on  # looked up at call time (tests replace it)
    race_id = uuid.uuid4().hex[:12]
    rf = response_format()
    buffers: dict[str, dict[int, list[str]]] = {lane: {} for lane in LANES}
    q: asyncio.Queue = asyncio.Queue()
    t0 = time.perf_counter()
    client = httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0, write=30.0, pool=30.0),
                               limits=httpx.Limits(max_connections=2 * cells, max_keepalive_connections=2 * cells))
    recorded: list[dict] = []

    async def one(lane: str, i: int) -> None:
        start_ms = (time.perf_counter() - t0) * 1000

        def on_piece(text: str, _t: float) -> None:
            buffers[lane].setdefault(i, []).append(text)

        res = await call_fn(LANES[lane]["model"], race_messages(strategy_id, i), max_tokens=MAX_TOKENS,
                            temperature=TEMPERATURE, response_format=rf, on_piece=on_piece, client=client)
        await q.put({
            "lane": lane, "cell": i, "start_ms": round(start_ms, 1),
            "ttft_ms": round(res.ttft_ms, 1) if res.ttft_ms is not None else None,
            "total_ms": round(res.total_ms, 1), "output_tokens": res.output_tokens,
            "served_model": res.served_model, "status": res.status,
            "error": (res.error or "")[:200] or None,
            "t": round((time.perf_counter() - t0) * 1000),
        })

    def flush(lane: str | None = None) -> list[dict]:
        out = []
        t = round((time.perf_counter() - t0) * 1000)
        for ln in ([lane] if lane else list(LANES)):
            chunks = {str(i): "".join(parts) for i, parts in buffers[ln].items() if parts}
            if chunks:
                buffers[ln] = {}
                out.append({"type": "text", "lane": ln, "t": t, "chunks": chunks})
        return out

    yield _sse({"type": "start", "race_id": race_id, "strategy_id": strategy_id, "cells": cells,
                "lanes": {k: {"label": v["label"], "model": v["model"]} for k, v in LANES.items()}})
    tasks = [asyncio.create_task(one(lane, i)) for i in range(1, cells + 1) for lane in LANES]
    done_cells: list[dict] = []
    try:
        while len(done_cells) < len(tasks):
            try:
                cell = await asyncio.wait_for(q.get(), timeout=FLUSH_S)
            except asyncio.TimeoutError:
                for ev in flush():
                    recorded.append(ev)
                    yield _sse(ev)
                continue
            for ev in flush(cell["lane"]):
                recorded.append(ev)
                yield _sse(ev)
            done_cells.append(cell)
            ev = {"type": "cell", **{k: v for k, v in cell.items() if k != "error"},
                  "why": err_kind(cell)}
            recorded.append(ev)
            yield _sse(ev)
        summary = race_summary(done_cells)
        await asyncio.to_thread(store.add_race, race_id, strategy_id, summary, recorded)
        _speed_cache["body"] = None  # the ledger changed
        yield _sse({"type": "done", "race_id": race_id, **summary})
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await client.aclose()
        used = sum(int(c.get("output_tokens") or 0) for c in done_cells if _ok(c))
        if used:
            await asyncio.to_thread(store.add_daily_tokens, used)


RACE_BUSY = "A race is running right now. Try again in a few seconds."


@router.post("/api/race")
async def race(req: RaceRequest, request: Request):
    if req.strategy_id not in RACE_STRATEGIES or req.strategy_id not in _registry():
        raise HTTPException(422, "Races run on the library strategies offered on the page.")
    if _race_lock.locked():
        raise HTTPException(429, RACE_BUSY)
    if race_budget_left() <= 0:
        raise HTTPException(429, f"This copy runs at most {RACE_BUDGET} races every "
                                 f"{RACE_WINDOW_S / 3600.0:g} hours, so trials keep their share of the "
                                 "Fireworks plan. The latest race is replayed below.")
    if store.daily_output_tokens() >= config.DAILY_OUTPUT_TOKEN_CAP:
        raise HTTPException(429, "Today's model budget on this server is used up. Races reopen tomorrow (UTC).")
    if config.HOSTED:
        from backend.app import hosted_limit
        hosted_limit(request, "race")

    async def gen():
        if _race_lock.locked() or race_budget_left() <= 0:  # another race got in first
            yield _sse({"type": "error", "message": RACE_BUSY})
            return
        async with _race_lock:
            _race_starts.append(time.monotonic())
            async for frame in run_race(req.strategy_id):
                yield frame

    return StreamingResponse(gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"})
