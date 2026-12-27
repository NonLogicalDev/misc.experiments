#!/usr/bin/env python3
"""Compare local splat fits where their held-out spherical views overlap."""
import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np

from compare_splat_bands import measure, read


def support(mask):
    """Match the 11-pixel mask guard used for 4K reconstruction comparisons."""
    h, w = mask.shape
    if w != 2*h:
        raise ValueError("Expected 2:1 equirectangular mask")
    valid = cv2.erode((mask == 255).astype(np.uint8), np.ones((23, 23), np.uint8))
    area = valid * np.sin((np.arange(h, dtype=np.float32)[:, None] + .5) * np.pi/h)
    if not area.any():
        raise ValueError("No common valid pixels beyond the mask guard")
    return area / area.sum()


def edges(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    contour = cv2.Canny(cv2.GaussianBlur(gray, (5, 5), .8), 45, 90, L2gradient=True)
    magnitude = cv2.magnitude(cv2.Sobel(gray, cv2.CV_32F, 1, 0), cv2.Sobel(gray, cv2.CV_32F, 0, 1))
    return magnitude, contour != 0, cv2.distanceTransform(255 - contour, cv2.DIST_L2, 5)


def fidelity(ref, image, mask, area, ref_edges):
    before, source, distance = ref_edges
    after, detected, predicted_distance = edges(image)
    # F1 is undefined without any valid reference edges. A miss scores zero.
    f1 = None
    if (source * area).sum():
        recall = float((source * area * (predicted_distance <= 2)).sum() / (source * area).sum())
        matched = (detected * area * (distance <= 2)).sum()
        precision = float(matched / (detected * area).sum()) if matched else 0.
        f1 = 2 * precision * recall / (precision + recall) if precision and recall else 0.
    diff = ref.astype(np.float32) - image
    return dict(rgb_mse=float((area * np.square(diff).mean(axis=2)).sum()),
                edge_mse=float((area * (before - after)**2).sum()), edge_f1_2px=f1,
                bands=measure(ref, image, mask))


def compare_pixels(ref, left, right, mask):
    if ref.shape != left.shape or ref.shape != right.shape or ref.shape[:2] != mask.shape:
        raise ValueError("Image and mask dimensions must match")
    area = support(mask)
    ref_edges = edges(ref)
    diff = np.abs(left.astype(np.float32) - right)
    delta = diff.mean(axis=2)
    return dict(left=fidelity(ref, left, mask, area, ref_edges),
                right=fidelity(ref, right, mask, area, ref_edges),
                switch=dict(rgb_mae=float((area * delta).sum()),
                            rgb_rmse=math.sqrt(float((area * np.square(diff).mean(axis=2)).sum())),
                            fraction_above_16=float((area * (delta > 16)).sum())))


def compare(left, right, pairs):
    if not pairs or any(i < 0 or j < 0 for i, j in pairs):
        raise ValueError("Supply nonnegative evaluation index pairs")
    if any(len(set(indices)) != len(pairs) for indices in zip(*pairs)):
        raise ValueError("An evaluation index cannot be repeated")
    rows = []
    for i, j in pairs:
        ref, mask = (read(left, kind, i) for kind in ("gt", "mask"))
        for kind, data in (("gt", ref), ("mask", mask)):
            if not np.array_equal(data, read(right, kind, j)):
                raise ValueError(f"Different {kind} pixels at indices {i} and {j}")
        a, b = read(left, "render", i), read(right, "render", j)
        rows.append(dict(indices=[i, j], **compare_pixels(ref, a, b, mask)))
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("left", type=Path)
    parser.add_argument("right", type=Path)
    parser.add_argument("--pair", nargs=2, type=int, action="append", required=True,
                        metavar=("LEFT_INDEX", "RIGHT_INDEX"))
    args = parser.parse_args()
    cv2.setNumThreads(4)
    print(json.dumps(compare(args.left, args.right, args.pair), allow_nan=False, indent=2))
