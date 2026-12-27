"""Independent camera poses, sparse-frame coverage and mesh tile boundaries."""
import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from zipfile import ZipFile

import cv2
import numpy as np
from numba import typed, types
from scipy.spatial.transform import Rotation

import prepare


def pose(index, angle=0):
    rotation = Rotation.from_euler("z", angle, degrees=True).as_matrix()
    world = np.column_stack((rotation, [index * .01, 0, 0]))
    return {"index": index, "cameraToWorld": world.tolist()}


class SolutionTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.archive = self.path / "capture.zip"
        self.solution = self.path / "solution.json"
        self.photos = {0, 1, 4, 7, 14, 16}
        self.indices = list(range(17))
        rgb = cv2.imencode(".jpg", np.full((96, 128, 3), 100, np.uint8))[1].tobytes()
        depth = cv2.imencode(".png", np.full((48, 64), 1250, np.uint16))[1].tobytes()
        conf = cv2.imencode(".png", np.full((48, 64), 2, np.uint8))[1].tobytes()
        with ZipFile(self.archive, "w") as scan:
            for i in self.indices:
                # No ARKit pose exists, and skipped frames have no depth.
                meta = {"intrinsics": [100, 0, 64, 0, 100, 48, 0, 0, 1],
                        "frame_index": i, "time": 40+i/6}
                scan.writestr(f"frame_{i:05d}.json", json.dumps(meta))
                if i in self.photos:
                    scan.writestr(f"frame_{i:05d}.jpg", rgb)
                if i in (1, 2, 3, 5, 6, 7, 14):
                    scan.writestr(f"depth_{i:05d}.png", depth)
                    scan.writestr(f"conf_{i:05d}.png", conf)
        self.digest = hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def solve(self, frames, digest=None):
        self.solution.write_text(json.dumps({"digest": digest or self.digest, "frames": frames}))
        return prepare.solution_poses(self.solution, self.archive, self.photos, self.indices)

    def test_shortest_rotation_and_no_photo_fallback(self):
        poses = self.solve([pose(7, -170), pose(1, 170), pose(14)])
        self.assertEqual(list(poses), [1, 2, 3, 5, 6, 7, 14])
        np.testing.assert_allclose(poses[2][:, 3], [.02, 0, 0])
        expected = Rotation.from_euler("z", 170+20/6, degrees=True).as_matrix()
        np.testing.assert_allclose(poses[2][:, :3], expected, atol=1e-12)

    def test_no_interpolation_across_components(self):
        poses = self.solve([dict(pose(1), component=0), dict(pose(4), component=1)])
        self.assertEqual(list(poses), [1, 4])

    def test_invalid_solutions(self):
        reflected = pose(1)
        reflected["cameraToWorld"][0][0] = -1
        for frames in ([], [pose(1), pose(1)], [pose(2)], [pose(33)], [reflected],
                       [{"index": 1, "cameraToWorld": np.eye(4).tolist()}]):
            with self.subTest(frames=frames), self.assertRaises(ValueError):
                self.solve(frames)
        with self.assertRaisesRegex(ValueError, "different capture"):
            self.solve([pose(1)], digest="wrong")

    def test_fuse_without_recorded_poses(self):
        frames = [pose(1), pose(7), pose(14, 4)]
        self.solve(frames)
        prepare.prepare(SimpleNamespace(output=self.path, archive=self.archive, limit=None,
                                        solution=self.solution, voxel=.02, far=5.,
                                        min_weight=.15, spacing=.025))
        metrics = json.loads((self.path / "metrics.json").read_text())
        self.assertEqual(metrics["depth_frames"], 7)
        self.assertEqual(metrics["interpolated_depth_frames"], 4)
        self.assertEqual(metrics["skipped_photos"], 3)
        poses = json.loads((self.path / "poses.json").read_text())["cameraPoses"]
        self.assertEqual([p["sourceFrame"] for p in poses], [1, 7, 14])
        self.assertEqual([p["cameraToWorld"] for p in poses], [p["cameraToWorld"] for p in frames])
        with ZipFile(self.path / "colmap.zip") as dataset:
            self.assertEqual([name for name in dataset.namelist() if name.startswith("images/")],
                             [f"images/frame_{i:05d}.jpg" for i in (1, 7, 14)])
        seeds = np.loadtxt(self.path / "points.ply", skiprows=10)
        np.testing.assert_allclose(seeds[:, 2], 1.25, atol=1e-5)


class MeshTileTest(unittest.TestCase):
    def setUp(self):
        self.blocks = typed.Dict.empty(types.UniTuple(types.int64, 3), types.float32[:, :, :, ::1])

    def test_sparse_volume_and_welded_edges(self):
        b = prepare.B
        block = np.zeros((b, b, b, 6), np.float32)
        block[:, :, :, 0] = 3.5 - np.arange(b)
        block[:, :, :, 1] = 1
        for x in (-1, 0):
            for y in (-1, 0):
                self.blocks[x, y, 0] = block
        dense, dense_faces = prepare.triangulate(self.blocks, .1)
        # A distant island would require a dense volume with billions of cells.
        self.blocks[10000, 10000, 0] = block
        xyz, faces = prepare.triangulate(self.blocks, .1)
        self.assertEqual(len(xyz), len(dense) + b*b)
        self.assertEqual(len(faces), len(dense_faces) + 2*(b-1)**2)
        self.assertEqual(len(np.unique(xyz, axis=0)), len(xyz))
        np.testing.assert_array_equal(xyz[:, 2], 3.5)
        a, b, c = xyz[faces].transpose(1, 0, 2)
        self.assertTrue((np.cross(b-a, c-a)[:, 2] < 0).all())

    def test_sparse_block_budget(self):
        with self.assertRaisesRegex(ValueError, "block limit"):
            prepare.integrate(self.blocks, np.ones((2, 2), np.float32),
                              np.ones((2, 2), np.uint8), np.empty((0, 0, 3), np.uint8),
                              np.eye(3), np.zeros(3), np.eye(3), .01, 1)
        self.assertEqual(len(self.blocks), 1)


if __name__ == "__main__":
    unittest.main()
