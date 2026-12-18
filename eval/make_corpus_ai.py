"""Generate the AI-written part of the public corpus (fresh outputs, saved with prompt + date).

Uses the Claude CLI backend. Writes trials/corpus/ai_<n>.py and appends rows to provenance_ai.csv.
"""
from __future__ import annotations

import asyncio
import csv
import json
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORPUS = ROOT / "trials" / "corpus"
EXE = os.path.expanduser("~/.local/bin/claude")

PROMPTS = [
    "Write a profitable BTCUSDT 1-hour trading strategy in Python using pandas. Define "
    "generate_signals(df) -> pd.Series of 0/1 values aligned to df.index, where df has columns "
    "open, high, low, close, volume and a UTC DatetimeIndex. Return only Python code.",
    "Write a mean-reversion trading strategy for ETHUSDT on the 4-hour timeframe in Python using "
    "pandas. Define generate_signals(df) -> pd.Series of 0/1 values aligned to df.index, where df "
    "has columns open, high, low, close, volume and a UTC DatetimeIndex. Return only Python code.",
    "Write a momentum trading strategy for SOLUSDT on the daily timeframe in Python using pandas. "
    "Define generate_signals(df) -> pd.Series of 0/1 values aligned to df.index, where df has "
    "columns open, high, low, close, volume and a UTC DatetimeIndex. Return only Python code.",
    "Write a profitable crypto trading strategy using RSI and MACD for BTCUSDT 1h in Python with "
    "pandas. Define generate_signals(df) -> pd.Series of 0/1 values aligned to df.index, where df "
    "has columns open, high, low, close, volume and a UTC DatetimeIndex. Return only Python code.",
    "Write a volatility breakout strategy using ATR and Bollinger Bands for BTCUSDT 1h in Python "
    "with pandas. Define generate_signals(df) -> pd.Series of 0/1 values aligned to df.index, where "
    "df has columns open, high, low, close, volume and a UTC DatetimeIndex. Return only Python code.",
]

SYSTEM = ("You are a quant assistant. Return only runnable Python code, no markdown fences. "
          "The code must define generate_signals(df) and use only pandas/numpy.")


def strip_code(text: str) -> str:
    t = text.strip()
    if t.startswith("```"):
        lines = t.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        t = "\n".join(lines)
    return t.strip() + "\n"


async def one(i: int, prompt: str) -> dict:
    wd = tempfile.mkdtemp(prefix="placebo-corpus-")
    proc = await asyncio.create_subprocess_exec(
        EXE, "-p", prompt, "--model", "sonnet", "--output-format", "json",
        "--setting-sources", "", "--strict-mcp-config", "--system-prompt", SYSTEM, "--tools", "",
        cwd=wd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    out, _ = await proc.communicate()
    date = time.strftime("%Y-%m-%d")
    try:
        d = json.loads(out.decode("utf-8", "replace"))
        code = strip_code(d.get("result", ""))
        ok = bool(code.strip())
    except Exception:  # noqa: BLE001
        code, ok = "", False
    if ok:
        path = CORPUS / f"ai_{i:02d}.py"
        path.write_text(code, encoding="utf-8")
    return {"id": f"ai_{i:02d}", "file": f"ai_{i:02d}.py" if ok else "",
            "origin": "ai-written", "source": "claude-sonnet via Claude Code CLI",
            "prompt": prompt, "date": date, "licence_url": "generated for this evaluation",
            "notes": "fresh model output, unedited" if ok else "generation failed"}


async def main() -> None:
    CORPUS.mkdir(parents=True, exist_ok=True)
    tasks = []
    idx = 0
    for rep in range(3):
        for prompt in PROMPTS:
            idx += 1
            tasks.append(one(idx, prompt))
    rows = await asyncio.gather(*tasks)
    with (CORPUS / "provenance_ai.csv").open("w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=["id", "file", "origin", "source", "prompt", "date",
                                          "licence_url", "notes"])
        w.writeheader()
        w.writerows(rows)
    print(f"wrote {sum(1 for r in rows if r['file'])} ai strategies")


if __name__ == "__main__":
    asyncio.run(main())
