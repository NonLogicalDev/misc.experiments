# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Describe a completed walk fit from its receipts and the saved rig observations."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess


def load(path):
    return json.loads(path.read_text())


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def viewer(name, port, **model):
    kind = "ModelPanel" if model else "ArtifactPanel"
    config = {"@type": f"/spheredim.viewer.v1.{kind}", "port": port, **model}
    return {"name": name, "typedConfig": config}


def camera_ids(value):
    if isinstance(value, dict):
        if value.get("cameraArtifactId"):
            yield value["cameraArtifactId"]
        for item in value.values():
            yield from camera_ids(item)
    elif isinstance(value, list):
        for item in value:
            yield from camera_ids(item)


# The same PLY encoding can hold points, triangles or trained Gaussians.
OUTPUT_TYPES = {
    "recording": ("video/vnd.insta360.insv", []),
    "poses": ("application/vnd.spheredim.poses+json", ["application/vnd.spheredim.pose+json"]),
    "track": ("application/vnd.spheredim.track+json", ["application/vnd.spheredim.pose+json"]),
    "points": ("model/vnd.spheredim.points+ply", []),
    "splat": ("model/vnd.spheredim.splat+ply", []),
    "preview": ("model/vnd.spheredim.splat+rad", []),
    "extrinsics": ("text/vnd.spheredim.extrinsics", []),
    "calibration": ("application/vnd.spheredim.calibration+json", []),
    "selection": ("application/vnd.spheredim.selection+json", []),
    "observations": ("application/vnd.spheredim.observations+json", []),
    "matches": ("application/vnd.spheredim.matches+json", []),
    "comparison": ("application/vnd.spheredim.comparison+json", []),
    "manifest": ("application/vnd.spheredim.manifest+json", []),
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


def rig_summary(track, calibration):
    # Compare directions only. Reconstruction units need not be meters.
    def off_axis(vector):
        x, y, z = vector
        return math.degrees(math.atan2(math.hypot(x, y), -z))

    offsets = []
    for sample in track["cameraPoses"]:
        left, right = sample["lenses"]
        delta = [b[3] - a[3] for a, b in zip(left, right)]
        offsets.append([sum(row[j] * d for row, d in zip(left, delta)) for j in range(3)])
    a, b = calibration["lenses"]
    raw = [y - x for x, y in zip(a["translation"], b["translation"])]
    spread = max(math.dist(v, offsets[0]) for v in offsets)
    return (f"Across {len(offsets)} samples the largest change in lens offset from the first "
            f"was {spread:.2g} scene units. The fitted line between lens centers is "
            f"{off_axis(offsets[0]):.2f}° off the rearward axis of lens 0. "
            f"Treating the metadata translation as a center offset gives {off_axis(raw):.2f}°. "
            "These angles describe the line between centers, not where the lenses point.")


def build(args):
    def cli(action, *extra):
        return subprocess.check_output(
            [args.cli, action, args.project, *extra], text=True
        ).strip()

    project = json.loads(cli("inspect"))
    artifacts = {a["id"]: a["mediaType"] for a in project["artifacts"]}
    checkpoints = {c["id"]: c for c in project["checkpoints"]}
    receipts = [
        r for r in json.loads(cli("attempts"))
        if r["status"] == "complete" and r.get("checkpoint_id") in checkpoints
    ]

    # Follow the actual PLY input of the latest published preview. A newer
    # training attempt may have completed without producing a preview yet.
    page = next(r for r in receipts if "preview" in r["outputs"] and "splat" in r["inputs"])
    train = next(r for r in receipts if r["outputs"].get("splat") == page["inputs"]["splat"])
    capture = next(c for c in checkpoints.values() if not c.get("origins") and "recording" in c["outputs"])
    recording = capture["outputs"]["recording"]
    if checkpoints[train["checkpoint_id"]]["outputs"]["recording"] != recording:
        raise ValueError("training and capture refer to different recordings")

    metrics = load(Path(cli("locate", train["outputs"]["metrics"])))
    source, schedule = metrics["source"], metrics["schedule"]
    reference = args.reference
    walk = reference / "walk4k"
    pose_id = train["inputs"].get("poses")
    original = walk / "sparse/0/images.txt"
    extrinsics = Path(cli("locate", pose_id)) if pose_id else original
    for path, field in [
        (reference / "calibration.json", "calibration_sha256"),
        (reference / "full/sparse.ply", "seed_points_sha256"),
        (extrinsics, "rig_poses_sha256"),
        (walk / "manifest.json", "manifest_sha256"),
    ]:
        if digest(path) != source[field]:
            raise ValueError(f"{path} differs from the training receipt")
    if digest(Path(cli("locate", recording))) != source["video_sha256"]:
        raise ValueError("capture differs from training input")

    tracks = []
    # Older workspace revisions can point to the same observations in an
    # earlier metadata format. Resolve the most recent workspace first.
    workspace = next(r for r in reversed(project["resources"])
                     if r["content"]["typedConfig"]["@type"].endswith(".Workspace"))
    for asset in sorted(set(camera_ids(workspace))):
        data = load(Path(cli("locate", asset)))
        if data.get("rig_poses_sha256") == source["rig_poses_sha256"]:
            tracks.append(asset)
    if len(tracks) != 1:
        raise ValueError("expected one ModelPanel camera artifact matching the training rig")
    track = tracks[0]
    original_track = track
    if pose_id:
        original_digest = digest(original)
        original_track = next((asset for asset in camera_ids(workspace)
                               if load(Path(cli("locate", asset))).get("rig_poses_sha256") == original_digest), None)
        if not original_track:
            raise ValueError("expected the workspace to include the original camera track")
    base = load(reference / "full/poses.json")["frames"]
    selected = load(walk / "selection.json")
    matches = load(walk / "registrations.json")
    accepted = {int(frame) for frame, row in matches.items() if row["valid"]}
    combined = accepted | {pose["source_frame"] for pose in base}
    if combined != {row["source_frame"] for row in load(walk / "manifest.json")["frames"]}:
        raise ValueError("registered frames differ from the accepted training manifest")
    if {row["selected"] for row in selected} != set(map(int, matches)):
        raise ValueError("frame choices differ from the registration report")
    patches = load(walk / "patch-solve.json")["stats"]["withheld"]

    def snapshot(path):
        mime = {
            ".json": "application/json",
            ".ply": "application/octet-stream",
            ".jpg": "image/jpeg",
            ".txt": "text/plain",
        }[path.suffix]
        asset = cli("add-asset", path, "--media-type", mime)
        artifacts[asset] = mime
        return asset

    nodes = []

    def add(key, title, notes, outputs, inputs=None, views=(), checkpoint=None):
        node = {
            "id": key,
            "title": title,
            "notes": notes,
            "typedConfig": {"@type": "/spheredim.project.v1.LoaderNode"},
            "outputs": {
                port: {"artifactId": asset, "mediaType": artifacts[asset]}
                for port, asset in outputs.items()
            },
        }
        if checkpoint:
            node["checkpointId"] = checkpoint
        if inputs:
            node["dependencies"] = {
                port: {"upstream": {"nodeId": upstream, "port": port}}
                for port, upstream in inputs.items()
            }
        if views:
            node["viewers"] = list(views)
        nodes.append(node)

    add("capture", "Dual-lens recording",
        "The two physical lenses share a clock. Each image retains its own viewpoint.",
        {"recording": recording}, checkpoint=capture["id"])
    add("calibration", "Lens calibration",
        "The camera recorded a lens model, distortion coefficients and a transform for each sensor.",
        {"calibration": snapshot(reference / "calibration.json")},
        {"recording": "capture"}, [viewer("Calibration", "calibration")])
    add("sfm", "Sparse reconstruction",
        f"The original structure-from-motion solve supplied {len(base):,} rig poses and the sparse landmarks used to seed the fit.",
        {"poses": snapshot(reference / "full/poses.json"),
         "points": snapshot(reference / "full/sparse.ply")},
        {"recording": "capture", "calibration": "calibration"},
        [viewer("Initial poses", "poses")])
    add("selection", "Frame selection",
        f"Compare sharpness along tracked features to choose {len(selected):,} additional timestamps between solved poses.",
        {"selection": snapshot(walk / "selection.json")},
        {"recording": "capture", "poses": "sfm"},
        [viewer("Frame scores", "selection")])
    add("masks", "Operator masks",
        f"{source['operator_segmenter']} identified the operator. The final set contains {source['fallback_masks']} fallback masks. The montage shows sampled contours.",
        {"observations": snapshot(walk / "source.json"), "review": snapshot(walk / "qa.jpg")},
        {"calibration": "calibration", "selection": "selection"},
        [viewer("Mask review", "review"), viewer("Lens records", "observations")])
    add("registration", "Match intermediate frames",
        f"Match each lens to landmarks in adjacent solved frames. {len(accepted):,} of {len(matches):,} candidates passed the alignment and motion checks.",
        {"matches": snapshot(walk / "registrations.json")},
        {"points": "sfm", "observations": "masks"},
        [viewer("Registration checks", "matches")])
    add("rig", "Original camera track",
        f"The accepted set has {source['source_pairs']:,} synchronized pairs. The track stores both optical centers and their midpoint.",
        {"track": original_track, "manifest": snapshot(walk / "manifest.json"),
         "extrinsics": snapshot(walk / "sparse/0/images.txt")},
        {"poses": "sfm", "matches": "registration", "observations": "masks"},
        [viewer("Camera poses", "track"), viewer("Accepted images", "manifest")])
    nodes[-1]["notes"] += " " + rig_summary(load(Path(cli("locate", original_track))), load(reference / "calibration.json"))
    before, after = patches["median"]
    add("patches", "Check local alignment",
        f"On {patches['count']:,} withheld matches, the median residual changed from {before:.3f} to {after:.3f} pixels.",
        {"comparison": snapshot(walk / "patch-solve.json")},
        {"track": "rig", "manifest": "rig"},
        [viewer("Residuals", "comparison")])
    if pose_id:
        outputs = {"extrinsics": pose_id, "track": track}
        views = [viewer("Updated poses", "track")]
        report = train["inputs"].get("comparison")
        if report:
            comparison = load(Path(cli("locate", report)))
            if (comparison["input_sha256"] != original_digest
                    or ("output_sha256" in comparison and comparison["output_sha256"] != source["rig_poses_sha256"])):
                raise ValueError("Baseline comparison does not match pose files")
            outputs["comparison"] = report
            views.append(viewer("Motion errors", "comparison"))
        add("refit", "Constrain lens baseline",
            rig_summary(load(Path(cli("locate", track))), load(reference / "calibration.json")),
            outputs, {"extrinsics": "rig", "comparison": "patches", "calibration": "calibration"}, views)
    add("train", "Gaussian training",
        f"{schedule['steps']:,} steps on {schedule['device']}. The trainer used {source['training_images']:,} masked observations and reserved {source['evaluation_images']} for evaluation.",
        train["outputs"], {"points": "sfm", "extrinsics": "refit" if pose_id else "rig", "manifest": "rig"},
        [viewer("Evaluation", "image"), viewer("Scores", "metrics")],
        train["checkpoint_id"])
    add("page", "Streaming preview",
        "The converter built a hierarchy of Gaussian splats for progressive display.",
        page["outputs"], {"splat": "train"},
        [viewer("Reconstruction", "preview", format="rad", cameraArtifactId=track)],
        page["checkpoint_id"])

    describe_outputs(nodes)
    ports = {n["id"]: n["outputs"] for n in nodes}
    for node in nodes:
        for key, dep in node.get("dependencies", {}).items():
            if key not in ports[dep["upstream"]["nodeId"]]:
                raise ValueError(f"missing producer for {node['id']}.{key}")
    previous = (int(r["revision"]) for r in project["resources"] if r["id"] == "operations")
    return {
        "id": "operations", "revision": str(1 + max(previous, default=1)),
        "content": {
            "name": "Operations",
            "typedConfig": {"@type": "/spheredim.project.v1.Graph", "nodes": nodes},
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", required=True)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    graph = build(args)
    args.out.write_text(json.dumps(graph, indent=2, allow_nan=False) + "\n")
    print(f"Wrote {len(graph['content']['typedConfig']['nodes'])} loader nodes to {args.out}")
