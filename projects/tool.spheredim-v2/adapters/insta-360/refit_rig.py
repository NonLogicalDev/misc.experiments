# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy"]
# ///
"""Constrain a saved dual-ERP solve to a calibrated baseline and refit body poses."""
import argparse
from pathlib import Path
import hashlib
import json
import re

import numpy as np
from scipy import sparse
from scipy.sparse.linalg import spsolve
from scipy.spatial.transform import Rotation


def read_rig(file):
    rows = []
    frames = {}
    for line in file.read_text().splitlines():
        if not line or line.startswith("#"):
            continue
        row = line.split()
        if len(row) != 10:
            raise ValueError("Expected a pose-only COLMAP images.txt")
        match = re.fullmatch(r"(train|eval)_(\d+)_cam([01])\.png", row[9])
        if not match:
            raise ValueError(row[9])
        split, frame, camera = match.groups()
        frame, camera = int(frame), int(camera)
        r = Rotation.from_quat(np.roll(np.array(row[1:5], float), -1)).as_matrix()
        pair = frames.setdefault(frame, {})
        if camera in pair:
            raise ValueError("Duplicate camera at frame " + str(frame))
        pair[camera] = (r.T, -r.T @ np.array(row[5:8], float), split)
        rows.append((row, frame, camera))

    bodies = {}
    offsets = []
    rotations = []
    if not frames or any(set(pair) != {0, 1} for pair in frames.values()):
        raise ValueError("Expected two synchronized cameras at every frame")
    for frame, pair in frames.items():
        (r, a, split), (s, b, other) = pair[0], pair[1]
        if split != other:
            raise ValueError("Lenses have different train/eval splits")
        bodies[frame] = (r, (a + b) / 2, split)
        offsets.append(r.T @ (b - a))
        rotations.append(r.T @ s)
    if not (np.allclose(offsets, offsets[0], atol=1e-7)
            and np.allclose(rotations, rotations[0], atol=1e-7)):
        raise ValueError("Input is not a rigid pair")
    return rows, bodies, offsets[0], rotations[0]


def baseline(original, members):
    """Use only the direction in lens zero's coordinates. SfM scale is arbitrary."""
    first, second = members
    if first["prefix"] != "cam0" or second["prefix"] != "cam1":
        raise ValueError("Expected cam0 followed by cam1")
    def extrinsic(member):
        rotation = Rotation.from_quat(np.roll(member["rotation"], -1)).as_matrix()
        return rotation, -rotation.T @ member["translation"]
    r, a = extrinsic(first)
    _, b = extrinsic(second)
    vector = r @ (b - a)
    if not np.isfinite(vector).all() or vector @ original <= 0:
        raise ValueError("Invalid or reversed baseline")
    return vector * (np.linalg.norm(original) / np.linalg.norm(vector))


