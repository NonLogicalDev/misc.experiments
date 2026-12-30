# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy==2.5.4", "opencv-python-headless==5.0.0.93"]
# ///
"""Rebuild the calibrated X5 walk from both physical streams and a saved rig solve."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import zipfile
from concurrent.futures import ThreadPoolExecutor
from collections import deque

import cv2
import numpy as np

WIDTH, HEIGHT = 4096, 2048
SENSOR = 2880
# The spherical raster for each lens contains just its own observed hemisphere.
LEFT, RIGHT = WIDTH // 4 - 16, 3 * WIDTH // 4 + 16


def sha256(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def project(rays, lens):
    """OmniRadtanPro V6, matching V1's project_local upstream convention."""
    rays = rays.astype(float)
    divisor = rays[:, 2] + lens["xi"] * np.linalg.norm(rays, axis=1)
    x, y = rays[:, 0] / divisor, rays[:, 1] / divisor
    xx, yy, xy = x * x, y * y, x * y
    r2 = xx + yy
    r4 = r2 * r2
    k = lens["distortion_coefficients"]
    scale = 1 + k[0]*r2 + k[1]*r4 + k[2]*r4*r2 + k[3]*r4*r4 + k[4]*r4*r4*r2
    p, q = k[5] + r2*k[7], k[6] + r2*k[8]
    u = x*scale + p*(r2+2*xx) + 2*q*xy + k[9]*r2 + k[11]*r4
    v = y*scale + q*(r2+2*yy) + 2*p*xy + k[10]*r2 + k[12]*r4
    return np.column_stack((lens["cx"] + lens["fx"]*u, lens["cy"] + lens["fy"]*v))


def projection_map(index, lens):
    if lens["model"] != "OmniRadtanPro" or lens["canvas_width"] != 2 * lens["canvas_height"]:
        raise ValueError("expected two calibrated OmniRadtanPro sensors")
    size = lens["canvas_height"]
    pixels = np.full((HEIGHT * 2, (RIGHT - LEFT) * 2, 2), -10, np.float32)
    # Supersample each lens independently. Blocks keep peak memory bounded.
    for start in range(0, HEIGHT * 2, 128):
        tile = pixels[start:start + 128]
        y, x = np.indices(tile.shape[:2], dtype=np.float32)
        lon = (x + .5 + LEFT*2 - WIDTH) * np.pi / WIDTH
        lat = (y + start + .5 - HEIGHT) * np.pi / WIDTH
        rays = np.stack([np.sin(lon)*np.cos(lat), np.sin(lat), np.cos(lon)*np.cos(lat)], -1)
        valid = rays[:, :, 2] > np.cos(np.deg2rad(91))
        tile[valid] = (project(rays[valid], lens) - [size * index, 0]) * SENSOR / size - .5
    return cv2.convertMaps(pixels, None, cv2.CV_16SC2)


def selection(frames):
    # Balanced expression to stay within FFmpeg's expression nesting limit.
    if len(frames) == 1:
        return f"eq(n\\,{frames[0]})"
    middle = len(frames) // 2
    return "(" + selection(frames[:middle]) + "+" + selection(frames[middle:]) + ")"


def decode(video, frames):
    selected = selection(frames)
    graph = (f"[0:v:0]select={selected}[a];[0:v:1]select={selected}[b];"
             "[a][b]hstack,scale=in_color_matrix=bt709:out_range=full")
    cmd = ["ffmpeg", "-v", "error", "-nostdin", "-threads", "7", "-i", str(video),
           "-filter_complex", graph, "-frames:v", str(len(frames)), "-fps_mode", "passthrough",
           "-pix_fmt", "bgr24", "-f", "rawvideo", "pipe:1"]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        try:
            for frame in frames:
                data = proc.stdout.read(2 * SENSOR * SENSOR * 3)
                if len(data) != 2 * SENSOR * SENSOR * 3:
                    raise ValueError(f"short lens pair at frame {frame}")
                yield frame, np.frombuffer(data, np.uint8).reshape(SENSOR, SENSOR*2, 3)
            if proc.wait():
                raise RuntimeError("FFmpeg decode failed")
        finally:
            if proc.poll() is None:
                proc.terminate()


