"""Resolve and set manifest paths like 'features.f1.window' or 'entry.all[1].b'."""
from __future__ import annotations

import copy
import re
from typing import Any

_TOKEN = re.compile(r"([A-Za-z_][A-Za-z0-9_]*)|\[(\d+)\]")


def parse_path(path: str) -> list[str | int]:
    tokens: list[str | int] = []
    pos = 0
    path = path.strip()
    while pos < len(path):
        if path[pos] == ".":
            pos += 1
            continue
        m = _TOKEN.match(path, pos)
        if not m:
            raise ValueError(f"invalid manifest path: {path!r} at {pos}")
        if m.group(1) is not None:
            tokens.append(m.group(1))
        else:
            tokens.append(int(m.group(2)))
        pos = m.end()
    if not tokens:
        raise ValueError("empty manifest path")
    return tokens


def _step(cur: Any, tok: str | int, path: str) -> Any:
    if isinstance(tok, int):
        if not isinstance(cur, list):
            raise KeyError(f"{path}: expected list at token {tok}")
        return cur[tok]
    if isinstance(cur, dict):
        if tok in cur:
            return cur[tok]
        raise KeyError(f"{path}: key {tok!r} not found")
    if isinstance(cur, list):
        # list of objects addressed by their "id"
        for item in cur:
            if isinstance(item, dict) and item.get("id") == tok:
                return item
        raise KeyError(f"{path}: no list item with id {tok!r}")
    raise KeyError(f"{path}: cannot descend into {type(cur).__name__} with {tok!r}")


def get_path(obj: Any, path: str) -> Any:
    cur = obj
    for tok in parse_path(path):
        cur = _step(cur, tok, path)
    return cur


def set_path(obj: Any, path: str, value: Any) -> Any:
    """Return a deep copy of obj with the path set to value."""
    out = copy.deepcopy(obj)
    tokens = parse_path(path)
    cur = out
    for tok in tokens[:-1]:
        cur = _step(cur, tok, path)
    last = tokens[-1]
    if isinstance(last, int):
        if not isinstance(cur, list):
            raise KeyError(f"{path}: expected list at last token")
        cur[last] = value
    elif isinstance(cur, dict):
        if last not in cur:
            raise KeyError(f"{path}: key {last!r} not found")
        cur[last] = value
    elif isinstance(cur, list):
        for item in cur:
            if isinstance(item, dict) and item.get("id") == last:
                item.clear()
                item.update(value)
                return out
        raise KeyError(f"{path}: no list item with id {last!r}")
    else:
        raise KeyError(f"{path}: cannot set on {type(cur).__name__}")
    return out


def value_in_choice(value: Any, choice: dict) -> bool:
    ctype = choice.get("type")
    if ctype in ("int", "float"):
        rng = choice.get("range") or []
        if len(rng) != 2 or not isinstance(value, (int, float)) or isinstance(value, bool):
            return False
        lo, hi = rng
        if not (lo <= value <= hi):
            return False
        if ctype == "int" and not isinstance(value, int):
            return False
        return True
    if ctype == "swap":
        opts = choice.get("options") or []
        if value in opts:
            return True
        # swap options may be whole objects (e.g. a feature); accept a variant whose op matches
        # one of the options (other numeric fields are constrained by their own manifest choices)
        if isinstance(value, dict):
            for opt in opts:
                if isinstance(opt, dict) and opt.get("op") == value.get("op") and (
                        "id" not in opt or opt.get("id") == value.get("id")):
                    return True
        return False
    return False


def sample_choice_value(choice: dict, rng) -> Any:
    ctype = choice.get("type")
    if ctype == "int":
        lo, hi = choice["range"]
        return int(rng.integers(int(lo), int(hi) + 1))
    if ctype == "float":
        lo, hi = choice["range"]
        return round(float(rng.uniform(float(lo), float(hi))), 2)
    if ctype == "swap":
        opts = list(choice.get("options") or [])
        return opts[int(rng.integers(0, len(opts)))]
    raise ValueError(f"unknown choice type {ctype!r}")


def count_changed_choices(candidate: dict, sibling: dict, manifest: dict) -> int:
    changed = 0
    for ch in manifest.get("choices", []):
        path = ch["path"]
        try:
            a = get_path(candidate, path)
            b = get_path(sibling, path)
        except (KeyError, IndexError, ValueError):
            changed += 1
            continue
        if a != b:
            changed += 1
    return changed
