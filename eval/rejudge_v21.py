"""Re-judge stored protocol-v2 results under protocol v2.1 (gate E6: >= 30 distinct look-alikes).

Only the deterministic verdict layer is re-applied to numbers already stored in each report; no
statistic is recomputed and no model is called. Each report keeps its earlier verdict as
`verdict_v2` (written once). Where the verdict or diagnosis changed, Claude's case summary is
replaced by the deterministic summary so no text contradicts the new stamp.

Covers: every stored trial in the database, the corpus reports (eval/corpus_reports, results.jsonl,
results.md) and the strategy library's results file. Usage: python eval/rejudge_v21.py
"""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config, store  # noqa: E402
from backend.findings import build_findings  # noqa: E402
from backend.verdict import decide_v2, fallback_explanation, metrics_from_report, thresholds_v2  # noqa: E402
from eval.run_corpus import REPORTS, RESULTS, load_rows, write_results_md  # noqa: E402

LIB_RESULTS = ROOT / "trials" / "library" / "results.json"


def rejudge(rep: dict) -> tuple[dict, dict, bool] | None:
    v = rep.get("verdict") or {}
    if not v.get("gates") or not rep.get("edge"):
        return None  # protocol v1 or a gate exit (untrialable / failed safety): nothing to re-judge
    old_diag = rep.get("diagnosis") or v.get("diagnosis") or {}
    rep.setdefault("verdict_v2", {"code": v.get("code"), "label": v.get("label"),
                                  "diagnosis_code": old_diag.get("code"), "diagnosis_title": old_diag.get("title"),
                                  "protocol": v.get("protocol", 2)})
    prev = rep["verdict_v2"]
    new = decide_v2(metrics_from_report(rep))
    rep["verdict"] = new
    rep["diagnosis"] = new["diagnosis"]
    rep["protocol"] = {"version": config.PROTOCOL_VERSION, "thresholds": thresholds_v2()}
    rep["thresholds"] = thresholds_v2()
    rep["findings"] = build_findings(rep)
    changed = (new["code"] != prev["code"]) or (new["diagnosis"]["code"] != prev["diagnosis_code"])
    if changed:
        rep["explanation"] = fallback_explanation(rep)
        rep["explanation_check"] = {"used": "fallback", "reason": "re-judged under protocol v2.1"}
    return prev, new, changed


def do_db() -> dict[str, dict]:
    c = sqlite3.connect(config.DB_PATH)
    ids = [r[0] for r in c.execute("SELECT id FROM trials WHERE status='done' AND report_json IS NOT NULL")]
    c.close()
    out: dict[str, dict] = {}
    n = 0
    for tid in ids:
        row = store.get_trial(tid)
        rep = row.get("report") or {}
        res = rejudge(rep)
        if res is None:
            continue
        prev, new, changed = res
        store.update_report(tid, rep)
        n += 1
        out[tid] = new
        if changed:
            print(f"db  {tid} {row['asset']} {row['timeframe']}: {prev['code']} · {prev['diagnosis_title']}  ->  "
                  f"{new['code']} · {new['diagnosis']['title']}  (look-alikes {(rep.get('placebo') or {}).get('n_distinct')})")
    print(f"db: re-judged {n} stored v2 trials")
    return out


def do_corpus() -> None:
    by_id: dict[str, dict] = {}
    for line in RESULTS.read_text(encoding="utf-8").splitlines():
        try:
            s = json.loads(line)
            by_id[s["id"]] = s
        except json.JSONDecodeError:
            pass
    n = 0
    for path in sorted(REPORTS.glob("*.json")):
        rep = json.loads(path.read_text(encoding="utf-8"))
        res = rejudge(rep)
        if res is None:
            continue
        prev, new, changed = res
        path.write_text(json.dumps(rep, indent=2, default=str), encoding="utf-8")
        cid = (rep.get("corpus") or {}).get("id") or path.stem
        if cid in by_id:
            s = by_id[cid]
            s.setdefault("label_v2", prev["label"])
            s.update({"protocol": config.PROTOCOL_VERSION, "verdict": new["code"], "label": new["label"],
                      "diagnosis": new["diagnosis"]["code"], "diagnosis_title": new["diagnosis"]["title"],
                      "headline": new["diagnosis"]["headline"],
                      "gates": {g["id"]: g["pass"] for g in new["gates"]}})
        n += 1
        if changed:
            print(f"corpus {cid}: {prev['code']} · {prev['diagnosis_title']}  ->  {new['code']} · {new['diagnosis']['title']}")
    ordered = [by_id[r["id"]] for r in load_rows() if r["id"] in by_id]
    RESULTS.write_text("".join(json.dumps(s, default=str) + "\n" for s in ordered), encoding="utf-8")
    write_results_md(ordered)
    print(f"corpus: re-judged {n} reports; results.md rewritten")


def do_library(db_verdicts: dict[str, dict]) -> None:
    if not LIB_RESULTS.exists():
        return
    res = json.loads(LIB_RESULTS.read_text(encoding="utf-8"))
    for key, r in (res.get("runs") or {}).items():
        new = db_verdicts.get(r.get("trial_id") or "")
        if new:
            r["verdict_v21"] = new["code"]
            r["diagnosis_v21"] = new["diagnosis"]["title"]
    for key, t in (res.get("treatments") or {}).items():
        new = db_verdicts.get(t.get("child_trial_id") or "")
        if new:
            t["child_verdict_v21"] = new["code"]
    res["rejudged_v21"] = True
    LIB_RESULTS.write_text(json.dumps(res, indent=2), encoding="utf-8")
    approved = [k for k, r in res["runs"].items() if r.get("verdict_v21") == "APPROVED"]
    print(f"library: approved under v2.1: {len(approved)} {approved}")


if __name__ == "__main__":
    verdicts = do_db()
    do_corpus()
    do_library(verdicts)
