#!/usr/bin/env python3
"""Measure matching detail at three scales on identical held-out spherical images."""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np


SCALES = (1, 2, 4, 8)


def read(directory, kind, index):
    path = directory / f"eval-{kind}-{index:05d}.png"
    image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE if kind == "mask" else cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError(f"Cannot read {path}")
    return image


def blur(gray, sigma):
    # The left and right edges meet on a panorama. Avoid sampling a masked
    # boundary by eroding the score region separately from the blur.
    r = 3 * sigma
    padded = np.pad(gray, ((0, 0), (r, r)), mode="wrap")
    return cv2.GaussianBlur(padded, (2*r+1, 2*r+1), sigma)[:, r:-r]


def bands(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY).astype(np.float32)
    left = blur(gray, SCALES[0])
    for sigma in SCALES[1:]:
        right = blur(gray, sigma)
        yield left - right
        left = right


def weights(mask):
    h, w = mask.shape
    if w != 2*h:
        raise ValueError("Expected full 2:1 equirectangular frames")
    radius = SCALES[-1]*3
    padded = np.pad((mask == 255).astype(np.uint8), ((0, 0), (radius, radius)), mode="wrap")
    keep = cv2.erode(padded, np.ones((2*radius+1,)*2, np.uint8))[:, radius:-radius]
    keep[:radius] = keep[-radius:] = 0
    result = keep * np.sin((np.arange(h, dtype=np.float32)[:, None]+.5)*np.pi/h)
    if not result.any():
        raise ValueError("No valid area beyond mask boundaries")
    return result


def measure(reference, prediction, mask):
    if prediction.shape != reference.shape or mask.shape != reference.shape[:2]:
        raise ValueError("Mismatched render, mask or reference dimensions")
    w = weights(mask)
    results = []
    for ref, pred in zip(bands(reference), bands(prediction)):
        energy = float(np.sum(w*ref*ref, dtype=np.float64))
        power = float(np.sum(w*pred*pred, dtype=np.float64))
        cross = float(np.sum(w*ref*pred, dtype=np.float64))
        error = float(np.sum(w*(ref-pred)**2, dtype=np.float64))
        results.append(dict(relative_error=error/energy if energy else None,
                            correlation=cross/(energy*power)**.5 if energy and power else None,
                            contrast_ratio=(power/energy)**.5 if energy else None))
    return results


def compare(baseline, candidate, pairs):
    if not pairs or any(i < 0 or j < 0 for i, j in pairs):
        raise ValueError("Provide at least one nonnegative index pair")
    if any(len(set(side)) != len(pairs) for side in zip(*pairs)):
        raise ValueError("Each index may appear only once")
    rows = []
    for i, j in pairs:
        ref = read(baseline, "gt", i)
        mask = read(baseline, "mask", i)
        for kind, img in (("gt", ref), ("mask", mask)):
            if not np.array_equal(img, read(candidate, kind, j)):
                raise ValueError(f"Different {kind} pixels at indices {i} and {j}")
        rows.append(dict(indices=[i, j],
                         baseline=measure(ref, read(baseline, "render", i), mask),
                         candidate=measure(ref, read(candidate, "render", j), mask)))
    return dict(blur_sigma_pixels=list(zip(SCALES, SCALES[1:])), rows=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--pair", nargs=2, type=int, action="append", required=True,
                        metavar=("BASE_INDEX", "NEW_INDEX"))
    args = parser.parse_args()
    print(json.dumps(compare(args.baseline, args.candidate, args.pair), allow_nan=False, indent=2))
