"""'If I invest $X' calculator, live feed parsing/refresh (mocked HTTP), paper forward trials."""
import json

import httpx
import numpy as np
import pandas as pd
import pytest

import data.loader as loader
from backend import config
from backend.live import feed, forward
from backend.stats.dosage import dosage
from tests.test_v2 import STRATEGY, synth_df


def test_dosage_scenarios_and_sizing():
    rng = np.random.default_rng(0)
    r = rng.normal(0.002, 0.03, 1500)          # positive drift, volatile
    u = rng.normal(0.001, 0.04, 1500)
    out = dosage(r, u, 10_000, 90, 15.0, seed=1, n_paths=800)
    sc = out["scenarios"]
    assert sc["edge_holds"]["p_loss"] < sc["edge_is_luck"]["p_loss"]
    assert sc["edge_holds"]["final_p95"] > sc["edge_holds"]["final_p5"]
    assert 0 < out["size_for_limit"] < 1
    assert out["at_size"]["max_dd_1_in_20"] >= -0.15 - 0.01
    assert len(sc["edge_holds"]["fan"]["p50"]) == len(sc["edge_holds"]["fan"]["day"])


def test_parse_klines_keeps_closed_bars_only():
    iv = 3_600_000
    rows = [[0, "1", "2", "0.5", "1.5", "10", iv - 1], [iv, "1", "2", "0.5", "1.5", "10", 2 * iv - 1]]
    bars = feed.parse_klines(rows, now_ms=2 * iv - 10, interval_ms=iv)
    assert len(bars) == 1 and bars[0][0] == 0 and bars[0][4] == 1.5


@pytest.mark.asyncio
async def test_refresh_and_load_with_live(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "t.sqlite")
    hist = synth_df(500)
    monkeypatch.setattr(loader, "load_klines", lambda a, tf: (hist.copy(), {"asset": a, "timeframe": tf}))
    feed.init_tables()
    iv = feed.INTERVAL_MS["1h"]
    last = int(hist.index[-1].value // 1_000_000)
    now = last + 5 * iv + 10  # 4 more bars have closed (the 5th is still forming)

    def handler(request: httpx.Request) -> httpx.Response:
        start = int(request.url.params["startTime"])
        rows = [[t, "100", "101", "99", "100.5", "5", t + iv - 1] for t in range(start, now + iv, iv)]
        return httpx.Response(200, json=rows)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        added = await feed.refresh("BTCUSDT", "1h", client=client, now_ms=now)
        again = await feed.refresh("BTCUSDT", "1h", client=client, now_ms=now)
    assert added == 4 and again == 0
    df, info = feed.load_with_live("BTCUSDT", "1h")
    assert len(df) == len(hist) + 4 and info["live_bars"] == 4


def test_forward_snapshot_is_causal_and_consistent():
    df = synth_df(2600, drift=0.0004)
    start = df.index[2000]
    run = {"id": "fw1", "asset": "BTCUSDT", "timeframe": "1h", "strategy_json": json.dumps(STRATEGY),
           "fee_bps": 10, "slippage_bps": 5, "start_ts": str(start)}
    full = forward.compute_snapshot(run, df=df)
    assert full["bars_forward"] == 599
    part = forward.compute_snapshot(run, df=df.iloc[:2301])
    assert part["bars_forward"] == 300
    # forward equity up to bar 2300 must not depend on later bars (no look-ahead)
    t_part = part["curve"]["t"][-1]
    i_full = full["curve"]["t"].index(t_part) if t_part in full["curve"]["t"] else None
    if i_full is not None:
        assert part["curve"]["strategy"][-1] == pytest.approx(full["curve"]["strategy"][i_full], abs=1e-4)
    assert full["status"] in ("WITHIN EXPECTATIONS", "DRIFT ALERT", "AHEAD OF BACKTEST", "TOO EARLY")
    assert full["band"] is not None and len(full["band"]["p50"]) == len(full["band"]["day"])
    assert full["position"] in ("LONG", "FLAT")
    waiting = forward.compute_snapshot({**run, "start_ts": str(df.index[-1])}, df=df)
    assert waiting["status"] == "WAITING"
