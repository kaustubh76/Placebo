"""Link-preview card (PNG) and claim-aware OG tags: shared links must unfurl with an image."""
import io
import json

import pytest
from PIL import Image

import backend.app as app_mod
import data.loader as loader
from backend import store
from backend.share_card import claim_display, claimed_str, pct, render_card, safe_text, _font
from test_claim import _dsl_report
from test_killers_api import client  # noqa: F401  (fixture: temp DB, no forward loop)
from test_pipeline_mock import STRATEGY, synth_df

REPORT = {
    "verdict": {"code": "NO_BETTER_THAN_PLACEBO", "short": "NO BETTER THAN PLACEBO",
                "diagnosis": {"code": "NO_SIGNAL", "title": "No signal", "headline": "It beats only 46% of random entries."}},
    "stats": {"placebo_rank": 18, "of": 58}, "random_null": {"n": 256},
    "input": {"asset": "BTCUSDT", "timeframe": "1h"},
    "data": {"range_start": "2019-01-01 00:00:00+00:00", "range_end": "2026-11-30 23:00:00+00:00"},
    "candidate": {"total_return": -0.9233},
}


def _png(b: bytes) -> Image.Image:
    im = Image.open(io.BytesIO(b))
    im.load()
    return im


def test_card_is_a_deterministic_1200x630_png():
    a = render_card(REPORT, fingerprint="abc123def456", url="https://x.test/trial/t1")
    b = render_card(REPORT, fingerprint="abc123def456", url="https://x.test/trial/t1")
    assert a == b and a[:8] == b"\x89PNG\r\n\x1a\n"
    assert _png(a).size == (1200, 630)
    claim = {"claimed": "+44.54%", "label": "total return", "note": "NIFTY 15m", "net": "−92.3%",
             "post": "+741%", "bh": "+1,511%", "market": "BTC 1h", "window": "2019–2026"}
    c = render_card(REPORT, claim=claim, fingerprint="abc123def456", url="https://x.test/trial/t1")
    assert c != a and _png(c).size == (1200, 630)
    for code in ("APPROVED", "FAILED_SAFETY", "UNTRIALABLE"):       # every verdict, even without stats
        assert _png(render_card({"verdict": {"code": code}})).size == (1200, 630)


def test_missing_glyphs_are_replaced_visibly():
    f = _font("sans", 30, 400)
    assert safe_text("+44.54% → −92.3% ≥ ✓", f) == "+44.54% → −92.3% ≥ ✓"
    assert safe_text("verdict 🟡 中", f) == "verdict ? ?"


def test_display_strings_match_the_frontend_rules():
    assert claimed_str("total_return_pct", 44.54) == "+44.54%"            # quoted as entered
    assert claimed_str("profit_factor", 1.13) == "1.13"
    assert pct(5288.14) == "+5,288%" and pct(-92.33) == "−92.3%" and pct(0.0) == "0.0%"


def test_claim_display_from_the_rerun_or_the_stored_candidate():
    rep = dict(REPORT, input={**REPORT["input"], "claim": {"metric": "total_return_pct", "value": 44.54, "note": "NIFTY 15m"}})
    decomp = {"available": True, "steps": [{"id": "post_style", "total_return_pct": 741.32},
                                           {"id": "net", "total_return_pct": -92.33}],
              "benchmarks": {"buy_hold": {"total_return_pct": 1511.07}}}
    d = claim_display(rep, decomp)
    assert (d["claimed"], d["net"], d["post"], d["bh"], d["market"], d["window"]) == \
        ("+44.54%", "−92.3%", "+741%", "+1,511%", "BTC 1h", "2019–2026")
    d = claim_display(rep, {"available": False, "reason": "data_changed"})
    assert d["net"] == "−92.3%" and d["post"] is None and d["bh"] is None   # stored candidate only
    assert claim_display(REPORT, decomp) is None                             # no claim filed


@pytest.mark.asyncio
async def test_card_endpoint_and_claim_aware_og_tags(monkeypatch, client, tmp_path):  # noqa: F811
    df = synth_df()
    report = await _dsl_report(monkeypatch, df, {"metric": "total_return_pct", "value": 44.54, "note": "NIFTY 15m"})
    store.create_trial("t-card", {"source": json.dumps(STRATEGY), "format": "dsl", "asset": "BTCUSDT",
                                  "timeframe": "1h", "fee_bps": 10, "slippage_bps": 5})
    store.finish_trial("t-card", report)
    monkeypatch.setattr(loader, "load_klines", lambda a, tf: (df, {}))
    app_mod._CARD_CACHE.clear()
    r = client.get("/api/trials/t-card/card.png")
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert _png(r.content).size == (1200, 630)
    assert client.get("/api/trials/nope/card.png").status_code == 404

    (tmp_path / "index.html").write_text("<html><head><title>PLACEBO</title></head><body></body></html>")
    monkeypatch.setattr(app_mod, "_DIST", tmp_path)
    html = client.get("/trial/t-card").text
    assert 'og:image" content="http://testserver/api/trials/t-card/card.png"' in html
    assert 'og:image:width" content="1200"' in html and 'og:image:type" content="image/png"' in html
    net = pct(report["candidate"]["total_return"] * 100)
    assert "Claimed +44.54% → " in html and net in html                     # title carries both numbers
    assert "PLACEBO tests rules, not people." in html