def extract(pair, maps, rows, dataset):
    for i, transform in enumerate(maps):
        row = rows[i]
        name = row["name"]
        mask_path = dataset / "masks" / name
        if sha256(mask_path) != row["mask_sha256"]:
            raise ValueError(f"changed operator mask: {name}")
        mask = cv2.imread(str(mask_path), cv2.IMREAD_GRAYSCALE)
        image = np.zeros((HEIGHT, WIDTH, 3), np.uint8)
        sensor = pair[:, i*SENSOR:(i+1)*SENSOR]
        patch = cv2.remap(sensor, *transform, cv2.INTER_LINEAR)
        image[:, LEFT:RIGHT] = cv2.resize(patch, (RIGHT-LEFT, HEIGHT), interpolation=cv2.INTER_AREA)
        image[mask == 0] = 0
        dest = dataset / "images" / name
        if not cv2.imwrite(str(dest), image, [cv2.IMWRITE_PNG_COMPRESSION, 1]):
            raise OSError(dest)
        if sha256(dest) != row["sha256"]:
            raise ValueError(f"unexpected decoded pixels or PNG encoder version: {name}")


def prepare(args):
    print("--- Project lens pairs", flush=True)
    print("Preparing calibrated observations from the two original video streams", flush=True)
    metadata = args.reference / "walk4k"
    manifest = metadata / "manifest.json"
    evidence = json.loads(manifest.read_text())
    pairs = {}
    for row in evidence["frames"]:
        frame, lens, name = row["source_frame"], row["lens"], row["name"]
        if name not in (f"train_{frame:06d}_cam{lens}.png", f"eval_{frame:06d}_cam{lens}.png"):
            raise ValueError(name)
        pairs.setdefault(frame, {})[lens] = row
    frames = sorted(pairs)
    if len(pairs) != 516 or any(set(pair) != {0, 1} for pair in pairs.values()):
        raise ValueError("expected 516 synchronized pairs")
    dataset = args.work / "data"
    (dataset / "images").mkdir(parents=True)
    (dataset / "masks").symlink_to((args.rig / "masks").resolve(strict=True), target_is_directory=True)
    sparse = args.rig / "sparse/0"
    for name in ("images.txt", "cameras.txt", "points3D.txt"):
        if (sparse / name).read_bytes() != (metadata / "sparse/0" / name).read_bytes():
            raise ValueError(f"rig metadata mismatch: {name}")
    names = {line.split()[-1] for line in (sparse / "images.txt").read_text().splitlines() if line}
    if names != {row["name"] for row in evidence["frames"]} or sum(n.startswith("eval_") for n in names) != 20:
        raise ValueError("poses and observation names disagree")
    shutil.copytree(sparse, dataset / "sparse/0")
    calibration = args.reference / "calibration.json"
    lenses = json.loads(calibration.read_text())["lenses"]
    print(f"Rig {args.rig.resolve()} · {evidence['segmenter']} operator masks · 516 poses", flush=True)
    if args.poses:
        # Pose-only experiments must keep the image IDs, lens assignments and split.
        def assignments(file):
            return [line.split()[8:] for line in file.read_text().splitlines() if line]
        if assignments(args.poses) != assignments(sparse / "images.txt"):
            raise ValueError("replacement poses changed the camera or observation order")
        shutil.copyfile(args.poses, dataset / "sparse/0/images.txt")
    if args.reuse_images:
        # The cache may have been populated by a different experiment.
        for row in evidence["frames"]:
            for folder, key in (("images", "sha256"), ("masks", "mask_sha256")):
                path = args.rig / folder / row["name"]
                if sha256(path) != row[key]:
                    raise ValueError(f"cached observation differs from manifest: {path}")
            (dataset / "images" / row["name"]).symlink_to(
                (args.rig / "images" / row["name"]).resolve(strict=True))
    else:
        cv2.setNumThreads(1)
        maps = [projection_map(i, lens) for i, lens in enumerate(lenses)]
        if args.stage == "probe":
            frames = frames[:1]
        pending = deque()
        with ThreadPoolExecutor(max_workers=8) as workers:
            for index, (frame, pair) in enumerate(decode(args.video, frames), 1):
                pending.append(workers.submit(extract, pair, maps, pairs[frame], dataset))
                if len(pending) >= 10:
                    pending.popleft().result()
                    done = index - len(pending)
                    if done % 20 == 0:
                        print(f"Projected {done}/{len(frames)} lens pairs", flush=True)
            for task in pending:
                task.result()
    print(f"Verified {len(frames)*2} decoded images and masks against the rig manifest", flush=True)
    if args.stage == "probe":
        return
    provenance = {
        "video_sha256": sha256(args.video),
        "calibration_sha256": sha256(calibration),
        "rig": str(args.rig.resolve()),
        "rig_poses_sha256": sha256(dataset / "sparse/0/images.txt"),
        "reused_images": args.reuse_images,
        "manifest_sha256": sha256(manifest),
        "operator_segmenter": evidence["segmenter"],
        "verified_mask_count": len(names),
        "fallback_masks": sum(bool(row["fallback"]) for row in evidence["frames"]),
        "source_pairs": len(frames),
        "training_images": len(names) - 20,
        "evaluation_images": 20,
    }
    (args.work / "source.json").write_text(json.dumps(provenance, indent=2))


