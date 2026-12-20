"""FastAPI app: trial API, SSE stream, report, scoreboard, health, preview image, frontend."""
from __future__ import annotations

import asyncio
import json
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, model_validator

from backend import config, store
from backend.models.client import ROUTER_STATS, claude_backend, translation_available
from backend.orchestrator import bus, submit_trial
from backend.sandbox.runner import docker_available, sandbox_mode, sandbox_unavailable_reason

MAX_SOURCE_CHARS = 50_000

# ----------------------------------------------------------------------------- hosted-copy guards
# A public hosted copy (PLACEBO_HOSTED=1) limits each visitor, so one person cannot spend the day's
# model budget; the daily token cap stays the hard backstop. Limits are per IP, per rolling hour.
# "claim" counts only claim checks that re-run a strategy; cached re-checks and what-ifs are free
HOSTED_LIMITS = {"trial": 6, "doctor": 3, "enroll": 20, "dosage": 20, "claim": 30, "race": 2}
HOSTED_WINDOW_S = 3600.0
HOSTED_MAX_ACTIVE_TRIALS = 2
NO_TRANSLATION_MSG = ("This hosted copy doesn't translate Python, Pine or English (no Claude key on the server). "
                      "Paste a strategy-language rule file or start from the library; run PLACEBO locally "
                      "for full translation.")


class _RateLimiter:
    def __init__(self) -> None:
        self._hits: dict[tuple[str, str], deque] = {}
        self._lock = threading.Lock()

    def allow(self, kind: str, ip: str, limit: int, window_s: float = HOSTED_WINDOW_S) -> bool:
        now = time.monotonic()
        with self._lock:
            if len(self._hits) > 20_000:  # forget visitors whose window has passed
                self._hits = {k: q for k, q in self._hits.items() if q and now - q[-1] < window_s}
            q = self._hits.setdefault((kind, ip), deque())
            while q and now - q[0] >= window_s:
                q.popleft()
            if len(q) >= limit:
                return False
            q.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


LIMITER = _RateLimiter()


def client_ip(request: Request) -> str:
    """The visitor's address as the hosting edge reports it (Cloudflare sets CF-Connecting-IP)."""
    for h in ("cf-connecting-ip", "true-client-ip"):
        v = request.headers.get(h)
        if v:
            return v.strip()
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[-1].strip()
    return request.client.host if request.client else "unknown"


def hosted_limit(request: Request, kind: str) -> None:
    if not config.HOSTED:
        return
    if not LIMITER.allow(kind, client_ip(request), HOSTED_LIMITS[kind]):
        what = {"trial": "trials", "doctor": "Strategy Doctor runs", "enroll": "forward-trial enrolments",
                "dosage": "sizing requests", "claim": "claim checks",
                "race": "speed races"}[kind]
        raise HTTPException(429, f"This hosted copy allows {HOSTED_LIMITS[kind]} {what} per visitor per hour. "
                                 "Please try again later.")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    from backend.live import feed, forward
    from backend.pipeline import EVAL_POOL
    store.init_db()
    feed.init_tables()
    forward.init_tables()
    store.mark_orphans_failed()
    loop_task = None
    if config.FORWARD_LOOP_ENABLED:
        loop_task = asyncio.create_task(forward.forward_loop(EVAL_POOL, config.FORWARD_INTERVAL_S))
    try:
        yield
    finally:
        if loop_task is not None:
            loop_task.cancel()


app = FastAPI(title="PLACEBO", version="1.0", lifespan=lifespan)

from backend.speed import router as _speed_router  # noqa: E402  (Ultra-fast vs standard serving)

app.include_router(_speed_router)


class ClaimSpec(BaseModel):
    """What a post claimed about the strategy (descriptive: never changes the verdict)."""
    metric: Literal["total_return_pct", "monthly_return_pct", "win_rate_pct", "profit_factor", "sharpe"] | None = None
    value: float | None = Field(None, ge=-1e7, le=1e7)
    note: str | None = Field(None, max_length=280)
    declared_tries: int | None = Field(None, ge=0, le=100_000_000)

    @model_validator(mode="after")
    def _metric_and_value_together(self):
        if (self.metric is None) != (self.value is None):
            raise ValueError("claim metric and value go together")
        if self.metric == "win_rate_pct" and self.value is not None and not 0 <= self.value <= 100:
            raise ValueError("a win rate is between 0 and 100")
        if self.metric == "profit_factor" and self.value is not None and self.value < 0:
            raise ValueError("a profit factor is not negative")
        if self.note is not None:
            self.note = " ".join(self.note.split()) or None
        return self


class TrialRequest(BaseModel):
    source: str = Field(min_length=1, max_length=MAX_SOURCE_CHARS)
    format: str = "auto"
    asset: str = "BTCUSDT"
    timeframe: str = "1h"
    fee_bps: float = config.DEFAULT_FEE_BPS
    slippage_bps: float = config.DEFAULT_SLIPPAGE_BPS
    public: bool = False
    parent_trial_id: str | None = None
    # strategy-language trials only: the free choices that define the AI look-alikes
    manifest: dict | None = None
    # what a post claimed about it; stored with the report, compared on the report page
    claim: ClaimSpec | None = None


