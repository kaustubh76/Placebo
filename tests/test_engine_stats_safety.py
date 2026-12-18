import numpy as np
import pandas as pd
import pytest

from backend.engine.backtest import backtest, daily_returns, split_index, slice_returns
from backend.safety.timetravel import safety_report, static_analysis, time_travel_test
from backend.stats.dsr import deflated_sharpe
from backend.stats.pbo import cscv_pbo
from backend.stats.rank import nonannual_sharpe, placebo_percentile, random_percentile, sharpe
from backend.verdict import decide


def test_next_open_fill_and_costs():
    idx = pd.date_range("2024-01-01", periods=5, freq="1d", tz="UTC")
    df = pd.DataFrame({"open": [100, 110, 120, 130, 140],
                       "high": [100, 110, 120, 130, 140],
                       "low": [100, 110, 120, 130, 140],
                       "close": [105, 115, 125, 135, 145],
                       "volume": [1, 1, 1, 1, 1]}, index=idx)
    # signal 1 decided at bar 0's close -> filled at bar 1's open (110), exit decided at bar 2 close
    # -> filled at bar 3 open (130)
    sig = np.array([1, 1, 0, 0, 0], dtype=np.int8)
    res = backtest(df, sig, fee_bps=0, slippage_bps=0)
    expected = (130 / 110 - 1)
    assert res.trade_count == 1
    assert res.trades[0]["entry_bar"] == 1 and res.trades[0]["exit_bar"] == 3
    assert res.total_return == pytest.approx(expected, rel=1e-9)
    # slippage + fees reduce the return
    res2 = backtest(df, sig, fee_bps=10, slippage_bps=5)
    assert res2.total_return < expected
    assert res2.total_return == pytest.approx((1 - 0.001 - 0.0005) ** 2 * (130 / 110) - 1, rel=1e-6)


def test_no_trade_before_signal():
    idx = pd.date_range("2024-01-01", periods=4, freq="1d", tz="UTC")
    df = pd.DataFrame({"open": [1, 2, 3, 4], "high": [1, 2, 3, 4], "low": [1, 2, 3, 4],
                       "close": [1, 2, 3, 4], "volume": [1, 1, 1, 1]}, index=idx)
    sig = np.zeros(4, dtype=np.int8)
    res = backtest(df, sig, fee_bps=0, slippage_bps=0)
    assert res.trade_count == 0 and res.total_return == 0.0


def test_daily_returns_and_split():
    idx = pd.date_range("2024-01-01", periods=48, freq="1h", tz="UTC")
    eq = np.linspace(1.0, 2.0, 48)
    d = daily_returns(eq, idx)
    assert len(d) == 1  # two days -> one return
    assert d.index.tz is not None
    assert split_index(100, 0.8) == 80


def test_sharpe_and_percentiles():
    r = np.array([0.01, -0.005, 0.02, 0.003, -0.001])
    s = nonannual_sharpe(r)
    assert s == pytest.approx(np.mean(r) / np.std(r, ddof=1))
    assert sharpe(r) == pytest.approx(s * np.sqrt(365))
    assert placebo_percentile(10.0, [1, 2, 3, 4]) == pytest.approx(5 / 5)
    assert placebo_percentile(0.0, [1, 2, 3, 4]) == pytest.approx(1 / 5)
    assert placebo_percentile(2.0, [1, 2, 3, 4]) == pytest.approx(2 / 5)  # tie counts below
    assert random_percentile(1.0, [0, 2, 3, 4]) == pytest.approx(0.25)


def test_dsr_properties():
    rng = np.random.default_rng(0)
    placebo = rng.normal(0, 0.05, 200)
    r = rng.normal(0.002, 0.01, 1000)
    d1 = deflated_sharpe(nonannual_sharpe(r), placebo, r)
    r_strong = rng.normal(0.01, 0.01, 1000)
    d2 = deflated_sharpe(nonannual_sharpe(r_strong), placebo, r_strong)
    assert 0 <= d1["dsr"] <= 1 and 0 <= d2["dsr"] <= 1
    assert d2["dsr"] > d1["dsr"]
    assert d1["T"] == 1000 and d1["N"] == 200


def test_pbo_synthetic():
    rng = np.random.default_rng(1)
    T, M = 200, 20
    # all noise -> picking the in-sample best should fail out of sample about half the time
    mat = rng.normal(0, 0.01, (T, M))
    out = cscv_pbo(mat, S=10)
    assert out["combinations"] == 252
    assert 0.2 <= out["pbo"] <= 0.8
    # one genuinely dominant strategy -> PBO near 0
    mat2 = rng.normal(0, 0.01, (T, M))
    mat2[:, 0] += 0.01
    out2 = cscv_pbo(mat2, S=10)
    assert out2["pbo"] < 0.1


