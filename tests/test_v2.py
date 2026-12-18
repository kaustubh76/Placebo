"""Protocol v2: fixed random-timing arm, edge diagnostics, verdict/diagnosis table, findings,
strategy-language trials and the honest iteration ledger."""
import json
import re

import numpy as np
import pandas as pd
import pytest

import data.loader as loader
from backend import config
from backend.dsl.compile import validate_strategy
from backend.dsl.manifest import auto_manifest
from backend.engine.backtest import backtest, slice_returns, split_index
from backend.findings import build_findings, ungrounded_numbers
from backend.models.client import ModelResult
from backend.pipeline import execute_trial, native_strategy
from backend.stats import edge as edge_mod
from backend.stats.dsr import deflated_sharpe
from backend.stats.random_null import (NullBank, batch_daily_returns, generate_random_signals)
from backend.stats.rank import nonannual_sharpe
from backend.verdict import decide, decide_v2


def synth_df(n=3000, seed=7, drift=0.0002, freq="1h"):
    rng = np.random.default_rng(seed)
    idx = pd.date_range("2022-01-01", periods=n, freq=freq, tz="UTC")
    close = 100 * np.exp(np.cumsum(rng.normal(drift, 0.01, n)))
    open_ = np.roll(close, 1) * (1 + rng.normal(0, 0.001, n))
    open_[0] = close[0]
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.002, n)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.002, n)))
    return pd.DataFrame({"open": open_, "high": high, "low": low, "close": close,
                         "volume": rng.uniform(1, 10, n)}, index=idx)


# ----------------------------------------------------------------------------- random-timing arm
def test_random_null_holds_position_and_matches_exposure():
    rng = np.random.default_rng(0)
    n, tc, hold = 20000, 200, 30
    sig = generate_random_signals(n, tc, hold, rng)
    # v1 bug: only entry bars were 1 -> exposure ~ tc/n. v2: held -> ~ tc*hold/n
    assert sig.mean() > 0.6 * tc * hold / n
    runs = np.diff(np.r_[0, sig, 0])
    starts, ends = np.flatnonzero(runs == 1), np.flatnonzero(runs == -1)
    lengths = ends - starts
    assert len(lengths) > 0.8 * tc
    assert 0.7 * hold < lengths.mean() < 1.3 * hold


@pytest.mark.parametrize("frac", [1.0, 0.5])
def test_nullbank_fast_path_equals_engine(frac):
    df = synth_df()
    bank = NullBank(df, 10, 5, 42, fraction=frac)
    for tc, hold in [(40, 25), (300, 3), (5, 5000)]:
        net, gross = bank.sharpes(tc, hold, 4, 9, gross_too=True)
        sigs = bank.signals(tc, hold, 4, 9)
        for i in range(4):
            r = backtest(df, sigs[i], 10, 5, fraction=frac)
            g = backtest(df, sigs[i], 0, 0, fraction=frac)
            assert nonannual_sharpe(r.daily_returns) == pytest.approx(net[i], abs=1e-9)
            assert nonannual_sharpe(g.daily_returns) == pytest.approx(gross[i], abs=1e-9)


def test_batch_daily_returns_equals_engine():
    df = synth_df(1500)
    bank = NullBank(df, 10, 5, 1)
    sigs = bank.signals(50, 10, 3, 2)
    net, _ = batch_daily_returns(bank.opens, bank.closes, sigs, bank.day_end, 10, 5)
    for i in range(3):
        assert np.allclose(net[i], backtest(df, sigs[i], 10, 5).daily_returns.to_numpy(), atol=1e-12)


# ----------------------------------------------------------------------------- data gap policy
def test_loader_keeps_small_gaps_and_splits_large_ones():
    idx = pd.date_range("2024-01-01", periods=400, freq="1h", tz="UTC")
    raw = pd.DataFrame({"timestamp": idx, "open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0,
                        "volume": 1.0})
    small = raw.drop(index=[50, 51, 52])          # 3 missing bars -> kept
    df, info = loader.clean_klines(small.copy(), "1h")
    assert len(df) == 397 and info["missing_bars"] == 3 and info["dropped_ranges"] == 0
    big = raw.drop(index=list(range(100, 140)))   # 40 missing bars -> split, keep the larger part
    df2, info2 = loader.clean_klines(big.copy(), "1h")
    assert info2["dropped_ranges"] == 1 and len(df2) == 260


