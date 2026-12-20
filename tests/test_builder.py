"""The rule builder: every shape it can make passes the server's own validator, at every slider's extremes.

The builder's templates live in frontend/src/builder/templates.json; this test reads the same file and fills
"$key" placeholders the way frontend/src/builder/build.ts does, so the two cannot drift apart unnoticed."""
import itertools
import json
from pathlib import Path

from fastapi.testclient import TestClient

import backend.app as app_mod
from backend.app import app
from backend.dsl.compile import validate_strategy
from backend.dsl.manifest import auto_manifest
from backend.pipeline import _manifest_clean

TPL = json.loads(
    (Path(__file__).resolve().parent.parent / "frontend" / "src" / "builder" / "templates.json").read_text(encoding="utf-8")
)


def fill(node, v):
    if isinstance(node, str) and node.startswith("$"):
        return v[node[1:]]
    if isinstance(node, list):
        return [fill(n, v) for n in node]
    if isinstance(node, dict):
        return {k: fill(x, v) for k, x in node.items()}
    return node


def build(t, values, asset="BTCUSDT", tf="4h", direction="long_only", exits=None):
    """Mirror of buildStrategy() in build.ts: risk exits only on long-only rules."""
    base = fill(t["exit"], values)
    risk = [{k: val} for k, val in (exits or {}).items()] if direction == "long_only" else []
    return {
        "version": "1",
        "asset": asset,
        "timeframe": tf,
        "direction": direction,
        "features": fill(t["features"], values),
        "entry": fill(t["entry"], values),
        "exit": {"any": [base, *risk]} if risk else base,
        "execution": {"fill": "next_open", "fee_bps": 10, "slippage_bps": 5},
        "sizing": {"type": "fixed_fraction", "fraction": 1.0},
    }


def corners(t):
    """Every combination of each slider's min, default and max (every option of a choice), order kept."""
    axes = []
    for p in t["params"]:
        if p["kind"] == "choice":
            axes.append([o["value"] for o in p["options"]])
        else:
            axes.append(sorted({p["min"], p["default"], p["max"]}))
    for combo in itertools.product(*axes):
        v = {p["key"]: c for p, c in zip(t["params"], combo)}
        if any(v[hi] < v[lo] + gap for lo, hi, gap in t.get("order", [])):
            continue
        yield v


def defaults(t):
    return {p["key"]: p["default"] for p in t["params"]}


def test_every_template_corner_validates_both_directions():
    checked = 0
    for t in TPL["templates"]:
        for v in corners(t):
            for direction in ("long_only", "long_short"):
                errs = validate_strategy(build(t, v, direction=direction))
                assert not errs, (t["id"], v, direction, errs)
                checked += 1
    assert checked >= 40


def test_every_template_corner_can_build_a_placebo_group():
    """A builder rule is filed without a manifest, so its look-alikes come from auto_manifest: at least two
    usable free settings at every corner, or the trial would end untrialable."""
    for t in TPL["templates"]:
        for v in corners(t):
            for exits in ({}, {e["key"]: e["default"] for e in TPL["exits"]}):
                s = build(t, v, exits=exits)
                manifest, err = _manifest_clean(s, auto_manifest(s), [])
                assert manifest is not None, (t["id"], v, exits, err)


def test_risk_exits_validate_at_their_extremes():
    for t in TPL["templates"]:
        v = defaults(t)
        for e in TPL["exits"]:
            for val in (e["min"], e["max"]):
                assert not validate_strategy(build(t, v, exits={e["key"]: val})), (t["id"], e["key"], val)
        every = {e["key"]: e["default"] for e in TPL["exits"]}
        assert not validate_strategy(build(t, v, exits=every)), t["id"]


def test_every_market_and_timeframe_validates():
    for t in TPL["templates"]:
        for m in TPL["markets"]:
            for tf in TPL["timeframes"]:
                assert not validate_strategy(build(t, defaults(t), asset=m["value"], tf=tf)), (t["id"], m, tf)


def test_crossover_order_is_declared():
    cross = next(t for t in TPL["templates"] if t["id"] == "cross")
    assert ["fast", "slow", 5] in cross["order"]


def test_validate_endpoint_checks_without_starting_a_trial(monkeypatch):
    started = []
    monkeypatch.setattr(app_mod, "submit_trial", lambda spec: started.append(spec) or "t-fake")
    t = TPL["templates"][0]
    good = build(t, defaults(t))
    with TestClient(app) as c:
        r = c.post("/api/strategies/validate", json={"source": json.dumps(good)})
        assert r.status_code == 200
        assert r.json() == {"ok": True, "errors": [], "asset": "BTCUSDT", "timeframe": "4h", "choices": 2}
        # valid but with no free settings for look-alikes: flagged before anyone presses Run
        flat = json.loads(json.dumps(good))
        flat["entry"]["b"], flat["exit"]["b"] = 0, 0
        flat["features"] = [{"id": "f1", "op": "roc", "src": "close", "window": 28}]
        flat["entry"]["a"] = flat["exit"]["a"] = "f1"
        r = c.post("/api/strategies/validate", json={"source": json.dumps(flat)})
        assert r.json()["ok"] is False and "placebo group" in r.json()["errors"][0]
        bad = json.loads(json.dumps(good))
        bad["features"][0]["window"] = 0
        r = c.post("/api/strategies/validate", json={"source": json.dumps(bad)})
        assert r.status_code == 200 and r.json()["ok"] is False and r.json()["errors"]
        r = c.post("/api/strategies/validate", json={"source": "{not json"})
        assert r.json()["ok"] is False and "parse" in r.json()["errors"][0]
        r = c.post("/api/strategies/validate", json={"source": "[1, 2]"})
        assert r.json()["ok"] is False
        r = c.post("/api/strategies/validate", json={"source": "x" * 20_001})
        assert r.status_code == 413
    assert started == []
