"""Prepare a portable source, graph and artifact server for a local demonstration."""

import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
PROJECT = "/spheredim.project.v1."
COMPUTE = "/spheredim.compute.v1."


def write(path, data):
    path.write_text(json.dumps(data, indent=2) + "\n")


def command(name, args, inputs, outputs):
    return {"name": name, "typedConfig": {
        "@type": COMPUTE + "Command",
        "environment": {"name": "local", "typedConfig": {
            "@type": COMPUTE + "Native", "tools": {"python3": "3"},
        }},
        "argv": ["python3", "inputs/process.py", name, *args],
        "inputs": {"program": "process.py", **inputs},
        "outputs": outputs,
    }}


def graph(results):
    program = {"artifactId": "program"}
    tint = {
        "id": "tint", "title": "Tint the splat",
        "typedConfig": {"@type": PROJECT + "CommandNode"},
        "dependencies": {"program": program, "original": {"artifactId": "color"}},
        "outputs": {
            "splat": {
                "mediaType": "application/octet-stream", "contentType": "model/vnd.spheredim.splat",
                "location": "resource:survey/results/{attempt}/tinted.splat", "retentionTag": "MAINLINE",
            },
            "metrics": {"mediaType": "application/json", "retentionTag": "INTERMEDIATE"},
        },
        "executor": command("tint", [str(results)], {"original": "color.splat"}, {"metrics": "metrics.json"}),
        "viewers": [{"name": "Tinted splat", "typedConfig": {
            "@type": "/spheredim.viewer.v1.ModelPanel", "port": "splat", "format": "splat",
            "cameraArtifactId": "poses", "tracks": [{"id": "walk", "title": "Camera path"}],
        }}],
    }
    measure = {
        "id": "measure", "title": "Verify the published splat",
        "typedConfig": {"@type": PROJECT + "CommandNode"},
        "dependencies": {
            "program": program,
            "splat": {"upstream": {"nodeId": "tint", "port": "splat"}},
            "metrics": {"upstream": {"nodeId": "tint", "port": "metrics"}},
        },
        "outputs": {"report": {"mediaType": "application/json", "retentionTag": "MAINLINE"}},
        "executor": command("measure", [], {"splat": "tinted.splat", "metrics": "metrics.json"},
                            {"report": "report.json"}),
        "viewers": [{"name": "Verification", "typedConfig": {
            "@type": "/spheredim.viewer.v1.ArtifactPanel", "port": "report",
        }}],
    }
    return {"id": "storage", "revision": "1", "content": {
        "name": "Mixed storage", "typedConfig": {"@type": PROJECT + "Graph", "nodes": [tint, measure]},
    }}


def generate(root):
    root.mkdir(parents=True, exist_ok=True)
    if any(root.iterdir()):
        raise FileExistsError("Choose a new or empty directory")
    results = root / "results"
    results.mkdir()
    source = root / "source"
    source.mkdir()
    with tempfile.TemporaryDirectory() as tmp:
        walk = Path(tmp) / "walk"
        subprocess.run([sys.executable, HERE.parent / "composition/generate.py", walk], check=True)
        project = json.loads((walk / "project.proto.json").read_text())
        assets = [a for a in project["artifacts"] if a["id"] in ("color", "poses")]
        for asset in assets:
            shutil.copyfile(walk / asset["locations"][0], source / asset["locations"][0])
    shutil.copyfile(HERE / "process.py", source / "process.py")
    assets.append({"id": "program", "mediaType": "text/plain", "locations": ["process.py"]})
    write(source / "project.proto.json", {
        "id": "storage", "title": "A splat and its measurements",
        "artifacts": assets, "resources": [graph(results)],
    })
    write(root / "artifacts.json", {"results": {"directory": str(results)}})
    files = HERE.parents[1] / "addons/artifact-files/bin/artifact-files"
    write(root / "server.json", {"implementations": [{
        "name": "files", "services": ["spheredim.files.v1.FileService"],
        "argv": [str(files), "artifacts.json"],
    }]})
    with (root / "token").open("x") as token:
        os.fchmod(token.fileno(), 0o600)
        token.write(secrets.token_hex(32) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="New or empty demo directory")
    generate(parser.parse_args().directory.resolve())
