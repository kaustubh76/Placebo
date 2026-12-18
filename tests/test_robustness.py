"""Robustness regressions: sandbox honesty on Linux, close-only exit semantics.

These pin behaviour that a fresh clone / CI machine (Linux, no Docker, no cached
klines) depends on. No network, no API keys, no market data.
"""
import sys

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

import backend.sandbox.runner as runner
from backend.app import app
from backend.dsl.compile import compile_signals
from backend.sandbox.runner import SandboxError, run_python_batch, sandbox_mode, seatbelt_available


def _frame(n=40):
    idx = pd.date_range("2026-01-01", periods=n, freq="h", tz="UTC")
    close = np.full(n, 100.0)
    return pd.DataFrame(
        {"open": close, "high": close, "low": close, "close": close, "volume": np.ones(n)},
        index=idx,
    )


def test_seatbelt_never_claimed_without_sandbox_exec(monkeypatch):
    monkeypatch.setattr(runner, "docker_available", lambda: (False, "docker binary not found"))
    if sys.platform != "darwin":
        assert seatbelt_available() is False
        assert sandbox_mode() == "unavailable"
    else:  # macOS: seatbelt only if the binary really exists
        assert sandbox_mode() in ("seatbelt", "unavailable")


def test_python_batch_fails_gracefully_without_sandbox(monkeypatch):
    monkeypatch.setattr(runner, "docker_available", lambda: (False, "docker binary not found"))
    monkeypatch.setattr(runner, "seatbelt_available", lambda: False)
    with pytest.raises(SandboxError) as exc:
        run_python_batch("def generate_signals(df):\n    return [0] * len(df)\n", [_frame()])
    msg = str(exc.value)
    assert "no Python sandbox" in msg
    assert "Docker" in msg
    assert "sandbox-exec" in msg  # explains what is missing, not a raw FileNotFoundError


def test_health_reports_sandbox_honestly(monkeypatch):
    import backend.app as app_mod

    monkeypatch.setattr(app_mod, "docker_available", lambda: (False, "docker binary not found"))
    monkeypatch.setattr(runner, "docker_available", lambda: (False, "docker binary not found"))
    monkeypatch.setattr(runner, "seatbelt_available", lambda: False)
    with TestClient(app) as c:
        j = c.get("/api/health").json()
    assert j["sandbox_mode"] == "unavailable"
    assert j["sandbox_available"] is False
    assert "no Python sandbox" in j["sandbox_reason"]


def test_stop_loss_is_close_only_not_intrabar():
    """Documented semantics: an intrabar wick through the stop does not exit.

    Exits are evaluated on bar closes and filled at the next bar's open. This
    differs from live intrabar stop/target checking; pin it so the divergence
    is explicit, not accidental.
    """
    n = 30
    idx = pd.date_range("2026-01-01", periods=n, freq="h", tz="UTC")
    close = np.full(n, 100.0)
    low = np.full(n, 99.0)
    low[10] = 80.0  # wick far through a 5% stop, but the close stays at 100
    df = pd.DataFrame(
        {"open": close, "high": close + 1, "low": low, "close": close, "volume": np.ones(n)},
        index=idx,
    )
    strategy = {
        "version": "1",
        "asset": "BTCUSDT",
        "timeframe": "1h",
        "direction": "long_only",
        "features": [{"id": "f1", "op": "sma", "src": "close", "window": 2}],
        "entry": {"cmp": ">", "a": "close", "b": 95},
        "exit": {"any": [{"stop_loss_pct": 5.0}]},
        "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
        "sizing": {"type": "fixed_fraction", "fraction": 1.0},
    }
    signals = compile_signals(df, strategy)
    # Entered early and never exited by the wick: still long after bar 10.
    assert signals[5] == 1
    assert signals[15] == 1

    # But a close through the stop does exit.
    close2 = close.copy()
    close2[12:] = 90.0
    df2 = df.copy()
    df2["close"] = close2
    df2["open"] = close2
    signals2 = compile_signals(df2, strategy)
    assert signals2[20] == 0