# ----------------------------------------------------------------------------- DSR honest N
def test_dsr_n_trials_raises_the_bar():
    rng = np.random.default_rng(3)
    rets = rng.normal(0.001, 0.01, 800)
    sibs = rng.normal(0.02, 0.02, 64)
    a = deflated_sharpe(0.1, sibs, rets)
    b = deflated_sharpe(0.1, sibs, rets, n_trials=500)
    assert b["N"] == 500 and a["N"] == 64
    assert b["dsr"] < a["dsr"]


# ----------------------------------------------------------------------------- verdict v2 table
BASE = {"random_pct": 0.97, "gross_random_pct": 0.98, "gross_is_sharpe": 1.2, "dsr": 0.97,
        "n_trials": 120, "holdout_random_pct": 0.7, "holdout_trades": 12, "is_trades": 80,
        "family_skill": 0.6, "placebo_pct": 0.6, "rank": 50, "of": 121, "n_siblings": 120,
        "is_sharpe": 1.1, "holdout_sharpe": 0.4, "bh_holdout_sharpe": -0.3, "exposure": 0.4,
        "breakeven_bps_per_side": 40.0, "assumed_bps_per_side": 15.0, "trades_per_year": 20.0,
        "top3_share_of_net": 0.3, "n_lookalikes": 100}


@pytest.mark.parametrize("patch,code,diag", [
    ({}, "APPROVED", "ROBUST_EDGE"),
    ({"family_skill": 0.1, "placebo_pct": 0.97}, "APPROVED", "SPECIFIC_EDGE"),
    ({"random_pct": 0.7, "gross_random_pct": 0.97}, "NO_BETTER_THAN_PLACEBO", "COSTS_ATE_EDGE"),
    ({"random_pct": 0.7, "gross_random_pct": 0.8}, "NO_BETTER_THAN_PLACEBO", "MARKET_RIDE"),
    ({"random_pct": 0.3, "gross_random_pct": 0.3, "is_sharpe": -0.5}, "NO_BETTER_THAN_PLACEBO", "NO_SIGNAL"),
    ({"is_sharpe": -0.4, "gross_is_sharpe": 0.8, "dsr": 0.0}, "NO_BETTER_THAN_PLACEBO", "COSTS_ATE_EDGE"),
    ({"is_sharpe": -0.4, "gross_is_sharpe": -0.1, "dsr": 0.0}, "NO_BETTER_THAN_PLACEBO", "LOSES_MONEY"),
    ({"is_trades": 12}, "NO_BETTER_THAN_PLACEBO", "THIN_EVIDENCE"),
    ({"dsr": 0.5}, "NO_BETTER_THAN_PLACEBO", "NOT_SIGNIFICANT"),
    ({"holdout_random_pct": 0.3}, "NO_BETTER_THAN_PLACEBO", "DIED_OUT_OF_SAMPLE"),
    ({"holdout_trades": 1}, "NO_BETTER_THAN_PLACEBO", "THIN_EVIDENCE"),
    ({"family_skill": 0.2, "placebo_pct": 0.5}, "NO_BETTER_THAN_PLACEBO", "FRAGILE_PEAK"),
    ({"n_lookalikes": 5}, "NO_BETTER_THAN_PLACEBO", "THIN_PLACEBO"),
    ({"n_lookalikes": 30}, "APPROVED", "ROBUST_EDGE"),
    ({"n_lookalikes": 5, "is_trades": 12}, "NO_BETTER_THAN_PLACEBO", "THIN_EVIDENCE"),
    ({"n_lookalikes": 5, "dsr": 0.5}, "NO_BETTER_THAN_PLACEBO", "THIN_PLACEBO"),
])
def test_decide_v2_table(patch, code, diag):
    v = decide_v2({**BASE, **patch})
    assert v["code"] == code
    assert v["diagnosis"]["code"] == diag
    assert v["diagnosis"]["headline"]
    assert len(v["gates"]) == 6 and v["protocol"] >= 2


