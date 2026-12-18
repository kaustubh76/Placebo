"""Canonical hashing, sibling validation, manifest sampling, correlation filter."""
from __future__ import annotations

import copy
import hashlib
import json
from typing import Any

import numpy as np

from backend.dsl.compile import validate_strategy
from backend.dsl.paths import count_changed_choices, sample_choice_value, set_path, value_in_choice


def _norm_number(x: Any) -> Any:
    if isinstance(x, bool):
        return x
    if isinstance(x, float):
        if x.is_integer():
            return int(x)
        return round(x, 6)
    return x


def _renumber(strategy: dict) -> dict:
    """Map feature ids to f1..fn in order and rewrite operand references accordingly."""
    s = copy.deepcopy(strategy)
    feats = s.get("features") or []
    mapping: dict[str, str] = {}
    for i, f in enumerate(feats):
        old = f.get("id")
        new = f"f{i + 1}"
        if isinstance(old, str):
            mapping[old] = new
    for i, f in enumerate(feats):
        f["id"] = f"f{i + 1}"
        if f.get("op") == "lag" and isinstance(f.get("src"), str) and f["src"] in mapping:
            f["src"] = mapping[f["src"]]

    def rewrite(expr: Any) -> Any:
        if isinstance(expr, dict):
            out = {}
            for k, v in expr.items():
                if k in ("a", "b") and isinstance(v, str) and v in mapping:
                    out[k] = mapping[v]
                else:
                    out[k] = rewrite(v)
            return out
        if isinstance(expr, list):
            return [rewrite(x) for x in expr]
        return expr

    s["entry"] = rewrite(s.get("entry"))
    s["exit"] = rewrite(s.get("exit"))
    return s


def canonical_json(strategy: dict) -> str:
    s = _renumber(strategy)

    def walk(x: Any) -> Any:
        if isinstance(x, dict):
            return {k: walk(v) for k, v in sorted(x.items())}
        if isinstance(x, list):
            return [walk(v) for v in x]
        return _norm_number(x)

    return json.dumps(walk(s), separators=(",", ":"), sort_keys=True)


def canonical_hash(strategy: dict) -> str:
    return hashlib.sha256(canonical_json(strategy).encode("utf-8")).hexdigest()


def validate_sibling(candidate: dict, sibling: Any, manifest: dict) -> tuple[bool, list[str]]:
    errs = validate_strategy(sibling)
    if errs:
        return False, errs[:5]
    for k in ("asset", "timeframe", "direction"):
        if sibling.get(k) != candidate.get(k):
            errs.append(f"{k} differs from candidate")
    for ch in manifest.get("choices", []):
        try:
            from backend.dsl.paths import get_path
            val = get_path(sibling, ch["path"])
        except Exception as exc:  # noqa: BLE001
            errs.append(f"manifest path {ch['path']}: {exc}")
            continue
        if not value_in_choice(val, ch):
            errs.append(f"manifest path {ch['path']}: value {val!r} outside range/options")
    changed = count_changed_choices(candidate, sibling, manifest)
    if changed < 2:
        errs.append(f"only {changed} manifest choice(s) changed (need >= 2)")
    return len(errs) == 0, errs[:8]


def manifest_sample(candidate: dict, manifest: dict, rng: np.random.Generator,
                    count: int) -> list[dict]:
    """Deterministic LLM-free siblings: pick >=2 choices and set values from their ranges."""
    choices = manifest.get("choices", [])
    out: list[dict] = []
    if not choices:
        return out
    tries = 0
    while len(out) < count and tries < count * 20:
        tries += 1
        k = int(rng.integers(2, min(4, len(choices)) + 1)) if len(choices) >= 2 else 1
        idx = rng.choice(len(choices), size=k, replace=False)
        sib = copy.deepcopy(candidate)
        try:
            for i in idx:
                ch = choices[int(i)]
                sib = set_path(sib, ch["path"], sample_choice_value(ch, rng))
        except Exception:  # noqa: BLE001
            continue
        ok, _ = validate_sibling(candidate, sib, manifest)
        if ok:
            out.append(sib)
    return out


def max_abs_corr(a: np.ndarray, b: np.ndarray) -> float:
    """Pearson correlation on aligned finite daily returns."""
    a = np.asarray(a, dtype=float)
    b = np.asarray(b, dtype=float)
    n = min(len(a), len(b))
    if n < 3:
        return 0.0
    a, b = a[:n], b[:n]
    mask = np.isfinite(a) & np.isfinite(b)
    if mask.sum() < 3:
        return 0.0
    a, b = a[mask], b[mask]
    sa, sb = a.std(), b.std()
    if sa <= 0 or sb <= 0:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1])
