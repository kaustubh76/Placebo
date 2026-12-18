"""Sharpe ratios and the placebo percentile."""
from __future__ import annotations

import numpy as np
import pandas as pd

ANNUALIZATION = 365.0  # crypto trades every day


def nonannual_sharpe(returns: np.ndarray | pd.Series) -> float:
    r = np.asarray(returns, dtype=float)
    r = r[np.isfinite(r)]
    if len(r) < 2:
        return 0.0
    sd = float(np.std(r, ddof=1))
    if sd <= 0 or not np.isfinite(sd):
        return 0.0
    return float(np.mean(r) / sd)


def sharpe(returns: np.ndarray | pd.Series, periods_per_year: float = ANNUALIZATION) -> float:
    return nonannual_sharpe(returns) * float(np.sqrt(periods_per_year))


def placebo_percentile(sr_star: float, placebo_srs: list[float] | np.ndarray) -> float:
    """pct = (1 + #{placebo SR < SR*}) / (N + 1); ties count below the candidate."""
    srs = np.asarray(placebo_srs, dtype=float)
    srs = srs[np.isfinite(srs)]
    n = len(srs)
    if n == 0:
        return 0.5
    return float((1 + int(np.sum(srs < sr_star))) / (n + 1))


def random_percentile(sr_star: float, null_srs: list[float] | np.ndarray) -> float:
    srs = np.asarray(null_srs, dtype=float)
    srs = srs[np.isfinite(srs)]
    if len(srs) == 0:
        return 0.5
    return float(np.sum(srs < sr_star) / len(srs))
