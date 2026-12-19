"""FastAPI app: trial API, SSE stream, report, scoreboard, health, preview image, frontend."""
from __future__ import annotations

import asyncio
import json
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend import config, store
from backend.models.client import ROUTER_STATS, claude_backend, translation_available
from backend.orchestrator import bus, submit_trial
from backend.sandbox.runner import docker_available, sandbox_mode

MAX_SOURCE_CHARS = 50_000

# ----------------------------------------------------------------------------- hosted-copy guards
# A public hosted copy (PLACEBO_HOSTED=1) limits each visitor, so one person cannot spend the day's
# model budget; the daily token cap stays the hard backstop. Limits are per IP, per rolling hour.
HOSTED_LIMITS = {"trial": 6, "doctor": 3, "enroll": 20, "dosage": 20}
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
                "dosage": "sizing requests"}[kind]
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


@app.get("/api/examples")
async def examples():
    manifest_path = config.CORPUS_DIR / "examples" / "manifest.json"
    if not manifest_path.exists():
        return JSONResponse({"examples": []})
    try:
        items = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return JSONResponse({"examples": []})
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
    return JSONResponse({"examples": out})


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
    return Response(content=render_preview_svg(row["report"]), media_type="image/svg+xml")


def _esc(s: Any) -> str:
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def render_preview_svg(report: dict) -> str:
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
</svg>'''
    return svg


def _spa_html(title: str, description: str, image_url: str, url: str) -> str:
    index = _DIST / "index.html"
    if index.exists():
        html = index.read_text(encoding="utf-8")
        meta = (
            f'<meta property="og:title" content="{_esc(title)}"/>'
            f'<meta property="og:description" content="{_esc(description)}"/>'
            f'<meta property="og:image" content="{_esc(image_url)}"/>'
            f'<meta property="og:url" content="{_esc(url)}"/>'
            f'<meta name="twitter:card" content="summary_large_image"/>'
            f'<meta name="twitter:title" content="{_esc(title)}"/>'
            f'<meta name="twitter:description" content="{_esc(description)}"/>'
            f'<meta name="twitter:image" content="{_esc(image_url)}"/>'
        )
        if "<title>" in html:
            import re
            html = re.sub(r"<title>.*?</title>", f"<title>{_esc(title)}</title>", html, count=1)
        return html.replace("</head>", meta + "</head>", 1)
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
            return HTMLResponse(_spa_html(
                title,
                (diag.get("headline") or rep.get("explanation") or config.DISCLAIMER)[:200],
                f"{base}/api/trials/{tid}/preview.svg", f"{base}/trial/{tid}"))
    if index.exists():
        return HTMLResponse(index.read_text(encoding="utf-8"))
    return HTMLResponse(
        "<html><body style='font-family:sans-serif;padding:2rem'><h1>PLACEBO API</h1>"
        "<p>Frontend is not built yet. API is available at /api/health.</p></body></html>")
