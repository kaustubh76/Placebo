"""Six backtest killers, the evidence fingerprint, and the API surface of the claim check."""
import copy
import json

import pytest
from fastapi.testclient import TestClient

import backend.app as app_mod
import data.loader as loader
from backend import config, store
from backend.claim import _f, derive, fingerprint, six_killers
from test_claim import _dsl_report
from test_pipeline_mock import STRATEGY, synth_df

V2 = {
    "input": {"asset": "BTCUSDT", "timeframe": "1d", "format_detected": "dsl", "fee_bps": 10, "slippage_bps": 5},
    "verdict": {"code": "NO_BETTER_THAN_PLACEBO", "gates": [
        {"id": "E1", "value": 0.97, "pass": True}, {"id": "E2", "value": 0.62, "pass": False},
        {"id": "E3", "value": 0.31, "pass": False}, {"id": "E4", "value": 80, "pass": True},
        {"id": "E5", "value": 0.4, "pass": False}, {"id": "E6", "value": 61, "pass": True}],
        "diagnosis": {"code": "NOT_SIGNIFICANT"}},
    "safety": {"pass": True, "by_construction": True},
    "stats": {"pbo": 0.61, "placebo_rank": 20, "of": 62, "dsr": 0.62, "n_trials": 61,
              "candidate_is_sharpe_nonannual": 0.03,
              "dsr_detail": {"dsr": 0.62, "T": 1800, "N": 61, "skew": 0.1, "kurt": 6.0, "v_sr": 4e-4}},
    "placebo": {"n_distinct": 61},
    "edge": {"family": {"rate": 0.4, "n": 61},
             "costs": {"assumed_bps_per_side": 15.0, "trades_per_year": 40.0, "gross_is_sharpe": 0.9,
                       "net_is_sharpe": 0.4, "breakeven_bps_per_side": 9.5, "breakeven_status": "found"},
             "years": {"best_year": 2021, "best_year_share_of_gains": 0.7, "years": 6},
             "regimes": {"trend": [{"regime": "uptrend", "strategy_ann_return": 0.3, "days": 900},
                                   {"regime": "downtrend", "strategy_ann_return": -0.12, "days": 700}]}},
    "ledger": {"holdout_looks_before": 0, "tries_before": 0},
}


def by_id(rows):
    return {r["id"]: r for r in rows}


def test_six_killers_v2_report():
    rows = six_killers(V2, [], None)
    assert [r["id"] for r in rows] == ["lookahead", "survivorship", "overfitting", "snooping", "costs", "regime"]
    k = by_id(rows)
    assert k["lookahead"]["status"] == "checked"
    assert k["survivorship"]["status"] == "not covered"
    assert k["overfitting"]["status"] == "flagged" and "0.61" in k["overfitting"]["detail"]
    assert k["snooping"]["status"] == "flagged" and "N = 61" in k["snooping"]["detail"]
    assert k["costs"]["status"] == "flagged" and "9.5 bps" in k["costs"]["detail"]
    assert k["regime"]["status"] == "flagged" and "2021" in k["regime"]["detail"]
    for r in rows:
        assert "None" not in r["detail"] and r["detail"].endswith(".")


def test_six_killers_gate_exit_and_legacy_reports():
    fs = {"verdict": {"code": "FAILED_SAFETY"}, "safety": {"pass": False, "first_diff": {"time": "2024-03-01"}}}
    k = by_id(six_killers(fs, [], None))
    assert k["lookahead"]["status"] == "flagged" and "2024-03-01" in k["lookahead"]["detail"]
    assert all(k[x]["status"] == "not covered" for x in ("overfitting", "snooping", "costs", "regime"))
    legacy = {"verdict": {"code": "NO_BETTER_THAN_PLACEBO"}, "input": {"fee_bps": 10, "slippage_bps": 5},
              "stats": {"pbo": 0.3, "placebo_rank": 3, "of": 100, "dsr": 0.4, "holdout_sharpe": -0.2,
                        "dsr_detail": {"N": 99}}}
    k = by_id(six_killers(legacy, [], None))
    assert k["costs"]["status"] == "partial" and "protocol v1" in k["costs"]["detail"]
    assert k["regime"]["status"] == "partial" and "N = 99" in k["snooping"]["detail"]
    pine_leak = [{"rule": "lookahead", "line": 4}]
    tr = dict(V2, safety={"pass": True, "note": "no executable original"})
    assert by_id(six_killers(tr, pine_leak, None))["lookahead"]["status"] == "flagged"


