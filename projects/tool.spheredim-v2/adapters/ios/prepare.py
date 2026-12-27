# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = [
#   "numpy>=2.2,<3", "scipy>=1.14,<2", "numba>=0.61,<1",
#   "opencv-python-headless>=4.10,<6", "scikit-image>=0.25,<1",
# ]
# ///
"""Fuse a 3D Scanner App RGB-D capture from raw frames. Run with uv run --script."""
import argparse
import hashlib
import io
import json
import math
import re
import time
import zipfile
from pathlib import Path

import cv2
import numpy as np
from numba import njit, typed, types
from scipy.spatial.transform import Rotation
from skimage.measure import marching_cubes

B = 8  # One sparse block holds B³ voxels.
Z_UP = np.array([[1., 0., 0.], [0., 0., -1.], [0., 1., 0.]])
CV_TO_AR = np.diag([1., -1., -1.])


def calibration(meta):
    pose = np.asarray(meta["cameraPoseARFrame"]).reshape(4, 4)
    k = np.asarray(meta["intrinsics"]).reshape(3, 3)
    rot = Z_UP @ pose[:3, :3] @ CV_TO_AR
    if (not np.isfinite(pose).all() or not np.isfinite(k).all() or
            np.linalg.det(rot) < 0 or not np.allclose(rot.T @ rot, np.eye(3), atol=1e-4)
            or min(k[0, 0], k[1, 1]) <= 0):
        raise ValueError(f"Invalid camera calibration at frame {meta['frame_index']}")
    return Rotation.from_matrix(rot).as_matrix(), Z_UP @ pose[:3, 3], k


def decode(data, mode=cv2.IMREAD_UNCHANGED):
    image = cv2.imdecode(np.frombuffer(data, np.uint8), mode)
    if image is None:
        raise ValueError("Invalid capture image")
    return image


def clean_depth(depth, conf, far):
    if depth.dtype != np.uint16 or conf.dtype != np.uint8 or depth.shape != conf.shape:
        raise ValueError("Expected corresponding 16-bit depth and 8-bit confidence images")
    if conf.max() > 2:
        raise ValueError("Expected ARKit confidence levels 0, 1, 2")
    z = depth.astype(np.float32) * .001
    # A mixed pixel on a depth discontinuity can create a wall between objects.
    spread = cv2.dilate(z, None) - cv2.erode(z, None)
    z[(conf == 0) | (z < .2) | (z > far) | (spread > .04 + .045 * z)] = 0
    return z


@njit
def integrate(blocks, depth, conf, color, rot, pos, k, voxel):
    """Project voxel centers only in blocks touching the measured surface."""
    trunc = 3.0 * voxel
    h, w = depth.shape
    fx, fy, cx, cy = k[0, 0], k[1, 1], k[0, 2], k[1, 2]
    active = set()
    for v in range(h):
        y = (v + .5 - cy) / fy
        for u in range(w):
            d = np.float64(depth[v, u])
            if d == 0:
                continue
            x = (u + .5 - cx) / fx
            dx = rot[0, 0] * x + rot[0, 1] * y + rot[0, 2]
            dy = rot[1, 0] * x + rot[1, 1] * y + rot[1, 2]
            dz = rot[2, 0] * x + rot[2, 1] * y + rot[2, 2]
            for distance in (d - trunc, float(d), d + trunc):
                active.add((math.floor((pos[0] + dx * distance) / (B * voxel)),
                            math.floor((pos[1] + dy * distance) / (B * voxel)),
                            math.floor((pos[2] + dz * distance) / (B * voxel))))
    for key in active:
        if key not in blocks:
            blocks[key] = np.zeros((B, B, B, 6), np.float32)
        block = blocks[key]
        for i in range(B):
            x = (key[0] * B + i + .5) * voxel - pos[0]
            for j in range(B):
                y = (key[1] * B + j + .5) * voxel - pos[1]
                for l in range(B):
                    z = (key[2] * B + l + .5) * voxel - pos[2]
                    t = rot[0, 2] * x + rot[1, 2] * y + rot[2, 2] * z
                    if t < .1:
                        continue
                    u = fx * (rot[0, 0] * x + rot[1, 0] * y + rot[2, 0] * z) / t + cx
                    v = fy * (rot[0, 1] * x + rot[1, 1] * y + rot[2, 1] * z) / t + cy
                    if u < 0 or u >= w or v < 0 or v >= h:
                        continue
                    d = depth[int(v), int(u)]
                    dist = d - t
                    if d == 0 or abs(dist) > trunc:
                        continue
                    weight = (1. if conf[int(v), int(u)] == 2 else .35) / max(1., d * d)
                    cell = block[i, j, l]
                    cell[0] += weight * (dist / trunc)
                    cell[1] += weight
                    if color.size and abs(dist) < trunc * .75:
                        c = color[int(v * color.shape[0] / h), int(u * color.shape[1] / w)]
                        cw = weight * (1 - abs(dist) / trunc)
                        cell[2] += cw
                        for ch in range(3):
                            cell[3 + ch] += cw * c[2 - ch]


