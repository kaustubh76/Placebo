"""Sandboxed execution of user Python.

Preferred: Docker (no network, read-only root, 1 CPU, 512 MB, non-root).
Fallback: macOS sandbox-exec (seatbelt) profile denying network and writes outside a temp dir,
plus CPU limits and a wall-clock kill. AI output is never run here; only the user's pasted code.

On platforms with neither Docker nor macOS seatbelt (e.g. Linux without Docker) the sandbox
is *unavailable*: sandbox_mode() reports "none" and run_python_batch raises SandboxError
with a clear message instead of failing with an uncaught FileNotFoundError. DSL trials do not
need this sandbox; Python-strategy trials do.
"""
from __future__ import annotations

import json
import os
import resource
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import pandas as pd

from backend.config import SANDBOX_MEM_MB, SANDBOX_TIMEOUT_S

HERE = Path(__file__).resolve().parent
_RUNNER = HERE / "_runner.py"
DOCKER_IMAGE = "placebo-sandbox"
_DOCKER_STATE: dict = {"checked": False, "ok": False, "reason": "not checked"}


class SandboxError(RuntimeError):
    pass


def docker_available() -> tuple[bool, str]:
    if _DOCKER_STATE["checked"]:
        return _DOCKER_STATE["ok"], _DOCKER_STATE["reason"]
    _DOCKER_STATE["checked"] = True
    if not shutil.which("docker"):
        _DOCKER_STATE["reason"] = "docker binary not found"
        return False, _DOCKER_STATE["reason"]
    try:
        r = subprocess.run(["docker", "info"], capture_output=True, timeout=8)
        if r.returncode != 0:
            _DOCKER_STATE["reason"] = "docker daemon not running"
            return False, _DOCKER_STATE["reason"]
    except Exception as exc:  # noqa: BLE001
        _DOCKER_STATE["reason"] = f"docker info failed: {exc}"
        return False, _DOCKER_STATE["reason"]
    try:
        r = subprocess.run(["docker", "image", "inspect", DOCKER_IMAGE], capture_output=True)
        if r.returncode != 0:
            build = subprocess.run(
                ["docker", "build", "-t", DOCKER_IMAGE, str(HERE)], capture_output=True, timeout=600)
            if build.returncode != 0:
                _DOCKER_STATE["reason"] = "docker build failed: " + build.stderr.decode()[-300:]
                return False, _DOCKER_STATE["reason"]
    except Exception as exc:  # noqa: BLE001
        _DOCKER_STATE["reason"] = f"docker image check failed: {exc}"
        return False, _DOCKER_STATE["reason"]
    _DOCKER_STATE["ok"] = True
    _DOCKER_STATE["reason"] = "ok"
    return True, "ok"


def seatbelt_available() -> bool:
    """macOS sandbox-exec: the fallback when Docker is missing. Nowhere else (never on Linux)."""
    return sys.platform == "darwin" and Path("/usr/bin/sandbox-exec").exists()


def sandbox_mode() -> str:
    """'docker', 'seatbelt', or 'none' — never claim a sandbox we cannot run."""
    ok, _ = docker_available()
    if ok:
        return "docker"
    return "seatbelt" if seatbelt_available() else "none"


def sandbox_unavailable_reason() -> str:
    ok, reason = docker_available()
    if ok or seatbelt_available():
        return "ok"
    return (f"no sandbox available on this server ({sys.platform}): Docker is unavailable "
            f"({reason}) and macOS seatbelt (sandbox-exec) is not present. "
            "Start Docker to trial Python strategies; strategy-language trials do not need the sandbox.")


def _write_workdir(work: Path, source: str, frames: list[pd.DataFrame]) -> None:
    (work / "strategy.py").write_text(source, encoding="utf-8")
    shutil.copy(_RUNNER, work / "_runner.py")
    for i, df in enumerate(frames):
        out = df.copy()
        if isinstance(out.index, pd.DatetimeIndex):
            out = out.reset_index().rename(columns={out.index.name or "index": "timestamp"})
        out.to_parquet(work / f"data_{i}.parquet", index=False)


