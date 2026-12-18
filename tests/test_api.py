from fastapi.testclient import TestClient

from backend.app import app


def test_health_and_read_endpoints():
    with TestClient(app) as c:
        r = c.get("/api/health")
        assert r.status_code == 200
        j = r.json()
        assert j["status"] == "ok"
        assert j["disclaimer"].startswith("PLACEBO tests strategies")
        assert "sandbox_mode" in j and "router" in j
        r = c.get("/api/scoreboard")
        assert r.status_code == 200 and "totals" in r.json()
        r = c.get("/api/examples")
        assert r.status_code == 200 and isinstance(r.json().get("examples"), list)
        r = c.get("/api/trials/does-not-exist")
        assert r.status_code == 404
        r = c.get("/api/trials/does-not-exist/events")
        assert r.status_code == 404


def test_create_trial_validation():
    with TestClient(app) as c:
        r = c.post("/api/trials", json={"source": "x", "asset": "DOGEUSDT", "timeframe": "1h"})
        assert r.status_code == 422
        r = c.post("/api/trials", json={"source": "x", "asset": "BTCUSDT", "timeframe": "5m"})
        assert r.status_code == 422
        r = c.post("/api/trials", json={"source": "", "asset": "BTCUSDT", "timeframe": "1h"})
        assert r.status_code == 422
        r = c.post("/api/trials", json={"source": "x", "format": "cobol", "asset": "BTCUSDT", "timeframe": "1h"})
        assert r.status_code == 422
        r = c.post("/api/trials", json={"source": "x", "asset": "BTCUSDT", "timeframe": "1h", "fee_bps": 500})
        assert r.status_code == 422
