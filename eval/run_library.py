"""Run the pre-registered strategy library (trials/library/registry.json) through the live API.

Every candidate x market is trialled once (protocol v2, public), enrolled in a paper forward trial,
and recorded in trials/library/results.json. Near-misses (exactly one failed gate under the protocol the
trials are judged by now; up to 5, fewest failed gates then highest DSR) get the Strategy Doctor; a winner rated improved/promising is promoted
to a full trial in the same lineage (its deflated Sharpe counts every earlier try).

No silent retries: a trial that errors is recorded as an error. Re-run with --retry-errors to try
those again (the log says so). Usage:
    python eval/run_library.py [--base http://127.0.0.1:8000] [--retry-errors] [--skip-doctor | --doctor-only]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.dsl.compile import validate_strategy  # noqa: E402
from backend.dsl.manifest import child_manifest  # noqa: E402

LIB = ROOT / "trials" / "library"
REGISTRY = LIB / "registry.json"
RESULTS = LIB / "results.json"
MAX_NEAR_MISSES = 5


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


class Api:
    def __init__(self, base: str):
        self.base = base.rstrip("/")

    def _req(self, method: str, path: str, body: dict | None = None, timeout: float = 600):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"{method} {path} -> HTTP {exc.code}: {exc.read().decode()[:300]}") from exc

    def get(self, path: str):
        return self._req("GET", path)

    def post(self, path: str, body: dict | None = None):
        return self._req("POST", path, body or {})


def load_results() -> dict:
    if RESULTS.exists():
        return json.loads(RESULTS.read_text(encoding="utf-8"))
    return {"started_at": now(), "stage": "trials", "runs": {}, "treatments": {}}


def save(results: dict) -> None:
    RESULTS.write_text(json.dumps(results, indent=2), encoding="utf-8")


def wait_trial(api: Api, trial_id: str, timeout_s: float = 900) -> dict:
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        d = api.get(f"/api/trials/{trial_id}")
        if d["status"] in ("done", "failed"):
            return d
        time.sleep(3)
    raise TimeoutError(f"trial {trial_id} did not finish in {timeout_s:.0f}s")


def wait_job(api: Api, job_id: str, timeout_s: float = 600) -> dict:
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        j = api.get(f"/api/jobs/{job_id}")
        if j["status"] in ("done", "failed"):
            return j
        time.sleep(3)
    raise TimeoutError(f"job {job_id} did not finish in {timeout_s:.0f}s")


def summarize(d: dict) -> dict:
    rep = d.get("report") or {}
    v = rep.get("verdict") or {}
    diag = rep.get("diagnosis") or v.get("diagnosis") or {}
    st = rep.get("stats") or {}
    gates = v.get("gates") or []
    return {"status": d["status"], "verdict": v.get("code"), "diagnosis": diag.get("code"),
            "diagnosis_title": diag.get("title"), "failed_gates": [g["id"] for g in gates if not g["pass"]],
            "dsr": st.get("dsr"), "random_pct": st.get("random_percentile"), "is_trades": st.get("is_trades"),
            "n_lookalikes": (rep.get("placebo") or {}).get("n_distinct"), "n_trials": st.get("n_trials"),
            "duration_ms": rep.get("duration_ms")}


def check_budget(api: Api, need: int = 120_000) -> None:
    h = api.get("/api/health")
    left = h["daily_cap"] - h["daily_output_tokens"]
    if left < need:
        raise SystemExit(f"stopping: only {left} output tokens left today (need ~{need}); re-run tomorrow")


def run_trials(api: Api, reg: dict, results: dict, retry_errors: bool) -> None:
    d = reg["defaults"]
    for c in reg["candidates"]:
        for asset in c["markets"]:
            key = f"{c['id']}:{asset}"
            prev = results["runs"].get(key)
            if prev and not (retry_errors and prev.get("error")):
                continue
            if prev and prev.get("error"):
                print(f"{key}: retrying after recorded error ({prev['error'][:80]})", flush=True)
            check_budget(api)
            strat = json.loads(json.dumps(c["strategy"]))
            strat["asset"] = asset
            assert not validate_strategy(strat), key
            t0 = time.time()
            try:
                tid = api.post("/api/trials", {"source": json.dumps(strat), "format": "dsl", "asset": asset,
                                               "timeframe": c["timeframe"], "fee_bps": d["fee_bps"],
                                               "slippage_bps": d["slippage_bps"], "public": True,
                                               "manifest": c["manifest"]})["trial_id"]
                out = wait_trial(api, tid)
                rec = {"trial_id": tid, **summarize(out), "wall_s": round(time.time() - t0, 1),
                       "finished_at": now()}
                if out["status"] == "failed":
                    rec["error"] = "trial failed (see its events)"
            except Exception as exc:  # noqa: BLE001
                rec = {"trial_id": None, "error": f"{type(exc).__name__}: {exc}"[:300], "finished_at": now()}
            results["runs"][key] = rec
            save(results)
            print(f"{key:22s} {rec.get('verdict') or 'ERROR':24s} {rec.get('diagnosis_title') or rec.get('error', '')} "
                  f"failed={rec.get('failed_gates')} dsr={rec.get('dsr')} ({rec.get('wall_s')}s) {rec.get('trial_id')}",
                  flush=True)
            if rec.get("trial_id") and out["status"] == "done":
                try:
                    api.post(f"/api/trials/{rec['trial_id']}/enroll")
                    rec["forward_enrolled"] = True
                except Exception as exc:  # noqa: BLE001
                    rec["forward_error"] = str(exc)[:200]
                save(results)


def failed_gates_now(trial: dict | None) -> list[str] | None:
    """Failed gate ids of a library trial under the protocol it is judged by now (None if not judged)."""
    if not trial or trial.get("status") != "done" or not trial.get("gates"):
        return None
    return [g["id"] for g in trial["gates"] if not g.get("pass")]


def near_misses(library: dict) -> list[str]:
    """Near-misses under the CURRENT protocol: NO_BETTER and exactly one failed gate, read from the
    live /api/library (stored v2 failed_gates in results.json are not used). Up to MAX_NEAR_MISSES,
    fewest failed gates first, then highest DSR."""
    cands = []
    for e in library.get("entries") or []:
        for m in e.get("markets") or []:
            t = m.get("trial") or {}
            fails = failed_gates_now(t)
            if t.get("verdict") == "NO_BETTER_THAN_PLACEBO" and fails is not None and len(fails) == 1:
                cands.append((len(fails), -(t.get("dsr") or 0.0), m["key"]))
    cands.sort()
    return [k for _, _, k in cands[:MAX_NEAR_MISSES]]


def amendment_for(library: dict, picks: list[str]) -> dict | None:
    """The registered near-miss rule counts five gates. If a pick is a near-miss only because the
    sixth gate (E6, protocol v2.1) fails, record that the rule was extended after results were known."""
    e6_only = []
    for e in library.get("entries") or []:
        for m in e.get("markets") or []:
            if m["key"] in picks and failed_gates_now(m.get("trial")) == ["E6"]:
                e6_only.append(m["key"])
    if not e6_only:
        return None
    return {"at": now(), "keys": e6_only,
            "text": ("Protocol v2.1 added gate E6 (at least 30 distinct look-alikes) after the library results "
                     "were known. The registered near-miss rule counts five gates; it is applied over all six, so "
                     f"{', '.join(e6_only)} became near-misses only because E6 now fails, and were sent to the "
                     "Strategy Doctor. This extension was decided after the results were known.")}


def run_treatments(api: Api, reg: dict, results: dict) -> None:
    library = api.get("/api/library")
    picks = near_misses(library)
    results["near_misses"] = picks
    amend = amendment_for(library, picks)
    if amend and not results.get("near_miss_amendment"):
        results["near_miss_amendment"] = amend
    save(results)
    print(f"near-misses (exactly one failed gate, current protocol): {picks or 'none'}", flush=True)
    cands = {c["id"]: c for c in reg["candidates"]}
    d = reg["defaults"]
    for key in picks:
        if key in results["treatments"]:
            continue
        parent = results["runs"][key]["trial_id"]
        cand = cands[key.split(":", 1)[0]]
        check_budget(api, 150_000)
        rec: dict = {"parent_trial_id": parent, "started_at": now()}
        results["treatments"][key] = rec
        save(results)
        try:
            jid = api.post(f"/api/trials/{parent}/doctor")["job_id"]
            rec["job_id"] = jid
            save(results)
            job = wait_job(api, jid, timeout_s=1200)
            if job["status"] == "failed":
                raise RuntimeError(f"doctor job failed: {(job.get('error') or '')[:200]}")
            res = job.get("result") or {}
            w = res.get("winner") or {}
            rec.update({"outcome": res.get("outcome"), "summary": res.get("summary"),
                        "change": w.get("change"), "rx": w.get("rx")})
            save(results)
            if res.get("outcome") in ("improved", "promising") and w.get("strategy"):
                s = w["strategy"]
                man = child_manifest(s, cand["manifest"])
                rec["child_manifest"] = man
                tid = api.post("/api/trials", {"source": json.dumps(s), "format": "dsl", "asset": s["asset"],
                                               "timeframe": s["timeframe"], "fee_bps": d["fee_bps"],
                                               "slippage_bps": d["slippage_bps"], "public": True,
                                               "parent_trial_id": parent, "manifest": man})["trial_id"]
                rec["child_trial_id"] = tid
                save(results)
                out = wait_trial(api, tid)
                rec["child"] = summarize(out)
                if out["status"] == "done":
                    api.post(f"/api/trials/{tid}/enroll")
        except Exception as exc:  # noqa: BLE001
            rec["error"] = f"{type(exc).__name__}: {exc}"[:300]
        rec["finished_at"] = now()
        save(results)
        child = rec.get("child") or {}
        print(f"doctor {key:20s} outcome={rec.get('outcome')} change={rec.get('change')} -> "
              f"child {rec.get('child_trial_id')} {child.get('verdict')} {child.get('diagnosis_title')} "
              f"lookalikes={child.get('n_lookalikes')} dsr_n={child.get('n_trials')} {rec.get('error') or ''}",
              flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8000")
    ap.add_argument("--retry-errors", action="store_true")
    ap.add_argument("--skip-doctor", action="store_true")
    ap.add_argument("--doctor-only", action="store_true",
                    help="skip the trials (all already run) and treat the current near-misses")
    args = ap.parse_args()
    reg = json.loads(REGISTRY.read_text(encoding="utf-8"))
    for c in reg["candidates"]:
        errs = validate_strategy(c["strategy"])
        if errs:
            raise SystemExit(f"{c['id']}: invalid template: {errs}")
    api = Api(args.base)
    api.get("/api/health")
    results = load_results()
    results["registered_at"] = reg["registered_at"]
    if not args.doctor_only:
        results["stage"] = "trials"
        save(results)
        run_trials(api, reg, results, args.retry_errors)
    if not args.skip_doctor:
        results["stage"] = "treatments"
        results["treatments_started_at"] = now()
        save(results)
        run_treatments(api, reg, results)
        results["treatments_finished_at"] = now()
    results["stage"] = "done"
    if not args.doctor_only:
        results["finished_at"] = now()
    save(results)
    n = len(results["runs"])
    approved = [k for k, r in results["runs"].items() if (r.get("verdict_v21") or r.get("verdict")) == "APPROVED"]
    treated = [k for k, t in results["treatments"].items() if (t.get("child") or {}).get("verdict") == "APPROVED"]
    print(f"done: {n} trials · approved {len(approved)} {approved} · approved after treatment {len(treated)} {treated}",
          flush=True)


if __name__ == "__main__":
    main()