@njit
def volume(blocks, low, shape, min_weight):
    field = np.ones(shape, dtype=np.float32)
    valid = np.zeros(shape, dtype=np.bool_)
    for key, block in blocks.items():
        x, y, z = (key[0] - low[0]) * B, (key[1] - low[1]) * B, (key[2] - low[2]) * B
        for i in range(B):
            for j in range(B):
                for k in range(B):
                    cell = block[i, j, k]
                    if cell[1] >= min_weight:
                        field[x+i, y+j, z+k] = cell[0] / cell[1]
                        valid[x+i, y+j, z+k] = True
    return field, valid


@njit
def colors(blocks, xyz):
    rgb = np.zeros((len(xyz), 3), np.float32)
    known = np.zeros(len(xyz), np.bool_)
    for n in range(len(xyz)):
        x, y, z = xyz[n]
        total = 0.
        for i in range(math.floor(x), math.floor(x) + 2):
            for j in range(math.floor(y), math.floor(y) + 2):
                for k in range(math.floor(z), math.floor(z) + 2):
                    key = (i // B, j // B, k // B)
                    if key not in blocks:
                        continue
                    cell = blocks[key][i % B, j % B, k % B]
                    weight = (1. - abs(x-i)) * (1. - abs(y-j)) * (1. - abs(z-k))
                    total += weight * cell[2]
                    for ch in range(3):
                        rgb[n, ch] += weight * cell[3+ch]
        if total > 1e-6:
            known[n] = True
            for ch in range(3):
                rgb[n, ch] /= total
    return rgb, known


def surface(blocks, voxel, min_weight):
    keys = np.asarray(list(blocks.keys()))
    if not len(keys):
        raise ValueError("No usable depth observations")
    low = keys.min(axis=0)
    shape = tuple((keys.max(axis=0) - low + 1) * B)
    if math.prod(shape) > 600_000_000:
        raise ValueError("Mesh grid too large. Increase --voxel to reduce memory use.")
    field, valid = volume(blocks, low, shape, min_weight)
    # The marching-cubes mask indexes a cell by its upper corner. Require
    # all eight corners to have depth support to avoid sealing unknown space.
    for axis in range(3):
        plane = np.moveaxis(valid, axis, 0)
        plane[1:] &= plane[:-1]
        plane[0] = False
    # For our right-handed XYZ grid, positive TSDF lies on the camera side.
    # Order the triangles so the right-hand cross product faces free space.
    xyz, faces, _, _ = marching_cubes(field, 0., mask=valid, gradient_direction="descent", allow_degenerate=False)
    del field, valid
    xyz += (low * B).astype(np.float32)
    rgb, known = colors(blocks, xyz)
    xyz = (xyz + .5) * voxel
    # Intermediate depth frames have no JPEG. Give unobserved vertices a
    # neutral display color and exclude them from training seeds.
    rgb[~known] = 154
    return xyz, faces, rgb.round().clip(0, 255).astype(np.uint8), known


def write_ply(out, xyz, faces, rgb):
    with out.open("wb") as f:
        f.write(("ply\nformat binary_little_endian 1.0\n"
                 f"element vertex {len(xyz)}\nproperty float x\nproperty float y\nproperty float z\n"
                 "property uchar red\nproperty uchar green\nproperty uchar blue\n"
                 f"element face {len(faces)}\nproperty list uchar int vertex_indices\nend_header\n").encode())
        vertices = np.empty(len(xyz), dtype=[("xyz", "<f4", 3), ("rgb", "u1", 3)])
        vertices["xyz"], vertices["rgb"] = xyz, rgb
        vertices.tofile(f)
        tri = np.empty(len(faces), dtype=[("count", "u1"), ("ids", "<i4", 3)])
        tri["count"], tri["ids"] = 3, faces
        tri.tofile(f)


def seed_points(out, xyz, rgb, known, spacing):
    xyz, rgb = xyz[known], rgb[known]
    if not len(xyz):
        raise ValueError("No measured colors on the reconstructed surface")
    grid = np.floor(xyz / spacing).astype(np.int64)
    grid -= grid.min(axis=0)
    key = np.ravel_multi_index(grid.T, grid.max(axis=0) + 1)
    ids = np.unique(key, return_index=True)[1]
    pts = np.column_stack((xyz[ids], rgb[ids]))
    fmt = "%.6f %.6f %.6f %d %d %d"
    with out.open("w") as f:
        f.write(f"ply\nformat ascii 1.0\nelement vertex {len(pts)}\n"
                "property float x\nproperty float y\nproperty float z\n"
                "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n")
        np.savetxt(f, pts, fmt=fmt)
    text = io.StringIO()
    text.write("# POINT3D_ID X Y Z R G B ERROR TRACK[]\n")
    np.savetxt(text, np.column_stack((np.arange(1, len(pts)+1), pts)), fmt="%d " + fmt + " 0")
    return len(pts), text.getvalue()


def alignment(previous, current, scale=1.0):
    """Compare measured Z to projected Z at overlapping high-confidence pixels."""
    before, r0, p0, k0 = previous
    after, r1, p1, k1 = current
    v, u = np.nonzero(before)
    v, u = v[::12], u[::12]
    rays = np.stack((u + .5, v + .5, np.ones_like(v)), axis=1) @ np.linalg.inv(k0).T
    xyz = ((rays * (before[v, u, None] * scale)) @ r0.T + p0 - p1) @ r1
    xyz = xyz[xyz[:, 2] > .1]
    uvz = xyz @ k1.T
    u, v = np.floor(uvz[:, :2] / uvz[:, 2:]).astype(int).T
    keep = (u >= 0) & (v >= 0) & (u < after.shape[1]) & (v < after.shape[0])
    expected = xyz[keep, 2] / scale
    measured = after[v[keep], u[keep]]
    return np.abs(measured - expected)[measured > 0]


def pose_corrections(path, archive, indices):
    # Apply the same motion to intervening depth-only frames as to the photos.
    data = json.loads(path.read_text())
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != data["archive_sha256"]:
            raise ValueError("Pose refinement belongs to a different capture")
    frames = data["frames"]
    if len(frames) < 2 or np.any(np.diff(frames) <= 0):
        raise ValueError("Expected ordered correction frames")

    def interpolate(key):
        values = np.asarray(data[key])
        if values.shape != (len(frames), 3) or not np.isfinite(values).all():
            raise ValueError(f"Invalid {key}")
        return np.column_stack([np.interp(indices, frames, v) for v in values.T])

    rotation = Rotation.from_rotvec(interpolate("rotation_vectors")).as_matrix()
    return Z_UP @ rotation @ Z_UP.T, interpolate("translations") @ Z_UP.T


def prepare(args):
    started = time.monotonic()
    out = args.output
    out.mkdir(parents=True, exist_ok=True)
    blocks = typed.Dict.empty(types.UniTuple(types.int64, 3), types.float32[:, :, :, ::1])
    cameras, images, poses = [], [], []
    errors = {1.: [], .5: [], 2.: []}
    previous = None
    with zipfile.ZipFile(args.archive) as scan, zipfile.ZipFile(out / "colmap.zip", "w") as dataset:
        names = set(scan.namelist())
        roots = {n[:-len("frame_00000.json")] for n in names if re.fullmatch(r"(?:.*/)?frame_00000.json", n)}
        if len(roots) != 1:
            raise ValueError("Expected one raw scanner capture")
        root = roots.pop()
        indices = sorted(int(m[1]) for n in names if (m := re.fullmatch(re.escape(root) + r"frame_(\d+)\.json", n)))[:args.limit]
        corrections = None
        if getattr(args, "refinement", None):
            corrections = pose_corrections(args.refinement, args.archive, indices)
        print("--- Fuse depth frames", flush=True)
        for i, index in enumerate(indices):
            frame = f"frame_{index:05d}"
            meta = json.loads(scan.read(root + frame + ".json"))
            rot, pos, k = calibration(meta)
            if corrections is not None:
                rot = corrections[0][i] @ rot
                pos += corrections[1][i]
            depth = decode(scan.read(root + f"depth_{index:05d}.png"))
            confidence = decode(scan.read(root + f"conf_{index:05d}.png"))
            z = clean_depth(depth, confidence, args.far)
            name = frame + ".jpg"
            color = np.empty((0, 0, 3), np.uint8)
            if root + name in names:
                raw = scan.read(root + name)
                image = decode(raw, cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
                if i == 0:
                    height, width = image.shape[:2]
                    t0 = float(meta["time"])
                if image.shape[:2] != (height, width):
                    raise ValueError("Image dimensions changed during capture")
                color = cv2.resize(image, (width // 2, height // 2), interpolation=cv2.INTER_AREA)
                dataset.writestr(f"images/{name}", raw)
                num = len(poses) + 1
                cameras.append(f"{num} PINHOLE {width} {height} {k[0,0]} {k[1,1]} {k[0,2]} {k[1,2]}\n")
                q = Rotation.from_matrix(rot.T).as_quat(scalar_first=True)
                translation = -rot.T @ pos
                extrinsics = " ".join(f"{x:.12g}" for x in [*q, *translation])
                images.append(f"{num} {extrinsics} {num} {name}\n\n")
                poses.append(dict(id=str(num), name=name, sourceFrame=index, timeSeconds=meta["time"]-t0,
                                  cameraToWorld=np.column_stack((rot, pos)).tolist(), intrinsics=k.tolist(),
                                  width=width, height=height))
            elif i == 0:
                raise ValueError("First depth frame requires its original RGB photo")
            kd = np.diag([z.shape[1] / width, z.shape[0] / height, 1.]) @ k
            current = (np.where(confidence == 2, z, 0), rot, pos, kd)
            if previous and np.linalg.norm(pos - previous[2]) > .02:
                for scale in errors:
                    errors[scale].append(alignment(previous, current, scale))
            previous = current
            integrate(blocks, z, confidence, color, rot, pos, kd, args.voxel)
            if i == 0 or (i+1) % 50 == 0 or i+1 == len(indices):
                print(f"TSDF {i+1}/{len(indices)} · {len(poses)} photos · {len(blocks)} blocks · {time.monotonic()-started:.1f}s", flush=True)

        print("--- Extract mesh", flush=True)
        xyz, faces, rgb, known = surface(blocks, args.voxel, args.min_weight)
        write_ply(out / "mesh.ply", xyz, faces, rgb)
        print("--- Package photographs and seeds", flush=True)
        seeds, text = seed_points(out / "points.ply", xyz, rgb, known, args.spacing)
        for filename, body in [("images", "".join(images)), ("cameras", "".join(cameras)), ("points3D", text)]:
            dataset.writestr(f"sparse/0/{filename}.txt", body, compress_type=zipfile.ZIP_DEFLATED)
    pose_json = dict(positions=[np.asarray(p["cameraToWorld"])[:, 3].tolist() for p in poses],
                     cameraPoses=poses, up=[0, 0, 1], units="meters",
                     coordinates="Z-up, camera-to-world 3x4 rows, x right y down z forward")
    (out / "poses.json").write_text(json.dumps(pose_json))
    residuals = {}
    for scale, pieces in errors.items():
        if pieces and sum(map(len, pieces)):
            values = np.concatenate(pieces)
            residuals[str(scale)] = dict(samples=len(values), median_mm=float(np.median(values)*1e3),
                                         p90_mm=float(np.percentile(values, 90)*1e3))
    metrics = dict(depth_frames=len(indices), training_images=len(poses), voxel_m=args.voxel,
                   vertex_count=len(xyz), triangle_count=len(faces), seed_count=seeds,
                   measured_color_fraction=float(known.mean()), depth_consistency_by_scale=residuals,
                   elapsed_seconds=round(time.monotonic()-started, 2))
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
    print(json.dumps(metrics), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--refinement", type=Path, help="Camera corrections from refine.py")
    parser.add_argument("--limit", type=int, help="Fuse only the first N depth frames")
    parser.add_argument("--voxel", type=float, default=.015, help="TSDF voxel side in meters")
    parser.add_argument("--far", type=float, default=5., help="Maximum depth in meters")
    parser.add_argument("--spacing", type=float, default=.025, help="Seed grid spacing in meters")
    parser.add_argument("--min-weight", type=float, default=.15, help="Minimum accumulated depth weight")
    options = parser.parse_args()
    if options.limit is not None and options.limit < 1:
        parser.error("--limit must be positive")
    if any(not 0 < v < math.inf for v in (options.voxel, options.far, options.spacing, options.min_weight)):
        parser.error("Depth and grid parameters must be positive and finite")
    prepare(options)
