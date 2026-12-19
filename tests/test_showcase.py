"""The home page's verdict row: real stored runs only, one per verdict, replayable."""
import json

from fastapi.testclient import TestClient

import backend.app as app_mod
import backend.showcase as sc
from backend import config, store


def _v2(code: str, diag: str, headline: str = "", claim: dict | None = None, reasons=None) -> dict:
    rep = {"verdict": {"code": code, "label": code, "protocol": 2.1, "reasons": reasons or [],
                       "diagnosis": {"code": "X", "title": diag, "headline": headline}},
           "input": {"asset": "BTCUSDT", "timeframe": "1h"}, "stats": {}}
    if claim:
        rep["input"]["claim"] = claim
    return rep


def _trial(tid: str, report: dict, *, source: str, public: bool = True, events: int = 5,
           created: str = "2026-12-18T00:00:00Z", asset: str = "BTCUSDT", tf: str = "1h") -> None:
    store.create_trial(tid, {"source": source, "format": "dsl", "asset": asset, "timeframe": tf,
                             "public": public})
    store.finish_trial(tid, report)
    for i in range(events):
        store.add_event(tid, "phase_started", {"phase": "intake", "i": i})
    c = store._conn()
    c.execute("UPDATE trials SET created_at=? WHERE id=?", (created, tid))
    c.commit()
    c.close()


def _setup(tmp_path, monkeypatch, examples=None, corpus_files=None):
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "t.sqlite")
    store.init_db()
    corpus = tmp_path / "corpus"
    (corpus / "examples").mkdir(parents=True)
    for name, text in (corpus_files or {}).items():
        (corpus / name).write_text(text)
    manifest = []
    for ex in examples or []:
        (corpus / "examples" / ex["file"]).write_text(ex["source"])
        manifest.append({k: v for k, v in ex.items() if k != "source"})
    (corpus / "examples" / "manifest.json").write_text(json.dumps(manifest))
    monkeypatch.setattr(config, "CORPUS_DIR", corpus)
    monkeypatch.setattr(sc, "_EXAMPLES", corpus / "examples" / "manifest.json")
    return corpus


def test_only_real_replayable_v2_runs_qualify(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, corpus_files={"cheat.py": "peek()"})
    _trial("ok_approved", _v2("APPROVED", "Robust edge"), source='{"a": 1}')
    # protocol v1 report: predates the current gates
    v1 = _v2("FAILED_SAFETY", "Caught reading the future")
    del v1["verdict"]["protocol"]
    _trial("v1_safety", v1, source="peek()")
    # private paste that is not in the repo: never shown to other visitors
    _trial("private_nb", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source="my secret rule", public=False)
    # no stored events: nothing to replay
    _trial("no_events", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"b": 2}', events=0)
    # private, but its source ships in the repo: allowed (same rule as a hosted seed)
    _trial("repo_safety", _v2("FAILED_SAFETY", "Caught reading the future"), source="peek()", public=False)
    runs = sc.showcase()
    assert [(r["verdict"], r["trial_id"]) for r in runs] == [("APPROVED", "ok_approved"),
                                                             ("FAILED_SAFETY", "repo_safety")]