def refit(patches, bodies, displacement):
    """Robust linearized refinement on temporal matches in the two lens images."""
    frames = sorted(n for n, (_, _, split) in bodies.items() if split == "train")
    order = {n: i for i, n in enumerate(frames)}
    scales = np.array([.00085] * 3 + [.0008] * 3)
    blocks, cols, flows, test, effects = [], [], [], [], []
    supported = set()
    rng = np.random.default_rng(100)
    for file in sorted(patches.glob("*.npz"), key=lambda p: int(p.stem)):
        with np.load(file) as data:
            for k in range(int(data["count"])):
                a, b, lens = data[f"pair{k}"]
                if a not in order or b not in order or lens not in (0, 1):
                    raise ValueError("Patch observations must refer to training images")
                ids = data[f"ids{k}"]
                take = rng.choice(len(ids), min(len(ids), 420), replace=False)
                jac = data[f"jac{k}"][take]
                # A lens shifts by the same body-space offset at both times.
                offset = displacement * (lens - .5)
                effects.append((jac[:, :, 3:6] + jac[:, :, 9:12]) @ offset)
                blocks.append(jac * np.tile(scales, 2))
                flows.append(data[f"flow{k}"][take])
                columns = np.r_[6*order[a]+np.arange(6), 6*order[b]+np.arange(6)]
                cols.append(np.tile(columns, (2 * len(take), 1)))
                held_out = ids[take] % 5 == 0
                if not held_out.all():
                    supported.update((a, b))
                test.append(held_out)
    if not supported or not any(chunk.any() for chunk in test):
        raise ValueError("Need training and held-out temporal correspondences")
    values = np.concatenate(blocks).ravel()
    matrix = sparse.csr_matrix(
        (values, np.concatenate(cols).ravel(), np.arange(0, values.size + 1, 12)),
        shape=(values.size // 12, 6 * len(frames)))
    held = np.concatenate(test)
    flow = np.concatenate(flows)
    effect = np.concatenate(effects)
    train = matrix[(~held).repeat(2)]
    prior = sparse.eye(train.shape[1], format="csr") * 55

    def solve(target):
        x = np.zeros(train.shape[1])
        v = target[~held].ravel()
        for radius in [2.5, 1.15, 1.15, 1.15, 1.15]:
            errors = (train @ x - v).reshape(-1, 2)
            weights = 1 / (1 + (errors**2).sum(1) / radius**2)
            weighted = train.T @ sparse.diags(weights.repeat(2), format="csr")
            x = spsolve(weighted @ train + prior, weighted @ v)
        return x

    def score(target, x):
        errors = np.linalg.norm(((matrix @ x).reshape(-1, 2) - target)[held], axis=1)
        return dict(median=float(np.median(errors)), p90=float(np.percentile(errors, 90)))

    zero = np.zeros(train.shape[1])
    calibrated = flow - effect
    solution = solve(calibrated)
    stats = dict(held_out=int(held.sum()), original=score(flow, zero),
                 original_refit=score(flow, solve(flow)), constrained=score(calibrated, zero),
                 constrained_refit=score(calibrated, solution))
    delta = solution.reshape(-1, 6) * scales
    return dict(zip(frames, delta)), len(supported), stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("images", type=Path)
    parser.add_argument("rig", type=Path, help="Fixed cam_from_rig calibration in the same ERP bases")
    parser.add_argument("output", type=Path)
    parser.add_argument("--patches", type=Path, help="Temporal Jacobians from this solve")
    args = parser.parse_args()
    rows, poses, original, relative = read_rig(args.images)
    members = json.loads(args.rig.read_text())["rigs"][0]["members"]
    target = baseline(original, members)
    adjustments, supported, stats = {}, 0, {}
    if args.patches:
        adjustments, supported, stats = refit(args.patches, poses, target-original)
    lines = []
    for row, frame, camera in rows:
        r, center, _ = poses[frame]
        if frame in adjustments:
            delta = adjustments[frame]
            center = center + r @ delta[3:]
            r = r @ Rotation.from_rotvec(delta[:3]).as_matrix()
        origin = center + r @ target * (camera - .5)
        rotation = (r if camera == 0 else r @ relative).T
        q = np.roll(Rotation.from_matrix(rotation).as_quat(), 1)
        row[1:8] = map(str, [*q, *(-rotation @ origin)])
        lines.append(" ".join(row) + "\n\n")

    args.output.mkdir(parents=True, exist_ok=False)
    output = args.output / "images.txt"
    output.write_text("".join(lines))
    _, _, actual, axes = read_rig(output)
    if not np.allclose(actual, target) or not np.allclose(axes, relative):
        raise ValueError("Rig verification failed")
    def tilt(b):
        return float(np.degrees(np.arctan2(np.linalg.norm(b[:2]), -b[2])))
    report = dict(input_sha256=hashlib.sha256(args.images.read_bytes()).hexdigest(),
                  calibration_sha256=hashlib.sha256(args.rig.read_bytes()).hexdigest(),
                  output_sha256=hashlib.sha256(output.read_bytes()).hexdigest(),
                  pairs=len(poses), refit_pairs=supported,
                  old_baseline=original.tolist(), new_baseline=actual.tolist(),
                  tilt_degrees=[tilt(original), tilt(actual)], temporal_error_px=stats)
    text = json.dumps(report, indent=2, allow_nan=False)
    (args.output / "comparison.json").write_text(text + "\n")
    print(text)


if __name__ == "__main__":
    main()
