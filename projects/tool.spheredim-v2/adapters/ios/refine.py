# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy>=2.2,<3", "scipy>=1.14,<2", "opencv-python-headless>=4.10,<6"]
# ///
"""Refine a metric ARKit trajectory with depth-guided, two-view feature tracks."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import zipfile

import cv2
import numpy as np
from scipy import sparse
from scipy.spatial.transform import Rotation
from scipy.spatial import cKDTree


def load_capture(archive):
    def decode(name):
        return cv2.imdecode(np.frombuffer(scan.read(name), np.uint8), cv2.IMREAD_UNCHANGED)

    def read(name):
        meta = json.loads(scan.read(name + ".json"))
        pose = np.array(meta["cameraPoseARFrame"]).reshape(4, 4)
        pose[:3, 1:3] *= -1
        k = np.array(meta["intrinsics"]).reshape(3, 3)
        prefix, index = name.rsplit("frame_", 1)
        depth = decode(prefix + "depth_" + index + ".png").astype(float) * .001
        conf = decode(prefix + "conf_" + index + ".png")
        depth[(conf != 2) | (depth < .25) | (depth > 5)] = 0
        depth[cv2.dilate(depth, None) - cv2.erode(depth, None) > .1] = 0
        photo = cv2.imdecode(np.frombuffer(scan.read(name + ".jpg"), np.uint8),
                             cv2.IMREAD_GRAYSCALE | cv2.IMREAD_IGNORE_ORIENTATION)
        return int(index), pose, k, depth, photo

    with zipfile.ZipFile(archive) as scan, ThreadPoolExecutor(10) as pool:
        names = sorted(n[:-4] for n in scan.namelist() if re.fullmatch(r"(?:.*/)?frame_\d+\.jpg", n))
        indices, poses, k, depths, images = zip(*pool.map(read, names))
    poses = np.stack(poses)
    return np.array(indices), poses[:, :3, :3], poses[:, :3, 3], np.stack(k), depths, images


def matches(rot, pos, k, depths, photos):
    h, w = photos[0].shape
    dh, dw = depths[0].shape
    # Revisit photos taken from a similar vantage point, even on a later sweep.
    tree = cKDTree(np.column_stack([pos, rot[:, :, 2]]))
    _, near = tree.query(tree.data, k=min(len(pos), 32))
    rng = np.random.default_rng(42)
    offsets = rng.choice([-1, 1], size=len(pos))

    def track(i):
        corners = cv2.goodFeaturesToTrack(photos[i], 650, .006, 20, blockSize=5)
        if corners is None:
            return []
        uv = corners[:, 0]
        z = depths[i][(uv[:, 1]*dh/h).astype(int), (uv[:, 0]*dw/w).astype(int)]
        uv, z = uv[z > 0], z[z > 0]
        rays = (uv-k[i, :2, 2]) / k[i, [0, 1], [0, 1]]
        xyz = np.column_stack([rays, np.ones(len(z))])*z[:, None] @ rot[i].T + pos[i]
        candidates = [i+1, i-1, i+2*offsets[i], i+4*offsets[i]]
        candidates.extend([j for j in near[i] if abs(i-j) > 6][:5])
        edges = []
        for j in candidates:
            if j < 0 or j >= len(pos) or rot[i, :, 2] @ rot[j, :, 2] < .65:
                continue
            q = (xyz - pos[j]) @ rot[j]
            pred = q[:, :2] / np.maximum(q[:, 2:], .1) * k[j, [0, 1], [0, 1]] + k[j, :2, 2]
            inside = (pred > 12).all(1) & (pred < [w-12, h-12]).all(1) & (q[:, 2] > .25)
            a = np.flatnonzero(inside)
            if len(a) < 15:
                continue
            options = dict(winSize=(19, 19), maxLevel=2, flags=cv2.OPTFLOW_USE_INITIAL_FLOW)
            found, ok, err = cv2.calcOpticalFlowPyrLK(
                photos[i], photos[j], uv[a], pred[a].astype('f'), **options)
            back, good, _ = cv2.calcOpticalFlowPyrLK(photos[j], photos[i], found, uv[a], **options)
            valid = ((ok & good).ravel().astype(bool) & (err.ravel() < 22)
                     & (np.linalg.norm(back-uv[a], axis=1) < .8)
                     & (np.linalg.norm(found-pred[a], axis=1) < 45))
            if valid.sum() < 10:
                continue
            ids = a[valid]
            edges.append(np.column_stack([np.full(len(ids), i), np.full(len(ids), j),
                                          uv[ids], z[ids], found[valid]]))
        return edges

    edges = []
    with ThreadPoolExecutor(12) as pool:
        for i, batch in enumerate(pool.map(track, range(len(pos)))):
            edges.extend(batch)
            if (i+1) % 80 == 0:
                print(f"Matched {i+1}/{len(pos)} photographs", flush=True)
    if not edges:
        raise ValueError("Insufficient overlap for pose adjustment")
    return np.concatenate(edges)

def project(edge, rot, pos, k):
    """Linearize pixel reprojection in world coordinates at both cameras."""
    i, j = edge[:, :2].astype(int).T
    uv, z, observed = edge[:, 2:4], edge[:, 4:5], edge[:, 5:]
    rays = (uv-k[i, :2, 2]) / k[i][:, [0, 1], [0, 1]]
    rays = np.column_stack([rays, np.ones(len(z))])
    source = np.einsum("nij,nj->ni", rot[i], rays*z)
    target = source + pos[i] - pos[j]
    view = np.einsum("nji,nj->ni", rot[j], target)
    scale = np.maximum(view[:, 2:], .1)
    xy = view[:, :2] / scale
    focal = k[j][:, [0, 1], [0, 1]]
    error = xy * focal + k[j, :2, 2] - observed
    axes = rot[j].transpose(0, 2, 1)
    grad = (axes[:, :2]-xy[:, :, None]*axes[:, 2:]) * (focal/scale)[:, :, None]
    jac = np.concatenate([grad, np.cross(source[:, None], grad),
                          -grad, -np.cross(target[:, None], grad)], axis=2)
    # Marginalize the landmark's unknown distance along the source ray.
    # A noisy depth measurement should constrain the epipolar direction weakly.
    depth_sigma = .012 + .01*z
    drift = np.einsum("nij,nj->ni", grad, source/z) * depth_sigma
    length2 = np.sum(drift**2, axis=1)
    factor = 1 / np.sqrt(1 + length2)
    shrink = (factor**2 / (1 + factor))[:, None] * drift
    jac -= shrink[:, :, None] * np.einsum("ni,nij->nj", drift, jac)[:, None, :]
    normal = error - shrink * np.sum(error*drift, axis=1, keepdims=True)
    return error, normal, jac


def solve(edges, rot, pos, k):
    """Joint robust least squares, with a soft prior on the measured trajectory."""
    n = len(pos)
    ids = edges[:, :2].astype(int)
    # Every observation of a given source corner stays on one side of the split.
    key = ids[:, 0]*31 + edges[:, 2].astype(int)*17 + edges[:, 3].astype(int)*13
    train, test = edges[key % 5 != 0], edges[key % 5 == 0]
    if min(len(train), len(test)) == 0:
        raise ValueError("Need both training and check correspondences")
    r, p = rot.copy(), pos.copy()

    def stats():
        error, normalized, _ = project(test, r, p, k)
        return dict(median_px=float(np.median(np.linalg.norm(error, axis=1))),
                    p90_px=float(np.percentile(np.linalg.norm(error, axis=1), 90)),
                    median_normalized=float(np.median(np.linalg.norm(normalized, axis=1))))

    report = dict(matches=len(train), check_matches=len(test), before=stats())
    # One sparse block per camera. Keep weakly observed frames near the scan.
    prior = np.tile([220.]*3 + [400.]*3, n)
    for radius in (7, 4, 2.5, 1.8, 1.4, 1.2, 1.2):
        h = sparse.diags(prior**2, format="csr")
        angle = Rotation.from_matrix(r @ rot.transpose(0, 2, 1)).as_rotvec()
        b = -prior**2 * np.column_stack([p-pos, angle]).ravel()
        for start in range(0, len(train), 50000):
            batch = train[start:start+50000]
            _, err, jac = project(batch, r, p, k)
            weight = 1 / np.sqrt(1 + np.sum(err**2, axis=1) / radius**2)
            columns = batch[:, :2].astype(int)[:, :, None]*6 + np.arange(6)
            indices = columns.reshape(-1, 12).repeat(2, axis=0).ravel()
            a = sparse.csr_matrix(((jac*weight[:, None, None]).ravel(), indices,
                                   np.arange(0, len(indices)+1, 12)), shape=(len(batch)*2, 6*n))
            h += a.T @ a
            b -= a.T @ (err*weight[:, None]).ravel()
        delta = sparse.linalg.spsolve(h.tocsc(), b).reshape(n, 6)
        p += delta[:, :3]
        r = Rotation.from_rotvec(delta[:, 3:]).as_matrix() @ r
        print(f"Reweighted solve at {radius:.1f} px, max update {np.linalg.norm(delta, axis=1).max():.5f}", flush=True)

    report["after"] = stats()
    report["supported_photos"] = len(np.unique(train[:, :2]))
    report["shift_mm_p50_p95_max"] = np.percentile(np.linalg.norm(p-pos, axis=1)*1000, [50, 95, 100]).tolist()
    if (not np.isfinite(p).all() or report["after"]["median_normalized"] >= report["before"]["median_normalized"]
            or report["shift_mm_p50_p95_max"][-1] > 100):
        raise ValueError(f"Unreliable pose correction: {report}")
    return r @ rot.transpose(0, 2, 1), p-pos, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    print("--- Match nearby and revisited views", flush=True)
    ids, rot, pos, k, depths, photos = load_capture(args.archive)
    edges = matches(rot, pos, k, depths, photos)
    del depths, photos
    print("--- Refine camera poses", flush=True)
    rotations, shifts, report = solve(edges, rot, pos, k)
    print(json.dumps(report), flush=True)
    with args.archive.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    result = dict(archive_sha256=digest, frames=ids.tolist(),
                  rotation_vectors=Rotation.from_matrix(rotations).as_rotvec().tolist(),
                  translations=shifts.tolist(), metrics=report)
    args.output.write_text(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
