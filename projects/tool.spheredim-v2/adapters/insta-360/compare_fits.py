# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy==2.5.4", "opencv-python-headless==5.0.0.93"]
# ///
"""Compare two completed walk attempts on identical masked lens images."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np


def read(attempt, index, kind):
    path = attempt / "scratch/fit" / f"eval-{kind}-{index:05d}.png"
    if kind == "render" and index == 0:
        path = attempt / "outputs/eval.png"
    image = cv2.imread(str(path), 0 if kind == "mask" else 1)
    if image is None:
        raise ValueError(f"Missing {path}")
    return image


def edges(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    edge = cv2.Canny(cv2.GaussianBlur(gray, (5, 5), .8), 45, 90, L2gradient=True)
    return edge > 0, cv2.distanceTransform(255-edge, cv2.DIST_L2, 5)


def compare(attempts, index):
    ref = read(attempts[0], index, "gt")
    mask = read(attempts[0], index, "mask")
    if not np.array_equal(ref, read(attempts[1], index, "gt")):
        raise ValueError(f"Different evaluation photographs at index {index}")
    if not np.array_equal(mask, read(attempts[1], index, "mask")):
        raise ValueError(f"Different masks at index {index}")

    # Remove the mask boundary and account for spherical pixel area.
    height = len(mask)
    valid = cv2.erode((mask == 255).astype("uint8"), np.ones((23, 23), "uint8"))
    weight = valid * np.sin((np.arange(height, dtype="float32")[:, None] + .5) * np.pi / height)
    if not weight.any():
        raise ValueError("No valid reference pixels")
    weight /= weight.sum()
    source, distance = edges(ref)
    results = []
    for run in attempts:
        image = read(run, index, "render")
        detected, to_edge = edges(image)
        precision = (weight * detected * (distance <= 2)).sum() / max((weight * detected).sum(), 1e-12)
        recall = (weight * source * (to_edge <= 2)).sum() / max((weight * source).sum(), 1e-12)
        error = np.square(ref.astype("float32") - image).mean(2)
        results.append([float((weight * error).sum()), float(2*precision*recall/max(precision+recall, 1e-12))])
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("attempts", nargs=2, type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(3)
    records = [json.loads((path / "outputs/metrics.json").read_text())["source"] for path in args.attempts]
    for key in ("manifest_sha256", "video_sha256", "evaluation_images"):
        if records[0][key] != records[1][key]:
            raise ValueError(f"Different {key}")
    count = records[0]["evaluation_images"]
    scores = np.array([compare(args.attempts, i) for i in range(count)])
    report = dict(attempts=[path.name for path in args.attempts], metrics=["rgb_mse", "edge_f1_2px"],
                  means=scores.mean(axis=0).tolist(), images=scores.tolist(),
                  improved=int((scores[:, 1, 0] < scores[:, 0, 0]).sum()))
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
