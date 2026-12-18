"""Deterministic choice manifests for strategies submitted directly in the strategy language.

Used when a trial starts from strategy-language JSON (e.g. a Strategy Doctor treatment) and the
parent's manifest does not fit. Every free numeric choice gets a range of roughly 0.5x-2x its
current value (thresholds +-50%), clamped to the schema limits.
"""
from __future__ import annotations

from typing import Any

FEATURE_INT = {"window": (2, 500), "n": (1, 200), "fast": (1, 200), "slow": (2, 500), "signal": (1, 200)}
FEATURE_FLOAT = {"k": (0.5, 5.0), "q": (0.01, 0.99)}
EXIT_LEAVES = {
    "stop_loss_pct": (0.1, 50.0, "float"),
    "take_profit_pct": (0.1, 200.0, "float"),
    "trailing_stop_pct": (0.1, 50.0, "float"),
    "max_hold_bars": (1, 1000, "int"),
    "min_hold_bars": (1, 1000, "int"),
}


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def _int_range(v: int, lo: int, hi: int) -> list[int] | None:
    a = max(lo, int(round(v * 0.5)))
    b = min(hi, max(int(round(v * 2.0)), v + 1))
    a = min(a, v)
    b = max(b, v)
    return [a, b] if b > a else None


def _float_range(v: float, lo: float, hi: float, spread: float = 0.5) -> list[float] | None:
    if v == 0:
        return None
    a, b = sorted((v * (1 - spread), v * (1 + spread)))
    a, b = max(lo, round(a, 4)), min(hi, round(b, 4))
    a, b = min(a, v), max(b, v)
    return [a, b] if b > a else None


def auto_manifest(strategy: dict, max_choices: int = 6) -> dict:
    feats: list[dict] = []
    exits: list[dict] = []
    thresholds: list[dict] = []
    for f in strategy.get("features") or []:
        fid = f.get("id")
        for p, (lo, hi) in FEATURE_INT.items():
            v = f.get(p)
            if isinstance(v, int) and not isinstance(v, bool):
                r = _int_range(v, lo, hi)
                if r:
                    feats.append({"path": f"features.{fid}.{p}", "type": "int", "range": r})
        for p, (lo, hi) in FEATURE_FLOAT.items():
            v = f.get(p)
            if _num(v):
                r = _float_range(float(v), lo, hi, 0.3)
                if r:
                    feats.append({"path": f"features.{fid}.{p}", "type": "float", "range": r})

    def walk(e: Any, path: str) -> None:
        if not isinstance(e, dict):
            return
        for key in ("all", "any"):
            if isinstance(e.get(key), list):
                for i, sub in enumerate(e[key]):
                    walk(sub, f"{path}.{key}[{i}]")
                return
        if "not" in e:
            walk(e["not"], f"{path}.not")
            return
        if "cmp" in e and _num(e.get("b")):
            r = _float_range(float(e["b"]), -1e9, 1e9)
            if r:
                thresholds.append({"path": f"{path}.b", "type": "float", "range": r})
            return
        for leaf, (lo, hi, typ) in EXIT_LEAVES.items():
            if leaf in e and _num(e[leaf]):
                v = e[leaf]
                r = (_int_range(int(v), int(lo), int(hi)) if typ == "int"
                     else _float_range(float(v), float(lo), float(hi)))
                if r:
                    exits.append({"path": f"{path}.{leaf}", "type": typ, "range": r})
                return
        if isinstance(e.get("atr_trail"), dict):
            at = e["atr_trail"]
            if _num(at.get("mult")):
                r = _float_range(float(at["mult"]), 0.5, 10.0)
                if r:
                    exits.append({"path": f"{path}.atr_trail.mult", "type": "float", "range": r})
            if isinstance(at.get("window"), int):
                r = _int_range(at["window"], 2, 500)
                if r:
                    exits.append({"path": f"{path}.atr_trail.window", "type": "int", "range": r})

    walk(strategy.get("entry"), "entry")
    walk(strategy.get("exit"), "exit")
    choices = (feats + exits + thresholds)[:max_choices]
    return {"family": "strategy-language submission (auto manifest)", "choices": choices}


def child_manifest(child: dict, registered: dict, max_choices: int = 6) -> dict:
    """Manifest for a treated (Strategy Doctor) child of a pre-registered strategy.

    Every registered choice that still fits the child is kept as registered, so the child's
    look-alikes get the same pre-registered freedom. Automatic ranges are added only for parameters
    the registered manifest does not cover (e.g. a filter the treatment added, or a value the
    treatment moved outside its registered range), up to `max_choices` in total.
    """
    from backend.dsl.paths import get_path, value_in_choice

    kept: list[dict] = []
    for ch in registered.get("choices") or []:
        if not isinstance(ch, dict) or "path" not in ch:
            continue
        try:
            val = get_path(child, ch["path"])
        except Exception:  # noqa: BLE001
            continue
        if value_in_choice(val, ch):
            kept.append(dict(ch))
    covered = {c["path"] for c in kept}
    added = [c for c in auto_manifest(child, max_choices=64)["choices"] if c["path"] not in covered]
    room = max(0, max_choices - len(kept))
    added = added[:room]
    family = registered.get("family") or "unspecified"
    return {"family": f"{family} (treated)", "choices": kept + added,
            "registered_kept": len(kept), "auto_added": len(added)}
