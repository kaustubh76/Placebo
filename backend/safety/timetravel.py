"""Safety phase: time-travel test + static fill-timing / look-ahead flags."""
from __future__ import annotations

import ast
from typing import Callable

import numpy as np
import pandas as pd

from backend.config import K_CHECKPOINTS

RunBatch = Callable[[list[pd.DataFrame]], list[np.ndarray]]


# ----------------------------------------------------------------------------- static AST
def _call_name(node: ast.AST) -> str | None:
    if isinstance(node, ast.Call):
        f = node.func
        if isinstance(f, ast.Attribute):
            return f.attr
        if isinstance(f, ast.Name):
            return f.id
    return None


def _const_value(node: ast.AST):
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
        v = _const_value(node.operand)
        return -v if isinstance(v, (int, float)) else None
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.UAdd):
        return _const_value(node.operand)
    return None


def _const_arg(node: ast.Call, pos: int = 0):
    if len(node.args) > pos:
        v = _const_value(node.args[pos])
        if v is not None:
            return v
    for kw in node.keywords:
        if kw.arg in ("periods", "n"):
            v = _const_value(kw.value)
            if v is not None:
                return v
    return None


class _StaticVisitor(ast.NodeVisitor):
    def __init__(self) -> None:
        self.warnings: list[dict] = []
        self.violations: list[dict] = []

    def _warn(self, node: ast.AST, rule: str, message: str) -> None:
        self.warnings.append({"line": getattr(node, "lineno", None), "rule": rule,
                              "message": message})

    def _violate(self, node: ast.AST, rule: str, message: str) -> None:
        self.violations.append({"line": getattr(node, "lineno", None), "rule": rule,
                                "message": message})

    def visit_Call(self, node: ast.Call) -> None:
        name = _call_name(node)
        if name == "shift":
            arg = _const_arg(node)
            if isinstance(arg, (int, float)) and arg < 0:
                self._warn(node, "shift_negative", f"shift({arg}) reads future bars")
        elif name == "pct_change":
            arg = _const_arg(node)
            if isinstance(arg, (int, float)) and arg < 0:
                self._warn(node, "pct_change_negative", f"pct_change({arg}) reads future bars")
        elif name in ("rolling", "expanding"):
            for kw in node.keywords:
                if kw.arg == "center" and isinstance(kw.value, ast.Constant) and kw.value.value:
                    self._warn(node, "rolling_center", "rolling(center=True) uses future bars")
        elif name in ("bfill", "backfill"):
            self._warn(node, "bfill", "backfill fills with future values")
        elif name == "fillna":
            for kw in node.keywords:
                if kw.arg == "method" and isinstance(kw.value, ast.Constant) and kw.value.value in ("bfill", "backfill"):
                    self._warn(node, "bfill", "fillna(method='bfill') uses future values")
        elif name in ("min", "max", "mean"):
            # full-series normalisation heuristic: not chained on a rolling/ewm/expanding window
            f = node.func
            if isinstance(f, ast.Attribute):
                src = f.value
                chained_window = False
                while isinstance(src, (ast.Attribute, ast.Call)):
                    cname = _call_name(src)
                    if cname in ("rolling", "ewm", "expanding"):
                        chained_window = True
                        break
                    src = src.value if isinstance(src, ast.Attribute) else src.func
                    if not isinstance(src, (ast.Attribute, ast.Call)):
                        break
                if not chained_window:
                    self._warn(node, "full_series_stat",
                               f".{name}() over a whole series can leak future information")
        self.generic_visit(node)

    def visit_Name(self, node: ast.Name) -> None:
        if "future" in node.id.lower():
            self._warn(node, "future_identifier", f"identifier {node.id!r} mentions future")
        self.generic_visit(node)

    def visit_Subscript(self, node: ast.Subscript) -> None:
        sl = node.slice
        if isinstance(sl, ast.BinOp) and isinstance(sl.op, ast.Add):
            if isinstance(sl.right, ast.Constant) and isinstance(sl.right.value, int) and sl.right.value > 0:
                self._warn(node, "forward_index", "indexing with i + n can read a future bar")
        self.generic_visit(node)

    def visit_BinOp(self, node: ast.BinOp) -> None:
        if isinstance(node.op, ast.Mult):
            left_same_bar = _is_same_bar_return(node.left)
            right_same_bar = _is_same_bar_return(node.right)
            left_shifted = _contains_call(node.left, "shift")
            right_shifted = _contains_call(node.right, "shift")
            if (left_same_bar and not right_shifted) or (right_same_bar and not left_shifted):
                self._violate(node, "same_bar_fill",
                              "signal multiplied by a same-bar return without shift(1) "
                              "(fills at the bar that produced the signal)")
        self.generic_visit(node)


def _contains_call(node: ast.AST, name: str) -> bool:
    for n in ast.walk(node):
        if _call_name(n) == name:
            return True
    return False


def _is_same_bar_return(node: ast.AST) -> bool:
    """Heuristic: an expression computing a return from the current bar's close/open."""
    if isinstance(node, ast.Call) and _call_name(node) == "pct_change":
        arg = _const_arg(node)
        return not (isinstance(arg, (int, float)) and arg > 0) and not _contains_call(node, "shift")
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Sub, ast.Div)):
        names = {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}
        attrs = {n.attr for n in ast.walk(node) if isinstance(n, ast.Attribute)}
        consts = {n.value for n in ast.walk(node) if isinstance(n, ast.Constant)}
        uses_price = bool(names & {"close", "open"}) or bool(attrs & {"close", "open"})
        if uses_price and (1 in consts or 1.0 in consts) and not _contains_call(node, "shift"):
            return True
    return False


