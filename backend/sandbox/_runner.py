"""Executed INSIDE the sandbox. Loads the user's strategy module and calls generate_signals(df).

argv: <workdir> <n_frames>
Reads  <workdir>/strategy.py, <workdir>/data_<i>.parquet
Writes <workdir>/out.npz (arrays s0..s{n-1}) or <workdir>/error.json
"""
from __future__ import annotations

import importlib.util
import json
import sys
import traceback
from pathlib import Path

import numpy as np
import pandas as pd


def main() -> int:
    work = Path(sys.argv[1])
    n_frames = int(sys.argv[2])
    err_path = work / "error.json"
    try:
        spec = importlib.util.spec_from_file_location("user_strategy", work / "strategy.py")
        if spec is None or spec.loader is None:
            raise RuntimeError("could not load strategy.py")
        mod = importlib.util.module_from_spec(spec)
        sys.modules["user_strategy"] = mod
        spec.loader.exec_module(mod)
        fn = getattr(mod, "generate_signals", None)
        if not callable(fn):
            raise RuntimeError("strategy.py must define generate_signals(df) -> pd.Series")
        out = {}
        for i in range(n_frames):
            df = pd.read_parquet(work / f"data_{i}.parquet")
            df = df.set_index("timestamp") if "timestamp" in df.columns else df
            if not isinstance(df.index, pd.DatetimeIndex):
                df.index = pd.to_datetime(df.index, utc=True)
            res = fn(df.copy())
            if isinstance(res, pd.DataFrame):
                res = res.iloc[:, 0]
            if isinstance(res, pd.Series):
                if len(res) != len(df):
                    raise RuntimeError(
                        f"generate_signals returned {len(res)} values for {len(df)} bars")
                arr = res.to_numpy(dtype=float)
            else:
                arr = np.asarray(res, dtype=float).ravel()
                if len(arr) != len(df):
                    raise RuntimeError(
                        f"generate_signals returned {len(arr)} values for {len(df)} bars")
            arr = np.where(np.isfinite(arr), arr, 0.0)
            bad = np.setdiff1d(np.unique(arr), np.array([-1.0, 0.0, 1.0]))
            if len(bad) > 0:
                raise RuntimeError(f"signal values must be in {{-1, 0, 1}}, got {bad[:5].tolist()}")
            out[f"s{i}"] = arr.astype(np.int8)
        np.savez(work / "out.npz", **out)
        return 0
    except Exception as exc:  # noqa: BLE001
        err_path.write_text(json.dumps({
            "error": f"{type(exc).__name__}: {exc}",
            "traceback": traceback.format_exc()[-2000:],
        }))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