def test_time_travel_catches_lookahead():
    idx = pd.date_range("2024-01-01", periods=300, freq="1h", tz="UTC")
    rng = np.random.default_rng(2)
    close = 100 + np.cumsum(rng.normal(0, 1, 300))
    df = pd.DataFrame({"open": close, "high": close, "low": close, "close": close,
                       "volume": 1.0}, index=idx)

    def clean(frames):
        return [np.where(f["close"] > f["close"].shift(1), 1, 0).astype(np.int8) for f in frames]

    def cheat(frames):
        out = []
        for f in frames:
            c = f["close"].to_numpy()
            nxt = np.roll(c, -1)
            nxt[-1] = c[-1]
            out.append(np.where(nxt > c, 1, 0).astype(np.int8))
        return out

    ok = time_travel_test(df, clean, k=8)
    assert ok["pass"], ok
    bad = time_travel_test(df, cheat, k=8)
    assert not bad["pass"]
    assert bad["first_diff"]["time"] is not None


def test_static_flags_and_fill_timing():
    src_warn = """
import pandas as pd
def generate_signals(df):
    x = df['close'].shift(-1)
    r = df['close'].rolling(10, center=True).mean()
    return (df['close'] > r).astype(int)
"""
    st = static_analysis(src_warn)
    rules = {w["rule"] for w in st["warnings"]}
    assert "shift_negative" in rules and "rolling_center" in rules
    assert not st["violations"]

    src_bad = """
import pandas as pd
def generate_signals(df):
    sig = (df['close'] > df['open']).astype(int)
    ret = sig * df['close'].pct_change()
    return sig
"""
    st2 = static_analysis(src_bad)
    assert st2["violations"] and st2["violations"][0]["rule"] == "same_bar_fill"
    rep = safety_report(None, src_bad, None, is_python=True)
    assert rep["pass"] is False


def test_safety_report_clean_python():
    idx = pd.date_range("2024-01-01", periods=200, freq="1h", tz="UTC")
    rng = np.random.default_rng(3)
    close = 100 + np.cumsum(rng.normal(0, 1, 200))
    df = pd.DataFrame({"open": close, "high": close, "low": close, "close": close,
                       "volume": 1.0}, index=idx)
    src = """
def generate_signals(df):
    fast = df['close'].rolling(5).mean()
    slow = df['close'].rolling(20).mean()
    return (fast > slow).astype(int).fillna(0)
"""
    def run(frames):
        return [((f['close'].rolling(5).mean() > f['close'].rolling(20).mean()).astype(int).fillna(0).to_numpy(dtype=np.int8)) for f in frames]
    rep = safety_report(df, src, run, is_python=True)
    assert rep["pass"], rep


def test_verdict_precedence():
    assert decide(untrialable_reason="x", safety_pass=False)["code"] == "UNTRIALABLE"
    assert decide(safety_pass=False)["code"] == "FAILED_SAFETY"
    assert decide(placebo_pct=0.96, dsr=0.97, holdout_sharpe=0.1, random_pct=0.96)["code"] == "APPROVED"
    assert decide(placebo_pct=0.96, dsr=0.97, holdout_sharpe=-0.1, random_pct=0.96)["code"] == "NO_BETTER_THAN_PLACEBO"
    assert decide(placebo_pct=0.5, dsr=0.97, holdout_sharpe=0.1, random_pct=0.96)["code"] == "NO_BETTER_THAN_PLACEBO"


def test_compute_speed_from_run_log():
    from backend.pipeline import _compute_speed
    run_log = [
        {"role": "claude", "phase": "translate", "status": 200, "output_tokens": 200,
         "prompt_tokens": 3000, "total_ms": 4000.0},
        {"role": "claude", "phase": "explain", "status": 200, "output_tokens": 100,
         "prompt_tokens": 400, "total_ms": 2000.0},
        {"role": "ultra", "phase": "placebo", "status": 200, "output_tokens": 150,
         "prompt_tokens": 1000, "cached_tokens": 800, "ttft_ms": 1500.0, "total_ms": 2000.0,
         "reroutes": 0},
        {"role": "ultra", "phase": "placebo", "status": 200, "output_tokens": 150,
         "prompt_tokens": 1000, "cached_tokens": 900, "ttft_ms": 1700.0, "total_ms": 2200.0,
         "reroutes": 1},
    ]
    timings = {"placebo": {"duration_ms": 3000.0}}
    sp = _compute_speed(run_log, timings)
    assert sp["claude"]["output_tokens"] == 300
    assert sp["claude"]["tok_s"] == 50.0  # 300 tokens / 6 s
    assert sp["claude"]["by_phase"]["translate"]["tok_s"] == 50.0
    assert sp["nexus"]["calls"] == 2 and sp["nexus"]["output_tokens"] == 300
    assert sp["nexus"]["cache_hit_pct"] == 85.0
    assert sp["nexus"]["ttft_median_ms"] == 1600.0
    assert sp["nexus"]["per_stream_tok_s_median"] == 300.0  # 150 / (0.5s) and 150 / (0.5s)
    assert sp["nexus"]["aggregate_tok_s"] == 100.0  # 300 tokens / 3 s
    assert sp["comparison"]["nexus_to_claude_tok_s_ratio"] == 2.0
    assert sp["comparison"]["claude_equivalent_s"] == 6.0
    assert sp["comparison"]["speedup_vs_claude"] == 2.0
