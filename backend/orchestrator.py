"""Trial orchestration: event bus + background task per trial (and per Doctor job)."""
from __future__ import annotations

import asyncio
import uuid

from backend import store
from backend.pipeline import execute_trial


class EventBus:
    def __init__(self) -> None:
        self._subs: dict[str, list[asyncio.Queue]] = {}

    def subscribe(self, key: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue()
        self._subs.setdefault(key, []).append(q)
        return q

    def unsubscribe(self, key: str, q: asyncio.Queue) -> None:
        subs = self._subs.get(key)
        if subs and q in subs:
            subs.remove(q)
        if subs is not None and not subs:
            self._subs.pop(key, None)

    async def publish(self, key: str, type_: str, payload: dict) -> dict:
        seq = await asyncio.to_thread(store.add_event, key, type_, payload)
        ev = {"seq": seq, "type": type_, "payload": payload}
        for q in list(self._subs.get(key, [])):
            q.put_nowait(ev)
        return ev


bus = EventBus()
_tasks: dict[str, asyncio.Task] = {}


def new_trial_id() -> str:
    return uuid.uuid4().hex[:12]


def lineage_for(trial_id: str, parent_trial_id: str | None) -> tuple[dict, dict | None]:
    """Resolve the lineage (honest iteration ledger) and the parent's manifest for a new trial."""
    parent_manifest = None
    if parent_trial_id:
        parent = store.get_trial(parent_trial_id)
        if parent is not None:
            lineage_id = parent.get("lineage_id") or parent["id"]
            store.ensure_lineage(lineage_id, parent["id"])
            rep = parent.get("report") or {}
            parent_manifest = (rep.get("translation") or {}).get("manifest")
        else:
            lineage_id = trial_id
            store.ensure_lineage(lineage_id, trial_id)
    else:
        lineage_id = trial_id
        store.ensure_lineage(lineage_id, trial_id)
    lin = store.get_lineage(lineage_id) or {}
    return ({"id": lineage_id, "parent_trial_id": parent_trial_id,
             "tries_before": int(lin.get("tries") or 0),
             "holdout_looks_before": int(lin.get("holdout_looks") or 0)}, parent_manifest)


async def run_trial(trial_id: str, spec: dict) -> None:
    await asyncio.to_thread(store.set_status, trial_id, "running")

    async def emit(type_: str, payload: dict) -> None:
        await bus.publish(trial_id, type_, payload)

    try:
        report = await execute_trial({**spec, "trial_id": trial_id}, emit)
        await asyncio.to_thread(store.finish_trial, trial_id, report)
        if report.get("stats"):
            # this candidate is now one more variant tried in the lineage, and it saw the holdout
            lin = (spec.get("lineage") or {}).get("id") or trial_id
            await asyncio.to_thread(store.bump_lineage, lin, 1, 1)
    except Exception as exc:  # noqa: BLE001
        await bus.publish(trial_id, "error", {"message": f"{type(exc).__name__}: {exc}"[:500]})
        await asyncio.to_thread(store.set_status, trial_id, "failed")


async def run_doctor_job(job_id: str, trial: dict) -> None:
    from backend.doctor import run_doctor
    from backend.pipeline import EVAL_POOL

    async def emit(type_: str, payload: dict) -> None:
        await bus.publish(job_id, type_, payload)

    lin_id = trial.get("lineage_id") or trial["id"]
    await asyncio.to_thread(store.ensure_lineage, lin_id, trial["id"])
    lin = await asyncio.to_thread(store.get_lineage, lin_id) or {}
    try:
        result = await run_doctor(trial["report"], emit, pool=EVAL_POOL,
                                  lineage={"id": lin_id, "tries_before": int(lin.get("tries") or 0)})
        result["job_id"] = job_id
        await asyncio.to_thread(store.finish_job, job_id, result)
        await asyncio.to_thread(store.bump_lineage, lin_id, result["ledger"]["tries_added"],
                                result["ledger"]["holdout_looks_added"])
        await asyncio.to_thread(store.add_daily_tokens, int(result["counts"]["output_tokens"]))
    except Exception as exc:  # noqa: BLE001
        await bus.publish(job_id, "error", {"message": f"{type(exc).__name__}: {exc}"[:500]})
        await asyncio.to_thread(store.finish_job, job_id, {"error": str(exc)[:500]}, "failed")


def submit_doctor(trial: dict) -> str:
    job_id = "dr" + uuid.uuid4().hex[:10]
    store.create_job(job_id, "doctor", trial["id"])
    task = asyncio.create_task(run_doctor_job(job_id, trial))
    _tasks[job_id] = task

    def _cleanup(_t: asyncio.Task, jid: str = job_id) -> None:
        _tasks.pop(jid, None)

    task.add_done_callback(_cleanup)
    return job_id


def submit_trial(spec: dict) -> str:
    trial_id = new_trial_id()
    lineage, parent_manifest = lineage_for(trial_id, spec.get("parent_trial_id"))
    spec = {**spec, "lineage": lineage}
    if parent_manifest and not spec.get("parent_manifest"):
        spec["parent_manifest"] = parent_manifest
    store.create_trial(trial_id, spec)
    task = asyncio.create_task(run_trial(trial_id, spec))
    _tasks[trial_id] = task

    def _cleanup(_t: asyncio.Task, tid: str = trial_id) -> None:
        _tasks.pop(tid, None)

    task.add_done_callback(_cleanup)
    return trial_id