class StrategyCheckRequest(BaseModel):
    source: str


@app.post("/api/strategies/validate")
async def validate_strategy_source(req: StrategyCheckRequest):
    """Checks a strategy-language document with the trial path's own validator: no trial, no model calls.

    The rule builder calls it while a visitor tunes a rule, so "valid" on screen means the same thing it
    means when the trial is filed."""
    if len(req.source) > 20_000:
        raise HTTPException(413, "a strategy is at most 20 kB")
    from backend.dsl.compile import validate_strategy
    try:
        strat = json.loads(req.source)
    except json.JSONDecodeError as exc:
        return {"ok": False, "errors": [f"strategy JSON does not parse: {exc}"]}
    if not isinstance(strat, dict):
        return {"ok": False, "errors": ["a strategy is a JSON object"]}
    errs = [str(e) for e in validate_strategy(strat)]
    out = {"ok": not errs, "errors": errs[:8], "asset": strat.get("asset"), "timeframe": strat.get("timeframe")}
    if errs:
        return out
    # a valid rule still needs free settings for its look-alikes: derive them exactly as a trial filed
    # without a manifest will (pipeline.native_strategy), so "valid" here means it can be tried
    from backend.dsl.manifest import auto_manifest
    from backend.pipeline import _manifest_clean
    manifest, merr = _manifest_clean(strat, auto_manifest(strat), [])
    if manifest is None:
        return {**out, "ok": False, "errors": [f"cannot build a placebo group: {merr}"]}
    return {**out, "choices": len(manifest["choices"])}


@app.post("/api/trials")
async def create_trial(req: TrialRequest, request: Request):
    if req.format not in ("auto", "python", "pine", "english", "dsl"):
        raise HTTPException(422, "format must be auto|python|pine|english|dsl")
    if not translation_available():
        from backend.pipeline import detect_format
        if detect_format(req.source, req.format) != "dsl":
            raise HTTPException(422, NO_TRANSLATION_MSG)
        req.format = "dsl"
    if req.manifest is not None and req.format != "dsl":
        raise HTTPException(422, "a manifest is only accepted with format 'dsl'")
    if req.format == "dsl":
        from backend.dsl.compile import validate_strategy
        try:
            strat = json.loads(req.source)
        except json.JSONDecodeError as exc:
            raise HTTPException(422, f"strategy JSON does not parse: {exc}") from exc
        errs = validate_strategy(strat)
        if errs:
            raise HTTPException(422, "invalid strategy: " + "; ".join(errs[:4]))
        req.asset = strat.get("asset", req.asset)
        req.timeframe = strat.get("timeframe", req.timeframe)
        if req.manifest is not None:
            from backend.pipeline import _manifest_clean
            notes: list[str] = []
            cleaned, merr = _manifest_clean(strat, req.manifest, notes)
            if cleaned is None:
                raise HTTPException(422, f"invalid manifest: {merr}" + (f" ({'; '.join(notes[:3])})" if notes else ""))
            req.manifest = cleaned
    if req.parent_trial_id and store.get_trial(req.parent_trial_id) is None:
        raise HTTPException(404, "parent trial not found")
    if req.asset not in config.ASSETS:
        raise HTTPException(422, f"asset must be one of {config.ASSETS}")
    if req.timeframe not in config.TIMEFRAMES:
        raise HTTPException(422, f"timeframe must be one of {config.TIMEFRAMES}")
    if not (0 <= req.fee_bps <= 100) or not (0 <= req.slippage_bps <= 100):
        raise HTTPException(422, "fee_bps and slippage_bps must be in 0..100")
    used = store.daily_output_tokens()
    if used >= config.DAILY_OUTPUT_TOKEN_CAP:
        raise HTTPException(429, "daily token cap reached; no new trials today")
    data_path = config.KLINES_DIR / f"{req.asset}_{req.timeframe}.parquet"
    if not data_path.exists():
        raise HTTPException(503, f"market data for {req.asset} {req.timeframe} is not cached")
    if config.HOSTED and store.count_active_trials() >= HOSTED_MAX_ACTIVE_TRIALS:
        raise HTTPException(429, f"{HOSTED_MAX_ACTIVE_TRIALS} trials are already running on this hosted copy. "
                                 "Please try again in a minute.")
    hosted_limit(request, "trial")
    spec = req.model_dump()
    if not spec.get("claim") or not any(v is not None for v in spec["claim"].values()):
        spec.pop("claim", None)
    manifest = spec.pop("manifest", None)
    if manifest is not None:
        spec["parent_manifest"] = manifest
    trial_id = submit_trial(spec)
    return {"trial_id": trial_id}


# ----------------------------------------------------------------------------- strategy library
LIBRARY_DIR = config.ROOT / "trials" / "library"


