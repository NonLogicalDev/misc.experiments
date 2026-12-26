"""Serve one level JPEG per requested source frame. No disk frame cache."""

import base64
from fractions import Fraction
from functools import lru_cache
import json
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from compare_insv_projection import project_local


def lens_pairs(dataset):
    pairs = {}
    for line in (dataset / "sparse/0/images.txt").read_text().splitlines():
        fields = line.split()
        if len(fields) != 10 or fields[0].startswith("#"):
            continue
        name = Path(fields[-1])
        # Native training names use <split>_<source_frame>_cam<index>.
        _, frame, camera = name.stem.rsplit("_", 2)
        orientation = Rotation.from_quat(np.roll(np.array(fields[1:5], float), -1))
        pairs.setdefault(int(frame), {})[camera] = (name, orientation.as_matrix())
    return pairs


def sphere(width):
    step = 2 * np.pi / width
    lon = (np.arange(width, dtype=np.float32) + 0.5) * step - np.pi
    lat = (np.arange(width // 2, dtype=np.float32)[:, None] + 0.5) * step - np.pi / 2
    return np.stack(np.broadcast_arrays(np.cos(lat) * np.sin(lon), np.sin(lat),
                                        np.cos(lat) * np.cos(lon)), axis=-1).astype(np.float32)


def level_basis(pose):
    # The solved world is Z-up. Preserve the camera's horizontal right axis.
    right = np.array(pose, dtype=float)[:, 0].copy()
    right[2] = 0
    if np.linalg.norm(right) < 1e-6:
        raise ValueError("Horizontal camera axis is undefined")
    right /= np.linalg.norm(right)
    down = np.array([0., 0., -1.])
    return np.column_stack((right, down, np.cross(right, down)))


def command(args):
    return subprocess.run(args, check=True, capture_output=True, timeout=15).stdout


@lru_cache(1)
def timing(source):
    streams = json.loads(command([
        "ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
        "stream=avg_frame_rate,time_base,start_pts,width,height", "-of", "json", source
    ]))["streams"]
    if len(streams) < 2 or streams[0] != streams[1] or streams[0]["width"] != streams[0]["height"]:
        raise ValueError("Expected synchronized square lens streams")
    stream = streams[0]
    return (Fraction(stream["avg_frame_rate"]), Fraction(stream["time_base"]),
            stream.get("start_pts", 0))


def decode(source, n, fps):
    rate, tick, first = timing(source)
    if abs(float(rate) - fps) > 1e-5:
        raise ValueError("Pose and recording rates differ")
    # Seek slightly early. Require the exact original PTS from both lenses.
    pts = first + round(n / rate / tick)
    seek = max(0, float((n - .5) / rate))
    select = f"trim=start_pts={pts}:end_pts={pts + 1},scale=1440:1440"
    graph = (f"[0:v:0]{select}[a];[0:v:1]{select}[b];"
             "[a][b]hstack,scale=in_color_matrix=bt709:out_range=full")
    accel = ["-hwaccel", "videotoolbox"] if sys.platform == "darwin" else []
    raw = command(["ffmpeg", "-v", "error", "-nostdin", *accel, "-ss", str(seek),
                   "-copyts", "-i", source, "-filter_complex", graph, "-frames:v", "1",
                   "-fps_mode", "passthrough", "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1"])
    return np.frombuffer(raw, np.uint8).reshape(1440, 2880, 3)


@lru_cache(1)
def load(dataset, poses, calibration):
    track = json.loads(Path(poses).read_text())
    body = {row["source_frame"]: row["world_from_camera"] for row in track["frames"]}
    lenses = json.loads(Path(calibration).read_text())["lenses"]
    return lens_pairs(Path(dataset)), body, track["fps"], lenses, sphere(2048)


def render(source, dataset, poses, calibration, n):
    pairs, body, fps, lenses, rays = load(dataset, poses, calibration)
    basis = level_basis(body[n])
    pair = pairs[n]
    video = decode(source, n, fps) if Path(source).is_file() else None
    result = np.zeros(rays.shape, np.uint8)
    best = np.full(rays.shape[:2], -np.inf, np.float32)
    for i, lens in enumerate(lenses):
        name, rotation = pair[f"cam{i}"]
        mask = cv2.imread(str(Path(dataset) / "masks" / name.with_suffix(".png")), 0)
        h, w = mask.shape
        local = cv2.transform(rays, (rotation @ basis).astype(np.float32))
        x, y, z = cv2.split(local)
        u = (np.arctan2(x, z) / (2 * np.pi) + .5) * w - .5
        v = (np.arcsin(np.clip(y, -1, 1)) / np.pi + .5) * h - .5
        valid = cv2.remap(mask, u, v, cv2.INTER_LINEAR) == 255
        # One observed lens per ray. Never blend overlap or fill holes.
        use = valid & (z > best)
        if video is None:
            rgb = cv2.imread(str(Path(dataset) / "images" / name))
            result[use] = cv2.remap(rgb, u, v, cv2.INTER_LINEAR)[use]
        else:
            uv = project_local(local[use], lens, "upstream")
            uv *= (video.shape[1] / lens["canvas_width"], video.shape[0] / lens["canvas_height"])
            # OpenCV limits remap dimensions to 32767 pixels per axis.
            grid = np.full((*use.shape, 2), -1, np.float32)
            grid[use] = uv - .5
            result[use] = cv2.remap(video, grid, None, cv2.INTER_LINEAR)[use]
        best[use] = z[use]
    ok, image = cv2.imencode(".jpg", result, [cv2.IMWRITE_JPEG_QUALITY, 90])
    if not ok:
        raise ValueError("Could not encode reference")
    return {"jpeg": base64.b64encode(image).decode(), "video": video is not None,
            "basis": basis.ravel().tolist()}


if __name__ == "__main__":
    cv2.setNumThreads(3)
    for line in sys.stdin:
        try:
            reply = render(**json.loads(line))
        except Exception as error:
            print(error, file=sys.stderr)
            reply = {"error": "Reference frame unavailable"}
        print(json.dumps(reply), flush=True)
