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
import shutil
import time
import zipfile
from pathlib import Path

import cv2
import numpy as np
from numba import njit, typed, types
from scipy.spatial.transform import Rotation, Slerp
from skimage.measure import marching_cubes

B = 8  # One sparse block holds B³ voxels.
MAX_BLOCKS = (6 << 30) // (B**3 * 6 * 4)  # 6 GiB of float32 voxel data.
TILE_BLOCKS = 16
MAX_VERTICES = 24_000_000
Z_UP = np.array([[1., 0., 0.], [0., 0., -1.], [0., 1., 0.]])
CV_TO_AR = np.diag([1., -1., -1.])


def intrinsics(meta):
    k = np.asarray(meta["intrinsics"], dtype=float).reshape(3, 3)
    if not np.isfinite(k).all() or min(k[0, 0], k[1, 1]) <= 0:
        raise ValueError(f"Invalid intrinsics at frame {meta['frame_index']}")
    return k


def valid_rotation(rot):
    return np.linalg.det(rot) > 0 and np.allclose(rot.T @ rot, np.eye(3), atol=1e-4)


def calibration(meta):
    pose = np.asarray(meta["cameraPoseARFrame"]).reshape(4, 4)
    rot = Z_UP @ pose[:3, :3] @ CV_TO_AR
    if not np.isfinite(pose).all() or not valid_rotation(rot):
        raise ValueError(f"Invalid camera calibration at frame {meta['frame_index']}")
    return Rotation.from_matrix(rot).as_matrix(), Z_UP @ pose[:3, 3], intrinsics(meta)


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
def integrate(blocks, depth, conf, color, rot, pos, k, voxel, max_blocks=MAX_BLOCKS):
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
            if len(blocks) >= max_blocks:
                raise ValueError("Voxel block limit reached. Increase --voxel or reduce --far.")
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
    # Look up only blocks intersecting this tile, including its upper halo.
    for x in range(0, shape[0], B):
        for y in range(0, shape[1], B):
            for z in range(0, shape[2], B):
                key = (low[0]+x//B, low[1]+y//B, low[2]+z//B)
                if key not in blocks:
                    continue
                block = blocks[key]
                for i in range(min(B, shape[0]-x)):
                    for j in range(min(B, shape[1]-y)):
                        for k in range(min(B, shape[2]-z)):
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


def mesh_tile(blocks, low, shape, min_weight):
    field, valid = volume(blocks, low, shape, min_weight)
    # The marching-cubes mask indexes a cell by its upper corner. Require
    # all eight corners to have depth support to avoid sealing unknown space.
    for axis in range(3):
        plane = np.moveaxis(valid, axis, 0)
        plane[1:] &= plane[:-1]
        plane[0] = False
    # For our right-handed XYZ grid, positive TSDF lies on the camera side.
    # Order the triangles so the right-hand cross product faces free space.
    if not valid.any() or field.min() > 0 or field.max() < 0:
        return None
    try:
        xyz, faces, _, _ = marching_cubes(field, 0., mask=valid,
                                         gradient_direction="descent", allow_degenerate=False)
    except RuntimeError as exc:
        # A valid tile may have no supported zero crossing.
        if "No surface found" in str(exc):
            return None
        raise
    return xyz, faces


def triangulate(blocks, min_weight, tile_blocks=TILE_BLOCKS):
    keys = np.asarray(list(blocks.keys()))
    if not len(keys):
        raise ValueError("No usable depth observations")
    low = keys.min(axis=0)
    shape = tuple((keys.max(axis=0) - low + 1) * B)
    if math.prod(shape) <= 192**3 and tile_blocks == TILE_BLOCKS:
        mesh = mesh_tile(blocks, low, shape, min_weight)
        if mesh is None:
            raise ValueError("No supported surface")
        xyz, faces = mesh
        xyz += (low * B).astype(np.float32)
        return xyz, faces

    # A tile owns cells by lower corner. One extra sample on each positive
    # face lets adjacent tiles meet exactly, without duplicating triangles.
    side = tile_blocks * B
    tiles = np.unique(keys // tile_blocks, axis=0)
    vertices, triangles, seam = [], [], {}
    count = 0
    for tile in tiles:
        low = tile * tile_blocks
        mesh = mesh_tile(blocks, low, (side+1,)*3, min_weight)
        if mesh is None:
            continue
        xyz, faces = mesh
        border = np.flatnonzero(np.any((xyz == 0) | (xyz == side), axis=1))
        xyz += (low * B).astype(np.float32)
        # Reuse only boundary vertices, so normals span tiles while memory
        # for the lookup scales with the seams instead of the whole mesh.
        keep = np.ones(len(xyz), dtype=bool)
        for i in border:
            keep[i] = tuple(xyz[i]) not in seam
        indices = count + np.cumsum(keep, dtype=np.int32) - 1
        for i in border:
            indices[i] = seam.setdefault(tuple(xyz[i]), indices[i])
        count += int(keep.sum())
        if count > MAX_VERTICES:
            raise ValueError("Mesh vertex limit reached. Increase --voxel or reduce --far.")
        vertices.append(xyz[keep])
        triangles.append(indices[faces])
    if not vertices:
        raise ValueError("No supported surface")
    return np.concatenate(vertices), np.concatenate(triangles)


def surface(blocks, voxel, min_weight):
    xyz, faces = triangulate(blocks, min_weight)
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


def solution_poses(path, archive, photos, indices):
    """Use absolute metric CV poses. Only interpolate short gaps for depth-only frames."""
    solution = json.loads(path.read_text())
    with archive.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != solution.get("digest"):
            raise ValueError("Pose solution belongs to a different capture")
    solved = {}
    components = {}
    for frame in solution["frames"]:
        index = frame["index"]
        if type(index) is not int or index not in photos or index in solved:
            raise ValueError(f"Expected a unique photo index, got {index!r}")
        matrix = np.asarray(frame["cameraToWorld"], dtype=float)
        if (matrix.shape != (3, 4) or not np.isfinite(matrix).all()
                or not valid_rotation(matrix[:, :3])):
            raise ValueError(f"Invalid camera-to-world matrix at frame {index}")
        solved[index] = matrix
        components[index] = frame.get("component")
    keys = sorted(solved.keys() & set(indices))
    if not keys:
        raise ValueError("No solved photographs in selected frame range")
    poses = {i: solved[i] for i in keys}
    for first, last in zip(keys, keys[1:]):
        if last-first > 6 or components[first] != components[last]:
            continue
        left, right = solved[first], solved[last]
        between = [i for i in range(first+1, last) if i not in photos]
        if between:
            rotations = Rotation.from_matrix([left[:, :3], right[:, :3]])
            interpolated = Slerp([first, last], rotations)(between).as_matrix()
            for i, rot in zip(between, interpolated):
                t = (i-first)/(last-first)
                pos = (1-t) * left[:, 3] + t * right[:, 3]
                poses[i] = np.column_stack((rot, pos))
    return {i: poses[i] for i in indices if i in poses}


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
        all_indices = sorted(int(m[1]) for n in names if (m := re.fullmatch(re.escape(root) + r"frame_(\d+)\.json", n)))
        indices = all_indices[:args.limit]
        corrections = solution = None
        if getattr(args, "solution", None):
            photos = {i for i in all_indices if root + f"frame_{i:05d}.jpg" in names}
            solution = solution_poses(args.solution, args.archive, photos, indices)
            indices = list(solution)
        elif getattr(args, "refinement", None):
            corrections = pose_corrections(args.refinement, args.archive, indices)
        print("--- Fuse depth frames", flush=True)
        for i, index in enumerate(indices):
            frame = f"frame_{index:05d}"
            meta = json.loads(scan.read(root + frame + ".json"))
            if solution is not None:
                # The solution already uses right/down/forward axes in a Z-up world.
                matrix = solution[index]
                rot, pos, k = matrix[:, :3], matrix[:, 3], intrinsics(meta)
                if i and index - indices[i-1] > 6:
                    previous = None
            else:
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
        del blocks
        write_ply(out / "mesh.ply", xyz, faces, rgb)
        print("--- Package photographs and seeds", flush=True)
        seeds, text = seed_points(out / "points.ply", xyz, rgb, known, args.spacing)
        for filename, body in [("images", "".join(images)), ("cameras", "".join(cameras)), ("points3D", text)]:
            dataset.writestr(f"sparse/0/{filename}.txt", body, compress_type=zipfile.ZIP_DEFLATED)
    pose_json = dict(positions=[np.asarray(p["cameraToWorld"])[:, 3].tolist() for p in poses],
                     cameraPoses=poses, up=[0, 0, 1], units="meters",
                     coordinates="Z-up, camera-to-world 3x4 rows, x right y down z forward")
    (out / "poses.json").write_text(json.dumps(pose_json))
    if getattr(args, "layout", None):
        shutil.copyfile(args.layout, out / "scene.usda")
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
    if solution is not None:
        metrics.update(pose_source="solution", interpolated_depth_frames=len(indices)-len(poses),
                       skipped_photos=len(photos.intersection(all_indices[:args.limit]))-len(poses))
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
    print(json.dumps(metrics), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--layout", type=Path, help="USDA layout for the fused scene")
    sources = parser.add_mutually_exclusive_group()
    sources.add_argument("--solution", type=Path, help="Absolute metric photo poses from SfM")
    sources.add_argument("--refinement", type=Path, help="Camera corrections from refine.py")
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
