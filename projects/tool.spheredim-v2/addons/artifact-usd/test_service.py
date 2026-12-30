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
