"""A public hosted copy: no translation without a Claude backend, per-visitor limits, private trials
kept out of the list, examples that still work, and a sandbox that fails closed off macOS.

Every test uses a temporary database and a placeholder market-data folder (never the local data/).
"""
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

import backend.app as app_mod
from backend import config, store
from backend.sandbox import runner

ROOT = Path(__file__).resolve().parent.parent
REG = json.loads((ROOT / "trials" / "library" / "registry.json").read_text())
TSMOM = {**next(c for c in REG["candidates"] if c["id"] == "tsmom28")["strategy"], "asset": "BTCUSDT"}
PY_SRC = "import pandas as pd\n\ndef generate_signals(df):\n    return (df.close > df.close.shift(1)).astype(int)\n"


@pytest.fixture
def hosted(tmp_path, monkeypatch):
    """A hosted copy that cannot translate, on a temporary DB, with trial submission stubbed."""
    klines = tmp_path / "klines"
    klines.mkdir()
    for a in config.ASSETS:
        for tf in config.TIMEFRAMES:
            (klines / f"{a}_{tf}.parquet").write_bytes(b"")
    monkeypatch.setattr(config, "KLINES_DIR", klines)
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "t.sqlite")
    monkeypatch.setattr(config, "FORWARD_LOOP_ENABLED", False)
    monkeypatch.setattr(config, "HOSTED", True)
    monkeypatch.setattr(app_mod, "translation_available", lambda: False)
    submitted: list[dict] = []
    monkeypatch.setattr(app_mod, "submit_trial", lambda spec: submitted.append(spec) or f"t{len(submitted)}")
    app_mod.LIMITER.reset()
    with TestClient(app_mod.app) as c:
        yield c, submitted
    app_mod.LIMITER.reset()


def test_no_translation_refuses_python_pine_english_but_runs_dsl(hosted):
    c, submitted = hosted
    for body in ({"source": PY_SRC}, {"source": "//@version=5\nstrategy('x')", "format": "pine"},
                 {"source": "go long when price rises", "format": "english"},
                 {"source": PY_SRC, "format": "python"}):
        r = c.post("/api/trials", json={"asset": "BTCUSDT", "timeframe": "1d", **body})
        assert r.status_code == 422, body
        assert "doesn't translate" in r.json()["detail"]
    assert submitted == []  # refused before any trial or model call
    r = c.post("/api/trials", json={"source": json.dumps(TSMOM), "asset": "BTCUSDT", "timeframe": "1d"})
    assert r.status_code == 200, r.text
    assert submitted[-1]["format"] == "dsl"
    h = c.get("/api/health").json()
    assert h["translation"] is False and h["hosted"] is True


def test_hosted_rate_limit_per_visitor_and_active_cap(hosted, monkeypatch):
    c, _ = hosted
    body = {"source": json.dumps(TSMOM), "format": "dsl", "asset": "BTCUSDT", "timeframe": "1d"}
    a = {"X-Forwarded-For": "203.0.113.7"}
    for _ in range(app_mod.HOSTED_LIMITS["trial"]):
        assert c.post("/api/trials", json=body, headers=a).status_code == 200
    r = c.post("/api/trials", json=body, headers=a)
    assert r.status_code == 429 and "per visitor per hour" in r.json()["detail"]
    # another visitor is not affected; the edge's own client header wins over a forwarded chain
    assert c.post("/api/trials", json=body, headers={"X-Forwarded-For": "198.51.100.9"}).status_code == 200
    assert c.post("/api/trials", json=body, headers={**a, "CF-Connecting-IP": "192.0.2.1"}).status_code == 200
    monkeypatch.setattr(store, "count_active_trials", lambda: app_mod.HOSTED_MAX_ACTIVE_TRIALS)
    r = c.post("/api/trials", json=body, headers={"X-Forwarded-For": "192.0.2.99"})
    assert r.status_code == 429 and "already running" in r.json()["detail"]


def test_hosted_list_shows_public_trials_only(hosted, monkeypatch):
    c, _ = hosted
    base = {"asset": "BTCUSDT", "timeframe": "1d", "format": "dsl"}
    store.create_trial("pub000000001", {**base, "source": "public rule", "public": True})
    store.create_trial("prv000000001", {**base, "source": "my private edge", "public": False})
    ids = [t["id"] for t in c.get("/api/trials").json()["trials"]]
    assert ids == ["pub000000001"]
    assert c.get("/api/trials/prv000000001").status_code == 200  # still reachable by its own link
    monkeypatch.setattr(config, "HOSTED", False)
    ids = {t["id"] for t in c.get("/api/trials").json()["trials"]}
    assert ids == {"pub000000001", "prv000000001"}


