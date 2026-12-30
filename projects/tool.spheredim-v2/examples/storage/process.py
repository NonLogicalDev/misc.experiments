"""Publish one tinted splat and independently check the bytes read back."""

import hashlib
import json
import os
from pathlib import Path
import sys


def metrics(data):
    if not data or len(data) % 32:
        raise ValueError("Expected complete 32-byte .splat records")
    return {"gaussians": len(data) // 32, "sha256": hashlib.sha256(data).hexdigest()}


def tint(results):
    attempt = os.environ["SPHEREDIM_ATTEMPT_ID"]
    locations = json.loads(os.environ["SPHEREDIM_OUTPUT_LOCATIONS"])
    prefix = f"resource:survey/results/{attempt}/"
    name = locations["splat"].removeprefix(prefix)
    if not locations["splat"].startswith(prefix) or not name or Path(name).name != name or name == "..":
        raise ValueError("Expected a filename inside the survey results for this attempt")

    data = bytearray(Path("inputs/color.splat").read_bytes())
    # Swap red and blue without changing any Gaussian's geometry or opacity.
    data[24::32], data[26::32] = data[26::32], data[24::32]
    summary = metrics(data)
    folder = results / attempt
    folder.mkdir()
    pending = folder / "upload.tmp"
    pending.write_bytes(data)
    pending.rename(folder / name)
    Path("outputs/metrics.json").write_text(json.dumps(summary) + "\n")


def measure():
    data = Path("inputs/tinted.splat").read_bytes()
    actual = metrics(data)
    if actual != json.loads(Path("inputs/metrics.json").read_text()):
        raise ValueError("Published splat differs from the original measurements")
    report = {**actual, "verified": True, "bytes": len(data)}
    Path("outputs/report.json").write_text(json.dumps(report) + "\n")


if __name__ == "__main__":
    if sys.argv[1] == "tint":
        tint(Path(sys.argv[2]))
    elif sys.argv[1] == "measure":
        measure()
    else:
        raise ValueError("Expected tint or measure")
