"""Ultra-fast vs standard serving: the live race, the benchmark summary, the router fix, and the
live pace events. No network: every model call is a stub. Temporary database throughout."""
import asyncio
import json

import pytest
from fastapi.testclient import TestClient

import backend.app as app_mod
from backend import config, speed, store
from backend.models import client as client_mod
from backend.models.client import ModelResult

ULTRA_SERVED = "deepseek-v4p1-flash-1214-ultrafast"
STD_SERVED = "deepseek-v4p1-flash-1214"


def fake_chat_factory(calls: list, fail: set | None = None):
    """Ultra lane: 0.4 s first token, 2000 tok/s. Standard: 0.5 s, 500 tok/s. `fail` holds (lane, i)
    pairs that come back refused by the plan cap, the way Fireworks reports it."""
    fail = fail or set()

    async def fake(model, messages, *, on_piece=None, client=None, **kw):
        lane = "ultra" if model == speed.LANES["ultra"]["model"] else "standard"
        i = int(messages[-1]["content"].split("Produce sibling #")[1].split(".")[0])
        calls.append((lane, i))
        await asyncio.sleep(0.005)
        if (lane, i) in fail:
            return ModelResult(role="race", model=model, status=429, total_ms=40.0,
                               error='{"error":{"code":"usage_limit_reached","message":"cap"}}')
        for piece in ('{"version":', '"1"}'):
            if on_piece:
                on_piece(piece, 1.0)
            await asyncio.sleep(0.002)
        ttft, rate = (400.0, 2000.0) if lane == "ultra" else (500.0, 500.0)
        out = 100
        return ModelResult(role="race", model=model, status=200, content='{"version":"1"}',
                           served_model=ULTRA_SERVED if lane == "ultra" else STD_SERVED,
                           output_tokens=out, ttft_ms=ttft, total_ms=ttft + out / rate * 1000)
    return fake


def frames(text: str) -> list[dict]:
    out = []
    for fr in text.split("\n\n"):
        if fr.startswith("data:"):
            out.append(json.loads(fr[5:].strip()))
    return out


