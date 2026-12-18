"""The inert placebo arm: random-timing strategies with the candidate's exposure and turnover.

Each null strategy has the candidate's trade count and average holding period. Entry bars are
drawn uniformly without replacement and holding periods are geometric with the same mean, so the
null spends about the same share of time in the market and pays about the same costs -- only the
*timing* is random. Overlapping trades are pushed forward so trades never overlap.

Protocol v1 had a bug here: the signal was set only on the entry bar, so every random trade lasted
one bar. Signals are *states* (the position wanted after each bar), so the position is now held
from entry to exit.

`batch_daily_returns` evaluates many signal paths at once with exactly the fill and cost model of
`backend.engine.backtest.backtest` (next-open fills, fee + slippage per side), which is what makes
thousands of nulls per trial affordable.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

_CHUNK = 32


def _resolve_trades(n_bars: int, trade_count: int, avg_hold_bars: float,
                    rng: np.random.Generator) -> tuple[list[int], list[int]]:
    if n_bars < 3 or trade_count <= 0:
        return [], []
    trade_count = int(min(trade_count, max(1, (n_bars - 1) // 2)))
    mean_hold = max(float(avg_hold_bars), 1.0)
    entries = np.sort(rng.choice(n_bars - 1, size=trade_count, replace=False)).tolist()
    holds = rng.geometric(p=min(1.0, 1.0 / mean_hold), size=trade_count).tolist()
    es: list[int] = []
    xs: list[int] = []
    prev_exit = -1
    last = n_bars - 1
    for e, h in zip(entries, holds):
        if e <= prev_exit:
            e = prev_exit + 1
        if e >= last:
            break
        x = e + max(int(h), 1)
        if x > last:
            x = last
        if x <= e:
            break
        es.append(e)
        xs.append(x)
        prev_exit = x
    return es, xs


def generate_random_signals(n_bars: int, trade_count: int, avg_hold_bars: float,
                            rng: np.random.Generator, direction: str = "long_only") -> np.ndarray:
    """One random-timing signal path: 1 from each entry bar up to (excluding) its exit bar."""
    sig = np.zeros(n_bars, dtype=np.int8)
    es, xs = _resolve_trades(n_bars, trade_count, avg_hold_bars, rng)
    if not es:
        return sig
    d = np.zeros(n_bars + 1, dtype=np.int32)
    np.add.at(d, np.asarray(es), 1)
    np.add.at(d, np.asarray(xs), -1)
    sig[:] = (np.cumsum(d[:-1]) > 0).astype(np.int8)
    return sig


def random_signal_matrix(n_bars: int, trade_count: int, avg_hold_bars: float, k: int,
                         rng: np.random.Generator) -> np.ndarray:
    out = np.zeros((k, n_bars), dtype=np.int8)
    for i in range(k):
        out[i] = generate_random_signals(n_bars, trade_count, avg_hold_bars, rng)
    return out


def day_end_index(index) -> np.ndarray:
    """Positions of the last bar of each UTC day (the equity sample `daily_returns` uses)."""
    idx = pd.DatetimeIndex(pd.to_datetime(index, utc=True))
    days = idx.normalize().asi8
    if len(days) == 0:
        return np.zeros(0, dtype=np.int64)
    last = np.r_[days[1:] != days[:-1], True]
    return np.flatnonzero(last)


def batch_daily_returns(opens: np.ndarray, closes: np.ndarray, sig_matrix: np.ndarray,
                        day_end_idx: np.ndarray, fee_bps: float, slippage_bps: float,
                        fraction: float = 1.0, gross_too: bool = False):
    """Daily returns for each row of `sig_matrix` (long/flat), identical to `backtest()`.

    Returns (net[k, D-1], gross[k, D-1] or None).
    """
    opens = np.asarray(opens, dtype=float)
    closes = np.asarray(closes, dtype=float)
    k, n = sig_matrix.shape
    d = len(day_end_idx)
    net_out = np.zeros((k, max(d - 1, 0)))
    gross_out = np.zeros((k, max(d - 1, 0))) if gross_too else None
    if n == 0 or d < 2:
        return net_out, gross_out
    prev_close = np.empty(n, dtype=float)
    prev_close[0] = opens[0]
    prev_close[1:] = closes[:-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        r_gap = opens / prev_close - 1.0      # previous close -> this open
        r_same = closes / prev_close - 1.0    # held through the bar
        r_new = closes / opens - 1.0          # entered at this open
    frac = float(fraction)
    cost_rate = (float(fee_bps) + float(slippage_bps)) / 1e4 * frac
    for a in range(0, k, _CHUNK):
        s = (sig_matrix[a:a + _CHUNK] > 0).astype(np.int8)
        p = np.zeros_like(s)
        p[:, 1:] = s[:, :-1]
        prev_p = np.zeros_like(p)
        prev_p[:, 1:] = p[:, :-1]
        changed = p != prev_p
        pf = p.astype(float)
        pre = np.where(changed, prev_p * frac * r_gap, 0.0)
        post = np.where(changed, pf * frac * r_new, pf * frac * r_same)
        gross_f = (1.0 + pre) * (1.0 + post)
        cost = np.where(changed, cost_rate * np.abs(p - prev_p), 0.0)
        eq = np.cumprod((1.0 - cost) * gross_f, axis=1)[:, day_end_idx]
        net_out[a:a + _CHUNK] = eq[:, 1:] / eq[:, :-1] - 1.0
        if gross_too:
            eqg = np.cumprod(gross_f, axis=1)[:, day_end_idx]
            gross_out[a:a + _CHUNK] = eqg[:, 1:] / eqg[:, :-1] - 1.0
    return net_out, gross_out


def row_nonannual_sharpes(rets: np.ndarray) -> np.ndarray:
    """Per-row mean/std(ddof=1); 0 where undefined (matches rank.nonannual_sharpe)."""
    if rets.size == 0 or rets.shape[1] < 2:
        return np.zeros(rets.shape[0])
    mu = rets.mean(axis=1)
    sd = rets.std(axis=1, ddof=1)
    with np.errstate(divide="ignore", invalid="ignore"):
        out = np.where(sd > 0, mu / sd, 0.0)
    return np.nan_to_num(out, nan=0.0, posinf=0.0, neginf=0.0)


def _sharpe_1d(r: np.ndarray) -> float:
    if r.size < 2:
        return 0.0
    sd = float(r.std(ddof=1))
    if not np.isfinite(sd) or sd <= 0:
        return 0.0
    return float(r.mean() / sd)


class NullBank:
    """Random-timing nulls on one market slice (fixed fee/slippage/fraction).

    A long/flat path is a set of non-overlapping holding intervals, so its log-equity at every
    day end is a sum of prefix-sum differences plus one term per entry and exit. That is exact
    (same factors as `backtest()`), and costs O(days + trades) per path instead of O(bars).
      held bar t (no change)   : 1 + f*(close_t/close_{t-1} - 1)
      entry bar a (0 -> 1)     : (1 - c*f) * (1 + f*(close_a/open_a - 1))
      exit bar b+1 (1 -> 0)    : (1 - c*f) * (1 + f*(open_{b+1}/close_b - 1))
    """

    def __init__(self, df: pd.DataFrame, fee_bps: float, slippage_bps: float, seed: int,
                 fraction: float = 1.0):
        self.n = len(df)
        self.opens = df["open"].to_numpy(dtype=float)
        self.closes = df["close"].to_numpy(dtype=float)
        self.day_end = day_end_index(df.index)
        self.fee = float(fee_bps)
        self.slip = float(slippage_bps)
        self.seed = int(seed)
        f = float(fraction)
        self.fraction = f
        n = self.n
        prev_close = np.empty(n, dtype=float)
        if n:
            prev_close[0] = self.opens[0]
            prev_close[1:] = self.closes[:-1]
        with np.errstate(divide="ignore", invalid="ignore"):
            self.l_same = np.log1p(f * (self.closes / prev_close - 1.0))
            self.l_new = np.log1p(f * (self.closes / self.opens - 1.0))
            self.l_gap = np.log1p(f * (self.opens / prev_close - 1.0))
        self.l_cost = float(np.log1p(-(self.fee + self.slip) / 1e4 * f))
        self.cum_same = np.concatenate([[0.0], np.cumsum(self.l_same)])

    def rng(self, *tag: int) -> np.random.Generator:
        return np.random.default_rng([self.seed, *[int(t) for t in tag]])

    def signals(self, trade_count: int, avg_hold: float, k: int, *tag: int) -> np.ndarray:
        return random_signal_matrix(self.n, int(trade_count), float(avg_hold), int(k), self.rng(*tag))

    def _log_equity(self, held_a: np.ndarray, held_b: np.ndarray, with_cost: bool) -> np.ndarray:
        """Log-equity at each day end for holding intervals [a_i, b_i] (bars with position 1)."""
        de = self.day_end
        m = len(held_a)
        if m == 0:
            return np.zeros(len(de))
        cx = self.cum_same
        lc = self.l_cost if with_cost else 0.0
        full = cx[held_b + 1] - cx[held_a + 1]           # held bars after the entry bar
        s_full = np.concatenate([[0.0], np.cumsum(full)])
        k_full = np.searchsorted(held_b, de, side="right")
        k = np.minimum(k_full, m - 1)
        a_k = held_a[k]
        partial = np.where((k_full < m) & (a_k + 1 <= de), cx[de + 1] - cx[np.minimum(a_k + 1, self.n)], 0.0)
        ent = np.concatenate([[0.0], np.cumsum(self.l_new[held_a] + lc)])
        k_ent = np.searchsorted(held_a, de, side="right")
        exits = held_b + 1
        exits = exits[exits <= self.n - 1]
        ex = np.concatenate([[0.0], np.cumsum(self.l_gap[exits] + lc)])
        k_ex = np.searchsorted(exits, de, side="right")
        return s_full[k_full] + partial + ent[k_ent] + ex[k_ex]

    def path_daily_returns(self, trade_count: int, avg_hold: float, rng: np.random.Generator,
                           with_cost: bool = True) -> np.ndarray:
        es, xs = _resolve_trades(self.n, int(trade_count), float(avg_hold), rng)
        a = np.asarray(es, dtype=np.int64) + 1
        b = np.asarray(xs, dtype=np.int64)
        le = self._log_equity(a, b, with_cost)
        return np.expm1(np.diff(le))

    def sharpes(self, trade_count: int, avg_hold: float, k: int, *tag: int,
                gross_too: bool = False) -> tuple[np.ndarray, np.ndarray | None]:
        """Non-annualised Sharpes of k random-timing nulls (net, and gross if asked)."""
        rng = self.rng(*tag)
        net = np.zeros(int(k))
        gross = np.zeros(int(k)) if gross_too else None
        for i in range(int(k)):
            es, xs = _resolve_trades(self.n, int(trade_count), float(avg_hold), rng)
            a = np.asarray(es, dtype=np.int64) + 1
            b = np.asarray(xs, dtype=np.int64)
            net[i] = _sharpe_1d(np.expm1(np.diff(self._log_equity(a, b, True))))
            if gross_too:
                gross[i] = _sharpe_1d(np.expm1(np.diff(self._log_equity(a, b, False))))
        return net, gross

    def daily_returns(self, sig_matrix: np.ndarray) -> np.ndarray:
        net, _ = batch_daily_returns(self.opens, self.closes, sig_matrix, self.day_end, self.fee,
                                     self.slip, fraction=self.fraction)
        return net


def run_random_nulls(df_is, engine_backtest, trade_count: int, avg_hold_bars: float,
                     n_nulls: int, seed: int, fee_bps: float, slippage_bps: float,
                     direction: str = "long_only") -> list[float]:
    """IS non-annualised Sharpe for each null (kept for callers of the v1 API)."""
    bank = NullBank(df_is, fee_bps, slippage_bps, seed)
    net, _ = bank.sharpes(trade_count, avg_hold_bars, n_nulls, 1)
    return [float(x) for x in net]
