#!/usr/bin/env python3
"""Estimate one rotation from corresponding physical-lens ERP image pairs.

No views are synthesized. Inputs are (ground truth, prediction, validity mask)
arrays, one tuple per physical lens. World-from-ERP matrices use the pinned SfM
bearing convention in refine_intermediate.py. The result maps prediction rays
to ground-truth rays in the common world frame. Fit and evaluation use disjoint
checkerboard spatial blocks; this measures correspondence residual, not pose truth.
"""
import cv2
import numpy as np


def bearings(xy, width, height):
    lon, lat = ((np.asarray(xy) + 0.5) * (2 * np.pi / width) - [np.pi, np.pi / 2]).T
    return np.column_stack((np.sin(lon) * np.cos(lat), np.sin(lat), np.cos(lon) * np.cos(lat)))


def _rotation(source, target):
    u, _, vt = np.linalg.svd(target.T @ source)
    d = np.eye(3)
    d[-1, -1] = np.linalg.det(u @ vt)
    return u @ d @ vt


def _errors(source, target, rotation, width):
    transformed = source @ rotation.T
    angles = np.arctan2(np.linalg.norm(np.cross(transformed, target), axis=1),
                        np.sum(transformed * target, axis=1))
    return angles * width / (2 * np.pi)


def _gray(image):
    if image.ndim == 2:
        return image
    if image.ndim == 3 and image.shape[2] in (3, 4):
        return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY if image.shape[2] == 3 else cv2.COLOR_BGRA2GRAY)
    raise ValueError('images must be grayscale, BGR, or BGRA')


def measure_erp_rotation(pairs, world_from_erp=None, *, block_size=128,
                         ratio=0.75, max_error_px=3.0, iterations=2000, seed=0):
    """Fit a robust common rotation and score disjoint spatial blocks.

    Images must be uint8 and share dimensions. Masks are nonzero where both images
    are valid; provide conservative masks at both correspondence endpoints.
    world_from_erp is one proper 3x3 rotation per pair (identity by default).
    Errors are spherical angular distances expressed as equatorial ERP pixels.
    Raises ValueError for invalid inputs or insufficient fit/held-out matches.
    """
    pairs = list(pairs)
    if not pairs or block_size < 1 or not 0 < ratio < 1 or max_error_px <= 0 or iterations < 1:
        raise ValueError('invalid pairs or configuration')
    matrices = [np.eye(3) for _ in pairs] if world_from_erp is None else list(world_from_erp)
    if len(matrices) != len(pairs):
        raise ValueError('one world_from_erp matrix is required per pair')
    sift = cv2.SIFT_create(nfeatures=5000)
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    sources, targets, fit_flags, lens_ids = [], [], [], []
    shape = None
    for lens, ((truth, prediction, mask), matrix) in enumerate(zip(pairs, matrices)):
        truth, prediction, mask = np.asarray(truth), np.asarray(prediction), np.asarray(mask)
        a, b = _gray(truth), _gray(prediction)
        if a.dtype != np.uint8 or b.dtype != np.uint8 or a.shape != b.shape or mask.shape != a.shape:
            raise ValueError('images must be same-sized uint8 arrays with a 2D mask')
        h, w = a.shape
        if w != 2 * h or (shape is not None and shape != a.shape):
            raise ValueError('all images must have the same 2:1 ERP dimensions')
        shape = a.shape
        matrix = np.asarray(matrix, dtype=float)
        if matrix.shape != (3, 3) or not np.all(np.isfinite(matrix)) or not np.allclose(matrix.T @ matrix, np.eye(3), atol=1e-5) or not np.isclose(np.linalg.det(matrix), 1, atol=1e-5):
            raise ValueError('world_from_erp must be a proper rotation matrix')
        valid = np.uint8(mask != 0) * 255
        ka, da = sift.detectAndCompute(a, valid)
        kb, db = sift.detectAndCompute(b, valid)
        if da is None or db is None or len(da) < 2 or len(db) < 2:
            continue
        def matches(x, y):
            return {p[0].queryIdx: p[0].trainIdx for p in matcher.knnMatch(x, y, k=2)
                    if len(p) == 2 and p[0].distance < ratio * p[1].distance}
        forward, backward = matches(da, db), matches(db, da)
        for i, j in forward.items():
            if backward.get(j) != i:
                continue
            pt, ps = np.array(ka[i].pt), np.array(kb[j].pt)
            # Require both endpoints to occupy the same block, preventing leakage.
            ct, cs = (pt // block_size).astype(int), (ps // block_size).astype(int)
            if not np.array_equal(ct, cs):
                continue
            targets.append(bearings(pt[None], w, h)[0] @ matrix.T)
            sources.append(bearings(ps[None], w, h)[0] @ matrix.T)
            fit_flags.append((ct[0] + ct[1]) % 2 == 0)
            lens_ids.append(lens)
    source, target = np.asarray(sources), np.asarray(targets)
    fit_flags, lens_ids = np.asarray(fit_flags, dtype=bool), np.asarray(lens_ids)
    if len(source) < 8 or fit_flags.sum() < 6 or (~fit_flags).sum() < 3:
        raise ValueError('insufficient spatially separated fit or held-out matches')
    fs, ft = source[fit_flags], target[fit_flags]
    rng = np.random.default_rng(seed)
    best = None
    for _ in range(iterations):
        idx = rng.choice(len(fs), 3, replace=False)
        candidate = _rotation(fs[idx], ft[idx])
        errors = _errors(fs, ft, candidate, w)
        inliers = errors <= max_error_px
        score = (int(inliers.sum()), -float(np.sum(np.minimum(errors, max_error_px))))
        if best is None or score > best[0]:
            best = (score, inliers)
    if best[0][0] < 6:
        raise ValueError('insufficient robust rotation inliers')
    inliers = best[1]
    for _ in range(3):
        rotation = _rotation(fs[inliers], ft[inliers])
        new = _errors(fs, ft, rotation, w) <= max_error_px
        if new.sum() < 6:
            raise ValueError('rotation refinement lost inliers')
        inliers = new
    rotation = _rotation(fs[inliers], ft[inliers])
    def stats(select):
        before = _errors(source[select], target[select], np.eye(3), w)
        after = _errors(source[select], target[select], rotation, w)
        return {'count': int(select.sum()), 'before_median_px': float(np.median(before)),
                'after_median_px': float(np.median(after)), 'after_p90_px': float(np.percentile(after, 90))}
    fit_lenses = lens_ids[fit_flags]
    inliers_per_lens = [int(np.sum(inliers & (fit_lenses == i))) for i in range(len(pairs))]
    limitations = [] if all(n >= 6 for n in inliers_per_lens) else ['Fewer than six fit inliers on at least one lens; joint lens support is insufficient.']
    return {'rotation_prediction_to_truth': rotation, 'fit': stats(fit_flags),
            'inliers_per_lens': inliers_per_lens, 'limitations': limitations,
            'held_out': stats(~fit_flags), 'fit_inliers': int(inliers.sum()),
            'per_lens': [{'fit': stats(fit_flags & (lens_ids == i)) if np.any(fit_flags & (lens_ids == i)) else None,
                          'held_out': stats(~fit_flags & (lens_ids == i)) if np.any(~fit_flags & (lens_ids == i)) else None}
                         for i in range(len(pairs))]}