def _trial_summary(trial_id: str | None) -> dict | None:
    if not trial_id:
        return None
    row = store.get_trial(trial_id)
    if row is None:
        return {"trial_id": trial_id, "status": "missing"}
    rep = row.get("report") or {}
    v = rep.get("verdict") or {}
    st = rep.get("stats") or {}
    diag = rep.get("diagnosis") or v.get("diagnosis") or {}
    lin = store.get_lineage(row.get("lineage_id") or row["id"]) if row.get("lineage_id") else None
    return {
        "trial_id": row["id"], "status": row["status"], "asset": row["asset"], "timeframe": row["timeframe"],
        "verdict": v.get("code"), "label": v.get("label"),
        "diagnosis": diag.get("code"), "diagnosis_title": diag.get("title"), "headline": diag.get("headline"),
        "gates": [{"id": g["id"], "name": g["name"], "value": g["value"], "threshold": g["threshold"],
                   "pass": g["pass"]} for g in (v.get("gates") or [])],
        "is_sharpe": st.get("candidate_is_sharpe"), "holdout_sharpe": st.get("holdout_sharpe"),
        "dsr": st.get("dsr"), "n_trials": st.get("n_trials"), "random_pct": st.get("random_percentile"),
        "is_trades": st.get("is_trades"),
        "n_lookalikes": (rep.get("placebo") or {}).get("n_distinct"),
        "verdict_v2": rep.get("verdict_v2"),
        "ledger": rep.get("ledger"),
        "lineage": {"tries": lin.get("tries"), "holdout_looks": lin.get("holdout_looks")} if lin else None,
    }


def _forward_summary(trial_id: str | None) -> dict | None:
    if not trial_id:
        return None
    from backend.live import forward
    run = forward.run_for_trial(trial_id)
    if run is None:
        return None
    snap = run.get("snapshot") or {}
    return {"run_id": run["id"], "start_ts": run["start_ts"], "last_update": run.get("last_update"),
            **{k: snap.get(k) for k in ("status", "status_note", "days", "forward_return", "bh_return",
                                        "position", "since", "percentile_vs_backtest", "n_trades", "asof")}}


@app.get("/api/library")
async def library():
    reg_path = LIBRARY_DIR / "registry.json"
    if not reg_path.exists():
        return JSONResponse({"registry": None, "entries": []})
    reg = json.loads(reg_path.read_text(encoding="utf-8"))
    res_path = LIBRARY_DIR / "results.json"
    results = json.loads(res_path.read_text(encoding="utf-8")) if res_path.exists() else {}
    runs = results.get("runs") or {}
    treatments = results.get("treatments") or {}
    entries = []
    for c in reg.get("candidates", []):
        markets = []
        for asset in c.get("markets", []):
            key = f"{c['id']}:{asset}"
            r = runs.get(key) or {}
            tr = treatments.get(key) or {}
            child = _trial_summary(tr.get("child_trial_id")) if tr.get("child_trial_id") else None
            markets.append({
                "asset": asset, "key": key,
                "trial": _trial_summary(r.get("trial_id")),
                "forward": _forward_summary(r.get("trial_id")),
                "treatment": ({**{k: tr.get(k) for k in ("job_id", "outcome", "summary", "change", "rx", "error",
                                                         "started_at", "finished_at")},
                               "child": child, "child_forward": _forward_summary(tr.get("child_trial_id"))}
                              if tr else None),
            })
        entries.append({**{k: c[k] for k in ("id", "name", "timeframe", "rules", "reference", "strategy", "manifest")},
                        "markets": markets})
    meta = {k: reg.get(k) for k in ("title", "registered_at", "protocol", "defaults", "listing_rule",
                                    "near_miss_rule", "disclaimer")}
    return JSONResponse({"registry": meta, "entries": entries,
                         "run": {k: results.get(k) for k in ("started_at", "finished_at", "stage", "near_misses",
                                                             "near_miss_amendment", "treatments_started_at",
                                                             "treatments_finished_at")}})


@app.get("/api/trials/{trial_id}")
async def get_trial(trial_id: str):
    row = store.get_trial(trial_id)
    if row is None:
        raise HTTPException(404, "trial not found")
    lineage_id = row.get("lineage_id") or row["id"]
    lin = store.get_lineage(lineage_id)
    return JSONResponse({
        "trial_id": row["id"], "status": row["status"], "created_at": row["created_at"],
        "asset": row["asset"], "timeframe": row["timeframe"], "format": row["format"],
        "public": bool(row["public"]), "verdict": row["verdict"],
        "parent_id": row.get("parent_id"),
        "lineage": {"id": lineage_id, "tries": (lin or {}).get("tries", 0),
                    "holdout_looks": (lin or {}).get("holdout_looks", 0),
                    "trials": store.lineage_trials(lineage_id)} if lin else None,
        "report": row["report"],
        "derived": _derived(row),
    })


def _sse(key: str, request: Request, terminal: tuple[str, ...], finished: bool) -> StreamingResponse:
    """Replay stored events after Last-Event-ID, then stream live ones until a terminal event."""
    try:
        last = int(request.headers.get("last-event-id") or request.query_params.get("after") or 0)
    except ValueError:
        last = 0

    async def gen():
        q = bus.subscribe(key)
        seen = last
        try:
            for ev in await asyncio.to_thread(store.get_events, key, seen):
                seen = ev["seq"]
                yield f"id: {seen}\ndata: {json.dumps(ev, default=str)}\n\n"
                if ev["type"] in terminal:
                    return
            if finished:
                return  # everything was replayed; close cleanly
            while True:
                if await request.is_disconnected():
                    return
                try:
                    ev = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                if ev["seq"] <= seen:
                    continue
                seen = ev["seq"]
                yield f"id: {seen}\ndata: {json.dumps(ev, default=str)}\n\n"
                if ev["type"] in terminal:
                    return
        finally:
            bus.unsubscribe(key, q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "Connection": "keep-alive", "X-Accel-Buffering": "no"})


