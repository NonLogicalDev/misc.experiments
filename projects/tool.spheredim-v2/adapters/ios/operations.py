# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["pillow>=11,<14"]
# ///
"""Describe an existing iOS reconstruction without running or republishing it."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont


def panel(name, port, fmt=None, cameras=None):
    kind = "ModelPanel" if fmt else "ArtifactPanel"
    config = {"@type": f"/spheredim.viewer.v1.{kind}", "port": port}
    if fmt:
        config.update(format=fmt, cameraArtifactId=cameras)
    return {"name": name, "typedConfig": config}


def chart(title, subtitle):
    image = Image.new("RGB", (920, 376), "#121820")
    draw = ImageDraw.Draw(image)

    def label(x, y, text, size=17, color="#a8bacb", anchor="lm"):
        draw.text((x, y), text, font=ImageFont.load_default(size=size),
                  fill=color, anchor=anchor)

    label(34, 38, title, 25, "#eef3fa")
    label(34, 73, subtitle)
    return image, draw, label


def depth_chart(metrics):
    rows = sorted((float(k), v) for k, v in metrics["depth_consistency_by_scale"].items())
    image, draw, label = chart(
        "Depth agreement across adjacent views",
        "Absolute differences in millimeters. Lower values indicate closer agreement.")
    maximum = max(1, max(row["p90_mm"] for _, row in rows))
    for i, (scale, row) in enumerate(rows):
        y = 136 + i * 71
        color = "#73deca" if scale == 1 else "#9caec8"
        label(34, y, f"{scale:g}x scale", 19, color)
        median = 152 + 572 * row["median_mm"] / maximum
        p90 = 152 + 572 * row["p90_mm"] / maximum
        draw.line((152, y, p90, y), "#364656", width=5)
        draw.line((152, y, median, y), color, width=5)
        draw.ellipse((median-6, y-6, median+6, y+6), fill=color)
        draw.line((p90, y-7, p90, y+7), color, width=2)
        label(886, y, f"{row['median_mm']:.1f} / {row['p90_mm']:.1f} mm", 17, color, "rm")
    label(34, 341, "Dot = median      End mark = 90th percentile      1x = recorded depth")
    return image


def score_chart(metrics):
    values = metrics["psnr"]
    average = metrics["avg_psnr"]
    image, draw, label = chart(
        f"Image fidelity across {len(values)} held-out views",
        f"PSNR in decibels before color correction. Higher is better. Mean {average:.2f} dB.")
    low, high = int(min(values)) - 1, int(max(values)) + 2

    def y(db):
        return 306 - 191 * (db - low) / (high - low)

    for db in (low, high):
        label(53, y(db), str(db), anchor="rm")
        draw.line((66, y(db), 886, y(db)), "#344454", width=1)
    draw.line((66, y(average), 886, y(average)), "#af9df9", width=2)
    label(55, y(average), f"{average:.1f}", color="#c3b4ff", anchor="rm")
    for i, value in enumerate(values):
        x = 66 + 820 * (i + .5) / len(values)
        draw.line((x, y(average), x, y(value)), "#547282", width=2)
        draw.ellipse((x-5, y(value)-5, x+5, y(value)+5), fill="#73deca")
        if len(values) <= 30 or i % (len(values) // 15) == 0:
            label(x, 326, str(i+1), 14, anchor="mm")
    label(476, 354, "View in evaluation order", 16, anchor="mm")
    return image


# The same PLY encoding can hold points, triangles or trained Gaussians.
OUTPUT_TYPES = {
    "corrections": ("application/vnd.spheredim.pose-corrections+json", []),
    "recording": ("application/vnd.spheredim.depth-scan+zip", ["image/png", "image/jpeg", "application/json"]),
    "poses": ("application/vnd.spheredim.track+json", ["application/vnd.spheredim.pose+json"]),
    "points": ("model/vnd.spheredim.points+ply", []),
    "splat": ("model/vnd.spheredim.splat+ply", []),
    "mesh": ("model/vnd.spheredim.mesh+ply", []),
    "preview": ("model/vnd.spheredim.splat+rad", []),
    "colmap": ("application/vnd.spheredim.colmap+zip", ["image/jpeg", "text/plain"]),
    "metrics": ("application/vnd.spheredim.metrics+json", []),
}


def describe_outputs(nodes):
    for node in nodes:
        for port, output in node["outputs"].items():
            if port in OUTPUT_TYPES:
                kind, members = OUTPUT_TYPES[port]
                output["contentType"] = kind
                if members:
                    output["memberMediaTypes"] = members


def graph(args):
    def cli(command, *extra):
        return subprocess.check_output([args.cli, command, args.project, *extra], text=True).strip()

    project = json.loads(cli("inspect"))
    artifacts = {a["id"]: a["mediaType"] for a in project["artifacts"]}
    checkpoints = {c["id"]: c for c in project["checkpoints"]}
    runs = {r["id"]: r for r in json.loads(cli("attempts")) if r["status"] == "complete"}

    # Follow the exact parent chain. "Latest fuse" can belong to a different fit.
    def receipt(checkpoint, node):
        origins = [o for o in checkpoint.get("origins", [])
                   if o["graph"]["id"] == "pipeline" and o["nodeId"] == node]
        if len(origins) != 1:
            raise ValueError(f"Expected one pipeline/{node} origin on {checkpoint['id']}")
        run = runs[origins[0]["attemptId"]]
        if (run["checkpoint_id"] != checkpoint["id"] or run["node_id"] != node or
                any(checkpoint["outputs"].get(k) != v for k, v in run["outputs"].items())):
            raise ValueError(f"Receipt mismatch for {node}")
        return run

    def parent(run):
        (source,) = checkpoints[run["checkpoint_id"]]["parentIds"]
        return checkpoints[source]

    # The project may still prefer its input archive. Attempts are newest first.
    target = args.checkpoint or next(
        (r["checkpoint_id"] for r in runs.values()
         if r["graph_id"] == "pipeline" and r["node_id"] == "page"), None)
    if target not in checkpoints:
        raise ValueError("A completed iOS page checkpoint is required")
    page = receipt(checkpoints[target], "page")
    train = receipt(parent(page), "train")
    fuse = receipt(parent(train), "fuse")
    refinement = None
    if "corrections" in fuse["inputs"]:
        parents = checkpoints[fuse["checkpoint_id"]]["parentIds"]
        (correction,) = [checkpoints[key] for key in parents
                         if checkpoints[key]["outputs"].get("corrections") == fuse["inputs"]["corrections"]]
        refinement = receipt(correction, "sfm")
        capture = parent(refinement)
        if capture["id"] not in parents or refinement["inputs"]["source"] != fuse["inputs"]["source"]:
            raise ValueError("Pose corrections refer to a different scan")
    else:
        capture = parent(fuse)
    f, t, p = fuse["outputs"], train["outputs"], page["outputs"]
    if (page["inputs"]["splat"] != t["splat"] or train["inputs"]["data"] != f["colmap"]
            or train["inputs"]["seed"] != f["points"] or
            fuse["inputs"]["source"] != capture["outputs"]["recording"]):
        raise ValueError("The receipts do not form one iOS reconstruction")

    def path(asset):
        return Path(cli("locate", asset))

    depth = json.loads(path(f["metrics"]).read_text())
    scores = json.loads(path(t["metrics"]).read_text())
    schedule = scores["schedule"]
    with path(t["splat"]).open("rb") as file:
        splats = next(int(line.split()[2]) for line in file.read(4096).splitlines()
                      if line.startswith(b"element vertex "))
    preview_size = path(p["preview"]).stat().st_size

    def plot(image):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / "plot.png"
            image.save(file)
            asset = cli("add-asset", file, "--media-type=image/png")
            artifacts[asset] = "image/png"
            return asset

    nodes = []
    ports = set()

    def load(node_id, title, notes, inputs, outputs, viewers, checkpoint=None):
        node = dict(id=node_id, title=title, notes=notes, viewers=viewers,
                    typedConfig={"@type": "/spheredim.project.v1.LoaderNode"},
                    dependencies={}, outputs={})
        if checkpoint:
            node["checkpointId"] = checkpoint
        for label, binding in inputs.items():
            upstream, port = binding.split(".")
            if (upstream, port) not in ports:
                raise ValueError(f"Unbound input {binding}")
            node["dependencies"][label] = {"upstream": {"nodeId": upstream, "port": port}}
        for port, asset in outputs.items():
            ports.add((node_id, port))
            node["outputs"][port] = {"artifactId": asset, "mediaType": artifacts[asset]}
        nodes.append(node)

    count, views = depth["depth_frames"], depth["training_images"]
    held = scores["num_eval_images"]
    error = depth["depth_consistency_by_scale"]["1.0"]
    load("capture", "Scanner archive",
         f"{count:,} depth and confidence pairs, {views:,} photographs and ARKit camera metadata. "
         "The adapter ignores the archived models.",
         {}, {"recording": capture["outputs"]["recording"]},
         [panel("Source", "recording")], capture["id"])
    camera_inputs = {"archive": "capture.recording"}
    if refinement:
        correction_id = refinement["outputs"]["corrections"]
        fit = json.loads(path(correction_id).read_text())["metrics"]
        load("sfm", "Refine camera poses",
             f"Fit {fit['supported_photos']:,} camera poses using {fit['matches']:,} matches across photos. "
             f"Median error on {fit['check_matches']:,} reserved matches fell from "
             f"{fit['before']['median_px']:.2f} to {fit['after']['median_px']:.2f} pixels.",
             {"archive": "capture.recording"}, {"corrections": correction_id},
             [panel("Corrections", "corrections")], refinement["checkpoint_id"])
        camera_inputs["corrections"] = "sfm.corrections"
    load("calibrate", "Transform cameras",
         "Convert ARKit coordinates to a Z-up world in meters. Store each photo's optical center, "
         "orientation and PINHOLE calibration. The camera axes point right, down and forward.",
         camera_inputs, {"poses": f["poses"]},
         [panel("Poses", "poses")])
    load("align", "Check depth scale",
         f"Project high-confidence depth into adjacent views after motion over 2 cm. "
         f"At recorded scale {error['samples']:,} samples give a median difference of "
         f"{error['median_mm']:.2f} mm. This check leaves the camera poses unchanged.",
         {"depth": "capture.recording", "cameras": "calibrate.poses"},
         {"plot": plot(depth_chart(depth)), "metrics": f["metrics"]},
         [panel("Scale", "plot"), panel("Data", "metrics")])
    load("fuse", "Fuse depth to mesh",
         f"Downweight uncertain depth and discard mixed edges. Accumulate signed distances "
         f"in {depth['voxel_m']*1000:g} mm voxels and extract {depth['triangle_count']:,} triangles. "
         f"Photos supply color for {depth['measured_color_fraction']:.1%} of vertices.",
         {"depth": "capture.recording", "cameras": "calibrate.poses"},
         {"mesh": f["mesh"], "metrics": f["metrics"]},
         [panel("Mesh", "mesh", "mesh-ply", f["poses"]), panel("Data", "metrics")],
         fuse["checkpoint_id"])
    load("seed", "Sample colored seeds",
         f"Keep one vertex with measured color per occupied seed cell. "
         f"{depth['seed_count']:,} seeds initialize the Gaussian model.",
         {"surface": "fuse.mesh"}, {"points": f["points"]},
         [panel("Points", "points", "mesh-ply", f["poses"])])
    load("colmap", "Package photographs",
         "Pair original JPEGs with individual PINHOLE cameras and invert each pose for COLMAP. "
         "The 3D points come from measured depth. Feature tracks are empty.",
         {"images": "capture.recording", "cameras": "calibrate.poses", "points": "seed.points"},
         {"colmap": f["colmap"]}, [panel("Dataset", "colmap")])
    load("train", "Fit Gaussians",
         f"Fit {views-held:,} photographs over {schedule['num-iterations']:,} steps on "
         f"{schedule['device']}. The trainer recorded {scores['training_time']:.1f} seconds "
         f"and saved {splats:,} Gaussians.",
         {"data": "colmap.colmap", "seed": "seed.points"},
         {"splat": t["splat"], "metrics": t["metrics"]},
         [panel("Schedule", "metrics"), panel("Splats", "splat", "gaussian-ply", f["poses"])],
         train["checkpoint_id"])
    load("evaluate", "Score held-out views",
         f"The same fit reserved {held} photographs at interval {schedule['eval-interval']}. "
         f"Before color correction, mean PSNR was {scores['avg_psnr']:.2f} dB and "
         f"mean SSIM was {scores['avg_ssim']:.4f}.",
         {"model": "train.splat", "photos": "colmap.colmap"},
         {"plot": plot(score_chart(scores)), "image": t["image"], "metrics": t["metrics"]},
         [panel("Scores", "plot"), panel("Render", "image"), panel("Data", "metrics")])
    load("page", "Page splats",
         f"Build a {preview_size/2**20:.1f} MiB RAD preview with multiple detail levels. "
         "The viewer can load pages on demand.",
         {"splat": "train.splat"}, {"preview": p["preview"]},
         [panel("Preview", "preview", "rad", f["poses"])], page["checkpoint_id"])
    describe_outputs(nodes)
    return {"id": "operations", "revision": "3" if refinement else "2", "content": {"name": "Operations",
            "typedConfig": {"@type": "/spheredim.project.v1.Graph", "nodes": nodes}}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", default="spheredim")
    parser.add_argument("--project", required=True)
    parser.add_argument("--checkpoint", help="Completed page checkpoint (default: latest complete)")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    args.out.write_text(json.dumps(graph(args), indent=2, ensure_ascii=False) + "\n")
