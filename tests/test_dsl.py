import copy

import numpy as np
import pandas as pd
import pytest

from backend.dsl.compile import compile_signals, compute_features, validate_strategy
from backend.dsl.paths import (count_changed_choices, get_path, parse_path, sample_choice_value,
                               set_path, value_in_choice)
from backend.placebo.dedupe import canonical_hash, manifest_sample, validate_sibling


def base_strategy():
    return {
        "version": "1", "asset": "BTCUSDT", "timeframe": "1h", "direction": "long_only",
        "features": [
            {"id": "f1", "op": "sma", "src": "close", "window": 10},
            {"id": "f2", "op": "sma", "src": "close", "window": 30},
            {"id": "f3", "op": "rsi", "src": "close", "window": 14},
        ],
        "entry": {"all": [{"cmp": ">", "a": "f1", "b": "f2"}, {"cmp": "<", "a": "f3", "b": 70}]},
        "exit": {"any": [{"cmp": "<", "a": "f1", "b": "f2"}, {"stop_loss_pct": 5},
                         {"max_hold_bars": 72}]},
        "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
        "sizing": {"type": "fixed_fraction", "fraction": 1.0},
    }


def make_df(n=400, seed=1):
    rng = np.random.default_rng(seed)
    idx = pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC")
    close = 100 + np.cumsum(rng.normal(0, 1, n))
    open_ = close + rng.normal(0, 0.3, n)
    high = np.maximum(open_, close) + np.abs(rng.normal(0, 0.5, n))
    low = np.minimum(open_, close) - np.abs(rng.normal(0, 0.5, n))
    return pd.DataFrame({"open": open_, "high": high, "low": low, "close": close,
                         "volume": rng.uniform(1, 10, n)}, index=idx)


def test_schema_valid_and_invalid():
    s = base_strategy()
    assert validate_strategy(s) == []
    bad = copy.deepcopy(s)
    bad["features"][0]["op"] = "magic"
    assert validate_strategy(bad)
    bad2 = copy.deepcopy(s)
    bad2["entry"]["all"][0]["a"] = "nope"
    assert any("unknown" in e for e in validate_strategy(bad2))
    bad3 = copy.deepcopy(s)
    bad3["entry"] = {"stop_loss_pct": 5}
    assert any("only allowed in `exit`" in e for e in validate_strategy(bad3))
    bad4 = copy.deepcopy(s)
    bad4["execution"]["fill"] = "same_close"
    assert validate_strategy(bad4)


def test_features_and_signals_are_causal():
    df = make_df()
    s = base_strategy()
    feats_a = compute_features(df, s)
    sig_a = compile_signals(df, s)
    df2 = df.copy()
    t = 250
    rng = np.random.default_rng(9)
    df2.iloc[t + 1:] = df2.iloc[t + 1:].to_numpy() * rng.uniform(0.5, 1.5, (len(df2) - t - 1, 5))
    feats_b = compute_features(df2, s)
    sig_b = compile_signals(df2, s)
    for k in feats_a:
        np.testing.assert_allclose(feats_a[k][: t + 1], feats_b[k][: t + 1], equal_nan=True)
    np.testing.assert_array_equal(sig_a[: t + 1], sig_b[: t + 1])


def test_donchian_excludes_current_bar():
    df = make_df(100)
    df["high"] = 10.0
    df.iloc[50, df.columns.get_loc("high")] = 999.0
    s = base_strategy()
    s["features"] = [{"id": "f1", "op": "donchian_high", "window": 5}]
    s["entry"] = {"cmp": ">", "a": "close", "b": "f1"}
    s["exit"] = {"cmp": "<", "a": "close", "b": "f1"}
    f = compute_features(df, s)["f1"]
    assert f[50] == 10.0  # current bar's spike not included
    assert f[51] == 999.0  # appears one bar later


def test_paths_roundtrip():
    s = base_strategy()
    assert parse_path("features.f1.window") == ["features", "f1", "window"]
    assert parse_path("entry.all[1].b") == ["entry", "all", 1, "b"]
    assert get_path(s, "features.f2.window") == 30
    s2 = set_path(s, "features.f2.window", 44)
    assert get_path(s2, "features.f2.window") == 44
    assert get_path(s, "features.f2.window") == 30  # original untouched
    s3 = set_path(s, "exit.any[1].stop_loss_pct", 8)
    assert get_path(s3, "exit.any[1].stop_loss_pct") == 8


