"""Strategy library: manifests on strategy-language trials and the /api/library merge."""
import json

from fastapi.testclient import TestClient

import backend.app as app_mod
from backend.app import app

REG = json.loads((app_mod.LIBRARY_DIR / "registry.json").read_text(encoding="utf-8"))
TSMOM = next(c for c in REG["candidates"] if c["id"] == "tsmom28")


def test_manifest_only_with_dsl_and_validated(monkeypatch, tmp_path):
    captured = {}
    monkeypatch.setattr(app_mod, "submit_trial", lambda spec: captured.setdefault("spec", spec) and "t-fake")
    # translation must look available: on a machine without Claude (CI, a fresh clone) the API refuses
    # Python before the manifest check this test is about. test_hosted.py covers that refusal.
    monkeypatch.setattr(app_mod, "translation_available", lambda: True)
    # the API refuses assets whose market data is not cached; a placeholder keeps this test offline
    # and independent of data/klines (which is not in the repo)
    monkeypatch.setattr(app_mod.config, "KLINES_DIR", tmp_path)
    (tmp_path / "BTCUSDT_1d.parquet").write_bytes(b"")
    src = json.dumps(TSMOM["strategy"])
    with TestClient(app) as c:
        r = c.post("/api/trials", json={"source": "def generate_signals(df): ...", "format": "python",
                                        "asset": "BTCUSDT", "timeframe": "1d", "manifest": TSMOM["manifest"]})
        assert r.status_code == 422 and "only accepted" in r.text
        bad = {"choices": [{"path": "features.f9.window", "type": "int", "range": [1, 5]}]}
        r = c.post("/api/trials", json={"source": src, "format": "dsl", "manifest": bad})
        assert r.status_code == 422 and "invalid manifest" in r.text
        r = c.post("/api/trials", json={"source": src, "format": "dsl", "manifest": TSMOM["manifest"]})
        assert r.status_code == 200, r.text
    spec = captured["spec"]
    assert "manifest" not in spec
    assert [ch["path"] for ch in spec["parent_manifest"]["choices"]] == [
        ch["path"] for ch in TSMOM["manifest"]["choices"]]
    assert spec["timeframe"] == "1d" and spec["format"] == "dsl"


def test_library_merges_registry_and_results(monkeypatch, tmp_path):
    (tmp_path / "registry.json").write_text(json.dumps(REG))
    (tmp_path / "results.json").write_text(json.dumps({
        "stage": "done", "runs": {"tsmom28:BTCUSDT": {"trial_id": "does-not-exist"}},
        "treatments": {"tsmom28:BTCUSDT": {"job_id": "dr-x", "outcome": "promising", "child_trial_id": None}},
    }))
    monkeypatch.setattr(app_mod, "LIBRARY_DIR", tmp_path)
    with TestClient(app) as c:
        j = c.get("/api/library").json()
    assert j["registry"]["registered_at"] == REG["registered_at"]
    assert len(j["entries"]) == 5 and all(len(e["markets"]) == 3 for e in j["entries"])
    m = next(e for e in j["entries"] if e["id"] == "tsmom28")["markets"][0]
    assert m["trial"] == {"trial_id": "does-not-exist", "status": "missing"}
    assert m["treatment"]["outcome"] == "promising" and m["treatment"]["child"] is None
    other = next(e for e in j["entries"] if e["id"] == "ma200")["markets"][0]
    assert other["trial"] is None and other["treatment"] is None


def _runner():
    import importlib.util
    spec = importlib.util.spec_from_file_location("run_library", app_mod.config.ROOT / "eval" / "run_library.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _gates(failing):
    return [{"id": f"E{i}", "pass": f"E{i}" not in failing} for i in range(1, 7)]


def _lib(rows):
    """rows: (key, verdict, failing gates, dsr, status)"""
    entries = {}
    for key, verdict, failing, dsr, status in rows:
        cid = key.split(":")[0]
        entries.setdefault(cid, {"id": cid, "markets": []})["markets"].append(
            {"key": key, "trial": {"status": status, "verdict": verdict, "gates": _gates(failing), "dsr": dsr}})
    return {"entries": list(entries.values())}


def test_near_misses_use_current_protocol_gates():
    rl = _runner()
    lib = _lib([
        ("a:BTC", "NO_BETTER_THAN_PLACEBO", ["E6"], 0.99, "done"),          # near-miss (E6 only)
        ("a:ETH", "NO_BETTER_THAN_PLACEBO", ["E6"], 0.97, "done"),          # near-miss, lower DSR
        ("b:BTC", "NO_BETTER_THAN_PLACEBO", ["E2", "E4"], 0.99, "done"),    # two gates: not a near-miss
        ("c:BTC", "APPROVED", [], 0.99, "done"),                            # passed: not a near-miss
        ("d:BTC", "NO_BETTER_THAN_PLACEBO", ["E3"], 0.50, "done"),          # near-miss, lowest DSR
        ("e:BTC", "NO_BETTER_THAN_PLACEBO", ["E1"], 0.99, "running"),       # not judged yet
    ])
    assert rl.near_misses(lib) == ["a:BTC", "a:ETH", "d:BTC"]
    amend = rl.amendment_for(lib, rl.near_misses(lib))
    assert amend["keys"] == ["a:BTC", "a:ETH"] and "after the results were known" in amend["text"]
    assert rl.amendment_for(lib, ["d:BTC"]) is None


def test_child_manifest_keeps_registered_ranges():
    from backend.dsl.manifest import child_manifest
    ema = next(c for c in REG["candidates"] if c["id"] == "ema20_100")
    s = json.loads(json.dumps(ema["strategy"]))
    m = child_manifest(s, ema["manifest"])
    assert m["choices"] == ema["manifest"]["choices"] and m["auto_added"] == 0
    s["features"].append({"id": "f9", "type": "sma", "window": 200, "source": "close"})
    m = child_manifest(s, ema["manifest"])
    assert m["choices"][:2] == ema["manifest"]["choices"]
    assert [c["path"] for c in m["choices"][2:]] == ["features.f9.window"]
    s["features"][0]["window"] = 60                       # moved outside the registered 10-40
    m = child_manifest(s, ema["manifest"])
    f1 = next(c for c in m["choices"] if c["path"] == "features.f1.window")
    assert f1["range"][0] <= 60 <= f1["range"][1] and f1["range"] != [10, 40]
    assert m["registered_kept"] == 1 and len(m["choices"]) <= 6


def test_library_exposes_near_misses_and_amendment(monkeypatch, tmp_path):
    (tmp_path / "registry.json").write_text(json.dumps(REG))
    amend = {"at": "2026-12-17T08:00:00Z", "keys": ["tsmom28:SOLUSDT"], "text": "extended after results"}
    (tmp_path / "results.json").write_text(json.dumps({
        "stage": "treatments", "runs": {}, "near_misses": ["tsmom28:SOLUSDT"], "near_miss_amendment": amend,
        "treatments": {"tsmom28:SOLUSDT": {"job_id": "dr-y", "error": "RuntimeError: boom"}},
    }))
    monkeypatch.setattr(app_mod, "LIBRARY_DIR", tmp_path)
    with TestClient(app) as c:
        j = c.get("/api/library").json()
    assert j["run"]["near_misses"] == ["tsmom28:SOLUSDT"] and j["run"]["near_miss_amendment"] == amend
    assert j["run"]["stage"] == "treatments"
    m = next(e for e in j["entries"] if e["id"] == "tsmom28")["markets"][2]
    assert m["key"] == "tsmom28:SOLUSDT" and m["treatment"]["error"] == "RuntimeError: boom"
