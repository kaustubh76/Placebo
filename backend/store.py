"""SQLite store: trials, SSE events, run logs, daily token usage."""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path

from backend import config
from backend.naming import strategy_name

_lock = threading.Lock()


def _conn() -> sqlite3.Connection:
    config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(config.DB_PATH, timeout=30, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    return c


def init_db() -> None:
    with _lock:
        c = _conn()
        try:
            c.executescript("""
            CREATE TABLE IF NOT EXISTS trials (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                source TEXT NOT NULL,
                format TEXT NOT NULL,
                asset TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                fee_bps REAL NOT NULL,
                slippage_bps REAL NOT NULL,
                public INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'queued',
                verdict TEXT,
                rank INTEGER,
                of INTEGER,
                report_json TEXT,
                duration_ms REAL
            );
            CREATE TABLE IF NOT EXISTS events (
                trial_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                type TEXT NOT NULL,
                payload TEXT NOT NULL,
                ts REAL NOT NULL,
                PRIMARY KEY (trial_id, seq)
            );
            CREATE TABLE IF NOT EXISTS run_log (
                trial_id TEXT NOT NULL,
                phase TEXT,
                role TEXT,
                model TEXT,
                served_model TEXT,
                status TEXT,
                prompt_tokens INTEGER,
                output_tokens INTEGER,
                cached_tokens INTEGER,
                ttft_ms REAL,
                total_ms REAL,
                cost_usd REAL,
                reroutes INTEGER,
                error TEXT
            );
            CREATE TABLE IF NOT EXISTS daily_usage (
                day TEXT PRIMARY KEY,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                trials INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS lineages (
                id TEXT PRIMARY KEY,
                root_trial_id TEXT NOT NULL,
                tries INTEGER NOT NULL DEFAULT 0,
                holdout_looks INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                trial_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued',
                result_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS races (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                strategy_id TEXT NOT NULL,
                summary_json TEXT NOT NULL,
                events_json TEXT
            );
            """)
            cols = {r["name"] for r in c.execute("PRAGMA table_info(trials)").fetchall()}
            if "parent_id" not in cols:
                c.execute("ALTER TABLE trials ADD COLUMN parent_id TEXT")
            if "lineage_id" not in cols:
                c.execute("ALTER TABLE trials ADD COLUMN lineage_id TEXT")
            c.commit()
        finally:
            c.close()


def _now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ----------------------------------------------------------------------------- lineage ledger
def ensure_lineage(lineage_id: str, root_trial_id: str) -> None:
    with _lock:
        c = _conn()
        try:
            c.execute("INSERT OR IGNORE INTO lineages (id, root_trial_id, tries, holdout_looks, "
                      "created_at, updated_at) VALUES (?,?,0,0,?,?)",
                      (lineage_id, root_trial_id, _now(), _now()))
            c.commit()
        finally:
            c.close()


def get_lineage(lineage_id: str) -> dict | None:
    with _lock:
        c = _conn()
        try:
            row = c.execute("SELECT * FROM lineages WHERE id=?", (lineage_id,)).fetchone()
            return dict(row) if row else None
        finally:
            c.close()


def bump_lineage(lineage_id: str, tries: int = 0, holdout_looks: int = 0) -> dict | None:
    with _lock:
        c = _conn()
        try:
            c.execute("UPDATE lineages SET tries = tries + ?, holdout_looks = holdout_looks + ?, "
                      "updated_at = ? WHERE id = ?", (int(tries), int(holdout_looks), _now(), lineage_id))
            c.commit()
            row = c.execute("SELECT * FROM lineages WHERE id=?", (lineage_id,)).fetchone()
            return dict(row) if row else None
        finally:
            c.close()


def lineage_trials(lineage_id: str) -> list[dict]:
    with _lock:
        c = _conn()
        try:
            rows = c.execute("SELECT id, parent_id, created_at, verdict, status FROM trials "
                             "WHERE lineage_id=? ORDER BY created_at", (lineage_id,)).fetchall()
            return [dict(r) for r in rows]
        finally:
            c.close()


# ----------------------------------------------------------------------------- jobs (Doctor etc.)
def create_job(job_id: str, kind: str, trial_id: str) -> None:
    with _lock:
        c = _conn()
        try:
            c.execute("INSERT INTO jobs (id, kind, trial_id, status, created_at, updated_at) "
                      "VALUES (?,?,?,?,?,?)", (job_id, kind, trial_id, "running", _now(), _now()))
            c.commit()
        finally:
            c.close()


def finish_job(job_id: str, result: dict, status: str = "done") -> None:
    with _lock:
        c = _conn()
        try:
            c.execute("UPDATE jobs SET status=?, result_json=?, updated_at=? WHERE id=?",
                      (status, json.dumps(result, default=str), _now(), job_id))
            c.commit()
        finally:
            c.close()


def get_job(job_id: str) -> dict | None:
    with _lock:
        c = _conn()
        try:
            row = c.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
            if not row:
                return None
            d = dict(row)
            d["result"] = json.loads(d["result_json"]) if d.get("result_json") else None
            return d
        finally:
            c.close()


def list_jobs(trial_id: str, kind: str | None = None) -> list[dict]:
    with _lock:
        c = _conn()
        try:
            if kind:
                rows = c.execute("SELECT id, kind, status, created_at FROM jobs WHERE trial_id=? AND kind=? "
                                 "ORDER BY created_at DESC", (trial_id, kind)).fetchall()
            else:
                rows = c.execute("SELECT id, kind, status, created_at FROM jobs WHERE trial_id=? "
                                 "ORDER BY created_at DESC", (trial_id,)).fetchall()
            return [dict(r) for r in rows]
        finally:
            c.close()


def create_trial(trial_id: str, spec: dict) -> None:
    with _lock:
        c = _conn()
        try:
            c.execute(
                "INSERT INTO trials (id, created_at, source, format, asset, timeframe, fee_bps, "
                "slippage_bps, public, status, parent_id, lineage_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (trial_id, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), spec["source"],
                 spec.get("format", "auto"), spec["asset"], spec["timeframe"],
                 float(spec.get("fee_bps", config.DEFAULT_FEE_BPS)),
                 float(spec.get("slippage_bps", config.DEFAULT_SLIPPAGE_BPS)),
                 int(bool(spec.get("public", False))), "queued",
                 spec.get("parent_trial_id"), (spec.get("lineage") or {}).get("id") or trial_id))
            c.execute("INSERT OR IGNORE INTO daily_usage (day, output_tokens, trials) VALUES (?,0,0)",
                      (time.strftime("%Y-%m-%d", time.gmtime()),))
            c.execute("UPDATE daily_usage SET trials = trials + 1 WHERE day = ?",
                      (time.strftime("%Y-%m-%d", time.gmtime()),))
            c.commit()
        finally:
            c.close()