@app.get("/api/trials/{trial_id}/events")
async def trial_events(trial_id: str, request: Request):
    row = store.get_trial(trial_id)
    if row is None:
        raise HTTPException(404, "trial not found")
    return _sse(trial_id, request, ("verdict", "error"), row["status"] in ("done", "failed"))


# ----------------------------------------------------------------------------- Strategy Doctor
@app.post("/api/trials/{trial_id}/doctor")
async def start_doctor(trial_id: str, request: Request):
    row = store.get_trial(trial_id)
    if row is None:
        raise HTTPException(404, "trial not found")
    rep = row.get("report") or {}
    if row["status"] != "done" or not (rep.get("translation") or {}).get("strategy") or not rep.get("stats"):
        raise HTTPException(422, "the Strategy Doctor needs a finished trial that reached a statistical verdict")
    if store.daily_output_tokens() >= config.DAILY_OUTPUT_TOKEN_CAP:
        raise HTTPException(429, "daily token cap reached")
    for j in store.list_jobs(trial_id, "doctor"):
        if j["status"] == "running":
            return {"job_id": j["id"], "already_running": True}
    hosted_limit(request, "doctor")
    from backend.orchestrator import submit_doctor
    return {"job_id": submit_doctor(row)}


@app.get("/api/trials/{trial_id}/jobs")
async def trial_jobs(trial_id: str):
    if store.get_trial(trial_id) is None:
        raise HTTPException(404, "trial not found")
    return JSONResponse({"jobs": store.list_jobs(trial_id)})


