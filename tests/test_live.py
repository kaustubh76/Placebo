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


def _feed_setup(monkeypatch, tmp_path, n_new: int = 3):
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "t.sqlite")
    hist = synth_df(300)
    monkeypatch.setattr(loader, "load_klines", lambda a, tf: (hist.copy(), {"asset": a, "timeframe": tf}))
    feed.init_tables()
    feed.reset_backoff()
    clock = {"t": 1000.0}
    monkeypatch.setattr(feed, "_clock", lambda: clock["t"])
    for k in ("fetches", "errors", "bars_added"):
        monkeypatch.setitem(feed.FEED_STATS, k, 0)
    monkeypatch.setitem(feed.FEED_STATS, "last_error", None)
    monkeypatch.setitem(feed.FEED_STATS, "last_ok", None)
    iv = feed.INTERVAL_MS["1h"]
    last = int(hist.index[-1].value // 1_000_000)
    return clock, iv, last + (n_new + 1) * iv + 10


@pytest.mark.asyncio
async def test_feed_names_each_endpoint_and_cools_down_banned_ones(monkeypatch, tmp_path):
    """A failure lists every endpoint's answer; 418/429 endpoints are not asked again during their
    cooldown; the market backs off; last_ok stays put until the feed is current again."""
    clock, iv, now = _feed_setup(monkeypatch, tmp_path)
    asked: list[str] = []
    mode = {"ok": False}

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.host)
        if mode["ok"] and request.url.host == "data-api.binance.vision":
            start = int(request.url.params["startTime"])
            return httpx.Response(200, json=[[t, "1", "2", "0.5", "1.5", "5", t + iv - 1]
                                             for t in range(start, now + iv, iv)])
        if request.url.host == "data-api.binance.vision":
            return httpx.Response(429, headers={"Retry-After": "120"})
        return httpx.Response(418)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        assert await feed.refresh("BTCUSDT", "1h", client=client, now_ms=now) == 0
        err = feed.FEED_STATS["last_error"]
        assert "data-api.binance.vision: HTTP 429" in err and "api.binance.com: HTTP 418" in err
        assert feed.FEED_STATS["errors"] == 1 and feed.FEED_STATS["last_ok"] is None
        assert set(feed.FEED_STATS["cooling"]) == {"data-api.binance.vision", "api.binance.com"}

        # inside the market's backoff (60 s): no request at all
        clock["t"] += 30
        assert await feed.refresh("BTCUSDT", "1h", client=client, now_ms=now) == 0
        assert asked == ["data-api.binance.vision", "api.binance.com"]

        # backoff over, both endpoints still cooling: still no request, and no new error counted
        clock["t"] += 60
        assert await feed.refresh("BTCUSDT", "1h", client=client, now_ms=now) == 0
        assert len(asked) == 2 and feed.FEED_STATS["errors"] == 1
        assert "cooling down" in feed.FEED_STATS["last_error"]

        # data-api's Retry-After (120 s) has passed; api.binance.com (418: 1 h) is still left alone
        clock["t"] += 300
        mode["ok"] = True
        added = await feed.refresh("BTCUSDT", "1h", client=client, now_ms=now)
    assert added == 3 and asked[2:] == ["data-api.binance.vision"]
    assert feed.FEED_STATS["last_ok"] is not None and ("BTCUSDT", "1h") not in feed._backoff
    feed.reset_backoff()


@pytest.mark.asyncio
async def test_feed_backoff_doubles_and_caps(monkeypatch, tmp_path):
    clock, iv, now = _feed_setup(monkeypatch, tmp_path)

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    waits = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        for _ in range(8):
            await feed.refresh("ETHUSDT", "1h", client=client, now_ms=now)
            fails, next_try = feed._backoff[("ETHUSDT", "1h")]
            waits.append(next_try - clock["t"])
            clock["t"] = next_try
    assert waits[:4] == [60, 120, 240, 480] and max(waits) == feed.BACKOFF_MAX_S
    assert "api.binance.com: ConnectError" in feed.FEED_STATS["last_error"]
    assert feed.FEED_STATS["cooling"] == {}  # connection errors are not bans
    feed.reset_backoff()


@pytest.mark.asyncio
async def test_feed_current_market_counts_as_ok(monkeypatch, tmp_path):
    """No bar due yet: nothing is fetched, and the feed is reported current."""
    _clock, iv, now = _feed_setup(monkeypatch, tmp_path, n_new=0)

    def handler(request: httpx.Request) -> httpx.Response:  # pragma: no cover - must not be called
        raise AssertionError("no request expected")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        assert await feed.refresh("SOLUSDT", "1h", client=client, now_ms=now - iv) == 0
    assert feed.FEED_STATS["fetches"] == 0 and feed.FEED_STATS["last_ok"] is not None
