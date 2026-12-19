"""Claim on trial: decomposition, honest-N what-ifs, data-drift refusal, verdict invariance.

Offline: synthetic bars, fake models (the mocked pipeline's fakes), no klines, no keys.
"""
import copy
import json
import math

import numpy as np
import pandas as pd
import pytest

import data.loader as loader
from backend.claim import claim_check, decomposition, honest_n
from backend.engine.backtest import backtest, backtest_same_close
from backend.pipeline import execute_trial
from backend.stats.dsr import breakeven_n, deflated_sharpe, dsr_at
from backend.verdict import decide_v2, metrics_from_report
from test_pipeline_mock import MANIFEST, STRATEGY, FakeClaude, FakeUltra, synth_df


def _continuous(n=300, seed=3):
    """Bars whose open equals the previous close, as on a 24/7 exchange."""
    rng = np.random.default_rng(seed)
    close = 100 * np.exp(np.cumsum(rng.normal(0.0003, 0.01, n)))
    open_ = np.r_[close[0], close[:-1]]
    idx = pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC")
    return pd.DataFrame({"open": open_, "high": np.maximum(open_, close) * 1.001,
                         "low": np.minimum(open_, close) * 0.999, "close": close,
                         "volume": np.ones(n)}, index=idx)


def test_same_close_equals_next_open_when_bars_are_continuous():
    df = _continuous()
    rng = np.random.default_rng(1)
    sig = (rng.random(len(df)) > 0.6).astype(np.int8)
    a = backtest_same_close(df, sig, 0.0, 0.0)
    b = backtest(df, sig, 0.0, 0.0)
    assert np.allclose(a.equity, b.equity, rtol=1e-12, atol=0)
    # with costs the charge lands one bar earlier (at the signal close), same total
    a = backtest_same_close(df, sig, 10.0, 5.0)
    b = backtest(df, sig, 10.0, 5.0)
    assert a.total_return == pytest.approx(b.total_return, rel=1e-12)
    assert a.trade_count == b.trade_count


def test_same_close_books_the_gap_a_live_order_cannot_get():
    n = 20
    idx = pd.date_range("2024-01-01", periods=n, freq="1D", tz="UTC")
    close = np.full(n, 100.0)
    close[6:] = 110.0
    open_ = np.r_[100.0, close[:-1]]
    open_[6] = 110.0                       # the market gaps up overnight after the signal at bar 5
    df = pd.DataFrame({"open": open_, "high": np.maximum(open_, close), "low": np.minimum(open_, close),
                       "close": close, "volume": np.ones(n)}, index=idx)
    sig = np.zeros(n, dtype=np.int8)
    sig[5:] = 1
    assert backtest_same_close(df, sig).total_return == pytest.approx(0.10)
    assert backtest(df, sig, 0.0, 0.0).total_return == pytest.approx(0.0)


def test_dsr_at_matches_the_protocol_formula():
    rng = np.random.default_rng(5)
    r = rng.normal(0.002, 0.02, 800)
    sibs = rng.normal(0.03, 0.01, 60)
    sr = float(np.mean(r) / np.std(r, ddof=1))
    for n_trials in (None, 60, 500):
        d = deflated_sharpe(sr, sibs, r, n_trials=n_trials)
        assert dsr_at(sr, d["v_sr"], d["T"], d["skew"], d["kurt"], d["N"]) == pytest.approx(d["dsr"], abs=1e-12)


def test_breakeven_n_brackets_the_threshold():
    args = (0.07, 1e-4, 2000, 0.0, 3.0)
    be = breakeven_n(*args)
    assert be is not None and math.isfinite(be) and be > 2
    assert dsr_at(*args, be) >= 0.95 > dsr_at(*args, be + 1)
    curve = [dsr_at(*args, n) for n in (2, 8, 64, 512, 4096, 32768)]
    assert all(a >= b for a, b in zip(curve, curve[1:]))          # more tries, never easier
    assert breakeven_n(0.07, 0.0, 2000, 0.0, 3.0) == math.inf        # no spread: N cannot matter
    assert breakeven_n(0.001, 1e-4, 2000, 0.0, 3.0) is None          # fails even at N = 2


