"""Generate a portable SphereDim project from the bundled torus knot walk."""

import argparse
import json
import shutil
import struct
from pathlib import Path

HERE = Path(__file__).resolve().parent
WALK = HERE.parent / "walk"
PROJECT = "/spheredim.project.v1."
NS = "io.github.nonlogicaldev.spheredim.v1/"


def write_splats(folder):
    # The walk fixture is ASCII PLY with XYZ and RGB columns.
    vertices = (folder / "points.ply").read_text().split("end_header\n")[1].splitlines()
    with (folder / "color.splat").open("wb") as color, (folder / "height.splat").open("wb") as height:
        for row in vertices:
            x, y, z, r, g, b = row.split()
            # XYZ, isotropic scale, RGBA, identity quaternion (WXYZ).
            base = struct.pack("<6f", float(x), float(y), float(z), 0.073, 0.073, 0.073)
            tail = bytes((235, 255, 128, 128, 128))
            color.write(base + bytes((int(r), int(g), int(b))) + tail)
            t = (float(z) + 1.2) / 2.4
            height.write(base + bytes((round(40 + 205 * t), round(110 + 125 * t), round(248 - 170 * t))) + tail)


def project():
    assets = [
        ("poses", "poses.json", "application/json", NS + "CameraPoses"),
        ("points", "points.ply", "model/ply", NS + "PointCloud"),
        ("color", "color.splat", "application/octet-stream", "model/vnd.spheredim.splat"),
        ("height", "height.splat", "application/octet-stream", "model/vnd.spheredim.splat"),
        ("scene", "scene.usda", "model/vnd.usda", NS + "UsdStage"),
    ]
    checkpoints, nodes = [], []
    dependencies = {"scene": {"artifactId": "scene"}}
    for key, title, ports in [
        ("cameras", "Camera path", ["poses"]),
        ("cloud", "Point cloud", ["points"]),
        ("splats", "Gaussian splats", ["color", "height"]),
    ]:
        checkpoints.append({"id": key, "title": title, "outputs": {p: p for p in ports}})
        nodes.append({"id": key, "title": title, "checkpointId": key,
                      "typedConfig": {"@type": PROJECT + "CheckpointNode"}})
        for port in ports:
            dependencies[port] = {"upstream": {"nodeId": key, "port": port}}
    nodes.append({
        "id": "compare", "title": "Compare layers",
        "typedConfig": {"@type": PROJECT + "ViewerNode"},
        "dependencies": dependencies,
        "viewers": [{"name": "Torus knot", "typedConfig": {
            "@type": "/spheredim.viewer.v1.ModelPanel",
            "port": "scene", "format": "usda", "cameraPort": "poses",
            "tracks": [{"id": "walk", "title": "Camera path"}],
        }}],
    })
    return {
        "id": "composition", "title": "Torus knot comparison",
        "artifacts": [{"id": key, "locations": [file], "mediaType": mime, "contentType": kind}
                      for key, file, mime, kind in assets],
        "checkpoints": checkpoints,
        "resources": [{"id": "review", "revision": "1", "content": {
            "name": "Comparison", "typedConfig": {"@type": PROJECT + "Graph", "nodes": nodes},
        }}],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="New folder for the portable source")
    folder = parser.parse_args().destination
    folder.mkdir(parents=True)
    for file in (WALK / "poses.json", WALK / "points.ply", HERE / "scene.usda"):
        shutil.copyfile(file, folder / file.name)
    write_splats(folder)
    (folder / "project.proto.json").write_text(json.dumps(project(), indent=2) + "\n")
