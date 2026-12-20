"""Model client: Ultra-fast via Fireworks Nexus `auto` + Claude for translation/explanation.

* Never logs or prints the API key.
* Never silently retries a 429/5xx: the result carries the status and error.
* Captures the served model on every response; a non-Ultra routing is re-sent and counted.
* `reasoning_effort: "none"` is set for Ultra calls.
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import tempfile
import time
from dataclasses import dataclass, field
from typing import Any, Callable

import httpx

from backend import config

PRICES_ULTRA = {"input": 1.20, "cached_input": 0.024, "output": 4.80}  # USD / 1M tokens
_claude_sem = asyncio.Semaphore(2)
_shared_client: httpx.AsyncClient | None = None
ROUTER_STATS = {"requests": 0, "served_ultra": 0, "served_other": 0,
                "served_other_models": {}, "errors": 0, "reroutes": 0}
_shared_client: httpx.AsyncClient | None = None


@dataclass
class ModelResult:
    role: str
    model: str
    status: int | str = "error"
    content: str = ""
    served_model: str | None = None
    prompt_tokens: int = 0
    output_tokens: int = 0
    cached_tokens: int = 0
    ttft_ms: float | None = None
    total_ms: float = 0.0
    cost_usd: float = 0.0
    error: str | None = None
    reroutes: int = 0
    usage: dict = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return self.status == 200 and self.error is None

    def log_record(self, phase: str = "") -> dict:
        return {
            "phase": phase, "role": self.role, "model": self.model,
            "served_model": self.served_model, "status": self.status,
            "prompt_tokens": self.prompt_tokens, "output_tokens": self.output_tokens,
            "cached_tokens": self.cached_tokens, "ttft_ms": self.ttft_ms,
            "total_ms": round(self.total_ms, 2), "cost_usd": round(self.cost_usd, 8),
            "reroutes": self.reroutes, "error": self.error,
        }


def _api_key() -> str:
    key = os.environ.get("FIREWORKS_API_KEY")
    if not key:
        raise RuntimeError("FIREWORKS_API_KEY is not set")
    return key


def _extract_cached(usage: dict | None) -> int:
    if not usage:
        return 0
    for path in (("prompt_tokens_details", "cached_tokens"), ("cached_tokens",),
                 ("prompt_cache_hit_tokens",)):
        cur: Any = usage
        ok = True
        for p in path:
            if isinstance(cur, dict) and p in cur:
                cur = cur[p]
            else:
                ok = False
                break
        if ok and isinstance(cur, (int, float)):
            return int(cur)
    return 0


def _ultra_cost(usage: dict, prompt_tokens: int, cached: int, output_tokens: int) -> float:
    if isinstance(usage.get("cost"), (int, float)):
        return float(usage["cost"])
    p = PRICES_ULTRA
    uncached = max(prompt_tokens - cached, 0)
    return (uncached * p["input"] + cached * p["cached_input"] + output_tokens * p["output"]) / 1e6


async def _stream_once(client: httpx.AsyncClient, model: str, messages: list[dict],
                       max_tokens: int, temperature: float, response_format: dict | None,
                       extra_body: dict | None,
                       on_piece: Callable[[str, float], None] | None = None) -> ModelResult:
    payload: dict[str, Any] = {
        "model": model, "messages": messages, "max_tokens": max_tokens,
        "temperature": temperature, "stream": True,
        "stream_options": {"include_usage": True},
    }
    if response_format is not None:
        payload["response_format"] = response_format
    if extra_body:
        payload.update(extra_body)
    res = ModelResult(role="ultra", model=model)
    t0 = time.perf_counter()
    usage: dict = {}
    parts: list[str] = []
    try:
        async with client.stream(
            "POST", config.FIREWORKS_ENDPOINT, json=payload,
            headers={"Authorization": f"Bearer {_api_key()}",
                     "Content-Type": "application/json"},
        ) as resp:
            res.status = resp.status_code
            if resp.status_code != 200:
                res.error = (await resp.aread()).decode("utf-8", "replace")[:800]
                res.total_ms = (time.perf_counter() - t0) * 1000
                return res
            async for line in resp.aiter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except json.JSONDecodeError:
                    continue
                if chunk.get("model") and res.served_model is None:
                    res.served_model = chunk["model"]
                if chunk.get("usage"):
                    usage = chunk["usage"]
                choices = chunk.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                piece = delta.get("content")
                if piece:
                    now_ms = (time.perf_counter() - t0) * 1000
                    if res.ttft_ms is None:
                        res.ttft_ms = now_ms
                    parts.append(piece)
                    if on_piece is not None:
                        on_piece(piece, now_ms)
            res.total_ms = (time.perf_counter() - t0) * 1000
    except Exception as exc:  # noqa: BLE001
        res.status = f"error:{type(exc).__name__}"
        res.error = str(exc)[:400]
        res.total_ms = (time.perf_counter() - t0) * 1000
        return res
    res.content = "".join(parts)
    res.usage = usage or {}
    res.prompt_tokens = int(usage.get("prompt_tokens") or 0)
    res.output_tokens = int(usage.get("completion_tokens") or max(1, len(res.content) // 4))
    res.cached_tokens = _extract_cached(usage)
    res.cost_usd = _ultra_cost(usage, res.prompt_tokens, res.cached_tokens, res.output_tokens)
    return res


async def ultra_chat(messages: list[dict], *, max_tokens: int = 1200, temperature: float = 0.9,
                     response_format: dict | None = None, extra_body: dict | None = None,
                     attempts: int = 4, client: httpx.AsyncClient | None = None) -> ModelResult:
    """Call the Nexus `auto` router; re-send (and count) any response not served by Ultra."""
    global _shared_client
    if client is None:
        if _shared_client is None:
            _shared_client = httpx.AsyncClient(
                timeout=httpx.Timeout(180.0, connect=15.0, write=30.0, pool=15.0),
                limits=httpx.Limits(max_connections=128, max_keepalive_connections=128))
        client = _shared_client
    last: ModelResult | None = None
    reroutes = 0
    body = dict(extra_body or {})
    body.setdefault("reasoning_effort", "none")
    for _ in range(attempts):
        res = await _stream_once(client, config.ULTRA_MODEL, messages, max_tokens,
                                 temperature, response_format, body)
        res.role = "ultra"
        ROUTER_STATS["requests"] += 1
        if not res.ok:
            ROUTER_STATS["errors"] += 1
            res.reroutes = reroutes
            return res  # never retry errors
        if config.is_ultra_served(res.served_model):
            ROUTER_STATS["served_ultra"] += 1
            res.reroutes = reroutes
            return res
        if res.served_model:
            ROUTER_STATS["served_other"] += 1
            m = res.served_model
            ROUTER_STATS["served_other_models"][m] = ROUTER_STATS["served_other_models"].get(m, 0) + 1
        if not res.served_model:
            res.reroutes = reroutes
            return res
        reroutes += 1
        ROUTER_STATS["reroutes"] += 1
        last = res
    assert last is not None
    last.reroutes = reroutes
    return last


async def chat_on(model: str, messages: list[dict], *, max_tokens: int = 1600, temperature: float = 1.0,
                  response_format: dict | None = None, extra_body: dict | None = None,
                  on_piece: Callable[[str, float], None] | None = None,
                  client: httpx.AsyncClient | None = None) -> ModelResult:
    """One streamed call to an explicit Fireworks model id: no router, no re-send, no retry.

    Used by the speed race and the benchmark, where each lane must be one named serving."""
    global _shared_client
    if client is None:
        if _shared_client is None:
            _shared_client = httpx.AsyncClient(
                timeout=httpx.Timeout(180.0, connect=15.0, write=30.0, pool=15.0),
                limits=httpx.Limits(max_connections=128, max_keepalive_connections=128))
        client = _shared_client
    body = dict(extra_body or {})
    body.setdefault("reasoning_effort", "none")
    res = await _stream_once(client, model, messages, max_tokens, temperature, response_format, body,
                             on_piece=on_piece)
    res.role = "race"
    if not isinstance(res.usage.get("cost"), (int, float)) and not config.is_ultra_served(res.served_model):
        res.cost_usd = 0.0  # Ultra list prices don't apply to other servings; unknown is not guessed
    return res


# ----------------------------------------------------------------------------- Claude
def _claude_cli_path() -> str | None:
    p = os.path.expanduser("~/.local/bin/claude")
    if os.path.exists(p):
        return p
    return shutil.which("claude")


async def _claude_cli(system: str, user: str, max_tokens: int, temperature: float) -> ModelResult:
    res = ModelResult(role="claude", model="claude-cli")
    exe = _claude_cli_path()
    if not exe:
        res.error = "claude CLI not found"
        res.status = "error:missing"
        return res
    t0 = time.perf_counter()
    workdir = tempfile.mkdtemp(prefix="placebo-claude-")
    try:
        cmd = [
            exe, "-p", user, "--output-format", "json",
            "--setting-sources", "", "--strict-mcp-config",
            "--system-prompt", system, "--tools", "",
        ]
        if config.CLAUDE_CLI_MODEL:
            cmd[3:3] = ["--model", config.CLAUDE_CLI_MODEL]
        async with _claude_sem:
            proc = await asyncio.create_subprocess_exec(
                *cmd, cwd=workdir, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            try:
                stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=120)
            except asyncio.TimeoutError:
                proc.kill()
                res.status = "error:timeout"
                res.error = "claude CLI timed out"
                res.total_ms = (time.perf_counter() - t0) * 1000
                return res
            except asyncio.CancelledError:
                proc.kill()
                raise
        res.total_ms = (time.perf_counter() - t0) * 1000
        if proc.returncode != 0:
            res.status = f"error:exit{proc.returncode}"
            res.error = stderr.decode("utf-8", "replace")[-400:]
            return res
        try:
            data = json.loads(stdout.decode("utf-8", "replace"))
        except json.JSONDecodeError:
            res.status = "error:json"
            res.error = stdout.decode("utf-8", "replace")[:400]
            return res
        res.status = 200
        res.content = str(data.get("result", ""))
        usage = data.get("usage") or {}
        res.usage = usage
        res.prompt_tokens = int(usage.get("input_tokens") or 0)
        res.output_tokens = int(usage.get("output_tokens") or max(1, len(res.content) // 4))
        res.cost_usd = float(data.get("total_cost_usd") or 0.0)
        res.served_model = "claude-cli"
        if data.get("is_error"):
            res.status = "error:claude"
            res.error = res.content[:400]
        return res
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


async def _anthropic_api(system: str, user: str, max_tokens: int, temperature: float) -> ModelResult:
    res = ModelResult(role="claude", model=config.ANTHROPIC_MODEL)
    key = os.environ.get("ANTHROPIC_API_KEY")
    if not key:
        res.status = "error:nokey"
        res.error = "ANTHROPIC_API_KEY not set"
        return res
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            r = await client.post(config.ANTHROPIC_ENDPOINT, headers={
                "x-api-key": key, "anthropic-version": "2023-06-01",
                "content-type": "application/json"}, json={
                "model": config.ANTHROPIC_MODEL, "max_tokens": max_tokens,
                "temperature": temperature, "system": system,
                "messages": [{"role": "user", "content": user}],
            })
        res.total_ms = (time.perf_counter() - t0) * 1000
        res.status = r.status_code
        if r.status_code != 200:
            res.error = r.text[:600]
            return res
        data = r.json()
        res.content = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")
        u = data.get("usage") or {}
        res.prompt_tokens = int(u.get("input_tokens") or 0)
        res.output_tokens = int(u.get("output_tokens") or 0)
        res.cached_tokens = int(u.get("cache_read_input_tokens") or 0)
        res.usage = u
        res.served_model = data.get("model")
        return res
    except Exception as exc:  # noqa: BLE001
        res.status = f"error:{type(exc).__name__}"
        res.error = str(exc)[:400]
        res.total_ms = (time.perf_counter() - t0) * 1000
        return res


def claude_backend() -> str:
    b = config.CLAUDE_BACKEND
    if b in ("cli", "anthropic", "nexus"):
        return b
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "anthropic"
    return "cli"


def translation_available() -> bool:
    """Can this server translate Python, Pine or English into the strategy language?

    False on a hosted copy with no Anthropic key, no nexus model and no `claude` CLI login: such
    trials are refused up front instead of failing after they start.
    """
    backend = claude_backend()
    if backend == "anthropic":
        return bool(os.environ.get("ANTHROPIC_API_KEY"))
    if backend == "nexus":
        return bool(config.CLAUDE_MODEL)
    return _claude_cli_path() is not None


async def claude_complete(system: str, user: str, *, max_tokens: int = 2000,
                          temperature: float = 0.2) -> ModelResult:
    backend = claude_backend()
    if backend == "anthropic":
        res = await _anthropic_api(system, user, max_tokens, temperature)
        if res.ok:
            return res
    if backend == "nexus" and config.CLAUDE_MODEL:
        res = await ultra_chat(
            [{"role": "system", "content": system}, {"role": "user", "content": user}],
            max_tokens=max_tokens, temperature=temperature, extra_body={"model": config.CLAUDE_MODEL})
        res.role = "claude"
        return res
    return await _claude_cli(system, user, max_tokens, temperature)
