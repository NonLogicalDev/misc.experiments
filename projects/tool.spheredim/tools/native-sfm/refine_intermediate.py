"""Register a timestamp between two solved rig poses using physical lens tracks."""
import cv2
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation


def between(left, right, fraction):
    """Interpolate a world-from-rig transform for initialization only."""
    if not 0 < fraction < 1:
        raise ValueError("Expected an intermediate timestamp")
    delta = Rotation.from_matrix(left[:, :3].T @ right[:, :3]).as_rotvec()
    rotation = left[:, :3] @ Rotation.from_rotvec(delta * fraction).as_matrix()
    return np.column_stack((rotation, left[:, 3] * (1 - fraction) + right[:, 3] * fraction))


def track(source, target, source_mask, target_mask, xy):
    """Track landmarks in native lens ERP images, checking the return trip."""
    if (source.ndim != 2 or source.shape[1] != 2 * source.shape[0]
            or any(im.shape != source.shape for im in (target, source_mask, target_mask))):
        raise ValueError("Expected equal 2:1 grayscale images and keep masks")
    if not len(xy):
        return np.empty((0, 2)), np.zeros(0, bool)

    def inside(points, mask):
        x, y = np.rint(points).astype(int).T
        h, w = mask.shape
        valid = (x >= 13) & (x < w - 13) & (y >= 13) & (y < h - 13)
        valid[valid] &= mask[y[valid], x[valid]] != 0
        return valid

    xy = np.ascontiguousarray(xy, dtype=np.float32)
    options = dict(winSize=(25, 25), maxLevel=4)
    q, ok, _ = cv2.calcOpticalFlowPyrLK(source, target, xy, None, **options)
    back, ok2, _ = cv2.calcOpticalFlowPyrLK(target, source, q, None, **options)
    good = (ok & ok2).ravel().astype(bool) & (np.linalg.norm(back - xy, axis=1) < 1.)
    good &= inside(xy, source_mask) & inside(q, target_mask)
    return q, good


def bearings(xy, width):
    """Convert zero-based pixel centers to unit vectors in the lens frame."""
    lon, lat = ((np.asarray(xy) + .5) * (2 * np.pi / width) - [np.pi, np.pi / 2]).T
    return np.column_stack((np.sin(lon) * np.cos(lat), np.sin(lat), np.cos(lon) * np.cos(lat)))


def refine(initial, rig, xyz, rays, lenses, ids, width):
    """Fit one body pose. Each (R, offset) maps body axes to a lens and locates its center in body space."""
    indices = np.asarray(lenses)
    if width <= 0 or indices.ndim != 1 or indices.dtype.kind not in 'iu':
        raise ValueError("Expected a positive image width and integer lens indices")
    if set(indices.tolist()) != {0, 1} or len(rig) != 2:
        raise ValueError("Need both physical lenses")
    if xyz.shape != rays.shape or xyz.shape != (len(indices), 3) or len(ids) != len(indices):
        raise ValueError("Inconsistent track shapes")
    if not np.isfinite(xyz).all() or np.any(np.asarray(ids) < 0):
        raise ValueError("Expected finite landmarks with valid point IDs")
    if not np.allclose(np.linalg.norm(rays, axis=1), 1, atol=1e-5):
        raise ValueError("Expected unit bearings")
    offsets = np.stack([offset for _, offset in rig])[indices]
    body_rays = np.einsum("ni,nij->nj", rays, np.stack([r for r, _ in rig])[indices])
    # Keep every observation of one landmark on the same side of the split.
    test = np.asarray(ids) % 5 == 0
    train = ~test
    if any(len(np.unique(np.asarray(ids)[part & (indices == i)])) < 12
           for part in (train, test) for i in range(2)):
        raise ValueError("Too few landmarks per lens for an independent check")

    def pose(x):
        return initial[:, :3] @ Rotation.from_rotvec(x[:3]).as_matrix(), initial[:, 3] + x[3:]

    def error(x):
        rot, center = pose(x)
        v = (xyz - center) @ rot - offsets
        v /= np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-10)
        return (v - body_rays) * (width / (2 * np.pi))

    x = np.zeros(6)
    before = np.linalg.norm(error(x), axis=1)
    for scale in (5., 1.):
        result = least_squares(lambda p: error(p)[train].ravel(), x, loss="soft_l1", f_scale=scale)
        if not result.success:
            raise ValueError("Rig pose did not converge")
        x = result.x
    after = np.linalg.norm(error(x), axis=1)
    report = []
    for i in range(2):
        check = test & (indices == i)
        report.append(dict(count=int(check.sum()), before=float(np.median(before[check])),
                           after=float(np.median(after[check])), p90=float(np.percentile(after[check], 90))))
    return np.column_stack(pose(x)), report


def register(left, right, fraction, rig, frames, landmarks, coordinate_width):
    """Register an intermediate rig timestamp using both neighboring observations.

    frames[lens] holds (left, target, right) pairs of grayscale images and
    keep masks. landmarks[lens][side] holds (xy, xyz, ids) for one neighbor.
    xy uses COLMAP pixel coordinates in a coordinate_width-wide panorama.
    xyz, lens offsets and pose translations must share one world scale.
    """
    if len(frames) != 2 or len(landmarks) != 2 or coordinate_width <= 0:
        raise ValueError("Expected two lens streams and a positive landmark image width")
    initial = between(left, right, fraction)
    width = frames[0][1][0].shape[1]
    samples = []
    for lens, (views, sources) in enumerate(zip(frames, landmarks)):
        if len(views) != 3 or len(sources) != 2:
            raise ValueError("Expected two anchors and one target per lens")
        target, mask = views[1]
        if target.shape[1] != width:
            raise ValueError("Both lenses must use the same image size")
        for (src, src_mask), (xy, xyz, ids) in zip((views[0], views[2]), sources):
            xy = np.asarray(xy, dtype=float) * (width / coordinate_width) - .5
            q, good = track(src, target, src_mask, mask, xy)
            samples.append((np.asarray(xyz)[good], bearings(q[good], width),
                            np.full(good.sum(), lens), np.asarray(ids)[good]))
    values = [np.concatenate(parts) for parts in zip(*samples)]
    return refine(initial, rig, *values, width)
