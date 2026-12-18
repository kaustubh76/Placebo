"""Probability of backtest overfitting via CSCV (Bailey, Borwein, Lopez de Prado, Zhu)."""
from __future__ import annotations

import itertools
import math

import numpy as np
from scipy.stats import rankdata


def _sharpe_cols(mat: np.ndarray) -> np.ndarray:
    """Non-annualised Sharpe per column (mat is T x M)."""
    mu = mat.mean(axis=0)
    sd = mat.std(axis=0, ddof=1)
    out = np.zeros(mat.shape[1], dtype=float)
    ok = sd > 0
    out[ok] = mu[ok] / sd[ok]
    return out


def cscv_pbo(returns_matrix: np.ndarray, S: int = 10) -> dict:
    """returns_matrix: T x M (candidate in column 0, then siblings)."""
    mat = np.asarray(returns_matrix, dtype=float)
    if mat.ndim != 2 or mat.shape[1] < 2:
        return {"pbo": 0.0, "combinations": 0, "note": "matrix too small"}
    T, M = mat.shape
    T_trim = (T // S) * S
    if T_trim < S * 2:
        return {"pbo": 0.0, "combinations": 0, "note": "too few rows"}
    mat = mat[T - T_trim:, :]  # drop oldest remainder
    block = T_trim // S
    blocks = [mat[i * block:(i + 1) * block, :] for i in range(S)]
    train_size = S // 2
    lambdas = []
    for train_idx in itertools.combinations(range(S), train_size):
        train_set = set(train_idx)
        train = np.vstack([blocks[i] for i in train_idx])
        test = np.vstack([blocks[i] for i in range(S) if i not in train_set])
        sr_train = _sharpe_cols(train)
        sr_test = _sharpe_cols(test)
        best = int(np.argmax(sr_train))
        ranks = rankdata(sr_test, method="average")
        omega = float(ranks[best]) / (M + 1.0)
        omega = min(max(omega, 1e-9), 1.0 - 1e-9)
        lambdas.append(math.log(omega / (1.0 - omega)))
    lam = np.asarray(lambdas)
    pbo = float(np.mean(lam <= 0.0))
    return {
        "pbo": pbo,
        "combinations": int(len(lam)),
        "mean_lambda": float(lam.mean()),
        "median_lambda": float(np.median(lam)),
        "note": None,
    }