def get_trial(trial_id: str) -> dict | None:
    with _lock:
        c = _conn()
        try:
            row = c.execute("SELECT * FROM trials WHERE id = ?", (trial_id,)).fetchone()
            if not row:
                return None
            d = dict(row)
            d["report"] = json.loads(d["report_json"]) if d.get("report_json") else None
            return d
        finally:
            c.close()


def set_status(trial_id: str, status: str) -> None:
    with _lock:
        c = _conn()
        try:
            c.execute("UPDATE trials SET status = ? WHERE id = ?", (status, trial_id))
            c.commit()
        finally:
            c.close()


def finish_trial(trial_id: str, report: dict, status: str = "done") -> None:
    v = report.get("verdict") or {}
    st = report.get("stats") or {}
    with _lock:
        c = _conn()
        try:
            c.execute(
                "UPDATE trials SET status=?, verdict=?, rank=?, of=?, report_json=?, duration_ms=? "
                "WHERE id=?",
                (status, v.get("code"), st.get("placebo_rank"), st.get("of"),
                 json.dumps(report, default=str), report.get("duration_ms"), trial_id))
            for rec in report.get("run_log") or []:
                c.execute(
                    "INSERT INTO run_log (trial_id, phase, role, model, served_model, status, "
                    "prompt_tokens, output_tokens, cached_tokens, ttft_ms, total_ms, cost_usd, "
                    "reroutes, error) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (trial_id, rec.get("phase"), rec.get("role"), rec.get("model"),
                     rec.get("served_model"), str(rec.get("status")), rec.get("prompt_tokens"),
                     rec.get("output_tokens"), rec.get("cached_tokens"), rec.get("ttft_ms"),
                     rec.get("total_ms"), rec.get("cost_usd"), rec.get("reroutes"), rec.get("error")))
            day = time.strftime("%Y-%m-%d", time.gmtime())
            out_tok = sum(int(r.get("output_tokens") or 0) for r in (report.get("run_log") or []))
            c.execute("UPDATE daily_usage SET output_tokens = output_tokens + ? WHERE day = ?",
                      (out_tok, day))
            c.commit()
        finally:
            c.close()


def update_report(trial_id: str, report: dict) -> None:
    """Rewrite a stored report and its verdict column (re-applying the deterministic verdict layer)."""
    code = (report.get("verdict") or {}).get("code")
    with _lock:
        c = _conn()
        try:
            c.execute("UPDATE trials SET report_json=?, verdict=COALESCE(?, verdict) WHERE id=?",
                      (json.dumps(report, default=str), code, trial_id))
            c.commit()
        finally:
            c.close()


