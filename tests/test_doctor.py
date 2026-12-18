"""Strategy Doctor: treatment generation, honest selection, change descriptions."""
import copy
import json
import re

import numpy as np
import pytest

import data.loader as loader
from backend.doctor import describe_change, run_doctor
from backend.models.client import ModelResult
from backend.pipeline import execute_trial
from tests.test_v2 import STRATEGY, _Claude, _Ultra, synth_df


class _DoctorUltra:
    def __init__(self):
        self.calls = 0

    async def __call__(self, messages, max_tokens=1800, temperature=0.9, response_format=None):
        self.calls += 1
        m = re.search(r"Treatment #(\d+)", messages[-1]["content"])
        i = int(m.group(1)) if m else self.calls
        s = copy.deepcopy(STRATEGY)
        if i % 3 == 0:
            s["exit"] = {"any": [{"all": [{"cmp": "<", "a": "f1", "b": "f2"}, {"min_hold_bars": 5 + i}]},
                                 {"stop_loss_pct": 5}]}
        elif i % 3 == 1:
            s["features"].append({"id": "f3", "op": "sma", "src": "close", "window": 150 + i})
            s["entry"] = {"all": [{"cmp": ">", "a": "f1", "b": "f2"}, {"cmp": ">", "a": "close", "b": "f3"}]}
        else:
            s["features"][0]["window"] = 20 + i
        return ModelResult(role="ultra", model="auto", status=200,
                           served_model="deepseek-v4p1-flash-1214-ultrafast", content=json.dumps(s),
                           prompt_tokens=900, output_tokens=200, cached_tokens=800, ttft_ms=700,
                           total_ms=900)


def test_describe_change():
    s = copy.deepcopy(STRATEGY)
    s["features"].append({"id": "f3", "op": "sma", "src": "close", "window": 200})
    s["entry"] = {"all": [STRATEGY["entry"], {"cmp": ">", "a": "close", "b": "f3"}]}
    s["exit"] = {"any": [STRATEGY["exit"]["any"][0], {"trailing_stop_pct": 8}]}
    d = describe_change(STRATEGY, s)
    assert "+sma" in d and "entry rule changed" in d
    assert "exit +trailing_stop_pct 8" in d and "exit -stop_loss_pct 5" in d


@pytest.mark.asyncio
async def test_doctor_selection_protocol(monkeypatch):
    df = synth_df(4000)
    fake_load = lambda asset, tf: (df, {"asset": asset, "timeframe": tf, "bars": len(df),  # noqa: E731
                                        "range_start": str(df.index[0]), "range_end": str(df.index[-1])})
    monkeypatch.setattr(loader, "load_klines", fake_load)

    async def emit_t(t, p):
        pass

    rep = await execute_trial({"trial_id": "t-doc", "source": json.dumps(STRATEGY), "format": "dsl",
                               "asset": "BTCUSDT", "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5,
                               "seed": 42}, emit_t, claude_fn=_Claude(), ultra_fn=_Ultra(),
                              sandbox_fn=lambda *a, **k: [])
    events = []

    async def emit(t, p):
        events.append((t, p))

    res = await run_doctor(rep, emit, ultra_fn=_DoctorUltra(), n=12, load_fn=fake_load,
                           lineage={"tries_before": 5})
    types = [t for t, _ in events]
    assert types[-1] == "doctor_done"
    assert types.count("treatment_scored") == res["n_scored"] > 0
    assert res["counts"]["requested"] == 12
    assert res["ledger"]["tries_added"] == res["n_scored"]
    finalists = [t for t in res["treatments"] if t.get("finalist")]
    assert len(finalists) <= 5
    for t in finalists:
        assert t["train_trades"] >= 20 and t["val_pct"] is not None
    if res["winner"]:
        w = res["winner"]
        assert w["val_pct"] >= 0.5 and "holdout_sharpe" in w and w["n_trials"] >= res["n_scored"] + 5
        assert res["ledger"]["holdout_looks_added"] == 1
        assert w["strategy"]["asset"] == "BTCUSDT"
    else:
        assert res["outcome"] == "no_survivor" and res["ledger"]["holdout_looks_added"] == 0
    assert res["baseline"]["train_trades"] > 0
    assert res["speed"]["nexus"]["calls"] == 12
