"""On a hosted copy, claim checks that re-run a strategy count toward a per-visitor limit;
re-checks served from the cache (what-ifs, a second claim) do not."""
import json

import pytest

import backend.app as app_mod
import data.loader as loader
from backend import config, store
from test_claim import _dsl_report
from test_killers_api import client  # noqa: F401  (fixture: temp DB, no forward loop)
from test_pipeline_mock import STRATEGY, synth_df


@pytest.mark.asyncio
async def test_hosted_limit_counts_reruns_not_cached_checks(monkeypatch, client):  # noqa: F811
    df = synth_df()
    report = await _dsl_report(monkeypatch, df)
    for tid in ("t-host-a", "t-host-b"):
        store.create_trial(tid, {"source": json.dumps(STRATEGY), "format": "dsl", "asset": "BTCUSDT",
                                 "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5})
        store.finish_trial(tid, report)
    monkeypatch.setattr(loader, "load_klines", lambda a, tf: (df, {}))
    monkeypatch.setattr(config, "HOSTED", True)
    monkeypatch.setitem(app_mod.HOSTED_LIMITS, "claim", 1)
    app_mod.LIMITER.reset()
    app_mod._CLAIM_DECOMP.clear()
    assert client.post("/api/trials/t-host-a/claim", json={}).status_code == 200            # re-run: counted
    assert client.post("/api/trials/t-host-a/claim", json={"declared_tries": 9}).status_code == 200  # cached
    r = client.post("/api/trials/t-host-b/claim", json={})                                    # second re-run
    assert r.status_code == 429 and "claim checks" in r.json()["detail"]
    monkeypatch.setattr(config, "HOSTED", False)
    assert client.post("/api/trials/t-host-b/claim", json={}).status_code == 200            # local: no limit
