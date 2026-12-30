"""Small metric plane with a moving, calibrated camera and one depth-only sample."""
from contextlib import chdir
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from zipfile import ZipFile

import cv2
import numpy as np
from scipy.spatial.transform import Rotation

import prepare
import refine
import surface


class CaptureTest(unittest.TestCase):
    def test_pose_refinement(self):
        rng = np.random.default_rng(5)
        x, y = rng.uniform(100, 600, (2, 1000))
        z = rng.uniform(1, 3, len(x))
        edges = np.column_stack((np.zeros_like(x), np.ones_like(x), x, y, z, x-80/z, y))
        k = np.array([[800, 0, 320], [0, 800, 320], [0, 0, 1]])
        _, _, report = refine.solve(edges, np.stack([np.eye(3)]*2),
                                    np.array([[0., 0, 0], [.106, 0, 0]]), np.stack([k]*2))
        self.assertLess(report["after"]["median_px"], .1 * report["before"]["median_px"])

    def test_photo_gain(self):
        photos = np.full((2, 4, 4, 3), 80, np.uint8)
        labels = np.repeat([0, 1], [100, 12])
        raw = np.full((len(labels), 3), 80, np.uint8)
        measured = np.tile([110, 95, 70], (len(labels), 1))
        measured[:25] = 154  # unknown surface color
        measured[25:35] = 220  # outliers
        surface.balance_exposure(labels, measured, raw, photos)
        np.testing.assert_array_equal(photos[0, 0, 0], [70, 95, 110])
        self.assertTrue((photos[1] == 80).all())

    def test_metric_plane(self):
        with TemporaryDirectory() as tmp:
            out = Path(tmp)
            archive = out / "capture.zip"
            rgb = np.full((192, 256, 3), [20, 80, 240], dtype=np.uint8)
            jpg = cv2.imencode(".jpg", rgb)[1].tobytes()
            depth = np.full((96, 128), 1250, dtype=np.uint16)
            conf = np.full(depth.shape, 2, dtype=np.uint8)
            conf[:, :16] = 0
            with ZipFile(archive, "w") as z:
                z.writestr("scan/export.obj", b"archived products are irrelevant")
                for n in range(3):
                    pose = np.eye(4)
                    pose[0, 3] = n * .05
                    meta = {"cameraPoseARFrame": pose.ravel().tolist(),
                            "intrinsics": [200, 0, 128, 0, 200, 96, 0, 0, 1],
                            "frame_index": n, "time": 50 + n / 6}
                    z.writestr(f"scan/frame_{n:05d}.json", json.dumps(meta))
                    if n != 1:
                        z.writestr(f"scan/frame_{n:05d}.jpg", jpg)
                    for tag, arr in (("depth", depth), ("conf", conf)):
                        z.writestr(f"scan/{tag}_{n:05d}.png", cv2.imencode(".png", arr)[1].tobytes())
            layout = Path(__file__).with_name("fuse.usda")
            prepare.prepare(SimpleNamespace(output=out, archive=archive, limit=None, layout=layout,
                                             voxel=.02, far=5., min_weight=.15, spacing=.025))

            self.assertEqual((out / "scene.usda").read_bytes(), layout.read_bytes())
            metrics = json.loads((out / "metrics.json").read_text())
            self.assertEqual((metrics["depth_frames"], metrics["training_images"]), (3, 2))
            self.assertGreater(metrics["seed_count"], 100)
            poses = json.loads((out / "poses.json").read_text())
            self.assertEqual(poses["positions"], [[0, 0, 0], [.1, 0, 0]])
            vertices = np.loadtxt(out / "points.ply", skiprows=10)
            np.testing.assert_allclose(vertices[:, 1], 1.25, atol=1e-5)
            self.assertGreater(vertices[:, 0].min(), -.61)  # excludes low-confidence strip
            np.testing.assert_allclose(vertices[:, 3:].mean(0), [240, 80, 20], atol=3)
            with ZipFile(out / "colmap.zip") as z:
                self.assertEqual(z.read("images/frame_00002.jpg"), jpg)
                fields = z.read("sparse/0/images.txt").decode().splitlines()[2].split()
                matrix = Rotation.from_quat(np.array(fields[1:5], float), scalar_first=True).as_matrix()
                np.testing.assert_allclose(matrix @ [.1, 1.25, 0] + np.array(fields[5:8], float),
                                           [0, 0, 1.25], atol=1e-6)
                seeds = np.loadtxt(io.BytesIO(z.read("sparse/0/points3D.txt")))
                np.testing.assert_array_equal(seeds[:, 1:7], vertices)
            with (out / "mesh.ply").open("rb") as f:
                while f.readline() != b"end_header\n":
                    self.assertLess(f.tell(), 1024)
                v = np.fromfile(f, dtype=[("xyz", "<f4", 3), ("rgb", "u1", 3)],
                                count=metrics["vertex_count"])
                tri = np.fromfile(f, dtype=[("size", "u1"), ("indices", "<i4", 3)])
                a,b,c = v["xyz"][tri["indices"]].transpose(1,0,2)
                self.assertEqual(len(tri), metrics["triangle_count"])
                self.assertTrue((np.cross(b-a, c-a)[:,1] < 0).all())

            with chdir(out):
                Path("inputs").mkdir()
                Path("outputs").mkdir()
                Path("inputs/scan.zip").symlink_to(archive)
                for name in ("mesh.ply", "poses.json"):
                    (Path("inputs") / name).symlink_to(out / name)
                surface.main()
                self.assertEqual(Path("outputs/poses.json").read_bytes(), Path("poses.json").read_bytes())
                self.assertTrue(Path("outputs/splat.ply").is_file())


if __name__ == "__main__":
    unittest.main()