def add_event(trial_id: str, type_: str, payload: dict) -> int:
    with _lock:
        c = _conn()
        try:
            row = c.execute("SELECT COALESCE(MAX(seq),0) AS m FROM events WHERE trial_id=?",
                            (trial_id,)).fetchone()
            seq = int(row["m"]) + 1
            c.execute("INSERT INTO events (trial_id, seq, type, payload, ts) VALUES (?,?,?,?,?)",
                      (trial_id, seq, type_, json.dumps(payload, default=str), time.time()))
            c.commit()
            return seq
        finally:
            c.close()


def get_events(trial_id: str, after_seq: int = 0) -> list[dict]:
    with _lock:
        c = _conn()
        try:
            rows = c.execute(
                "SELECT seq, type, payload, ts FROM events WHERE trial_id=? AND seq>? ORDER BY seq",
                (trial_id, after_seq)).fetchall()
            return [{"seq": r["seq"], "type": r["type"], "payload": json.loads(r["payload"]),
                     "ts": r["ts"]} for r in rows]
        finally:
            c.close()


def add_daily_tokens(output_tokens: int) -> None:
    day = time.strftime("%Y-%m-%d", time.gmtime())
    with _lock:
        c = _conn()
        try:
            c.execute("INSERT OR IGNORE INTO daily_usage (day, output_tokens, trials) VALUES (?,0,0)", (day,))
            c.execute("UPDATE daily_usage SET output_tokens = output_tokens + ? WHERE day = ?",
                      (int(output_tokens), day))
            c.commit()
        finally:
            c.close()


def daily_output_tokens(day: str | None = None) -> int:
    day = day or time.strftime("%Y-%m-%d", time.gmtime())
    with _lock:
        c = _conn()
        try:
            row = c.execute("SELECT output_tokens FROM daily_usage WHERE day=?", (day,)).fetchone()
            return int(row["output_tokens"]) if row else 0
        finally:
            c.close()


def count_active_trials() -> int:
    """Trials queued or running now."""
    with _lock:
        c = _conn()
        try:
            return int(c.execute(
                "SELECT COUNT(*) FROM trials WHERE status IN ('queued','running')").fetchone()[0])
        finally:
            c.close()


def find_recorded_trial(source: str, asset: str, timeframe: str) -> str | None:
    """The latest finished trial of exactly this source on this market, if one was recorded."""
    want = (source or "").strip()
    if not want:
        return None
    with _lock:
        c = _conn()
        try:
            rows = c.execute(
                "SELECT id, source FROM trials WHERE status='done' AND asset=? AND timeframe=? "
                "AND report_json IS NOT NULL ORDER BY created_at DESC, rowid DESC",
                (asset, timeframe)).fetchall()
        finally:
            c.close()
    for r in rows:
        if (r["source"] or "").strip() == want:
            return r["id"]
    return None


def mark_orphans_failed() -> int:
    with _lock:
        c = _conn()
        try:
            cur = c.execute("UPDATE trials SET status='failed' WHERE status IN ('queued','running')")
            c.commit()
            return cur.rowcount
        finally:
            c.close()


def list_trials(limit: int = 50, public_only: bool = False) -> list[dict]:
    """Most recent trials, newest first, with a short source preview.

    `public_only` (a hosted copy) leaves private trials out: their sources are not shown to other
    visitors, and each stays reachable only through its own link.
    """
    limit = max(1, min(int(limit), 200))
    where = "WHERE public=1 " if public_only else ""
    with _lock:
        c = _conn()
        try:
            rows = c.execute(
                "SELECT id, created_at, asset, timeframe, format, status, verdict, rank, of, "
                f"duration_ms, public, source FROM trials {where}ORDER BY created_at DESC, rowid DESC LIMIT ?",
                (limit,)).fetchall()
        finally:
            c.close()
    out = []
    for r in rows:
        src = (r["source"] or "").strip().splitlines()
        preview = (src[0] if src else "")[:90]
        v = r["verdict"] or ""
        out.append({
            "id": r["id"], "created_at": r["created_at"], "asset": r["asset"],
            "timeframe": r["timeframe"], "format": r["format"], "status": r["status"],
            "verdict": v or None, "verdict_label": v.replace("_", " ").title() if v else None,
            "rank": r["rank"], "of": r["of"], "duration_ms": r["duration_ms"],
            "public": bool(r["public"]), "preview": preview,
            # the example / library / Pine title, when the source names itself (else the preview)
            "name": strategy_name(r["source"]),
        })
    return out


_TOTAL_KEYS = {"APPROVED": "approved", "FAILED_SAFETY": "failed_safety",
               "NO_BETTER_THAN_PLACEBO": "no_better_than_placebo", "UNTRIALABLE": "untrialable"}