@pytest.fixture
def api(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DB_PATH", tmp_path / "t.sqlite")
    monkeypatch.setattr(config, "FORWARD_LOOP_ENABLED", False)
    monkeypatch.setattr(config, "HOSTED", False)
    monkeypatch.setattr(speed, "BENCH_PATH", tmp_path / "bench.json")
    speed._race_starts.clear()
    speed._speed_cache["body"] = None
    speed._benchmark_cached.cache_clear()
    app_mod.LIMITER.reset()
    calls: list = []
    monkeypatch.setattr(speed, "chat_on", fake_chat_factory(calls))
    with TestClient(app_mod.app) as c:
        yield c, calls, monkeypatch
    speed._race_starts.clear()
    app_mod.LIMITER.reset()


def test_race_streams_both_lanes_and_records_a_replay(api):
    c, calls, _ = api
    r = c.post("/api/race", json={"strategy_id": "ema20_100"})
    assert r.status_code == 200
    evs = frames(r.text)
    assert evs[0]["type"] == "start" and evs[-1]["type"] == "done"
    assert set(evs[0]["lanes"]) == {"ultra", "standard"}
    cells = [e for e in evs if e["type"] == "cell"]
    assert len(cells) == 2 * speed.RACE_CELLS
    assert sorted(calls) == sorted((lane, i) for lane in ("ultra", "standard") for i in range(1, speed.RACE_CELLS + 1))
    # every request in a cell lane is identical across lanes: same prompt index on both sides
    texts = [e for e in evs if e["type"] == "text"]
    assert texts and all(set(e["chunks"]) <= {str(i) for i in range(1, speed.RACE_CELLS + 1)} for e in texts)
    done = evs[-1]
    assert done["first"] == "ultra"
    assert done["decode_x"] == 4.0  # 2000 vs 500 tok/s
    assert done["lanes"]["ultra"]["served_models"] == [ULTRA_SERVED]
    assert done["cap_reached"] is False
    # stored with its events, so the page can replay it
    sp = c.get("/api/speed").json()
    assert sp["races"]["count"] == 1 and sp["races"]["ultra_first"] == 1
    rid = sp["races"]["last"]["id"]
    rep = c.get(f"/api/race/{rid}").json()
    assert [e["type"] for e in rep["events"]].count("cell") == 2 * speed.RACE_CELLS
    assert store.daily_output_tokens() == 100 * 2 * speed.RACE_CELLS


def test_race_history_lists_newest_first(api):
    c, _, _ = api
    for sid in ("ema20_100", "tsmom28"):
        assert c.post("/api/race", json={"strategy_id": sid}).status_code == 200
    races = c.get("/api/races?limit=5").json()["races"]
    assert [r["strategy_id"] for r in races] == ["tsmom28", "ema20_100"]
    assert all("events" not in r for r in races)


def test_race_refused_cell_is_reported_not_retried(api):
    c, calls, mp = api
    calls2: list = []
    mp.setattr(speed, "chat_on", fake_chat_factory(calls2, fail={("standard", 2)}))
    evs = frames(c.post("/api/race", json={"strategy_id": "ema20_100"}).text)
    assert len(calls2) == 2 * speed.RACE_CELLS  # no re-send
    bad = [e for e in evs if e["type"] == "cell" and e["status"] != 200]
    assert len(bad) == 1 and bad[0]["why"] == "plan usage cap"
    done = evs[-1]
    assert done["cap_reached"] is True and done["first"] is None and done["wall_x"] is None
    # an unfinished race is kept but not counted as a finished one
    sp = c.get("/api/speed").json()
    assert sp["races"]["count"] == 0 and sp["races"]["unfinished"] == 1


def test_race_guards(api):
    c, _, mp = api
    assert c.post("/api/race", json={"strategy_id": "not-in-library"}).status_code == 422
    mp.setattr(speed._race_lock, "locked", lambda: True)
    r = c.post("/api/race", json={"strategy_id": "ema20_100"})
    assert r.status_code == 429 and "running" in r.json()["detail"]
    mp.undo()


def test_race_budget_and_token_cap(api):
    c, _, mp = api
    mp.setattr(speed, "RACE_BUDGET", 1)
    assert c.post("/api/race", json={"strategy_id": "tsmom28"}).status_code == 200
    r = c.post("/api/race", json={"strategy_id": "tsmom28"})
    assert r.status_code == 429 and "at most 1 races" in r.json()["detail"]
    assert c.get("/api/speed").json()["race"]["budget"]["left"] == 0
    speed._race_starts.clear()
    mp.setattr(config, "DAILY_OUTPUT_TOKEN_CAP", 0)
    r = c.post("/api/race", json={"strategy_id": "tsmom28"})
    assert r.status_code == 429 and "budget" in r.json()["detail"]


def test_hosted_race_limit_per_visitor(api):
    c, _, mp = api
    mp.setattr(config, "HOSTED", True)
    for _ in range(app_mod.HOSTED_LIMITS["race"]):
        assert c.post("/api/race", json={"strategy_id": "boll20"}).status_code == 200
    r = c.post("/api/race", json={"strategy_id": "boll20"})
    assert r.status_code == 429 and "speed races per visitor" in r.json()["detail"]
    assert c.get("/api/speed").json()["race"]["per_hour"] == app_mod.HOSTED_LIMITS["race"]


def _bench(tmp_path, fail_repeat: int | None = None) -> dict:
    calls = []
    for lane, (ttft, rate) in (("ultra", (400, 2000)), ("standard", (500, 500))):
        for rep in (1, 2, 3):
            for i in range(1, 9):
                row = {"lane": lane, "repeat": rep, "i": i, "start_ms": (i - 1) // 4 * 600.0,
                       "ttft_ms": ttft, "total_ms": ttft + 100 / rate * 1000, "output_tokens": 100,
                       "prompt_tokens": 5000, "cached_tokens": 4800, "served_model": "x", "status": 200,
                       "error": None}
                if fail_repeat == rep and lane == "standard" and i > 6:
                    row.update(status=429, ttft_ms=None, total_ms=30.0, output_tokens=0,
                               error='{"error":{"code":"usage_limit_reached"}}')
                calls.append(row)
    return {"meta": {"lanes": {k: v["model"] for k, v in speed.LANES.items()}}, "calls": calls}


def test_benchmark_summary_headline_only_when_every_registered_run_completed(api, tmp_path):
    c, _, _ = api
    speed.BENCH_PATH.write_text(json.dumps(_bench(tmp_path)))
    b = c.get("/api/speed").json()["benchmark"]
    assert b["outcome"]["headline_measured"] is True
    u, s = b["lanes"]["ultra"], b["lanes"]["standard"]
    assert u["wall_median_ms"] == 600 + 450 and s["wall_median_ms"] == 600 + 700
    assert b["headline"]["wall_x"] == round(1300 / 1050, 3)
    assert b["headline"]["decode_x"] == 4.0
    assert len(u["timeline"]["e"]) == 8 and u["timeline"]["complete"] is True

    speed._speed_cache["body"] = None
    speed._benchmark_cached.cache_clear()
    speed.BENCH_PATH.write_text(json.dumps(_bench(tmp_path, fail_repeat=2)))
    b = c.get("/api/speed").json()["benchmark"]
    assert b["outcome"]["headline_measured"] is False
    assert b["outcome"]["unanswered"] == {"plan usage cap": 2}
    assert b["headline"]["wall_x"] is None  # not measured as registered: no wall-time claim
    assert b["headline"]["decode_x"] == 4.0  # answered calls still measured
    assert b["lanes"]["standard"]["complete_runs"] == 2


def test_speed_without_benchmark_file(api):
    c, _, _ = api
    body = c.get("/api/speed").json()
    assert body["benchmark"] is None
    assert body["race"]["cells"] == speed.RACE_CELLS
    assert [s["id"] for s in body["race"]["strategies"]] == list(speed.RACE_STRATEGIES)


def test_production_speeds_split_by_served_model(api):
    c, _, _ = api
    store.init_db()
    import sqlite3
    con = sqlite3.connect(config.DB_PATH)
    for sm, ttft, total in ((ULTRA_SERVED, 1000, 1100), (ULTRA_SERVED, 1200, 1300), (STD_SERVED, 2000, 2400)):
        con.execute("INSERT INTO run_log (trial_id, phase, role, model, served_model, status, prompt_tokens, "
                    "output_tokens, cached_tokens, ttft_ms, total_ms, cost_usd, reroutes, error) "
                    "VALUES ('t1','placebo','ultra','auto',?, '200', 5000, 200, 0, ?, ?, 0, 0, NULL)",
                    (sm, ttft, total))
    con.commit()
    con.close()
    prod = {p["served_model"]: p for p in c.get("/api/speed").json()["production"]}
    assert prod[ULTRA_SERVED]["ultra"] is True and prod[ULTRA_SERVED]["calls"] == 2
    assert prod[ULTRA_SERVED]["decode_median_tok_s"] == 2000.0
    assert prod[STD_SERVED]["ultra"] is False and prod[STD_SERVED]["decode_median_tok_s"] == 500.0


@pytest.mark.asyncio
async def test_router_fix_resends_a_standard_served_reply(monkeypatch):
    served = [STD_SERVED, ULTRA_SERVED]

    async def fake_stream(client, model, messages, max_tokens, temperature, response_format, extra_body,
                          on_piece=None):
        return ModelResult(role="ultra", model=model, status=200, content="{}", served_model=served.pop(0))

    monkeypatch.setattr(client_mod, "_stream_once", fake_stream)
    before = dict(client_mod.ROUTER_STATS)
    res = await client_mod.ultra_chat([{"role": "user", "content": "x"}], client=object())
    assert res.served_model == ULTRA_SERVED and res.reroutes == 1
    assert client_mod.ROUTER_STATS["served_other"] == before["served_other"] + 1
    assert client_mod.ROUTER_STATS["served_ultra"] == before["served_ultra"] + 1


def test_compute_speed_reports_router_fallback_apart():
    from backend.pipeline import _compute_speed
    log = [{"role": "ultra", "status": 200, "served_model": ULTRA_SERVED, "output_tokens": 100,
            "prompt_tokens": 1000, "ttft_ms": 1000.0, "total_ms": 1050.0},
           {"role": "ultra", "status": 200, "served_model": STD_SERVED, "output_tokens": 100,
            "prompt_tokens": 1000, "ttft_ms": 2000.0, "total_ms": 2200.0}]
    sp = _compute_speed(log, {"placebo": {"duration_ms": 2500.0}})
    assert sp["nexus"]["calls"] == 1 and sp["nexus"]["output_tokens"] == 100
    assert sp["nexus"]["per_stream_tok_s_median"] == 2000.0
    fb = sp["nexus"]["fallback"]
    assert fb["calls"] == 1 and fb["served_models"] == [STD_SERVED] and fb["per_stream_tok_s_median"] == 500.0


@pytest.mark.asyncio
async def test_generate_reports_progress_after_every_request():
    from backend.placebo.generate import generate_siblings
    from test_pipeline_mock import MANIFEST, STRATEGY, FakeUltra
    seen: list[dict] = []
    stats = await generate_siblings(STRATEGY, MANIFEST, n=12, batch_size=4, call_fn=FakeUltra(),
                                    extra_batches=0, min_distinct=1, on_progress=seen.append)
    assert [p["done"] for p in seen] == list(range(1, 13))
    assert all(p["decode_tok_s"] is None for p in seen[:7])  # no live rate from fewer than 8 answers
    assert all(p["planned"] == 12 for p in seen)
    assert seen[-1]["tokens"] == stats["output_tokens"] == 12 * 180
    assert seen[-1]["decode_tok_s"] == 1800  # 180 tokens over 100 ms
    assert seen[-1]["ttft_ms"] == 1200
    assert stats["decode_tok_s"] == 1800


@pytest.mark.asyncio
async def test_pipeline_throttles_placebo_progress_and_ends_with_a_final_event(monkeypatch):
    import test_pipeline_mock as tpm
    import data.loader as loader
    from backend.pipeline import PROGRESS_HZ, execute_trial
    df = tpm.synth_df()
    monkeypatch.setattr(loader, "load_klines", lambda a, tf: (df, {"asset": a, "timeframe": tf, "bars": len(df),
                                                                    "range_start": str(df.index[0]),
                                                                    "range_end": str(df.index[-1]),
                                                                    "gaps_found": 0, "dropped_ranges": 0,
                                                                    "dropped_bars": 0, "duplicates_dropped": 0}))
    events = []

    async def emit(t, p):
        events.append((t, p, asyncio.get_running_loop().time()))

    spec = {"trial_id": "t-pace", "source": json.dumps(tpm.STRATEGY), "format": "dsl", "asset": "BTCUSDT",
            "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5, "public": False, "seed": 42,
            "manifest": tpm.MANIFEST}
    await execute_trial(spec, emit, claude_fn=tpm.FakeClaude(), ultra_fn=tpm.FakeUltra(),
                        sandbox_fn=lambda *a, **k: [])
    prog = [(p, ts) for t, p, ts in events if t == "placebo_progress"]
    assert prog, "the look-alike phase reports its pace"
    assert prog[-1][0]["final"] is True and sum(1 for p, _ in prog if p["final"]) == 1
    assert prog[-1][0]["done"] >= 128 and prog[-1][0]["in_flight"] == 0
    non_final = [ts for p, ts in prog if not p["final"]]
    span = (non_final[-1] - non_final[0]) if len(non_final) > 1 else 0.0
    assert len(non_final) <= span * PROGRESS_HZ + 2