async def _dsl_report(monkeypatch, df, claim=None):
    info = {"asset": "BTCUSDT", "timeframe": "1h", "bars": len(df), "range_start": str(df.index[0]),
            "range_end": str(df.index[-1]), "gaps_found": 0, "dropped_ranges": 0, "dropped_bars": 0,
            "duplicates_dropped": 0}
    monkeypatch.setattr(loader, "load_klines", lambda asset, tf: (df, dict(info)))

    async def emit(_t, _p):
        return None

    spec = {"trial_id": "t-claim", "source": json.dumps(STRATEGY), "format": "dsl", "asset": "BTCUSDT",
            "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5, "public": False, "seed": 42,
            "parent_manifest": MANIFEST}
    if claim is not None:
        spec["claim"] = claim
    return await execute_trial(spec, emit, claude_fn=FakeClaude(), ultra_fn=FakeUltra())


@pytest.mark.asyncio
async def test_claim_check_reproduces_the_trial_and_never_touches_it(monkeypatch):
    df = synth_df()
    claim = {"metric": "total_return_pct", "value": 44.54, "note": "NIFTY 15m, 392 trades",
             "declared_tries": 4}
    report = await _dsl_report(monkeypatch, df, claim)
    assert report["input"]["claim"] == claim
    # the verdict is a pure function of the measured numbers: the claim cannot move it
    assert decide_v2(metrics_from_report(report)) == report["verdict"]
    frozen = copy.deepcopy(report)

    out = claim_check(report, df, json.dumps(STRATEGY), **claim)
    assert report == frozen
    assert out["available"] and out["consistency"]["ok"]
    steps = {s["id"]: s for s in out["steps"]}
    assert list(steps) == ["post_style", "next_open", "net", "intrabar"]      # STRATEGY has a stop
    assert steps["net"]["total_return_pct"] == pytest.approx(report["candidate"]["total_return"] * 100, abs=0.006)
    assert steps["net"]["trades"] == report["candidate"]["trade_count"]
    assert out["exit_semantics"]["applicable"] is True
    assert out["claim"]["claimed"] == 44.54
    assert out["claim"]["measured"]["net"] == steps["net"]["total_return_pct"]
    labels = {m["label"] for m in out["transplant"]["mentioned"]}
    assert {"NIFTY", "15m"} <= labels
    wi = out["honest_n"]["what_if"]
    assert wi["declared_tries"] == 4 and wi["n"] == report["stats"]["n_trials"] + 4
    assert out["honest_n"]["consistent"] is True
    assert out["honest_n"]["dsr"] == pytest.approx(report["stats"]["dsr"], abs=1e-4)


@pytest.mark.asyncio
async def test_claim_check_refuses_when_the_data_changed(monkeypatch):
    df = synth_df()
    report = await _dsl_report(monkeypatch, df)
    shorter = df.iloc[1:]
    out = decomposition(report, shorter)
    assert out == {"available": False, "reason": "data_changed", "detail": out["detail"]}
    assert "bars" in out["detail"]
    nudged = df.copy()
    nudged.loc[nudged.index[500:], ["open", "high", "low", "close"]] *= 1.01
    nudged.loc[nudged.index[1500:], ["open", "high", "low", "close"]] *= 0.97
    out = decomposition(report, nudged)
    assert out["available"] is False and out["reason"] == "data_changed"


@pytest.mark.asyncio
async def test_random_timing_benchmark_is_seeded_and_matched(monkeypatch):
    df = synth_df()
    report = await _dsl_report(monkeypatch, df)
    a = decomposition(report, df)
    b = decomposition(report, df)
    assert a["benchmarks"]["random_timing"] == b["benchmarks"]["random_timing"]
    rt = a["benchmarks"]["random_timing"]
    assert rt["n"] == 256 and rt["trade_count_matched"] == report["candidate"]["trade_count"]
    assert 0.0 <= rt["strategy_beats_share"] <= 1.0


def test_honest_n_marks_thin_lookalike_spreads_unreliable():
    report = {"stats": {"candidate_is_sharpe_nonannual": 0.07,
                        "dsr_detail": {"dsr": 0.99, "T": 2000, "N": 5, "skew": 0.0, "kurt": 3.0, "v_sr": 1e-6}},
              "placebo": {"n_distinct": 5}, "ledger": {"tries_before": 0}}
    report["stats"]["dsr_detail"]["dsr"] = dsr_at(0.07, 1e-6, 2000, 0.0, 3.0, 5)
    hn = honest_n(report, declared_tries=100)
    assert hn["reliable"] is False and "5 distinct look-alikes" in hn["note"]
    assert hn["consistent"] is True and hn["what_if"]["n"] == 105
    assert honest_n({"stats": {}}) is None