def test_examples_without_translation(hosted):
    c, _ = hosted
    ex_dir = ROOT / "trials" / "corpus" / "examples"
    items = json.loads((ex_dir / "manifest.json").read_text())
    first = next(i for i in items if i["format"] == "python")
    src = (ex_dir / first["file"]).read_text()
    spec = {"source": src + "\n", "format": "python", "asset": first["asset"], "timeframe": first["timeframe"]}
    store.create_trial("rec000000001", spec)
    store.finish_trial("rec000000001", {"verdict": {"code": "NO_BETTER_THAN_PLACEBO"}, "stats": {}})
    out = c.get("/api/examples").json()["examples"]
    dsl = [e for e in out if e["format"] == "dsl"]
    assert len(dsl) == 2 and all(e["manifest"]["choices"] for e in dsl)
    assert all(json.loads(e["source"])["asset"] == e["asset"] for e in dsl)
    recorded = [e for e in out if e.get("recorded_trial_id")]
    assert [(e["id"], e["recorded_trial_id"]) for e in recorded] == [(first["id"], "rec000000001")]
    # any other Python, Pine or English example has no recorded run here, so it is left out
    assert {e["format"] for e in out} <= {"dsl", "python", "english", "pine"}
    assert len(out) == 3


def test_sandbox_fails_closed_without_docker_off_macos(monkeypatch):
    monkeypatch.setattr(runner, "docker_available", lambda: (False, "docker binary not found"))
    monkeypatch.setattr(runner, "seatbelt_available", lambda: False)
    assert runner.sandbox_mode() == "none"
    df = pd.DataFrame({"close": np.arange(5.0)})
    with pytest.raises(runner.SandboxError, match="no sandbox"):
        runner.run_python_batch(PY_SRC, [df])


def test_data_dir_override(tmp_path):
    env = {**os.environ, "PLACEBO_DATA_DIR": str(tmp_path / "disk")}
    env.pop("PLACEBO_DB", None)
    out = subprocess.run(
        [sys.executable, "-c", "from backend import config as c; print(c.KLINES_DIR); print(c.DB_PATH)"],
        cwd=ROOT, env=env, capture_output=True, text=True, check=True).stdout.split()
    assert out == [str(tmp_path / "disk" / "klines"), str(tmp_path / "disk" / "placebo.sqlite")]


def test_boot_flags_in_served_page(hosted, tmp_path, monkeypatch):
    """The served page carries first-paint facts (hosted, translation off, feed examples present)
    so the hosted note, the launch hint and the feed row never jump in after the API answers."""
    c, _ = hosted
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!DOCTYPE html><html><head><title>x</title></head><body></body></html>")
    monkeypatch.setattr(app_mod, "_DIST", dist)
    page = c.get("/").text
    assert "window.PLACEBO_HOSTED=1;window.PLACEBO_TRANSLATION_OFF=1;window.PLACEBO_FEED=0;window.PLACEBO_RECORDED=[]</script>" in page
    # a claim-carrying example turns the feed flag on
    monkeypatch.setattr(app_mod, "_examples_list", lambda: [{"id": "reel", "claim": {"metric": "total_return_pct", "value": 44.54}}])
    assert "window.PLACEBO_FEED=1;" in app_mod._boot_flags()
    # a recorded example ships its id, title and claim hook (never its source) so the chips are
    # complete at first paint on a cold visit
    monkeypatch.setattr(app_mod, "_examples_list", lambda: [
        {"id": "rec", "title": "SMA cross", "format": "python", "asset": "BTCUSDT", "timeframe": "1h",
         "description": "clean", "recorded_trial_id": "abc123def456", "source": "THE-SOURCE",
         "claim": {"metric": "total_return_pct", "value": 44.54}},
    ])
    flags = app_mod._boot_flags()
    assert '"recorded_trial_id":"abc123def456"' in flags and '"title":"SMA cross"' in flags
    assert "THE-SOURCE" not in flags
    # a title that tries to close the script tag is escaped, so the page has exactly one </script>
    monkeypatch.setattr(app_mod, "_examples_list", lambda: [
        {"id": "rec", "title": "</script><script>alert(1)</script>", "recorded_trial_id": "abc123def456"},
    ])
    flags = app_mod._boot_flags()
    assert flags.count("</script>") == 1 and "\\u003c/script>" in flags
    # a trial page's link preview carries the flags too
    store.create_trial("boot00000001", {"source": "x", "format": "dsl", "asset": "BTCUSDT", "timeframe": "1d"})
    store.finish_trial("boot00000001", {"verdict": {"code": "APPROVED", "label": "Approved"}, "stats": {}})
    trial_page = c.get("/trial/boot00000001").text
    assert "window.PLACEBO_HOSTED=1" in trial_page and 'property="og:title"' in trial_page