@app.get("/api/jobs/{job_id}")
async def get_job(job_id: str):
    job = store.get_job(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    res = job.get("result") or {}
    res = {k: v for k, v in res.items() if k != "run_log"}
    return JSONResponse({"job_id": job["id"], "kind": job["kind"], "trial_id": job["trial_id"],
                         "status": job["status"], "created_at": job["created_at"], "result": res})


@app.get("/api/jobs/{job_id}/events")
async def job_events(job_id: str, request: Request):
    job = store.get_job(job_id)
    if job is None:
        raise HTTPException(404, "job not found")
    return _sse(job_id, request, ("doctor_done", "error"), job["status"] in ("done", "failed"))


# ----------------------------------------------------------------------------- paper forward trials
def _forward_public(run: dict | None) -> dict | None:
    if run is None:
        return None
    out = {k: v for k, v in run.items() if k != "strategy_json"}
    return out


@app.post("/api/trials/{trial_id}/enroll")
async def enroll_forward(trial_id: str, request: Request):
    from backend.live import forward
    from backend.pipeline import EVAL_POOL
    row = store.get_trial(trial_id)
    if row is None:
        raise HTTPException(404, "trial not found")
    rep = row.get("report") or {}
    if row["status"] != "done" or not (rep.get("translation") or {}).get("strategy"):
        raise HTTPException(422, "only finished trials with a strategy can be forward-tested")
    hosted_limit(request, "enroll")
    try:
        run = forward.enroll(row)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    try:
        await forward.update_market(run["asset"], run["timeframe"], EVAL_POOL, force=True)
    except Exception as exc:  # noqa: BLE001
        forward.FORWARD_STATS["last_error"] = f"enroll refresh: {exc}"[:300]
    return JSONResponse({"run": _forward_public(forward.get_run(run["id"]))})


@app.get("/api/trials/{trial_id}/forward")
async def trial_forward(trial_id: str):
    from backend.live import forward
    return JSONResponse({"run": _forward_public(forward.run_for_trial(trial_id))})


@app.get("/api/forward")
async def forward_board():
    from backend.live import feed, forward
    runs = []
    for r in forward.list_runs():
        snap = r.get("snapshot") or {}
        runs.append({k: r.get(k) for k in ("id", "trial_id", "asset", "timeframe", "enrolled_at", "start_ts",
                                            "status", "last_update", "verdict", "diagnosis", "title")}
                    | {k: snap.get(k) for k in ("status", "status_note", "days", "forward_return", "bh_return",
                                                "position", "since", "percentile_vs_backtest", "n_trades",
                                                "asof", "bars_forward")}
                    | {"run_status": r.get("status")})
    runs.sort(key=lambda x: (x.get("forward_return") is None, -(x.get("forward_return") or 0)))
    return JSONResponse({"runs": runs, "feed": feed.FEED_STATS, "loop": forward.FORWARD_STATS,
                         "note": "Paper forward tests on live closed bars. No orders are placed. "
                                 "Not a recommendation."})


@app.get("/api/forward/{run_id}")
async def forward_run(run_id: str):
    from backend.live import forward
    run = forward.get_run(run_id)
    if run is None:
        raise HTTPException(404, "forward run not found")
    return JSONResponse({"run": _forward_public(run)})


# ----------------------------------------------------------------------------- "If I invest $X"
_DERIVED_CACHE: dict[tuple[str, int], dict | None] = {}


def _derived(row: dict) -> dict | None:
    """Read-time evidence (honest N, source flags, transplant, six killers, fingerprint): pure
    functions of the stored report and source, cached per stored report."""
    from backend.claim import derive
    rep = row.get("report")
    if not rep or not rep.get("verdict"):
        return None
    key = (row["id"], hash(row.get("report_json") or ""))
    if key not in _DERIVED_CACHE:
        if len(_DERIVED_CACHE) > 256:
            _DERIVED_CACHE.clear()
        _DERIVED_CACHE[key] = derive(rep, row.get("source"))
    return _DERIVED_CACHE[key]


_CLAIM_DECOMP: dict[tuple[str, int], dict] = {}


def _claim_decomp(row: dict) -> dict:
    """The data-dependent half of the claim check, cached per stored report (blocking: call it in a
    worker thread). Shared by POST /claim, the link-preview card and the OG tags."""
    from backend.claim import decomposition
    from data.loader import DataUnavailable, load_klines
    rep = row.get("report") or {}
    key = (row["id"], hash(row.get("report_json") or ""))
    if key in _CLAIM_DECOMP:
        return _CLAIM_DECOMP[key]
    if not (rep.get("translation") or {}).get("strategy"):
        decomp = {"available": False, "reason": "this trial has no translated strategy to re-run"}
    else:
        try:
            df, _ = load_klines(row["asset"], row["timeframe"])
        except DataUnavailable as exc:
            return {"available": False, "reason": "data_unavailable", "detail": str(exc)}  # not cached
        decomp = decomposition(rep, df)
    if len(_CLAIM_DECOMP) > 64:
        _CLAIM_DECOMP.clear()
    _CLAIM_DECOMP[key] = decomp
    return decomp


@app.post("/api/trials/{trial_id}/claim")
async def claim_check_endpoint(trial_id: str, req: ClaimSpec, request: Request):
    """Put a post's claim next to the trial's evidence. Descriptive: never writes to the report."""
    from backend.claim import claim_check
    from backend.pipeline import EVAL_POOL
    row = store.get_trial(trial_id)
    if row is None:
        raise HTTPException(404, "trial not found")
    rep = row.get("report") or {}
    if not rep.get("verdict"):
        raise HTTPException(409, "the trial has not finished yet")
    if (trial_id, hash(row.get("report_json") or "")) not in _CLAIM_DECOMP:
        hosted_limit(request, "claim")       # a hosted copy limits re-runs per visitor

    def work():
        decomp = _claim_decomp(row)
        if decomp.get("reason") == "data_unavailable":
            return decomp
        return claim_check(rep, None, row.get("source"), metric=req.metric, value=req.value, note=req.note,
                           declared_tries=req.declared_tries, decomp=decomp)

    out = await asyncio.get_running_loop().run_in_executor(EVAL_POOL, work)
    return JSONResponse(out)


class DosageRequest(BaseModel):
    capital: float = Field(10_000.0, gt=0, le=1e9)
    horizon_days: int = Field(90, ge=5, le=730)
    max_drawdown_pct: float = Field(20.0, gt=0, le=95)


@app.post("/api/trials/{trial_id}/dosage")
async def dosage_calc(trial_id: str, req: DosageRequest, request: Request):
    from backend.dsl.compile import compile_signals
    from backend.engine.backtest import backtest
    from backend.pipeline import EVAL_POOL
    from backend.stats.dosage import dosage
    from backend.stats.edge import underlying_daily
    from data.loader import load_klines
    row = store.get_trial(trial_id)
    if row is None:
        raise HTTPException(404, "trial not found")
    rep = row.get("report") or {}
    strategy = (rep.get("translation") or {}).get("strategy")
    if not strategy:
        raise HTTPException(422, "this trial has no strategy to size")
    hosted_limit(request, "dosage")
    inp = rep.get("input") or {}

    def work():
        df, _ = load_klines(row["asset"], row["timeframe"])
        slip = float((strategy.get("execution") or {}).get("slippage_bps", inp.get("slippage_bps", 5.0)))
        sig = compile_signals(df, strategy, slippage_bps=slip)
        res = backtest(df, sig, float(inp.get("fee_bps", 10.0)), slip,
                       direction=strategy.get("direction", "long_only"),
                       fraction=float((strategy.get("sizing") or {}).get("fraction", 1.0)))
        und = underlying_daily(df)
        out = dosage(res.daily_returns.to_numpy(), und.to_numpy(), req.capital, req.horizon_days,
                     req.max_drawdown_pct, seed=int(rep.get("seed", 42)))
        st = rep.get("stats") or {}
        out["context"] = {"is_sharpe": st.get("candidate_is_sharpe"), "holdout_sharpe": st.get("holdout_sharpe"),
                          "verdict": (rep.get("verdict") or {}).get("label"),
                          "diagnosis": (rep.get("diagnosis") or {}).get("title")}
        return out

    out = await asyncio.get_running_loop().run_in_executor(EVAL_POOL, work)
    if out.get("error"):
        raise HTTPException(422, out["error"])
    return JSONResponse(out)


@app.get("/api/trials")
async def list_trials(limit: int = 50):
    return JSONResponse({"trials": store.list_trials(limit=limit, public_only=config.HOSTED)})


def _examples_list() -> list[dict]:
    manifest_path = config.CORPUS_DIR / "examples" / "manifest.json"
    if not manifest_path.exists():
        return []
    try:
        items = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    base = manifest_path.parent
    out = []
    for it in items if isinstance(items, list) else []:
        try:
            src = (base / it["file"]).read_text(encoding="utf-8")
        except (OSError, KeyError):
            continue
        out.append({**{k: v for k, v in it.items() if k != "file"}, "source": src})
    if not translation_available():
        out = _examples_without_translation(out)
    return out


@app.get("/api/examples")
async def examples():
    return JSONResponse({"examples": _examples_list()})


# Pre-registered library strategies offered as live strategy-language examples when the server
# cannot translate (candidate id, market).
HOSTED_DSL_EXAMPLES = [("tsmom28", "BTCUSDT"), ("ema20_100", "BTCUSDT")]


def _examples_without_translation(examples: list[dict]) -> list[dict]:
    """Strategy-language examples that run live, plus Python/Pine/English examples that open their
    recorded run. An example with no recorded run is left out."""
    out: list[dict] = []
    reg_path = LIBRARY_DIR / "registry.json"
    reg = json.loads(reg_path.read_text(encoding="utf-8")) if reg_path.exists() else {}
    by_id = {c["id"]: c for c in reg.get("candidates", [])}
    for cid, asset in HOSTED_DSL_EXAMPLES:
        c = by_id.get(cid)
        if not c:
            continue
        strat = {**c["strategy"], "asset": asset}
        out.append({
            "id": f"lib-{cid}-{asset.lower()}", "title": f"{c['name']} · {asset[:3]}", "format": "dsl",
            "asset": asset, "timeframe": c["timeframe"],
            "description": f"Pre-registered classic in the strategy language: {c['rules']}",
            "hint": "Strategy language · runs live against its AI look-alikes and random timing.",
            "source": json.dumps(strat, indent=2), "manifest": c["manifest"],
        })
    for ex in examples:
        rid = store.find_recorded_trial(ex["source"], ex.get("asset", ""), ex.get("timeframe", ""))
        if rid:
            out.append({**ex, "recorded_trial_id": rid})
    return out


@app.get("/api/showcase")
async def showcase():
    """The home page's real trials: one stored run per verdict (protocol v2+, replayable) with its
    figures, the claims filed from posts, and the public ledger's totals."""
    from backend.pipeline import EVAL_POOL
    from backend.showcase import home
    body = await asyncio.get_running_loop().run_in_executor(EVAL_POOL, home)
    return JSONResponse(body)


@app.get("/api/scoreboard")
async def scoreboard():
    return JSONResponse(store.scoreboard())


def _feed_stats() -> dict:
    from backend.live import feed, forward
    return {"feed": feed.FEED_STATS, "forward": forward.FORWARD_STATS,
            "loop_enabled": config.FORWARD_LOOP_ENABLED}


@app.get("/api/health")
async def health():
    data = {}
    for a in config.ASSETS:
        for tf in config.TIMEFRAMES:
            p = config.KLINES_DIR / f"{a}_{tf}.parquet"
            data[f"{a}_{tf}"] = p.exists()
    ok_docker, reason = docker_available()
    return JSONResponse({
        "status": "ok", "claude_backend": claude_backend(),
        "translation": translation_available(), "hosted": config.HOSTED,
        "claude_model": (
            "off on this server" if not translation_available()
            else config.CLAUDE_MODEL if claude_backend() == "nexus" and config.CLAUDE_MODEL
            else (f"claude-cli:{config.CLAUDE_CLI_MODEL}" if claude_backend() == "cli"
                  else config.ANTHROPIC_MODEL)),
        "sandbox_mode": sandbox_mode(), "docker_reason": reason,
        "sandbox_available": sandbox_mode() != "none",
        "sandbox_reason": sandbox_unavailable_reason(),
        "router": ROUTER_STATS, "daily_output_tokens": store.daily_output_tokens(),
        "protocol_version": config.PROTOCOL_VERSION,
        "live_feed": _feed_stats(),
        "daily_cap": config.DAILY_OUTPUT_TOKEN_CAP, "trial_cap": config.TRIAL_OUTPUT_TOKEN_CAP,
        "data_available": data, "disclaimer": config.DISCLAIMER,
    })


@app.get("/api/trials/{trial_id}/preview.svg")
async def preview_svg(trial_id: str):
    row = store.get_trial(trial_id)
    if row is None or not row.get("report"):
        raise HTTPException(404, "report not ready")
    fp = (_derived(row) or {}).get("fingerprint") or {}
    return Response(content=render_preview_svg(row["report"], fp.get("short")), media_type="image/svg+xml")


_CARD_CACHE: dict[tuple[str, int, str], bytes] = {}


def _share_parts(row: dict) -> tuple[dict | None, str | None]:
    """(claim display strings, fingerprint short) for the card and the OG tags. Blocking."""
    from backend.share_card import claim_display
    rep = row.get("report") or {}
    claim = None
    if ((rep.get("input") or {}).get("claim") or {}).get("metric"):
        try:
            claim = claim_display(rep, _claim_decomp(row))
        except Exception:  # noqa: BLE001 - a share image must never fail on the re-run
            claim = claim_display(rep, None)
    fp = ((_derived(row) or {}).get("fingerprint") or {}).get("short")
    return claim, fp


@app.get("/api/trials/{trial_id}/card.png")
async def card_png(trial_id: str, request: Request):
    """1200×630 link-preview card (og:image). PNG because most platforms ignore SVG previews."""
    from backend.pipeline import EVAL_POOL
    from backend.share_card import render_card
    row = store.get_trial(trial_id)
    if row is None or not (row.get("report") or {}).get("verdict"):
        raise HTTPException(404, "report not ready")
    url = f"{str(request.base_url).rstrip('/')}/trial/{trial_id}"
    key = (trial_id, hash(row.get("report_json") or ""), url)

    def work() -> bytes:
        if key not in _CARD_CACHE:
            claim, fp = _share_parts(row)
            if len(_CARD_CACHE) > 128:
                _CARD_CACHE.clear()
            _CARD_CACHE[key] = render_card(row["report"], claim=claim, fingerprint=fp, url=url)
        return _CARD_CACHE[key]

    png = await asyncio.get_running_loop().run_in_executor(EVAL_POOL, work)
    return Response(content=png, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})