def ledger_totals() -> dict:
    """The public ledger's counts (the same numbers as `scoreboard()["totals"]`) from one grouped query,
    cheap enough to write into every served page."""
    with _lock:
        c = _conn()
        try:
            rows = c.execute(
                "SELECT COALESCE(NULLIF(verdict, ''), CASE WHEN json_valid(report_json) "
                "THEN json_extract(report_json, '$.verdict.code') END, 'UNTRIALABLE') AS v, COUNT(*) AS n "
                "FROM trials WHERE public=1 AND status='done' GROUP BY v").fetchall()
        finally:
            c.close()
    totals = {"trials": 0, "approved": 0, "failed_safety": 0, "no_better_than_placebo": 0,
              "untrialable": 0}
    for r in rows:
        totals["trials"] += r["n"]
        key = _TOTAL_KEYS.get(r["v"])
        if key:
            totals[key] += r["n"]
    return totals


def scoreboard() -> dict:
    with _lock:
        c = _conn()
        try:
            rows = c.execute(
                "SELECT id, created_at, asset, timeframe, format, verdict, rank, of, duration_ms, "
                "report_json FROM trials WHERE public=1 AND status='done' ORDER BY created_at DESC"
            ).fetchall()
        finally:
            c.close()
    items = []
    totals = {"trials": 0, "approved": 0, "failed_safety": 0, "no_better_than_placebo": 0,
              "untrialable": 0}
    for r in rows:
        rep = json.loads(r["report_json"]) if r["report_json"] else {}
        v = r["verdict"] or (rep.get("verdict") or {}).get("code") or "UNTRIALABLE"
        items.append({
            "id": r["id"], "created_at": r["created_at"], "asset": r["asset"],
            "timeframe": r["timeframe"], "format": r["format"], "verdict": v,
            "verdict_label": (rep.get("verdict") or {}).get("label", v),
            "rank": r["rank"], "of": r["of"], "duration_ms": r["duration_ms"],
            "family": ((rep.get("translation") or {}).get("family")),
            "is_sharpe": (rep.get("stats") or {}).get("candidate_is_sharpe"),
            "diagnosis": (rep.get("diagnosis") or (rep.get("verdict") or {}).get("diagnosis") or {}).get("title"),
            "diagnosis_code": (rep.get("diagnosis") or (rep.get("verdict") or {}).get("diagnosis") or {}).get("code"),
            "protocol": (rep.get("verdict") or {}).get("protocol", 1),
        })
        totals["trials"] += 1
        key = {"APPROVED": "approved", "FAILED_SAFETY": "failed_safety",
               "NO_BETTER_THAN_PLACEBO": "no_better_than_placebo",
               "UNTRIALABLE": "untrialable"}.get(v)
        if key:
            totals[key] += 1
    return {"totals": totals, "trials": items}


# ----------------------------------------------------------------------------- speed races
def add_race(race_id: str, strategy_id: str, summary: dict, events: list[dict] | None = None) -> None:
    """A finished live race: per-lane summary plus its timed events, so it can be replayed.
    No visitor detail is stored."""
    with _lock:
        c = _conn()
        try:
            c.execute("INSERT INTO races (id, created_at, strategy_id, summary_json, events_json) "
                      "VALUES (?,?,?,?,?)", (race_id, _now(), strategy_id, json.dumps(summary),
                                             json.dumps(events) if events is not None else None))
            c.commit()
        finally:
            c.close()


def list_races(limit: int = 500) -> list[dict]:
    """Newest first; summaries only."""
    with _lock:
        c = _conn()
        try:
            rows = c.execute("SELECT id, created_at, strategy_id, summary_json FROM races "
                             "ORDER BY created_at DESC, rowid DESC LIMIT ?", (int(limit),)).fetchall()
            return [{"id": r["id"], "created_at": r["created_at"], "strategy_id": r["strategy_id"],
                     "summary": json.loads(r["summary_json"])} for r in rows]
        finally:
            c.close()


def get_race(race_id: str) -> dict | None:
    with _lock:
        c = _conn()
        try:
            r = c.execute("SELECT id, created_at, strategy_id, summary_json, events_json FROM races WHERE id=?",
                          (race_id,)).fetchone()
            if r is None:
                return None
            return {"id": r["id"], "created_at": r["created_at"], "strategy_id": r["strategy_id"],
                    "summary": json.loads(r["summary_json"]),
                    "events": json.loads(r["events_json"]) if r["events_json"] else []}
        finally:
            c.close()


def served_model_speeds() -> list[dict]:
    """Per served model: every successful look-alike call in the run log (role ultra)."""
    with _lock:
        c = _conn()
        try:
            rows = c.execute("SELECT served_model, ttft_ms, total_ms, output_tokens, trial_id FROM run_log "
                             "WHERE role='ultra' AND status='200' AND served_model IS NOT NULL").fetchall()
            return [dict(r) for r in rows]
        finally:
            c.close()