def test_manifest_sampling_and_sibling_validation():
    s = base_strategy()
    manifest = {
        "family": "trend",
        "choices": [
            {"path": "features.f1.window", "type": "int", "range": [5, 20]},
            {"path": "features.f2.window", "type": "int", "range": [20, 60]},
            {"path": "exit.any[1].stop_loss_pct", "type": "float", "range": [2, 15]},
            {"path": "exit.any[2].max_hold_bars", "type": "int", "range": [12, 240]},
        ],
    }
    rng = np.random.default_rng(0)
    sibs = manifest_sample(s, manifest, rng, 20)
    assert len(sibs) == 20
    for sib in sibs:
        ok, errs = validate_sibling(s, sib, manifest)
        assert ok, errs
        assert count_changed_choices(s, sib, manifest) >= 2
    # a sibling with only one change is rejected
    one = set_path(s, "features.f1.window", 12)
    ok, errs = validate_sibling(s, one, manifest)
    assert not ok and any("only 1" in e for e in errs)
    # out of range rejected
    bad = set_path(set_path(s, "features.f1.window", 99), "features.f2.window", 44)
    ok, errs = validate_sibling(s, bad, manifest)
    assert not ok and any("outside" in e for e in errs)
    assert value_in_choice(10, manifest["choices"][0])
    assert not value_in_choice(10.5, manifest["choices"][0])


def test_canonical_hash_ignores_feature_ids():
    s = base_strategy()
    s2 = copy.deepcopy(s)
    s2["features"][0]["id"] = "alpha"
    s2["features"][1]["id"] = "beta"
    s2["features"][2]["id"] = "gamma"
    s2["entry"]["all"][0]["a"] = "alpha"
    s2["entry"]["all"][0]["b"] = "beta"
    s2["entry"]["all"][1]["a"] = "gamma"
    s2["exit"]["any"][0]["a"] = "alpha"
    s2["exit"]["any"][0]["b"] = "beta"
    assert canonical_hash(s) == canonical_hash(s2)


def test_long_short_flips():
    df = make_df(300)
    s = base_strategy()
    s["direction"] = "long_short"
    s["exit"] = {"cmp": "<", "a": "f1", "b": "f2"}
    sig = compile_signals(df, s)
    assert set(np.unique(sig)).issubset({-1, 0, 1})


# ----------------------------------------------------------------------------- extended ops
def test_macd_family_matches_pandas():
    df = make_df(300)
    s = base_strategy()
    s["features"] = [
        {"id": "f1", "op": "macd", "fast": 12, "slow": 26},
        {"id": "f2", "op": "macd_signal", "fast": 12, "slow": 26, "signal": 9},
        {"id": "f3", "op": "macd_hist", "fast": 12, "slow": 26, "signal": 9},
    ]
    s["entry"] = {"cmp": ">", "a": "f3", "b": 0}
    s["exit"] = {"cmp": "<", "a": "f3", "b": 0}
    assert validate_strategy(s) == []
    f = compute_features(df, s)
    close = df["close"]
    line = close.ewm(span=12, adjust=False).mean() - close.ewm(span=26, adjust=False).mean()
    sig = line.ewm(span=9, adjust=False).mean()
    np.testing.assert_allclose(f["f1"], line.to_numpy())
    np.testing.assert_allclose(f["f2"], sig.to_numpy())
    np.testing.assert_allclose(f["f3"], (line - sig).to_numpy())


def test_arith_operands_and_div_by_zero():
    df = make_df(200)
    df.iloc[7, df.columns.get_loc("close")] = 0.0
    s = base_strategy()
    s["features"] = [
        {"id": "f1", "op": "atr", "window": 14, "method": "sma"},
        {"id": "f2", "op": "arith", "expr": {"div": ["f1", "close"]}},
        {"id": "f3", "op": "sma", "src": "close", "window": 50},
    ]
    s["entry"] = {"cmp": ">", "a": "close", "b": {"mul": [0.85, "f3"]}}
    s["exit"] = {"cmp": "<", "a": "f2", "b": {"add": [0.01, {"neg": 0.0}]}}
    assert validate_strategy(s) == []
    f = compute_features(df, s)
    assert np.isnan(f["f2"][7])  # division by zero -> NaN, no exception
    assert np.all(np.isfinite(f["f2"][50:100]))
    sig = compile_signals(df, s)
    assert len(sig) == len(df)