def _esc(s: Any) -> str:
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def render_preview_svg(report: dict, fingerprint: str | None = None) -> str:
    v = report.get("verdict") or {}
    label = v.get("label", "TRIAL")
    diag = report.get("diagnosis") or v.get("diagnosis") or {}
    expl = ((f"{diag.get('title')}. {diag.get('headline', '')}" if diag.get("title")
             else report.get("explanation")) or "")[:260]
    p = report.get("placebo") or {}
    bins = p.get("sharpe_bins") or {"bins": [], "counts": []}
    counts = bins.get("counts") or []
    edges = bins.get("bins") or []
    cand = (report.get("stats") or {}).get("candidate_is_sharpe")
    bars = []
    if counts:
        maxc = max(counts) or 1
        n = len(counts)
        w = 520 / max(n, 1)
        x0 = 600
        for i, c in enumerate(counts):
            h = 240 * c / maxc
            bars.append(f'<rect x="{x0 + i * w:.1f}" y="{430 - h:.1f}" width="{w * 0.82:.1f}" '
                        f'height="{h:.1f}" fill="#5b8def"/>')
        if cand is not None and edges and edges[-1] > edges[0]:
            cx = x0 + (cand - edges[0]) / (edges[-1] - edges[0]) * 520
            cx = max(x0, min(x0 + 520, cx))
            bars.append(f'<line x1="{cx:.1f}" y1="170" x2="{cx:.1f}" y2="440" '
                        f'stroke="#e5484d" stroke-width="4"/>')
    color = {"APPROVED": "#1f9d55", "NO_BETTER_THAN_PLACEBO": "#b7791f",
             "FAILED_SAFETY": "#c53030",
             "UNTRIALABLE": "#718096"}.get(v.get("code", ""), "#4a5568")
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<rect width="1200" height="630" fill="#0f1420"/>
<text x="48" y="72" fill="#e6edf7" font-family="Helvetica,Arial" font-size="34" font-weight="700">PLACEBO</text>
<text x="48" y="104" fill="#8fa3bf" font-family="Helvetica,Arial" font-size="18">A control group for every AI trading strategy</text>
<rect x="48" y="150" width="500" height="120" rx="14" fill="{color}"/>
<text x="72" y="224" fill="#ffffff" font-family="Helvetica,Arial" font-size="40" font-weight="800">{_esc(label)}</text>
<foreignObject x="48" y="300" width="520" height="260">
  <div xmlns="http://www.w3.org/1999/xhtml" style="color:#c7d3e6;font:18px Helvetica,Arial;line-height:1.4">{_esc(expl)}</div>
