"""What to call a stored trial, from its own source: a repo example's title, a pre-registered library
strategy's name, or the title a Pine script gives itself. None when the source names nothing, so a
caller falls back to its own wording instead of a made-up label.
"""
from __future__ import annotations

import json
import re

from backend import config

_REGISTRY = config.ROOT / "trials" / "library" / "registry.json"
_PINE_TITLE = re.compile(r"""\b(?:strategy|indicator|study)\s*\(\s*(?:title\s*=\s*)?(["'])(.{1,80}?)\1""")
_cache: dict = {"key": None, "examples": {}, "library": []}


def _examples_path():
    return config.CORPUS_DIR / "examples" / "manifest.json"


def _mtime(p) -> float:
    try:
        return p.stat().st_mtime
    except OSError:
        return 0.0


def _load() -> tuple[dict[str, str], list[tuple[dict, str]]]:
    """(example source -> title, [(library strategy without asset, name)]), re-read when a file changes."""
    man = _examples_path()
    key = (str(man), _mtime(man), _mtime(_REGISTRY))
    if _cache["key"] == key:
        return _cache["examples"], _cache["library"]
    examples: dict[str, str] = {}
    try:
        items = json.loads(man.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        items = []
    for it in items if isinstance(items, list) else []:
        try:
            src = (man.parent / it["file"]).read_text(encoding="utf-8").strip()
        except (OSError, KeyError, TypeError):
            continue
        if it.get("title"):
            examples[src] = it["title"]
    library: list[tuple[dict, str]] = []
    try:
        reg = json.loads(_REGISTRY.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        reg = {}
    for c in reg.get("candidates", []):
        strat = c.get("strategy")
        if isinstance(strat, dict) and c.get("name"):
            library.append(({k: v for k, v in strat.items() if k != "asset"}, c["name"]))
    _cache.update(key=key, examples=examples, library=library)
    return examples, library


def strategy_name(source: str | None) -> str | None:
    src = (source or "").strip()
    if not src:
        return None
    examples, library = _load()
    if src in examples:
        return examples[src]
    if src.startswith("{"):
        try:
            strat = json.loads(src)
        except json.JSONDecodeError:
            return None
        if isinstance(strat, dict):
            bare = {k: v for k, v in strat.items() if k != "asset"}
            for lib, name in library:
                if lib == bare:
                    return name
        return None
    m = _PINE_TITLE.search(src[:4000])
    if m and ("//@version" in src[:200] or "strategy(" in src[:2000]):
        return m.group(2).strip() or None
    return None