def trainer_command(args):
    """Reproduce the eight-pass sparse landmark schedule. Never import an old model."""
    options = {
        "data": (args.work / "data").resolve(),
        "output-dir-prefix": args.work.resolve(),
        "output-dir-name": "fit",
        "seed-pointcloud": (args.reference / "full/sparse.ply").resolve(),
        "num-iterations": 8096,
        "steps-per-save": 2024,
        "save-full-checkpoint": 0,
        "disable-viewer": 1,
        "cap-max": 11_000_000,
        "min-init-fraction": 0,
        "sampling-seed": 42,
        "load-masks": 1,
        "apply-loss-for-mask": 0,
        "flip-mask": 0,
        "mask-boundary-offset": 0,
        "warp-spherical-to-pinhole": 0,
        "warp-to-pinhole": 0,
        "eval-mode": "filename",
        "eval-lpips": 0,
        "save-eval-images": 1,
        "auto-scale-poses": 0,
        "orientation-method": "none",
        "center-method": "none",
        "scene-center": "none",
        "calib-correction": "off",
        "use-calib-warp": 0,
        "perceptual-loss": "ssim",
        "eval-align": 0,
        "sh-degree": 2,
        "growth-factor": 1.052,
        "refine-start-iter": 250,
        "refine-every": 65,
        "refine-stop-iter": 6140,
        "refine-stop-num-iter": 1956,
        "densify-loss-map-mode": "edge_aware",
        "cache-images": "cpu",
        "train-resolution-divisor": 1,
        "save-only-latest-checkpoint": 1,
        "progressive-resolution": 1,
        "progressive-resolution-full-at": 0.38,
        "ssim-lambda": 0.27,
        "densify-oversize-split-fraction": 0.25,
        "densify-oversize-score-blend": 0.5,
        "max-screen-size": 0.10,
        "depth-distortion-reg": 0.008,
        "distortion-reg-warmup": 300,
        "use-bilateral-grid": 0,
        "device": args.device,
        "packed": 1,
        "split-batch": 1,
        "log-performance": 1,
        "means-lr": 0.00016,
        "means-lr-final": 2e-6,
        "scales-lr": 0.012,
        "scales-lr-final": 0.001,
        "densify-final-score-power": 1.3,
    }
    cmd = [str(args.trainer.resolve()), "train", "360-camera"]
    for key, value in options.items():
        cmd.extend(["--" + key, str(value)])
    return cmd