</foreignObject>
{''.join(bars)}
<text x="600" y="490" fill="#8fa3bf" font-family="Helvetica,Arial" font-size="16">Placebo sibling Sharpe distribution (red line = your strategy)</text>
<text x="48" y="596" fill="#6b7c93" font-family="Helvetica,Arial" font-size="14">{_esc(config.DISCLAIMER)}</text>
{f'<text x="1152" y="620" text-anchor="end" fill="#6b7c93" font-family="Menlo,monospace" font-size="13">evidence {_esc(fingerprint)}</text>' if fingerprint else ''}
</svg>'''
    return svg


def _boot_flags() -> str:
    """First-paint facts the frontend would otherwise learn only after /api/health or /api/examples
    return: a hosted copy can show its note and its honest launch hint from the first paint, and the
    launcher only reserves a "from the feed" row when there will be feed examples to fill it."""
    # only examples the launcher shows live fill the feed row: a recorded run opens from the note instead
    examples = _examples_list()
    feed = 1 if any((e.get("claim") or {}).get("metric") and not e.get("recorded_trial_id") for e in examples) else 0
    # the hosted note's recorded-run chips, with their titles and claim hooks, so the row is complete at
    # first paint instead of pushing the page down when /api/examples answers (ids and copy only)
    recorded = [
        {k: e.get(k) for k in ("id", "title", "format", "asset", "timeframe", "description", "recorded_trial_id", "claim")}
        for e in examples
        if e.get("recorded_trial_id")
    ]
    # the home headline's counts, right at first paint (a grouped count, not the scoreboard's parse)
    try:
        t = store.ledger_totals()
        ledger = (f"window.PLACEBO_LEDGER={{\"trials\":{int(t['trials'])},\"no_better\":"
                  f"{int(t['no_better_than_placebo'])},\"approved\":{int(t['approved'])},"
                  f"\"failed_safety\":{int(t['failed_safety'])}}};")
    except Exception:  # noqa: BLE001 - no ledger: the page falls back to its fixed headline
        ledger = ""
    return (
        f"<script>{ledger}window.PLACEBO_HOSTED={1 if config.HOSTED else 0};"
        f"window.PLACEBO_TRANSLATION_OFF={0 if translation_available() else 1};"
        f"window.PLACEBO_FEED={feed};"
        f"window.PLACEBO_RECORDED={json.dumps(recorded, separators=(',', ':')).replace('<', chr(92) + 'u003c')}</script>"
    )


def _spa_html(title: str, description: str, image_url: str, url: str) -> str:
    index = _DIST / "index.html"
    if index.exists():
        html = index.read_text(encoding="utf-8")
        png = image_url.endswith(".png")
        meta = (
            f'<meta property="og:title" content="{_esc(title)}"/>'
            f'<meta property="og:description" content="{_esc(description)}"/>'
            f'<meta property="og:image" content="{_esc(image_url)}"/>'
            + ('<meta property="og:image:type" content="image/png"/>'
               '<meta property="og:image:width" content="1200"/>'
               '<meta property="og:image:height" content="630"/>' if png else "")
            + '<meta property="og:type" content="article"/>'
            f'<meta property="og:url" content="{_esc(url)}"/>'
            f'<meta name="twitter:card" content="summary_large_image"/>'
            f'<meta name="twitter:title" content="{_esc(title)}"/>'
            f'<meta name="twitter:description" content="{_esc(description)}"/>'
            f'<meta name="twitter:image" content="{_esc(image_url)}"/>'
        )
        if "<title>" in html:
            import re
            html = re.sub(r"<title>.*?</title>", f"<title>{_esc(title)}</title>", html, count=1)
        return html.replace("</head>", meta + _boot_flags() + "</head>", 1)
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/>
<title>{_esc(title)}</title>
<meta property="og:title" content="{_esc(title)}"/>
<meta property="og:description" content="{_esc(description)}"/>
<meta property="og:image" content="{_esc(image_url)}"/>
<meta property="og:url" content="{_esc(url)}"/>
</head><body><div id="root"></div></body></html>"""


# ----------------------------------------------------------------------------- frontend
_DIST = config.FRONTEND_DIST
if (_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(_DIST / "assets")), name="assets")


@app.get("/{path:path}")
async def spa(path: str, request: Request):
    index = _DIST / "index.html"
    if path.startswith("api/"):
        raise HTTPException(404, "not found")
    if path.startswith("trial/") and index.exists():
        tid = path.split("/")[1]
        row = store.get_trial(tid)
        if row and row.get("report"):
            rep = row["report"]
            v = rep.get("verdict") or {}
            diag = rep.get("diagnosis") or v.get("diagnosis") or {}
            base = str(request.base_url).rstrip("/")
            title = f"PLACEBO — {v.get('label', 'Trial')}"
            if diag.get("title"):
                title += f" · {diag['title']}"
            description = (diag.get("headline") or rep.get("explanation") or config.DISCLAIMER)[:200]
            if ((rep.get("input") or {}).get("claim") or {}).get("metric"):
                from backend.pipeline import EVAL_POOL
                try:
                    claim, _fp = await asyncio.wait_for(
                        asyncio.get_running_loop().run_in_executor(EVAL_POOL, _share_parts, row), timeout=4.0)
                except Exception:  # noqa: BLE001 - slow or failed re-run: keep the plain verdict text
                    claim = None
                if claim and claim.get("net"):
                    short = (v.get("short") or v.get("label") or "").strip()
                    title = f"Claimed {claim['claimed']} → {claim['net']} after costs · {short}"
                    bits = [f"Same rules on {claim['market']}" + (f", {claim['window']}" if claim.get("window") else "")
                            + (f": {claim['post']} as a post would show it, {claim['net']} with real fills and costs"
                               if claim.get("post") else f": {claim['net']} with real fills and costs")]
                    if claim.get("bh"):
                        bits.append(f"buy & hold {claim['bh']}")
                    description = ("; ".join(bits) + ". " + (diag.get("title") or "") + ". PLACEBO tests rules, "
                                   "not people.")[:300]
            return HTMLResponse(_spa_html(title, description, f"{base}/api/trials/{tid}/card.png",
                                          f"{base}/trial/{tid}"))
    if index.exists():
        return HTMLResponse(index.read_text(encoding="utf-8").replace("</head>", _boot_flags() + "</head>", 1))
    return HTMLResponse(
        "<html><body style='font-family:sans-serif;padding:2rem'><h1>PLACEBO API</h1>"
        "<p>Frontend is not built yet. API is available at /api/health.</p></body></html>")
