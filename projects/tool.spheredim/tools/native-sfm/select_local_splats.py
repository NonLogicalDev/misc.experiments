#!/usr/bin/env python3
"""Select a local training seed from a full 3DGS PLY in the same coordinate frame."""
import argparse
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

from audit_splat_contributions import read_header
from compare_rigs import read_poses


def training_centers(model):
    poses = read_poses(model)
    centers = [center for name, (_, center) in poses.items()
               if Path(name).name.startswith("train_")]
    if not centers or not np.isfinite(centers).all():
        raise ValueError("Expected finite train_ poses in the local COLMAP model")
    return np.asarray(centers)


def importance(rows, tree, workers):
    """Log of estimated apparent area times peak opacity, up to a constant."""
    xyz = np.column_stack([rows[key] for key in ("x", "y", "z")])
    scales = np.column_stack([rows[f"scale_{i}"] for i in range(3)]).astype(float)
    scales.sort(axis=1)
    distance = tree.query(xyz, workers=workers)[0]
    # The two widest axes bound the projected ellipse in the far field.
    # Cap each angular radius at one so a near-camera floater cannot dominate.
    log_radius = scales[:, 1:] - np.log(np.maximum(distance, 1e-12))[:, None]
    log_alpha = -np.logaddexp(0., -rows["opacity"].astype(float))
    return log_alpha + np.minimum(log_radius, 0.).sum(axis=1)


def select(source, model, output, keep, workers=1, chunk=262144):
    n, keys, offset = read_header(source)
    required = {"x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2"}
    if not required.issubset(keys) or len(set(keys)) != len(keys):
        raise ValueError("Expected 3DGS coordinates, opacity logits and log scales")
    if not 0 < keep <= n or chunk < 1 or workers < 1:
        raise ValueError("Invalid selection size, chunk size or worker count")
    dtype = np.dtype([(k, "<f4") for k in keys])
    if source.stat().st_size != offset + n * dtype.itemsize:
        raise ValueError("PLY payload does not match the header")
    rows = np.memmap(source, dtype=dtype, mode="r", offset=offset, shape=(n,))
    tree = cKDTree(training_centers(model))
    scores = np.empty(n, dtype=np.float32)
    for start in range(0, n, chunk):
        batch = rows[start:start+chunk]
        if not np.isfinite(batch.view("<f4")).all():
            raise ValueError("Non-finite PLY value")
        scores[start:start+chunk] = importance(batch, tree, workers)
    # Break ties by source order so a repeated fit starts with the same records.
    threshold = np.partition(scores, n - keep)[n - keep]
    chosen = scores > threshold
    needed = keep - int(chosen.sum())
    chosen[np.flatnonzero(scores == threshold)[:needed]] = True
    with source.open("rb") as f:
        header = f.read(offset).splitlines(keepends=True)
    with output.open("xb") as f:
        for line in header:
            if line.strip().startswith(b"element vertex "):
                line = f"element vertex {keep}\n".encode()
            f.write(line)
        for start in range(0, n, chunk):
            rows[start:start+chunk][chosen[start:start+chunk]].tofile(f)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("model", type=Path, help="COLMAP folder containing train_ images")
    parser.add_argument("output", type=Path)
    parser.add_argument("--keep", type=int, required=True)
    parser.add_argument("--workers", type=int, default=1)
    args = parser.parse_args()
    select(args.source, args.model, args.output, args.keep, args.workers)