def test_feature_src_rolling_and_causality():
    df = make_df(300)
    s = base_strategy()
    s["features"] = [
        {"id": "f1", "op": "sma", "src": "close", "window": 10},
        {"id": "f2", "op": "sma", "src": "f1", "window": 5},
        {"id": "f3", "op": "median", "src": "f1", "window": 7},
        {"id": "f4", "op": "std", "src": "f1", "window": 7, "ddof": 1},
        {"id": "f5", "op": "max", "src": "f1", "window": 3},
        {"id": "f6", "op": "min", "src": "f1", "window": 3},
        {"id": "f7", "op": "quantile", "src": "f1", "window": 20, "q": 0.9},
        {"id": "f8", "op": "cond", "expr": {"cmp": ">", "a": "f1", "b": "f2"}},
        {"id": "f9", "op": "max", "src": "f8", "window": 4},
    ]
    s["entry"] = {"cmp": ">", "a": "f1", "b": "f2"}
    s["exit"] = {"cmp": "<", "a": "f1", "b": "f2"}
    assert validate_strategy(s) == []
    fa = compute_features(df, s)
    sig_a = compile_signals(df, s)
    df2 = df.copy()
    t = 200
    rng = np.random.default_rng(5)
    df2.iloc[t + 1:] = df2.iloc[t + 1:].to_numpy() * rng.uniform(0.5, 1.5, (len(df2) - t - 1, 5))
    fb = compute_features(df2, s)
    sig_b = compile_signals(df2, s)
    for k in fa:
        np.testing.assert_allclose(fa[k][: t + 1], fb[k][: t + 1], equal_nan=True)
    np.testing.assert_array_equal(sig_a[: t + 1], sig_b[: t + 1])
    # cond feature is 0/1 and rolling max of it stays in [0, 1]
    assert set(np.unique(fa["f8"])).issubset({0.0, 1.0})
    assert np.nanmax(fa["f9"]) <= 1.0


def test_rsi_and_atr_methods_and_min_periods():
    df = make_df(200)
    s = base_strategy()
    s["features"] = [
        {"id": "f1", "op": "rsi", "src": "close", "window": 14, "method": "sma"},
        {"id": "f2", "op": "atr", "window": 14, "method": "sma"},
        {"id": "f3", "op": "ema", "src": "close", "window": 20, "min_periods": 1},
    ]
    s["entry"] = {"cmp": "<", "a": "f1", "b": 30}
    s["exit"] = {"cmp": ">", "a": "f1", "b": 70}
    assert validate_strategy(s) == []
    f = compute_features(df, s)
    close = df["close"]
    delta = close.diff()
    gain = delta.clip(lower=0).rolling(14).mean()
    loss = (-delta.clip(upper=0)).rolling(14).mean()
    rsi = 100 - 100 / (1 + gain / loss.replace(0, np.nan))
    np.testing.assert_allclose(f["f1"], rsi.to_numpy(), equal_nan=True)
    tr = pd.concat([df["high"] - df["low"], (df["high"] - close.shift(1)).abs(),
                    (df["low"] - close.shift(1)).abs()], axis=1).max(axis=1)
    tr.iloc[0] = df["high"].iloc[0] - df["low"].iloc[0]
    np.testing.assert_allclose(f["f2"], tr.rolling(14).mean().to_numpy(), equal_nan=True)
    assert not np.isnan(f["f3"][0])  # min_periods=1 starts at bar 0
    assert np.isnan(compute_features(df, {**s, "features": [{"id": "f1", "op": "ema", "src": "close", "window": 20}]})["f1"][0])


