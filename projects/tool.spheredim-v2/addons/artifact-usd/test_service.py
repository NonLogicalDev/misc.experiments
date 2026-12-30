"""Exercise the OpenUSD service on a proxy-owned Unix socket."""

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from service_client import ServiceProcess


class ServiceTest(ServiceProcess, unittest.TestCase):
    def test_requires_socket(self):
        env = os.environ.copy()
        env.pop("SPHEREDIM_LISTEN_FD", None)
        result = subprocess.run([shutil.which("artifact-usd"), "manifest"],
                                env=env, capture_output=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"SPHEREDIM_LISTEN_FD", result.stderr)

    def test_queries(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        (root / "private.usda").write_text('''#usda 1.0
def Mesh "Roof" {
    point3f[] points = [(1, 2, 3)]
    int[] faceVertexIndices = [0]
}
''')
        self.start_service(root, {
            "house/model.usda": {"file": "private.usda"},
            "part": {"file": "private.usda", "entry": "tile"},
            "tree": {"directory": "."},
        })
        read = self.read
        self.assertEqual(read("/_spheredim/ready", 204, "HEAD"), b"")
        model = "/house/model.usda"
        stage = read(model + "/stage.usda")
        self.assertNotIn(b"private.usda", stage)
        self.assertEqual(read(model + "/stage.usda", method="HEAD"), b"")
        self.assertEqual(self.get_stage(model[1:]), stage)
        read("/spheredim.usd.v1.UsdService/GetPrim", 400, "POST", b"\xff")
        read(model + "/prim.usda?path=/Roof", 404)
        read(model + "/stage.usda?file=private.usda", 400)
        for denied in (model, "/private.usda/stage.usda", "/tree/private.usda/stage.usda", "/part/stage.usda"):
            read(denied, 404)
        self.manifest.write_text("{}")
        read(model + "/stage.usda", 404)

    def test_expand_payloads(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        (root / "house.usda").write_text('''#usda 1.0
def Xform "House" (prepend payload = @interior.usda@</Set>) {}
def Xform "Wing" (prepend payload = @missing.usda@</Set>) {}
''')
        (root / "interior.usda").write_text('''#usda 1.0
def Xform "Set" {
    def Scope "Room" {
        def Mesh "Chair" {}
    }
    def Xform "Loft" (prepend payload = @loft.usda@</Set>) {}
}
''')
        (root / "loft.usda").write_text('''#usda 1.0
def Xform "Set" {
    def Mesh "Window" {
        point3f[] points = [(1, 2, 3)]
    }
}
''')
        resource = "scene/house.usda"
        self.start_service(root, {resource: {"file": "house.usda"}})

        # Jump straight to the nested payload with no preceding discovery call.
        windows = self.list_children(resource, "/House/Loft")
        self.assertEqual([(c.path, c.type_name) for c in windows], [("/House/Loft/Window", "Mesh")])
        roots = self.list_children(resource, "/")
        self.assertEqual([(c.path, c.has_children, c.has_payload) for c in roots],
                         [("/House", False, True), ("/Wing", False, True)])
        children = self.list_children(resource, "/House")
        self.assertEqual([(c.path, c.has_children, c.has_payload) for c in children],
                         [("/House/Room", True, False), ("/House/Loft", False, True)])
        # A missing payload matters only when its own branch is expanded.
        self.list_children(resource, "/Wing", status=503)
        self.list_children("interior.usda", "/", status=404)
