"""Real trials for the home page: one stored run per verdict, the claims filed from posts, and the
public ledger's totals.

Nothing here is synthetic. A run qualifies only if it finished under protocol v2 or later, kept its
event stream (so it can be replayed), and is either public or a trial of a strategy that ships in this
repository (the same rule a hosted copy's seed uses, `repo_sources`). A verdict with no qualifying run
is simply absent. Every figure is read from the stored report; nothing is re-run here.
"""
from __future__ import annotations

import json
import math
import threading
import time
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


MAX_CLAIMS = 4
# a home visit reads this; recomputed when a trial finishes (count / max rowid move) or after the TTL
_CACHE_TTL_S = 120.0
_cache_lock = threading.Lock()
_cache: dict = {"key": None, "at": 0.0, "value": None}


def _num(x, nd: int = 3):
    """A finite number rounded for the wire, else None."""
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x):
        return None
    return round(float(x), nd)


def _figures(rep: dict, source: str) -> dict:
    """The few stored numbers a home-page exhibit prints, straight from the report."""
    st = rep.get("stats") or {}
    verdict = rep.get("verdict") or {}
    out: dict = {}
    if st:
        out.update(rank=st.get("placebo_rank"), of=st.get("of"),
                   random_pct=_num(st.get("random_percentile"), 4),
                   holdout_pct=_num(st.get("holdout_random_percentile"), 4),
                   is_sharpe=_num(st.get("candidate_is_sharpe")))
    gates = [{"id": g.get("id"), "name": g.get("name"), "value": _num(g.get("value"), 4),
              "threshold": _num(g.get("threshold"), 4), "unit": g.get("unit"), "pass": bool(g.get("pass")),
              # E5 also passes on rank: without the second bar a pass below the first would read wrong
              **({"alt_threshold": _num(g.get("alt_threshold"), 4)} if g.get("alt_threshold") is not None else {})}
             for g in verdict.get("gates") or [] if isinstance(g, dict)]
    if gates:
        out["gates"] = gates
    total = _num((rep.get("candidate") or {}).get("total_return"), 6)
    if total is not None and st:
        out["net_total_return_pct"] = round(total * 100, 2)
    fd = (rep.get("safety") or {}).get("first_diff") or {}
    if verdict.get("code") == "FAILED_SAFETY" and fd:
        line = fd.get("line")
        code = None
        lines = (source or "").splitlines()
        if isinstance(line, int) and 1 <= line <= len(lines):
            code = lines[line - 1].rstrip()[:160] or None
        out["safety"] = {"rule": fd.get("rule"), "line": line, "reason": fd.get("reason"), "code": code}
    return out


def _exhibit(rep: dict) -> dict | None:
    """The real control-arm distributions, rounded: what the dossier's placebo-group figure draws."""
    st = rep.get("stats") or {}
    sharpes = [v for v in (_num(x) for x in (rep.get("placebo") or {}).get("sharpes") or []) if v is not None]
    if not st or not sharpes:
        return None
    nulls = [v for v in (_num(x) for x in (rep.get("random_null") or {}).get("sharpes") or []) if v is not None]
    cand = _num(st.get("candidate_is_sharpe"))
    if cand is None:
        cand = _num((rep.get("candidate") or {}).get("is_sharpe"))
    return {"sharpes": sharpes, "nulls": nulls, "candidate": cand}


def _collect() -> dict:
    """One pass over finished trials: the best run per verdict and the claims filed from posts."""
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
    claims: dict[str, tuple] = {}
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
        name = _name(src, rep)
        # one claim row per strategy: rows arrive newest first, so the first seen is the newest run
        if has_claim and src not in claims:
            figs = _figures(rep, src)
            claims[src] = (order.get(src, len(order)), {
                "trial_id": r["id"], "name": name, "asset": r["asset"], "timeframe": r["timeframe"],
                "created_at": r["created_at"], "verdict": r["verdict"], "label": verdict.get("label"),
                "diagnosis": diag.get("title"),
                "claim": {"metric": claim["metric"], "value": claim.get("value"), "note": claim.get("note"),
                          "declared_tries": claim.get("declared_tries")},
                # the same metric measured with real fills and costs, only where the report stores it
                "net_total_return_pct": figs.get("net_total_return_pct")
                if claim["metric"] == "total_return_pct" else None,
            })
        # rank: a filed claim first, then the repo's own examples in manifest order; rows arrive
        # newest first, so a tie keeps the newest run
        key = (0 if has_claim else 1, order.get(src, len(order)))
        if r["verdict"] in best and best[r["verdict"]][0] <= key:
            continue
        best[r["verdict"]] = (key, {
            "trial_id": r["id"], "verdict": r["verdict"], "label": verdict.get("label"),
            "name": name,
            "asset": r["asset"], "timeframe": r["timeframe"], "created_at": r["created_at"],
            "diagnosis": diag.get("title"), "headline": diag.get("headline"),
            "claim": {"metric": claim["metric"], "value": claim.get("value")} if has_claim else None,
            "figures": _figures(rep, src),
            "exhibit": _exhibit(rep),
        })
    ranked_claims = [item for _, item in sorted(claims.values(), key=lambda kv: kv[0])][:MAX_CLAIMS]
    return {"runs": [best[v][1] for v in VERDICT_ORDER if v in best], "claims": ranked_claims}


def showcase() -> list[dict]:
    """At most one real stored run per verdict, in VERDICT_ORDER."""
    return _collect()["runs"]


def home() -> dict:
    """Everything the home page shows from the ledger, cached until a trial finishes (or the TTL)."""
    with store._lock:
        c = store._conn()
        try:
            n, top = c.execute("SELECT COUNT(*), MAX(rowid) FROM trials WHERE status='done'").fetchone()
        finally:
            c.close()
    key = (str(config.DB_PATH), str(config.CORPUS_DIR), str(_EXAMPLES), n, top)
    now = time.monotonic()
    with _cache_lock:
        if _cache["key"] == key and now - _cache["at"] < _CACHE_TTL_S and _cache["value"] is not None:
            return _cache["value"]
    value = {**_collect(), "totals": store.ledger_totals()}
    with _cache_lock:
        _cache.update(key=key, at=now, value=value)
    return value


def _environment_failure(report: dict, diag: dict) -> bool:
    text = " ".join(str(x or "") for x in (report.get("untrialable_reason"), diag.get("headline"),
                                           *((report.get("verdict") or {}).get("reasons") or []))).lower()
    return any(marker in text for marker in ENVIRONMENT_FAILURES)
