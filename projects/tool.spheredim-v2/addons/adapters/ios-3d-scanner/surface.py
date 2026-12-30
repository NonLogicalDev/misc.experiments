# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy>=2.2,<3", "numba>=0.61,<1", "opencv-python-headless>=4.10,<6"]
# ///
"""Project original photographs onto measured triangles and sample surface Gaussians."""
from concurrent.futures import ThreadPoolExecutor
import json
import shutil
from pathlib import Path
import zipfile

import cv2
from numba import njit, prange
import numpy as np


def mesh(file):
    # The depth adapter writes this fixed little-endian schema.
    with file.open("rb") as stream:
        header = []
        while len(header) < 32:
            line = stream.readline().strip()
            if line == b"end_header":
                break
            header.append(line)
        if len(header) != 11 or header[1] != b"format binary_little_endian 1.0":
            raise ValueError("Expected the output of the depth adapter")
        vertices = np.fromfile(stream, [("xyz", "<f4", 3), ("rgb", "u1", 3)],
                               count=int(header[2].split()[-1]))
        triangles = np.fromfile(stream, [("count", "u1"), ("ids", "<i4", 3)])
        if len(triangles) != int(header[9].split()[-1]) or (triangles["count"] != 3).any():
            raise ValueError("Invalid triangle data")
    return vertices, triangles, b"\n".join(header) + b"\nend_header\n"


def observations(archive, poses):
    with zipfile.ZipFile(archive) as scan:
        names = {Path(n).name: n for n in scan.namelist()}

        def decode(name, flags=-1):
            return cv2.imdecode(np.frombuffer(scan.read(names[name]), np.uint8), flags)

        def read(pose):
            frame = pose["sourceFrame"]
            depth = decode(f"depth_{frame:05d}.png")
            conf = decode(f"conf_{frame:05d}.png")
            depth[conf == 0] = 0
            color = decode(pose["name"], cv2.IMREAD_REDUCED_COLOR_2 | cv2.IMREAD_IGNORE_ORIENTATION)
            gray = cv2.cvtColor(color, cv2.COLOR_BGR2GRAY)
            sharpness = cv2.Laplacian(gray, cv2.CV_32F).std()
            return depth, color, sharpness

        with ThreadPoolExecutor(10) as pool:
            depths, photos, sharpness = zip(*pool.map(read, poses))
    quality = np.clip(np.array(sharpness)/np.maximum(np.median(sharpness), 1), .25, 2.)
    return np.stack(depths), np.stack(photos), quality


@njit(parallel=True)
def choose_views(points, normals, cameras, depth, quality):
    result = np.full(len(points), -1, np.int32)
    height, width = depth.shape[1:]
    for i in prange(len(points)):
        x, y, z = points[i]
        nx, ny, nz = normals[i]
        best = 0.
        for j in range(len(cameras)):
            m = cameras[j]
            a, b, c = m[0, 3]-x, m[1, 3]-y, m[2, 3]-z
            facing = nx*a + ny*b + nz*c
            if facing <= 0:
                continue
            d = -(a*m[0, 2] + b*m[1, 2] + c*m[2, 2])
            if d < .25 or d > 5:
                continue
            u = m[3, 2] - (a*m[0, 0]+b*m[1, 0]+c*m[2, 0])*m[3, 0]/d
            v = m[3, 3] - (a*m[0, 1]+b*m[1, 1]+c*m[2, 1])*m[3, 1]/d
            if min(u, v, 1-u, 1-v) < .025:
                continue
            delta = abs(depth[j, int(v*height), int(u*width)] * .001-d)
            if delta > .065+.025*d:
                continue
            # Prefer one sharp, frontal photograph across a patch. Averaging
            # independently projected colors would blur edges at pose seams.
            score = quality[j]*facing/(a*a+b*b+c*c)
            score *= (1-.85*((u-.5)**2+(v-.5)**2))/(1+8*delta)
            if score > best:
                best, result[i] = score, j
    return result


@njit(parallel=True)
def paint(points, labels, cameras, photos, rgb):
    height, width = photos.shape[1:3]
    for i in prange(len(points)):
        j = labels[i]
        if j < 0:
            continue
        m = cameras[j]
        a, b, c = points[i, 0]-m[0, 3], points[i, 1]-m[1, 3], points[i, 2]-m[2, 3]
        d = a*m[0, 2] + b*m[1, 2] + c*m[2, 2]
        if d <= 0:
            continue
        u = int(width*(m[3, 2] + (a*m[0, 0]+b*m[1, 0]+c*m[2, 0])*m[3, 0]/d))
        v = int(height*(m[3, 3] + (a*m[0, 1]+b*m[1, 1]+c*m[2, 1])*m[3, 1]/d))
        if 0 <= u < width and 0 <= v < height:
            for channel in range(3):
                rgb[i, channel] = photos[j, v, u, 2-channel]


def normals_at_vertices(points, faces):
    normals = np.zeros_like(points)
    for chunk in np.array_split(faces, 16):
        a, b, c = points[chunk].transpose(1, 0, 2)
        normal = np.cross(b-a, c-a)
        for idx in chunk.T:
            np.add.at(normals, idx, normal)
    return normals / np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)