def fit(args):
    source = json.loads((args.work / "source.json").read_text())
    if source["video_sha256"] != sha256(args.video):
        raise ValueError("prepared data belongs to another recording")
    if source["rig"] != str(args.rig.resolve()) or source["training_images"] != 1012:
        raise ValueError("prepared data does not match this rig")
    seed = args.reference / "full/sparse.ply"
    if args.bundle:
        source["bundle_sha256"] = sha256(args.bundle)
    source["seed_points_sha256"] = sha256(seed)
    source["trainer_sha256"] = sha256(args.trainer)
    target = args.work / "fit"
    if target.exists():
        raise FileExistsError(target)
    args.outputs.mkdir(parents=True, exist_ok=True)
    for name in ("splat.ply", "metrics.json", "eval.png"):
        if (args.outputs / name).exists():
            raise FileExistsError(args.outputs / name)
    command = trainer_command(args)
    (args.work / "command.json").write_text(json.dumps(command, indent=2))
    print("--- Train Gaussians", flush=True)
    print(f"Training from sparse landmarks on {args.device} · 8096 steps · cap 11M", flush=True)
    print(f"Rig {source['rig']} · {source['verified_mask_count']} verified masks", flush=True)
    subprocess.run(command, check=True)
    print("--- Evaluate and publish", flush=True)
    print("Collecting final model and held-out evaluation", flush=True)
    metrics = json.loads((target / "metrics.json").read_text())
    metrics["source"] = source
    metrics["schedule"] = {"steps": 8096, "cap": 11_000_000, "device": args.device}
    shutil.move(target / "eval-render-00000.png", args.outputs / "eval.png")
    shutil.move(target / "step-000008096.ckpt/splat.ply", args.outputs / "splat.ply")
    (args.outputs / "metrics.json").write_text(json.dumps(metrics, indent=2, allow_nan=False))
    print("Published splat.ply, metrics.json and eval.png", flush=True)


def pack(reference, rig, dest):
    """Copy only the calibrated observations required to reproduce this fit."""
    metadata = reference / "walk4k"
    frames = json.loads((metadata / "manifest.json").read_text())["frames"]
    with zipfile.ZipFile(dest, "x", compression=zipfile.ZIP_DEFLATED) as bundle:
        for name in ["calibration.json", "full/sparse.ply", "walk4k/manifest.json"]:
            bundle.write(reference / name, name)
        for name in ["images.txt", "cameras.txt", "points3D.txt"]:
            path = Path("sparse/0") / name
            if (rig / path).read_bytes() != (metadata / path).read_bytes():
                raise ValueError(f"rig mismatch: {name}")
            bundle.write(rig / path, Path("walk4k") / path)
        for row in frames:
            name = row["name"]
            if Path(name).name != name or name in (".", ".."):
                raise ValueError(name)
            path = rig / "masks" / name
            if sha256(path) != row["mask_sha256"]:
                raise ValueError(f"mask mismatch: {name}")
            bundle.write(path, "walk4k/masks/" + name)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=["pack", "probe", "prepare", "fit", "rebuild"])
    parser.add_argument("--video", type=Path)
    parser.add_argument("--work", type=Path)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--rig", type=Path)
    parser.add_argument("--bundle", type=Path)
    parser.add_argument("--trainer", type=Path)
    parser.add_argument("--poses", type=Path, help="Replacement images.txt with the same observations")
    parser.add_argument("--reuse-images", action="store_true", help="Verify and reuse rig images")
    parser.add_argument("--device", default="Radeon RX 7900 XTX")
    parser.add_argument("--outputs", type=Path, default=Path("outputs"))
    args = parser.parse_args()
    if args.stage == "pack":
        if not (args.reference and args.rig and args.bundle):
            parser.error("pack requires --reference, --rig and --bundle")
        return pack(args.reference, args.rig, args.bundle)
    if not (args.work and args.video):
        parser.error("--work and --video are required")
    if args.bundle:
        if args.reference or args.rig:
            parser.error("choose a bundle or reference directories")
        args.reference = args.work / "reference"
        args.rig = args.reference / "walk4k"
        if args.stage != "fit":
            args.reference.mkdir(parents=True)
            with zipfile.ZipFile(args.bundle) as bundle:
                bundle.extractall(args.reference)
    if not (args.reference and args.rig):
        parser.error("supply --bundle or both --reference and --rig")
    if args.trainer:
        args.trainer = Path(shutil.which(str(args.trainer)) or args.trainer)
    if args.stage in ("fit", "rebuild") and not args.trainer:
        parser.error("--trainer is required for fitting")
    if args.stage != "fit":
        prepare(args)
    if args.stage in ("fit", "rebuild"):
        fit(args)


if __name__ == "__main__":
    main()
