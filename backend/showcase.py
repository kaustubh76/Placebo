"""Real verdicts to show on the home page: one stored run per verdict, replayed from its own events.

Nothing here is synthetic. A run qualifies only if it finished under protocol v2 or later, kept its
event stream (so it can be replayed), and is either public or a trial of a strategy that ships in this
repository (the same rule a hosted copy's seed uses, `repo_sources`). A verdict with no qualifying run
is simply absent.
"""
from __future__ import annotations

import json
from pathlib import Path

from backend import config, store
from backend.naming import strategy_name

VERDICT_ORDER = ("APPROVED", "NO_BETTER_THAN_PLACEBO", "FAILED_SAFETY", "UNTRIALABLE")
MIN_EVENTS = 3
# An Untrialable caused by the server (its sandbox timed out, could not start, or is missing) says
# nothing about the strategy, so it is never shown as a verdict.
ENVIRONMENT_FAILURES = ("sandbox timeout", "sandbox could not start", "no sandbox", "docker",
                        "sandbox exited")
_EXAMPLES = config.CORPUS_DIR / "examples" / "manifest.json"


def repo_sources(corpus_dir: Path | None = None) -> set[str]:
    """Every strategy source that ships in trials/corpus (examples included), stripped."""
    out: set[str] = set()
    for p in (corpus_dir or config.CORPUS_DIR).rglob("*"):
        if p.is_file() and p.suffix not in (".json", ".csv"):
            try:
                out.add(p.read_text(encoding="utf-8").strip())
            except (OSError, UnicodeDecodeError):
                pass
    return out


def _examples() -> list[dict]:
    """Manifest examples with their source text, in manifest order."""
    try:
        items = json.loads(_EXAMPLES.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    out = []
    for it in items if isinstance(items, list) else []:
        try:
            src = (_EXAMPLES.parent / it["file"]).read_text(encoding="utf-8").strip()
        except (OSError, KeyError, TypeError):
            continue
        out.append({"id": it.get("id"), "title": it.get("title"), "source": src})
    return out


def _name(source: str, report: dict) -> str:
    named = strategy_name(source)
    if named:
        return named
    tr = report.get("translation") or {}
    fam = tr.get("family") or (tr.get("manifest") or {}).get("family")
    if fam:
        return str(fam)
    first = next((ln for ln in (source or "").splitlines() if ln.strip()), "")
    return first.strip().strip("\"'#*`-").strip()[:60] or "untitled strategy"


def showcase() -> list[dict]:
    """At most one real stored run per verdict, in VERDICT_ORDER."""
    with store._lock:
        c = store._conn()
        try:
            rows = c.execute(
                "SELECT t.id, t.created_at, t.asset, t.timeframe, t.public, t.source, t.verdict, "
                "t.report_json, (SELECT COUNT(*) FROM events e WHERE e.trial_id = t.id) AS n_events "
                "FROM trials t WHERE t.status='done' AND t.report_json IS NOT NULL AND t.verdict IN "
                f"({','.join('?' * len(VERDICT_ORDER))}) ORDER BY t.created_at DESC, t.rowid DESC",
                VERDICT_ORDER).fetchall()
        finally:
            c.close()
    repo = repo_sources()
    examples = _examples()
    order = {ex["source"]: i for i, ex in enumerate(examples)}

    best: dict[str, tuple] = {}
    for r in rows:
        if r["n_events"] < MIN_EVENTS:
            continue
        src = (r["source"] or "").strip()
        if not (r["public"] == 1 or src in repo):
            continue
        try:
            rep = json.loads(r["report_json"])
        except (TypeError, json.JSONDecodeError):
            continue
        verdict = rep.get("verdict") or {}
        if not verdict.get("protocol"):
            continue  # protocol v1 reports predate the current gates
        diag = rep.get("diagnosis") or verdict.get("diagnosis") or {}
        if r["verdict"] == "UNTRIALABLE" and _environment_failure(rep, diag):
            continue
        claim = (rep.get("input") or {}).get("claim") or None
        has_claim = bool(claim and claim.get("metric"))
        # rank: a filed claim first, then the repo's own examples in manifest order; rows arrive
        # newest first, so a tie keeps the newest run
        key = (0 if has_claim else 1, order.get(src, len(order)))
        if r["verdict"] in best and best[r["verdict"]][0] <= key:
            continue
        best[r["verdict"]] = (key, {
            "trial_id": r["id"], "verdict": r["verdict"], "label": verdict.get("label"),
            "name": _name(src, rep),
            "asset": r["asset"], "timeframe": r["timeframe"], "created_at": r["created_at"],
            "diagnosis": diag.get("title"), "headline": diag.get("headline"),
            "claim": {"metric": claim["metric"], "value": claim.get("value")} if has_claim else None,
        })
    return [best[v][1] for v in VERDICT_ORDER if v in best]



def _environment_failure(report: dict, diag: dict) -> bool:
    text = " ".join(str(x or "") for x in (report.get("untrialable_reason"), diag.get("headline"),
                                           *((report.get("verdict") or {}).get("reasons") or []))).lower()
    return any(marker in text for marker in ENVIRONMENT_FAILURES)
