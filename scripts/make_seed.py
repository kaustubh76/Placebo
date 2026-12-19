"""Build the starting data for a hosted copy: a pruned copy of the local database plus the cached
market data.

Kept: public trials, and trials whose source is a file in this repo's trials/corpus/ (already
public). Everything else (private pastes) is dropped with its events, model log, jobs and forward
runs. Daily usage is cleared so the hosted copy starts its token cap at zero. The copy is refused if
it contains anything that looks like a secret or an email address.

    python scripts/make_seed.py OUT_DIR [--db data/placebo.sqlite] [--klines data/klines]
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SECRET_PATTERNS = [
    rb"fw_[A-Za-z0-9]{12,}", rb"sk-[A-Za-z0-9_-]{16,}", rb"gh[pousr]_[A-Za-z0-9]{20,}",
    rb"[A-Z_]*API_KEY\s*=\s*[^\s\"']{8,}", rb"[\w.+-]+@[\w-]+\.(?:com|org|net|io|ai|in|co)\b",
]


def corpus_sources() -> set[str]:
    out = set()
    for p in (ROOT / "trials" / "corpus").rglob("*"):
        if p.is_file() and p.suffix != ".json":
            try:
                out.add(p.read_text(encoding="utf-8").strip())
            except (OSError, UnicodeDecodeError):
                pass
    return out


def build(out_dir: Path, db: Path, klines: Path) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    dst_path = out_dir / "placebo.sqlite"
    if dst_path.exists():
        dst_path.unlink()
    src = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    dst = sqlite3.connect(dst_path)
    src.backup(dst)
    src.close()

    repo = corpus_sources()
    rows = dst.execute("SELECT id, public, source, parent_id FROM trials").fetchall()
    keep = {r[0] for r in rows if r[1] == 1 or (r[2] or "").strip() in repo}
    parent = {r[0]: r[3] for r in rows}
    for tid in list(keep):  # a kept trial keeps its ancestors, so lineage links never dangle
        p = parent.get(tid)
        while p and p not in keep and p in parent:
            keep.add(p)
            p = parent.get(p)
    dropped = sorted(r[0] for r in rows if r[0] not in keep)

    dst.execute("CREATE TEMP TABLE keep (id TEXT PRIMARY KEY)")
    dst.executemany("INSERT INTO keep VALUES (?)", [(k,) for k in keep])
    dst.execute("DELETE FROM trials WHERE id NOT IN (SELECT id FROM keep)")
    for table in ("events", "run_log", "jobs", "forward_runs"):
        dst.execute(f"DELETE FROM {table} WHERE trial_id NOT IN (SELECT id FROM keep)")
    dst.execute("DELETE FROM lineages WHERE id NOT IN (SELECT lineage_id FROM trials WHERE lineage_id IS NOT NULL)")
    dst.execute("DELETE FROM daily_usage")
    dst.commit()
    dst.execute("VACUUM")
    dst.close()

    blob = dst_path.read_bytes()
    hits = [pat.decode() for pat in SECRET_PATTERNS if re.search(pat, blob)]
    key = os.environ.get("FIREWORKS_API_KEY")
    if key and key.encode() in blob:
        hits.append("the Fireworks API key")
    if hits:
        dst_path.unlink()
        raise SystemExit(f"refused: the seed database matches {hits}")

    kdir = out_dir / "klines"
    if kdir.exists():
        shutil.rmtree(kdir)
    kdir.mkdir()
    files = sorted(klines.glob("*.parquet"))
    for f in files:
        shutil.copy2(f, kdir / f.name)
    return {"kept": len(keep), "dropped": dropped, "klines": [f.name for f in files],
            "db_bytes": dst_path.stat().st_size}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("out_dir", type=Path)
    ap.add_argument("--db", type=Path, default=ROOT / "data" / "placebo.sqlite")
    ap.add_argument("--klines", type=Path, default=ROOT / "data" / "klines")
    a = ap.parse_args()
    sys.path.insert(0, str(ROOT))
    from backend import config  # noqa: F401  (loads .env so the key check can run)
    r = build(a.out_dir, a.db, a.klines)
    print(f"seed: kept {r['kept']} trials, dropped {len(r['dropped'])} ({', '.join(r['dropped']) or 'none'}); "
          f"db {r['db_bytes'] / 1e6:.1f} MB; {len(r['klines'])} market-data files")


if __name__ == "__main__":
    main()