def _seatbelt_profile(work: Path) -> str:
    w = str(work.resolve())
    return (
        "(version 1)\n"
        "(allow default)\n"
        "(deny network*)\n"
        "(deny file-write*)\n"
        f'(allow file-write* (subpath "{w}") (literal "/dev/null") '
        '(literal "/dev/stdout") (literal "/dev/stderr"))\n'
    )


def _limits(timeout_s: float):
    cpu = int(np.ceil(timeout_s)) + 1

    def _set() -> None:
        try:
            resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
            resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        except Exception:  # noqa: BLE001
            pass
    return _set


def run_python_batch(source: str, frames: list[pd.DataFrame],
                     timeout_s: float = SANDBOX_TIMEOUT_S) -> list[np.ndarray]:
    """Run user code on each frame in a sandbox. Raises SandboxError on any failure/timeout."""
    if not source or not source.strip():
        raise SandboxError("empty source")
    work = Path(tempfile.mkdtemp(prefix="placebo-sb-"))
    try:
        _write_workdir(work, source, frames)
        ok_docker, _ = docker_available()
        if not ok_docker and not seatbelt_available():
            raise SandboxError(sandbox_unavailable_reason())
        t0 = time.perf_counter()
        if ok_docker:
            cmd = [
                "docker", "run", "--rm", "--network", "none", "--read-only",
                "--tmpfs", "/tmp:rw,size=64m",
                "--cpus", "1", "--memory", f"{SANDBOX_MEM_MB}m", "--pids-limit", "64",
                "--security-opt", "no-new-privileges",
                "--user", "1000:1000",
                "-v", f"{work.resolve()}:/work:rw",
                DOCKER_IMAGE, "python", "-I", "-B", "/work/_runner.py", "/work", str(len(frames)),
            ]
            try:
                proc = subprocess.run(cmd, capture_output=True, timeout=timeout_s)
            except subprocess.TimeoutExpired:
                raise SandboxError(f"sandbox timeout after {timeout_s:.0f}s") from None
            except OSError as exc:
                raise SandboxError(f"sandbox could not start: {exc}") from None
        elif not seatbelt_available():
            # fail closed: user code never runs outside a sandbox
            raise SandboxError("no sandbox available on this server")
        else:
            profile = _seatbelt_profile(work)
            cmd = [
                "/usr/bin/sandbox-exec", "-p", profile,
                sys.executable, "-I", "-B", str(work / "_runner.py"), str(work), str(len(frames)),
            ]
            env = {"PATH": "/usr/bin:/bin", "HOME": str(work), "TMPDIR": str(work),
                   "PYTHONDONTWRITEBYTECODE": "1"}
            try:
                proc = subprocess.run(cmd, capture_output=True, timeout=timeout_s,
                                      preexec_fn=_limits(timeout_s), cwd=str(work), env=env)
            except subprocess.TimeoutExpired:
                raise SandboxError(f"sandbox timeout after {timeout_s:.0f}s") from None
            except OSError as exc:
                raise SandboxError(f"sandbox could not start: {exc}") from None
        duration_ms = (time.perf_counter() - t0) * 1000
        err_file = work / "error.json"
        if proc.returncode != 0:
            if err_file.exists():
                try:
                    info = json.loads(err_file.read_text())
                    raise SandboxError(info.get("error", "sandbox error")[:500])
                except json.JSONDecodeError:
                    pass
            raise SandboxError(
                f"sandbox exited {proc.returncode}: {proc.stderr.decode('utf-8', 'replace')[-300:]}")
        npz = work / "out.npz"
        if not npz.exists():
            raise SandboxError("sandbox produced no output")
        with np.load(npz) as z:
            return [np.asarray(z[f"s{i}"], dtype=np.int8) for i in range(len(frames))]
    finally:
        shutil.rmtree(work, ignore_errors=True)
