"""Central configuration. Secrets come only from the environment (or a local .env file)."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# PLACEBO_DATA_DIR moves the market data and the database together (a hosted copy keeps them on
# a persistent disk); the default is the repo's own data/ folder.
DATA_DIR = Path(os.environ.get("PLACEBO_DATA_DIR") or ROOT / "data")
KLINES_DIR = DATA_DIR / "klines"
DB_PATH = Path(os.environ.get("PLACEBO_DB") or DATA_DIR / "placebo.sqlite")
# A public hosted copy: per-visitor rate limits, and the trial list shows public trials only.
HOSTED = os.environ.get("PLACEBO_HOSTED", "0") == "1"
FRONTEND_DIST = ROOT / "frontend" / "dist"
CORPUS_DIR = ROOT / "trials" / "corpus"

DEFAULT_SEED = int(os.environ.get("PLACEBO_SEED", "42"))
FIREWORKS_ENDPOINT = os.environ.get(
    "FIREWORKS_ENDPOINT", "https://api.fireworks.ai/inference/v1/chat/completions")
FIREWORKS_MODELS_URL = os.environ.get(
    "FIREWORKS_MODELS_URL", "https://api.fireworks.ai/inference/v1/models")
ULTRA_MODEL = "auto"
ULTRA_SERVED = "deepseek-v4p1-flash"  # any served id containing this AND "ultrafast" counts as Ultra

# Claude backend: nexus | anthropic | cli  (auto-detected if unset)
CLAUDE_BACKEND = os.environ.get("PLACEBO_CLAUDE_BACKEND", "auto").lower()
CLAUDE_MODEL = os.environ.get("PLACEBO_CLAUDE_MODEL", "")
CLAUDE_CLI_MODEL = os.environ.get("PLACEBO_CLAUDE_CLI_MODEL", "sonnet")
ANTHROPIC_MODEL = os.environ.get("PLACEBO_ANTHROPIC_MODEL", "claude-sonnet-4-5")
ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages"

# Budget guard (output tokens)
TRIAL_OUTPUT_TOKEN_CAP = int(os.environ.get("PLACEBO_TRIAL_TOKEN_CAP", "250000"))
DAILY_OUTPUT_TOKEN_CAP = int(os.environ.get("PLACEBO_DAILY_TOKEN_CAP", "2000000"))

# Placebo arm
N_SIBLINGS = int(os.environ.get("PLACEBO_N_SIBLINGS", "128"))
BATCH_SIZE = 32
# Sibling requests in flight at once. The spec's design point was 32 (4 batches x 32); measured
# 64 in flight is ~3x faster for short sibling outputs (64 requests in 3.0 s vs 8.8 s at 32,
# 0 errors, 0 rate-limits).
PLACEBO_CONCURRENCY = int(os.environ.get("PLACEBO_CONCURRENCY", "64"))
MIN_DISTINCT_SIBLINGS = 96
MAX_EXTRA_BATCHES = 2
NEAR_DUP_CORR = 0.95
N_RANDOM_NULLS = 256

# Safety / fidelity
K_CHECKPOINTS = 8
FIDELITY_SIGNAL_MATCH = 0.95
FIDELITY_RETURN_REL = 0.10

# Verdict thresholds (pre-registered). Protocol v2 = two-arm design (PROTOCOL.md).
PROTOCOL_VERSION = 2.1          # v2.1 (2026-12-17 06:53 UTC) adds gate E6
TH_RANDOM_PCT = 0.95          # E1  timing skill: IS percentile vs exposure-matched random timing
TH_DSR = 0.95                 # E2  deflated Sharpe probability (N = siblings + lineage tries)
TH_HOLDOUT_RANDOM_PCT = 0.50  # E3  holdout percentile vs exposure-matched random timing
TH_MIN_HOLDOUT_TRADES = 3     # E3  minimum holdout trades for the persistence test
TH_MIN_TRADES = 30            # E4  minimum in-sample trades
TH_FAMILY_SKILL = 0.50        # E5  share of look-alikes that also show timing skill ...
TH_PLACEBO_PCT = 0.95         # E5  ... or the candidate beats this share of its look-alikes
TH_MIN_LOOKALIKES = 30        # E6  distinct AI look-alikes needed to judge E2/E5 (v2.1)
TH_HOLDOUT_SR = 0.0           # protocol v1 only (kept for old reports / tests)
N_FAMILY_NULLS = 64           # random-timing nulls per sibling bucket
MAX_FAMILY_BUCKETS = 16
N_REPLICATION_NULLS = 128

# Data / split
IS_FRACTION = 0.80
ASSETS = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
TIMEFRAMES = ["1h", "4h", "1d"]
# Exchange-maintenance gaps up to this many missing bars are kept as-is (never forward-filled);
# a larger gap splits the series and the largest gap-free segment is used.
MAX_GAP_BARS = {"1h": 24, "4h": 6, "1d": 2}
# The time-travel test runs on the most recent window (causality holds on any window).
TIME_TRAVEL_MAX_BARS = 20_000
DEFAULT_FEE_BPS = 10.0
DEFAULT_SLIPPAGE_BPS = 5.0

DISCLAIMER = ("PLACEBO tests strategies. It does not recommend trades. "
              "Past performance does not predict future results.")

# Paper forward trials: background refresh of live closed bars (Binance public market data)
FORWARD_LOOP_ENABLED = os.environ.get("PLACEBO_FORWARD_LOOP", "1") != "0"
FORWARD_INTERVAL_S = float(os.environ.get("PLACEBO_FORWARD_INTERVAL_S", "60"))

SANDBOX_TIMEOUT_S = 10.0
SANDBOX_STARTUP_ALLOWANCE_S = 25.0  # container start-up is not the strategy's time; Docker
                                    # Desktop cold starts with the bind mount were measured at ~15 s
SANDBOX_MEM_MB = 512


def load_env() -> None:
    """Load KEY=VALUE pairs from .env files without overwriting existing env vars."""
    # /etc/secrets/.env is where Render mounts a secret file named .env
    for p in (ROOT / ".env", ROOT.parent / ".env", Path("/etc/secrets/.env")):
        if not p.exists():
            continue
        try:
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k, v = k.strip(), v.strip().strip('"').strip("'")
                if k and v and k not in os.environ:
                    os.environ[k] = v
        except OSError:
            pass


load_env()


def is_ultra_served(model: str | None) -> bool:
    if not model:
        return False
    m = model.lower()
    return "deepseek" in m and "ultrafast" in m