def static_analysis(source: str) -> dict:
    try:
        tree = ast.parse(source)
    except SyntaxError as exc:
        return {"warnings": [], "violations": [], "parse_error": f"SyntaxError: {exc}"}
    v = _StaticVisitor()
    v.visit(tree)
    return {"warnings": v.warnings, "violations": v.violations, "parse_error": None}


# ----------------------------------------------------------------------------- dynamic
def time_travel_frames(df: pd.DataFrame, k: int = K_CHECKPOINTS,
                       seed: int = 42) -> tuple[list[int], list[pd.DataFrame]]:
    """Build the 2k frames: truncated and post-t-shuffled for each checkpoint t."""
    n = len(df)
    rng = np.random.default_rng(seed)
    t_list = [int(np.floor(n * i / (k + 1))) for i in range(1, k + 1)]
    frames: list[pd.DataFrame] = []
    for t in t_list:
        frames.append(df.iloc[:t])
        shuf = df.copy()
        tail = df.iloc[t:].to_numpy()
        perm = rng.permutation(len(tail))
        shuf.iloc[t:] = tail[perm]
        frames.append(shuf)
    return t_list, frames


def time_travel_test(df: pd.DataFrame, run_batch: RunBatch | None, k: int = K_CHECKPOINTS,
                     seed: int = 42, precomputed: list | None = None) -> dict:
    """Run the original on truncated data and on data with post-t bars shuffled.

    Returns {"pass": bool, "checkpoints": [...], "first_diff": {...} | None, "error": str | None}.
    `precomputed` may supply the 2k outputs (in the order of time_travel_frames) to avoid a
    second sandbox run.
    """
    n = len(df)
    if n < k + 10:
        return {"pass": False, "checkpoints": [], "first_diff": None,
                "error": f"not enough bars for time-travel test ({n})"}
    t_list, frames = time_travel_frames(df, k=k, seed=seed)
    if precomputed is not None:
        outs = precomputed
    else:
        try:
            outs = run_batch(frames)
        except Exception as exc:  # noqa: BLE001
            return {"pass": False, "checkpoints": [], "first_diff": None, "error": str(exc)[:500]}
    checkpoints = []
    first_diff = None
    ok = True
    for i, t in enumerate(t_list):
        trunc = np.asarray(outs[2 * i], dtype=float)[:t]
        shuf = np.asarray(outs[2 * i + 1], dtype=float)[:t]
        if len(trunc) != t or len(shuf) != t:
            ok = False
            checkpoints.append({"t": t, "match": False, "error": "wrong signal length"})
            if first_diff is None:
                first_diff = {"checkpoint": t, "bar": None, "time": None,
                              "reason": "signal length mismatch"}
            continue
        a = np.nan_to_num(trunc, nan=0.0)
        b = np.nan_to_num(shuf, nan=0.0)
        diff = np.flatnonzero(a != b)
        match = len(diff) == 0
        checkpoints.append({"t": int(t), "time": str(df.index[t]), "match": bool(match),
                            "diffs": int(len(diff))})
        if not match:
            ok = False
            if first_diff is None:
                j = int(diff[0])
                first_diff = {"checkpoint": int(t), "bar": j, "time": str(df.index[j]),
                              "trunc_value": float(a[j]), "shuffled_value": float(b[j])}
    return {"pass": bool(ok), "checkpoints": checkpoints, "first_diff": first_diff, "error": None}


def safety_report(df: pd.DataFrame, source: str | None, run_batch: RunBatch | None,
                  is_python: bool, k: int = K_CHECKPOINTS, seed: int = 42,
                  precomputed: list | None = None) -> dict:
    static = static_analysis(source) if source else {"warnings": [], "violations": [], "parse_error": None}
    if not is_python:
        return {
            "pass": True, "dynamic": None, "static": static, "first_diff": None,
            "note": "no executable original (Pine/English): translated strategy is causal by construction",
            "error": None,
        }
    if static.get("violations"):
        v = static["violations"][0]
        return {
            "pass": False, "dynamic": None, "static": static,
            "first_diff": {"line": v["line"], "reason": v["message"], "rule": v["rule"]},
            "note": "fill-timing violation detected statically",
            "error": None,
        }
    if run_batch is None and precomputed is None:
        return {"pass": False, "dynamic": None, "static": static, "first_diff": None,
                "note": "no sandbox runner", "error": "missing runner"}
    dyn = time_travel_test(df, run_batch, k=k, seed=seed, precomputed=precomputed)
    if dyn.get("error"):
        return {"pass": False, "dynamic": dyn, "static": static, "first_diff": None,
                "note": "original could not be executed", "error": dyn["error"]}
    first = dyn.get("first_diff")
    if first and first.get("time") is not None and static.get("warnings"):
        # attach the nearest static warning line for the report, if any
        first["static_hint"] = static["warnings"][0]
    return {"pass": bool(dyn["pass"]), "dynamic": dyn, "static": static, "first_diff": first,
            "note": None, "error": None}
