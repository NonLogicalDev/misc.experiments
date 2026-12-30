# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Fit a metric Gaussian model to the photographs and depth seeds from prepare.py."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trainer", default="spirula")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--detail", action="store_true",
                        help="Spend more steps resolving fine detail and discourage floating geometry")
    args = parser.parse_args()
    trainer = shutil.which(args.trainer)
    if not trainer:
        parser.error(f"Cannot find trainer {args.trainer}")
    work = Path("scratch").resolve()
    data = work / "data"
    data.mkdir()
    with zipfile.ZipFile("inputs/colmap.zip") as archive:
        archive.extractall(data)
    steps = 12000 if args.detail else 6000
    options = {
        "data": data,
        "data-format": "colmap",
        "output-dir-prefix": work,
        "output-dir-name": "fit",
        "seed-pointcloud": Path("inputs/points.ply").resolve(),
        "num-iterations": steps,
        "steps-per-save": steps,
        "save-full-checkpoint": 0,
        "disable-viewer": 1,
        "cap-max": 2_500_000,
        "min-init-fraction": 0,
        "sampling-seed": 42,
        "load-masks": 0,
        "eval-mode": "interval",
        "eval-interval": 41,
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
        "refine-stop-iter": 4510,
        "refine-stop-num-iter": 1490,
        "densify-loss-map-mode": "edge_aware",
        "cache-images": "cpu",
        "train-resolution-divisor": 1,
        "save-only-latest-checkpoint": 1,
        "progressive-resolution": 1,
        "progressive-resolution-full-at": 0.38,
        "ssim-lambda": 0.27,
        "device": args.device,
        "packed": 1,
        "split-batch": 1,
        "log-performance": 1,
    }
    if args.detail:
        options.update({
            "cap-max": 3_500_000,
            "refine-stop-iter": 9000,
            "refine-stop-num-iter": 3000,
            "refine-every": 95,
            "growth-factor": 1.04,
            "progressive-resolution-full-at": 0.2,
            "floater-suppression": "moderate",
            "distortion-reg-warmup": 1800,
            "means-lr": .00014,
            "densify-loss-map-mode": "robust_edge_aware",
        })
    command = [trainer, "train", "3dgs"]
    for key, value in options.items():
        command.extend(["--" + key, str(value)])
    print("--- Train Gaussians", flush=True)
    print(f"Fitting {steps} steps from depth seeds on {args.device}", flush=True)
    subprocess.run(command, check=True)
    fit = work / "fit"
    metrics = json.loads((fit / "metrics.json").read_text())
    metrics["schedule"] = options
    with open(trainer, "rb") as file:
        metrics["trainer_sha256"] = hashlib.file_digest(file, "sha256").hexdigest()
    output = Path("outputs")
    shutil.move(fit / "eval-render-00000.png", output / "eval.png")
    shutil.move(fit / f"step-{steps:09d}.ckpt/splat.ply", output / "splat.ply")
    (output / "metrics.json").write_text(json.dumps(metrics, indent=2, default=str, allow_nan=False))


if __name__ == "__main__":
    main()
