"""Deflated Sharpe probability (Bailey & Lopez de Prado, 2014).

All Sharpes here are non-annualised (same frequency as the return series), T = number of
return observations, N = number of distinct placebo siblings tested.
"""
from __future__ import annotations

import math

import numpy as np
from scipy.stats import kurtosis, norm, skew

EULER_GAMMA = 0.5772156649015329


def deflated_sharpe(sr_star: float, placebo_srs: list[float] | np.ndarray,
                    returns: np.ndarray | list[float], n_trials: int | None = None) -> dict:
    """`n_trials` (protocol v2) lets the lineage's earlier variants raise N above the number of
    siblings; the Sharpe variance still comes from the siblings."""
    r = np.asarray(returns, dtype=float)
    r = r[np.isfinite(r)]
    T = int(len(r))
    srs = np.asarray(placebo_srs, dtype=float)
    srs = srs[np.isfinite(srs)]
    N = max(int(len(srs)), int(n_trials or 0), 2)
    if T < 3:
        return {"dsr": 0.0, "sr0": 0.0, "T": T, "N": N, "skew": 0.0, "kurt": 3.0,
                "v_sr": 0.0, "note": "too few observations"}
    v_sr = float(np.var(srs, ddof=1)) if len(srs) >= 2 else 0.0
    v_sr = max(v_sr, 0.0)
    sr0 = math.sqrt(v_sr) * (
        (1.0 - EULER_GAMMA) * norm.ppf(1.0 - 1.0 / N)
        + EULER_GAMMA * norm.ppf(1.0 - 1.0 / (N * math.e))
    )
    sk = float(skew(r))
    ku = float(kurtosis(r, fisher=False))
    denom = 1.0 - sk * sr_star + ((ku - 1.0) / 4.0) * sr_star * sr_star
    denom = max(denom, 1e-12)
    z = (sr_star - sr0) * math.sqrt(T - 1.0) / math.sqrt(denom)
    dsr = float(norm.cdf(z))
    return {"dsr": dsr, "sr0": float(sr0), "T": T, "N": N, "skew": sk, "kurt": ku,
            "v_sr": v_sr, "z": float(z), "denom": float(denom)}


# ----------------------------------------------------------------------------- honest-N what-ifs
# The functions below re-evaluate the same formula for other N, from a stored `dsr_detail`.
# They never feed the verdict: `deflated_sharpe` above is what the protocol uses.

def expected_max_sr(v_sr: float, n: float) -> float:
    """SR0: the Sharpe the best of N variants reaches by luck (non-annualised), N >= 2."""
    n = max(float(n), 2.0)
    return math.sqrt(max(float(v_sr), 0.0)) * (
        (1.0 - EULER_GAMMA) * norm.ppf(1.0 - 1.0 / n)
        + EULER_GAMMA * norm.ppf(1.0 - 1.0 / (n * math.e))
    )


def dsr_at(sr_star: float, v_sr: float, T: int, sk: float, ku: float, n: float) -> float:
    """Deflated Sharpe probability for a given N, holding the variants' Sharpe spread fixed."""
    if T < 3:
        return 0.0
    denom = max(1.0 - sk * sr_star + ((ku - 1.0) / 4.0) * sr_star * sr_star, 1e-12)
    z = (sr_star - expected_max_sr(v_sr, n)) * math.sqrt(T - 1.0) / math.sqrt(denom)
    return float(norm.cdf(z))


def breakeven_n(sr_star: float, v_sr: float, T: int, sk: float, ku: float,
                threshold: float = 0.95, n_max: float = 1e12) -> float | None:
    """Largest N whose DSR is still >= threshold (DSR falls as N grows).

    Returns None when even N = 2 fails, and math.inf when N never matters (no Sharpe spread among
    the variants, so luck cannot raise the bar) or the edge survives past `n_max`.
    """
    if dsr_at(sr_star, v_sr, T, sk, ku, 2.0) < threshold:
        return None
    if v_sr <= 0.0 or dsr_at(sr_star, v_sr, T, sk, ku, n_max) >= threshold:
        return math.inf
    lo, hi = math.log(2.0), math.log(n_max)       # dsr(lo) >= threshold > dsr(hi)
    for _ in range(200):
        mid = 0.5 * (lo + hi)
        if dsr_at(sr_star, v_sr, T, sk, ku, math.exp(mid)) >= threshold:
            lo = mid
        else:
            hi = mid
        if hi - lo < 1e-9:
            break
    n = math.floor(math.exp(lo))
    # floor() can land one below the true integer boundary; step up while it still passes
    while dsr_at(sr_star, v_sr, T, sk, ku, n + 1) >= threshold:
        n += 1
    return float(n)