def test_gate_verdicts_carry_diagnosis():
    assert decide(safety_pass=False)["diagnosis"]["code"] == "FAILED_SAFETY"
    u = decide(untrialable_reason="x")
    assert u["code"] == "UNTRIALABLE" and u["diagnosis"]["code"] == "UNTRIALABLE"


# ----------------------------------------------------------------------------- edge diagnostics
def test_market_profile_buy_and_hold_has_beta_one():
    df = synth_df(4000)
    split = split_index(len(df))
    sig = np.ones(len(df), dtype=np.int8)
    res = backtest(df, sig, 0, 0)
    und = edge_mod.underlying_daily(df)
    m = edge_mod.market_profile(df, sig, split, res.daily_returns, und)
    assert m["is"]["beta"] == pytest.approx(1.0, abs=1e-6)
    assert abs(m["is"]["alpha_ann"]) < 1e-6


def test_breakeven_cost_zeroes_the_sharpe():
    df = synth_df(6000, drift=0.0006)
    split = split_index(len(df))
    rng = np.random.default_rng(5)
    sig = generate_random_signals(len(df), 120, 20, rng)
    net = backtest(df, sig, 10, 5)
    is_r, _ = slice_returns(net.daily_returns, df.index, split)
    bank = NullBank(df.iloc[:split], 0, 0, 1)
    gross_nulls, _ = bank.sharpes(100, 20, 32, 1)
    c = edge_mod.cost_profile(df, sig, split, 10, 5, "long_only", 1.0, is_r, gross_nulls, 100)
    if c["breakeven_status"] == "found":
        be = c["breakeven_bps_per_side"]
        sr = edge_mod.sharpe(backtest(df.iloc[:split], sig[:split], be, 0).daily_returns)
        assert abs(sr) < 0.02


def test_trade_stats_concentration():
    trades = [{"return_pct": x, "bars_held": 3} for x in [10, 8, 6, -1, -1, -1, -1, 0.5]]
    t = edge_mod.trade_stats(trades)
    assert t["n"] == 8 and t["top3_sum_pct"] == pytest.approx(24.0)
    assert t["top3_share_of_net"] == pytest.approx(24.0 / 20.5, abs=1e-3)
    assert t["net_without_top3_pct"] == pytest.approx(-3.5)


# ----------------------------------------------------------------------------- findings + grounding
def test_costs_finding_and_grounding_check():
    report = {
        "input": {"asset": "BTCUSDT"},
        "stats": {"dsr_detail": {"N": 100}, "placebo_percentile": 0.4, "placebo_rank": 60, "of": 101,
                  "holdout_sharpe": -1.0},
        "verdict": decide_v2({**BASE, "random_pct": 0.7, "gross_random_pct": 0.97}),
        "edge": {"costs": {"gross_is_sharpe": 0.82, "net_is_sharpe": -2.12, "breakeven_bps_per_side": 6.1,
                           "assumed_bps_per_side": 15.0, "trades_per_year": 142.0,
                           "breakeven_status": "found", "headroom_x": 0.41},
                 "market": {"exposure_is": 0.5}, "inert": {"is_trades": 995, "n_is": 256},
                 "trades": {"n": 995}},
    }
    f = build_findings(report)
    assert f[0]["id"] == "costs" and f[0]["severity"] == "critical"
    assert "6.1 bps" in f[0]["detail"] and "REDUCE_TURNOVER" in f[0]["rx"]
    src = json.dumps({"x": f[0]["detail"], "pct": 0.7012})
    assert ungrounded_numbers("Gross +0.82 became -2.12; break-even 6.1 bps; it beats 70%.", src) == []
    assert ungrounded_numbers("It earned 37.5% a year.", src) == [37.5]


# ----------------------------------------------------------------------------- strategy-language trials
STRATEGY = {
    "version": "1", "asset": "BTCUSDT", "timeframe": "1h", "direction": "long_only",
    "features": [{"id": "f1", "op": "sma", "src": "close", "window": 20},
                 {"id": "f2", "op": "sma", "src": "close", "window": 100}],
    "entry": {"cmp": ">", "a": "f1", "b": "f2"},
    "exit": {"any": [{"cmp": "<", "a": "f1", "b": "f2"}, {"stop_loss_pct": 5}]},
    "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
    "sizing": {"type": "fixed_fraction", "fraction": 1.0},
}