def test_server_failures_never_stand_in_for_untrialable(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    _trial("timeout", _v2("UNTRIALABLE", "Could not be tried fairly",
                          "Untrialable: original could not be executed: sandbox timeout after 15s."),
           source='{"c": 1}')
    _trial("nosandbox", _v2("UNTRIALABLE", "Could not be tried fairly",
                            reasons=["untrialable: original could not be executed: no sandbox available on this server"]),
           source='{"c": 2}')
    assert sc.showcase() == []
    _trial("real_untrialable", _v2("UNTRIALABLE", "Could not be tried fairly",
                                   "Untrialable: zone marking is not expressible in the strategy language."),
           source='{"c": 3}')
    assert [r["trial_id"] for r in sc.showcase()] == ["real_untrialable"]


def test_ranking_prefers_claim_then_manifest_order_then_newest(tmp_path, monkeypatch):
    examples = [
        {"id": "first", "title": "SMA cross + RSI filter", "file": "a.py", "format": "python", "source": "rule A"},
        {"id": "reel", "title": "9/21 EMA crossover", "file": "b.pine", "format": "pine", "source": "rule B"},
    ]
    _setup(tmp_path, monkeypatch, examples=examples)
    _trial("newest_public", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"x": 1}',
           created="2026-12-19T00:00:00Z")
    _trial("example_a", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source="rule A", public=False,
           created="2026-12-17T00:00:00Z")
    runs = sc.showcase()
    assert runs[0]["trial_id"] == "example_a" and runs[0]["name"] == "SMA cross + RSI filter"
    claim = {"metric": "total_return_pct", "value": 44.54, "note": "a reel"}
    _trial("reel_old", _v2("NO_BETTER_THAN_PLACEBO", "No signal", claim=claim), source="rule B",
           created="2026-12-16T00:00:00Z")
    _trial("reel_new", _v2("NO_BETTER_THAN_PLACEBO", "No signal", claim=claim), source="rule B",
           created="2026-12-18T00:00:00Z")
    top = sc.showcase()[0]
    assert top["trial_id"] == "reel_new" and top["name"] == "9/21 EMA crossover"
    assert top["claim"] == {"metric": "total_return_pct", "value": 44.54}
    assert top["diagnosis"] == "No signal" and top["asset"] == "BTCUSDT" and top["timeframe"] == "1h"


def test_rule_files_are_named_from_the_library(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    reg = json.loads((config.ROOT / "trials" / "library" / "registry.json").read_text())
    cand = reg["candidates"][0]
    src = json.dumps({**cand["strategy"], "asset": "ETHUSDT"})
    _trial("lib", _v2("APPROVED", "Robust edge"), source=src, asset="ETHUSDT", tf=cand["timeframe"])
    assert sc.showcase()[0]["name"] == cand["name"]


def test_showcase_endpoint(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    _trial("e1", _v2("APPROVED", "Robust edge"), source='{"q": 1}')
    with TestClient(app_mod.app) as c:
        body = c.get("/api/showcase").json()
    assert [r["trial_id"] for r in body["runs"]] == ["e1"]
    assert set(body["runs"][0]) >= {"trial_id", "verdict", "name", "asset", "timeframe", "diagnosis", "claim"}


def test_trials_are_named_from_their_own_source(tmp_path, monkeypatch):
    from backend.naming import strategy_name
    examples = [{"id": "reel", "title": "9/21 EMA crossover", "file": "b.pine", "format": "pine",
                 "source": '//@version=5\nstrategy("9/21 EMA Crossover", overlay=true)'}]
    _setup(tmp_path, monkeypatch, examples=examples)
    # a repo example: its manifest title wins over the script's own
    assert strategy_name('//@version=5\nstrategy("9/21 EMA Crossover", overlay=true)') == "9/21 EMA crossover"
    # any other Pine script: the title it gives itself, never "//@version=5"
    assert strategy_name("//@version=5\nstrategy(title='My breakout', overlay=true)\n") == "My breakout"
    assert strategy_name('//@version=6\nindicator("Squeeze")') == "Squeeze"
    # a library rule file, whatever coin it was filed on
    reg = json.loads((config.ROOT / "trials" / "library" / "registry.json").read_text())
    cand = reg["candidates"][1]
    assert strategy_name(json.dumps({**cand["strategy"], "asset": "SOLUSDT"})) == cand["name"]
    # nothing to go on: no invented label
    assert strategy_name("Buy when it looks strong") is None and strategy_name('{"x": 1}') is None
    # the docket's list carries it
    _trial("named", _v2("NO_BETTER_THAN_PLACEBO", "No signal"),
           source='//@version=5\nstrategy("9/21 EMA Crossover", overlay=true)')
    assert store.list_trials(5)[0]["name"] == "9/21 EMA crossover"
