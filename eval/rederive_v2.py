"""Re-derive the deterministic v2 layer (gates, diagnosis, findings) of stored corpus reports.

Every statistic stays exactly as computed in the run; only the pure functions that turn those
numbers into gates, a diagnosis and findings are re-applied (e.g. after a wording fix). The verdict
code must not change -- the script stops if it would.

Usage: python eval/rederive_v2.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.findings import build_findings  # noqa: E402
from backend.verdict import decide_v2, fallback_explanation, metrics_from_report  # noqa: E402
from eval.run_corpus import EVAL, REPORTS, RESULTS, load_rows, write_results_md  # noqa: E402


def main() -> None:
    changed = 0
    by_id: dict[str, dict] = {}
    for line in RESULTS.read_text(encoding="utf-8").splitlines():
        try:
            s = json.loads(line)
            by_id[s["id"]] = s
        except json.JSONDecodeError:
            pass
    for path in sorted(REPORTS.glob("*.json")):
        rep = json.loads(path.read_text(encoding="utf-8"))
        v = rep.get("verdict") or {}
        if v.get("protocol", 1) < 2 or not v.get("gates") or not rep.get("edge"):
            continue
        new_v = decide_v2(metrics_from_report(rep))
        if new_v["code"] != v["code"]:
            raise SystemExit(f"{path.stem}: verdict would change {v['code']} -> {new_v['code']}; refusing")
        rep["verdict"] = new_v
        rep["diagnosis"] = new_v["diagnosis"]
        rep["findings"] = build_findings(rep)
        if (rep.get("explanation_check") or {}).get("used") != "claude":
            rep["explanation"] = fallback_explanation(rep)
        path.write_text(json.dumps(rep, indent=2, default=str), encoding="utf-8")
        cid = (rep.get("corpus") or {}).get("id") or path.stem
        if cid in by_id:
            by_id[cid].update({"diagnosis": new_v["diagnosis"]["code"],
                               "diagnosis_title": new_v["diagnosis"]["title"],
                               "headline": new_v["diagnosis"]["headline"],
                               "gates": {g["id"]: g["pass"] for g in new_v["gates"]}})
        changed += 1
    rows = load_rows()
    ordered = [by_id[r["id"]] for r in rows if r["id"] in by_id]
    RESULTS.write_text("".join(json.dumps(s, default=str) + "\n" for s in ordered), encoding="utf-8")
    write_results_md(ordered)
    print(f"re-derived {changed} reports; results.md rewritten ({len(ordered)} rows)")


if __name__ == "__main__":
    main()