def test_auto_manifest_covers_windows_and_exits():
    m = auto_manifest(STRATEGY)
    paths = {c["path"] for c in m["choices"]}
    assert {"features.f1.window", "features.f2.window", "exit.any[1].stop_loss_pct"} <= paths
    out = native_strategy(json.dumps(STRATEGY), "BTCUSDT", "1h")
    assert out["ok"] and len(out["manifest"]["choices"]) >= 2
    bad = native_strategy('{"nope": 1}', "BTCUSDT", "1h")
    assert not bad["ok"]
    assert validate_strategy(STRATEGY) == []


class _Claude:
    async def __call__(self, system, user, max_tokens=2000, temperature=0.2):
        return ModelResult(role="claude", model="fake", status=200,
                           content="NO BETTER THAN PLACEBO. It earned 123.4% in 2031.",
                           prompt_tokens=10, output_tokens=12, total_ms=5)


class _Ultra:
    def __init__(self):
        self.calls = 0

    async def __call__(self, messages, max_tokens=1600, temperature=1.0, response_format=None):
        self.calls += 1
        m = re.search(r"sibling #(\d+)", messages[-1]["content"])
        idx = int(m.group(1)) if m else self.calls
        rng = np.random.default_rng(2000 + idx)
        s = json.loads(json.dumps(STRATEGY))
        s["features"][0]["window"] = int(rng.integers(10, 41))
        s["features"][1]["window"] = int(rng.integers(50, 201))
        s["exit"]["any"][1]["stop_loss_pct"] = round(float(rng.uniform(2.5, 10)), 2)
        return ModelResult(role="ultra", model="auto", status=200,
                           served_model="deepseek-v4p1-flash-1214-ultrafast", content=json.dumps(s),
                           prompt_tokens=800, output_tokens=180, cached_tokens=700, ttft_ms=900,
                           total_ms=1000)


@pytest.mark.asyncio
async def test_dsl_trial_v2_report_and_lineage(monkeypatch):
    df = synth_df(3000)
    monkeypatch.setattr(loader, "load_klines",
                        lambda asset, tf: (df, {"asset": asset, "timeframe": tf, "bars": len(df),
                                                "range_start": str(df.index[0]),
                                                "range_end": str(df.index[-1])}))
    events = []

    async def emit(t, p):
        events.append((t, p))

    spec = {"trial_id": "t-dsl", "source": json.dumps(STRATEGY), "format": "dsl", "asset": "BTCUSDT",
            "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5, "seed": 42,
            "lineage": {"id": "lin-1", "tries_before": 37, "holdout_looks_before": 2}}
    rep = await execute_trial(spec, emit, claude_fn=_Claude(), ultra_fn=_Ultra(),
                              sandbox_fn=lambda *a, **k: [])
    assert rep["input"]["format_detected"] == "dsl"
    assert rep["safety"]["by_construction"] is True
    assert rep["fidelity"]["native"] is True
    assert rep["verdict"]["protocol"] >= 2 and len(rep["verdict"]["gates"]) == 6
    assert rep["diagnosis"]["code"] and rep["findings"]
    assert rep["stats"]["n_trials"] == rep["placebo"]["n_distinct"] + 37
    assert any(f["id"] == "ledger" for f in rep["findings"])
    assert rep["random_null"]["n"] == 256 and "holdout" in rep["random_null"]
    assert len(rep["curves"]["blind"]["curves"]) >= 3
    assert rep["curves"]["blind"]["answer"] in {c["id"] for c in rep["curves"]["blind"]["curves"]}
    # the fake summary invents numbers -> grounding check falls back to the deterministic summary
    assert rep["explanation_check"]["used"] == "fallback"
    assert "123.4" not in rep["explanation"]
    phases = [p["phase"] for t, p in events if t == "phase_done"]
    assert "diagnose" in phases
