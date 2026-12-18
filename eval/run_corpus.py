"""Run the public corpus (eval §19A): every strategy, publish every verdict, no exclusions.

Usage: python eval/run_corpus.py [--resume] [--only id1,id2] [--concurrency 1]
Writes eval/corpus_reports/<id>.json, eval/corpus_results.jsonl and eval/results.md.
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.pipeline import execute_trial  # noqa: E402

CORPUS = ROOT / "trials" / "corpus"
EVAL = ROOT / "eval"
REPORTS = EVAL / "corpus_reports"
RESULTS = EVAL / "corpus_results.jsonl"


def pick_market(prompt: str) -> tuple[str, str]:
    p = (prompt or "").lower()
    asset = "BTCUSDT"
    if "ethusdt" in p or "eth/usdt" in p or "ethereum" in p:
        asset = "ETHUSDT"
    elif "solusdt" in p or "sol/usdt" in p or "solana" in p:
        asset = "SOLUSDT"
    tf = "1h"
    if "4-hour" in p or "4 hour" in p or "4h" in p:
        tf = "4h"
    elif "daily" in p or "1d" in p:
        tf = "1d"
    return asset, tf


def load_rows() -> list[dict]:
    rows = []
    with (CORPUS / "provenance.csv").open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r.get("file") and (CORPUS / r["file"]).exists():
                rows.append(r)
    return rows


async def run_one(row: dict, sem: asyncio.Semaphore) -> dict:
    async with sem:
        source = (CORPUS / row["file"]).read_text(encoding="utf-8")
        asset, tf = pick_market(row.get("prompt", ""))
        t0 = time.perf_counter()
        events = []

        async def emit(t, p):
            events.append(t)

        spec = {"trial_id": f"corpus-{row['id']}", "source": source,
                "format": "python" if row["file"].endswith(".py") else "auto",
                "asset": asset, "timeframe": tf, "fee_bps": 10, "slippage_bps": 5,
                "seed": 42}
        try:
            report = await execute_trial(spec, emit)
        except Exception as exc:  # noqa: BLE001
            report = {"trial_id": spec["trial_id"], "error": f"{type(exc).__name__}: {exc}"}
        wall = time.perf_counter() - t0
        report["corpus"] = {"id": row["id"], "origin": row["origin"], "source": row["source"],
                            "prompt": row.get("prompt", ""), "licence_url": row.get("licence_url", ""),
                            "asset": asset, "timeframe": tf, "wall_s": round(wall, 1)}
        REPORTS.mkdir(exist_ok=True)
        (REPORTS / f"{row['id']}.json").write_text(json.dumps(report, indent=2, default=str))
        v = report.get("verdict") or {}
        st = report.get("stats") or {}
        diag = report.get("diagnosis") or v.get("diagnosis") or {}
        edge = report.get("edge") or {}
        summary = {
            "id": row["id"], "origin": row["origin"], "asset": asset, "timeframe": tf,
            "protocol": v.get("protocol", 1),
            "verdict": v.get("code", "ERROR"), "label": v.get("label", "ERROR"),
            "diagnosis": diag.get("code"), "diagnosis_title": diag.get("title"),
            "headline": diag.get("headline"),
            "gates": {g["id"]: g["pass"] for g in (v.get("gates") or [])},
            "rank": st.get("placebo_rank"), "of": st.get("of"),
            "placebo_percentile": st.get("placebo_percentile"), "dsr": st.get("dsr"),
            "pbo": st.get("pbo"), "holdout_sharpe": st.get("holdout_sharpe"),
            "random_percentile": st.get("random_percentile"),
            "holdout_random_percentile": st.get("holdout_random_percentile"),
            "is_trades": st.get("is_trades"),
            "family_skill": (edge.get("family") or {}).get("rate"),
            "gross_is_sharpe": (edge.get("costs") or {}).get("gross_is_sharpe"),
            "breakeven_bps_per_side": (edge.get("costs") or {}).get("breakeven_bps_per_side"),
            "is_sharpe": st.get("candidate_is_sharpe"),
            "safety_pass": (report.get("safety") or {}).get("pass"),
            "fidelity_pass": (report.get("fidelity") or {}).get("pass"),
            "n_distinct": (report.get("placebo") or {}).get("n_distinct"),
            "untrialable_reason": report.get("untrialable_reason"),
            "wall_s": round(wall, 1),
            "duration_ms": report.get("duration_ms"),
            "error": report.get("error"),
        }
        with RESULTS.open("a", encoding="utf-8") as f:
            f.write(json.dumps(summary, default=str) + "\n")
        print(f"{summary['id']:28s} {summary['verdict']:24s} {summary['diagnosis'] or '':20s} "
              f"rank={summary['rank']}/{summary['of']} ({summary['wall_s']}s)", flush=True)
        return summary


def _v1_verdicts() -> dict[str, str]:
    """Latest protocol-v1 verdict per id from the archived run (for the side-by-side table)."""
    out: dict[str, str] = {}
    p = EVAL / "archive_protocol_v1" / "corpus_results.jsonl"
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            try:
                s = json.loads(line)
                out[s["id"]] = s.get("label") or s.get("verdict")
            except json.JSONDecodeError:
                pass
    return out


def write_results_md(summaries: list[dict]) -> None:
    v1 = _v1_verdicts()
    totals = {"APPROVED": 0, "NO_BETTER_THAN_PLACEBO": 0, "FAILED_SAFETY": 0, "UNTRIALABLE": 0, "ERROR": 0}
    diag_counts: dict[str, int] = {}
    for s in summaries:
        totals[s["verdict"]] = totals.get(s["verdict"], 0) + 1
        if s.get("diagnosis_title"):
            diag_counts[s["diagnosis_title"]] = diag_counts.get(s["diagnosis_title"], 0) + 1
    v1_totals: dict[str, int] = {}
    for s in summaries:
        lab = v1.get(s["id"])
        if lab:
            v1_totals[lab] = v1_totals.get(lab, 0) + 1
    lines = ["# PLACEBO — public corpus results (protocol v2.1)", "",
             f"Generated {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime())} · every corpus strategy was run; "
             "no verdict was excluded. Protocol v2 was pre-registered in `PROTOCOL.md` before this run; v2.1 "
             "(gate E6, >= 30 distinct look-alikes) was added afterwards and every result re-judged from its stored "
             "numbers — both verdicts are shown.", "",
             "## Headline", "",
             f"- Strategies put on trial: **{len(summaries)}**",
             f"- 🟢 APPROVED: **{totals['APPROVED']}**",
             f"- 🟡 NO BETTER THAN PLACEBO: **{totals['NO_BETTER_THAN_PLACEBO']}**",
             f"- 🔴 FAILED SAFETY: **{totals['FAILED_SAFETY']}**",
             f"- ⚪ UNTRIALABLE: **{totals['UNTRIALABLE']}**", "",
             "### Diagnoses", ""]
    for k, n in sorted(diag_counts.items(), key=lambda kv: -kv[1]):
        lines.append(f"- {k}: **{n}**")
    if v1_totals:
        lines += ["", "### Protocol v1 on the same corpus (archived)", ""]
        for k, n in sorted(v1_totals.items(), key=lambda kv: -kv[1]):
            lines.append(f"- {k}: {n}")
    lines += ["", "## Verdicts", "",
              "| id | origin | market | v2.1 verdict | diagnosis | E1 timing | E2 DSR | E3 holdout | E4 trades | "
              "E5 family / look-alike | E6 look-alikes | v2 verdict | v1 verdict |",
              "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]

    def fmt(v, d=2):
        return "—" if v is None else f"{float(v):.{d}f}"

    for s in summaries:
        g = s.get("gates") or {}
        mark = lambda k: "" if k not in g else (" ✓" if g[k] else " ✗")  # noqa: E731
        lines.append(
            f"| {s['id']} | {s['origin']} | {s['asset']} {s['timeframe']} | {s['label']} | "
            f"{s.get('diagnosis_title') or '—'} | {fmt(s.get('random_percentile'))}{mark('E1')} | "
            f"{fmt(s.get('dsr'), 3)}{mark('E2')} | {fmt(s.get('holdout_random_percentile'))}{mark('E3')} | "
            f"{s.get('is_trades') if s.get('is_trades') is not None else '—'}{mark('E4')} | "
            f"{fmt(s.get('family_skill'))} / {fmt(s.get('placebo_percentile'))}{mark('E5')} | "
            f"{s.get('n_distinct') if s.get('n_distinct') is not None else '—'}{mark('E6')} | "
            f"{s.get('label_v2') or s['label']} | {v1.get(s['id'], '—')} |")
    heads = [s for s in summaries if s.get("headline")]
    if heads:
        lines += ["", "## One line per strategy", ""]
        for s in heads:
            lines.append(f"- **{s['id']}** — *{s.get('diagnosis_title')}.* {s['headline']}")
    untr = [s for s in summaries if s["verdict"] == "UNTRIALABLE" and s.get("untrialable_reason")]
    if untr:
        lines += ["", "## Why strategies were untrialable", ""]
        for s in untr:
            lines.append(f"- **{s['id']}** — {str(s['untrialable_reason'])[:260]}")
    lines += ["", "## Notes", "",
              "- Gates (pre-registered, `PROTOCOL.md` v2): E1 IS timing percentile vs exposure-matched random "
              "timing ≥ 0.95 · E2 DSR ≥ 0.95 (N = look-alikes + lineage tries) · E3 holdout timing percentile "
              "≥ 0.50 with ≥ 3 holdout trades · E4 ≥ 30 IS trades · E5 family skill ≥ 0.50 or look-alike "
              "percentile ≥ 0.95 · E6 (v2.1) ≥ 30 distinct look-alikes. Safety runs before statistics.",
              "- Market: chosen from the prompt when it names an asset/timeframe (ETHUSDT 4h, SOLUSDT 1d), "
              "otherwise BTCUSDT 1h. Fees 10 bps + slippage 5 bps on every trial. Data: 2019-01 → 2026-11 "
              "(SOL from 2020-08), small exchange-maintenance gaps kept, never forward-filled.",
              "- Both planted cheats must return 🔴 FAILED SAFETY; controls are reported whatever the outcome.",
              "- v1 verdicts come from `eval/archive_protocol_v1/` (same strategies, protocol v1, 2023+ 1h data).",
              "- Six trials (ai_11–ai_15, control_trend_sma) first hit sandbox timeouts while the host was thermally "
              "throttled and running the test suite; they were re-run unchanged (logs: `eval/corpus_run_protocol_v2*.log`). "
              "`eval/rederive_v2.py` later re-applied only the deterministic diagnosis wording to the stored numbers; "
              "no verdict changed.",
              ""]
    (EVAL / "results.md").write_text("\n".join(lines), encoding="utf-8")


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--only", default="")
    ap.add_argument("--concurrency", type=int, default=1)
    args = ap.parse_args()
    rows = load_rows()
    done: dict[str, dict] = {}
    if RESULTS.exists():
        for line in RESULTS.read_text(encoding="utf-8").splitlines():
            try:
                s = json.loads(line)
                done[s["id"]] = s
            except json.JSONDecodeError:
                pass
    only = {x.strip() for x in args.only.split(",") if x.strip()}
    todo = [r for r in rows if (not only or r["id"] in only) and not (args.resume and r["id"] in done)]
    print(f"{len(rows)} corpus strategies, {len(done)} already done, {len(todo)} to run", flush=True)
    sem = asyncio.Semaphore(max(1, args.concurrency))
    results = await asyncio.gather(*[run_one(r, sem) for r in todo])
    for s in results:
        done[s["id"]] = s
    ordered = [done[r["id"]] for r in rows if r["id"] in done]
    write_results_md(ordered)


if __name__ == "__main__":
    asyncio.run(main())
