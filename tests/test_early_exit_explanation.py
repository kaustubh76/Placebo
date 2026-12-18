"""Early-exit trials must explain their own verdict, not the default one.

Regression test for the intake/translate/fidelity/safety early exits calling
fallback_explanation() before the verdict was attached to the report.
"""
import asyncio

from backend.pipeline import execute_trial


def test_untrialable_explanation_matches_verdict():
    events = []

    async def emit(type_, payload):
        events.append((type_, payload))

    spec = {
        "source": "This is an options strategy with two legs on the same underlying.",
        "format": "english",
        "asset": "BTCUSDT",
        "timeframe": "1h",
        "trial_id": "t_early",
    }
    report = asyncio.run(execute_trial(spec, emit))

    assert report["verdict"]["code"] == "UNTRIALABLE"
    assert report["explanation"].startswith("UNTRIALABLE")
    assert "options strategies are not supported" in report["untrialable_reason"]
    verdict_events = [p for t, p in events if t == "verdict"]
    assert verdict_events and verdict_events[0]["verdict"] == "UNTRIALABLE"
    assert verdict_events[0]["explanation"].startswith("UNTRIALABLE")
