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
    assert set(body["runs"][0]) >= {"trial_id", "verdict", "name", "asset", "timeframe", "diagnosis", "claim",
                                    "figures", "exhibit"}
    assert body["claims"] == []
    assert body["totals"] == {"trials": 1, "approved": 1, "failed_safety": 0, "no_better_than_placebo": 0,
                              "untrialable": 0}


def _with_stats(rep: dict, *, rank=8, of=39, rnd=0.9922, hold=0.9141, sharpe=1.43123, total=0.4454,
                sharpes=(0.1, -0.2, 0.33333), nulls=(0.05, -0.1), gates=None) -> dict:
    rep["stats"] = {"placebo_rank": rank, "of": of, "random_percentile": rnd,
                    "holdout_random_percentile": hold, "candidate_is_sharpe": sharpe}
    rep["candidate"] = {"is_sharpe": sharpe, "total_return": total}
    rep["placebo"] = {"sharpes": list(sharpes)}
    rep["random_null"] = {"sharpes": list(nulls)}
    rep["verdict"]["gates"] = gates or [
        {"id": "E1", "name": "Timing skill", "value": rnd, "threshold": 0.95, "unit": "percentile", "pass": True}]
    return rep


def test_runs_carry_their_stored_figures_exhibit_and_offending_line(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    rep = _with_stats(_v2("APPROVED", "Robust edge"), sharpes=(0.1, float("nan"), 0.333333, float("inf")))
    _trial("ok", rep, source='{"a": 1}')
    cheat = _v2("FAILED_SAFETY", "Caught reading the future")
    cheat["safety"] = {"pass": False, "first_diff": {"line": 2, "rule": "same_bar_fill",
                                                     "reason": "fills at the signal bar"}}
    _trial("cheat", cheat, source="import pandas\n    returns = signal * close.pct_change()   \nx = 1")
    runs = {r["verdict"]: r for r in sc.showcase()}
    f = runs["APPROVED"]["figures"]
    assert (f["rank"], f["of"], f["random_pct"], f["holdout_pct"], f["is_sharpe"]) == (8, 39, 0.9922, 0.9141, 1.431)
    assert f["net_total_return_pct"] == 44.54
    assert f["gates"] == [{"id": "E1", "name": "Timing skill", "value": 0.9922, "threshold": 0.95,
                           "unit": "percentile", "pass": True}]
    # the real distribution, rounded; non-finite values never reach the page
    assert runs["APPROVED"]["exhibit"] == {"sharpes": [0.1, 0.333], "nulls": [0.05, -0.1], "candidate": 1.431}
    safety = runs["FAILED_SAFETY"]["figures"]["safety"]
    assert safety == {"rule": "same_bar_fill", "line": 2, "reason": "fills at the signal bar",
                      "code": "    returns = signal * close.pct_change()"}
    # no statistics were run on a strategy that failed safety: no exhibit, no rank
    assert runs["FAILED_SAFETY"]["exhibit"] is None and "rank" not in runs["FAILED_SAFETY"]["figures"]


def test_claims_one_row_per_strategy_newest_run_in_manifest_order(tmp_path, monkeypatch):
    examples = [
        {"id": "ema", "title": "9/21 EMA crossover", "file": "a.pine", "format": "pine", "source": "rule A"},
        {"id": "macd", "title": "MACD + 200 EMA, best of 4", "file": "b.pine", "format": "pine", "source": "rule B"},
    ]
    _setup(tmp_path, monkeypatch, examples=examples)
    ret = {"metric": "total_return_pct", "value": 44.54, "note": "a reel"}
    pf = {"metric": "profit_factor", "value": 1.13, "note": "a reel", "declared_tries": 4}
    _trial("macd", _with_stats(_v2("NO_BETTER_THAN_PLACEBO", "Luck after selection", claim=pf)), source="rule B",
           created="2026-12-19T00:00:00Z")
    _trial("ema_old", _with_stats(_v2("NO_BETTER_THAN_PLACEBO", "No signal", claim=ret)), source="rule A",
           created="2026-12-17T00:00:00Z")
    _trial("ema_new", _with_stats(_v2("NO_BETTER_THAN_PLACEBO", "No signal", claim=ret), total=-0.9233),
           source="rule A", created="2026-12-18T00:00:00Z")
    # no claim: never a claim row
    _trial("plain", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"z": 1}', created="2026-12-19T01:00:00Z")
    claims = sc.home()["claims"]
    assert [c["trial_id"] for c in claims] == ["ema_new", "macd"]
    assert claims[0]["name"] == "9/21 EMA crossover" and claims[0]["diagnosis"] == "No signal"
    # the measured equivalent only for the metric the report stores (total return), never invented
    assert claims[0]["net_total_return_pct"] == -92.33 and claims[1]["net_total_return_pct"] is None
    assert claims[1]["claim"] == {"metric": "profit_factor", "value": 1.13, "note": "a reel", "declared_tries": 4}


def test_ledger_totals_match_the_scoreboard(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    _trial("a", _v2("APPROVED", "Robust edge"), source='{"a": 1}')
    _trial("n1", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"a": 2}')
    _trial("n2", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"a": 3}')
    _trial("s", _v2("FAILED_SAFETY", "Caught reading the future"), source='{"a": 4}')
    _trial("priv", _v2("APPROVED", "Robust edge"), source='{"a": 5}', public=False)
    # a row whose verdict column was never written falls back to the report, then to Untrialable
    _trial("nullv", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"a": 6}')
    _trial("emptyv", {"stats": {}}, source='{"a": 7}')
    c = store._conn()
    c.execute("UPDATE trials SET verdict=NULL WHERE id='nullv'")
    c.execute("UPDATE trials SET verdict='' WHERE id='emptyv'")
    c.commit()
    c.close()
    store.create_trial("running", {"source": "x", "format": "dsl", "asset": "BTCUSDT", "timeframe": "1h",
                                   "public": True})
    totals = store.ledger_totals()
    assert totals == store.scoreboard()["totals"]
    assert totals == {"trials": 6, "approved": 1, "failed_safety": 1, "no_better_than_placebo": 3,
                      "untrialable": 1}


def test_home_is_cached_until_a_trial_finishes(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    _trial("first", _v2("APPROVED", "Robust edge"), source='{"a": 1}')
    one = sc.home()
    assert sc.home() is one  # nothing finished in between: the same object, no re-parse
    _trial("second", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"a": 2}')
    two = sc.home()
    assert two is not one and [r["trial_id"] for r in two["runs"]] == ["first", "second"]
    assert two["totals"]["trials"] == 2


def test_served_page_carries_the_ledger_at_first_paint(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    _trial("a", _v2("APPROVED", "Robust edge"), source='{"a": 1}')
    _trial("n", _v2("NO_BETTER_THAN_PLACEBO", "No signal"), source='{"a": 2}')
    flags = app_mod._boot_flags()
    assert flags.startswith('<script>window.PLACEBO_LEDGER={"trials":2,"no_better":1,"approved":1,'
                            '"failed_safety":0};window.PLACEBO_HOSTED=')
    # the older flags keep their order; the recorded-run chips follow as a JSON list
    assert "window.PLACEBO_FEED=0;window.PLACEBO_RECORDED=[]</script>" in flags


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