def balance_exposure(labels, measured, projected, photos):
    """Match each photo to fused RGB at the same surface points. Leave edges sharp."""
    usable = ((labels >= 0) & (measured != 154).any(axis=1)
              & (measured.min(axis=1) > 12) & (measured.max(axis=1) < 245)
              & (projected.min(axis=1) > 12) & (projected.max(axis=1) < 245))
    rows = np.flatnonzero(usable)
    rows = rows[np.argsort(labels[rows])]
    offsets = np.bincount(labels[rows], minlength=len(photos)).cumsum()
    corrected = 0
    values = np.arange(256, dtype=float)[:, None, None]
    for j, ids in enumerate(np.split(rows, offsets[:-1])):
        if len(ids) < 64:
            continue
        # The small pedestal limits the influence of near-black samples.
        ratios = (measured[ids]+20.) / (projected[ids]+20.)
        gain = np.clip(np.median(ratios, axis=0), .65, 1.5)
        lut = np.rint((values+20)*gain[::-1]-20).clip(0, 255).astype(np.uint8)
        photos[j] = cv2.LUT(photos[j], lut)
        corrected += 1
    print(f"Balanced {corrected} photos against {len(rows):,} measured colors", flush=True)


def seam_error(faces, labels, colors):
    edges = faces[:, :2]
    a, b = edges.T
    valid = (labels[a] != labels[b]) & (labels[a] >= 0) & (labels[b] >= 0)
    if not valid.any():
        return 0.
    return np.abs(colors[a[valid]].astype(float) - colors[b[valid]]).mean()


def project(path, points, rgb, normals, poses, faces):
    cameras = []
    for pose in poses:
        k = np.asarray(pose["intrinsics"])
        intrinsics = np.array([k[0,0], k[1,1], k[0,2], k[1,2]])
        intrinsics /= [pose["width"], pose["height"]]*2
        cameras.append(np.vstack([pose["cameraToWorld"], intrinsics]))
    cameras = np.stack(cameras)
    depth, photos, quality = observations(path, poses)
    print("--- Find source views", flush=True)
    labels = choose_views(points, normals, cameras, depth, quality)
    raw = rgb.copy()
    paint(points, labels, cameras, photos, raw)
    balance_exposure(labels, rgb, raw, photos)
    paint(points, labels, cameras, photos, rgb)
    print(f"Mean RGB step across photo boundaries: {seam_error(faces, labels, raw):.2f}"
          f" -> {seam_error(faces, labels, rgb):.2f}", flush=True)
    print(f"Projected {np.sum(labels >= 0):,} of {len(points):,} vertices", flush=True)
    return labels, cameras, photos


def sample(output, vertices, triangles, normals, labels, cameras, photos):
    xyz, colors = vertices["xyz"], vertices["rgb"]
    faces = triangles["ids"]
    # One Gaussian per triangle, subdividing high-contrast regions.
    extra = np.zeros(len(faces), bool)
    for chunk in np.array_split(np.arange(len(faces)), 16):
        tri = faces[chunk]
        a, b, c = xyz[tri].transpose(1, 0, 2)
        area = np.linalg.norm(np.cross(b-a, c-a), axis=1)
        contrast = np.ptp(colors[tri], axis=1).max(axis=1)
        extra[chunk] = (area > .0001) & (contrast > 40)
    fields = "x y z nx ny nz f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3"
    count = len(faces)+3*int(extra.sum())
    with output.open("wb") as stream:
        stream.write(f"ply\nformat binary_little_endian 1.0\nelement vertex {count}\n".encode())
        for name in fields.split():
            stream.write(f"property float {name}\n".encode())
        stream.write(b"end_header\n")
        for chunk in np.array_split(np.arange(len(faces)), 40):
            ids = faces[chunk]
            a, b, c = xyz[ids].transpose(1, 0, 2)
            area = np.linalg.norm(np.cross(b-a, c-a), axis=1)*.5
            center = (a+b+c)/3
            size = np.clip(np.sqrt(area)*.93, .0035, .013)
            size[extra[chunk]] *= .53
            for corner in [None, a, b, c]:
                keep = slice(None) if corner is None else extra[chunk]
                tri = ids[keep]
                pts = center if corner is None else (center[keep]+corner[keep])*.5
                first, second, third = labels[tri].T
                local = np.where((second == third) & (second >= 0), second, first)
                local = np.where(local >= 0, local, np.maximum(second, third))
                rgb = colors[tri[:, 0]].copy()
                paint(pts, local, cameras, photos, rgb)
                data = np.zeros((len(tri), 17), dtype="<f4")
                data[:, :3] = pts
                data[:, 6:9] = (rgb/255-.5)/.28209479177
                data[:, 9] = 3
                data[:, 10:12] = np.log(size[keep, None])
                data[:, 12] = np.log(size[keep]*.22)
                n = normals[tri].mean(axis=1)
                n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
                n[n[:, 2] < 0] *= -1
                data[:, 13] = 1+n[:, 2]
                data[:, 14] = -n[:, 1]
                data[:, 15] = n[:, 0]
                data[:, 13:] /= np.linalg.norm(data[:, 13:], axis=1, keepdims=True)
                data.tofile(stream)
    return count


def main():
    cv2.setNumThreads(1)
    inputs, outputs = Path("inputs"), Path("outputs")
    poses = json.loads((inputs/"poses.json").read_text())["cameraPoses"]
    vertices, triangles, header = mesh(inputs/"mesh.ply")
    print("--- Measure surface normals", flush=True)
    points = vertices["xyz"].copy()
    normals = normals_at_vertices(points, triangles["ids"])
    labels, cameras, photos = project(inputs/"scan.zip", points, vertices["rgb"], normals, poses, triangles["ids"])
    with (outputs/"mesh.ply").open("wb") as stream:
        stream.write(header)
        vertices.tofile(stream)
        triangles.tofile(stream)
    print("--- Sample surface Gaussians", flush=True)
    count = sample(outputs/"splat.ply", vertices, triangles, normals, labels, cameras, photos)
    # This node joins capture and fusion, so its checkpoint cannot inherit
    # the camera port. Keep the same calibrated track for page-surface.
    shutil.copyfile(inputs/"poses.json", outputs/"poses.json")
    print(f"Published {count:,} surface Gaussians", flush=True)


if __name__ == "__main__":
    main()
