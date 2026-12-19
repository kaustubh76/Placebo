"""Record real runs of the repo's examples on a running PLACEBO server.

Each example in trials/corpus/examples/manifest.json is submitted exactly as the launcher would send
it (source, format, market, the post's claim), marked public, and followed to its verdict. A hosted
copy without Claude translation opens these recorded runs for its Pine / Python / English examples,
and the home page's verdict row replays them. Nothing is simulated: every run uses the live models,
the sandbox and the cached market data of the server it is sent to.

    python scripts/record_examples.py --base http://127.0.0.1:8771 --ids reel-ema-9-21,pine-cross
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "trials" / "corpus" / "examples" / "manifest.json"


def load_examples(ids: list[str] | None) -> list[dict]:
    items = json.loads(MANIFEST.read_text(encoding="utf-8"))
    by_id = {it["id"]: it for it in items}
    unknown = [i for i in ids or [] if i not in by_id]
    if unknown:
        raise SystemExit(f"unknown example ids: {', '.join(unknown)} (known: {', '.join(by_id)})")
    chosen = [by_id[i] for i in ids] if ids else items
    for it in chosen:
        it["source"] = (MANIFEST.parent / it["file"]).read_text(encoding="utf-8")
    return chosen


def payload(ex: dict) -> dict:
    body = {"source": ex["source"], "format": ex["format"], "asset": ex["asset"],
            "timeframe": ex["timeframe"], "public": True}
    if ex.get("claim"):
        body["claim"] = ex["claim"]
    return body


def follow(client: httpx.Client, trial_id: str, timeout_s: float, settle_s: float = 60.0) -> dict:
    """Poll until the trial is done. A "failed" with no report is re-read for `settle_s`: another
    server starting on the same database marks running trials as orphans, and the run that is in fact
    still going then finishes as "done"."""
    deadline = time.time() + timeout_s
    failed_since = None
    while time.time() < deadline:
        d = client.get(f"/api/trials/{trial_id}").json()
        if d.get("status") == "done":
            return d
        if d.get("status") == "failed":
            failed_since = failed_since or time.time()
            if d.get("report") or time.time() - failed_since >= settle_s:
                return d
        else:
            failed_since = None
        time.sleep(5)
    raise TimeoutError(f"{trial_id} did not finish within {timeout_s:.0f}s")


def summary(ex: dict, d: dict) -> str:
    rep = d.get("report") or {}
    v = rep.get("verdict") or {}
    diag = rep.get("diagnosis") or v.get("diagnosis") or {}
    claim = (rep.get("input") or {}).get("claim")
    parts = [f"{ex['id']}: trial {d['trial_id']} {d.get('status')}", str(v.get("code")),
             str(diag.get("title")), f"protocol {v.get('protocol', 1)}"]
    if claim:
        parts.append(f"claim {claim.get('metric')}={claim.get('value')} stored")
    return " · ".join(parts)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--base", default="http://127.0.0.1:8000")
    ap.add_argument("--ids", default="", help="comma-separated example ids (default: all)")
    ap.add_argument("--timeout", type=float, default=900.0, help="seconds to wait for each verdict")
    a = ap.parse_args()
    examples = load_examples([i for i in a.ids.split(",") if i] or None)
    failures = 0
    with httpx.Client(base_url=a.base, timeout=60.0) as client:
        for ex in examples:
            r = client.post("/api/trials", json=payload(ex))
            if r.status_code != 200:
                print(f"{ex['id']}: refused ({r.status_code}) {r.text[:300]}", flush=True)
                failures += 1
                continue
            tid = r.json()["trial_id"]
            print(f"{ex['id']}: trial {tid} submitted", flush=True)
            d = follow(client, tid, a.timeout)
            print(summary(ex, d), flush=True)
            failures += d.get("status") != "done"
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
