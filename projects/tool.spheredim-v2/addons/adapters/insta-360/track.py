# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Recover each rig midpoint and its two physical cameras from COLMAP poses."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from statistics import mean


def invert_pose(values):
    w, x, y, z, tx, ty, tz = map(float, values)
    scale = 2 / (w*w + x*x + y*y + z*z)
    rows = [
        [1-scale*(y*y+z*z), scale*(x*y+w*z), scale*(x*z-w*y)],
        [scale*(x*y-w*z), 1-scale*(x*x+z*z), scale*(y*z+w*x)],
        [scale*(x*z+w*y), scale*(y*z-w*x), 1-scale*(x*x+y*y)],
    ]
    return [row + [-sum(a*b for a, b in zip(row, [tx, ty, tz]))] for row in rows]


def track(file):
    frames = {}
    lines = iter(file.read_text().splitlines())
    for line in lines:
        if not line.strip() or line.startswith("#"):
            continue
        fields = line.split()
        match = re.fullmatch(r"(?:train|eval)_(\d+)_cam([01])\.png", fields[9])
        if not match:
            raise ValueError(fields[9])
        frame, lens = map(int, match.groups())
        pair = frames.setdefault(frame, {})
        if lens in pair:
            raise ValueError(f"duplicate lens at {frame}")
        pair[lens] = invert_pose(fields[1:8])
        next(lines)  # COLMAP observation row
    positions, poses = [], []
    for frame, pair in sorted(frames.items()):
        if len(pair) != 2:
            raise ValueError(f"missing lens at {frame}")
        position = [mean([a[3], b[3]]) for a, b in zip(pair[0], pair[1])]
        positions.append(position)
        poses.append(dict(sourceFrame=frame, lenses=[pair[0], pair[1]]))
    # The exporter keeps a 91 degree half-angle from each lens.
    models = [dict(id=f"cam{i}", title=f"Lens {i}", projection="fisheye",
                   fovDegrees=182) for i in range(2)]
    return dict(positions=positions, cameraPoses=poses, up=[0, 0, 1],
                lensModels=models, tracks=[dict(id="walk", title="Camera track")],
                rig_poses_sha256=hashlib.sha256(file.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("images", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--timestamps", type=Path, help="Pose manifest with source_frame and time_seconds")
    args = parser.parse_args()
    result = track(args.images)
    if args.timestamps:
        frames = json.loads(args.timestamps.read_text())["frames"]
        times = {f["source_frame"]: f["time_seconds"] for f in frames}
        if len(times) != len(frames):
            raise ValueError("duplicate source timestamps")
        for pose in result["cameraPoses"]:
            pose["timeSeconds"] = times[pose["sourceFrame"]]
    args.out.write_text(json.dumps(result, allow_nan=False))
