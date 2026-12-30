"""Check the supplied USD layouts and paging command without a recording."""
from contextlib import chdir
import json
from pathlib import Path
import re
import runpy
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parent


class SceneTest(unittest.TestCase):
    def test_scene_ports(self):
        for recipe, steps in (("ios-3d-scanner", ["fuse", "page", "page-surface"]),
                              ("insta-360", ["page"])):
            directory = ROOT / recipe
            project = json.loads((directory / "project.proto.json").read_text())
            artifacts = {a["id"]: a["locations"][0] for a in project["artifacts"]}
            graph = project["resources"][0]["content"]["typedConfig"]
            nodes = {n["id"]: n for n in graph["nodes"]}

            def checkpoint_ports(node):
                parents = {d["upstream"]["nodeId"] for d in node.get("dependencies", {}).values()
                           if "upstream" in d}
                # Only single-parent checkpoints inherit outputs.
                ports = checkpoint_ports(nodes[parents.pop()]) if len(parents) == 1 else {}
                return ports | node.get("outputs", {})

            for step in steps:
                with self.subTest(recipe=recipe, step=step):
                    node = nodes[step]
                    cmd = node["executor"]["typedConfig"]
                    name = artifacts[node["dependencies"]["layout"]["artifactId"]]
                    self.assertEqual(cmd["inputs"]["layout"], name)
                    self.assertEqual(cmd["argv"][cmd["argv"].index("--layout") + 1], "inputs/" + name)
                    self.assertEqual(node["outputs"]["scene"], {
                        "mediaType": "model/vnd.usda",
                        "contentType": "io.github.nonlogicaldev.spheredim.v1/UsdStage",
                    })
                    self.assertEqual(cmd["outputs"]["scene"], "scene.usda")
                    first, *rest = node["viewers"]
                    self.assertEqual(first["typedConfig"], {
                        "@type": "/spheredim.viewer.v1.ModelPanel", "port": "scene", "format": "usda",
                    })
                    self.assertEqual([v["name"] for v in rest],
                                     ["Mesh", "Metrics"] if step == "fuse" else ["Splats"])
                    layout = (directory / name).read_text()
                    sources = re.findall(r'custom asset spheredim:source = @([^@]+)@', layout)
                    ports = re.findall(r'custom string spheredim:port = "([^"]+)"', layout)
                    self.assertEqual(ports, ["mesh", "points", "poses"] if step == "fuse" else
                                     ["preview", "poses"] if recipe == "ios-3d-scanner" else ["preview"])
                    self.assertEqual(sources, [cmd["outputs"].get(p) or nodes["fuse"]["executor"]["typedConfig"]["outputs"][p] for p in ports])
                    for port in ports:
                        self.assertIn(port, checkpoint_ports(node))
                    cameras = re.findall(r'custom string spheredim:cameraPort = "([^"]+)"', layout)
                    self.assertEqual(cameras, ["poses" for p in ports if p != "poses" and recipe != "insta-360"])
                    for camera in cameras:
                        self.assertIn(camera, checkpoint_ports(node))

    def test_page_keeps_model_and_publishes_layout(self):
        def converter(argv, **kwargs):
            self.assertEqual(argv[1:3], ["--quick", "--rad"])
            self.assertTrue(Path(argv[3]).samefile("inputs/splat.ply"))
            Path("scratch/model-lod.rad").write_bytes(b"paged")

        for recipe in ("ios-3d-scanner", "insta-360"):
            with self.subTest(recipe=recipe), TemporaryDirectory() as tmp, chdir(tmp):
                for subdir in ("inputs", "scratch", "outputs"):
                    Path(subdir).mkdir()
                Path("inputs/splat.ply").write_bytes(b"trained")
                layout = ROOT / recipe / "page.usda"
                Path("inputs/page.usda").symlink_to(layout)
                argv = ["page.py", "build-lod", "--layout", "inputs/page.usda"]
                with patch.object(sys, "argv", argv), patch("subprocess.run", converter):
                    runpy.run_path(str(ROOT / "page.py"))
                self.assertEqual(Path("inputs/splat.ply").read_bytes(), b"trained")
                self.assertEqual(Path("outputs/preview.rad").read_bytes(), b"paged")
                self.assertEqual(Path("outputs/scene.usda").read_bytes(), layout.read_bytes())
