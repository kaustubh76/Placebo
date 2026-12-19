"""Exit semantics: close-checked exits (the engine) vs live intrabar stops and targets."""
import copy

import numpy as np
import pandas as pd
import pytest

from backend.dsl.compile import compile_signals
from backend.engine.backtest import backtest
from backend.engine.intrabar import price_leaves, simulate

BASE = {
    "version": "1", "asset": "BTCUSDT", "timeframe": "1h", "direction": "long_only",
    "features": [{"id": "f", "op": "ema", "src": "close", "window": 9},
                 {"id": "s", "op": "ema", "src": "close", "window": 21}],
    "entry": {"cross": "above", "a": "f", "b": "s"},
    "exit": {"cross": "below", "a": "f", "b": "s"},
    "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
    "sizing": {"type": "fixed_fraction", "fraction": 1.0},
}
EXITS = {
    "static": {"cross": "below", "a": "f", "b": "s"},
    "stop": {"any": [{"cross": "below", "a": "f", "b": "s"}, {"stop_loss_pct": 2.0}]},
    "stop_target": {"any": [{"stop_loss_pct": 3.0}, {"take_profit_pct": 4.0}]},
    "trail_maxhold": {"any": [{"trailing_stop_pct": 3.0}, {"max_hold_bars": 48}]},
    "atr_high": {"any": [{"atr_trail": {"mult": 3, "window": 14, "src": "high"}},
                         {"cross": "below", "a": "f", "b": "s"}]},
    "single_leaf": {"stop_loss_pct": 1.5},
}


def walk(n=3000, seed=11):
    rng = np.random.default_rng(seed)
    close = 100 * np.exp(np.cumsum(rng.normal(0.0001, 0.012, n)))
    open_ = np.r_[close[0], close[:-1]] * (1 + rng.normal(0, 0.002, n))
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.006, n)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.006, n)))
    idx = pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC")
    return pd.DataFrame({"open": open_, "high": high, "low": low, "close": close, "volume": np.ones(n)},
                        index=idx)


def strat(exit_expr, fraction=1.0):
    s = copy.deepcopy(BASE)
    s["exit"] = copy.deepcopy(exit_expr)
    s["sizing"]["fraction"] = fraction
    return s


@pytest.mark.parametrize("name", sorted(EXITS))
@pytest.mark.parametrize("fraction", [1.0, 0.5])
def test_close_mode_is_exactly_the_engine(name, fraction):
    df = walk()
    s = strat(EXITS[name], fraction)
    sig = compile_signals(df, s, slippage_bps=5.0)
    ref = backtest(df, sig, 10.0, 5.0, fraction=fraction)
    sim = simulate(df, s, 10.0, 5.0, "close")
    assert np.array_equal(sim.signals, sig)
    assert np.allclose(sim.equity, ref.equity, rtol=1e-12, atol=0)
    assert [(t["entry_bar"], t["exit_bar"]) for t in sim.trades] == \
        [(t["entry_bar"], t["exit_bar"]) for t in ref.trades]
    assert [t["return_pct"] for t in sim.trades] == pytest.approx([t["return_pct"] for t in ref.trades], abs=1e-12)


@pytest.mark.parametrize("name", ["stop", "stop_target", "trail_maxhold", "atr_high", "single_leaf"])
def test_intrabar_never_exits_a_trade_later_than_close_mode(name):
    df = walk()
    s = strat(EXITS[name])
    c = simulate(df, s, 10.0, 5.0, "close")
    i = simulate(df, s, 10.0, 5.0, "intrabar")
    assert i.applicable
    # same rules plus earlier triggers: the first trade (same entry) can only end sooner
    assert i.trades[0]["entry_bar"] == c.trades[0]["entry_bar"]
    assert i.trades[0]["exit_bar"] <= c.trades[0]["exit_bar"]
    assert i.intrabar_exits == sum(1 for t in i.trades if t["intrabar"])


def _bars(opens, highs, lows, closes):
    n = len(closes)
    idx = pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC")
    return pd.DataFrame({"open": opens, "high": highs, "low": lows, "close": closes,
                         "volume": np.ones(n)}, index=idx)


def _entry_at_bar0(exit_expr):
    s = copy.deepcopy(BASE)
    s["features"] = [{"id": "f", "op": "sma", "src": "close", "window": 1}]
    s["entry"] = {"cmp": ">", "a": "close", "b": 0}          # always true: enters at bar 0's close
    s["exit"] = exit_expr
    return s


