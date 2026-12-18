import asyncio
import json
import re

import numpy as np
import pandas as pd
import pytest

import data.loader as loader
from backend.models.client import ModelResult
from backend.pipeline import execute_trial


def synth_df(n=2200):
    rng = np.random.default_rng(7)
    idx = pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC")
    close = 100 * np.exp(np.cumsum(rng.normal(0.0002, 0.01, n)))
    open_ = np.roll(close, 1) * (1 + rng.normal(0, 0.001, n))
    open_[0] = close[0]
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, 0.002, n)))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, 0.002, n)))
    return pd.DataFrame({"open": open_, "high": high, "low": low, "close": close,
                         "volume": rng.uniform(1, 10, n)}, index=idx)


STRATEGY = {
    "version": "1", "asset": "BTCUSDT", "timeframe": "1h", "direction": "long_only",
    "features": [
        {"id": "f1", "op": "sma", "src": "close", "window": 20},
        {"id": "f2", "op": "sma", "src": "close", "window": 100},
    ],
    "entry": {"cmp": ">", "a": "f1", "b": "f2"},
    "exit": {"any": [{"cmp": "<", "a": "f1", "b": "f2"}, {"stop_loss_pct": 5}]},
    "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
    "sizing": {"type": "fixed_fraction", "fraction": 1.0},
}
MANIFEST = {
    "family": "sma crossover",
    "choices": [
        {"path": "features.f1.window", "type": "int", "range": [5, 50]},
        {"path": "features.f2.window", "type": "int", "range": [50, 300]},
        {"path": "exit.any[1].stop_loss_pct", "type": "float", "range": [2, 15]},
    ],
}


class FakeClaude:
    def __init__(self):
        self.calls = 0

    async def __call__(self, system, user, max_tokens=2000, temperature=0.2):
        self.calls += 1
        if "translate" in system.lower():
            content = json.dumps({"supported": True, "unsupported_reason": None,
                                  "strategy": STRATEGY, "manifest": MANIFEST,
                                  "notes": []})
        else:
            content = "The strategy was no better than its placebo siblings. " * 5
        return ModelResult(role="claude", model="fake-claude", status=200, content=content,
                           prompt_tokens=100, output_tokens=50, total_ms=10)


class FakeUltra:
    def __init__(self):
        self.calls = 0

    async def __call__(self, messages, max_tokens=1600, temperature=1.0,
                       response_format=None):
        self.calls += 1
        user = messages[-1]["content"]
        m = re.search(r"sibling #(\d+)", user)
        idx = int(m.group(1)) if m else self.calls
        rng = np.random.default_rng(1000 + idx)
        s = json.loads(json.dumps(STRATEGY))
        s["features"][0]["window"] = int(rng.integers(5, 51))
        s["features"][1]["window"] = int(rng.integers(50, 301))
        s["exit"]["any"][1]["stop_loss_pct"] = round(float(rng.uniform(2, 15)), 2)
        return ModelResult(role="ultra", model="auto", status=200,
                           served_model="deepseek-v4p1-flash-1214-ultrafast",
                           content=json.dumps(s), prompt_tokens=800, output_tokens=180,
                           cached_tokens=700, ttft_ms=1200, total_ms=1300)


@pytest.mark.asyncio
async def test_pipeline_end_to_end_with_fakes(monkeypatch):
    df = synth_df()
    monkeypatch.setattr(loader, "load_klines",
                        lambda asset, tf: (df, {"asset": asset, "timeframe": tf,
                                                "bars": len(df),
                                                "range_start": str(df.index[0]),
                                                "range_end": str(df.index[-1]),
                                                "gaps_found": 0, "dropped_ranges": 0,
                                                "dropped_bars": 0, "duplicates_dropped": 0}))
    events = []

    async def emit(t, p):
        events.append((t, p))

    fake_claude = FakeClaude()
    fake_ultra = FakeUltra()
    # python sandbox: simple causal strategy (works on any frame)
    def fake_sandbox(source, frames, timeout_s=10.0):
        out = []
        for f in frames:
            fast = f["close"].rolling(20).mean()
            slow = f["close"].rolling(100).mean()
            out.append((fast > slow).astype(int).fillna(0).to_numpy(dtype=np.int8))
        return out

    spec = {"trial_id": "t-test", "source": "def generate_signals(df): ...", "format": "python",
            "asset": "BTCUSDT", "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5,
            "public": False, "seed": 42}
    report = await execute_trial(spec, emit, claude_fn=fake_claude, ultra_fn=fake_ultra,
                                 sandbox_fn=fake_sandbox)
    types = [e[0] for e in events]
    assert types.count("phase_started") == types.count("phase_done")
    assert "verdict" in types
    assert any(t == "sibling_scored" for t in types)
    assert report["verdict"]["code"] in ("APPROVED", "NO_BETTER_THAN_PLACEBO")
    assert report["fidelity"]["verifiable"] is True
    assert report["safety"]["pass"] is True
    assert report["placebo"]["n_distinct"] > 0
    assert "placebo_percentile" in report["stats"]
    assert report["random_null"]["n"] == 256
    assert "explanation" in report and report["explanation"]
    assert report["disclaimer"]