def test_atr_trail_and_min_hold_bars():
    idx = pd.date_range("2024-01-01", periods=10, freq="D", tz="UTC")
    close = np.array([10, 11, 12, 13, 12.5, 11, 10, 9, 10, 11], dtype=float)
    df = pd.DataFrame({"open": close, "high": close + 0.1, "low": close - 0.1,
                       "close": close, "volume": 1.0}, index=idx)
    s = base_strategy()
    s["features"] = [{"id": "f1", "op": "sma", "src": "close", "window": 2}]
    s["entry"] = {"cmp": ">", "a": "close", "b": 0}
    s["exit"] = {"atr_trail": {"mult": 1.0, "window": 3, "method": "sma", "src": "close"}}
    assert validate_strategy(s) == []
    sig = compile_signals(df, s)
    # reference: entry at bar 0; peak = max(close since entry); ATR(3, sma); exit when close < peak - atr
    tr = pd.concat([df["high"] - df["low"], (df["high"] - close.shift(1)).abs() if False else (df["high"] - df["close"].shift(1)).abs(),
                    (df["low"] - df["close"].shift(1)).abs()], axis=1).max(axis=1)
    tr.iloc[0] = df["high"].iloc[0] - df["low"].iloc[0]
    atr = tr.rolling(3).mean().to_numpy()
    peak = close[0]
    exit_bar = None
    for t in range(1, len(df)):
        peak = max(peak, close[t])
        if np.isfinite(atr[t]) and close[t] < peak - atr[t]:
            exit_bar = t
            break
    assert exit_bar is not None
    assert sig[0] == 1 and sig[exit_bar - 1] == 1 and sig[exit_bar] == 0
    # min_hold_bars: exit only after 3 bars held
    s2 = base_strategy()
    s2["features"] = [{"id": "f1", "op": "sma", "src": "close", "window": 2}]
    s2["entry"] = {"cmp": ">", "a": "close", "b": 0}
    s2["exit"] = {"min_hold_bars": 3}
    sig2 = compile_signals(df, s2)
    assert sig2[:3].tolist() == [1, 1, 1] and sig2[3] == 0
    assert sig2[4:7].tolist() == [1, 1, 1] and sig2[7] == 0


def test_extended_validation_rejects_bad_refs():
    s = base_strategy()
    s["features"] = [
        {"id": "f1", "op": "sma", "src": "f2", "window": 5},  # forward reference
        {"id": "f2", "op": "sma", "src": "close", "window": 5},
    ]
    errs = validate_strategy(s)
    assert any("earlier feature" in e for e in errs)
    s2 = base_strategy()
    s2["entry"] = {"cmp": ">", "a": {"mul": ["nope", 2]}, "b": 0}
    assert any("unknown" in e for e in validate_strategy(s2))
    s3 = base_strategy()
    s3["features"] = [{"id": "f1", "op": "cond", "expr": {"stop_loss_pct": 5}}]
    assert any("only allowed in `exit`" in e for e in validate_strategy(s3))
    s4 = base_strategy()
    s4["features"] = [{"id": "f1", "op": "sma", "src": "close", "window": 5,
                       "min_periods": 2, "method": "sma"}]
    assert validate_strategy(s4)  # method is not allowed on sma by the schema


def test_signal_lag_delays_the_signal_series():
    df = make_df(200)
    s = base_strategy()
    s["entry"] = {"cmp": ">", "a": "f1", "b": "f2"}
    s["exit"] = {"cmp": "<", "a": "f1", "b": "f2"}
    s["signal_lag"] = 1
    assert validate_strategy(s) == []
    base = {k: v for k, v in s.items() if k != "signal_lag"}
    a = compile_signals(df, base)
    b = compile_signals(df, s)
    assert b[0] == 0
    np.testing.assert_array_equal(b[1:], a[:-1])
    s2 = dict(s, signal_lag=2)
    c = compile_signals(df, s2)
    assert c[0] == 0 and c[1] == 0
    np.testing.assert_array_equal(c[2:], a[:-2])


def test_take_profit_and_trailing_stop_pct():
    idx = pd.date_range("2024-01-01", periods=12, freq="D", tz="UTC")
    close = np.array([10, 11, 12, 13, 14, 13, 12, 11, 10, 9, 10, 11], dtype=float)
    df = pd.DataFrame({"open": close, "high": close, "low": close, "close": close,
                       "volume": 1.0}, index=idx)
    s = base_strategy()
    s["features"] = [{"id": "f1", "op": "sma", "src": "close", "window": 2}]
    s["entry"] = {"cmp": ">", "a": "close", "b": 0}
    # entry at bar 0 fills at open[1]=11; take profit 15% -> close >= 12.65 -> first at bar 3 (13)
    s["exit"] = {"take_profit_pct": 15}
    assert validate_strategy(s) == []
    sig = compile_signals(df, s)
    assert sig[0] == 1 and sig[2] == 1 and sig[3] == 0
    # trailing stop 10% from the peak of close since entry (peak 14 at bar 4 -> exit when close <= 12.6 -> bar 6 close 12)
    s2 = base_strategy()
    s2["features"] = [{"id": "f1", "op": "sma", "src": "close", "window": 2}]
    s2["entry"] = {"cmp": ">", "a": "close", "b": 0}
    s2["exit"] = {"trailing_stop_pct": 10}
    assert validate_strategy(s2) == []
    sig2 = compile_signals(df, s2)
    assert sig2[5] == 1 and sig2[6] == 0
