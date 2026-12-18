"""Probe model access: list Fireworks models, try Claude ids, try the claude CLI.

Writes eval/probe.json. Never prints the API key.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import config  # noqa: E402  (loads .env)


def list_models(key: str) -> list[str]:
    r = httpx.get(config.FIREWORKS_MODELS_URL, headers={"Authorization": f"Bearer {key}"},
                  timeout=20)
    if r.status_code != 200:
        return []
    data = r.json()
    items = data.get("data", data) if isinstance(data, dict) else data
    return [m.get("id", "") if isinstance(m, dict) else str(m) for m in items]


def try_chat(key: str, model: str) -> dict:
    try:
        r = httpx.post(config.FIREWORKS_ENDPOINT,
                       headers={"Authorization": f"Bearer {key}"},
                       json={"model": model, "messages": [{"role": "user", "content": "Reply with OK"}],
                             "max_tokens": 16, "temperature": 0},
                       timeout=60)
        body = r.text[:300]
        return {"model": model, "status": r.status_code, "body": body}
    except Exception as exc:  # noqa: BLE001
        return {"model": model, "status": "error", "body": str(exc)[:200]}


def try_cli() -> dict:
    claude = os.path.expanduser("~/.local/bin/claude")
    if not os.path.exists(claude):
        return {"status": "missing"}
    try:
        r = subprocess.run([claude, "-p", "Reply with exactly: OK", "--output-format", "json"],
                           capture_output=True, timeout=90, text=True)
        return {"status": r.returncode, "stdout": r.stdout[:300], "stderr": r.stderr[:200]}
    except Exception as exc:  # noqa: BLE001
        return {"status": "error", "error": str(exc)[:200]}


def main() -> None:
    key = os.environ.get("FIREWORKS_API_KEY", "")
    out: dict = {"key_present": bool(key)}
    if key:
        models = list_models(key)
        out["model_count"] = len(models)
        out["interesting_models"] = [m for m in models if any(
            k in m.lower() for k in ("claude", "gpt", "deepseek", "auto", "nexus", "router"))][:60]
        candidates = []
        for m in out["interesting_models"]:
            if "claude" in m.lower():
                candidates.append(m)
        for m in ("claude-sonnet-4-5", "claude-sonnet-4-5-20250929", "claude", "anthropic/claude"):
            if m not in candidates:
                candidates.append(m)
        out["claude_tries"] = [try_chat(key, m) for m in candidates[:8]]
    out["cli"] = try_cli()
    (ROOT / "eval" / "probe.json").write_text(json.dumps(out, indent=2))
    print(json.dumps({k: (v if k != "claude_tries" else [
        {"model": t["model"], "status": t["status"], "body": t["body"][:120]} for t in v])
        for k, v in out.items()}, indent=2)[:4000])


if __name__ == "__main__":
    main()