def test_wick_through_the_stop_fills_at_the_level():
    c = [100.0] * 8
    o = [100.0] * 8
    h = [101.0] * 8
    lo = [99.0] * 8
    lo[3] = 90.0                                              # a wick 10% down, close back at 100
    df = _bars(o, h, lo, c)
    s = _entry_at_bar0({"stop_loss_pct": 5.0})
    close_mode = simulate(df, s, 0.0, 0.0, "close")
    intra = simulate(df, s, 0.0, 0.0, "intrabar")
    assert all(not t["intrabar"] for t in close_mode.trades)            # the close never broke 95
    first = intra.trades[0]
    assert first["intrabar"] and first["exit_bar"] == 3
    assert first["exit_price"] == pytest.approx(95.0)                    # filled at the stop level
    assert intra.equity[3] == pytest.approx(0.95)


def test_gap_through_the_stop_fills_at_the_open():
    o = [100.0, 100.0, 100.0, 88.0, 88.0, 88.0]
    c = [100.0, 100.0, 100.0, 88.0, 88.0, 88.0]
    df = _bars(o, [x + 1 for x in c], [min(a, b) - 1 for a, b in zip(o, c)], c)
    intra = simulate(df, _entry_at_bar0({"stop_loss_pct": 5.0}), 0.0, 0.0, "intrabar")
    assert intra.trades[0]["exit_bar"] == 3 and intra.trades[0]["exit_price"] == pytest.approx(88.0)


def test_bar_touching_stop_and_target_counts_as_the_stop():
    o = [100.0] * 6
    c = [100.0] * 6
    h = [101.0, 101.0, 112.0, 101.0, 101.0, 101.0]
    lo = [99.0, 99.0, 90.0, 99.0, 99.0, 99.0]
    df = _bars(o, h, lo, c)
    intra = simulate(df, _entry_at_bar0({"any": [{"stop_loss_pct": 5.0}, {"take_profit_pct": 10.0}]}),
                     0.0, 0.0, "intrabar")
    assert intra.trades[0]["exit_bar"] == 2 and intra.trades[0]["exit_price"] == pytest.approx(95.0)


def test_trailing_level_uses_the_peak_known_before_the_bar():
    # the trailing peak is a running max of closes. Bar 3's low (107) is above the level from the
    # peak known before bar 3 opened (110 * 0.97 = 106.7) but below the level from a peak that
    # already includes bar 3's own close (118 * 0.97 = 114.5): only a look-ahead peak exits here
    o = [100.0, 105.0, 110.0, 110.0, 118.0, 118.0]
    c = [105.0, 110.0, 110.0, 118.0, 118.0, 118.0]
    h = [105.5, 110.5, 110.5, 120.0, 118.5, 118.5]
    lo = [99.5, 104.5, 109.5, 107.0, 117.5, 117.5]
    df = _bars(o, h, lo, c)
    intra = simulate(df, _entry_at_bar0({"trailing_stop_pct": 3.0}), 0.0, 0.0, "intrabar")
    assert intra.trades[0].get("open_at_end") and not intra.trades[0]["intrabar"]


def test_intrabar_exits_are_causal_under_truncation():
    df = walk(1500)
    s = strat(EXITS["stop_target"])
    full = simulate(df, s, 10.0, 5.0, "intrabar")
    for cut in (400, 900, 1300):
        part = simulate(df.iloc[:cut], s, 10.0, 5.0, "intrabar")
        done = [(t["entry_bar"], t["exit_bar"], round(t["exit_price"], 9)) for t in full.trades
                if t["exit_bar"] < cut - 1 and not t.get("open_at_end")]
        got = [(t["entry_bar"], t["exit_bar"], round(t["exit_price"], 9)) for t in part.trades
               if t["exit_bar"] < cut - 1 and not t.get("open_at_end")]
        assert got == done


def test_not_applicable_cases_say_why():
    df = walk(300)
    assert "no stop" in simulate(df, strat(EXITS["static"]), 10, 5, "intrabar").reason
    ls = strat(EXITS["stop"])
    ls["direction"] = "long_short"
    assert "long-only" in simulate(df, ls, 10, 5, "intrabar").reason
    lag = strat(EXITS["stop"])
    lag["signal_lag"] = 1
    assert "lagged" in simulate(df, lag, 10, 5, "intrabar").reason
    nested = {"any": [{"all": [{"stop_loss_pct": 2.0}, {"min_hold_bars": 3}]}]}
    leaves, why = price_leaves(nested)
    assert leaves == [] and "combined condition" in why
    with pytest.raises(ValueError):
        simulate(df, strat(EXITS["stop"]), 10, 5, "sideways")