def test_number_format_never_rounds_onto_a_threshold():
    assert _f(0.9954, 2) == "0.99" and _f(0.9499, 2) == "0.94" and _f(0.95, 2) == "0.95"


def test_fingerprint_is_stable_and_covers_the_evidence():
    a = fingerprint(V2, "src")
    assert a == fingerprint(copy.deepcopy(V2), "src") and len(a["sha256"]) == 64 and a["short"] == a["sha256"][:12]
    assert fingerprint(V2, "src2")["sha256"] != a["sha256"]
    changed = copy.deepcopy(V2)
    changed["verdict"]["gates"][1]["value"] = 0.63
    assert fingerprint(changed, "src")["sha256"] != a["sha256"]
    claimed = copy.deepcopy(V2)
    claimed["input"]["claim"] = {"metric": "sharpe", "value": 3.0}          # a claim is not evidence
    assert fingerprint(claimed, "src")["sha256"] == a["sha256"]


def test_derive_never_raises():
    assert derive(None, None) is None and derive({}, "x") is None
    d = derive({"verdict": {"code": "UNTRIALABLE"}, "input": {"format_detected": "pine", "asset": "BTCUSDT",
                                                              "timeframe": "1h"}},
               'strategy("x", process_orders_on_close=true)')
    assert d["honest_n"] is None and {f["rule"] for f in d["source_flags"]} >= {"same_close_fill", "zero_costs"}
    assert len(d["killers"]) == 6


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "t.sqlite")
    monkeypatch.setattr(config, "FORWARD_LOOP_ENABLED", False)
    app_mod._DERIVED_CACHE.clear()
    app_mod._CLAIM_DECOMP.clear()
    with TestClient(app_mod.app) as c:
        yield c


def test_claim_spec_validation(client):
    bad = [{"metric": "sharpe"}, {"value": 3.0}, {"metric": "win_rate_pct", "value": 140},
           {"metric": "profit_factor", "value": -1}, {"metric": "cagr", "value": 1}, {"declared_tries": -1},
           {"note": "x" * 281}]
    for claim in bad:
        r = client.post("/api/trials", json={"source": "x", "asset": "BTCUSDT", "timeframe": "1h", "claim": claim})
        assert r.status_code == 422, claim
    assert client.post("/api/trials/nope/claim", json={}).status_code == 404


@pytest.mark.asyncio
async def test_report_derived_and_claim_endpoint_end_to_end(monkeypatch, client):
    df = synth_df()
    report = await _dsl_report(monkeypatch, df, {"metric": "sharpe", "value": 2.5, "note": "on gold, 5m"})
    store.create_trial("t-api", {"source": json.dumps(STRATEGY), "format": "dsl", "asset": "BTCUSDT",
                                 "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5})
    store.finish_trial("t-api", report)
    j = client.get("/api/trials/t-api").json()
    d = j["derived"]
    assert len(d["killers"]) == 6 and d["fingerprint"]["short"] in client.get(
        "/api/trials/t-api/preview.svg").text
    assert {m["label"] for m in d["transplant"]["mentioned"]} == {"gold", "5m"}
    assert d["honest_n"]["consistent"] is True
    calls = []
    monkeypatch.setattr(loader, "load_klines", lambda a, tf: (calls.append(1), (df, {}))[1])
    r = client.post("/api/trials/t-api/claim", json={"metric": "sharpe", "value": 2.5, "declared_tries": 10})
    assert r.status_code == 200
    out = r.json()
    assert out["available"] and out["claim"]["claimed"] == 2.5 and out["honest_n"]["what_if"]["declared_tries"] == 10
    r2 = client.post("/api/trials/t-api/claim", json={"declared_tries": 50}).json()   # cached data part
    assert r2["steps"] == out["steps"] and r2["claim"] is None and len(calls) == 1
    assert client.get("/api/trials/t-api").json()["report"] == json.loads(json.dumps(report, default=str))
